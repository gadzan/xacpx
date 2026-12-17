import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import type { Claim } from "../../../src/threads/types";
import { createXacpxKernel, type CreateXacpxKernelOptions } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { MAX_HOOK_INPUT_CHARS, ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import type { Fiber } from "cordis";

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

async function setup(
  engine: Record<string, unknown>,
  scheduler: Record<string, unknown> = {},
): Promise<{ kernel: XacpxKernel; fiber: Fiber; plugin: ThreadsPlugin }> {
  let fiber!: Fiber;
  let plugin!: ThreadsPlugin;
  const options: CreateXacpxKernelOptions = {
    runtime: { createEngine: () => engine as never },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      fiber = await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 5, leaseMs: 20, maxConcurrent: 2, ...scheduler } });
      plugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
      await ctx.plugin(DefaultRouterPlugin);
    },
  };
  const kernel = await createXacpxKernel(options);
  open.push(kernel);
  return { kernel, fiber, plugin };
}

async function createThread(kernel: XacpxKernel, agent = "alpha") {
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "direct", agent }) as {
    thread: { id: string };
  };
  return created.thread.id;
}

async function send(kernel: XacpxKernel, threadId: string, text: string, requestId: string, extra: Record<string, unknown> = {}) {
  return await kernel.rpc.dispatch("turns.send", { instanceId: "i1", threadId, text, requestId, ...extra }) as {
    turn: { id: string };
    event: { payload: Record<string, unknown> };
  };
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

async function waitInteractionClosed(kernel: XacpxKernel, id: string): Promise<boolean> {
  for (let index = 0; index < 400; index += 1) {
    const result = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
      interactions: Array<{ id: string; status: string }>;
    };
    const entry = result.interactions.find((interaction) => interaction.id === id);
    if (entry !== undefined && entry.status !== "open") return true;
    await Bun.sleep(5);
  }
  return false;
}

async function waitOpenInteraction(kernel: XacpxKernel, id: string) {
  for (let index = 0; index < 400; index += 1) {
    const result = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
      interactions: Array<{ id: string; status: string }>;
    };
    if (result.interactions.some((interaction) => interaction.id === id && interaction.status === "open")) return;
    await Bun.sleep(5);
  }
  throw new Error("interaction did not open");
}

test("scheduler keeps a long prompt leased and forwards target, media, and one direct member", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      await Bun.sleep(70);
      return { text: "ok" };
    },
  });
  const { kernel } = await setup(engine);
  const threadId = await createThread(kernel);
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta", role: "member" });
  await kernel.rpc.dispatch("threads.switch.set", { instanceId: "i1", threadId, target: { agent: "alpha", model: "stale-model" } });
  const sent = await send(kernel, threadId, "long prompt", "long-1", {
    target: { agent: "beta", model: "B", effort: "high" },
    attachments: [{ id: "att-1", filename: "image.png", mimeType: "image/png", size: 4, kind: "image", filePath: join(process.cwd(), "AGENTS.md") }],
  });
  await waitTerminal(kernel, threadId, sent.turn.id);
  const trace = await kernel.rpc.dispatch("turns.trace.get", { instanceId: "i1", threadId, runId: sent.turn.id }) as {
    recordingState: string;
  };
  expect(prompts).toHaveLength(1);
  expect(prompts[0]?.agent).toBe("beta");
  expect(prompts[0]?.model).toBe("B");
  expect(prompts[0]?.effort).toBe("high");
  expect(prompts[0]?.interactionId).toContain(`${threadId}:${sent.turn.id}`);
  expect(prompts[0]?.media).toEqual([{ type: "image", filePath: join(process.cwd(), "AGENTS.md"), mimeType: "image/png", fileName: "image.png" }]);
  // The scheduler is a structured consumer: tool calls must arrive as
  // prompt.tool_event frames instead of being folded into markdown segments.
  expect(prompts[0]?.toolEventMode).toBe("structured");
  expect(prompts[0]?.toolEvents).toBe(true);
  expect(trace.recordingState).toBe("complete");
});

test("concurrent roundtable members publish every turn.started and turn.settled frame exactly once", async () => {
  const waiting = new Map<string, () => void>();
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput, onEvent?: (event: unknown) => void) => {
      onEvent?.({ type: "prompt.segment", text: `work:${input.agent}` });
      await new Promise<void>((resolve) => {
        waiting.set(input.agent, resolve);
        if (waiting.size === 2) setTimeout(() => { for (const release of [...waiting.values()]) release(); }, 0);
      });
      onEvent?.({ type: "prompt.segment", text: `done:${input.agent}` });
      return { text: `ok:${input.agent}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 2 });
  // Hold both settle notifications open so the two settle commits interleave
  // before either writer publishes, reproducing the real concurrent race.
  kernel.on("thread/work-item.settled", async () => { await Bun.sleep(10); });
  const frames: Array<{
    type: string;
    event: { kind: string; seq: number; workItemId?: string; payload?: Record<string, unknown> };
  }> = [];
  kernel.on("thread.event", (event) => { frames.push(event as never); });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  const threadId = created.thread.id;
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId, collaboration: "roundtable" });
  const sent = await send(kernel, threadId, "roundtable", "concurrent-frames-1");
  await waitTerminal(kernel, threadId, sent.turn.id);
  const threadEvents = () => frames.filter((frame) => frame.type === "thread.event").map((frame) => frame.event);
  for (let index = 0; index < 100; index += 1) {
    const settled = threadEvents().filter((event) => event.kind === "lifecycle" && event.payload?.action === "turn.settled");
    if (settled.length >= 2) break;
    await Bun.sleep(5);
  }
  const events = threadEvents();
  const startedFrames = events.filter((event) => event.kind === "lifecycle" && event.payload?.action === "turn.started");
  const settledFrames = events.filter((event) => event.kind === "lifecycle" && event.payload?.action === "turn.settled");
  expect(startedFrames).toHaveLength(2);
  expect(new Set(startedFrames.map((event) => event.workItemId)).size).toBe(2);
  expect(settledFrames).toHaveLength(2);
  expect(new Set(settledFrames.map((event) => event.workItemId)).size).toBe(2);
  const traces = events.filter((event) => event.kind === "trace");
  const streamTexts = traces.flatMap((event) => {
    const stream = (event.payload?.stream ?? {}) as { text?: unknown };
    return typeof stream.text === "string" ? [stream.text] : [];
  });
  expect(streamTexts).toEqual(expect.arrayContaining(["work:alpha", "work:beta", "done:alpha", "done:beta"]));
  const seqs = events.map((event) => event.seq);
  expect(new Set(seqs).size).toBe(seqs.length);
  // Trace payloads name their member so live and historical rows agree.
  expect(traces.every((event) => typeof event.payload?.memberId === "string" && event.payload.memberId.length > 0)).toBe(true);
});

test("a direct thread with two leads still runs one prompt", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = runtimeEngine({ prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; } });
  const { kernel } = await setup(engine);
  const threadId = await createThread(kernel);
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta", role: "lead" });
  const sent = await send(kernel, threadId, "single", "single-1");
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(prompts).toHaveLength(1);
});

test("runtime permission callbacks become thread interactions and respond resolves them", async () => {
  let outcome: string | undefined;
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      const answer = await (engine.options as { onPermissionRequest: (payload: unknown) => Promise<{ outcome: string }> }).onPermissionRequest({
        logicalSessionId: input.logicalSessionId,
        requestId: "perm-1",
        title: "Allow tool?",
      });
      outcome = answer.outcome;
      return { text: "approved" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "needs permission", "perm-req");
  await waitOpenInteraction(kernel, "perm-1");
  await kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-1", answer: "allow_once" });
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(outcome).toBe("allow_once");
});

test("cancelling an old run does not abort a newer run and cross-thread run ids are rejected", async () => {
  const cancels: string[] = [];
  let release: (() => void) | undefined;
  let prompts = 0;
  const engine = runtimeEngine({
    prompt: async () => {
      prompts += 1;
      if (prompts > 1) await new Promise<void>((resolve) => { release = resolve; });
      return { text: `prompt-${prompts}` };
    },
    cancel: async (input: { name: string }) => {
      cancels.push(input.name);
      release?.();
      return { cancelled: true, message: "cancelled" };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  const first = await send(kernel, threadId, "first", "first");
  await waitTerminal(kernel, threadId, first.turn.id);
  const second = await send(kernel, threadId, "second", "second");
  for (let index = 0; index < 200 && prompts < 2; index += 1) await Bun.sleep(5);
  expect(prompts).toBe(2);

  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId, runId: first.turn.id });
  expect(cancels).toEqual([]);
  const stillRunning = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId: second.turn.id }) as {
    turn: { state: string };
  };
  expect(stillRunning.turn.state).toBe("running");

  const otherThread = await createThread(kernel);
  await expect(kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId: otherThread, runId: second.turn.id }))
    .rejects.toThrow("turn not found");
  release?.();
  await waitTerminal(kernel, threadId, second.turn.id);
});

test("after-turn waits for the authoritative turn terminal state", async () => {
  let release: (() => void) | undefined;
  let prompts = 0;
  const afterTurns: Array<{ status: string }> = [];
  const engine = runtimeEngine({
    prompt: async () => {
      prompts += 1;
      if (prompts > 1) await new Promise<void>((resolve) => { release = resolve; });
      return { text: "ok" };
    },
  });
  const { kernel } = await setup(engine);
  kernel.on("thread/after-turn", (event) => { afterTurns.push({ status: event.status }); });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId: created.thread.id, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId: created.thread.id, collaboration: "roundtable" });
  const sent = await send(kernel, created.thread.id, "roundtable", "roundtable-1");
  for (let index = 0; index < 200 && prompts < 2; index += 1) await Bun.sleep(5);
  await Bun.sleep(40);
  expect(prompts).toBe(2);
  expect(afterTurns).toEqual([]);
  release?.();
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
  expect(afterTurns).toEqual([{ status: "completed" }]);
});

test("cancelling a roundtable aborts every member session", async () => {
  const rejects = new Map<string, (error: Error) => void>();
  const cancels: string[] = [];
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => await new Promise((_, reject) => { rejects.set(input.logicalSessionId!, reject); }),
    cancel: async (input: { logicalSessionId?: string }) => {
      cancels.push(input.logicalSessionId ?? "");
      rejects.get(input.logicalSessionId ?? "")?.(new Error("cancelled"));
      return { cancelled: true, message: "cancelled" };
    },
  });
  const { kernel } = await setup(engine);
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId: created.thread.id, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId: created.thread.id, collaboration: "roundtable" });
  const sent = await send(kernel, created.thread.id, "roundtable", "roundtable-2");
  for (let index = 0; index < 200 && rejects.size < 2; index += 1) await Bun.sleep(5);
  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId: created.thread.id, runId: sent.turn.id });
  expect(cancels).toHaveLength(2);
  await waitTerminal(kernel, created.thread.id, sent.turn.id);
});

test("same-session turns serialize so cancelling the queued run cannot abort the active one", async () => {
  const prompts: EnginePromptInput[] = [];
  let release: (() => void) | undefined;
  const cancels: string[] = [];
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => { prompts.push(input); await new Promise<void>((resolve) => { release = resolve; }); return { text: "ok" }; },
    cancel: async (input: { logicalSessionId?: string }) => { cancels.push(input.logicalSessionId ?? ""); return { cancelled: true, message: "cancelled" }; },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 2 });
  const threadId = await createThread(kernel);
  const first = await send(kernel, threadId, "first", "serial-1");
  for (let index = 0; index < 200 && prompts.length < 1; index += 1) await Bun.sleep(5);
  const second = await send(kernel, threadId, "second", "serial-2");
  await Bun.sleep(30);
  expect(prompts).toHaveLength(1);
  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId, runId: second.turn.id });
  expect(cancels).toEqual([]);
  release?.();
  await waitTerminal(kernel, threadId, first.turn.id);
  await Bun.sleep(20);
  expect(prompts).toHaveLength(1);
});

test("cancelled interactions are closed and no longer answerable", async () => {
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      await (engine.options as { onPermissionRequest: (payload: unknown) => Promise<unknown> }).onPermissionRequest({
        logicalSessionId: input.logicalSessionId, requestId: "perm-cancel", title: "Cancel me",
      });
      return { text: "cancelled" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "cancel interaction", "cancel-interaction");
  await waitOpenInteraction(kernel, "perm-cancel");
  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId, runId: sent.turn.id });
  for (let index = 0; index < 200; index += 1) {
    const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as { interactions: Array<{ id: string; status: string }> };
    if (listed.interactions.some((entry) => entry.id === "perm-cancel" && entry.status === "cancelled")) break;
    await Bun.sleep(5);
  }
  await expect(kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-cancel", answer: "allow_once" }))
    .rejects.toThrow("interaction is no longer open");
  await waitTerminal(kernel, threadId, sent.turn.id);
});

test("settling one group member keeps another member's pending permission open and answerable", async () => {
  let releaseAlpha: (() => void) | undefined;
  const alphaGate = new Promise<void>((resolve) => { releaseAlpha = resolve; });
  let betaOutcome: string | undefined;
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      if (input.agent === "beta") {
        const answer = await (engine.options as { onPermissionRequest: (payload: unknown) => Promise<{ outcome?: string }> }).onPermissionRequest({
          logicalSessionId: input.logicalSessionId,
          interactionId: input.interactionId,
          requestId: "perm-beta-shared-turn",
          title: "Allow beta tool?",
        });
        betaOutcome = answer.outcome;
        return { text: "beta done" };
      }
      await alphaGate;
      return { text: "alpha done" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel } = await setup(engine, { maxConcurrent: 2 });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  const threadId = created.thread.id;
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId, collaboration: "roundtable" });
  const sent = await send(kernel, threadId, "shared turn", "shared-permission-1");
  await waitOpenInteraction(kernel, "perm-beta-shared-turn");
  const opened = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; workItemId?: string; status: string }>;
  };
  const betaInteraction = opened.interactions.find((entry) => entry.id === "perm-beta-shared-turn");
  expect(betaInteraction?.status).toBe("open");
  releaseAlpha?.();
  let alphaSettled = false;
  for (let index = 0; index < 400 && !alphaSettled; index += 1) {
    const timeline = await kernel.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId, afterSeq: 0, limit: 200 }) as {
      events: Array<{ workItemId?: string; payload?: Record<string, unknown> }>;
    };
    alphaSettled = timeline.events.some((event) => event.payload?.action === "turn.settled" && event.workItemId !== betaInteraction?.workItemId);
    if (!alphaSettled) await Bun.sleep(5);
  }
  expect(alphaSettled).toBe(true);
  const afterAlpha = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(afterAlpha.interactions.find((entry) => entry.id === "perm-beta-shared-turn")?.status).toBe("open");
  expect(betaOutcome).toBeUndefined();
  const running = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId: sent.turn.id }) as { turn: { state: string } };
  expect(running.turn.state).toBe("running");
  await kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-beta-shared-turn", answer: "allow_once" });
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(betaOutcome).toBe("allow_once");
});

test("expired permission interactions are closed and removed from pending", async () => {
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      await (engine.options as { onPermissionRequest: (payload: unknown) => Promise<unknown> }).onPermissionRequest({
        logicalSessionId: input.logicalSessionId, interactionId: input.interactionId,
      });
      return { text: "timed out" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }), permissionRequestTimeoutMs: 20 };
  const { kernel, plugin } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "timeout", "timeout-1");
  await waitTerminal(kernel, threadId, sent.turn.id);
  const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(listed.interactions[0]?.status).toBe("expired");
  expect((plugin.scheduler as unknown as { pending: Map<string, unknown> }).pending.size).toBe(0);
});

test("cancelling during ensureSession prevents the prompt from starting", async () => {
  let release: (() => void) | undefined;
  let prompts = 0;
  const engine = runtimeEngine({
    ensureSession: async () => { await new Promise<void>((resolve) => { release = resolve; }); },
    prompt: async () => { prompts += 1; return { text: "unexpected" }; },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "ensure gated", "ensure-1");
  for (let index = 0; index < 200 && !release; index += 1) await Bun.sleep(5);
  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId, runId: sent.turn.id });
  release?.();
  await Bun.sleep(30);
  expect(prompts).toBe(0);
});

test("a switch target is used for acceptance and execution without a per-turn target", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = runtimeEngine({ prompt: async (input: EnginePromptInput) => { prompts.push(input); return { text: "ok" }; } });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  await kernel.rpc.dispatch("threads.switch.set", { instanceId: "i1", threadId, target: { agent: "beta" } });
  const sent = await send(kernel, threadId, "switch target", "switch-1");
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]?.agent).toBe("beta");
});

test("queue cancel clears a claimed attempt before it starts", async () => {
  let entered = false;
  let release: (() => void) | undefined;
  let prompts = 0;
  const engine = runtimeEngine({ prompt: async () => { prompts += 1; return { text: "unexpected" }; } });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  kernel.on("thread/turn.before", async () => { entered = true; await new Promise<void>((resolve) => { release = resolve; }); });
  const threadId = await createThread(kernel);
  await send(kernel, threadId, "claimed queue", "claimed-1");
  for (let index = 0; index < 200 && !entered; index += 1) await Bun.sleep(5);
  const queue = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as { items: Array<{ id: string }> };
  expect(queue.items).toHaveLength(1);
  await expect(kernel.rpc.dispatch("turns.queue.cancel", { instanceId: "i1", threadId, queueItemId: queue.items[0]!.id })).resolves.toEqual({ ok: true });
  release?.();
  await Bun.sleep(30);
  expect(prompts).toBe(0);
  await expect(kernel.rpc.dispatch("threads.archive", { instanceId: "i1", threadId, archived: true })).resolves.toBeDefined();
});

test("disposing ThreadsPlugin cancels a claim still awaiting the before-turn hook", async () => {
  let entered = false;
  let release: (() => void) | undefined;
  let prompts = 0;
  const engine = runtimeEngine({ prompt: async () => { prompts += 1; return { text: "unexpected" }; } });
  const { kernel, fiber } = await setup(engine);
  kernel.on("thread/turn.before", async () => { entered = true; await new Promise<void>((resolve) => { release = resolve; }); });
  const threadId = await createThread(kernel);
  await send(kernel, threadId, "blocked", "blocked-1");
  for (let index = 0; index < 200 && !entered; index += 1) await Bun.sleep(5);
  expect(entered).toBe(true);
  await fiber.dispose();
  release?.();
  await Bun.sleep(30);
  expect(prompts).toBe(0);
});

test("disposing ThreadsPlugin cancels an in-flight runtime prompt and unregisters RPCs", async () => {
  let rejectPrompt: ((error: Error) => void) | undefined;
  let promptStarted = false;
  let cancels = 0;
  const engine = runtimeEngine({
    prompt: async () => {
      promptStarted = true;
      return await new Promise((_, reject) => { rejectPrompt = reject; });
    },
    cancel: async () => {
      cancels += 1;
      rejectPrompt?.(new Error("cancelled"));
      return { cancelled: true, message: "cancelled" };
    },
  });
  const { kernel, fiber, plugin } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "pending", "pending");
  for (let index = 0; index < 200 && !promptStarted; index += 1) await Bun.sleep(5);
  expect(promptStarted).toBe(true);
  await fiber.dispose();
  expect(cancels).toBe(1);
  expect(kernel.rpc.has("threads.get")).toBe(false);
  expect((plugin.scheduler as unknown as { timer?: unknown }).timer).toBeUndefined();
  const status = plugin.db.transaction((db) => db.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [sent.turn.id])!.status, "deferred");
  expect(status).toBe("cancelled");
});

test("scheduler serializes same-member turns even when before-turn annotates logicalSessionId, without blocking another thread", async () => {
  const started: string[] = [];
  let releaseA: (() => void) | undefined;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      started.push(input.text);
      if (input.text === "turn-A") {
        await new Promise<void>((resolve) => { releaseA = resolve; });
      }
      return { text: `done:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 2 });
  // Match wave20-seamless-switch: stamp an engine-suffixed logicalSessionId on every turn.
  kernel.on("thread/turn.before", (event) => {
    event.annotations.logicalSessionId = `${event.threadId}:${event.memberId}:engine:alpha`;
  });

  const threadA = await createThread(kernel);
  const threadB = await createThread(kernel);

  const turnA = await send(kernel, threadA, "turn-A", "ser-a");
  for (let i = 0; i < 200 && !releaseA; i += 1) await Bun.sleep(5);
  expect(releaseA).toBeDefined();

  // Send a second turn on threadA while turnA is in flight, plus a turn on threadB.
  const turnB = await send(kernel, threadA, "turn-B", "ser-b");
  const turnC = await send(kernel, threadB, "turn-C", "ser-c");

  // threadB must not be blocked by threadA.
  await waitTerminal(kernel, threadB, turnC.turn.id);
  expect(started).toContain("turn-C");

  // Give the scheduler several ticks: turn-B must stay queued while turn-A runs.
  await Bun.sleep(40);
  expect(started).not.toContain("turn-B");
  const queue = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId: threadA }) as {
    items: Array<{ turnId: string; state: string }>;
  };
  expect(queue.items.find((item) => item.turnId === turnA.turn.id)?.state).toBe("running");
  expect(queue.items.find((item) => item.turnId === turnB.turn.id)?.state).toBe("queued");

  // Once turn-A finishes, turn-B runs and completes cleanly.
  releaseA!();
  await waitTerminal(kernel, threadA, turnA.turn.id);
  await waitTerminal(kernel, threadA, turnB.turn.id);
  expect(started).toEqual(["turn-A", "turn-C", "turn-B"]);
});

test("turns.queue.edit revises a queued human message in place, enforces unconsumed boundary, and respects idempotency", async () => {
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "first running turn") {
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 2 });
  const threadId = await createThread(kernel);

  const first = await send(kernel, threadId, "first running turn", "qe-1");
  for (let i = 0; i < 200 && !releaseFirst; i += 1) await Bun.sleep(5);
  expect(releaseFirst).toBeDefined();

  const second = await send(kernel, threadId, "second draft typo", "qe-2");
  const third = await send(kernel, threadId, "third queued message", "qe-3");
  const scheduled = await send(kernel, threadId, "cron prompt", "schedule:job-1:1000");

  const queueBefore = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; turnId: string; state: string }>;
  };
  const firstItem = queueBefore.items.find((item) => item.turnId === first.turn.id)!;
  const secondItem = queueBefore.items.find((item) => item.turnId === second.turn.id)!;
  const thirdItem = queueBefore.items.find((item) => item.turnId === third.turn.id)!;
  const scheduledItem = queueBefore.items.find((item) => item.turnId === scheduled.turn.id)!;

  expect(firstItem.state).toBe("running");
  expect(secondItem.state).toBe("queued");
  expect(thirdItem.state).toBe("queued");

  // Running work cannot be edited.
  await expect(kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: firstItem.id, text: "too late",
  })).rejects.toMatchObject({ code: "conflict" });

  // Scheduled turns cannot be edited from the queue.
  await expect(kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: scheduledItem.id, text: "tamper cron",
  })).rejects.toMatchObject({ code: "conflict" });

  // No-op edit does not append a revision event.
  const noop = await kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: secondItem.id, text: "second draft typo",
  }) as { ok: true; revision: number; event?: unknown };
  expect(noop).toMatchObject({ ok: true, revision: 0 });
  expect(noop.event).toBeUndefined();

  // Real edit appends message.revised with revision 1 and supports idempotent requestId replay.
  const edited = await kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: secondItem.id, text: "second draft corrected", requestId: "edit-req-1",
  }) as { ok: true; turnId: string; queueItemId: string; text: string; revision: number; event?: { id: string; kind: string; payload: Record<string, unknown> } };
  expect(edited).toMatchObject({
    ok: true,
    turnId: second.turn.id,
    queueItemId: secondItem.id,
    text: "second draft corrected",
    revision: 1,
  });
  expect(edited.event?.kind).toBe("lifecycle");
  expect(edited.event?.payload).toMatchObject({ action: "message.revised", text: "second draft corrected", revision: 1 });

  // Same requestId + same text replays without adding another event.
  const replay = await kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: secondItem.id, text: "second draft corrected", requestId: "edit-req-1",
  }) as { ok: true; revision: number; event?: { id: string } };
  expect(replay.revision).toBe(1);
  expect(replay.event?.id).toBe(edited.event?.id);

  // Same requestId + different text fails with fingerprint conflict.
  await expect(kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: secondItem.id, text: "different text", requestId: "edit-req-1",
  })).rejects.toMatchObject({ code: "conflict" });

  // Queue order is completely preserved.
  const queueAfter = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string }>;
  };
  expect(queueAfter.items.map((item) => item.id)).toEqual(queueBefore.items.map((item) => item.id));

  // Release first turn: second turn executes with the revised text, in original queue order.
  releaseFirst!();
  await waitTerminal(kernel, threadId, first.turn.id);
  await waitTerminal(kernel, threadId, second.turn.id);
  await waitTerminal(kernel, threadId, third.turn.id);
  await waitTerminal(kernel, threadId, scheduled.turn.id);
  expect(received).toEqual([
    "first running turn",
    "second draft corrected",
    "third queued message",
    "cron prompt",
  ]);
});

test("turns.queue.move reorders queued turns and the scheduler executes them in the new order", async () => {
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  let enteredFirst = false;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "first running turn") {
        enteredFirst = true;
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  const otherThreadId = await createThread(kernel);

  const first = await send(kernel, threadId, "first running turn", "qm-1");
  for (let i = 0; i < 200 && !enteredFirst; i += 1) await Bun.sleep(5);
  expect(enteredFirst).toBe(true);

  const a = await send(kernel, threadId, "queued A", "qm-2");
  const b = await send(kernel, threadId, "queued B", "qm-3");
  const c = await send(kernel, threadId, "queued C", "qm-4");
  const other = await send(kernel, otherThreadId, "other thread queued", "qm-other");

  const listIds = async (tid: string) => {
    const listed = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId: tid }) as {
      items: Array<{ id: string; turnId: string; state: string }>;
    };
    return listed.items;
  };
  const before = await listIds(threadId);
  const byTurn = (items: Awaited<ReturnType<typeof listIds>>, turnId: string) => items.find((item) => item.turnId === turnId)!;
  const firstItem = byTurn(before, first.turn.id);
  const aItem = byTurn(before, a.turn.id);
  const bItem = byTurn(before, b.turn.id);
  const cItem = byTurn(before, c.turn.id);
  const otherItem = byTurn(await listIds(otherThreadId), other.turn.id);
  expect(firstItem.state).toBe("running");
  expect(before.map((item) => item.turnId)).toEqual([first.turn.id, a.turn.id, b.turn.id, c.turn.id]);

  // Guards: running / not-found / cross-thread / cancelled / negative index.
  await expect(kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: firstItem.id, targetIndex: 0,
  })).rejects.toMatchObject({ code: "conflict" });
  await expect(kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: "wi_missing", targetIndex: 0,
  })).rejects.toMatchObject({ code: "not-found" });
  await expect(kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: otherItem.id, targetIndex: 0,
  })).rejects.toMatchObject({ code: "not-found" });
  await expect(kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: cItem.id, targetIndex: -1,
  })).rejects.toThrow();

  await kernel.rpc.dispatch("turns.queue.cancel", { instanceId: "i1", threadId, queueItemId: bItem.id });
  await expect(kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: bItem.id, targetIndex: 0,
  })).rejects.toMatchObject({ code: "conflict" });

  // Move C to the front of the movable queue; the running turn is not counted.
  const moved = await kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: cItem.id, targetIndex: 0,
  }) as { items: Array<{ id: string; turnId: string; state: string }> };
  expect(moved.items.map((item) => item.turnId)).toEqual([first.turn.id, c.turn.id, a.turn.id]);
  expect(moved.items.map((item) => item.state)).toEqual(["running", "queued", "queued"]);
  const afterMove = await listIds(threadId);
  expect(afterMove.map((item) => item.turnId)).toEqual([first.turn.id, c.turn.id, a.turn.id]);

  // Oversized target clamps to the end of the movable range.
  const clamped = await kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: cItem.id, targetIndex: 99,
  }) as { items: Array<{ turnId: string }> };
  expect(clamped.items.map((item) => item.turnId)).toEqual([first.turn.id, a.turn.id, c.turn.id]);

  // Move it back to the front; execution must follow the final order exactly.
  await kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: cItem.id, targetIndex: 0,
  });
  releaseFirst!();
  await waitTerminal(kernel, threadId, first.turn.id);
  await waitTerminal(kernel, threadId, c.turn.id);
  await waitTerminal(kernel, threadId, a.turn.id);
  expect(received.filter((text) => text !== "other thread queued")).toEqual(["first running turn", "queued C", "queued A"]);
});

test("turns.queue.move rejects round>1 work and round-1 moves keep list order round-ascending", async () => {
  const prompts: string[] = [];
  let releaseRound1: (() => void) | undefined;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input.text);
      if (input.text === "roundtable turn") {
        await new Promise<void>((resolve) => { releaseRound1 = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  const threadId = created.thread.id;
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId, collaboration: "roundtable" });
  // Real 2-round routing: policy.settings.rounds is read by the thread
  // route when collaboration is roundtable (threads-plugin route()).
  await kernel.rpc.dispatch("threads.update", { instanceId: "i1", threadId, settings: { rounds: 2 } });
  const sent = await send(kernel, threadId, "roundtable turn", "qm-rt-1");
  for (let i = 0; i < 200 && !releaseRound1; i += 1) await Bun.sleep(5);
  expect(releaseRound1).toBeDefined();

  // With rounds=2 configured, routing materializes round-1 and round-2
  // work up front for every selected member.
  const listed = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; kind: string; state: string }>;
  };
  const round2 = listed.items.find((item) => item.kind === "roundtable")!;
  expect(round2).toBeDefined();
  expect(round2.state).toBe("queued");
  await expect(kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: round2.id, targetIndex: 0,
  })).rejects.toMatchObject({ code: "conflict" });

  // A second prompt turn queues its round-1 items behind the roundtable;
  // moving one of them must never surface it ahead of the round-2 items.
  const queued = await send(kernel, threadId, "queued after roundtable", "qm-rt-2");
  const before = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; turnId: string; kind: string }>;
  };
  const movable = before.items.find((item) => item.turnId === queued.turn.id)!;
  const moved = await kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: movable.id, targetIndex: 0,
  }) as { items: Array<{ turnId: string; kind: string }> };
  expect(moved.items[0]!.kind).toBe("member-turn");
  // Every round-1 item still precedes every round-2 item after the move.
  const kinds = moved.items.map((item) => item.kind);
  const lastRound1 = kinds.lastIndexOf("member-turn");
  const firstRound2 = kinds.indexOf("roundtable");
  expect(firstRound2).toBeGreaterThan(lastRound1);
  releaseRound1!();
  await Bun.sleep(120);
});

test("turns.queue.pause holds queued turns until resumed, auto-resets when the queue empties, and scopes by thread/instance", async () => {
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  let enteredFirst = false;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "pause running turn") {
        enteredFirst = true;
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  const otherThreadId = await createThread(kernel);

  const first = await send(kernel, threadId, "pause running turn", "qp-1");
  for (let i = 0; i < 200 && !enteredFirst; i += 1) await Bun.sleep(5);
  expect(enteredFirst).toBe(true);
  const a = await send(kernel, threadId, "pause queued A", "qp-2");
  const b = await send(kernel, threadId, "pause queued B", "qp-3");
  const other = await send(kernel, otherThreadId, "other thread turn", "qp-other");

  const listQueue = async (tid: string) => await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId: tid }) as {
    items: Array<{ id: string; turnId: string; state: string }>;
    paused?: boolean;
  };
  const before = await listQueue(threadId);
  const byTurn = (turnId: string) => before.items.find((item) => item.turnId === turnId)!;
  const aItem = byTurn(a.turn.id);
  const bItem = byTurn(b.turn.id);
  expect(before.paused).toBe(false);

  // Cross-thread / cross-instance pause attempts are not-found.
  const otherListed = await listQueue(otherThreadId);
  const otherItem = otherListed.items[0]!;
  await expect(kernel.rpc.dispatch("turns.queue.pause", {
    instanceId: "i1", threadId, queueItemId: otherItem.id, paused: true,
  } as never)).rejects.toThrow();
  await expect(kernel.rpc.dispatch("turns.queue.pause", {
    instanceId: "nope", threadId, paused: true,
  })).rejects.toMatchObject({ code: "not-found" });

  const pausedNow = await kernel.rpc.dispatch("turns.queue.pause", {
    instanceId: "i1", threadId, paused: true,
  }) as { paused: boolean; items: Array<{ turnId: string }> };
  expect(pausedNow.paused).toBe(true);
  expect(pausedNow.items.map((item) => item.turnId)).toEqual([first.turn.id, a.turn.id, b.turn.id]);
  expect((await listQueue(threadId)).paused).toBe(true);

  // Editing and reordering still work while paused.
  await kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: aItem.id, text: "pause queued A edited",
  });
  await kernel.rpc.dispatch("turns.queue.move", {
    instanceId: "i1", threadId, queueItemId: bItem.id, targetIndex: 0,
  });

  // Release the running turn: paused queue must NOT dispatch A/B, but the
  // unrelated thread completes normally.
  releaseFirst!();
  await waitTerminal(kernel, threadId, first.turn.id);
  await waitTerminal(kernel, otherThreadId, other.turn.id);
  await Bun.sleep(150);
  expect(received.filter((text) => text.startsWith("pause queued"))).toEqual([]);
  expect((await listQueue(threadId)).paused).toBe(true);

  // Resume: queued turns dispatch in the moved order with the edited text.
  const resumed = await kernel.rpc.dispatch("turns.queue.pause", {
    instanceId: "i1", threadId, paused: false,
  }) as { paused: boolean };
  expect(resumed.paused).toBe(false);
  await waitTerminal(kernel, threadId, b.turn.id);
  await waitTerminal(kernel, threadId, a.turn.id);
  expect(received.filter((text) => text.startsWith("pause queued"))).toEqual(["pause queued B", "pause queued A edited"]);
  expect((await listQueue(threadId)).paused).toBe(false);

  // Auto-reset: pausing then cancelling the last queued item clears the flag
  // so the next send executes without a manual resume.
  const gate = await send(kernel, threadId, "auto-reset gatekeeper", "qp-4");
  for (let i = 0; i < 200 && !received.includes("auto-reset gatekeeper"); i += 1) await Bun.sleep(5);
  const held = await send(kernel, threadId, "auto-reset held", "qp-5");
  await kernel.rpc.dispatch("turns.queue.pause", { instanceId: "i1", threadId, paused: true });
  const heldItem = (await listQueue(threadId)).items.find((item) => item.turnId === held.turn.id)!;
  await kernel.rpc.dispatch("turns.queue.cancel", { instanceId: "i1", threadId, queueItemId: heldItem.id });
  expect((await listQueue(threadId)).paused).toBe(false);
  const after = await send(kernel, threadId, "after auto-reset", "qp-6");
  await waitTerminal(kernel, threadId, gate.turn.id);
  await waitTerminal(kernel, threadId, after.turn.id);
  expect(received).toContain("after auto-reset");
});

test("turns.queue.merge combines adjacent queued human prompts atomically and guards scheduler/attachment/non-adjacent", async () => {
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  let enteredFirst = false;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "merge running turn") {
        enteredFirst = true;
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  const otherThreadId = await createThread(kernel);

  const first = await send(kernel, threadId, "merge running turn", "qmerge-1");
  for (let i = 0; i < 200 && !enteredFirst; i += 1) await Bun.sleep(5);
  expect(enteredFirst).toBe(true);
  const a = await send(kernel, threadId, "merge A original", "qmerge-2");
  const b = await send(kernel, threadId, "merge B body", "qmerge-3");
  const c = await send(kernel, threadId, "merge C body", "qmerge-4");
  const other = await send(kernel, otherThreadId, "other merge target", "qmerge-other");

  const listQueue = async (tid: string) => await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId: tid }) as {
    items: Array<{ id: string; turnId: string; state: string }>;
    paused?: boolean;
  };
  const before = await listQueue(threadId);
  const byTurn = (items: typeof before.items, turnId: string) => items.find((item) => item.turnId === turnId)!;
  const firstItem = byTurn(before.items, first.turn.id);
  const aItem = byTurn(before.items, a.turn.id);
  const bItem = byTurn(before.items, b.turn.id);
  const cItem = byTurn(before.items, c.turn.id);
  const otherItem = byTurn((await listQueue(otherThreadId)).items, other.turn.id);
  expect(firstItem.state).toBe("running");

  // Guards: duplicates, missing, cross-thread, running member, non-adjacent.
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [aItem.id, aItem.id],
  })).rejects.toMatchObject({ code: "invalid-argument" });
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [aItem.id, "wi_missing"],
  })).rejects.toMatchObject({ code: "not-found" });
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [aItem.id, otherItem.id],
  })).rejects.toMatchObject({ code: "not-found" });
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [firstItem.id, aItem.id],
  })).rejects.toMatchObject({ code: "conflict" });
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [aItem.id, cItem.id],
  })).rejects.toMatchObject({ code: "conflict" });
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "nope", threadId, queueItemIds: [aItem.id, bItem.id],
  })).rejects.toMatchObject({ code: "not-found" });

  // A is revised first; merge must inherit the revised text.
  await kernel.rpc.dispatch("turns.queue.edit", {
    instanceId: "i1", threadId, queueItemId: aItem.id, text: "A_edited",
  });
  // Input order reversed on purpose: queue order wins.
  const merged = await kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [bItem.id, aItem.id],
  }) as {
    keptQueueItemId: string; keptTurnId: string; text: string; revision: number;
    items: Array<{ id: string; turnId: string; state: string }>;
  };
  expect(merged.keptQueueItemId).toBe(aItem.id);
  expect(merged.keptTurnId).toBe(a.turn.id);
  expect(merged.text).toBe("A_edited\n\nmerge B body");
  expect(merged.revision).toBeGreaterThanOrEqual(2);
  expect(merged.items.map((item) => item.turnId)).toEqual([first.turn.id, a.turn.id, c.turn.id]);
  expect((await listQueue(threadId)).items.map((item) => item.turnId)).toEqual([first.turn.id, a.turn.id, c.turn.id]);

  // Attachment-bearing queued turn fails closed.
  const withAttachment = await send(kernel, threadId, "merge with attachment", "qmerge-5", {
    attachments: [{ id: "att-m1", filename: "image.png", mimeType: "image/png", size: 4, kind: "image", filePath: join(process.cwd(), "AGENTS.md") }],
  });
  const attItem = byTurn((await listQueue(threadId)).items, withAttachment.turn.id);
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [cItem.id, attItem.id],
  })).rejects.toMatchObject({ code: "conflict" });

  // Scheduler turn fails closed: tagged via schedule: request id.
  const scheduled = await send(kernel, threadId, "scheduled body", "schedule:qmerge-6");
  const schedItem = byTurn((await listQueue(threadId)).items, scheduled.turn.id);
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [attItem.id, schedItem.id],
  })).rejects.toMatchObject({ code: "conflict" });

  // Release: execution order/text is exactly first, merged, C (attachment and
  // scheduled turns sit behind C and may run after; filter to the trio).
  releaseFirst!();
  await waitTerminal(kernel, threadId, a.turn.id);
  await waitTerminal(kernel, threadId, c.turn.id);
  const trio = received.filter((text) => ["merge running turn", "A_edited\n\nmerge B body", "merge C body"].includes(text));
  expect(trio).toEqual(["merge running turn", "A_edited\n\nmerge B body", "merge C body"]);
  expect(received).not.toContain("merge B body");
});

test("threads.clear resets queue_paused so an emptied thread does not stay paused", async () => {
  const engine = runtimeEngine();
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);
  await kernel.rpc.dispatch("turns.queue.pause", { instanceId: "i1", threadId, paused: true });
  expect((await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as { paused?: boolean }).paused).toBe(true);
  const cleared = await kernel.rpc.dispatch("threads.update", { instanceId: "i1", threadId, settings: { clear: true } }) as { thread: { queuePaused?: boolean } };
  expect(cleared.thread.queuePaused).toBeFalsy();
  expect((await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as { paused?: boolean }).paused).toBe(false);
});

test("turns.queue.merge rejects multi-member fan-out turns sharing one turnId", async () => {
  // Locks the single-work-item guard: a group prompt that fans out to two
  // members produces two work_items under one turnId; merging either must
  // conflict (deleting the turnWorkItems.length!==1 guard turns this red).
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "fanout gatekeeper") {
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  const threadId = created.thread.id;
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId, collaboration: "roundtable" });
  // Real fan-out needs 2 rounds materialized up front (same setup as the
  // roundtable move guard): round 1 lands one work_item per member.
  await kernel.rpc.dispatch("threads.update", { instanceId: "i1", threadId, settings: { rounds: 2 } });

  const gate = await send(kernel, threadId, "fanout gatekeeper", "qmerge-fo-1");
  for (let i = 0; i < 200 && !releaseFirst; i += 1) await Bun.sleep(5);
  expect(releaseFirst).toBeDefined();

  // Queued while the gatekeeper runs: fans out to two members, one turnId.
  // Routing materializes asynchronously behind the blocked gatekeeper, so
  // poll until both queued fan-out rows are visible.
  const fan = await send(kernel, threadId, "fanout body", "qmerge-fo-2");
  const listFan = async () => await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; turnId: string; state: string }>;
  };
  let fanItems: Awaited<ReturnType<typeof listFan>>["items"] = [];
  for (let i = 0; i < 100; i += 1) {
    fanItems = (await listFan()).items.filter((entry) => entry.turnId === fan.turn.id);
    if (fanItems.length >= 2) break;
    await Bun.sleep(10);
  }
  // 2 rounds x 2 members materialize under one turnId; the first two are
  // the queued round-1 rows (queue.list is round-ascending).
  expect(fanItems.length).toBeGreaterThanOrEqual(2);
  expect(fanItems.every((entry) => entry.state === "queued")).toBe(true);
  const fanRound1 = fanItems.slice(0, 2);

  // Merging the two fan-out rows (adjacent, same turn) must conflict.
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: fanRound1.map((entry) => entry.id),
  })).rejects.toMatchObject({ code: "conflict" });

  // And merging a fan-out row with its preceding queued neighbour conflicts too.
  const solo = await send(kernel, threadId, "fanout solo neighbour", "qmerge-fo-3");
  const relisted = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; turnId: string }>;
  };
  const soloItem = relisted.items.find((entry) => entry.turnId === solo.turn.id)!;
  const firstFan = relisted.items.find((entry) => entry.turnId === fan.turn.id)!;
  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [soloItem.id, firstFan.id],
  })).rejects.toMatchObject({ code: "conflict" });

  releaseFirst!();
  await Bun.sleep(120);
});

test("turns.queue.merge refuses a combined prompt that cannot be dispatched, leaving siblings queued", async () => {
  // Two legal turns.send payloads join to 200_002 chars, which beforeTurn
  // rejects. Merge must fail closed before cancelling the sibling.
  const oversized = "M".repeat(100_000);
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  let enteredFirst = false;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "merge size gatekeeper") {
        enteredFirst = true;
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text.slice(0, 24)}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);

  await send(kernel, threadId, "merge size gatekeeper", "qmerge-size-1");
  for (let i = 0; i < 200 && !enteredFirst; i += 1) await Bun.sleep(5);
  expect(enteredFirst).toBe(true);
  const a = await send(kernel, threadId, oversized, "qmerge-size-2");
  const b = await send(kernel, threadId, oversized, "qmerge-size-3");

  const listed = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; turnId: string; state: string }>;
  };
  const aItem = listed.items.find((item) => item.turnId === a.turn.id)!;
  const bItem = listed.items.find((item) => item.turnId === b.turn.id)!;
  expect(aItem.state).toBe("queued");
  expect(bItem.state).toBe("queued");
  expect(oversized.length + 2 + oversized.length).toBeGreaterThan(MAX_HOOK_INPUT_CHARS);

  await expect(kernel.rpc.dispatch("turns.queue.merge", {
    instanceId: "i1", threadId, queueItemIds: [aItem.id, bItem.id],
  })).rejects.toMatchObject({
    code: "invalid-argument",
    message: `merged text exceeds ${MAX_HOOK_INPUT_CHARS} characters`,
  });

  const after = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string; turnId: string; state: string }>;
  };
  expect(after.items.find((item) => item.turnId === a.turn.id)?.state).toBe("queued");
  expect(after.items.find((item) => item.turnId === b.turn.id)?.state).toBe("queued");

  releaseFirst!();
  await waitTerminal(kernel, threadId, a.turn.id);
  await waitTerminal(kernel, threadId, b.turn.id);
  expect(received.filter((text) => text === oversized)).toHaveLength(2);
});

test("turns.cancel of the last queued item clears queue_paused so the next send dispatches", async () => {
  const received: string[] = [];
  let releaseFirst: (() => void) | undefined;
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      received.push(input.text);
      if (input.text === "cancel-heal gatekeeper") {
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
      }
      return { text: `ok:${input.text}` };
    },
  });
  const { kernel } = await setup(engine, { maxConcurrent: 1 });
  const threadId = await createThread(kernel);

  const gate = await send(kernel, threadId, "cancel-heal gatekeeper", "qp-cancel-1");
  for (let i = 0; i < 200 && !releaseFirst; i += 1) await Bun.sleep(5);
  expect(releaseFirst).toBeDefined();
  const held = await send(kernel, threadId, "cancel-heal held", "qp-cancel-2");
  await kernel.rpc.dispatch("turns.queue.pause", { instanceId: "i1", threadId, paused: true });
  expect((await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as { paused?: boolean }).paused).toBe(true);

  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId, runId: held.turn.id });
  expect((await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as { paused?: boolean }).paused).toBe(false);

  const after = await send(kernel, threadId, "after turns.cancel heal", "qp-cancel-3");
  releaseFirst!();
  await waitTerminal(kernel, threadId, gate.turn.id);
  await waitTerminal(kernel, threadId, after.turn.id);
  expect(received).toContain("after turns.cancel heal");
});

test("a failed settlement closes its own pending question and rejects a late answer", async () => {
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      void (engine.options as { onElicitationRequest: (payload: unknown) => Promise<unknown> }).onElicitationRequest({
        logicalSessionId: input.logicalSessionId,
        interactionId: input.interactionId,
        elicitationRequestId: "elicit-failed-turn",
      });
      await Bun.sleep(20);
      throw new Error("turn failed while waiting for the question");
    },
  });
  engine.options = { onElicitationRequest: async () => ({ action: "cancel" }) };
  const { kernel } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "fail with question", "failed-question-1");
  await waitOpenInteraction(kernel, "elicit-failed-turn");
  await waitTerminal(kernel, threadId, sent.turn.id);
  const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(listed.interactions.find((entry) => entry.id === "elicit-failed-turn")?.status).toBe("cancelled");
  await expect(kernel.rpc.dispatch("interactions.respond", {
    instanceId: "i1",
    interactionId: "elicit-failed-turn",
    answer: "late-answer",
  })).rejects.toThrow("interaction is no longer open");
});

test("a stale settle rejected by the claim guard leaves the active interaction open", async () => {
  let outcome: string | undefined;
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      const answer = await (engine.options as { onPermissionRequest: (payload: unknown) => Promise<{ outcome?: string }> }).onPermissionRequest({
        logicalSessionId: input.logicalSessionId,
        interactionId: input.interactionId,
        requestId: "perm-stale-settle",
        title: "Still active?",
      });
      outcome = answer.outcome;
      return { text: "ok" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel, plugin } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "active", "stale-settle-1");
  await waitOpenInteraction(kernel, "perm-stale-settle");
  const row = plugin.db.transaction((db) => db.get<{
    attemptId: string; workItemId: string; turnId: string; threadId: string; generation: number;
    ownerId: string; leaseExpiresAt: string; clearEpoch: number; sideEffectClass: Claim["sideEffectClass"];
  }>(
    `SELECT a.id AS attemptId, a.work_item_id AS workItemId, w.turn_id AS turnId, w.thread_id AS threadId,
            a.generation, a.owner_id AS ownerId, a.lease_expires_at AS leaseExpiresAt,
            t.clear_epoch AS clearEpoch, a.side_effect_class AS sideEffectClass
     FROM attempts a JOIN work_items w ON w.id = a.work_item_id JOIN turns t ON t.id = w.turn_id
     WHERE w.turn_id = ?`,
    [sent.turn.id],
  ), "deferred");
  expect(row).toBeDefined();
  const actualClaim = row as Claim;
  const staleClaim: Claim = { ...actualClaim, generation: actualClaim.generation - 1 };
  const scheduler = plugin.scheduler as unknown as {
    executionContext(claim: Claim, started?: unknown): unknown;
    settle(claim: Claim, info: unknown, status: "completed" | "failed", result: unknown): Promise<void>;
  };
  const info = scheduler.executionContext(staleClaim);
  expect(info).toBeDefined();
  await scheduler.settle(staleClaim, info, "completed", { text: "stale completion" });
  await Bun.sleep(20);
  const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(listed.interactions.find((entry) => entry.id === "perm-stale-settle")?.status).toBe("open");
  await kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-stale-settle", answer: "allow_once" });
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(outcome).toBe("allow_once");
});

test("a late settlement from an older attempt of the same work item leaves the new attempt's interaction open", async () => {
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      await (engine.options as { onPermissionRequest: (payload: unknown) => Promise<unknown> }).onPermissionRequest({
        logicalSessionId: input.logicalSessionId,
        interactionId: input.interactionId,
        requestId: "perm-old-attempt",
        title: "Old attempt question",
      });
      return { text: "ok" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel, plugin } = await setup(engine);
  const threadId = await createThread(kernel);
  const sent = await send(kernel, threadId, "same work retry", "old-attempt-1");
  await waitOpenInteraction(kernel, "perm-old-attempt");
  const row = plugin.db.transaction((db) => db.get<{
    attemptId: string; workItemId: string; turnId: string; threadId: string; generation: number;
    ownerId: string; leaseExpiresAt: string; clearEpoch: number; sideEffectClass: Claim["sideEffectClass"];
  }>(
    `SELECT a.id AS attemptId, a.work_item_id AS workItemId, w.turn_id AS turnId, w.thread_id AS threadId,
            a.generation, a.owner_id AS ownerId, a.lease_expires_at AS leaseExpiresAt,
            t.clear_epoch AS clearEpoch, a.side_effect_class AS sideEffectClass
     FROM attempts a JOIN work_items w ON w.id = a.work_item_id JOIN turns t ON t.id = w.turn_id
     WHERE w.turn_id = ?`,
    [sent.turn.id],
  ), "deferred");
  expect(row).toBeDefined();
  const oldClaim = row as Claim;
  const scheduler = plugin.scheduler as unknown as {
    executionContext(claim: Claim, started?: unknown): unknown;
    settle(claim: Claim, info: unknown, status: "completed" | "failed", result: unknown): Promise<void>;
    openInteraction(info: unknown, kind: "permission", prompt: string, id: string, timeoutMs: number): Promise<unknown>;
  };
  const oldInfo = scheduler.executionContext(oldClaim);
  expect(oldInfo).toBeDefined();
  plugin.db.transaction((db) => {
    const timestamp = new Date().toISOString();
    db.run("UPDATE attempts SET status = 'pending', owner_id = NULL, lease_expires_at = NULL, generation = generation + 1, updated_at = ? WHERE id = ?", [timestamp, oldClaim.attemptId]);
    db.run("UPDATE work_items SET status = 'queued', updated_at = ? WHERE id = ?", [timestamp, oldClaim.workItemId]);
  }, "immediate");
  const nextClaim = plugin.core.claim("owner-next");
  expect(nextClaim?.workItemId).toBe(oldClaim.workItemId);
  const nextStarted = await plugin.core.start(nextClaim!);
  const nextInfo = scheduler.executionContext(nextClaim!, nextStarted);
  expect(nextInfo).toBeDefined();
  const nextPending = scheduler.openInteraction(nextInfo, "permission", "New attempt question", "perm-new-attempt", 5_000);
  await scheduler.settle(oldClaim, oldInfo, "completed", { text: "late old attempt" });
  await Bun.sleep(20);
  const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(listed.interactions.find((entry) => entry.id === "perm-new-attempt")?.status).toBe("open");
  await expect(kernel.rpc.dispatch("interactions.respond", {
    instanceId: "i1",
    interactionId: "perm-new-attempt",
    answer: "allow_once",
  })).resolves.toBeDefined();
  await expect(nextPending).resolves.toBeDefined();
  await kernel.rpc.dispatch("turns.cancel", { instanceId: "i1", threadId, runId: sent.turn.id }).catch(() => {});
});

for (const status of ["completed", "failed"] as const) {
  test(`a recovered indeterminate attempt still closes its pending interaction when ${status} settle commits`, async () => {
    let releasePrompt: (() => void) | undefined;
    const promptGate = new Promise<void>((resolve) => { releasePrompt = resolve; });
    const requestId = `perm-recovered-${status}`;
    const engine: Record<string, unknown> = runtimeEngine({
      prompt: async (input: EnginePromptInput) => {
        void (engine.options as { onPermissionRequest: (payload: unknown) => Promise<unknown> }).onPermissionRequest({
          logicalSessionId: input.logicalSessionId,
          interactionId: input.interactionId,
          requestId,
          title: "Question before lease recovery",
        });
        await promptGate;
        if (status === "failed") throw new Error("failed after lease recovery");
        return { text: "completed after lease recovery" };
      },
    });
    engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
    const { kernel, plugin } = await setup(engine, { maxConcurrent: 1, leaseMs: 60_000 });
    const threadId = await createThread(kernel);
    const sent = await send(kernel, threadId, `recover ${status}`, `recover-${status}-1`);
    await waitOpenInteraction(kernel, requestId);
    expect(plugin.core.recoverExpired(new Date(Date.now() + 120_000).toISOString())).toEqual({ requeued: 0, indeterminate: 1 });
    releasePrompt?.();
    expect(await waitInteractionClosed(kernel, requestId)).toBe(true);
    const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
      interactions: Array<{ id: string; status: string }>;
    };
    expect(listed.interactions.find((entry) => entry.id === requestId)?.status).toBe("cancelled");
    const timeline = await kernel.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId, afterSeq: 0, limit: 200 }) as {
      events: Array<{ seq: number; turnId?: string; kind: string; payload?: Record<string, unknown> }>;
    };
    const settledSeq = timeline.events.find((event) => event.turnId === sent.turn.id && event.payload?.action === "turn.settled")?.seq;
    const closedSeq = timeline.events.filter((event) =>
      event.kind === "interaction" && event.payload?.id === requestId).at(-1)?.seq;
    expect(settledSeq).toBeDefined();
    // The card closes in the same publish window as the terminal state: the
    // client sees "turn finished" and "question withdrawn" together, never a
    // stale answerable card after the turn is gone.
    expect(closedSeq).toBeGreaterThan(settledSeq!);
    await expect(kernel.rpc.dispatch("interactions.respond", {
      instanceId: "i1",
      interactionId: requestId,
      answer: "late-answer",
    })).rejects.toThrow("interaction is no longer open");
  });
}

test("a requeued recovery closes the old attempt's pending interaction without touching the new generation or a sibling", async () => {
  let releaseAlpha: (() => void) | undefined;
  const alphaGate = new Promise<void>((resolve) => { releaseAlpha = resolve; });
  let alphaCalls = 0;
  let newAlphaOutcome: string | undefined;
  let siblingOutcome: string | undefined;
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      const options = engine.options as { onPermissionRequest: (payload: unknown) => Promise<{ outcome?: string }> };
      if (input.agent === "alpha") {
        alphaCalls += 1;
        if (alphaCalls === 1) {
          void options.onPermissionRequest({
            logicalSessionId: input.logicalSessionId,
            interactionId: input.interactionId,
            requestId: "perm-requeue-old",
            title: "Old attempt question",
          });
          await alphaGate;
          return { text: "old alpha" };
        }
        const answer = await options.onPermissionRequest({
          logicalSessionId: input.logicalSessionId,
          interactionId: input.interactionId,
          requestId: "perm-requeue-new",
          title: "New attempt question",
        });
        newAlphaOutcome = answer.outcome;
        return { text: "new alpha" };
      }
      const answer = await options.onPermissionRequest({
        logicalSessionId: input.logicalSessionId,
        interactionId: input.interactionId,
        requestId: "perm-requeue-sibling",
        title: "Sibling question",
      });
      siblingOutcome = answer.outcome;
      return { text: "sibling" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel, plugin } = await setup(engine, { maxConcurrent: 2, leaseMs: 60_000 });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  const threadId = created.thread.id;
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId, collaboration: "roundtable" });
  const sent = await send(kernel, threadId, "requeue with sibling", "requeue-sibling-1");
  await waitOpenInteraction(kernel, "perm-requeue-old");
  await waitOpenInteraction(kernel, "perm-requeue-sibling");
  const opened = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; workItemId?: string; status: string }>;
  };
  const oldInteraction = opened.interactions.find((entry) => entry.id === "perm-requeue-old");
  const siblingInteraction = opened.interactions.find((entry) => entry.id === "perm-requeue-sibling");
  expect(oldInteraction?.workItemId).toBeDefined();
  expect(siblingInteraction?.workItemId).toBeDefined();
  plugin.db.transaction((db) => {
    const attempt = db.get<{ id: string; result_json: string }>(
      "SELECT id, result_json FROM attempts WHERE work_item_id = ? ORDER BY created_at DESC LIMIT 1",
      [oldInteraction!.workItemId],
    );
    expect(attempt).toBeDefined();
    const metadata = JSON.parse(attempt!.result_json) as Record<string, unknown>;
    db.run("UPDATE attempts SET side_effect_class = 'read-only', result_json = ?, updated_at = ? WHERE id = ?", [
      JSON.stringify({ ...metadata, effectProvenance: "declared-enforced" }),
      new Date().toISOString(),
      attempt!.id,
    ]);
    db.run("UPDATE attempts SET lease_expires_at = ? WHERE work_item_id = ?", [
      new Date(Date.now() + 3_600_000).toISOString(),
      siblingInteraction!.workItemId,
    ]);
  }, "immediate");
  expect(plugin.core.recoverExpired(new Date(Date.now() + 120_000).toISOString())).toEqual({ requeued: 1, indeterminate: 0 });
  releaseAlpha?.();
  await waitOpenInteraction(kernel, "perm-requeue-new");
  expect(await waitInteractionClosed(kernel, "perm-requeue-old")).toBe(true);
  const listedOld = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(listedOld.interactions.find((entry) => entry.id === "perm-requeue-old")?.status).toBe("cancelled");
  expect(listedOld.interactions.find((entry) => entry.id === "perm-requeue-new")?.status).toBe("open");
  expect(listedOld.interactions.find((entry) => entry.id === "perm-requeue-sibling")?.status).toBe("open");
  await expect(kernel.rpc.dispatch("interactions.respond", {
    instanceId: "i1",
    interactionId: "perm-requeue-old",
    answer: "late-old",
  })).rejects.toThrow("interaction is no longer open");
  await kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-requeue-new", answer: "allow_once" });
  await kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-requeue-sibling", answer: "allow_once" });
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(newAlphaOutcome).toBe("allow_once");
  expect(siblingOutcome).toBe("allow_once");
});

test("cancelling one member keeps the sibling's pending interaction answerable", async () => {
  const waiting = new Map<string, () => void>();
  const outcomes = new Map<string, string | undefined>();
  const engine: Record<string, unknown> = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      const options = engine.options as { onPermissionRequest: (payload: unknown) => Promise<{ outcome?: string }> };
      if (input.agent === "alpha") {
        await new Promise<void>((resolve) => { waiting.set("alpha", resolve); });
        return { text: "alpha" };
      }
      const answer = await options.onPermissionRequest({
        logicalSessionId: input.logicalSessionId,
        interactionId: input.interactionId,
        requestId: "perm-cancel-sibling",
        title: "Sibling still working",
      });
      outcomes.set("beta", answer.outcome);
      return { text: "beta" };
    },
  });
  engine.options = { onPermissionRequest: async () => ({ outcome: "reject_once" }) };
  const { kernel, plugin } = await setup(engine, { maxConcurrent: 2 });
  const created = await kernel.rpc.dispatch("threads.create", { instanceId: "i1", kind: "group", agent: "alpha" }) as { thread: { id: string } };
  const threadId = created.thread.id;
  await kernel.rpc.dispatch("participants.mutate", { instanceId: "i1", threadId, action: "add", botId: "beta" });
  await kernel.rpc.dispatch("policies.update", { instanceId: "i1", threadId, collaboration: "roundtable" });
  const sent = await send(kernel, threadId, "cancel one member", "cancel-sibling-1");
  await waitOpenInteraction(kernel, "perm-cancel-sibling");
  const listed = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; workItemId?: string; status: string }>;
  };
  const betaWorkItemId = listed.interactions.find((entry) => entry.id === "perm-cancel-sibling")?.workItemId;
  expect(betaWorkItemId).toBeDefined();
  const workItems = plugin.db.transaction((db) => db.all<{ id: string }>(
    "SELECT id FROM work_items WHERE turn_id = ? ORDER BY round, queue_order, created_at, id", [sent.turn.id],
  ), "deferred");
  const alphaWorkItem = workItems.find((item) => item.id !== betaWorkItemId);
  expect(workItems).toHaveLength(2);
  expect(await plugin.scheduler!.cancelWorkItem(sent.turn.id, alphaWorkItem!.id)).toBe(true);
  const afterCancel = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(afterCancel.interactions.find((entry) => entry.id === "perm-cancel-sibling")?.status).toBe("open");
  await kernel.rpc.dispatch("interactions.respond", { instanceId: "i1", interactionId: "perm-cancel-sibling", answer: "allow_once" });
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(outcomes.get("beta")).toBe("allow_once");
});
