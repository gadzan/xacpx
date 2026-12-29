/**
 * Prediction conversation-context building and trimming (pure).
 *
 * Cindy `promptPredictionCore` constants: only user/assistant messages,
 * the most recent 3 groups (6 messages), per-message caps (user 400
 * chars head-trimmed; assistant 600 chars as head 40% + marker + tail
 * 60%), whitespace normalized, assembled context takes its last 2000
 * chars. Anything else (system/tool/lifecycle) never enters context.
 */

export type PredictionMessageRole = "user" | "assistant";

export interface PredictionMessageInput {
  role: string;
  text: unknown;
}

export const PREDICTION_CONTEXT_MESSAGES = 6;
export const PREDICTION_USER_MAX_CHARS = 400;
export const PREDICTION_ASSISTANT_MAX_CHARS = 600;
export const PREDICTION_ASSISTANT_HEAD_CHARS = 240;
export const PREDICTION_ASSISTANT_TAIL_CHARS = 360;
export const PREDICTION_CONTEXT_MAX_CHARS = 2000;

/** Minimal event shape the cancelled-turn probe needs. */
export interface PredictionEventLike {
  kind: string;
  payload?: unknown;
}

/**
 * True when an event records an explicit manual Stop of its turn:
 * a `turn.cancelled` lifecycle event, or any payload carrying
 * `turnStatus: "cancelled"` / `action: "turn.cancelled"` (B-1).
 */
export function predictionEventMarksCancelledTurn(event: PredictionEventLike): boolean {
  if (event.kind === "turn.cancelled" || event.kind === "work.cancelled") return true;
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const rec = payload as Record<string, unknown>;
  if (rec.turnStatus === "cancelled") return true;
  if (typeof rec.action === "string" && rec.action === "turn.cancelled") return true;
  const stream = rec.stream;
  if (stream && typeof stream === "object" && !Array.isArray(stream)) {
    const streamRec = stream as Record<string, unknown>;
    if (streamRec.turnStatus === "cancelled") return true;
  }
  return false;
}

export interface PredictionContext {
  context: string;
  tailRole: PredictionMessageRole | null;
  /** Number of messages kept after filtering and trimming. */
  messageCount: number;
}

function toCodePoints(text: string): string[] {
  return Array.from(text);
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function trimUser(text: string): string {
  const points = toCodePoints(text);
  return points.length <= PREDICTION_USER_MAX_CHARS ? text : points.slice(0, PREDICTION_USER_MAX_CHARS).join("");
}

function trimAssistant(text: string): string {
  const points = toCodePoints(text);
  if (points.length <= PREDICTION_ASSISTANT_MAX_CHARS) return text;
  const head = points.slice(0, PREDICTION_ASSISTANT_HEAD_CHARS).join("");
  const tail = points.slice(-PREDICTION_ASSISTANT_TAIL_CHARS).join("");
  return `${head} … ${tail}`;
}

/** Build the trimmed recent-conversation context from raw thread messages. */
export function buildPredictionContext(messages: readonly PredictionMessageInput[]): PredictionContext {
  const kept: Array<{ role: PredictionMessageRole; text: string }> = [];
  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (typeof message.text !== "string") continue;
    const normalized = normalizeWhitespace(message.text);
    if (normalized.length === 0) continue;
    kept.push({
      role: message.role,
      text: message.role === "user" ? trimUser(normalized) : trimAssistant(normalized),
    });
  }
  const recent = kept.slice(-PREDICTION_CONTEXT_MESSAGES);
  const assembled = recent.map((message) => `${message.role}: ${message.text}`).join("\n");
  const points = toCodePoints(assembled);
  const context = points.length <= PREDICTION_CONTEXT_MAX_CHARS
    ? assembled
    : points.slice(-PREDICTION_CONTEXT_MAX_CHARS).join("");
  return {
    context,
    tailRole: recent.at(-1)?.role ?? null,
    messageCount: recent.length,
  };
}
