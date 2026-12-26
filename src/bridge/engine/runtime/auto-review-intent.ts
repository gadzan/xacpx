/**
 * Trusted user-intent projection for Tier-2 auto review (PR-2).
 *
 * The truth source is SQLite `events`: a turn's user input is persisted as
 * a `message` event (revised via `message.revised`) BEFORE dispatch, so the
 * intent can always be rebuilt from the DB — in-flight unpersisted input
 * does not exist on this surface. Only messages from the same thread and
 * the same `clearEpoch` as the current turn participate; earlier turns'
 * messages ascend before the current one.
 *
 * Budget: 30,000 chars total (earlier + current). When the CURRENT message
 * alone exceeds what fits, it is replaced wholesale with a fixed omission
 * notice — truncating the front half must never masquerade as a complete
 * authorization. Earlier history that does not fit is dropped from the
 * tail side and flagged via `historyOmitted`.
 *
 * `references` (quoted/forwarded third-party content) are carried
 * separately and NEVER merged into `currentUserMessage`. The requested
 * action and the agent's self-description are likewise never part of this
 * object — they enter the review prompt only inside the untrusted zone
 * (see auto-review-reviewer.ts).
 */
import type { DbService } from "../../../threads/db";
import { messagePayload } from "../../../threads/plugin/store";
import type { ThreadKind } from "../../../threads/types";

export const AUTO_REVIEW_INTENT_BUDGET_CHARS = 30_000;
export const AUTO_REVIEW_CURRENT_OMITTED_TEXT =
  "[current user message omitted: too long to establish authorization]";

export type AutoReviewRequesterAuthority = "owner" | "guest" | "unknown";

export interface AutoReviewQuotedMessage {
  author: string;
  text: string;
}

export interface AutoReviewUserIntent {
  earlierUserMessages: readonly string[];
  currentUserMessage: string;
  historyOmitted?: true;
  references?: {
    attachments?: { images: number; files: number };
    quotedMessages?: readonly AutoReviewQuotedMessage[];
  };
}

interface EventRow {
  seq: number;
  turn_id: string | null;
  payload_json: string;
}

function parsePayload(json: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function messageTextOf(payload: Record<string, unknown>): string {
  return typeof payload.text === "string" ? payload.text : "";
}

function quotedMessagesOf(payload: Record<string, unknown>): AutoReviewQuotedMessage[] | undefined {
  const metadata = payload.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const quoted = (metadata as Record<string, unknown>).quotedMessages
    ?? (metadata as Record<string, unknown>).quoted;
  if (!Array.isArray(quoted)) return undefined;
  const out: AutoReviewQuotedMessage[] = [];
  for (const entry of quoted) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const text = typeof rec.text === "string" ? rec.text : "";
    if (!text) continue;
    out.push({ author: typeof rec.author === "string" ? rec.author : "unknown", text });
  }
  return out.length > 0 ? out : undefined;
}

function attachmentCountsOf(payload: Record<string, unknown>): { images: number; files: number } | undefined {
  const metadata = payload.metadata;
  const attachments = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>).attachments
    : undefined;
  if (!Array.isArray(attachments) || attachments.length === 0) return undefined;
  let images = 0;
  let files = 0;
  for (const entry of attachments) {
    const mediaType = entry && typeof entry === "object" && !Array.isArray(entry)
      ? (entry as Record<string, unknown>).mediaType
      : undefined;
    if (typeof mediaType === "string" && mediaType.startsWith("image/")) images++;
    else files++;
  }
  return { images, files };
}

/**
 * Build the intent projection for `turnId` from the SQLite event log.
 * Pure read against `db`; never writes. Returns undefined when the turn has
 * no persisted user message (nothing trustworthy to review against).
 */
export function buildAutoReviewUserIntent(
  db: DbService,
  input: { threadId: string; turnId: string },
): AutoReviewUserIntent | undefined {
  return db.transaction((session): AutoReviewUserIntent | undefined => {
    const turnRow = session.get<{ clear_epoch: number }>(
      "SELECT clear_epoch FROM turns WHERE id = ? AND thread_id = ?",
      [input.turnId, input.threadId],
    );
    if (!turnRow) return undefined;
    const currentEvent = session.get<EventRow>(
      "SELECT seq, turn_id, payload_json FROM events WHERE turn_id = ? AND kind = 'message' ORDER BY seq DESC LIMIT 1",
      [input.turnId],
    );
    if (!currentEvent) return undefined;
    // Revised text wins when present (same口径 as messagePayload).
    const revisedEvent = session.get<EventRow>(
      "SELECT seq, turn_id, payload_json FROM events WHERE turn_id = ? AND kind = 'message.revised' ORDER BY seq DESC LIMIT 1",
      [input.turnId],
    );
    const currentPayload = parsePayload(currentEvent.payload_json);
    const revisedPayload = revisedEvent ? parsePayload(revisedEvent.payload_json) : {};
    const currentTextRaw = typeof revisedPayload.text === "string" && revisedPayload.text.length > 0
      ? revisedPayload.text
      : messageTextOf(currentPayload);
    // Cross-check through the shared store helper (guards future dialect drift).
    const viaStore = messagePayload(session, input.turnId).text;
    const currentText = typeof viaStore === "string" && viaStore.length > 0 ? viaStore : currentTextRaw;
    if (!currentText) return undefined;

    // Earlier turns: same thread, same clearEpoch, message events before the
    // current message event. Revised text per turn is folded in afterwards
    // by turn id so ordering stays by original seq.
    const earlierRows = session.all<EventRow>(
      `SELECT e.seq, e.turn_id, e.payload_json FROM events e
       JOIN turns t ON t.id = e.turn_id
       WHERE e.thread_id = ? AND e.kind = 'message' AND e.seq < ?
         AND t.clear_epoch = ? AND e.turn_id IS NOT NULL AND e.turn_id != ?
       ORDER BY e.seq ASC`,
      [input.threadId, currentEvent.seq, turnRow.clear_epoch, input.turnId],
    );
    const revisedRows = earlierRows.length > 0
      ? session.all<EventRow>(
        `SELECT e.seq, e.turn_id, e.payload_json FROM events e
         JOIN turns t ON t.id = e.turn_id
         WHERE e.thread_id = ? AND e.kind = 'message.revised'
           AND t.clear_epoch = ? AND e.turn_id IS NOT NULL
         ORDER BY e.seq ASC`,
        [input.threadId, turnRow.clear_epoch],
      )
      : [];
    const revisedByTurn = new Map<string, string>();
    for (const row of revisedRows) {
      if (!row.turn_id) continue;
      const text = messageTextOf(parsePayload(row.payload_json));
      if (text) revisedByTurn.set(row.turn_id, text);
    }
    const earlierAll: string[] = [];
    for (const row of earlierRows) {
      const text = (row.turn_id ? revisedByTurn.get(row.turn_id) : undefined)
        ?? messageTextOf(parsePayload(row.payload_json));
      if (text) earlierAll.push(text);
    }

    // Budget accounting: current message is sacred — if it alone cannot fit,
    // replace it with the omission notice; never truncate it into a fake
    // complete authorization.
    let currentUserMessage = currentText;
    let historyOmitted = false;
    if (currentUserMessage.length > AUTO_REVIEW_INTENT_BUDGET_CHARS) {
      currentUserMessage = AUTO_REVIEW_CURRENT_OMITTED_TEXT;
      historyOmitted = true;
    }
    let remaining = AUTO_REVIEW_INTENT_BUDGET_CHARS - currentUserMessage.length;
    const earlierUserMessages: string[] = [];
    // Keep the NEWEST earlier messages that fit; dropping the oldest marks
    // historyOmitted so reviewers treat high-risk authorization as unknown.
    for (let i = earlierAll.length - 1; i >= 0; i--) {
      const text = earlierAll[i]!;
      if (text.length + 1 > remaining) { historyOmitted = true; continue; }
      earlierUserMessages.unshift(text);
      remaining -= text.length + 1;
    }
    if (earlierUserMessages.length < earlierAll.length) historyOmitted = true;

    const quoted = quotedMessagesOf(currentPayload);
    const attachments = attachmentCountsOf(currentPayload);
    return {
      earlierUserMessages,
      currentUserMessage,
      ...(historyOmitted ? { historyOmitted: true as const } : {}),
      ...(quoted || attachments
        ? { references: { ...(attachments ? { attachments } : {}), ...(quoted ? { quotedMessages: quoted } : {}) } }
        : {}),
    };
  }, "deferred");
}

/**
 * Derive who is asking. Owner intent is the only source that can authorize
 * writes; channel guests may only ever be read-allowed downstream.
 * Group-unknown degrades to guest (never to owner).
 */
export function deriveRequesterAuthority(input: {
  isOwner?: boolean;
  origin?: string;
  threadKind?: ThreadKind;
  chatType?: "direct" | "group";
}): AutoReviewRequesterAuthority {
  if (input.isOwner === true) return "owner";
  if (input.isOwner === false) return "guest";
  const groupish = input.threadKind === "group" || input.chatType === "group";
  return groupish ? "guest" : "unknown";
}
