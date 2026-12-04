/**
 * Server-side pending state for Feishu form Elicitation.
 *
 * Answer values live HERE and nowhere else. The card component `name` is the
 * field POSITION (`f0`, `f1`, …) because Feishu requires a non-empty unique
 * name; the routing token in `behaviors[].value` is correlation only, never an
 * answer. The shared wizard rules (settle, skip, answer content) live in
 * `xacpx/plugin-api`; this file adds Feishu's card generation fence.
 */
import {
  buildAnswerContent,
  createAnswerMap,
  type ElicitationAnswerState,
  isFormComplete as sharedIsFormComplete,
  isResolved,
  markSkipped as sharedMarkSkipped,
  nextUnresolvedFieldKey as sharedNextUnresolved,
  recordAnswer as sharedRecordAnswer,
  remainingFieldCount as sharedRemaining,
  trySettle as sharedTrySettle,
  type ChannelElicitationField,
  type ChannelElicitationValue,
} from "xacpx/plugin-api";

export interface PendingFeishuElicitation extends ElicitationAnswerState {
  /** Opaque correlation handle. Not authorization, never an answer. */
  token: string;
  requestId: string;
  requesterId: string;
  accountId: string;
  chatId: string;
  messageId?: string;
  cardId?: string;
  /** Strictly increasing per card; CardKit updates require it. */
  sequence: number;
  currentField: string | undefined;
  /** Highest generation known to have reached the platform (never lowered). */
  renderGeneration: number;
  /** Highest generation claimed by a handler, ahead of the visible card. */
  claimedGeneration: number;
  /** Never-reused allocator high-water mark. */
  renderGenerationCounter: number;
  pendingRender?: boolean;
  terminalState?: "expired" | "cancelled";
  decisionAction?: "accept" | "decline" | "cancel";
  decision?: import("xacpx/plugin-api").ChannelElicitationDecision;
  resolve: (decision: import("xacpx/plugin-api").ChannelElicitationDecision) => void;
  reject: (error: Error) => void;
}

export function trySettle(entry: PendingFeishuElicitation): boolean {
  return sharedTrySettle(entry);
}

export function nextSequence(entry: PendingFeishuElicitation): number {
  entry.sequence += 1;
  return entry.sequence;
}

/** Allocator, not `renderGeneration + 1`: a number is never reused. */
export function nextGeneration(entry: PendingFeishuElicitation): number {
  entry.renderGenerationCounter += 1;
  return entry.renderGenerationCounter;
}

export function firstFieldKey(entry: PendingFeishuElicitation): string | undefined {
  return entry.request.fields[0]?.key;
}

export function isFormComplete(entry: PendingFeishuElicitation): boolean {
  return sharedIsFormComplete(entry, { countSkipped: true });
}

export function remainingFieldCount(entry: PendingFeishuElicitation): number {
  return sharedRemaining(entry, { countSkipped: true });
}

export function isAnswered(entry: PendingFeishuElicitation, fieldKey: string): boolean {
  return isResolved(entry, fieldKey);
}

export function nextUnresolvedFieldKey(entry: PendingFeishuElicitation): string | undefined {
  return sharedNextUnresolved(entry);
}

export function markSkipped(entry: PendingFeishuElicitation, fieldKey: string): void {
  sharedMarkSkipped(entry, fieldKey);
}

export function recordAnswer(
  entry: PendingFeishuElicitation,
  fieldKey: string,
  value: ChannelElicitationValue,
): void {
  sharedRecordAnswer(entry, fieldKey, value);
}

export { createAnswerMap };

export function buildElicitationContent(
  entry: PendingFeishuElicitation,
): Record<string, ChannelElicitationValue> | null {
  return buildAnswerContent(entry, { dropEmptyArrays: true });
}

/** The component `name` a field uses inside a `form` container. */
export function formComponentName(fieldKey: string, fields: readonly ChannelElicitationField[]): string | null {
  const index = fields.findIndex((field) => field.key === fieldKey);
  if (index < 0) return null;
  return `f${index}`;
}

/** The `element_id` for a static markdown element, safely bounded to 20 chars. */
export function cardElementId(label: string): string {
  const sanitized = label.replace(/[^A-Za-z0-9_]/g, "").slice(0, 18);
  return sanitized.length > 0 && /^[A-Za-z]/.test(sanitized) ? sanitized : `el${sanitized}`;
}
