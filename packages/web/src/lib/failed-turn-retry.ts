/**
 * Resolves the send draft a failed timeline row can retry with: the turn's own
 * user prompt (latest `message.revised` winning) plus its validated mentions
 * and attachments. Layout-free and DOM-free.
 *
 * The own-user split mirrors ThreadTimeline/ThreadTimeline export exactly:
 * `payload.own === true` or `payload.role === "user"` (or a `human` actor) is
 * always own; otherwise a `message` event with no member/speaker/author and a
 * role that is not assistant/agent/bot/system is own. The revision walk
 * mirrors the timeline/export overlay: any `message.revised` for the turn
 * replaces the prompt text, in event order. Metadata is revalidated field
 * by field, but fail-closed: when the prompt *carried* a non-empty
 * attachments/mentions payload that does not validate, the retry is
 * refused (null) rather than silently downgrading to a text-only send
 * that would drop images or lose @member routing. Only an absent or
 * empty field counts as "nothing was attached".
 */
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadSendDraft } from "../thread/store";

type AttachmentKind = NonNullable<ThreadSendDraft["attachments"]>[number]["kind"];

const ATTACHMENT_KINDS = new Set<string>(["image", "file", "audio", "video"]);

/** Mirrors `attachmentSchema` in relay-protocol definitions. */
function validAttachment(value: unknown): ThreadSendDraft["attachments"] extends infer Attachments
  ? Attachments extends (infer Item)[] ? Item | null : never
  : never {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = record.id;
  const filename = record.filename;
  const mimeType = record.mimeType;
  const size = record.size;
  const kind = record.kind;
  if (typeof id !== "string" || !id || id.length > 200) return null;
  if (typeof filename !== "string" || !filename || filename.length > 500) return null;
  if (typeof mimeType !== "string" || !mimeType || mimeType.length > 200) return null;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 0) return null;
  if (typeof kind !== "string" || !ATTACHMENT_KINDS.has(kind)) return null;
  const filePath = record.filePath;
  if (filePath !== undefined && (typeof filePath !== "string" || filePath.length > 4096)) return null;
  return {
    id,
    filename,
    mimeType,
    size,
    kind: kind as AttachmentKind,
    ...(typeof filePath === "string" && filePath ? { filePath } : {}),
  } as never;
}

/** Mirrors `mentionSchema` in relay-protocol definitions. */
function validMentions(value: unknown): ThreadSendDraft["mentions"] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) return undefined;
  const mentions: NonNullable<ThreadSendDraft["mentions"]> = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return undefined;
    const record = entry as Record<string, unknown>;
    const range = record.range;
    const handle = record.handle;
    if (!Array.isArray(range) || range.length !== 2) return undefined;
    const [start, end] = range;
    if (typeof start !== "number" || !Number.isInteger(start) || start < 0) return undefined;
    if (typeof end !== "number" || !Number.isInteger(end) || end < 0) return undefined;
    if (typeof handle !== "string" || !handle || handle.length > 300) return undefined;
    mentions.push({ range: [start, end], handle });
  }
  return mentions.length > 0 ? mentions : undefined;
}

function validAttachments(value: unknown): ThreadSendDraft["attachments"] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) return undefined;
  const attachments: NonNullable<ThreadSendDraft["attachments"]> = [];
  for (const entry of value) {
    const attachment = validAttachment(entry);
    if (!attachment) return undefined;
    attachments.push(attachment);
  }
  return attachments.length > 0 ? attachments : undefined;
}

function payloadOf(event: ThreadEvent): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};
}

function turnIdFor(event: ThreadEvent): string | undefined {
  const value = payloadOf(event).turnId;
  return event.turnId ?? (typeof value === "string" && value ? value : undefined);
}

function isOwnUserMessage(event: ThreadEvent): boolean {
  const value = payloadOf(event);
  if (value.own === true || value.role === "user") return true;
  if ((event as { actor?: unknown }).actor === "human") return true;
  if (event.kind !== "message") return false;
  if (event.memberId !== undefined || value.memberId !== undefined || value.speaker !== undefined || value.author !== undefined) return false;
  return !["assistant", "agent", "bot", "system"].includes(typeof value.role === "string" ? value.role : "");
}

export function resolveFailedTurnRetryDraft(
  events: readonly ThreadEvent[],
  failureEvent: ThreadEvent,
): ThreadSendDraft | null {
  // The turn id is explicit on either the event or its payload — the same
  // `turnIdForEvent` fallback ThreadTimeline uses — but never inferred from
  // neighbouring events or sequence order.
  const turnId = turnIdFor(failureEvent);
  if (!turnId) return null;

  let prompt: ThreadEvent | undefined;
  let revisedText: string | undefined;
  for (const event of events) {
    if (turnIdFor(event) !== turnId) continue;
    const data = payloadOf(event);
    const isRevision = (event.kind === "lifecycle" && data.action === "message.revised")
      || (event.kind as string) === "message.revised";
    if (isRevision) {
      if (typeof data.text === "string") revisedText = data.text;
      continue;
    }
    if (event.kind === "message" && isOwnUserMessage(event) && !prompt) prompt = event;
  }
  if (!prompt) return null;

  const payload = payloadOf(prompt);
  const metadata = typeof payload.metadata === "object" && payload.metadata !== null && !Array.isArray(payload.metadata)
    ? (payload.metadata as Record<string, unknown>)
    : undefined;
  const mentions = metadata ? validMentions(metadata.mentions) : undefined;
  const attachments = metadata ? validAttachments(metadata.attachments) : undefined;
  // Fail closed: a field that was present and non-empty but did not
  // validate must never degrade into a silent text-only retry.
  const carriedAttachments = metadata?.attachments;
  if (carriedAttachments !== undefined && !(Array.isArray(carriedAttachments) && carriedAttachments.length === 0) && !attachments) {
    return null;
  }
  const carriedMentions = metadata?.mentions;
  if (carriedMentions !== undefined && !(Array.isArray(carriedMentions) && carriedMentions.length === 0) && !mentions) {
    return null;
  }
  const originalText = typeof payload.text === "string" ? payload.text : "";
  const rawText = revisedText !== undefined ? revisedText : originalText;
  const text = rawText.trim();
  if (!text && !attachments) return null;
  let retryMentions = mentions;
  if (retryMentions && revisedText !== undefined && revisedText !== originalText) {
    // The revision rewrote the prompt; mention ranges were computed
    // against the original text. Clamp each range into the final text
    // (keeping the handle for routing) instead of sending a range the
    // server would reject or misapply.
    retryMentions = retryMentions.map((mention) => {
      const start = Math.min(Math.max(0, mention.range[0]), text.length);
      const end = Math.max(start, Math.min(Math.max(0, mention.range[1]), text.length));
      return { range: [start, end] as [number, number], handle: mention.handle };
    });
  }
  return {
    text,
    ...(retryMentions ? { mentions: retryMentions } : {}),
    ...(attachments ? { attachments } : {}),
  };
}
