import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import type { AppConfig } from "../../../src/config/types.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

function config(): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "web", type: "web", enabled: true, options: { name: "Friendly Test PC" } }],
    plugins: [],
    agents: {
      "my-codex": { driver: "codex", modelCandidates: ["gpt-config"], model: "gpt-current" },
      claude: { driver: "claude" },
    },
    workspaces: {},
    orchestration: {},
  } as unknown as AppConfig;
}

test("bootstrap exposes friendly instance names, full agent discovery, and real capability projection", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-agent-discovery-"));
  const prompts: EnginePromptInput[] = [];
  const engine = {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      prompts.push(input);
      return { text: "pong" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike & { prompt(input: EnginePromptInput): Promise<{ text: string }> };
  const boot = await bootXacpxKernel({
    instanceId: "local-uuid",
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    config: config(),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine },
    capabilityProbe: async (input) => {
      expect(input.agent).toBe("my-codex");
      expect(input.cwd).toBe(root);
      return {
        ok: true,
        models: [{ modelId: "gpt-config", name: "Configured", source: "config" }],
        efforts: ["low", "high"],
        currentEffort: "low",
        effortKnown: true,
      };
    },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });

  try {
    const instances = await boot.rpc.dispatch("remote.instances.list", {}) as {
      instances: Array<{ instanceId: string; name?: string; online: boolean }>;
    };
    expect(instances.instances).toContainEqual(expect.objectContaining({
      instanceId: "local-uuid",
      name: "Friendly Test PC",
      online: true,
    }));
    const health = await boot.rpc.dispatch("runtime.health.get", { instanceId: "local-uuid" }) as {
      status: { name?: string };
    };
    expect(health.status.name).toBe("Friendly Test PC");

    const discovered = await boot.rpc.dispatch("remote.agents.list", { executionInstanceId: "local-uuid" }) as {
      agents: Array<{
        name: string;
        driver: string;
        configured?: boolean;
        installed?: string;
        modelCandidates?: string[];
      }>;
    };
    expect(discovered.agents[0]).toMatchObject({
      name: "my-codex",
      driver: "codex",
      configured: true,
      installed: "builtin",
      modelCandidates: ["gpt-config", "gpt-current"],
    });
    expect(discovered.agents).toContainEqual(expect.objectContaining({
      name: "claude",
      driver: "claude",
      configured: true,
      installed: "builtin",
    }));
    expect(discovered.agents).toContainEqual(expect.objectContaining({
      name: "pi",
      driver: "pi",
      configured: false,
      installed: "builtin",
    }));
    expect(discovered.agents.some((agent) => agent.name === "codex")).toBe(false);

    const capabilities = await boot.rpc.dispatch("runtime.capabilities.get", {
      instanceId: "local-uuid",
      agent: "my-codex",
      workspace: "home",
    }) as {
      models: Array<{ modelId: string; source?: string }>;
      efforts: { available: string[]; current: string; known: boolean };
    };
    expect(capabilities.models).toEqual([{ modelId: "gpt-config", name: "Configured", source: "config" }]);
    expect(capabilities.efforts).toEqual({ available: ["low", "high"], current: "low", known: true });

    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: "local-uuid",
      kind: "direct",
      agent: "pi",
      workspace: "home",
      title: "Unconfigured catalog agent",
    }) as { thread: { id: string } };
    const sent = await boot.rpc.dispatch("turns.send", {
      instanceId: "local-uuid",
      threadId: created.thread.id,
      text: "ping",
      requestId: "catalog-agent-turn",
    }) as { turn: { id: string } };
    let state = "";
    for (let index = 0; index < 200; index += 1) {
      const run = await boot.rpc.dispatch("turns.runs.get", {
        instanceId: "local-uuid",
        threadId: created.thread.id,
        runId: sent.turn.id,
      }) as { turn: { state: string } };
      state = run.turn.state;
      if (state === "terminal") break;
      await Bun.sleep(5);
    }
    expect(state).toBe("terminal");
    expect(prompts.at(-1)?.text).toBe("ping");
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
