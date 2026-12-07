import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { parseStoredBotAvatar, type BotAvatarConfig } from "./bot-avatar/types";

export interface PlanEntryView {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: "high" | "medium" | "low";
}

export interface ToolStepView {
  toolCallId: string;
  title: string;
  kind: string;
  status: "running" | "success" | "error";
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown;
  error?: string;
  durationMs?: number;
  startedAt?: number;
}

export interface AgentMessagePeerView {
  handle: string;
  displayName?: string;
  agent?: string;
  model?: string;
  workspace?: string;
  avatar?: BotAvatarConfig;
}

export interface AgentMessageView {
  id: string;
  direction: "sent" | "received";
  peer: AgentMessagePeerView;
  text: string;
  status?: "queued" | "sending" | "sent" | "delivered" | "failed";
  completion?: "none" | "notify" | "result";
  completionStatus?: "pending" | "completed" | "failed" | "cancelled";
  durationMs?: number;
  createdAt?: string;
}

export interface UsageSnapshot {
  contextTokens: number;
  contextWindow: number;
  percent: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
  cost?: { amount: number; currency?: string };
  turnId?: string;
  eventSeq?: number;
  at?: string;
}

export type TurnPartView =
  | { key: string; type: "markdown"; text: string; streaming: boolean }
  | { key: string; type: "reasoning"; text: string; streaming: boolean }
  | { key: string; type: "tool"; step: ToolStepView }
  | { key: string; type: "plan"; entries: PlanEntryView[] }
  | { key: string; type: "agent-message"; message: AgentMessageView }
  | { key: string; type: "usage"; usage: UsageSnapshot }
  | { key: string; type: "unknown"; label: string; detail: string };

export function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function textOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  const record = recordOf(value);
  if (!record) return undefined;
  for (const key of ["text", "content", "body", "message"]) {
    const nested = record[key];
    if (typeof nested === "string") return nested;
  }
  return undefined;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The current ThreadEngine persists runtime frames as `{ stream: event }`.
 *  Older/plugin frames may put the same fields directly on the payload. */
export function timelinePart(event: ThreadEvent): { part: Record<string, unknown>; streamType: string; action?: string } {
  const payload = recordOf(event.payload) ?? {};
  const stream = recordOf(payload.stream) ?? payload;
  const streamType = typeof stream.type === "string"
    ? stream.type
    : typeof stream.event === "string"
      ? stream.event
      : event.kind;
  const action = typeof payload.action === "string" ? payload.action : undefined;
  return { part: stream, streamType, action };
}

export function timelineCardContext(event: ThreadEvent): { part: Record<string, unknown>; streamType: string; action?: string } {
  return timelinePart(event);
}

function normalizePlanEntries(value: unknown): PlanEntryView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): PlanEntryView[] => {
    const record = recordOf(entry);
    const content = typeof record?.content === "string" ? record.content : undefined;
    const status = record?.status;
    if (!record || !content || (status !== "pending" && status !== "in_progress" && status !== "completed")) return [];
    const priority = record.priority;
    return [{
      content,
      status,
      ...(priority === "high" || priority === "medium" || priority === "low" ? { priority } : {}),
    }];
  });
}

function normalizeToolStep(value: unknown, fallbackId: string): ToolStepView | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const toolCallId = typeof raw.toolCallId === "string" ? raw.toolCallId : fallbackId;
  const title = typeof raw.title === "string" && raw.title
    ? raw.title
    : typeof raw.toolName === "string" && raw.toolName
      ? raw.toolName
      : typeof raw.name === "string" && raw.name
        ? raw.name
        : typeof raw.summary === "string" && raw.summary
          ? raw.summary
          : "Tool";
  const status = raw.status === "success" || raw.status === "completed"
    ? "success"
    : raw.status === "error" || raw.status === "failed"
      ? "error"
      : "running";
  return {
    toolCallId,
    title,
    kind: typeof raw.kind === "string" ? raw.kind : "other",
    status,
    ...(raw.rawInput !== undefined ? { rawInput: raw.rawInput } : {}),
    ...(raw.rawOutput !== undefined ? { rawOutput: raw.rawOutput } : {}),
    ...(raw.content !== undefined ? { content: raw.content } : {}),
    ...(typeof raw.error === "string" ? { error: raw.error } : {}),
    ...(numberOrUndefined(raw.durationMs) !== undefined ? { durationMs: numberOrUndefined(raw.durationMs) } : {}),
    ...(numberOrUndefined(raw.startedAt) !== undefined ? { startedAt: numberOrUndefined(raw.startedAt) } : {}),
  };
}

function normalizeAgentMessage(value: unknown, fallbackId: string): AgentMessageView | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const peer = recordOf(raw.peer) ?? raw;
  const handle = typeof peer.handle === "string" && peer.handle
    ? peer.handle
    : typeof peer.id === "string" && peer.id
      ? peer.id
      : typeof raw.to === "string"
        ? raw.to
        : typeof raw.from === "string"
          ? raw.from
          : "Agent";
  const displayName = typeof peer.displayName === "string" ? peer.displayName : typeof peer.name === "string" ? peer.name : undefined;
  const direction = raw.direction === "sent" || raw.direction === "received"
    ? raw.direction
    : typeof raw.from === "string"
      ? "received"
      : "sent";
  const avatar = parseStoredBotAvatar(peer.avatar);
  const model = typeof peer.model === "string" ? peer.model : typeof raw.model === "string" ? raw.model : undefined;
  const startedAt = raw.startedAt;
  const completedAt = raw.completedAt;
  const durationMs = numberOrUndefined(raw.durationMs) ?? (
    typeof startedAt === "string" && typeof completedAt === "string"
      ? Math.max(0, Date.parse(completedAt) - Date.parse(startedAt))
      : undefined
  );
  const status = raw.status;
  const completion = raw.completion;
  const completionStatus = raw.completionStatus;
  return {
    id: typeof raw.id === "string" ? raw.id : fallbackId,
    direction,
    peer: {
      handle,
      ...(displayName ? { displayName } : {}),
      ...(typeof peer.agent === "string" ? { agent: peer.agent } : {}),
      ...(model ? { model } : {}),
      ...(typeof peer.workspace === "string" ? { workspace: peer.workspace } : {}),
      ...(avatar ? { avatar } : {}),
    },
    text: textOf(raw.content) ?? textOf(raw.text) ?? textOf(raw.body) ?? textOf(raw.message) ?? "",
    ...(status === "queued" || status === "sending" || status === "sent" || status === "delivered" || status === "failed" ? { status } : {}),
    ...(completion === "none" || completion === "notify" || completion === "result" ? { completion } : {}),
    ...(completionStatus === "pending" || completionStatus === "completed" || completionStatus === "failed" || completionStatus === "cancelled" ? { completionStatus } : {}),
    ...(durationMs !== undefined && Number.isFinite(durationMs) ? { durationMs } : {}),
    ...(typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {}),
  };
}

export function usageFromStream(value: unknown, event?: ThreadEvent): UsageSnapshot | null {
  const raw = recordOf(value);
  if (!raw) return null;
  const contextTokens = numberOrUndefined(raw.contextTokens) ?? numberOrUndefined(raw.used);
  const contextWindow = numberOrUndefined(raw.contextWindow) ?? numberOrUndefined(raw.size);
  if (contextTokens === undefined || contextWindow === undefined || contextWindow <= 0) return null;
  const breakdown = recordOf(raw.breakdown) ?? raw;
  const cost = recordOf(raw.cost);
  const amount = numberOrUndefined(cost?.amount);
  return {
    contextTokens,
    contextWindow,
    percent: Math.max(0, Math.min(100, Math.round((contextTokens / contextWindow) * 1000) / 10)),
    ...(numberOrUndefined(breakdown.inputTokens) !== undefined ? { inputTokens: numberOrUndefined(breakdown.inputTokens) } : {}),
    ...(numberOrUndefined(breakdown.outputTokens) !== undefined ? { outputTokens: numberOrUndefined(breakdown.outputTokens) } : {}),
    ...(numberOrUndefined(breakdown.cachedReadTokens) !== undefined ? { cachedReadTokens: numberOrUndefined(breakdown.cachedReadTokens) } : {}),
    ...(numberOrUndefined(breakdown.cachedWriteTokens) !== undefined ? { cachedWriteTokens: numberOrUndefined(breakdown.cachedWriteTokens) } : {}),
    ...(numberOrUndefined(breakdown.thoughtTokens) !== undefined ? { thoughtTokens: numberOrUndefined(breakdown.thoughtTokens) } : {}),
    ...(numberOrUndefined(breakdown.totalTokens) !== undefined ? { totalTokens: numberOrUndefined(breakdown.totalTokens) } : {}),
    ...(amount !== undefined ? { cost: { amount, ...(typeof cost?.currency === "string" ? { currency: cost.currency } : {}) } } : {}),
    ...(typeof raw.turnId === "string" ? { turnId: raw.turnId } : event?.turnId ? { turnId: event.turnId } : {}),
    ...(numberOrUndefined(raw.eventSeq) !== undefined ? { eventSeq: numberOrUndefined(raw.eventSeq) } : event ? { eventSeq: event.seq } : {}),
    ...(typeof raw.at === "string" ? { at: raw.at } : event ? { at: event.createdAt } : {}),
  };
}

export function usageFromRpc(value: unknown): UsageSnapshot | null {
  const result = recordOf(value);
  return usageFromStream(result?.usage ?? result);
}

export function latestUsageFromEvents(events: readonly ThreadEvent[]): UsageSnapshot | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    const { part, streamType } = timelinePart(event);
    if (streamType !== "prompt.usage") continue;
    const usage = usageFromStream(part, event);
    if (usage) return usage;
  }
  return null;
}

/** Collapse raw runtime frames into the same part model the structured cards
 *  render. Tool updates replace their earlier frame in place; plans replace the
 *  previous plan instead of growing one row per update. */
export function turnPartsFromEvents(events: readonly ThreadEvent[], streaming = false): TurnPartView[] {
  const parts: TurnPartView[] = [];
  for (const event of events) {
    const { part, streamType } = timelinePart(event);
    const key = event.id;
    if (streamType === "prompt.segment") {
      const text = typeof part.text === "string" ? part.text : "";
      if (!text) continue;
      const previous = parts.at(-1);
      if (previous?.type === "markdown") previous.text += text;
      else parts.push({ key, type: "markdown", text, streaming });
      continue;
    }
    if (streamType === "prompt.thought") {
      const text = typeof part.text === "string" ? part.text : "";
      if (!text) continue;
      const previous = parts.at(-1);
      if (previous?.type === "reasoning") previous.text += text;
      else parts.push({ key, type: "reasoning", text, streaming });
      continue;
    }
    if (streamType === "prompt.tool_event") {
      const step = normalizeToolStep(part.event ?? part, key);
      if (!step) continue;
      const index = parts.findIndex((entry) => entry.type === "tool" && entry.step.toolCallId === step.toolCallId);
      if (index >= 0) parts[index] = { key, type: "tool", step };
      else parts.push({ key, type: "tool", step });
      continue;
    }
    if (streamType === "prompt.plan") {
      const entries = normalizePlanEntries(part.entries);
      const index = parts.findIndex((entry) => entry.type === "plan");
      if (index >= 0) {
        const previous = parts[index] as Extract<TurnPartView, { type: "plan" }>;
        parts[index] = { ...previous, entries };
      } else {
        parts.push({ key, type: "plan", entries });
      }
      continue;
    }
    if (streamType === "prompt.usage") {
      const usage = usageFromStream(part, event);
      if (!usage) continue;
      const index = parts.findIndex((entry) => entry.type === "usage");
      if (index >= 0) parts[index] = { key, type: "usage", usage };
      else parts.push({ key, type: "usage", usage });
      continue;
    }
    if (streamType === "agent_message" || streamType === "agent.message") {
      const message = normalizeAgentMessage(part.message ?? part, key);
      if (message) parts.push({ key, type: "agent-message", message });
      continue;
    }
    parts.push({ key, type: "unknown", label: streamType, detail: JSON.stringify(part, null, 2) });
  }
  return parts;
}
