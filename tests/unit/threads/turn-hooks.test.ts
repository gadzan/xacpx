import { afterEach, describe, expect, test } from "bun:test";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import type { XacpxKernel } from "../../../src/kernel/context";
import { createXacpxKernel } from "../../../src/kernel/index";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { MAX_HOOK_INPUT_CHARS, ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import type { ThreadAfterTurnEvent, ThreadTurnBeforeEvent } from "../../../src/threads/types";

const open: XacpxKernel[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((kernel) => kernel.stop())); });

function runtimeEngine(prompts: string[]) {
  return {
    start: () => {},
    dispose: async () => {},
    prompt: async (input: EnginePromptInput) => { prompts.push(input.text); return { text: "done" }; },
  };
}

async function setup() {
  let plugin!: ThreadsPlugin;
  const prompts: string[] = [];
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => runtimeEngine(prompts) },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 5, leaseMs: 5_000 } });
      plugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
      await ctx.plugin(DefaultRouterPlugin);
    },
  });
  open.push(kernel);
  return { kernel, plugin, prompts };
}

async function send(kernel: XacpxKernel, text: string, requestId: string) {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1", kind: "direct", agent: "alpha", title: "Direct",
  }) as { thread: { id: string } };
  const threadId = created.thread.id;
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1", threadId, text, requestId,
  }) as { turn: { id: string } };
  return { threadId, turnId: sent.turn.id };
}

async function waitTerminal(kernel: XacpxKernel, threadId: string, runId: string) {
  for (let index = 0; index < 300; index += 1) {
    const run = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId }) as {
      turn: { state: string };
    };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(5);
  }
  throw new Error("turn did not become terminal");
}

describe("turn hook contracts", () => {
  test("before-turn sees the attempt scope, profile and annotations and can rewrite provider input", async () => {
    const { kernel, plugin, prompts } = await setup();
    const seen: ThreadTurnBeforeEvent[] = [];
    kernel.on("thread/turn.before", (event) => {
      seen.push({ ...event, input: { ...event.input }, annotations: { ...event.annotations } });
      event.annotations.persona = "pirate";
      event.input.text = `rewritten:${event.input.text}`;
    });
    const { threadId, turnId } = await send(kernel, "hello", "request-1");
    await waitTerminal(kernel, threadId, turnId);

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      threadId,
      turnId,
      clearEpoch: 0,
      attemptGeneration: 1,
      input: { text: "hello" },
      profile: { id: "alpha", name: "alpha", agent: "alpha" },
      annotations: {},
    });
    expect(seen[0]!.memberId).toBeString();
    expect(seen[0]!.workItemId).toBeString();
    expect(seen[0]!.attemptId).toBeString();
    expect(prompts).toEqual(["rewritten:hello"]);

    const timeline = await kernel.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId }) as {
      events: Array<{ kind: string; payload: { text?: string } }>;
    };
    expect(timeline.events.find((event) => event.kind === "message")?.payload.text).toBe("hello");
    const attempt = plugin.db.transaction((session) => session.get<{ result_json: string }>(
      "SELECT result_json FROM attempts WHERE work_item_id = (SELECT id FROM work_items WHERE turn_id = ?)",
      [turnId],
    )!, "deferred");
    const persisted = JSON.parse(attempt.result_json) as { annotations: Record<string, unknown> };
    expect(persisted.annotations).toMatchObject({ text: "rewritten:hello", persona: "pirate" });
  });

  test("a rewrite beyond the length cap fails the claim with a readable reason", async () => {
    const { kernel, prompts } = await setup();
    kernel.on("thread/turn.before", (event) => { event.input.text = "x".repeat(MAX_HOOK_INPUT_CHARS + 1); });
    const { threadId, turnId } = await send(kernel, "hello", "request-1");
    await waitTerminal(kernel, threadId, turnId);
    expect(prompts).toEqual([]);
    const timeline = await kernel.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId }) as {
      events: Array<{ payload: Record<string, unknown> | null }>;
    };
    const failed = timeline.events.find((event) => typeof event.payload?.reason === "string");
    expect(failed?.payload?.reason).toContain(`${MAX_HOOK_INPUT_CHARS} characters`);
  });

  test("after-turn receives the settled scope and can advance the member cursor", async () => {
    const { kernel, plugin, prompts } = await setup();
    const seen: ThreadAfterTurnEvent[] = [];
    const advanced: string[] = [];
    kernel.on("thread/after-turn", (event) => {
      seen.push({ ...event });
      advanced.push(plugin.memory.advance({ scope: event, expectedCursor: 0, throughSeq: 1 }));
    });
    const { threadId, turnId } = await send(kernel, "hello", "request-1");
    await waitTerminal(kernel, threadId, turnId);
    expect(prompts).toEqual(["hello"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      threadId,
      turnId,
      status: "completed",
      text: "done",
      clearEpoch: 0,
      attemptGeneration: 1,
    });
    expect(seen[0]!.attemptId).toBeString();
    expect(advanced).toEqual(["advanced"]);
    const cursor = plugin.db.transaction((session) => session.get<{ memory_cursor: number }>(
      "SELECT memory_cursor FROM members WHERE id = ?",
      [seen[0]!.memberId],
    )!.memory_cursor, "deferred");
    expect(cursor).toBe(1);
  });

  test("a disposed provider stops receiving new turns while an in-flight attempt finishes", async () => {
    const { kernel, prompts } = await setup();
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const provider = (ctx: import("cordis").Context) => {
      ctx.on("thread/turn.before", async (event) => {
        calls += 1;
        entered();
        await gate;
        event.input.text = `late:${event.input.text}`;
      });
    };
    provider.inject = [] as const;
    const fiber = await kernel.plugin(provider);

    const first = await send(kernel, "hello", "request-1");
    await started;
    await fiber.dispose();
    release();
    await waitTerminal(kernel, first.threadId, first.turnId);
    expect(prompts).toEqual(["late:hello"]);
    expect(calls).toBe(1);

    const second = await send(kernel, "again", "request-2");
    await waitTerminal(kernel, second.threadId, second.turnId);
    expect(prompts[1]).toBe("again");
    expect(calls).toBe(1);
  });

  test("ctx.threads exposes routing, creation and memory ports", async () => {
    const { plugin } = await setup();
    expect(plugin.routing.snapshot).toBeFunction();
    expect(plugin.routing.register).toBeFunction();
    expect(plugin.creation.createBundle).toBeFunction();
    expect(plugin.memory.snapshot).toBeFunction();
    expect(plugin.memory.advance).toBeFunction();
  });
});
