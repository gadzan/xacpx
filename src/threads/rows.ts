import type {
  Attempt,
  Member,
  Profile,
  Receipt,
  Thread,
  ThreadEvent,
  Turn,
  WorkItem,
  Workspace,
  WorkItemStatus,
  AttemptStatus,
  TurnStatus,
  RemovalPhase,
  ThreadKind,
  SideEffectClass,
} from "./types";

export interface ThreadRow {
  id: string;
  kind: ThreadKind;
  usage?: string;
  parent_thread_id: string | null;
  title: string;
  workspace_id: string;
  archived: number;
  queue_paused?: number;
  clear_epoch: number;
  next_seq: number;
  revision: number;
  policy_json: string;
  execution_instance_id: string | null;
  execution_driver: string | null;
  switch_target_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfileRow {
  id: string;
  name: string;
  agent: string;
  driver: string;
  model: string | null;
  effort: string | null;
  persona: string | null;
  instructions: string | null;
  avatar: string | null;
  workspace_id: string;
  removal_phase: RemovalPhase;
  created_at: string;
  updated_at: string;
}

export interface MemberRow {
  id: string;
  thread_id: string;
  profile_id: string;
  role: string;
  enabled: number;
  memory_cursor: number;
  runtime_binding_json: string | null;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  path: string;
  kind: Workspace["kind"];
  parent_workspace_id: string | null;
  branch: string | null;
  execution_instance_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface TurnRow {
  id: string;
  thread_id: string;
  kind: Turn["kind"];
  status: TurnStatus;
  request_id: string;
  directed_member_id: string | null;
  clear_epoch: number;
  revision: number;
  budget_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkItemRow {
  id: string;
  turn_id: string;
  thread_id: string;
  member_id: string;
  status: WorkItemStatus;
  depends_on_json: string;
  round: number;
  created_at: string;
  updated_at: string;
}

export interface AttemptRow {
  id: string;
  work_item_id: string;
  status: AttemptStatus;
  owner_id: string | null;
  lease_expires_at: string | null;
  generation: number;
  side_effect_class: SideEffectClass;
  result_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface EventRow {
  id: number;
  seq: number;
  thread_id: string;
  turn_id: string | null;
  work_item_id: string | null;
  kind: string;
  actor: string;
  payload_json: string;
  created_at: string;
}

export interface ReceiptRow {
  scope: string;
  source: string;
  request_id: string;
  fingerprint: string;
  result_ref: string | null;
  created_at: string;
}

export function json<T>(raw: string | null): T | undefined {
  return raw === null ? undefined : JSON.parse(raw) as T;
}

export function toThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    kind: row.kind,
    ...(row.usage ? { usage: row.usage as Thread["usage"] } : {}),
    ...(row.parent_thread_id ? { parentThreadId: row.parent_thread_id } : {}),
    title: row.title,
    workspaceId: row.workspace_id,
    archived: row.archived === 1,
    ...(row.queue_paused === 1 ? { queuePaused: true } : {}),
    clearEpoch: row.clear_epoch,
    nextSeq: row.next_seq,
    revision: row.revision,
    policy: json<Thread["policy"]>(row.policy_json) ?? {},
    ...(row.execution_instance_id ? { executionInstanceId: row.execution_instance_id } : {}),
    ...(row.execution_driver ? { executionDriver: row.execution_driver } : {}),
    ...(row.switch_target_json ? { switchTarget: json<unknown>(row.switch_target_json) } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toProfile(row: ProfileRow): Profile {
  return {
    id: row.id,
    name: row.name,
    agent: row.agent,
    driver: row.driver,
    ...(row.model ? { model: row.model } : {}),
    ...(row.effort ? { effort: row.effort } : {}),
    ...(row.persona ? { persona: row.persona } : {}),
    ...(row.instructions ? { instructions: row.instructions } : {}),
    ...(row.avatar ? { avatar: json<unknown>(row.avatar) } : {}),
    workspaceId: row.workspace_id,
    removalPhase: row.removal_phase,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    threadId: row.thread_id,
    profileId: row.profile_id,
    role: row.role,
    enabled: row.enabled === 1,
    memoryCursor: row.memory_cursor,
    ...(row.runtime_binding_json ? { runtimeBinding: json<unknown>(row.runtime_binding_json) } : {}),
  };
}

export function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    name: row.name,
    path: row.path,
    kind: row.kind,
    ...(row.parent_workspace_id ? { parentWorkspaceId: row.parent_workspace_id } : {}),
    ...(row.branch ? { branch: row.branch } : {}),
    ...(row.execution_instance_id ? { executionInstanceId: row.execution_instance_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toTurn(row: TurnRow): Turn {
  return {
    id: row.id,
    threadId: row.thread_id,
    kind: row.kind,
    status: row.status,
    requestId: row.request_id,
    ...(row.directed_member_id ? { directedMemberId: row.directed_member_id } : {}),
    clearEpoch: row.clear_epoch,
    revision: row.revision,
    ...(row.budget_json ? { budget: json<unknown>(row.budget_json) } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toWorkItem(row: WorkItemRow): WorkItem {
  return {
    id: row.id,
    turnId: row.turn_id,
    threadId: row.thread_id,
    memberId: row.member_id,
    status: row.status,
    dependsOn: json<string[]>(row.depends_on_json) ?? [],
    round: row.round,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toAttempt(row: AttemptRow): Attempt {
  return {
    id: row.id,
    workItemId: row.work_item_id,
    status: row.status,
    ...(row.owner_id ? { ownerId: row.owner_id } : {}),
    ...(row.lease_expires_at ? { leaseExpiresAt: row.lease_expires_at } : {}),
    generation: row.generation,
    sideEffectClass: row.side_effect_class,
    ...(row.result_json ? { result: json<unknown>(row.result_json) } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toEvent(row: EventRow): ThreadEvent {
  return {
    id: row.id,
    seq: row.seq,
    threadId: row.thread_id,
    ...(row.turn_id ? { turnId: row.turn_id } : {}),
    ...(row.work_item_id ? { workItemId: row.work_item_id } : {}),
    kind: row.kind,
    actor: row.actor,
    payload: json<unknown>(row.payload_json),
    createdAt: row.created_at,
  };
}

export function toReceipt(row: ReceiptRow): Receipt {
  return {
    scope: row.scope,
    source: row.source,
    requestId: row.request_id,
    fingerprint: row.fingerprint,
    ...(row.result_ref ? { resultRef: row.result_ref } : {}),
    createdAt: row.created_at,
  };
}
