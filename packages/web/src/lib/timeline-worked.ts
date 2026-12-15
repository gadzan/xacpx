import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

type RecordLike = Record<string, unknown>;

export interface WorkedTurnLike {
  id?: string;
  state?: string;
  createdAt?: string;
  startedAt?: string;
  completedAt?: string;
  endedAt?: string;
  finishedAt?: string;
  [key: string]: unknown;
}

export interface TurnWorkedTiming {
  running: boolean;
  startedAtMs: number | null;
  endedAtMs: number | null;
  /** Null whenever the real timestamps are missing, invalid, or negative. */
  durationMs: number | null;
}

export interface ResolveTurnWorkedInput {
  turnId: string;
  events: readonly ThreadEvent[];
  turns?: readonly WorkedTurnLike[];
  activeTurnId?: string | null;
  activeTurnStartedAt?: string | null;
  streaming?: boolean;
  now?: number;
}

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "indeterminate"]);
const TERMINAL_TURN_STATES = new Set(["terminal", "completed", "failed", "cancelled", "indeterminate"]);
const TERMINAL_ACTIONS = new Set(["turn.completed", "turn.failed", "turn.cancelled"]);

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

function isOwnMessageEvent(event: Pick<ThreadEvent, "kind" | "payload" | "memberId">): boolean {
  const value = payloadOf(event);
  if (value.own === true || value.role === "user") return true;
  if ((event as { actor?: unknown }).actor === "human") return true;
  if (event.kind !== "message") return false;
  if (event.memberId !== undefined || value.memberId !== undefined || value.speaker !== undefined || value.author !== undefined) return false;
  const role = typeof value.role === "string" ? value.role : "";
  return !["assistant", "agent", "bot", "system"].includes(role);
}

function isAssistantMessageEvent(event: Pick<ThreadEvent, "kind" | "payload" | "memberId">): boolean {
  return event.kind === "message" && !isOwnMessageEvent(event);
}

function isTerminalLifecycleEvent(event: Pick<SegmentEvent, "kind" | "payload">): boolean {
  const payload = payloadOf(event);
  if (payload.turnTerminal === false) return false;
  const action = typeof payload.action === "string" ? payload.action : undefined;
  const kind = event.kind;
  if (TERMINAL_ACTIONS.has(action ?? "") || TERMINAL_ACTIONS.has(kind ?? "")) return true;
  if (payload.turnTerminal === true) return true;
  if (kind !== "lifecycle" && !action?.startsWith("turn.")) return false;
  const status = typeof payload.turnStatus === "string"
    ? payload.turnStatus
    : typeof payload.status === "string" ? payload.status : undefined;
  if (action === "turn.settled") return status === undefined || TERMINAL_STATUSES.has(status);
  return action?.startsWith("turn.") === true && status !== undefined && TERMINAL_STATUSES.has(status);
}

type SegmentEvent = Pick<ThreadEvent, "kind" | "payload">;

function firstValidTimestamp(values: readonly unknown[]): number | null {
  for (const value of values) {
    const parsed = parseWorkedTimestamp(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function minValidTimestamp(values: readonly unknown[]): number | null {
  let earliest: number | null = null;
  for (const value of values) {
    const parsed = parseWorkedTimestamp(value);
    if (parsed !== null && (earliest === null || parsed < earliest)) earliest = parsed;
  }
  return earliest;
}

function lastValidTimestamp(values: readonly unknown[]): number | null {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    const parsed = parseWorkedTimestamp(values[index]);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function resolveTurnWorkedTiming(input: ResolveTurnWorkedInput): TurnWorkedTiming {
  const { turnId } = input;
  const events = input.events.filter((event) => eventTurnId(event) === turnId);
  const turns = (input.turns ?? []).filter((turn) => turn.id === turnId);

  const startCandidates: unknown[] = events.map((event) => event.createdAt);
  for (const turn of turns) {
    startCandidates.push(turn.startedAt, turn.createdAt);
  }
  if (input.activeTurnId === turnId) startCandidates.push(input.activeTurnStartedAt);
  const startedAtMs = minValidTimestamp(startCandidates);

  const terminalEvents = events.filter(isTerminalLifecycleEvent);
  const completedAtMs = firstValidTimestamp(turns.flatMap((turn) => [turn.completedAt, turn.endedAt, turn.finishedAt]));
  const terminal = terminalEvents.length > 0 || completedAtMs !== null;
  const turnStillRunning = turns.some((turn) =>
    typeof turn.state === "string" && !TERMINAL_TURN_STATES.has(turn.state),
  );
  const running = !terminal && (
    (input.activeTurnId != null && input.activeTurnId === turnId)
    || input.streaming === true
    || turnStillRunning
  );

  let endedAtMs: number | null = null;
  if (!running) {
    endedAtMs = completedAtMs
      ?? firstValidTimestamp(terminalEvents.map((event) => payloadOf(event).completedAt))
      ?? lastValidTimestamp(terminalEvents.map((event) => event.createdAt))
      ?? lastValidTimestamp(events.filter(isAssistantMessageEvent).map((event) => event.createdAt));
  }

  let durationMs: number | null = null;
  if (startedAtMs !== null) {
    if (running) {
      const now = input.now ?? Date.now();
      if (Number.isFinite(now) && now >= startedAtMs) durationMs = now - startedAtMs;
    } else if (endedAtMs !== null && endedAtMs >= startedAtMs) {
      durationMs = endedAtMs - startedAtMs;
    }
  }

  return { running, startedAtMs, endedAtMs, durationMs };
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
