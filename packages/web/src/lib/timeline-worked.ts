import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { TurnPartView } from "./turn-parts";

type RecordLike = Record<string, unknown>;

export interface TurnWorkedTiming {
  running: boolean;
  startedAtMs: number | null;
  endedAtMs: number | null;
  /** Null whenever the real timestamps are missing, invalid, or negative. */
  durationMs: number | null;
}

export interface WorkedRowIdentity {
  turnId: string;
  /** The member/work-item this row belongs to. A row without one can only use
   *  a turn-level `turn.started`/`turn.settled` pair. */
  workItemId?: string | null;
}

export interface ResolveWorkedInput extends WorkedRowIdentity {
  activeTurnId?: string | null;
  streaming?: boolean;
  now?: number;
}

export interface WorkedEventIndex {
  /** `<turnId>\0<workItemId>` → earliest real `turn.started` timestamp. The
   *  empty suffix holds a turn-level start emitted without a work item. */
  starts: Map<string, number>;
  /** `<turnId>\0<workItemId>` → earliest real settle timestamp for that member,
   *  including a member settle whose `turnTerminal` is false. */
  settles: Map<string, number>;
  /** `<turnId>` → earliest real turn-terminal timestamp (no work item left). */
  turnTerminal: Map<string, number>;
}

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "indeterminate"]);
const TERMINAL_ACTIONS = new Set(["turn.completed", "turn.failed", "turn.cancelled"]);
const START_ACTIONS = new Set(["turn.started"]);

function asRecord(value: unknown): RecordLike | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as RecordLike
    : undefined;
}

function payloadOf(event: Pick<ThreadEvent, "payload">): RecordLike {
  return asRecord(event.payload) ?? {};
}

function eventTurnId(event: Pick<ThreadEvent, "turnId" | "payload">): string | undefined {
  if (typeof event.turnId === "string" && event.turnId) return event.turnId;
  const value = payloadOf(event).turnId;
  return typeof value === "string" && value ? value : undefined;
}

function eventWorkItemId(event: Pick<ThreadEvent, "workItemId" | "payload">): string | undefined {
  if (typeof event.workItemId === "string" && event.workItemId) return event.workItemId;
  const value = payloadOf(event).workItemId;
  return typeof value === "string" && value ? value : undefined;
}

/** Parse a real timestamp only. Invalid strings and non-finite/negative
 *  numbers return null so callers never derive a duration from them. */
export function parseWorkedTimestamp(value: unknown): number | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return null;
}

export function workedKey(turnId: string, workItemId?: string | null): string {
  return `${turnId}\0${workItemId ?? ""}`;
}

/** The action a lifecycle event carries. `toRpcEvent` maps a `turn.started`
 *  row into `{ kind: "lifecycle", payload.action: "turn.started" }`. */
function lifecycleAction(event: Pick<ThreadEvent, "kind" | "payload">): string | undefined {
  const action = payloadOf(event).action;
  if (typeof action === "string" && action) return action;
  const kind = event.kind as string;
  return kind.startsWith("turn.") ? kind : undefined;
}

function isStart(event: Pick<ThreadEvent, "kind" | "payload">): boolean {
  return event.kind === "lifecycle" && START_ACTIONS.has(lifecycleAction(event) ?? "");
}

/** Any settle ends that member's work: a member settle while the turn keeps
 *  going (`turnTerminal: false`), a turn-level settle, or a hard terminal. */
function isSettle(event: Pick<ThreadEvent, "kind" | "payload">): boolean {
  const action = lifecycleAction(event);
  // A member settle with `turnTerminal: false` still ends that member's work.
  return action === "turn.settled" || TERMINAL_ACTIONS.has(action ?? "");
}

function isTurnTerminalSettle(event: Pick<ThreadEvent, "kind" | "payload">): boolean {
  const payload = payloadOf(event);
  if (payload.turnTerminal === false) return false;
  const action = lifecycleAction(event);
  if (TERMINAL_ACTIONS.has(action ?? "")) return true;
  if (payload.turnTerminal === true) return true;
  if (action !== "turn.settled") return false;
  const status = typeof payload.turnStatus === "string"
    ? payload.turnStatus
    : typeof payload.status === "string" ? payload.status : undefined;
  return status === undefined || TERMINAL_STATUSES.has(status);
}

function keepEarliest(map: Map<string, number>, key: string, ms: number): void {
  const previous = map.get(key);
  if (previous === undefined || ms < previous) map.set(key, ms);
}

/** One pass over the timeline, so every row resolves in constant time instead
 *  of rescanning the whole event list per row. */
export function indexWorkedEvents(events: readonly ThreadEvent[]): WorkedEventIndex {
  const starts = new Map<string, number>();
  const settles = new Map<string, number>();
  const turnTerminal = new Map<string, number>();
  for (const event of events) {
    if (event.kind !== "lifecycle") continue;
    const turnId = eventTurnId(event);
    if (!turnId) continue;
    const at = parseWorkedTimestamp(event.createdAt);
    if (at === null) continue;
    const workItemId = eventWorkItemId(event);
    if (isStart(event)) {
      keepEarliest(starts, workedKey(turnId, workItemId), at);
      continue;
    }
    if (!isSettle(event)) continue;
    if (workItemId) keepEarliest(settles, workedKey(turnId, workItemId), at);
    else keepEarliest(settles, workedKey(turnId), at);
    if (isTurnTerminalSettle(event)) keepEarliest(turnTerminal, turnId, at);
  }
  return { starts, settles, turnTerminal };
}

function startFor(index: WorkedEventIndex, identity: WorkedRowIdentity): number | null {
  const own = index.starts.get(workedKey(identity.turnId, identity.workItemId));
  if (own !== undefined) return own;
  return index.starts.get(workedKey(identity.turnId)) ?? null;
}

function endFor(index: WorkedEventIndex, identity: WorkedRowIdentity): number | null {
  const own = index.settles.get(workedKey(identity.turnId, identity.workItemId));
  if (own !== undefined) return own;
  return index.settles.get(workedKey(identity.turnId)) ?? index.turnTerminal.get(identity.turnId) ?? null;
}

/** Whether this member's work (or its turn) has a real settle in the loaded
 *  timeline. Used to keep an unsettled trace row open instead of folding work
 *  the reader is still watching. */
export function isWorkSettled(index: WorkedEventIndex, identity: WorkedRowIdentity): boolean {
  return endFor(index, identity) !== null;
}

export function resolveWorkedFromIndex(index: WorkedEventIndex, input: ResolveWorkedInput): TurnWorkedTiming {
  const startedAtMs = startFor(index, input);
  const now = Number.isFinite(input.now) ? input.now as number : Date.now();
  const endedAtMs = endFor(index, input);
  const running = endedAtMs === null && (
    (input.activeTurnId != null && input.activeTurnId === input.turnId)
    || input.streaming === true
  );

  // A pair only counts when it is real and ordered: the start is not in the
  // future, the end is neither before the start nor after now. Every rejected
  // pair reports no duration instead of a made-up or inflated one.
  let durationMs: number | null = null;
  if (startedAtMs !== null) {
    if (running) {
      if (now >= startedAtMs) durationMs = now - startedAtMs;
    } else if (endedAtMs !== null && endedAtMs >= startedAtMs && endedAtMs <= now) {
      durationMs = endedAtMs - startedAtMs;
    }
  }

  return { running, startedAtMs, endedAtMs, durationMs };
}

/** Convenience for callers and tests that hold the raw timeline. */
export function resolveTurnWorkedTiming(input: ResolveWorkedInput & { events: readonly ThreadEvent[] }): TurnWorkedTiming {
  return resolveWorkedFromIndex(indexWorkedEvents(input.events), input);
}

export interface RowBodyParts {
  /** Process the reader usually skips: thoughts, tools, plans, narration. */
  work: TurnPartView[];
  /** The answer itself, which must stay readable while the work is folded. */
  reply: TurnPartView[];
}

/** Split one turn's parts into process and answer.
 *
 *  The answer is the trailing run of text. Anything before it (thinking, tool
 *  steps, plans and earlier narration) is process, so a settled row can fold
 *  the work without hiding what the agent actually replied. */
export function splitRowParts(parts: readonly TurnPartView[]): RowBodyParts {
  let boundary = parts.length;
  while (boundary > 0 && parts[boundary - 1]!.type === "markdown") boundary -= 1;
  return { work: parts.slice(0, boundary), reply: parts.slice(boundary) };
}

/** Natural bilingual wording for a real, non-negative elapsed duration. */
export function formatWorkedDuration(
  durationMs: number,
  locale: string | undefined,
  state: "running" | "completed" = "completed",
): string | null {
  if (!Number.isFinite(durationMs) || durationMs < 0) return null;
  const zh = (locale ?? "").toLowerCase().startsWith("zh");
  const prefix = zh ? "已工作" : state === "running" ? "Working for" : "Worked for";
  if (durationMs < 1000) return zh ? "已工作不到 1 秒" : `${prefix} <1s`;
  const totalSeconds = Math.floor(durationMs / 1000);
  if (totalSeconds < 60) {
    return zh ? `${prefix} ${totalSeconds} 秒` : `${prefix} ${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalSeconds < 3600) {
    const seconds = totalSeconds % 60;
    if (seconds === 0) return zh ? `${prefix} ${totalMinutes} 分` : `${prefix} ${totalMinutes}m`;
    return zh ? `${prefix} ${totalMinutes} 分 ${seconds} 秒` : `${prefix} ${totalMinutes}m ${seconds}s`;
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (minutes === 0) return zh ? `${prefix} ${hours} 小时` : `${prefix} ${hours}h`;
  const paddedMinutes = String(minutes).padStart(2, "0");
  return zh ? `${prefix} ${hours} 小时 ${paddedMinutes} 分` : `${prefix} ${hours}h ${paddedMinutes}m`;
}
