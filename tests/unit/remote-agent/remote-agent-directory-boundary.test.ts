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
    throw new Error("node-pty is not used by this reproduction");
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

test("repro: B remote.agents.list advertises agents outside its remoteExecution.allowedAgents", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-directory-repro-"));
  try {
    const tunnel = await tunnelDirectory(root);
    const direct = await withKernel(root, {}, async (boot) =>
      await boot.rpc.dispatch("remote.agents.list", { executionInstanceId: "instance-b" }) as RemoteAgentsListResult);

    const directNames = direct.agents.map((agent) => agent.name).sort();
    const tunnelNames = tunnel.agents.map((agent) => agent.name).sort();

    // Existing tunnel directory is the execution-eligibility authority: B's
    // allowedAgents contains only "alpha".
    expect(tunnel.agents).toEqual([{ name: "alpha", driver: "codex" }]);

    // Actual reproduction: Web routes remote.agents.list to B's own /api/rpc,
    // where executionInstanceId === B's local instance, so localAgents() wins
    // and the ordinary local catalog (including disallowed "beta") is exposed.
    expect(directNames).toContain("alpha");
    expect(directNames).toContain("beta");
    expect(directNames).not.toEqual(tunnelNames);
  } finally {
    removeTemp(root);
  }
});

test("repro: owner kernel has no tunnel binding for a remote target directory yet", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-directory-owner-gap-"));
  try {
    await withKernel(root, { instanceId: "instance-a" }, async (boot) => {
      await expect(boot.rpc.dispatch("remote.agents.list", { executionInstanceId: "instance-b" }))
        .rejects.toMatchObject({ code: "remote-unavailable" });
    });
  } finally {
    removeTemp(root);
  }
});

test("contract red: wiring the tunnel on the owner must keep the local target directory intact", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-remote-directory-contract-"));
  try {
    const tunnel = await tunnelDirectory(root);

    // Thin wiring payload for owner A: existing remotePlugin already accepts
    // listAgents; after Awei wires it to RemoteExecutionRouter.listRemoteAgents,
    // both local and remote targets are served by the same plugin.
    await withKernel(root, {
      remote: {
        agents: async () => tunnel.agents,
      },
    }, async (boot) => {
      const local = await boot.rpc.dispatch("remote.agents.list", { executionInstanceId: "instance-b" }) as RemoteAgentsListResult;
      const remote = await boot.rpc.dispatch("remote.agents.list", { executionInstanceId: "instance-a" }) as RemoteAgentsListResult;

      // Ordinary local directory must stay the full local catalog.
      expect(local.agents.map((agent) => agent.name)).toEqual(expect.arrayContaining(["alpha", "beta"]));
      // A remote target must resolve through the tunnel directory (allowedAgents).
      expect(remote.agents).toEqual(tunnel.agents);
    });
  } finally {
    removeTemp(root);
  }
});
