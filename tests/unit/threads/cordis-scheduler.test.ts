import { afterEach, expect, test } from "bun:test";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel, type CreateXacpxKernelOptions } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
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
    attachments: [{ id: "att-1", filename: "image.png", mimeType: "image/png", size: 4, kind: "image", filePath: "/tmp/image.png" }],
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
  expect(prompts[0]?.media).toEqual([{ type: "image", filePath: "/tmp/image.png", mimeType: "image/png", fileName: "image.png" }]);
  expect(trace.recordingState).toBe("complete");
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

test("threads.create stamps the selected agent as the profile driver and the scheduler forwards it", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      return { text: "ok" };
    },
  });
  const { kernel, plugin } = await setup(engine);
  const threadId = await createThread(kernel, "claude");
  const stored = plugin.db.transaction(
    (db) => db.get<{ agent: string; driver: string }>("SELECT agent, driver FROM profiles WHERE id = ?", ["claude"]),
    "deferred",
  );
  expect(stored).toEqual({ agent: "claude", driver: "claude" });
  const sent = await send(kernel, threadId, "hi", "claude-driver-1");
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]?.agent).toBe("claude");
  expect(prompts[0]?.driver).toBe("claude");
});

test("turns.send onto a new agent stamps that agent as the profile driver", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      return { text: "ok" };
    },
  });
  const { kernel, plugin } = await setup(engine);
  const threadId = await createThread(kernel, "codex");
  const sent = await send(kernel, threadId, "hi", "switch-claude", { target: { agent: "claude" } });
  await waitTerminal(kernel, threadId, sent.turn.id);
  const stored = plugin.db.transaction(
    (db) => db.get<{ driver: string }>("SELECT driver FROM profiles WHERE id = ?", ["claude"]),
    "deferred",
  );
  expect(stored).toEqual({ driver: "claude" });
  expect(prompts).toHaveLength(1);
  expect(prompts[0]?.agent).toBe("claude");
  expect(prompts[0]?.driver).toBe("claude");
});

test("threads.create repairs a reused profile whose driver was hardcoded to codex", async () => {
  const prompts: EnginePromptInput[] = [];
  const engine = runtimeEngine({
    prompt: async (input: EnginePromptInput) => {
      prompts.push(input);
      return { text: "ok" };
    },
  });
  const { kernel, plugin } = await setup(engine);
  plugin.core.createWorkspace({ id: "ws_i1", name: "ws_i1", path: process.cwd(), executionInstanceId: "i1" });
  plugin.core.createProfile({
    id: "claude",
    name: "claude",
    agent: "claude",
    driver: "codex",
    workspaceId: "ws_i1",
  });
  const threadId = await createThread(kernel, "claude");
  const stored = plugin.db.transaction(
    (db) => db.get<{ agent: string; driver: string }>("SELECT agent, driver FROM profiles WHERE id = ?", ["claude"]),
    "deferred",
  );
  expect(stored).toEqual({ agent: "claude", driver: "claude" });
  const sent = await send(kernel, threadId, "hi", "claude-driver-repair");
  await waitTerminal(kernel, threadId, sent.turn.id);
  expect(prompts[0]?.driver).toBe("claude");
});
