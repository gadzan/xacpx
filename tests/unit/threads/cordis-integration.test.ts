import { afterEach, expect, test } from "bun:test";
import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract";
import { createXacpxKernel } from "../../../src/kernel/index";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import type { XacpxKernel } from "../../../src/kernel/context";
import type { Fiber } from "cordis";

const CORE_RPCS = [
  "threads.list",
  "threads.get",
  "threads.create",
  "threads.update",
  "threads.archive",
  "threads.delete",
  "threads.fork",
  "threads.switch.set",
  "threads.switch.cancel",
  "threads.timeline.get",
  "turns.send",
  "turns.cancel",
  "turns.queue.list",
  "turns.queue.cancel",
  "turns.queue.edit",
  "turns.queue.move",
  "turns.queue.pause",
  "turns.queue.merge",
  "turns.runs.list",
  "turns.runs.get",
  "turns.trace.get",
  "interactions.list",
  "interactions.respond",
  "participants.list",
  "participants.mutate",
  "participants.remove",
  "policies.get",
  "policies.update",
] as const;

const open: XacpxKernel[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((kernel) => kernel.stop()));
});

function makeEngine() {
  const prompts: EnginePromptInput[] = [];
  const cancels: string[] = [];
  const responses: Array<{ interactionId: string; answer: unknown }> = [];
  let interactionSent = false;
  return {
    prompts,
    cancels,
    responses,
    engine: {
      start: () => {},
      dispose: async () => {},
      ensureSession: async () => {},
      prompt: async (input: EnginePromptInput, onEvent?: (event: unknown) => void) => {
        prompts.push(input);
        if (!interactionSent) {
          interactionSent = true;
          onEvent?.({
            type: "interaction",
            interaction: { id: "int-1", kind: "question", prompt: "Pick a value" },
          });
        }
        onEvent?.({ type: "prompt.segment", text: "hello " });
        onEvent?.({ type: "prompt.segment", text: "world" });
        return { text: "hello world" };
      },
      cancel: async (input: EnginePromptInput) => {
        cancels.push(input.name);
        return { cancelled: true, message: "cancelled" };
      },
      respondInteraction: async (interactionId: string, answer: unknown) => {
        responses.push({ interactionId, answer });
      },
    },
  };
}

async function waitForTerminal(kernel: XacpxKernel, threadId: string, runId: string) {
  for (let index = 0; index < 300; index += 1) {
    const result = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId }) as {
      turn: { state: string };
      workItems: Array<{ id: string }>;
    };
    if (result.turn.state === "terminal") return result;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

test("thread storage works without a runtime and queue cancel closes the turn", async () => {
  let threadsPlugin: ThreadsPlugin | undefined;
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => ({ start: () => {}, dispose: async () => {} }) },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1" });
      threadsPlugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
    },
  });
  open.push(kernel);
  expect(threadsPlugin?.scheduler).toBeUndefined();

  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    agent: "alpha",
  }) as { thread: { id: string } };
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId: created.thread.id,
    text: "queued",
    requestId: "queued-1",
  }) as { turn: { id: string } };
  const queue = await kernel.rpc.dispatch("turns.queue.list", {
    instanceId: "i1",
    threadId: created.thread.id,
  }) as { items: Array<{ id: string }> };
  expect(queue.items).toHaveLength(1);
  await expect(kernel.rpc.dispatch("turns.queue.cancel", {
    instanceId: "i1",
    threadId: created.thread.id,
    queueItemId: queue.items[0]!.id,
  })).resolves.toEqual({ ok: true });
  const run = await kernel.rpc.dispatch("turns.runs.get", {
    instanceId: "i1",
    threadId: created.thread.id,
    runId: sent.turn.id,
  }) as { turn: { state: string }; workItems: Array<{ state: string }> };
  expect(run.turn.state).toBe("terminal");
  expect(run.workItems[0]?.state).toBe("terminal");
});

test("all 24 core RPCs round-trip through Cordis blocks and clean up on unload", async () => {
  const runtime = makeEngine();
  const seenRealtime: unknown[] = [];
  const interactions: unknown[] = [];
  const afterTurns: unknown[] = [];
  let vetoNext = false;
  let overrideMemberId: string | undefined;
  let threadsFiber: Fiber | undefined;
  let threadsPlugin: ThreadsPlugin | undefined;

  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => runtime.engine },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      threadsFiber = await ctx.plugin(ThreadsPlugin, {
        instanceId: "i1",
        scheduler: { intervalMs: 10, maxConcurrent: 2 },
      });
      threadsPlugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
      await ctx.plugin(DefaultRouterPlugin);
    },
  });
  open.push(kernel);

  kernel.on("thread.event", (event) => { seenRealtime.push(event); });
  kernel.on("interaction.updated", (interaction) => { interactions.push(interaction); });
  kernel.on("thread/after-turn", (event) => { afterTurns.push(event); });
  kernel.on("thread/turn.before", (event) => {
    if (vetoNext) {
      vetoNext = false;
      (event as { veto?: string }).veto = "blocked";
      return;
    }
    event.input.text = `rewritten:${event.input.text}`;
  });
  kernel.on("thread/route", () => overrideMemberId
    ? { memberIds: [overrideMemberId] } as never
    : undefined, { prepend: true });

  for (const name of CORE_RPCS) expect(kernel.rpc.has(name)).toBe(true);

  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "group",
    agent: "alpha",
    title: "Group",
  }) as { thread: { id: string; revision: number; clearEpoch: number; nextSeq: number } };
  const threadId = created.thread.id;
  const unscoped = await kernel.rpc.dispatch("threads.list", {}) as { items: Array<{ id: string }> };
  expect(unscoped.items.map((thread) => thread.id)).toContain(threadId);

  const beta = await kernel.rpc.dispatch("participants.mutate", {
    instanceId: "i1",
    threadId,
    action: "add",
    botId: "beta",
    role: "member",
  }) as { member: { id: string } };
  const betaUpdated = await kernel.rpc.dispatch("participants.mutate", {
    instanceId: "i1",
    threadId,
    action: "update",
    participantId: beta.member.id,
    role: "member",
    enabled: true,
  }) as { member: { id: string; enabled: boolean } };
  expect(betaUpdated.member.enabled).toBe(true);
  const participantList = await kernel.rpc.dispatch("participants.list", { instanceId: "i1", threadId }) as {
    members: Array<{ id: string }>;
  };
  expect(participantList.members.map((member) => member.id)).toContain(beta.member.id);

  const policies = await kernel.rpc.dispatch("policies.get", { instanceId: "i1", threadId }) as {
    policy: { routing: string; collaboration: string; memory: string; isolation: string };
  };
  expect(policies.policy.routing).toBe("lead");
  const policyUpdate = await kernel.rpc.dispatch("policies.update", {
    instanceId: "i1",
    threadId,
    routing: "automatic",
    collaboration: "roundtable",
    expectedRevision: created.thread.revision,
  }) as { policy: { routing: string }; revision: number };
  expect(policyUpdate.policy.routing).toBe("automatic");

  const switched = await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: "i1",
    threadId,
    target: { agent: "beta", model: "gpt-5" },
    expectedRevision: policyUpdate.revision,
  }) as { thread: { revision: number; switchTarget: { agent: string } } };
  expect(switched.thread.switchTarget.agent).toBe("beta");
  const switchCancelled = await kernel.rpc.dispatch("threads.switch.cancel", {
    instanceId: "i1",
    threadId,
    revision: switched.thread.revision,
  }) as { thread: { switchTarget?: unknown } };
  expect(switchCancelled.thread.switchTarget).toBeUndefined();

  const firstSend = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId,
    text: "@beta inspect this",
    requestId: "request-1",
  }) as { turn: { id: string; state: string }; event: { seq: number; payload: { text: string } } };
  expect(firstSend.event.payload.text).toBe("@beta inspect this");
  const firstRun = await waitForTerminal(kernel, threadId, firstSend.turn.id);
  expect(firstRun.workItems).toHaveLength(2);
  expect(runtime.prompts[0]?.text).toBe("rewritten:@beta inspect this");
  expect(runtime.prompts[0]?.agent).toBe("beta");

  const runs = await kernel.rpc.dispatch("turns.runs.list", { instanceId: "i1", threadId }) as {
    items: Array<{ id: string }>;
  };
  expect(runs.items.map((run) => run.id)).toContain(firstSend.turn.id);
  const trace = await kernel.rpc.dispatch("turns.trace.get", {
    instanceId: "i1",
    threadId,
    runId: firstSend.turn.id,
  }) as { events: unknown[]; recordingState: string };
  expect(trace.recordingState).toBe("complete");
  expect(trace.events.length).toBeGreaterThan(0);
  const queue = await kernel.rpc.dispatch("turns.queue.list", { instanceId: "i1", threadId }) as { items: unknown[] };
  expect(queue.items).toEqual([]);
  await expect(kernel.rpc.dispatch("turns.queue.cancel", {
    instanceId: "i1",
    threadId,
    queueItemId: firstRun.workItems[0]!.id,
  })).resolves.toEqual({ ok: true });

  const listedInteractions = await kernel.rpc.dispatch("interactions.list", { instanceId: "i1" }) as {
    interactions: Array<{ id: string; status: string }>;
  };
  expect(listedInteractions.interactions[0]).toMatchObject({ id: "int-1", status: "open" });
  const responded = await kernel.rpc.dispatch("interactions.respond", {
    instanceId: "i1",
    interactionId: "int-1",
    answer: "value",
  }) as { interaction: { status: string; answer: string } };
  expect(responded.interaction).toMatchObject({ status: "answered", answer: "value" });
  expect(runtime.responses).toEqual([{ interactionId: "int-1", answer: "value" }]);
  expect(interactions.length).toBeGreaterThanOrEqual(2);

  overrideMemberId = participantList.members.find((member) => member.id !== beta.member.id)?.id;
  const secondSend = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId,
    text: "override route",
    requestId: "request-2",
  }) as { turn: { id: string } };
  await waitForTerminal(kernel, threadId, secondSend.turn.id);
  expect(runtime.prompts[1]?.agent).toBe("alpha");
  const cancelled = await kernel.rpc.dispatch("turns.cancel", {
    instanceId: "i1",
    threadId,
    runId: secondSend.turn.id,
  }) as { turn: { state: string } };
  expect(cancelled.turn.state).toBe("terminal");

  vetoNext = true;
  const vetoed = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1",
    threadId,
    text: "veto me",
    requestId: "request-3",
  }) as { turn: { id: string } };
  const vetoRun = await waitForTerminal(kernel, threadId, vetoed.turn.id);
  expect(vetoRun.turn.state).toBe("terminal");
  expect(runtime.prompts).toHaveLength(2);
  expect(afterTurns).toHaveLength(2);

  const timeline = await kernel.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId }) as {
    events: unknown[];
    hasMore: boolean;
    clearEpoch: number;
  };
  expect(timeline.events.length).toBeGreaterThan(0);
  expect(timeline.clearEpoch).toBe(created.thread.clearEpoch);

  const current = await kernel.rpc.dispatch("threads.get", { instanceId: "i1", threadId }) as {
    thread: { revision: number };
  };
  const updated = await kernel.rpc.dispatch("threads.update", {
    instanceId: "i1",
    threadId,
    title: "Renamed",
    expectedRevision: current.thread.revision,
  }) as { thread: { title: string; revision: number } };
  expect(updated.thread.title).toBe("Renamed");
  const cleared = await kernel.rpc.dispatch("threads.update", {
    instanceId: "i1",
    threadId,
    settings: { clear: true },
    expectedRevision: updated.thread.revision,
  }) as { thread: { clearEpoch: number } };
  expect(cleared.thread.clearEpoch).toBe(created.thread.clearEpoch + 1);

  const fork = await kernel.rpc.dispatch("threads.fork", {
    instanceId: "i1",
    threadId,
    atRunId: firstSend.turn.id,
  }) as { thread: { id: string } };
  const arch = await kernel.rpc.dispatch("threads.archive", {
    instanceId: "i1",
    threadId,
    archived: true,
  }) as { thread: { status: string } };
  expect(arch.thread.status).toBe("archived");
  const restored = await kernel.rpc.dispatch("threads.archive", {
    instanceId: "i1",
    threadId,
    archived: false,
  }) as { thread: { status: string } };
  expect(restored.thread.status).toBe("active");

  const trash = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    agent: "alpha",
    title: "Trash",
  }) as { thread: { id: string } };
  await expect(kernel.rpc.dispatch("threads.delete", {
    instanceId: "i1",
    threadId: trash.thread.id,
    mode: "delete",
  })).resolves.toEqual({ ok: true });
  await expect(kernel.rpc.dispatch("threads.delete", {
    instanceId: "i1",
    threadId: fork.thread.id,
    mode: "delete",
  })).resolves.toEqual({ ok: true });

  const removeTarget = participantList.members.find((member) => member.id !== beta.member.id)?.id;
  if (removeTarget) {
    await expect(kernel.rpc.dispatch("participants.remove", {
      instanceId: "i1",
      threadId,
      participantId: removeTarget,
    })).resolves.toEqual({ ok: true });
  }

  const firstPage = await kernel.rpc.dispatch("threads.list", { instanceId: "i1", limit: 1 }) as {
    items: unknown[];
    nextCursor?: string;
  };
  expect(firstPage.items.length).toBe(1);
  if (firstPage.nextCursor) {
    const secondPage = await kernel.rpc.dispatch("threads.list", {
      instanceId: "i1",
      limit: 1,
      cursor: firstPage.nextCursor,
    }) as { items: unknown[] };
    expect(secondPage.items.length).toBe(1);
  }

  expect(seenRealtime.length).toBeGreaterThan(0);
  await threadsFiber!.dispose();
  for (const name of CORE_RPCS) expect(kernel.rpc.has(name)).toBe(false);
  expect((threadsPlugin!.scheduler as unknown as { timer?: ReturnType<typeof setInterval> }).timer).toBeUndefined();
});

test("threads.timeline.get returns the latest page by default, pages backward with beforeSeq, and keeps afterSeq forward", async () => {
  const runtime = {
    prompts: [] as unknown[],
    start: () => {},
    dispose: async () => {},
    ensureSession: async () => {},
    prompt: async (input: unknown) => {
      runtime.prompts.push(input);
      return { text: "ok" };
    },
    cancel: async () => ({ cancelled: true, message: "cancelled" }),
  };
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => runtime as never },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, { instanceId: "i1", scheduler: { intervalMs: 5, leaseMs: 100, maxConcurrent: 2 } });
      await ctx.plugin(DefaultRouterPlugin);
    },
  });
  open.push(kernel);

  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1",
    kind: "direct",
    agent: "alpha",
    title: "Timeline Paging",
  }) as { thread: { id: string } };
  const threadId = created.thread.id;

  for (let i = 1; i <= 4; i += 1) {
    const sent = await kernel.rpc.dispatch("turns.send", {
      instanceId: "i1",
      threadId,
      text: `msg-${i}`,
      requestId: `paging-${i}`,
    }) as { turn: { id: string } };
    await waitForTerminal(kernel, threadId, sent.turn.id);
  }

  const all = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId,
    afterSeq: 0,
    limit: 200,
  }) as { events: Array<{ seq: number }>; hasMore: boolean };
  expect(all.hasMore).toBe(false);
  expect(all.events.length).toBeGreaterThanOrEqual(8);
  const allSeqs = all.events.map((event) => event.seq);

  // Default tail read (neither beforeSeq nor afterSeq) returns the latest page in ASC order.
  const tail = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId,
    limit: 3,
  }) as { events: Array<{ seq: number }>; hasMore: boolean; nextSeq?: number };
  expect(tail.events.map((event) => event.seq)).toEqual(allSeqs.slice(-3));
  expect(tail.hasMore).toBe(true);
  expect(tail.nextSeq).toBe(tail.events[0]!.seq);

  // Backward pagination from the oldest loaded seq returns the immediately older page.
  const older = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId,
    beforeSeq: tail.events[0]!.seq,
    limit: 3,
  }) as { events: Array<{ seq: number }>; hasMore: boolean; nextSeq?: number };
  expect(older.events.map((event) => event.seq)).toEqual(allSeqs.slice(-6, -3));
  expect(older.hasMore).toBe(true);
  expect(older.nextSeq).toBe(older.events[0]!.seq);

  // Explicit afterSeq stays forward-paginated in ASC order.
  const forward = await kernel.rpc.dispatch("threads.timeline.get", {
    instanceId: "i1",
    threadId,
    afterSeq: 0,
    limit: 3,
  }) as { events: Array<{ seq: number }>; hasMore: boolean; nextSeq?: number };
  expect(forward.events.map((event) => event.seq)).toEqual(allSeqs.slice(0, 3));
  expect(forward.hasMore).toBe(true);
  expect(forward.nextSeq).toBe(forward.events.at(-1)!.seq);
});
