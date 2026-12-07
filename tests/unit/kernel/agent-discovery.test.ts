import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import type { AppConfig } from "../../../src/config/types.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin.js";

function config(): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [{ id: "web", type: "web", enabled: true, options: { name: "Friendly Test PC" } }],
    plugins: [],
    agents: {
      "my-codex": { driver: "codex", argv: ["custom-codex", "--acp"], modelCandidates: ["gpt-config"], model: "gpt-current" },
      claude: { driver: "claude" },
    },
    workspaces: {},
    orchestration: {},
  } as unknown as AppConfig;
}

test("bootstrap exposes friendly instance names, full agent discovery, and real capability projection", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-agent-discovery-"));
  const prompts: EnginePromptInput[] = [];
  let probeCalls = 0;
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
      probeCalls += 1;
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

    await expect(boot.rpc.dispatch("runtime.models.get", {
      instanceId: "local-uuid", executionInstanceId: "remote-b", agent: "my-codex", workspace: "home",
    })).rejects.toMatchObject({ code: "remote-unavailable" });
    await expect(boot.rpc.dispatch("runtime.capabilities.get", {
      instanceId: "local-uuid", executionInstanceId: "remote-b", agent: "my-codex", workspace: "home",
    })).rejects.toMatchObject({ code: "remote-unavailable" });
    await expect(boot.rpc.dispatch("runtime.models.get", {
      instanceId: "local-uuid", executionInstanceId: "local", agent: "my-codex", workspace: "home",
    })).resolves.toMatchObject({ models: [{ modelId: "gpt-config" }] });
    await expect(boot.rpc.dispatch("runtime.models.get", {
      instanceId: "local-uuid", agent: "my-codex", workspace: "not-registered",
    })).rejects.toMatchObject({ code: "runtime-probe-unavailable" });
    expect(probeCalls).toBe(2);

    const runThread = async (agent: string, requestId: string) => {
      const created = await boot.rpc.dispatch("threads.create", {
        instanceId: "local-uuid", kind: "direct", agent, workspace: "home", title: `${agent} thread`,
      }) as { thread: { id: string } };
      const participants = await boot.rpc.dispatch("participants.list", {
        instanceId: "local-uuid", threadId: created.thread.id,
      }) as { members: Array<{ profileId: string }> };
      const profile = (boot as unknown as { threads: ThreadsPlugin }).threads.db.transaction((db) =>
        db.get<{ driver: string }>("SELECT driver FROM profiles WHERE id = ?", [participants.members[0]!.profileId]),
      "deferred");
      const sent = await boot.rpc.dispatch("turns.send", {
        instanceId: "local-uuid", threadId: created.thread.id, text: "ping", requestId,
      }) as { turn: { id: string } };
      let state = "";
      for (let index = 0; index < 200; index += 1) {
        const run = await boot.rpc.dispatch("turns.runs.get", {
          instanceId: "local-uuid", threadId: created.thread.id, runId: sent.turn.id,
        }) as { turn: { state: string } };
        state = run.turn.state;
        if (state === "terminal") break;
        await Bun.sleep(5);
      }
      expect(state).toBe("terminal");
      return { profile, prompt: prompts.at(-1)! };
    };

    const catalog = await runThread("pi", "catalog-agent-turn");
    expect(catalog.profile?.driver).toBe("pi");
    expect(catalog.prompt).toMatchObject({ agent: "pi", driver: "pi", acpxAgent: "pi", text: "ping" });

    const alias = await runThread("my-codex", "configured-alias-turn");
    expect(alias.profile?.driver).toBe("codex");
    expect(alias.prompt).toMatchObject({
      agent: "my-codex",
      driver: "codex",
      agentArgv: ["custom-codex", "--acp"],
      text: "ping",
    });
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
