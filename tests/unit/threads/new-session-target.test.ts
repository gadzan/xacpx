import { afterEach, expect, test } from "bun:test";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel } from "../../../src/kernel/index";
import type { Context, XacpxKernel } from "../../../src/kernel/context";
import type { DbService, DbSession } from "../../../src/threads/db";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";

const open: XacpxKernel[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((kernel) => kernel.stop())); });

function runtimeEngine(overrides: Record<string, unknown> = {}) {
  return {
    start: () => {},
    dispose: async () => {},
    ensureSession: async () => {},
    prompt: async () => ({ text: "ok" }),
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
    ...overrides,
  };
}

async function setup(engine: Record<string, unknown>, onSetup?: (ctx: Context) => void) {
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => engine as never },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 } });
      await ctx.plugin(DefaultRouterPlugin);
      onSetup?.(ctx);
    },
  });
  open.push(kernel);
  return kernel;
}

async function waitTerminal(kernel: XacpxKernel, threadId: string, runId: string) {
  for (let index = 0; index < 400; index += 1) {
    const result = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId }) as {
      turn: { state: string };
    };
    if (result.turn.state === "terminal") return result;
    await Bun.sleep(5);
  }
  throw new Error("turn did not become terminal");
}

async function waitFor(check: () => boolean) {
  for (let index = 0; index < 400; index += 1) {
    if (check()) return;
    await Bun.sleep(5);
  }
  throw new Error("condition did not settle");
}

interface RpcThread {
  id: string;
  revision: number;
  nextSeq: number;
  executionInstanceId?: string;
  switchTarget?: { agent: string; model?: string; effort?: string; executionInstanceId?: string };
  hasConversation?: boolean;
}

test("created session target runs its first turn without a switch event or pending state", async () => {
  const prompts: EnginePromptInput[] = [];
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
  }));
  const target = { agent: "omp", model: "zhipu-coding-plan/glm-5.4", effort: "xhigh" };
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "omp",
    title: "New session",
    target,
  }) as { thread: RpcThread };

  expect(created.thread.switchTarget).toEqual(target);
  expect(created.thread.hasConversation).toBe(false);
  const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId: created.thread.id,
  }) as { events: Array<{ kind: string }> };
  expect(timeline.events.filter((event) => event.kind === "switch")).toEqual([]);

  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "hello",
    requestId: "fresh-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({ agent: target.agent, model: target.model, effort: target.effort });
  const after = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as { thread: RpcThread };
  expect(after.thread.hasConversation).toBe(true);
  expect(after.thread.switchTarget).toEqual(target);
});

test("changing a blank session target updates it directly and the first turn runs the changed target", async () => {
  const prompts: EnginePromptInput[] = [];
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
  }));
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "alpha",
    title: "Blank session",
    target: { agent: "alpha", model: "m-alpha", effort: "low" },
  }) as { thread: RpcThread };
  const changedTarget = { agent: "beta", model: "m-beta", effort: "high" };
  const switched = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: changedTarget,
    expectedRevision: created.thread.revision,
  }) as { thread: RpcThread };

  expect(switched.thread.switchTarget).toEqual(changedTarget);
  expect(switched.thread.hasConversation).toBe(false);
  expect(switched.thread.nextSeq).toBe(created.thread.nextSeq);
  const timeline = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId: created.thread.id,
  }) as { events: Array<{ kind: string }> };
  expect(timeline.events.filter((event) => event.kind === "switch")).toEqual([]);

  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "first message",
    requestId: "changed-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({ agent: changedTarget.agent, model: changedTarget.model, effort: changedTarget.effort });
});

test("an agent-only initial target stays visible and runs the first turn on that agent", async () => {
  const prompts: EnginePromptInput[] = [];
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
  }));
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "claude",
    title: "Agent only",
    target: { agent: "claude" },
  }) as { thread: RpcThread };
  expect(created.thread.switchTarget).toEqual({ agent: "claude" });
  expect(created.thread.hasConversation).toBe(false);

  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "hello claude",
    requestId: "agent-only-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({ agent: "claude" });
  const after = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as { thread: RpcThread };
  expect(after.thread.switchTarget).toEqual({ agent: "claude" });
  expect(after.thread.hasConversation).toBe(true);
});

test("a conversation switch keeps the running turn and next-turn/cancel semantics", async () => {
  const prompts: EnginePromptInput[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      if (prompts.length === 1) await firstGate;
      return { text: "ok" };
    },
  }));
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "alpha",
    title: "Existing session",
    target: { agent: "alpha", model: "m-initial" },
  }) as { thread: RpcThread };
  const first = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "first",
    requestId: "existing-1",
  }) as { turn: { id: string } };
  await waitFor(() => prompts.length === 1);

  const switched = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: { agent: "beta", model: "m-beta" },
  }) as { thread: RpcThread };
  expect(switched.thread.switchTarget).toEqual({ agent: "beta", model: "m-beta" });
  expect(prompts[0]).toMatchObject({ agent: "alpha", model: "m-initial" });

  releaseFirst();
  await waitTerminal(kernel, created.thread.id, first.turn.id);
  const switchedEvents = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId: created.thread.id,
  }) as { events: Array<{ kind: string; payload: Record<string, unknown> }> };
  expect(switchedEvents.events.some((event) => event.kind === "switch")).toBe(true);

  const second = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "second",
    requestId: "existing-2",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, second.turn.id);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toMatchObject({ agent: "beta", model: "m-beta" });

  const nextSwitch = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: { agent: "gamma", model: "m-gamma" },
  }) as { thread: RpcThread };
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: nextSwitch.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toEqual({ agent: "beta", model: "m-beta" });

  const third = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "third",
    requestId: "existing-3",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, third.turn.id);
  expect(prompts).toHaveLength(3);
  expect(prompts[2]).toMatchObject({ agent: "beta", model: "m-beta" });
});


test("existing botId profile keeps its own agent when create input.agent conflicts", async () => {
  const prompts: EnginePromptInput[] = [];
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
  }));
  await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    botId: "existing-bot",
    agent: "alpha",
    title: "Seed profile",
  });
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    botId: "existing-bot",
    agent: "beta",
    title: "Conflicting create",
  }) as { thread: RpcThread };
  expect(created.thread.switchTarget).toBeUndefined();
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "hello existing bot",
    requestId: "bot-conflict-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatchObject({ agent: "alpha" });
  const members = await kernel.rpc.dispatch("participants.list", { instanceId: "i1", threadId: created.thread.id }) as {
    members: Array<{ profileId: string; role: string }>;
  };
  expect(members.members).toHaveLength(1);
  expect(members.members[0]?.profileId).toBe("existing-bot");
});

test("explicit target on create still carries model and effort for an existing botId profile", async () => {
  const prompts: EnginePromptInput[] = [];
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
  }));
  await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    botId: "explicit-bot",
    agent: "alpha",
    title: "Seed profile",
  });
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    botId: "explicit-bot",
    agent: "alpha",
    target: { agent: "alpha", model: "m-explicit", effort: "high" },
    title: "Explicit target",
  }) as { thread: RpcThread };
  expect(created.thread.switchTarget).toEqual({ agent: "alpha", model: "m-explicit", effort: "high" });
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "explicit target",
    requestId: "bot-explicit-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
  expect(prompts[0]).toMatchObject({ agent: "alpha", model: "m-explicit", effort: "high" });
});

test("cancelling a pending switch restores an explicit initial target without stopping a running turn", async () => {
  const prompts: EnginePromptInput[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      if (prompts.length === 1) await firstGate;
      return { text: "ok" };
    },
  }));
  const initial = { agent: "gemini", model: "m-gemini", effort: "low" };
  const pending = { agent: "beta", model: "m-beta", effort: "high" };
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: initial,
    title: "Initial explicit",
  }) as { thread: RpcThread };
  const first = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "first",
    requestId: "cancel-initial-1",
  }) as { turn: { id: string } };
  await waitFor(() => prompts.length === 1);
  const switched = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: pending,
  }) as { thread: RpcThread };
  expect(switched.thread.switchTarget).toEqual(pending);
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: switched.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toEqual(initial);
  const refreshed = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as { thread: RpcThread };
  expect(refreshed.thread.switchTarget).toEqual(initial);
  releaseFirst();
  await waitTerminal(kernel, created.thread.id, first.turn.id);
  expect(prompts[0]).toMatchObject(initial);
  const second = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "second",
    requestId: "cancel-initial-2",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, second.turn.id);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toMatchObject(initial);
});

test("cancelling a chain of pending switches returns to the effective target; no prior target still clears", async () => {
  const prompts: EnginePromptInput[] = [];
  const kernel = await setup(runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; },
  }));
  const initial = { agent: "gemini", model: "m-gemini", effort: "low" };
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: initial,
    title: "Chain",
  }) as { thread: RpcThread };
  const first = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "first",
    requestId: "chain-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, first.turn.id);
  await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: { agent: "beta", model: "m-beta" },
  });
  const second = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: { agent: "gamma", model: "m-gamma" },
  }) as { thread: RpcThread };
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: second.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toEqual(initial);

  const plain = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    title: "No explicit target",
  }) as { thread: RpcThread };
  const plainFirst = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: plain.thread.id,
    text: "default",
    requestId: "plain-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, plain.thread.id, plainFirst.turn.id);
  const plainSwitch = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: plain.thread.id,
    target: { agent: "beta", model: "m-beta" },
  }) as { thread: RpcThread };
  const plainCancel = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: plain.thread.id,
    revision: plainSwitch.thread.revision,
  }) as { thread: RpcThread };
  expect(plainCancel.thread.switchTarget).toBeUndefined();
});

test("switch cancel without a pending switch keeps clearing the active target", async () => {
  const kernel = await setup(runtimeEngine({}));
  const initial = { agent: "gemini", model: "m-gemini", effort: "low" };
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: initial,
    title: "Active config",
  }) as { thread: RpcThread };
  const first = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "applied",
    requestId: "active-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, first.turn.id);
  const current = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as { thread: RpcThread };
  expect(current.thread.switchTarget).toEqual(initial);
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: current.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toBeUndefined();
});

test("threads.list does not scan event logs for historical threads", async () => {
  let db: DbService | undefined;
  const kernel = await setup(runtimeEngine({}), (ctx) => { db = ctx.db as unknown as DbService; });
  for (let index = 0; index < 4; index += 1) {
    const created = await kernel.rpc.dispatch("threads.create", {
      instanceId: "i1",
      kind: "session",
      agent: "alpha",
      target: { agent: "alpha", model: "m" },
      title: `Historical ${index}`,
    }) as { thread: RpcThread };
    const sent = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId: created.thread.id,
      text: `history ${index}`,
      requestId: `history-${index}`,
    }) as { turn: { id: string } };
    await waitTerminal(kernel, created.thread.id, sent.turn.id);
  }
  expect(db).toBeDefined();
  let eventQueries = 0;
  const original = db!.transaction.bind(db!);
  db!.transaction = <T,>(fn: (sql: DbSession) => T, mode?: "deferred" | "immediate"): T => original((session) => {
    const count = (sql: string): void => { if (/\bFROM\s+events\b/i.test(sql)) eventQueries += 1; };
    const wrapped: DbSession = {
      exec: (sql) => session.exec(sql),
      run: (sql, params) => { count(sql); return session.run(sql, params); },
      get: <U,>(sql: string, params?: ReadonlyArray<string | number | bigint | null>) => { count(sql); return session.get<U>(sql, params); },
      all: <U,>(sql: string, params?: ReadonlyArray<string | number | bigint | null>) => { count(sql); return session.all<U>(sql, params); },
    };
    return fn(wrapped);
  }, mode);
  const page = await kernel.rpc.dispatch("threads.list", { instanceId: "i1", kind: "session", limit: 50 }) as {
    items: RpcThread[];
  };
  expect(page.items.length).toBeGreaterThanOrEqual(4);
  expect(eventQueries).toBe(0);
});


test("clear resets pending switch history so cancel never restores a pre-clear target", async () => {
  const kernel = await setup(runtimeEngine({}));
  const initial = { agent: "gemini", model: "m-gemini", effort: "low" };
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: initial,
    title: "Clear boundary",
  }) as { thread: RpcThread };
  const first = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "first",
    requestId: "clear-boundary-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, first.turn.id);
  const pending = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: { agent: "beta", model: "m-beta" },
  }) as { thread: RpcThread };
  const cleared = await kernel.rpc.dispatch("threads.update", {
    instanceId: "i1",
    threadId: created.thread.id,
    settings: { clear: true },
    expectedRevision: pending.thread.revision,
  }) as { thread: RpcThread };
  expect(cleared.thread.switchTarget).toBeUndefined();
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: cleared.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toBeUndefined();
});

test("clear then a new initial target is cleared by cancel without reviving pre-clear history", async () => {
  const kernel = await setup(runtimeEngine({}));
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: { agent: "gemini", model: "m-gemini", effort: "low" },
    title: "Clear then initial",
  }) as { thread: RpcThread };
  const first = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "first",
    requestId: "clear-initial-1",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, first.turn.id);
  const pending = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: { agent: "beta", model: "m-beta" },
  }) as { thread: RpcThread };
  const cleared = await kernel.rpc.dispatch("threads.update", {
    instanceId: "i1",
    threadId: created.thread.id,
    settings: { clear: true },
    expectedRevision: pending.thread.revision,
  }) as { thread: RpcThread };
  const fresh = { agent: "claude", model: "m-claude" };
  const reset = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId: created.thread.id,
    target: fresh,
    expectedRevision: cleared.thread.revision,
  }) as { thread: RpcThread };
  expect(reset.thread.switchTarget).toEqual(fresh);
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: reset.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toBeUndefined();
});

function seedLegacySwitchEvents(
  db: DbService,
  threadId: string,
  events: Array<{ kind: string; payload: Record<string, unknown> }>,
  pendingTarget: Record<string, unknown>,
): void {
  db.transaction((session) => {
    const row = session.get<{ next_seq: number }>("SELECT next_seq FROM threads WHERE id = ?", [threadId]);
    let seq = row?.next_seq ?? 0;
    const createdAt = new Date().toISOString();
    for (const event of events) {
      seq += 1;
      session.run(
        "INSERT INTO events(seq, thread_id, turn_id, work_item_id, kind, actor, payload_json, created_at) VALUES (?, ?, NULL, NULL, ?, 'system', ?, ?)",
        [seq, threadId, event.kind, JSON.stringify(event.payload), createdAt],
      );
    }
    session.run(
      "UPDATE threads SET next_seq = ?, revision = revision + 1, switch_target_json = ?, policy_json = ? WHERE id = ?",
      [seq, JSON.stringify(pendingTarget), JSON.stringify({ switch: pendingTarget }), threadId],
    );
  }, "immediate");
}

test("legacy pending event without previous restores the switch applied at turn.started, not the older message target", async () => {
  let db: DbService | undefined;
  const kernel = await setup(runtimeEngine({}), (ctx) => { db = ctx.db as unknown as DbService; });
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: { agent: "gemini", model: "m-gemini", effort: "low" },
    title: "Legacy order",
  }) as { thread: RpcThread };
  expect(db).toBeDefined();
  seedLegacySwitchEvents(db!, created.thread.id, [
    { kind: "message", payload: { text: "M2", metadata: { target: { agent: "alpha", model: "m-a" } } } },
    { kind: "switch.set", payload: { target: { agent: "beta", model: "m-b" } } },
    { kind: "turn.started", payload: { attemptId: "old-attempt" } },
    { kind: "switch.set", payload: { target: { agent: "gamma", model: "m-c" } } },
  ], { agent: "gamma", model: "m-c" });
  const current = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as { thread: RpcThread };
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: current.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toEqual({ agent: "beta", model: "m-b" });
});

test("legacy pending fallback does not cross a cancelled switch boundary", async () => {
  let db: DbService | undefined;
  const kernel = await setup(runtimeEngine({}), (ctx) => { db = ctx.db as unknown as DbService; });
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "session",
    agent: "gemini",
    target: { agent: "gemini", model: "m-gemini", effort: "low" },
    title: "Legacy cancelled boundary",
  }) as { thread: RpcThread };
  expect(db).toBeDefined();
  seedLegacySwitchEvents(db!, created.thread.id, [
    { kind: "message", payload: { text: "M2", metadata: { target: { agent: "alpha", model: "m-a" } } } },
    { kind: "switch.set", payload: { target: { agent: "beta", model: "m-b" } } },
    { kind: "switch.cancelled", payload: {} },
    { kind: "turn.started", payload: { attemptId: "old-attempt" } },
    { kind: "switch.set", payload: { target: { agent: "gamma", model: "m-c" } } },
  ], { agent: "gamma", model: "m-c" });
  const current = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId: created.thread.id }) as { thread: RpcThread };
  const cancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    revision: current.thread.revision,
  }) as { thread: RpcThread };
  expect(cancelled.thread.switchTarget).toBeUndefined();
});
