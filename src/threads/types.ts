import type { JsonValue } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "./db";

export type ThreadKind = "session" | "direct" | "group" | "topic";
export type ThreadUsage = "chat" | "team-internal";
export const TEAM_INTERNAL_USAGE = "team-internal" as const;
export type RemovalPhase = "active" | "previewed" | "deleting" | "indeterminate" | "retired";
export type TurnKind = "prompt" | "orchestration" | "scheduled" | "group";
export type TurnStatus =
  | "accepted"
  | "routing"
  | "running"
  | "waiting-human"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "indeterminate";
export type WorkItemStatus = "queued" | "blocked" | "running" | "completed" | "failed" | "cancelled" | "indeterminate";
export type AttemptStatus = "pending" | "claimed" | "started" | "completed" | "failed" | "cancelled" | "indeterminate";
export type SideEffectClass = "unknown" | "read-only" | "mutating";

export interface ThreadPolicy {
  status?: "active" | "deleting";
  parked?: unknown;
  handoff?: unknown;
  switch?: unknown;
  forkedFrom?: { threadId: string; throughSeq: number };
  [key: string]: unknown;
}

export interface Thread {
  id: string;
  kind: ThreadKind;
  usage?: ThreadUsage;
  parentThreadId?: string;
  title: string;
  workspaceId: string;
  archived: boolean;
  queuePaused?: boolean;
  clearEpoch: number;
  nextSeq: number;
  revision: number;
  policy: ThreadPolicy;
  executionInstanceId?: string;
  executionDriver?: string;
  switchTarget?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface Profile {
  id: string;
  name: string;
  agent: string;
  driver: string;
  model?: string;
  effort?: string;
  persona?: string;
  instructions?: string;
  avatar?: unknown;
  workspaceId: string;
  removalPhase: RemovalPhase;
  createdAt: string;
  updatedAt: string;
}

export interface Member {
  id: string;
  threadId: string;
  profileId: string;
  role: string;
  enabled: boolean;
  memoryCursor: number;
  runtimeBinding?: unknown;
}

export interface Workspace {
  id: string;
  name: string;
  path: string;
  kind: "registered" | "dedicated" | "worktree";
  parentWorkspaceId?: string;
  branch?: string;
  executionInstanceId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Turn {
  id: string;
  threadId: string;
  kind: TurnKind;
  status: TurnStatus;
  requestId: string;
  /** Host-verified single-member target; absent for ordinary turns. */
  directedMemberId?: string;
  clearEpoch: number;
  revision: number;
  budget?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface WorkItem {
  id: string;
  turnId: string;
  threadId: string;
  memberId: string;
  status: WorkItemStatus;
  dependsOn: string[];
  round: number;
  createdAt: string;
  updatedAt: string;
}

export interface Attempt {
  id: string;
  workItemId: string;
  status: AttemptStatus;
  ownerId?: string;
  leaseExpiresAt?: string;
  generation: number;
  sideEffectClass: SideEffectClass;
  result?: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadEvent {
  id: number;
  seq: number;
  threadId: string;
  turnId?: string;
  workItemId?: string;
  kind: string;
  actor: string;
  payload: unknown;
  createdAt: string;
}

export interface Receipt {
  scope: string;
  source: string;
  requestId: string;
  fingerprint: string;
  resultRef?: string;
  createdAt: string;
}

export interface CreateThreadInput {
  id?: string;
  kind: ThreadKind;
  usage?: ThreadUsage;
  parentThreadId?: string;
  title: string;
  workspaceId: string;
  policy?: ThreadPolicy;
  executionInstanceId?: string;
  executionDriver?: string;
}

export interface CreateProfileInput {
  id?: string;
  name: string;
  agent: string;
  driver: string;
  workspaceId: string;
  model?: string;
  effort?: string;
  persona?: string;
  instructions?: string;
  avatar?: unknown;
}

export interface CreateWorkspaceInput {
  id?: string;
  name: string;
  path: string;
  kind?: Workspace["kind"];
  parentWorkspaceId?: string;
  branch?: string;
  executionInstanceId?: string;
}

export interface AddMemberInput {
  id?: string;
  threadId: string;
  profileId: string;
  role?: string;
  runtimeBinding?: unknown;
}

export interface AcceptInput {
  threadId: string;
  memberId: string;
  text: string;
  kind?: TurnKind;
  scope: string;
  source: string;
  requestId: string;
  /** Set only by host-directed delivery; persisted and honored by routing. */
  directedMemberId?: string;
  fingerprint?: string;
  sideEffectClass?: SideEffectClass;
  effectProvenance?: "declared-enforced";
  payload?: unknown;
}

export interface AcceptResult {
  turnId: string;
  replayed: boolean;
}

export interface Claim {
  attemptId: string;
  workItemId: string;
  turnId: string;
  threadId: string;
  generation: number;
  ownerId: string;
  leaseExpiresAt: string;
  clearEpoch: number;
  sideEffectClass: SideEffectClass;
}

export interface RouteResult {
  turnId: string;
  workItemIds: string[];
}

/**
 * Host-only delivery contract for a single verified member.
 * It is intentionally not exposed as a public RPC: callers (including the
 * team host) must provide a verified thread/member pair from host context.
 */
export interface DirectedDeliveryInput {
  instanceId: string;
  threadId: string;
  memberId: string;
  text: string;
  requestId: string;
  source?: string;
  /** Host-only turn metadata (for example team batch attribution); stored on the message event. */
  metadata?: Record<string, unknown>;
}

export interface DirectedDeliveryResult {
  turnId: string;
  workItemId: string;
  memberId: string;
  replayed: boolean;
}

export interface ThreadDirectedDeliveryPort {
  deliver(input: DirectedDeliveryInput): Promise<DirectedDeliveryResult>;
}

export interface SettleInput {
  claim: Claim;
  status: "completed" | "failed" | "cancelled" | "indeterminate";
  result?: unknown;
}

export interface ForkInput {
  sourceThreadId: string;
  throughSeq?: number;
  title?: string;
  parentThreadId?: string;
  executionInstanceId?: string;
  targetAgent?: string;
  /** Force the fork to be a standalone session (never a Bot/group kind). */
  targetKind?: "session";
  handoffMode?: "none" | "summary" | "full";
  /** Drop an inherited parent edge so the fork is independent (topics stay attached). */
  detachParent?: boolean;
}

export interface ForkResult {
  threadId: string;
  copiedEvents: number;
}

export interface TimelineInput {
  threadId: string;
  afterSeq?: number;
  limit?: number;
}

export interface TimelineResult {
  events: ThreadEvent[];
  nextCursor?: number;
}

export interface BeforeTurnInput {
  claim: Claim;
  thread: Thread;
  turn: Turn;
  workItem: WorkItem;
}

export interface BeforeTurnDecision {
  veto?: string;
  annotations?: Record<string, unknown>;
}

export interface RouteInput {
  thread: Thread;
  turn: Turn;
  requestedMemberIds?: string[];
}

export interface RouteDecision {
  memberIds: string[];
  /** Roundtable rounds; each round creates one work item per selected member. */
  rounds?: number;
  /** Members the routing snapshot offered; a decision may not name anyone else. */
  candidateMemberIds?: readonly string[];
}

export interface AfterTurnInput {
  thread: Thread;
  turn: Turn;
  workItem: WorkItem;
  attempt: Attempt;
}

/** Wave 2B: live team facts owned by plugin-team. Registered on
 *  ThreadsPlugin while plugin-team is enabled; absent means team
 *  semantics are off and member threads degrade to plain Threads. */
export interface TeamProvider {
  isMemberThread(threadId: string): boolean;
  applyRolePermission(
    threadId: string,
    permissionOverride: { permissionMode?: string; permissionPolicy?: unknown; threadPermissionMode?: string } | undefined,
    runtimeConfig?: { permissionMode?: string } | string,
  ): { permissionMode?: string; permissionPolicy?: unknown; threadPermissionMode?: string } | undefined;
}

export interface ThreadHooks {
  /** Any workspace under this root is Bot-private even before its SQLite row is reclassified. */
  dedicatedWorkspaceRoot?: string;
  /** Wave 2B: live team-membership answer from plugin-team when it is
   *  enabled; undefined falls back to the guarded core-session query. */
  isTeamMemberThread?: (threadId: string) => boolean | undefined;
  beforeTurn?: (input: BeforeTurnInput) => BeforeTurnDecision | void | Promise<BeforeTurnDecision | void>;
  route?: (input: RouteInput) => RouteDecision | Promise<RouteDecision>;
  afterTurn?: (input: AfterTurnInput) => void | Promise<void>;
}

export interface ThreadRouteTarget {
  agent?: string;
  model?: string;
  effort?: string;
  executionInstanceId?: string;
}

/** One routable participant as the host resolved it inside the snapshot transaction. */
export interface ThreadRouteCandidate {
  memberId: string;
  profileId: string;
  name: string;
  agent: string;
  role: string;
}

/** Everything a routing provider may read. Built in a single read-only transaction. */
export interface ThreadRouteSnapshot {
  threadId: string;
  turnId: string;
  kind: ThreadKind;
  clearEpoch: number;
  threadRevision: number;
  turnRevision: number;
  text: string;
  policy: Readonly<ThreadPolicy>;
  target?: Readonly<ThreadRouteTarget>;
  requestedMemberIds: readonly string[];
  candidates: readonly ThreadRouteCandidate[];
}

/** `pass` keeps looking; the first `select` or `reject` ends the turn's routing. */
export type ThreadRouteDecision =
  | { kind: "select"; memberIds: readonly string[] }
  | { kind: "reject"; reason: string }
  | { kind: "pass" };

export type ThreadRouteHandler = (
  snapshot: ThreadRouteSnapshot,
) => ThreadRouteDecision | void | Promise<ThreadRouteDecision | void>;

export interface ThreadRouteRegistration {
  priority?: number;
  pluginId?: string;
}

export interface ThreadRoutingPort {
  snapshot(turnId: string): ThreadRouteSnapshot;
  register(handler: ThreadRouteHandler, options?: ThreadRouteRegistration): () => void;
}

/** Legacy event payload, still emitted for providers written before the port existed. */
export interface ThreadRouteEvent {
  threadId: string;
  turnId: string;
  target?: ThreadRouteTarget;
}

/** Identity of one physical attempt; the memory port and turn hooks both key on it. */
export interface PluginTurnScope {
  threadId: string;
  turnId: string;
  workItemId: string;
  attemptId: string;
  memberId: string;
  clearEpoch: number;
  attemptGeneration: number;
}

export interface ThreadTurnBeforeEvent extends PluginTurnScope {
  input: { text: string };
  profile: Readonly<Pick<Profile, "id" | "name" | "agent" | "persona" | "instructions">>;
  annotations: Record<string, JsonValue>;
  veto?: string;
}

export interface ThreadAfterTurnEvent extends PluginTurnScope {
  status: "completed" | "cancelled" | "failed" | "indeterminate";
  resultSeq?: number;
  text?: string;
}

export interface ThreadWorkItemSettledEvent extends PluginTurnScope {
  status: "completed" | "cancelled" | "failed" | "indeterminate";
}

export interface ThreadMemorySnapshot {
  cursor: number;
  throughSeq: number;
  events: readonly ThreadEvent[];
}

export interface ThreadMemoryAdvanceInput {
  scope: PluginTurnScope;
  expectedCursor: number;
  throughSeq: number;
}

/** Monotonic per-member read cursor; only a completed attempt may commit one. */
export interface ThreadMemoryPort {
  snapshot(scope: PluginTurnScope, limit: number): ThreadMemorySnapshot;
  advance(input: ThreadMemoryAdvanceInput): "advanced" | "unchanged" | "stale";
}

export type ThreadProfileRef =
  | { profileId: string }
  /** The bundle owns the workspace, so an ensured profile never picks its own. */
  | { ensure: Omit<CreateProfileInput, "workspaceId"> };

export interface CreateThreadBundleInput {
  ownerInstanceId: string;
  thread: Omit<CreateThreadInput, "workspaceId">;
  workspace: { id: string } | { ensure: CreateWorkspaceInput };
  members: readonly { profile: ThreadProfileRef; role: string }[];
}

export interface CreateThreadBundleResult {
  thread: Thread;
  members: readonly Member[];
  event: ThreadEvent;
}

export interface ThreadCreationPort {
  createBundle(input: CreateThreadBundleInput): CreateThreadBundleResult;
}

export interface ThreadService {
  createThread(input: CreateThreadInput): Thread;
  /** Read-only permission preflight so callers can fail before writing a record. */
  assertThreadCreatable(input: {
    kind: ThreadKind;
    workspaceId: string;
    threadId?: string;
    parentThreadId?: string;
  }): void;
  createBundle(input: CreateThreadBundleInput): CreateThreadBundleResult;
  createProfile(input: CreateProfileInput): Profile;
  createWorkspace(input: CreateWorkspaceInput): Workspace;
  addMember(input: AddMemberInput): Member;
  getThread(threadId: string): Thread;
  accept(input: AcceptInput): AcceptResult;
  route(turnId: string, requestedMemberIds?: string[]): Promise<RouteResult>;
  claim(ownerId: string, leaseMs?: number): Claim | undefined;
  start(claim: Claim): Promise<Attempt>;
  settle(input: SettleInput): Promise<void>;
  cancel(turnId: string, reason?: string): void;
  fork(input: ForkInput): ForkResult;
  clear(threadId: string): Thread;
  switchSet(threadId: string, target: unknown): Thread;
  switchCancel(threadId: string): Thread;
  /** Read-only preflight for archive so lifecycle hooks only run on an allowed mutation. */
  assertArchiveAllowed(threadId: string, archived?: boolean): void;
  archive(threadId: string, archived?: boolean): Thread;
  /** Read-only preflight for delete so lifecycle hooks only run on an allowed mutation. */
  assertDeleteAllowed(threadId: string, mode: "detach" | "delete"): void;
  delete(threadId: string, mode: "detach" | "delete"): void;
  removeMember(threadId: string, memberId: string): void;
  timeline(input: TimelineInput): TimelineResult;
  recoverExpired(now?: string): { requeued: number; indeterminate: number };
  close(): void;
}

export interface ThreadServices {
  db: DbService;
  threads: ThreadService;
}
