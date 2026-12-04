/**
 * Channel Kit — stop-trigger detection shared by every text channel.
 *
 * The unambiguous slash commands and the conservative English list are one
 * contract, so a user who learned "stop" on one channel gets the same result on
 * another. Chinese words are always active regardless of display language; they
 * live in the zh catalog because it is the only place CJK literals are allowed,
 * and are read directly rather than through the active locale.
 */
import { zh } from "../../i18n/messages/zh/index.js";

const BASE_ABORT_TRIGGERS = new Set([
  "stop",
  "abort",
  "interrupt",
  "stop weacpx",
  "weacpx stop",
  "stop xacpx",
  "xacpx stop",
  "stop action",
  "stop current action",
  "stop run",
  "stop current run",
  "stop agent",
  "stop the agent",
  "please stop",
  "stop please",
]);

export const ZH_ABORT_TRIGGER_WORDS: ReadonlySet<string> = new Set(zh.common.abortTriggers());

const TRAILING_ABORT_PUNCTUATION_RE = /[.!?…,，。;；:：'")\]}]+$/u;

function normalizeAbortTriggerText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/['`]/g, "'")
    .replace(/\s+/g, " ")
    .replace(TRAILING_ABORT_PUNCTUATION_RE, "")
    .trim();
}

export function isAbortTrigger(text: string): boolean {
  if (!text) return false;
  const normalized = normalizeAbortTriggerText(text);
  return BASE_ABORT_TRIGGERS.has(normalized) || ZH_ABORT_TRIGGER_WORDS.has(normalized);
}

export function isLikelyAbortText(text: string): boolean {
  if (!text) return false;
  const trimmed = text.trim().toLowerCase();
  if (trimmed === "/stop" || trimmed === "/abort" || trimmed === "/cancel") return true;
  return isAbortTrigger(trimmed);
}
