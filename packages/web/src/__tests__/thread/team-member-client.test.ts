import { describe, expect, it, vi } from "vitest";
import {
  TEAM_MEMBER_RPCS,
  aggregateMemberStates,
  attachTeamMember,
  createTeamMember,
  deriveMemberState,
  deriveTeam,
  detachTeamMember,
  dispatchTeamMembers,
  listTeamDispatches,
  listTeamMembers,
  memberStateFromDispatch,
  memberStateFromSources,
  pickMemberState,
  type TeamDispatch,
  type TeamMember,
} from "../../thread/team-client";
import type { ThreadEngine, ThreadScope } from "../../thread/store";

function makeMember(overrides: Partial<TeamMember> & { id: string }): TeamMember {
  return {
    instanceId: "i1",
    leadThreadId: "lead-1",
    memberThreadId: `member-${overrides.id}`,
    kind: "worker",
    label: overrides.id,
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

function makeDispatch(overrides: Partial<TeamDispatch> & { id: string; status: TeamDispatch["status"] }): TeamDispatch {
  return {
    instanceId: "i1",
    leadThreadId: "lead-1",
    memberThreadId: "member-1",
    source: "lead_tool",
    deliveryRequestId: `delivery-${overrides.id}`,
    promptPreview: "Do the thing",
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z",
    ...overrides,
  };
}

function fakeStore(relay = false) {
  const rpc = vi.fn(async (name: string, input: unknown, routing?: unknown) => ({ name, input, routing }));
  const panes = new Map<string, unknown>();
  const turns = new Map<string, unknown>();
  const store = {
    rpc,
    isConfirmedRelay: () => relay,
    pane: (scope: ThreadScope) => panes.get(`${scope.instanceId}:${scope.threadId}`),
    activeTurn: (scope: ThreadScope) => turns.get(`${scope.instanceId}:${scope.threadId}`),
  } as unknown as ThreadEngine;
  return { store, rpc, panes, turns };
}

describe("team-client RPC wrappers", () => {
  it("calls the six frozen RPCs with exact payloads and only adds routing on confirmed relay", async () => {
    const { store, rpc } = fakeStore(false);
    await listTeamMembers(store, { instanceId: "i1", leadThreadId: "lead-1" });
    await createTeamMember(store, { instanceId: "i1", leadThreadId: "lead-1", label: "Ada", agent: "codex" });
    await attachTeamMember(store, { instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "m1" });
    await detachTeamMember(store, { instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "m1" });
    await dispatchTeamMembers(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadIds: ["m1", "m2"],
      text: "Ship it",
      requestId: "req-1",
    });
    await listTeamDispatches(store, { instanceId: "i1", leadThreadId: "lead-1", limit: 20 });

    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      TEAM_MEMBER_RPCS.list,
      TEAM_MEMBER_RPCS.create,
      TEAM_MEMBER_RPCS.attach,
      TEAM_MEMBER_RPCS.detach,
      TEAM_MEMBER_RPCS.dispatch,
      TEAM_MEMBER_RPCS.dispatches,
    ]);
    expect(rpc.mock.calls[0]![1]).toEqual({ instanceId: "i1", leadThreadId: "lead-1" });
    expect(rpc.mock.calls[1]![1]).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      label: "Ada",
      agent: "codex",
    });
    expect(rpc.mock.calls[2]![1]).toEqual({ instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "m1" });
    expect(rpc.mock.calls[3]![1]).toEqual({ instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "m1" });
    expect(rpc.mock.calls[4]![1]).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadIds: ["m1", "m2"],
      text: "Ship it",
      requestId: "req-1",
    });
    expect(rpc.mock.calls[5]![1]).toEqual({ instanceId: "i1", leadThreadId: "lead-1", limit: 20 });
    expect(rpc.mock.calls.every(([, , routing]) => routing === undefined)).toBe(true);

    const relay = fakeStore(true);
    await listTeamMembers(relay.store, { instanceId: "i1", leadThreadId: "lead-1" });
    expect(relay.rpc).toHaveBeenCalledWith(
      TEAM_MEMBER_RPCS.list,
      { instanceId: "i1", leadThreadId: "lead-1" },
      { instanceId: "i1" },
    );
  });

  it("attaches { instanceId } routing to all six team RPCs on a confirmed relay", async () => {
    const relay = fakeStore(true);
    await listTeamMembers(relay.store, { instanceId: "i9", leadThreadId: "lead-9" });
    await createTeamMember(relay.store, { instanceId: "i9", leadThreadId: "lead-9", label: "Ada" });
    await attachTeamMember(relay.store, { instanceId: "i9", leadThreadId: "lead-9", memberThreadId: "m9" });
    await detachTeamMember(relay.store, { instanceId: "i9", leadThreadId: "lead-9", memberThreadId: "m9" });
    await dispatchTeamMembers(relay.store, {
      instanceId: "i9",
      leadThreadId: "lead-9",
      memberThreadIds: ["m9"],
      text: "Go",
      requestId: "req-9",
    });
    await listTeamDispatches(relay.store, { instanceId: "i9", leadThreadId: "lead-9", limit: 5 });
    expect(relay.rpc.mock.calls.map(([name]) => name)).toEqual([
      TEAM_MEMBER_RPCS.list,
      TEAM_MEMBER_RPCS.create,
      TEAM_MEMBER_RPCS.attach,
      TEAM_MEMBER_RPCS.detach,
      TEAM_MEMBER_RPCS.dispatch,
      TEAM_MEMBER_RPCS.dispatches,
    ]);
    for (const [, input, routing] of relay.rpc.mock.calls) {
      expect((input as { instanceId: string }).instanceId).toBe("i9");
      expect(routing).toEqual({ instanceId: "i9" });
    }
  });

  it("preserves optional detach stopActiveTurn only when requested", async () => {
    const { store, rpc } = fakeStore(false);
    await detachTeamMember(store, { instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "m1" });
    await detachTeamMember(store, {
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      stopActiveTurn: true,
    });
    expect(rpc.mock.calls[0]![1]).toEqual({ instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "m1" });
    expect(rpc.mock.calls[1]![1]).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "m1",
      stopActiveTurn: true,
    });
  });
});

describe("team member state projection", () => {
  it("orders the five states by the frozen priority", () => {
    expect(pickMemberState(["idle", "completed"])).toBe("completed");
    expect(pickMemberState(["completed", "running"])).toBe("running");
    expect(pickMemberState(["running", "failed"])).toBe("failed");
    expect(pickMemberState(["failed", "needs_approval"])).toBe("needs_approval");
    expect(pickMemberState([])).toBe("idle");
    expect(aggregateMemberStates(["idle", "completed", "failed", "running"])).toBe("failed");
  });

  it("maps all six dispatch statuses onto the five member states", () => {
    expect(memberStateFromDispatch({ status: "needs_approval" })).toBe("needs_approval");
    expect(memberStateFromDispatch({ status: "failed" })).toBe("failed");
    expect(memberStateFromDispatch({ status: "running" })).toBe("running");
    expect(memberStateFromDispatch({ status: "delivered" })).toBe("running");
    expect(memberStateFromDispatch({ status: "completed" })).toBe("completed");
    expect(memberStateFromDispatch({ status: "stopped" })).toBe("idle");
  });

  it("combines open interactions, running turns and the latest dispatch for one member", () => {
    expect(memberStateFromSources({
      pane: { interactions: [{ status: "open" }] as never, turns: [] },
    })).toBe("needs_approval");
    expect(memberStateFromSources({
      pane: { interactions: [], turns: [{ state: "running" }] as never },
    })).toBe("running");
    expect(memberStateFromSources({
      activeTurn: { state: "waiting-human" },
    })).toBe("needs_approval");
    expect(memberStateFromSources({
      dispatches: [
        makeDispatch({ id: "older", status: "failed", updatedAt: "2026-12-21T00:00:00.000Z" }),
        makeDispatch({ id: "newer", status: "completed", updatedAt: "2026-12-21T01:00:00.000Z" }),
      ],
      memberThreadId: "member-1",
    })).toBe("completed");
    expect(memberStateFromSources({
      pane: { interactions: [], turns: [{ state: "running" }] as never },
      dispatches: [makeDispatch({ id: "failed", status: "failed" })],
      memberThreadId: "member-1",
    })).toBe("failed");
  });

  it("derives every member and the aggregate from pane, active turn and dispatches", () => {
    const { store, panes, turns } = fakeStore();
    panes.set("i1:member-a", { interactions: [], turns: [] });
    panes.set("i1:member-b", { interactions: [{ status: "open" }], turns: [] });
    turns.set("i1:member-c", { state: "running" });
    const members = [
      makeMember({ id: "a", memberThreadId: "member-a" }),
      makeMember({ id: "b", memberThreadId: "member-b" }),
      makeMember({ id: "c", memberThreadId: "member-c" }),
      makeMember({ id: "d", memberThreadId: "member-d" }),
    ];
    const dispatches = [
      makeDispatch({ id: "a-done", memberThreadId: "member-a", status: "completed" }),
      makeDispatch({ id: "d-failed", memberThreadId: "member-d", status: "failed" }),
    ];
    expect(deriveMemberState(store, { instanceId: "i1", threadId: "member-a" }, dispatches, "member-a")).toBe("completed");
    expect(deriveMemberState(store, { instanceId: "i1", threadId: "member-b" }, dispatches, "member-b")).toBe("needs_approval");
    expect(deriveMemberState(store, { instanceId: "i1", threadId: "member-c" }, dispatches, "member-c")).toBe("running");
    const team = deriveTeam(store, members, dispatches);
    expect(team.members.map((entry) => entry.state)).toEqual(["completed", "needs_approval", "running", "failed"]);
    expect(team.aggregate).toBe("needs_approval");
  });
});
