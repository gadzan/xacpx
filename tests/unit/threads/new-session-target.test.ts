import { afterEach, expect, test } from "bun:test";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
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

async function setup(engine: Record<string, unknown>) {
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => engine as never },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 } });
      await ctx.plugin(DefaultRouterPlugin);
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
  expect(cancelled.thread.switchTarget).toBeUndefined();

  const third = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "third",
    requestId: "existing-3",
  }) as { turn: { id: string } };
  await waitTerminal(kernel, created.thread.id, third.turn.id);
  expect(prompts).toHaveLength(3);
  expect(prompts[2]?.agent).toBe("alpha");
});
