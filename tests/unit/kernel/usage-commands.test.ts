import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const INSTANCE = "local-uuid";

async function waitForTerminal(boot: Awaited<ReturnType<typeof bootXacpxKernel>>, threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    const run = await boot.rpc.dispatch("turns.runs.get", { instanceId: INSTANCE, threadId, runId }) as {
      turn: { state: string };
    };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(5);
  }
  throw new Error("turn did not become terminal");
}

test("usage projection follows the latest turn and capability commands keep kind and input", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-usage-"));
  let promptCount = 0;
  const engine = {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void) {
      const usage = promptCount === 0
        ? { used: 1_234, size: 200_000, breakdown: { inputTokens: 1_000, outputTokens: 234, cachedReadTokens: 500 }, cost: { amount: 0.02, currency: "USD" } }
        : { used: 2_000, size: 200_000, breakdown: { inputTokens: 1_500, outputTokens: 500 } };
      promptCount += 1;
      onEvent?.({ type: "prompt.usage", ...usage });
      onEvent?.({
        type: "prompt.commands",
        commands: promptCount === 1
          ? [
              { name: "review", description: "Review the change", hasInput: true, kind: "skill" },
              { name: "fix", description: "Apply a fix", kind: "command" },
            ]
          : [{ name: "fix", description: "Apply a fix", hasInput: true, kind: "command" }],
      });
      return { text: input.text };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
    async resumeAgentSession() { return {}; },
  } satisfies RuntimeEngineLike & { prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void): Promise<{ text: string }> };
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    config: {
      transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
      channel: { type: "web", replyMode: "stream" },
      channels: [{ id: "web", type: "web", enabled: true }],
      plugins: [],
      agents: {}, workspaces: {}, orchestration: {},
    } as never,
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine },
    scheduler: { intervalMs: 5 },
    capabilityProbe: async () => ({
      ok: true,
      models: [{ modelId: "gpt-test", name: "Test", source: "probe" }],
      efforts: [],
      effortKnown: false,
    }),
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const created = await boot.rpc.dispatch("threads.create", {
      instanceId: INSTANCE, kind: "direct", agent: "codex", workspace: "home", title: "Usage thread",
    }) as { thread: { id: string } };
    const threadId = created.thread.id;
    const first = await boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId, text: "first", requestId: "usage-first",
    }) as { turn: { id: string } };
    await waitForTerminal(boot, threadId, first.turn.id);

    const firstUsage = await boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId, runId: first.turn.id,
    }) as { usage: Record<string, unknown> };
    expect(firstUsage.usage).toMatchObject({
      contextTokens: 1_234,
      contextWindow: 200_000,
      percent: 0.6,
      inputTokens: 1_000,
      outputTokens: 234,
      cachedReadTokens: 500,
      cost: { amount: 0.02, currency: "USD" },
      turnId: first.turn.id,
    });
    expect(typeof firstUsage.usage.eventSeq).toBe("number");
    expect(typeof firstUsage.usage.at).toBe("string");

    const second = await boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId, text: "second", requestId: "usage-second",
    }) as { turn: { id: string } };
    await waitForTerminal(boot, threadId, second.turn.id);

    const latest = await boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId,
    }) as { usage: Record<string, unknown> };
    expect(latest.usage).toMatchObject({ contextTokens: 2_000, contextWindow: 200_000, percent: 1, turnId: second.turn.id });
    const earlier = await boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId, runId: first.turn.id,
    }) as { usage: Record<string, unknown> };
    expect(earlier.usage).toMatchObject({ contextTokens: 1_234, turnId: first.turn.id });
    await expect(boot.rpc.dispatch("plugin.usage.get", {
      instanceId: INSTANCE, threadId, runId: "missing-run",
    })).resolves.toEqual({});
    await expect(boot.rpc.dispatch("plugin.usage.get", {
      instanceId: "remote-instance", threadId,
    })).rejects.toMatchObject({ code: "instance-mismatch" });

    const capabilities = await boot.rpc.dispatch("runtime.capabilities.get", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    }) as { commands: { items?: Array<Record<string, unknown>> } };
    expect(capabilities.commands.items).toEqual([
      { name: "fix", description: "Apply a fix", hasInput: true, kind: "command" },
    ]);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
