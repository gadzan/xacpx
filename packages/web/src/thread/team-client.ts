import type { ThreadEngine, ThreadPaneState, ThreadScope, ThreadActiveTurn } from "./store";

/** The frozen A-stream contract for team members and their dispatches. */
export interface TeamMember {
  id: string;
  /** The Lead/team instance that owns the team relationship. */
  instanceId: string;
  /** Target machine that runs this member's thread; defaults to instanceId. */
  memberInstanceId?: string;
  leadThreadId: string;
  memberThreadId: string;
  kind: TeamMemberKind;
  label: string;
  /** Frozen Phase 1 role snapshot added with team role templates. */
  roleTemplateId?: string;
  roleName?: string;
  readOnly?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TeamRoleTemplate {
  id: string;
  name: string;
  description: string;
  prompt: string;
  readOnly: boolean;
  builtin: boolean;
  /** Optional defaults/timestamps from the server. */
  defaultLabel?: string;
  defaultAgent?: string;
  defaultModel?: string;
  defaultEffort?: string;
  defaultName?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface TeamPresetSlot {
  label?: string;
  roleTemplateId?: string;
  roleName: string;
  rolePrompt: string;
  readOnly: boolean;
  agent?: string;
  model?: string;
  effort?: string;
  /** Reserved for Phase 2 device-bound presets. */
  memberInstanceId?: string;
}

export interface TeamPreset {
  id: string;
  name: string;
  description: string;
  slots: TeamPresetSlot[];
  builtin?: boolean;
  readOnly?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type TeamTemplateKind = "role" | "preset";

export interface TeamTemplatesListInput {
  instanceId: string;
}

export interface TeamTemplatesListResult {
  roles: TeamRoleTemplate[];
  presets: TeamPreset[];
}

/** Backward-compatible aliases for older daemons/tests. */
export interface TeamTemplatesSenseResult {
  roles?: TeamRoleTemplate[];
  presets?: TeamPreset[];
  templates?: TeamRoleTemplate[];
  roleTemplates?: TeamRoleTemplate[];
  teamPresets?: TeamPreset[];
}

export type TeamRoleTemplateMutateInput = {
  instanceId: string;
  kind: "role";
  id?: string;
  userId?: string;
  name: string;
  description?: string;
  prompt: string;
  readOnly: boolean;
};

export type TeamPresetMutateInput = {
  instanceId: string;
  kind: "preset";
  id?: string;
  userId?: string;
  name: string;
  description?: string;
  slots: TeamPresetSlot[];
};

export type TeamTemplateMutateInput = TeamRoleTemplateMutateInput | TeamPresetMutateInput;

export interface TeamTemplateMutateResult {
  role?: TeamRoleTemplate;
  preset?: TeamPreset;
  /** Backward-compatible aliases for older daemons/tests. */
  template?: TeamRoleTemplate;
  roleTemplate?: TeamRoleTemplate;
  teamPreset?: TeamPreset;
  templates?: TeamRoleTemplate[];
  presets?: TeamPreset[];
}

export interface TeamTemplateRemoveInput {
  instanceId: string;
  kind: TeamTemplateKind;
  id: string;
}

export interface TeamTemplateRemoveResult {
  removed: boolean;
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
  /** Target machine that runs the member thread; defaults to instanceId. */
  memberInstanceId?: string;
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
  /** Remote target only: omit for local creation. */
  memberInstanceId?: string;
  /** Remote target only: omit for local creation (keeps the Lead workspace). */
  workspaceId?: string;
  label?: string;
  agent?: string;
  model?: string;
  effort?: string;
  roleTemplateId?: string;
  roleName?: string;
  rolePrompt?: string;
  readOnly?: boolean;
  requestId?: string;
}

export interface TeamMembersCreateResult {
  member: TeamMember;
  thread: import("@ganglion/xacpx-relay-protocol").Thread;
}

export interface TeamMembersAttachInput {
  instanceId: string;
  leadThreadId: string;
  memberThreadId: string;
  /** Remote target only: omit when attaching a local thread. */
  memberInstanceId?: string;
  label?: string;
  roleTemplateId?: string;
  roleName?: string;
  rolePrompt?: string;
  readOnly?: boolean;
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

export const TEAM_TEMPLATE_RPCS = {
  list: "team.templates.list",
  mutate: "team.templates.mutate",
  remove: "team.templates.remove",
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
      ...(input.memberInstanceId !== undefined ? { memberInstanceId: input.memberInstanceId } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.agent !== undefined ? { agent: input.agent } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
      ...(input.roleTemplateId !== undefined ? { roleTemplateId: input.roleTemplateId } : {}),
      ...(input.roleName !== undefined ? { roleName: input.roleName } : {}),
      ...(input.rolePrompt !== undefined ? { rolePrompt: input.rolePrompt } : {}),
      ...(input.readOnly !== undefined ? { readOnly: input.readOnly } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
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
      ...(input.memberInstanceId !== undefined ? { memberInstanceId: input.memberInstanceId } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.roleTemplateId !== undefined ? { roleTemplateId: input.roleTemplateId } : {}),
      ...(input.roleName !== undefined ? { roleName: input.roleName } : {}),
      ...(input.rolePrompt !== undefined ? { rolePrompt: input.rolePrompt } : {}),
      ...(input.readOnly !== undefined ? { readOnly: input.readOnly } : {}),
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


export function listTeamTemplates(store: ThreadEngine, input: TeamTemplatesListInput): Promise<TeamTemplatesListResult> {
  return store.rpc<TeamTemplatesListResult & TeamTemplatesSenseResult>(
    TEAM_TEMPLATE_RPCS.list,
    { instanceId: input.instanceId },
    routingFor(store, input.instanceId),
  ).then((result) => normalizeTeamTemplatesResult(result));
}

export function normalizeTeamTemplatesResult(
  result: TeamTemplatesListResult | TeamTemplatesSenseResult | null | undefined,
): TeamTemplatesListResult {
  if (!result) return { roles: [], presets: [] };
  const raw = result as TeamTemplatesSenseResult;
  return {
    roles: Array.isArray(raw.roles)
      ? raw.roles
      : Array.isArray(raw.templates)
        ? raw.templates
        : Array.isArray(raw.roleTemplates) ? raw.roleTemplates : [],
    presets: Array.isArray(raw.presets)
      ? raw.presets
      : Array.isArray(raw.teamPresets) ? raw.teamPresets : [],
  };
}

export function mutateTeamTemplate(
  store: ThreadEngine,
  input: TeamTemplateMutateInput,
): Promise<TeamTemplateMutateResult> {
  const body: Record<string, unknown> = { instanceId: input.instanceId, kind: input.kind };
  if (input.id !== undefined) body.id = input.id;
  if (input.userId !== undefined) body.userId = input.userId;
  body.name = input.name;
  if (input.description !== undefined) body.description = input.description;
  if (input.kind === "role") {
    body.prompt = input.prompt;
    body.readOnly = input.readOnly;
  } else {
    body.slots = input.slots.map((slot) => ({
      ...(slot.label !== undefined ? { label: slot.label } : {}),
      ...(slot.roleTemplateId !== undefined ? { roleTemplateId: slot.roleTemplateId } : {}),
      roleName: slot.roleName,
      rolePrompt: slot.rolePrompt,
      readOnly: slot.readOnly,
      ...(slot.agent !== undefined ? { agent: slot.agent } : {}),
      ...(slot.model !== undefined ? { model: slot.model } : {}),
      ...(slot.effort !== undefined ? { effort: slot.effort } : {}),
      ...(slot.memberInstanceId !== undefined ? { memberInstanceId: slot.memberInstanceId } : {}),
    }));
  }
  return store.rpc<TeamTemplateMutateResult>(
    TEAM_TEMPLATE_RPCS.mutate,
    body,
    routingFor(store, input.instanceId),
  );
}

export function removeTeamTemplate(
  store: ThreadEngine,
  input: TeamTemplateRemoveInput,
): Promise<TeamTemplateRemoveResult> {
  return store.rpc<TeamTemplateRemoveResult>(
    TEAM_TEMPLATE_RPCS.remove,
    { instanceId: input.instanceId, kind: input.kind, id: input.id },
    routingFor(store, input.instanceId),
  );
}

export const listTeamRoleTemplates = listTeamTemplates;
export const mutateTeamRoleTemplate = mutateTeamTemplate;
export const removeTeamRoleTemplate = removeTeamTemplate;

/** The machine that actually runs a member's thread. Team operations still
 * stay on `member.instanceId` (the Lead's instance). */
export function teamMemberInstanceId(
  member: Pick<TeamMember, "instanceId"> & { memberInstanceId?: string },
): string {
  return member.memberInstanceId?.trim() || member.instanceId;
}

export function memberScope(
  member: Pick<TeamMember, "instanceId" | "memberThreadId"> & { memberInstanceId?: string },
): ThreadScope {
  return { instanceId: teamMemberInstanceId(member), threadId: member.memberThreadId };
}

/** Composite identity that never collides across machines with equal thread ids. */
export function memberScopeKey(
  member: Pick<TeamMember, "instanceId" | "memberThreadId"> & { memberInstanceId?: string },
): string {
  const scope = memberScope(member);
  return `${scope.instanceId}:${scope.threadId}`;
}

export function memberScopeKeyOf(instanceId: string, threadId: string): string {
  return `${instanceId}:${threadId}`;
}

export function dispatchMemberScope(
  dispatch: Pick<TeamDispatch, "instanceId" | "memberThreadId"> & { memberInstanceId?: string },
): ThreadScope {
  return {
    instanceId: dispatch.memberInstanceId?.trim() || dispatch.instanceId,
    threadId: dispatch.memberThreadId,
  };
}

export function dispatchMemberScopeKey(
  dispatch: Pick<TeamDispatch, "instanceId" | "memberThreadId"> & { memberInstanceId?: string },
): string {
  const scope = dispatchMemberScope(dispatch);
  return `${scope.instanceId}:${scope.threadId}`;
}

export interface MemberStateSources {
  pane?: Pick<ThreadPaneState, "interactions" | "turns"> | null;
  activeTurn?: Pick<ThreadActiveTurn, "state"> | null;
  dispatches?: readonly TeamDispatch[];
  memberThreadId?: string;
  memberInstanceId?: string;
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
    ? dispatches.filter((dispatch) => (
        dispatch.memberThreadId === sources.memberThreadId
        && (sources.memberInstanceId === undefined
          || dispatch.memberInstanceId === undefined
          || dispatch.memberInstanceId === sources.memberInstanceId)
      ))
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
  memberInstanceId?: string,
): TeamMemberState {
  return memberStateFromSources({
    pane: store.pane(scope),
    activeTurn: store.activeTurn(scope),
    dispatches,
    memberThreadId,
    ...(memberInstanceId !== undefined ? { memberInstanceId } : {}),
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
      state: deriveMemberState(store, scope, dispatches, member.memberThreadId, scope.instanceId),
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
