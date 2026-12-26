/**
 * Sent-once auto-review unavailability notices + IM fallback copy (PR-2).
 *
 * Pure functions (no IO, no channel imports): the session layer owns the
 * per-thread+turn dedupe scope and decides where a notice goes; channel
 * renderers consume `autoReviewImFallbackText` for the card body. Copy is
 * pinned to AUTO-002 §6:
 * - personal WeChat: NEVER steer to Full access; require the three elements
 *   (may not support Full access / confirm directly / if a request is
 *   pending).
 * - Feishu/Discord/Yuanbao: Full-access hint allowed only together with
 *   完全访问 + 风险更高 (higher risk), never as the default permission.
 */
import type { AutoReviewUnavailableReason } from "./auto-review-reviewer";
// Copy lives in the i18n catalogs (src/i18n/messages/{en,zh}/common.ts,
// `permission` namespace) — the no-hardcoded-CJK gate owns that boundary.
// This module only composes the AUTO-002 §6 channel policy over catalog
// strings; the explicit `locale` argument selects the catalog directly so
// channel renderers stay deterministic regardless of daemon locale state.
import { permission as enPermission } from "../../../i18n/messages/en/common";
import { permission as zhPermission } from "../../../i18n/messages/zh/common";

export type AutoReviewImChannel = "weixin" | "feishu" | "discord" | "yuanbao" | "web" | "other";

type NoticeCopy = typeof enPermission;

function copyFor(locale: "zh" | "en"): NoticeCopy { return locale === "zh" ? zhPermission : enPermission; }

function unavailableText(copy: NoticeCopy, reason: AutoReviewUnavailableReason): string {
  switch (reason) {
    case "quota_exhausted": return copy.autoReviewUnavailableQuota;
    case "no_available_model": return copy.autoReviewUnavailableNoModel;
    case "timeout": return copy.autoReviewUnavailableTimeout;
    case "configuration_unavailable": return copy.autoReviewUnavailableConfig;
  }
}

/**
 * IM fallback line for an unavailable review. Generic channels (feishu /
 * discord / yuanbao) get the Full-access hint suffix (with the mandatory
 * risk wording); personal WeChat gets its own no-steering copy; web/other
 * get the plain reason text.
 */
export function autoReviewImFallbackText(
  reason: AutoReviewUnavailableReason,
  channel: AutoReviewImChannel,
  locale: "zh" | "en" = "zh",
): string {
  const copy = copyFor(locale);
  if (channel === "weixin") return copy.autoReviewUnavailableWeixin;
  const base = unavailableText(copy, reason);
  if (channel === "feishu" || channel === "discord" || channel === "yuanbao") {
    return `${base} ${copy.autoReviewFullAccessHint}`;
  }
  return base;
}

/**
 * AUTO-017 §6.4 / I-5 receipt vocabulary (emoji-pinned): allow-once ✅,
 * reject ❌, expired/cancelled ⌛. Channels with richer receipts (Discord
 * buttons) keep their own terminal wording; this pure mapping is the
 * shared baseline for text-only surfaces and the I-5 unit pin.
 */
export function autoReviewImReceiptText(
  outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel" | "expired",
  locale: "zh" | "en" = "zh",
): string {
  if (outcome === "allow_once" || outcome === "allow_always") {
    return locale === "en" ? "✅ Allowed once" : "✅ 已允许（仅本次）";
  }
  if (outcome === "reject_once" || outcome === "reject_always") {
    return locale === "en" ? "❌ Rejected" : "❌ 已拒绝";
  }
  return locale === "en" ? "⌛ This confirmation has expired" : "⌛ 本次确认已失效";
}

/** IM ask line prefix (AUTO-002 §6): localized prefix + optional reason suffix. */
export function autoReviewImAskText(reason: string | undefined, locale: "zh" | "en" = "zh"): string {
  const copy = copyFor(locale);
  const trimmed = reason?.trim();
  if (!trimmed) return copy.autoReviewImAskPrefix;
  return locale === "en" ? `${copy.autoReviewImAskPrefix}: ${trimmed}` : `${copy.autoReviewImAskPrefix}：${trimmed}`;
}

/**
 * Sent-once-per-scope unavailable notifier. One scope key (thread+turn)
 * fires at most one notice; `reset(scope)` re-arms it for a later turn.
 * Notification failure is the caller's problem to swallow — this sends
 * through the injected sink and never throws into the permission path.
 */
export class AutoReviewUnavailableNotifier {
  private readonly sent = new Set<string>();

  constructor(private readonly emit: (scopeKey: string, reason: AutoReviewUnavailableReason) => void) {}

  notify(scopeKey: string, reason: AutoReviewUnavailableReason): boolean {
    if (this.sent.has(scopeKey)) return false;
    this.sent.add(scopeKey);
    try {
      this.emit(scopeKey, reason);
    } catch {
      // A failed notice never rolls back the (fail-closed) decision.
    }
    return true;
  }

  reset(scopeKey: string): void {
    this.sent.delete(scopeKey);
  }

  clear(): void {
    this.sent.clear();
  }
}
