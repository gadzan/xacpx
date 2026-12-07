import { expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { boot, cleanupRoot, createThread, engine, INSTANCE, tempRoot, waitForTerminal, waitForTurnState } from "./wave3-helpers.js";

async function addMember(instance: Awaited<ReturnType<typeof boot>>, threadId: string, botId: string, role: "lead" | "member" = "member") {
  return await instance.rpc.dispatch("participants.mutate", {
    instanceId: INSTANCE, threadId, action: "add", botId, role,
  });
}

test("group roundtable plans multiple rounds and emits durable round traces", async () => {
  const root = tempRoot("xacpx-wave3-roundtable-");
  const prompts: string[] = [];
  const instance = await boot(root, () => engine(async (input: EnginePromptInput) => {
    prompts.push(input.text);
    return { text: "ok" };
  }));
  try {
    const group = await createThread(instance, { kind: "group", title: "Roundtable", workspace: "home", withAgent: false });
    await addMember(instance, group, "round-a", "lead");
    await addMember(instance, group, "round-b");
    const updated = await instance.rpc.dispatch("plugin.groups.update", {
      instanceId: INSTANCE, threadId: group,
      description: "Two rounds", roundtable: { enabled: true, rounds: 2 },
    }) as { collaboration: string; rounds: number; members: unknown[] };
    expect(updated).toMatchObject({ collaboration: "roundtable", rounds: 2 });
    expect(updated.members).toHaveLength(2);
    await expect(instance.rpc.dispatch("plugin.groups.stopAll", {
      instanceId: "another-instance", threadId: group,
    })).rejects.toMatchObject({ code: "instance-mismatch" });

    const sent = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: group, text: "discuss", requestId: "roundtable-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, group, sent.turn.id);
    expect(prompts).toHaveLength(4);

    const state = await instance.rpc.dispatch("plugin.groups.roundState", {
      instanceId: INSTANCE, threadId: group, turnId: sent.turn.id,
    }) as { roundtable: boolean; rounds: number; state: string; members: Array<{ round: number; status: string }> };
    expect(state).toMatchObject({ roundtable: true, rounds: 2, state: "completed" });
    expect(state.members).toHaveLength(4);
    expect(state.members.map((member) => member.round)).toEqual([1, 1, 2, 2]);

    const events = instance.threads.db.transaction((session) => session.all<{ kind: string; payload_json: string }>(
      "SELECT kind, payload_json FROM events WHERE turn_id = ? AND kind LIKE 'round.%' ORDER BY seq", [sent.turn.id],
    ), "deferred");
    expect(events.filter((event) => event.kind === "round.started")).toHaveLength(2);
    expect(events.filter((event) => event.kind === "round.step")).toHaveLength(4);
    expect(events.filter((event) => event.kind === "round.completed")).toHaveLength(2);
    expect(events[0]).toMatchObject({ kind: "round.started" });
    expect(JSON.parse(events[0]!.payload_json)).toMatchObject({ round: 1, rounds: 2 });
    const firstRoundTwo = events.findIndex((event) => event.kind === "round.started"
      && JSON.parse(event.payload_json).round === 2);
    const lastRoundOneDone = events.findLastIndex((event) => event.kind === "round.completed"
      && JSON.parse(event.payload_json).round === 1);
    expect(firstRoundTwo).toBeGreaterThan(lastRoundOneDone);

    const impact = await instance.rpc.dispatch("plugin.groups.removeImpact", {
      instanceId: INSTANCE, threadId: group,
    }) as { activeTurnCount: number; topicCount: number; worktreeCount: number };
    expect(impact).toEqual({ activeTurnCount: 0, activeMemberCount: 0, topicCount: 0, worktreeCount: 0 });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});

test("stopMember cancels only the targeted member while stopAll cancels the group turn", async () => {
  const root = tempRoot("xacpx-wave3-stop-");
  let release: (() => void) | undefined;
  const instance = await boot(root, () => engine(async () => {
    await new Promise<void>((resolve) => { release = resolve; });
    return { text: "released" };
  }));
  try {
    const group = await createThread(instance, { kind: "group", title: "Stoppable", workspace: "home", withAgent: false });
    await addMember(instance, group, "stop-a", "lead");
    await addMember(instance, group, "stop-b");
    await instance.rpc.dispatch("plugin.groups.update", {
      instanceId: INSTANCE, threadId: group, roundtable: { enabled: true, rounds: 1 },
    });
    const sent = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: group, text: "stop one", requestId: "stop-member-turn",
    }) as { turn: { id: string } };
    await waitForTurnState(instance, group, sent.turn.id, ["running"]);
    let running: { round: number; memberId: string } | undefined;
    for (let attempt = 0; attempt < 100 && !running; attempt += 1) {
      const state = await instance.rpc.dispatch("plugin.groups.roundState", {
        instanceId: INSTANCE, threadId: group, turnId: sent.turn.id,
      }) as { members: Array<{ round: number; memberId: string; status: string }> };
      running = state.members.find((member) => member.status === "running");
      if (!running) await Bun.sleep(5);
    }
    if (!running) throw new Error("no running member");
    const stopped = await instance.rpc.dispatch("plugin.groups.stopMember", {
      instanceId: INSTANCE, threadId: group, participantId: running.memberId,
    }) as { cancelled: number };
    expect(stopped.cancelled).toBe(1);
    const statuses = instance.threads.db.transaction((session) => session.all<{ member_id: string; status: string }>(
      "SELECT member_id, status FROM work_items WHERE turn_id = ? ORDER BY round, created_at, id", [sent.turn.id],
    ), "deferred");
    expect(statuses.find((row) => row.member_id === running!.memberId)?.status).toBe("cancelled");
    expect(statuses.some((row) => row.member_id !== running!.memberId && row.status !== "cancelled")).toBe(true);

    const all = await instance.rpc.dispatch("plugin.groups.stopAll", {
      instanceId: INSTANCE, threadId: group,
    }) as { cancelled: number };
    expect(all.cancelled).toBe(1);
    release?.();
    await waitForTurnState(instance, group, sent.turn.id, ["terminal"]);
  } finally {
    release?.();
    await instance.stop();
    await cleanupRoot(root);
  }
});
