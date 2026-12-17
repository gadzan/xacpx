import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, mock, test } from "bun:test";
import { MSG, type RemoteAgentsListResult } from "@ganglion/xacpx-relay-protocol";

import type { AppConfig } from "../../../src/config/types.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { bootXacpxKernel as BootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { RemoteHostService } from "../../../src/remote-agent/remote-host-service.js";

// This worker has no Linux prebuild for node-pty; the kernel boot path imports
// it through terminal-service even when no terminal is opened.
mock.module("node-pty", () => ({
  spawn: () => {
    throw new Error("node-pty is not used by this test");
  },
}));
const { bootXacpxKernel } = await import("../../../src/kernel/bootstrap.js");

function syntheticConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    transport: {
      type: "acpx-bridge",
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
    },
    logging: { level: "error", maxSizeBytes: 1024, maxFiles: 1, retentionDays: 1 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [],
    plugins: [],
    agents: {
      alpha: { driver: "codex" },
      beta: { driver: "claude" },
    },
    workspaces: {},
    remoteExecution: { enabled: true, allowedAgents: ["alpha"] },
    ...overrides,
  } as unknown as AppConfig;
}

function fakeEngine(): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt() {
      return { text: "unused" };
    },
    async cancel() {
      return { cancelled: true, message: "unused" };
    },
  };
}

async function withKernel<T>(
  root: string,
  options: Partial<Parameters<typeof BootXacpxKernel>[0]>,
  run: (boot: Awaited<ReturnType<typeof bootXacpxKernel>>) => Promise<T>,
): Promise<T> {
  const boot = await bootXacpxKernel({
    instanceId: "instance-b",
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    config: syntheticConfig(),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: fakeEngine },
    capabilityProbe: async () => ({
      ok: true,
      models: [{ modelId: "model-1", name: "Model 1", source: "config" }],
      efforts: [],
      currentEffort: "",
      effortKnown: false,
    }),
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    ...options,
  });
  try {
    return await run(boot);
  } finally {
    await boot.stop();
  }
}

async function tunnelDirectory(root: string): Promise<RemoteAgentsListResult> {
  const service = new RemoteHostService({
    stateDir: join(root, "host-state"),
    allowedAgents: ["alpha"],
    agentDrivers: { alpha: "codex", beta: "claude" },
  });
  try {
    // The Hub stamps sourceInstanceId; this is the same B-side handler used
    // by MSG.remoteAgentsList over the existing Relay tunnel.
    return await service.handleRequest({
      type: MSG.remoteAgentsList,
      payload: { targetInstanceId: "instance-b" },
      sourceInstanceId: "instance-a",
    }) as RemoteAgentsListResult;
  } finally {
    await service.dispose();
  }
}

function removeTemp(root: string): void {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 });
}

test("local target keeps the full ordinary directory even when a remote tunnel callback exists", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-directory-local-"));
  try {
    const tunnel = await tunnelDirectory(root);
    expect(tunnel.agents).toEqual([{ name: "alpha", driver: "codex" }]);

    await withKernel(root, {
      remote: { agents: async () => tunnel.agents },
    }, async (boot) => {
      const local = await boot.rpc.dispatch("remote.agents.list", {
        executionInstanceId: "instance-b",
      }) as RemoteAgentsListResult;
      const names = local.agents.map((agent) => agent.name);
      expect(names).toContain("alpha");
      expect(names).toContain("beta");
    });
  } finally {
    removeTemp(root);
  }
});

test("remote target without an owner tunnel binding fails closed as unavailable", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-directory-unavailable-"));
  try {
    await withKernel(root, { instanceId: "instance-a" }, async (boot) => {
      await expect(boot.rpc.dispatch("remote.agents.list", { executionInstanceId: "instance-b" }))
        .rejects.toMatchObject({ code: "remote-unavailable" });
    });
  } finally {
    removeTemp(root);
  }
});

test("remote target resolves through the tunnel directory and lists only allowed agents", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-directory-remote-"));
  try {
    const tunnel = await tunnelDirectory(root);
    await withKernel(root, {
      instanceId: "instance-a",
      remote: {
        agents: async (executionInstanceId) => {
          expect(executionInstanceId).toBe("instance-b");
          return tunnel.agents;
        },
      },
    }, async (boot) => {
      const remote = await boot.rpc.dispatch("remote.agents.list", {
        executionInstanceId: "instance-b",
      }) as RemoteAgentsListResult;
      expect(remote.agents).toEqual(tunnel.agents);
      expect(remote.agents.map((agent) => agent.name)).toEqual(["alpha"]);
    });
  } finally {
    removeTemp(root);
  }
});
