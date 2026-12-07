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

test("a cleared native attachment does not resume the old session after a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-native-sessions-restart-"));
  const lists = (input: EngineListInput) => ({
    source: "agent" as const,
    cwd: input.cwd,
    sessions: [{ sessionId: "native-restart", title: "Restart native", cwd: input.cwd }],
  });
  const first = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: {
      createEngine: () => ({
        start() {},
        async dispose() {},
        async listAgentSessions(input: EngineListInput) { return lists(input); },
        async resumeAgentSession() { return {}; },
        async getAgentSessionId() { return { agentSessionId: "native-restart" }; },
        async deleteSession() { return {}; },
        async prompt() { return { text: "ok" }; },
        async cancel() { return { cancelled: true, message: "cancelled" }; },
      }),
    },
    scheduler: false,
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  let threadId = "";
  try {
    const attached = await first.rpc.dispatch("plugin.native_sessions.attach", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-restart", title: "Restart attach",
    }) as { thread: { id: string } };
    threadId = attached.thread.id;
    const core = (first as unknown as { threads: { core: { clear(threadId: string): unknown } } }).threads.core;
    core.clear(threadId);
  } finally {
    await first.stop();
  }

  const ensures: string[] = [];
  const resumes: string[] = [];
  const second = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: {
      createEngine: () => ({
        start() {},
        async dispose() {},
        async listAgentSessions(input: EngineListInput) { return lists(input); },
        async ensureSession(input: EngineSessionInput) { ensures.push(input.logicalSessionId); return {}; },
        async resumeAgentSession(input: EngineSessionInput & { agentSessionId: string }) { resumes.push(input.agentSessionId); return {}; },
        async getAgentSessionId() { return { agentSessionId: "native-restart" }; },
        async deleteSession() { return {}; },
        async prompt(input: EnginePromptInput) { return { text: input.text }; },
        async cancel() { return { cancelled: true, message: "cancelled" }; },
      }),
    },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  try {
    const sent = await second.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId, text: "restart after clear", requestId: "native-restart-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(second, threadId, sent.turn.id);
    expect(ensures.at(-1)).toContain(":clear:1");
    expect(resumes).toEqual([]);
  } finally {
    await second.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

test("native sessions list, attach, resume on each turn, and roll back a failed attach", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-native-sessions-"));
  const resumes: Array<EngineSessionInput & { agentSessionId: string }> = [];
  const ensures: EngineSessionInput[] = [];
  const prompts: EnginePromptInput[] = [];
  let deletes = 0;
  let lastResumeId: string | undefined;
  const engine = {
    start() {},
    async dispose() {},
    async listAgentSessions(input: EngineListInput) {
      return {
        source: "agent" as const,
        cwd: input.cwd,
        sessions: [
          { sessionId: "native-1", title: "Existing native session", cwd: input.cwd, updatedAt: "2026-01-01T00:00:00.000Z" },
          { sessionId: "native-fail", title: "Failing native session", cwd: input.cwd },
          { sessionId: "native-fallback", title: "Fallback native session", cwd: input.cwd },
          { sessionId: "native-concurrent", title: "Concurrent native session", cwd: input.cwd },
          { sessionId: "native-wrong", title: "Wrong workspace", cwd: join(input.cwd, "..", "elsewhere") },
        ],
      };
    },
    async resumeAgentSession(input: EngineSessionInput & { agentSessionId: string }) {
      if (input.agentSessionId === "native-fail") throw new Error("resume rejected");
      if (input.agentSessionId === "native-concurrent") await Bun.sleep(25);
      lastResumeId = input.agentSessionId === "native-fallback" ? "different-native" : input.agentSessionId;
      resumes.push(input);
      return {};
    },
    async getAgentSessionId() {
      return { agentSessionId: lastResumeId };
    },
    async ensureSession(input: EngineSessionInput) { ensures.push(input); return {}; },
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
    ensureSession(input: EngineSessionInput): Promise<unknown>;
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
    expect(before.sessions).toContainEqual({
      sessionId: "native-1",
      title: "Existing native session",
      summary: "Existing native session",
      updatedAt: "2026-01-01T00:00:00.000Z",
      cwd: root,
    });
    expect(before.sessions.map((session) => session.sessionId)).not.toContain("native-wrong");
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
    expect(after.sessions.find((session) => session.sessionId === "native-1")).toMatchObject({
      sessionId: "native-1", attachedThreadId: threadId,
    });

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
    const resumesAfterClear = resumes.length;
    const afterClear = await boot.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId, text: "after clear", requestId: "native-after-clear",
    }) as { turn: { id: string } };
    await waitForTerminal(boot, threadId, afterClear.turn.id);
    expect(resumes.length).toBe(resumesAfterClear);
    expect(ensures.at(-1)?.logicalSessionId).toContain(":clear:1");
    expect(prompts.at(-1)).toMatchObject({ text: "after clear", logicalSessionId: expect.stringContaining(":clear:1") });

    await expect(boot.rpc.dispatch("plugin.native_sessions.attach", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-wrong", title: "Wrong workspace",
    })).rejects.toMatchObject({ code: "native-session-workspace-mismatch" });
    await expect(boot.rpc.dispatch("plugin.native_sessions.attach", {
      instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-fallback", title: "Fallback native",
    })).rejects.toMatchObject({ code: "native-session-attach-mismatch" });

    const concurrent = await Promise.all([
      boot.rpc.dispatch("plugin.native_sessions.attach", {
        instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-concurrent", title: "Concurrent native",
      }),
      boot.rpc.dispatch("plugin.native_sessions.attach", {
        instanceId: INSTANCE, agent: "codex", workspace: "home", agentSessionId: "native-concurrent", title: "Concurrent duplicate",
      }),
    ]) as Array<{ thread: { id: string }; created: boolean }>;
    expect(concurrent.filter((result) => result.created)).toHaveLength(1);
    expect(concurrent[0]!.thread.id).toBe(concurrent[1]!.thread.id);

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
