import type { ThreadEngine, ThreadPaneState, ThreadScope, ThreadActiveTurn } from "./store";

/** The frozen A-stream contract for team members and their dispatches. */
export interface TeamMember {
  id: string;
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  kind: TeamMemberKind;
  label: string;
  createdAt: string;
  updatedAt: string;
}

export type TeamMemberKind = "worker" | "partner";

export type TeamDispatchStatus =
  | "delivered"
  | "running"
  | "needs_approval"
  | "completed"
  | "failed"
  | "stopped";

export interface TeamDispatch {
  id: string;
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  source: "user_mention" | "lead_tool";
  leadTurnId?: string;
  memberTurnId?: string;
  deliveryRequestId: string;
  promptPreview: string;
  status: TeamDispatchStatus;
  resultSummary?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export type TeamMemberState = "needs_approval" | "failed" | "running" | "completed" | "idle";

/** Higher wins when several signals describe one member. */
export const TEAM_MEMBER_STATE_PRIORITY: Record<TeamMemberState, number> = {
  needs_approval: 5,
  failed: 4,
  running: 3,
  completed: 2,
  idle: 1,
};

export const TEAM_MEMBER_STATE_ORDER: readonly TeamMemberState[] = [
  "needs_approval",
  "failed",
  "running",
  "completed",
  "idle",
];

export function pickMemberState(states: readonly TeamMemberState[]): TeamMemberState {
  let best: TeamMemberState = "idle";
  for (const state of states) {
    if (TEAM_MEMBER_STATE_PRIORITY[state] > TEAM_MEMBER_STATE_PRIORITY[best]) best = state;
  }
  return best;
}

export function aggregateMemberStates(states: readonly TeamMemberState[]): TeamMemberState {
  return pickMemberState(states);
}

export function memberStateFromDispatch(dispatch: Pick<TeamDispatch, "status"> | null | undefined): TeamMemberState {
  switch (dispatch?.status) {
    case "needs_approval":
      return "needs_approval";
    case "failed":
      return "failed";
    case "running":
    case "delivered":
      return "running";
    case "completed":
      return "completed";
    case "stopped":
    default:
      return "idle";
  }
}

export interface TeamMembersListInput {
  instanceId: string;
  leadThreadId: string;
}

export interface TeamMembersListResult {
  members: TeamMember[];
  dispatches: TeamDispatch[];
}

export interface TeamMembersCreateInput {
  instanceId: string;
  leadThreadId: string;
  label?: string;
  agent?: string;
  model?: string;
  effort?: string;
}

export interface TeamMembersCreateResult {
  member: TeamMember;
  thread: import("@ganglion/xacpx-relay-protocol").Thread;
}

export interface TeamMembersAttachInput {
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  label?: string;
}

export interface TeamMembersAttachResult {
  member: TeamMember;
  alreadyMember: boolean;
}

export interface TeamMembersDetachInput {
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  stopActiveTurn?: boolean;
}

export interface TeamMembersDetachResult {
  detached: boolean;
  stoppedTurnId?: string;
}

export interface TeamMembersDispatchInput {
  instanceId: string;
  leadThreadId: string;
  memberThreadIds: string[];
  text: string;
  requestId: string;
}

export interface TeamMembersDispatchResult {
  dispatches: TeamDispatch[];
}

export interface TeamDispatchesListInput {
  instanceId: string;
  leadThreadId: string;
  limit?: number;
}

export interface TeamDispatchesListResult {
  dispatches: TeamDispatch[];
}

export const TEAM_MEMBER_RPCS = {
  list: "team.members.list",
  create: "team.members.create",
  attach: "team.members.attach",
  detach: "team.members.detach",
  dispatch: "team.members.dispatch",
  dispatches: "team.dispatches.list",
} as const;

function routingFor(store: ThreadEngine, instanceId: string) {
  return store.isConfirmedRelay() ? { instanceId } : undefined;
}

export function listTeamMembers(store: ThreadEngine, input: TeamMembersListInput): Promise<TeamMembersListResult> {
  return store.rpc<TeamMembersListResult>(
    TEAM_MEMBER_RPCS.list,
    { instanceId: input.instanceId, leadThreadId: input.leadThreadId },
    routingFor(store, input.instanceId),
  );
}

export function createTeamMember(store: ThreadEngine, input: TeamMembersCreateInput): Promise<TeamMembersCreateResult> {
  return store.rpc<TeamMembersCreateResult>(
    TEAM_MEMBER_RPCS.create,
    {
      instanceId: input.instanceId,
      leadThreadId: input.leadThreadId,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.agent !== undefined ? { agent: input.agent } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
    },
    routingFor(store, input.instanceId),
  );
}

export function attachTeamMember(store: ThreadEngine, input: TeamMembersAttachInput): Promise<TeamMembersAttachResult> {
  return store.rpc<TeamMembersAttachResult>(
    TEAM_MEMBER_RPCS.attach,
    {
      instanceId: input.instanceId,
      leadThreadId: input.leadThreadId,
      memberThreadId: input.memberThreadId,
      ...(input.label !== undefined ? { label: input.label } : {}),
    },
    routingFor(store, input.instanceId),
  );
}

export function detachTeamMember(store: ThreadEngine, input: TeamMembersDetachInput): Promise<TeamMembersDetachResult> {
  return store.rpc<TeamMembersDetachResult>(
    TEAM_MEMBER_RPCS.detach,
    {
      instanceId: input.instanceId,
      leadThreadId: input.leadThreadId,
      memberThreadId: input.memberThreadId,
      ...(input.stopActiveTurn !== undefined ? { stopActiveTurn: input.stopActiveTurn } : {}),
    },
    routingFor(store, input.instanceId),
  );
}

export function dispatchTeamMembers(store: ThreadEngine, input: TeamMembersDispatchInput): Promise<TeamMembersDispatchResult> {
  return store.rpc<TeamMembersDispatchResult>(
    TEAM_MEMBER_RPCS.dispatch,
    {
      instanceId: input.instanceId,
      leadThreadId: input.leadThreadId,
      memberThreadIds: [...input.memberThreadIds],
      text: input.text,
      requestId: input.requestId,
    },
    routingFor(store, input.instanceId),
  );
}

export function listTeamDispatches(store: ThreadEngine, input: TeamDispatchesListInput): Promise<TeamDispatchesListResult> {
  return store.rpc<TeamDispatchesListResult>(
    TEAM_MEMBER_RPCS.dispatches,
    {
      instanceId: input.instanceId,
      leadThreadId: input.leadThreadId,
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    },
    routingFor(store, input.instanceId),
  );
}

export function memberScope(member: Pick<TeamMember, "instanceId" | "memberThreadId"> | { instanceId: string; memberThreadId: string }): ThreadScope {
  return { instanceId: member.instanceId, threadId: member.memberThreadId };
}

export interface MemberStateSources {
  pane?: Pick<ThreadPaneState, "interactions" | "turns"> | null;
  activeTurn?: Pick<ThreadActiveTurn, "state"> | null;
  dispatches?: readonly TeamDispatch[];
  memberThreadId?: string;
}

/** Pure state projection used by the tab badge, member header and team summary. */
export function memberStateFromSources(sources: MemberStateSources): TeamMemberState {
  const states: TeamMemberState[] = [];
  if (sources.pane?.interactions?.some((interaction) => interaction.status === "open")) {
    states.push("needs_approval");
  }
  if (sources.pane?.turns?.some((turn) => turn.state === "running")) {
    states.push("running");
  }
  if (sources.activeTurn) {
    states.push(sources.activeTurn.state === "waiting-human" ? "needs_approval" : "running");
  }
  const dispatches = sources.dispatches ?? [];
  const relevant = sources.memberThreadId
    ? dispatches.filter((dispatch) => dispatch.memberThreadId === sources.memberThreadId)
    : dispatches;
  const latest = [...relevant].sort((left, right) => {
    const updated = String(right.updatedAt ?? "").localeCompare(String(left.updatedAt ?? ""));
    if (updated !== 0) return updated;
    return String(right.createdAt ?? "").localeCompare(String(left.createdAt ?? ""));
  })[0];
  if (latest) states.push(memberStateFromDispatch(latest));
  return pickMemberState(states);
}

export function deriveThreadState(store: ThreadEngine, scope: ThreadScope): TeamMemberState {
  return memberStateFromSources({
    pane: store.pane(scope),
    activeTurn: store.activeTurn(scope),
    memberThreadId: scope.threadId,
  });
}

export function deriveMemberState(
  store: ThreadEngine,
  scope: ThreadScope,
  dispatches: readonly TeamDispatch[] = [],
  memberThreadId: string = scope.threadId,
): TeamMemberState {
  return memberStateFromSources({
    pane: store.pane(scope),
    activeTurn: store.activeTurn(scope),
    dispatches,
    memberThreadId,
  });
}

export interface DerivedTeamMember {
  member: TeamMember;
  scope: ThreadScope;
  state: TeamMemberState;
}

export interface DerivedTeam {
  members: DerivedTeamMember[];
  aggregate: TeamMemberState;
}

/** One pass over the team: every member's live state plus the team aggregate. */
export function deriveTeam(
  store: ThreadEngine,
  members: readonly TeamMember[],
  dispatches: readonly TeamDispatch[] = [],
): DerivedTeam {
  const derived = members.map((member) => {
    const scope = memberScope(member);
    return {
      member,
      scope,
      state: deriveMemberState(store, scope, dispatches, member.memberThreadId),
    };
  });
  return {
    members: derived,
    aggregate: aggregateMemberStates(derived.map((entry) => entry.state)),
  };
}

/** Stable single-token handle inserted after @ for a team member. Labels with
 * spaces would break the composer's mention token, so they become hyphens;
 * duplicate labels get a short suffix from the real thread id. */
export function teamMemberHandle(member: Pick<TeamMember, "label" | "memberThreadId">, all: readonly Pick<TeamMember, "label" | "memberThreadId">[] = []): string {
  const base = member.label.trim().replace(/[^\p{L}\p{N}_.-]+/gu, "-").replace(/^-+|-+$/g, "") || "member";
  const clashes = all.filter((other) => other.memberThreadId !== member.memberThreadId
    && (other.label.trim().replace(/[^\p{L}\p{N}_.-]+/gu, "-").replace(/^-+|-+$/g, "") || "member") === base);
  return clashes.length > 0 ? `${base}-${member.memberThreadId.slice(-4)}` : base;
}

export interface ParsedTeamMentions {
  memberThreadIds: string[];
  text: string;
}

/** Pull every @handle naming a visible team member out of a Lead prompt. The
 * remaining task text is sent to each named member; a prompt that is only
 * mentions still sends its original wording so the action is never a no-op. */
export function parseTeamMentions(text: string, members: readonly TeamMember[]): ParsedTeamMentions {
  const ids = new Set<string>();
  const handles = members.map((member) => ({
    member,
    handle: teamMemberHandle(member, members).toLowerCase(),
    raw: member.label.trim().toLowerCase(),
  }));
  const token = /@([^\s@]+)/gu;
  let matched = false;
  const stripped = text.replace(token, (whole, rawHandle: string) => {
    const normalized = rawHandle.toLowerCase();
    const hit = handles.find((entry) => entry.handle === normalized || entry.raw === normalized);
    if (!hit) return whole;
    ids.add(hit.member.memberThreadId);
    matched = true;
    return "";
  }).replace(/[ \t]{2,}/g, " ").trim();
  return {
    memberThreadIds: [...ids],
    text: matched ? (stripped || text.trim()) : text.trim(),
  };
}
