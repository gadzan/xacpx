/**
 * Server-side pending state for Discord form Elicitation.
 *
 * Answers live only here: a Discord `custom_id` is visible in every interaction
 * payload, so it carries an opaque token and routing identity, never a value.
 * The shared wizard rules live in `xacpx/plugin-api`; this file adds Discord's
 * multi-message continuations, review pagination and revision fence.
 */
import {
  buildAnswerContent as sharedBuildAnswerContent,
  createAnswerMap,
  hasAnswer as sharedHasAnswer,
  isFormComplete as sharedIsFormComplete,
  isResolved as sharedIsResolved,
  markSkipped as sharedMarkSkipped,
  nextUnresolvedFieldKey as sharedNextUnresolved,
  recordAnswer as sharedRecordAnswer,
  remainingFieldCount as sharedRemaining,
  trySettle as sharedTrySettle,
  type ElicitationAnswerState,
  type ChannelElicitationValue,
} from "xacpx/plugin-api";

export interface PendingDiscordElicitation extends ElicitationAnswerState {
  token: string;
  requestId: string;
  requesterId: string;
  accountId?: string;
  target: { channelId: string; guildId?: string };
  messageId?: string;
  currentField?: string;
  /** Continuation messages past the first; edited on rerender, deleted on settle. */
  continuationMessageIds: string[];
  /** Disables the old primary's Submit while continuations are mid-update. */
  submitGateClosed: boolean;
  reviewPage: number;
  /** Revision of the card most recently drawn; controls name it. */
  renderRevision: number;
  /** Highest revision already claimed by a handler, ahead of the visible card. */
  claimedRevision: number;
  visitedReview: boolean;
  terminalState?: "expired" | "cancelled" | "declined" | "accepted";
  resolve: (decision: import("xacpx/plugin-api").ChannelElicitationDecision) => void;
  reject: (error: Error) => void;
}

export function trySettle(entry: PendingDiscordElicitation): boolean {
  return sharedTrySettle(entry);
}

export { createAnswerMap };

export function hasAnswer(entry: PendingDiscordElicitation, fieldKey: string): boolean {
  return sharedHasAnswer(entry, fieldKey);
}

export function isResolved(entry: PendingDiscordElicitation, fieldKey: string): boolean {
  return sharedIsResolved(entry, fieldKey);
}

export function recordAnswer(
  entry: PendingDiscordElicitation,
  fieldKey: string,
  value: ChannelElicitationValue,
): void {
  sharedRecordAnswer(entry, fieldKey, value);
}

export function markSkipped(entry: PendingDiscordElicitation, fieldKey: string): void {
  sharedMarkSkipped(entry, fieldKey);
}

export function firstUnansweredKey(entry: PendingDiscordElicitation): string | undefined {
  return entry.request.fields.find((field) => !hasAnswer(entry, field.key))?.key;
}

export function nextUnresolvedKey(entry: PendingDiscordElicitation): string | undefined {
  return sharedNextUnresolved(entry);
}

export function nextFieldKey(entry: PendingDiscordElicitation): string | undefined {
  const keys = entry.request.fields.map((field) => field.key);
  const index = entry.currentField ? keys.indexOf(entry.currentField) : -1;
  return keys[index + 1];
}

export function isFormComplete(entry: PendingDiscordElicitation): boolean {
  return sharedIsFormComplete(entry);
}

export function remainingFieldCount(entry: PendingDiscordElicitation): number {
  return sharedRemaining(entry);
}

export function buildAnswerContent(
  entry: PendingDiscordElicitation,
): Record<string, ChannelElicitationValue> | null {
  return sharedBuildAnswerContent(entry);
}
