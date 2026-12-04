import type { AttemptStatus, SideEffectClass, TurnStatus, WorkItemStatus } from "./types";

const TURN_TRANSITIONS: Record<TurnStatus, readonly TurnStatus[]> = {
  accepted: ["routing", "running", "cancelled", "failed"],
  routing: ["running", "waiting-human", "paused", "completed", "failed", "cancelled", "indeterminate"],
  running: ["waiting-human", "paused", "completed", "failed", "cancelled", "indeterminate"],
  "waiting-human": ["running", "paused", "completed", "failed", "cancelled", "indeterminate"],
  paused: ["running", "completed", "failed", "cancelled", "indeterminate"],
  completed: [],
  failed: [],
  cancelled: [],
  indeterminate: ["completed", "failed", "cancelled"],
};

const WORK_ITEM_TRANSITIONS: Record<WorkItemStatus, readonly WorkItemStatus[]> = {
  queued: ["blocked", "running", "cancelled", "failed"],
  blocked: ["queued", "running", "cancelled", "failed"],
  running: ["completed", "failed", "cancelled", "indeterminate", "queued"],
  completed: [],
  failed: [],
  cancelled: [],
  indeterminate: ["completed", "failed", "cancelled"],
};

const ATTEMPT_TRANSITIONS: Record<AttemptStatus, readonly AttemptStatus[]> = {
  pending: ["claimed", "cancelled"],
  claimed: ["started", "pending", "failed", "cancelled", "indeterminate"],
  started: ["completed", "failed", "cancelled", "indeterminate", "pending"],
  completed: [],
  failed: [],
  cancelled: [],
  indeterminate: ["completed", "failed", "cancelled"],
};

export function assertTransition<T extends string>(
  entity: string,
  from: T,
  to: T,
  allowed: Record<T, readonly T[]>,
): void {
  if (from === to) return;
  if (!allowed[from].includes(to)) throw new Error(`${entity} cannot transition from ${from} to ${to}`);
}

export function assertTurnTransition(from: TurnStatus, to: TurnStatus): void {
  assertTransition("turn", from, to, TURN_TRANSITIONS);
}

export function assertWorkItemTransition(from: WorkItemStatus, to: WorkItemStatus): void {
  assertTransition("work item", from, to, WORK_ITEM_TRANSITIONS);
}

export function assertAttemptTransition(from: AttemptStatus, to: AttemptStatus): void {
  assertTransition("attempt", from, to, ATTEMPT_TRANSITIONS);
}

export function isTurnTerminal(status: TurnStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "indeterminate";
}

export function isWorkItemTerminal(status: WorkItemStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "indeterminate";
}

export function isAttemptTerminal(status: AttemptStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "indeterminate";
}

export type RecoveryAction = "requeue" | "retry" | "indeterminate";

export function recoveryAction(input: {
  status: AttemptStatus;
  started: boolean;
  sideEffectClass: SideEffectClass;
  provenance?: string;
  startedAttempts: number;
}): RecoveryAction {
  if (input.status !== "claimed" && input.status !== "started") return "indeterminate";
  if (!input.started) return "requeue";
  if (
    input.sideEffectClass === "read-only"
    && input.provenance === "declared-enforced"
    && input.startedAttempts <= 1
  ) return "retry";
  return "indeterminate";
}

export function aggregateTurnStatus(statuses: readonly WorkItemStatus[]): TurnStatus {
  if (statuses.some((status) => !isWorkItemTerminal(status))) return "running";
  if (statuses.some((status) => status === "indeterminate")) return "indeterminate";
  if (statuses.some((status) => status === "failed")) return "failed";
  if (statuses.some((status) => status === "completed")) return "completed";
  return statuses.length > 0 ? "cancelled" : "running";
}
