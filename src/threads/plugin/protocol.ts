import type { Attempt as RpcAttempt, Interaction as RpcInteraction, Member as RpcMember, Policy as RpcPolicy, SwitchTarget, Thread as RpcThread, ThreadEvent as RpcEvent, Turn as RpcTurn, WorkItem as RpcWorkItem } from "@ganglion/xacpx-relay-protocol";
import type { Attempt, Member, Thread, ThreadEvent, ThreadPolicy, Turn, WorkItem } from "../types";
const POLICY_DEFAULTS: RpcPolicy = { routing: "lead", collaboration: "none", memory: "on", isolation: "shared" };
const TERMINAL = new Set(["completed", "failed", "cancelled", "indeterminate"]);
export function toRpcPolicy(policy: ThreadPolicy): RpcPolicy {
  return {
    routing: policy.routing === "automatic" || policy.routing === "manual" ? policy.routing : POLICY_DEFAULTS.routing,
    collaboration: policy.collaboration === "roundtable" || policy.collaboration === "dispatch" ? policy.collaboration : POLICY_DEFAULTS.collaboration,
    memory: policy.memory === "off" ? "off" : POLICY_DEFAULTS.memory,
    isolation: policy.isolation === "dedicated" || policy.isolation === "worktree" ? policy.isolation : POLICY_DEFAULTS.isolation,
  };
}
function switchTarget(value: unknown): SwitchTarget | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.agent !== "string" || record.agent.length === 0) return undefined;
  return {
    agent: record.agent,
    ...(typeof record.model === "string" ? { model: record.model } : {}),
    ...(typeof record.effort === "string" ? { effort: record.effort } : {}),
    ...(typeof record.executionInstanceId === "string" ? { executionInstanceId: record.executionInstanceId } : {}),
  };
}
export function toRpcThread(thread: Thread, profileId?: string): RpcThread {
  const status = thread.archived ? "archived" : thread.policy.status === "deleting" ? "deleting" : "active";
  const target = switchTarget(thread.switchTarget);
  const settings = typeof thread.policy.settings === "object" && thread.policy.settings !== null && !Array.isArray(thread.policy.settings)
    ? thread.policy.settings as NonNullable<RpcThread["settings"]>
    : undefined;
  return {
    id: thread.id, kind: thread.kind, ...(thread.usage ? { usage: thread.usage } : {}),
    ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
    title: thread.title, status, ...(profileId ? { profileId } : {}), workspaceId: thread.workspaceId,
    policy: toRpcPolicy(thread.policy), clearEpoch: thread.clearEpoch, nextSeq: thread.nextSeq, revision: thread.revision,
    ...(settings && Object.keys(settings).length > 0 ? { settings } : {}),
    ...(thread.executionInstanceId ? { executionInstanceId: thread.executionInstanceId } : {}),
    ...(thread.executionDriver ? { executionDriver: thread.executionDriver } : {}),
    ...(target ? { switchTarget: target } : {}), createdAt: thread.createdAt, updatedAt: thread.updatedAt,
  };
}
export function toRpcTurn(turn: Turn, messageEventId?: string): RpcTurn {
  return {
    id: turn.id, threadId: turn.threadId, state: TERMINAL.has(turn.status) ? "terminal" : turn.status as RpcTurn["state"],
    source: turn.kind === "scheduled" ? "schedule" : turn.kind, requestId: turn.requestId,
    ...(messageEventId ? { messageEventId } : {}), routingGeneration: turn.clearEpoch,
    createdAt: turn.createdAt, updatedAt: turn.updatedAt,
  };
}
export function toRpcWorkItem(item: WorkItem, attemptGeneration = 0): RpcWorkItem {
  return {
    id: item.id, threadId: item.threadId, turnId: item.turnId, ...(item.memberId ? { memberId: item.memberId } : {}),
    kind: item.round > 1 ? "roundtable" : "member-turn", state: TERMINAL.has(item.status) ? "terminal" : item.status as never,
    dependsOn: item.dependsOn, attempt: attemptGeneration, revision: 0,
  };
}
export function toRpcAttempt(attempt: Attempt, clearEpoch: number): RpcAttempt {
  return {
    id: attempt.id, workItemId: attempt.workItemId,
    state: (["completed", "failed", "cancelled"].includes(attempt.status) ? "settled" : attempt.status) as RpcAttempt["state"],
    ...(attempt.ownerId ? { owner: attempt.ownerId } : {}),
    ...(attempt.leaseExpiresAt ? { leaseExpiresAt: attempt.leaseExpiresAt } : {}),
    generation: attempt.generation, clearEpoch, revision: attempt.generation,
  };
}
export function toRpcMember(member: Member): RpcMember {
  const binding = typeof member.runtimeBinding === "object" && member.runtimeBinding !== null && !Array.isArray(member.runtimeBinding)
    ? member.runtimeBinding as Record<string, never> : undefined;
  return {
    id: member.id, threadId: member.threadId, profileId: member.profileId,
    role: member.role === "lead" || member.role === "observer" ? member.role : "member",
    enabled: member.enabled, memoryCursor: String(member.memoryCursor),
    ...(binding ? { runtimeBinding: binding } : {}), revision: 0,
  };
}
export function toRpcEvent(event: ThreadEvent): RpcEvent {
  const kind = event.kind === "message" ? "message" : event.kind === "route" ? "route" : event.kind === "handoff" ? "handoff"
    : event.kind.startsWith("switch.") ? "switch" : event.kind === "interaction" ? "interaction"
      : event.kind === "lifecycle" || event.kind === "message.revised" || event.kind.startsWith("thread.") || event.kind.startsWith("turn.") ? "lifecycle" : "trace";
  const payloadRecord = event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : null;
  const payload = kind === "lifecycle" && payloadRecord
    ? { ...payloadRecord, action: typeof payloadRecord.action === "string" ? payloadRecord.action : event.kind }
    : event.payload;
  return {
    id: String(event.id), threadId: event.threadId, seq: event.seq, kind, payload: payload as never,
    ...(event.turnId ? { turnId: event.turnId } : {}), ...(event.workItemId ? { workItemId: event.workItemId } : {}),
    ...(typeof payloadRecord?.memberId === "string" ? { memberId: payloadRecord.memberId } : {}), createdAt: event.createdAt,
  };
}
import type { PermissionOutcome } from "../../permissions/permission-types";

export interface InteractionPayload {
  id: string; instanceId: string; threadId: string; turnId?: string; workItemId?: string;
  kind: "question" | "permission" | "approval"; status: "open" | "answered" | "cancelled" | "expired";
  prompt: string; answer?: unknown; createdAt: string; expiresAt?: string; requestId?: string;
  /** The permission decisions the agent actually offered, in the runtime's
   *  vocabulary. Absent means the runtime reported no offer (interactions
   *  opened before this field existed), which is not the same as an explicit
   *  empty array. `cancel` is the client's own dismissal and is never here. */
  availableOutcomes?: OfferedPermissionOutcome[];
  /** PR-2 Tier-2 review reason (<=240 chars, redacted); absent on non-auto cards. */
  autoReviewReason?: string;
  /** PR-2: Tier-2 unavailable and escalated to a human. */
  autoReviewUnavailable?: true;
  /** PR-2 unavailable sub-code for card/IM copy. */
  autoReviewUnavailableReason?: "no_available_model" | "quota_exhausted" | "timeout" | "configuration_unavailable";
  /** Host-authoritative team member marker; suppresses ordinary member toasts. */
  teamMember?: boolean;
}

/** Offered decisions only — `cancel` dismisses the request instead of deciding it. */
export type OfferedPermissionOutcome = Exclude<PermissionOutcome, "cancel">;

export function toRpcInteraction(value: InteractionPayload): RpcInteraction {
  return {
    id: value.id, instanceId: value.instanceId, threadId: value.threadId,
    ...(value.turnId ? { turnId: value.turnId } : {}), ...(value.workItemId ? { workItemId: value.workItemId } : {}),
    kind: value.kind, status: value.status, prompt: value.prompt,
    ...(value.availableOutcomes ? { availableOutcomes: value.availableOutcomes } : {}),
    ...(value.autoReviewReason ? { autoReviewReason: value.autoReviewReason } : {}),
    ...(value.autoReviewUnavailable ? { autoReviewUnavailable: true as const } : {}),
    ...(value.autoReviewUnavailableReason ? { autoReviewUnavailableReason: value.autoReviewUnavailableReason } : {}),
    ...(value.teamMember ? { teamMember: true } : {}),
    ...(value.answer !== undefined ? { answer: value.answer as never } : {}), createdAt: value.createdAt,
    ...(value.expiresAt ? { expiresAt: value.expiresAt } : {}),
  };
}
export function isInteractionPayload(value: unknown): value is InteractionPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.instanceId === "string" && typeof record.threadId === "string"
    && (record.kind === "question" || record.kind === "permission" || record.kind === "approval")
    && (record.status === "open" || record.status === "answered" || record.status === "cancelled" || record.status === "expired")
    && typeof record.prompt === "string" && typeof record.createdAt === "string";
}
export function threadInstance(thread: Thread, fallback: string): string {
  return typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : fallback;
}
