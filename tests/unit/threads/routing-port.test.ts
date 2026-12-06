import { afterEach, describe, expect, test } from "bun:test";
import { createXacpxKernel } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { DefaultRouterPlugin } from "../../../src/threads/plugin/default-router-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import type { ThreadRouteSnapshot } from "../../../src/threads/types";

const open: XacpxKernel[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((kernel) => kernel.stop())); });

async function setup(options: { scheduler?: boolean; defaultRouter?: boolean } = {}) {
  let plugin!: ThreadsPlugin;
  const prompts: string[] = [];
  const engine = options.scheduler
    ? { start: () => {}, dispose: async () => {}, prompt: async (input: { text: string }) => { prompts.push(input.text); return { text: "ok" }; } }
    : { start: () => {}, dispose: async () => {} };
  const kernel = await createXacpxKernel({
    runtime: { createEngine: () => engine },
    setup: async (ctx) => {
      await ctx.plugin(DbPlugin);
      await ctx.plugin(ThreadsPlugin, {
        instanceId: "i1",
        ...(options.scheduler ? { scheduler: { intervalMs: 5, leaseMs: 5_000 } } : {}),
      });
      plugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
      if (options.defaultRouter !== false) await ctx.plugin(DefaultRouterPlugin);
    },
  });
  open.push(kernel);
  return { kernel, plugin, prompts };
}

async function seed(kernel: XacpxKernel, text = "hello @beta", beforeSend?: () => void) {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: "i1", kind: "group", agent: "alpha", title: "Group",
  }) as { thread: { id: string } };
  const threadId = created.thread.id;
  const beta = await kernel.rpc.dispatch("participants.mutate", {
    instanceId: "i1", threadId, action: "add", botId: "beta",
  }) as { member: { id: string } };
  const members = (await kernel.rpc.dispatch("participants.list", { instanceId: "i1", threadId }) as {
    members: Array<{ id: string; profileId: string }>;
  }).members;
  const alphaMemberId = members.find((member) => member.profileId === "alpha")!.id;
  beforeSend?.();
  const sent = await kernel.rpc.dispatch("turns.send", {
    instanceId: "i1", threadId, text, requestId: `request-${Math.random()}`,
  }) as { turn: { id: string } };
  return { threadId, turnId: sent.turn.id, alphaMemberId, betaMemberId: beta.member.id };
}

function tick(): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, 10); });
}

/** Work items still queued or running; cancelled ones stay in the run history. */
async function activeMembers(kernel: XacpxKernel, threadId: string, runId: string): Promise<string[]> {
  const run = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId }) as {
    workItems: Array<{ memberId?: string; state: string }>;
  };
  return run.workItems
    .filter((item) => item.state !== "terminal")
    .map((item) => item.memberId!)
    .sort();
}

describe("routing port", () => {
  test("snapshot is one read-only view of the turn, policy and candidates", async () => {
    const { kernel, plugin } = await setup();
    const { threadId, turnId, alphaMemberId, betaMemberId } = await seed(kernel);
    await kernel.rpc.dispatch("threads.switch.set", { instanceId: "i1", threadId, target: { agent: "beta" } });
    const snapshot = plugin.routing.snapshot(turnId);
    expect(snapshot).toMatchObject({
      threadId,
      turnId,
      kind: "group",
      clearEpoch: 0,
      text: "hello @beta",
      target: { agent: "beta" },
      requestedMemberIds: [alphaMemberId],
    });
    expect(snapshot.threadRevision).toBeGreaterThan(0);
    expect(snapshot.turnRevision).toBeGreaterThan(0);
    expect(snapshot.candidates).toEqual([
      { memberId: betaMemberId, profileId: "beta", name: "beta", agent: "beta", role: "member" },
      { memberId: alphaMemberId, profileId: "alpha", name: "alpha", agent: "alpha", role: "lead" },
    ].sort((left, right) => left.memberId.localeCompare(right.memberId)));
  });

  test("providers run by priority, plugin id and registration order", async () => {
    const { kernel, plugin } = await setup({ defaultRouter: false });
    const { turnId } = await seed(kernel);
    const calls: string[] = [];
    plugin.routing.register(() => { calls.push("low"); }, { priority: 1, pluginId: "z" });
    plugin.routing.register(() => { calls.push("high-b"); }, { priority: 5, pluginId: "b" });
    plugin.routing.register(() => { calls.push("high-a"); }, { priority: 5, pluginId: "a" });
    plugin.routing.register(() => { calls.push("same-1"); }, { pluginId: "p" });
    plugin.routing.register(() => { calls.push("same-2"); }, { pluginId: "p" });
    expect(await plugin.routing.decide(plugin.routing.snapshot(turnId))).toEqual({ kind: "pass" });
    expect(calls).toEqual(["high-a", "high-b", "low", "same-1", "same-2"]);
  });

  test("the first select wins and later providers never run", async () => {
    const { kernel, plugin } = await setup();
    const { threadId, turnId, alphaMemberId, betaMemberId } = await seed(kernel);
    const calls: string[] = [];
    plugin.routing.register((snapshot) => {
      calls.push("first");
      return { kind: "select", memberIds: [snapshot.candidates.find((candidate) => candidate.agent === "beta")!.memberId] };
    }, { priority: 9 });
    plugin.routing.register(() => { calls.push("second"); return { kind: "select", memberIds: [alphaMemberId] }; });
    const decided = await plugin.core.route(turnId);
    expect(calls).toEqual(["first"]);
    expect(decided.workItemIds).toHaveLength(1);
    expect(await activeMembers(kernel, threadId, turnId)).toEqual([betaMemberId]);
  });

  test("a reject ends the turn with its readable reason", async () => {
    const { kernel, plugin } = await setup({ scheduler: true });
    const { threadId, turnId } = await seed(kernel, "hello @beta", () => {
      plugin.routing.register(() => ({ kind: "reject", reason: "no capacity for this group" }), { priority: 50 });
    });
    for (let index = 0; index < 200; index += 1) {
      const run = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId: turnId }) as {
        turn: { state: string };
      };
      if (run.turn.state === "terminal") break;
      await tick();
    }
    const run = await kernel.rpc.dispatch("turns.runs.get", { instanceId: "i1", threadId, runId: turnId }) as {
      turn: { state: string };
    };
    expect(run.turn.state).toBe("terminal");
    const timeline = await kernel.rpc.dispatch("threads.timeline.get", { instanceId: "i1", threadId }) as {
      events: Array<{ payload: Record<string, unknown> | null }>;
    };
    const cancelled = timeline.events.find((event) => typeof event.payload?.reason === "string");
    expect(cancelled?.payload?.reason).toBe("routing rejected the turn: no capacity for this group");
  });

  test("a member that changes while a provider awaits is refused", async () => {
    const { kernel, plugin } = await setup();
    const { threadId, turnId, alphaMemberId, betaMemberId } = await seed(kernel);
    let entered!: () => void;
    const seen = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    plugin.routing.register(async () => {
      entered();
      await gate;
      return { kind: "select", memberIds: [betaMemberId] };
    }, { priority: 20 });
    const routing = plugin.core.route(turnId);
    await seen;
    await kernel.rpc.dispatch("participants.mutate", {
      instanceId: "i1", threadId, action: "update", participantId: betaMemberId, enabled: false,
    });
    release();
    await expect(routing).rejects.toThrow("member is disabled");
    expect(await activeMembers(kernel, threadId, turnId)).toEqual([alphaMemberId]);
  });

  test("a member created after the snapshot cannot be selected", async () => {
    const { kernel, plugin } = await setup();
    const { threadId, turnId } = await seed(kernel);
    let entered!: () => void;
    const seen = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let lateMemberId = "";
    plugin.routing.register(async () => {
      entered();
      await gate;
      return { kind: "select", memberIds: [lateMemberId] };
    }, { priority: 20 });
    const routing = plugin.core.route(turnId);
    await seen;
    const late = await kernel.rpc.dispatch("participants.mutate", {
      instanceId: "i1", threadId, action: "add", botId: "gamma",
    }) as { member: { id: string } };
    lateMemberId = late.member.id;
    release();
    await expect(routing).rejects.toThrow("outside the snapshot");
  });

  test("a hot unregistered provider is no longer consulted", async () => {
    const { kernel, plugin } = await setup({ defaultRouter: false });
    const { turnId } = await seed(kernel);
    let calls = 0;
    const dispose = plugin.routing.register(() => { calls += 1; return { kind: "pass" }; }, { priority: 30 });
    await plugin.routing.decide(plugin.routing.snapshot(turnId));
    expect(calls).toBe(1);
    dispose();
    dispose();
    await plugin.routing.decide(plugin.routing.snapshot(turnId));
    expect(calls).toBe(1);
  });

  test("legacy route listeners keep priority over the default router and both shapes work", async () => {
    const { kernel, plugin } = await setup();
    const first = await seed(kernel, "plain message");
    const offArray = kernel.on("thread/route", () => ({ memberIds: [first.betaMemberId] }) as never, { prepend: true });
    const routed = await plugin.core.route(first.turnId);
    expect(routed.workItemIds).toHaveLength(1);
    expect(await activeMembers(kernel, first.threadId, first.turnId)).toEqual([first.betaMemberId]);
    offArray();

    const second = await seed(kernel, "plain message");
    const offAgent = kernel.on("thread/route", () => ({ agent: "beta" }) as never, { prepend: true });
    await plugin.core.route(second.turnId);
    expect(await activeMembers(kernel, second.threadId, second.turnId)).toEqual([second.betaMemberId]);
    offAgent();
  });

  test("the default router reads mentions, roundtable and the lead from the snapshot", async () => {
    const { kernel, plugin } = await setup();
    const mentioned = await seed(kernel, "hey @beta look");
    await plugin.core.route(mentioned.turnId);
    expect(await activeMembers(kernel, mentioned.threadId, mentioned.turnId)).toEqual([mentioned.betaMemberId]);

    const roundtable = await seed(kernel, "everyone");
    await kernel.rpc.dispatch("policies.update", {
      instanceId: "i1", threadId: roundtable.threadId, collaboration: "roundtable",
    });
    await plugin.core.route(roundtable.turnId);
    expect(await activeMembers(kernel, roundtable.threadId, roundtable.turnId))
      .toEqual([roundtable.alphaMemberId, roundtable.betaMemberId].sort());

    const leadOnly = await seed(kernel, "no mention");
    await plugin.core.route(leadOnly.turnId);
    expect(await activeMembers(kernel, leadOnly.threadId, leadOnly.turnId)).toEqual([leadOnly.alphaMemberId]);
  });

  test("disabled members never reach the snapshot", async () => {
    const { kernel, plugin } = await setup();
    const { threadId, turnId, betaMemberId } = await seed(kernel);
    await kernel.rpc.dispatch("participants.mutate", {
      instanceId: "i1", threadId, action: "update", participantId: betaMemberId, enabled: false,
    });
    const snapshot: ThreadRouteSnapshot = plugin.routing.snapshot(turnId);
    expect(snapshot.candidates.map((candidate) => candidate.memberId)).not.toContain(betaMemberId);
  });
});
