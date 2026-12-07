import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import type { EngineListInput, EnginePromptInput, EngineSessionInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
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

test("native sessions list, attach, resume on each turn, and roll back a failed attach", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-native-sessions-"));
  const resumes: Array<EngineSessionInput & { agentSessionId: string }> = [];
  const prompts: EnginePromptInput[] = [];
  let deletes = 0;
  const engine = {
    start() {},
    async dispose() {},
    async listAgentSessions(input: EngineListInput) {
      return {
        source: "agent" as const,
        cwd: input.cwd,
        sessions: [{ sessionId: "native-1", title: "Existing native session", cwd: input.cwd, updatedAt: "2026-01-01T00:00:00.000Z" }],
      };
    },
    async resumeAgentSession(input: EngineSessionInput & { agentSessionId: string }) {
      if (input.agentSessionId === "native-fail") throw new Error("resume rejected");
      resumes.push(input);
      return {};
    },
    async getAgentSessionId(input: EngineSessionInput) {
      return { agentSessionId: input.name.startsWith("fail") ? "native-1" : "native-1" };
    },
    async deleteSession() { deletes += 1; return {}; },
    async prompt(input: EnginePromptInput) {
      prompts.push(input);
      return { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike & {
    listAgentSessions(input: EngineListInput): Promise<unknown>;
    resumeAgentSession(input: EngineSessionInput & { agentSessionId: string }): Promise<unknown>;
    getAgentSessionId(input: EngineSessionInput): Promise<{ agentSessionId: string }>;
    deleteSession(input: EngineSessionInput): Promise<unknown>;
    prompt(input: EnginePromptInput): Promise<{ text: string }>;
  };
  const boot = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => engine },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const before = await boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    }) as { supported: boolean; sessions: Array<Record<string, unknown>> };
    expect(before.supported).toBe(true);
    expect(before.sessions).toEqual([{
      sessionId: "native-1",
      title: "Existing native session",
      summary: "Existing native session",
      updatedAt: "2026-01-01T00:00:00.000Z",
      cwd: root,
    }]);
    await expect(boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: "remote-instance", agent: "codex", workspace: "home",
    })).rejects.toMatchObject({ code: "instance-mismatch" });

    const attached = await boot.rpc.dispatch("plugin.native_sessions.attach", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-1", title: "Attached native", model: "gpt-native",
    }) as { thread: { id: string }; created: boolean; agentSessionId: string };
    expect(attached).toMatchObject({ created: true, agentSessionId: "native-1" });
    const threadId = attached.thread.id;

    const duplicate = await boot.rpc.dispatch("plugin.native_sessions.attach", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-1", title: "Ignored",
    }) as { thread: { id: string }; created: boolean };
    expect(duplicate).toMatchObject({ created: false, thread: { id: threadId } });

    const after = await boot.rpc.dispatch("plugin.native_sessions.list", {
      instanceId: INSTANCE, agent: "codex", workspace: "home",
    }) as { sessions: Array<Record<string, unknown>> };
    expect(after.sessions[0]).toMatchObject({ sessionId: "native-1", attachedThreadId: threadId });

    const sent = await boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId, text: "continue native", requestId: "native-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(boot, threadId, sent.turn.id);
    expect(resumes.length).toBeGreaterThanOrEqual(2);
    expect(resumes.at(-1)).toMatchObject({ agentSessionId: "native-1", agent: "codex", cwd: root, model: "gpt-native" });
    expect(prompts.at(-1)).toMatchObject({ agent: "codex", text: "continue native", model: "gpt-native" });

    const core = (boot as unknown as {
      threads: { core: { clear(threadId: string): unknown; getThread(threadId: string): { policy: Record<string, unknown> } } };
    }).threads.core;
    core.clear(threadId);
    expect(core.getThread(threadId).policy.nativeSession).toBeUndefined();

    await expect(boot.rpc.dispatch("plugin.native_sessions.attach", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-fail", title: "Broken native",
    })).rejects.toThrow("resume rejected");
    expect(deletes).toBeGreaterThanOrEqual(1);
    const listed = await boot.rpc.dispatch("threads.list", { instanceId: INSTANCE }) as {
      items: Array<{ title?: string }>;
    };
    expect(listed.items.some((thread) => thread.title === "Broken native")).toBe(false);
  } finally {
    await boot.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});
