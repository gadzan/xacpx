<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import type { Interaction, JsonValue } from "@ganglion/xacpx-relay-protocol";
import { ChevronDown, CircleHelp, ShieldAlert, Sparkles, X } from "lucide-vue-next";
import { modalLayers } from "../lib/mobile-back";
import {
  autoReviewCardCopy,
  autoReviewNeedsDecisionText,
  autoReviewUnavailableText,
  isAutoReviewUnavailableReason,
  type AutoReviewUnavailableReason,
} from "./auto-review-copy";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import type { InteractionOfferState } from "./store";

const props = defineProps<{
  interaction: Interaction;
  agentName: string;
  locale?: ThreadLocale | string;
  /** Kernel-confirmed outcome when the pane keeps this card on screen after
   *  the interaction leaves `open` (a receipt, not an actionable form). */
  settledOutcome?: "accepted" | "declined" | "cancelled" | null;
  /** Answer text the dashboard already holds for this question, restored when
   *  the reader leaves the conversation and comes back before submitting. */
  draft?: string;
  /** Confirmation state of the offered set when it is not on the wire frame.
   *  Absent means the scoped list has confirmed no offer set is reported. */
  offerState?: InteractionOfferState;
  /** AUTO-017 §4: Tier-2 is still reviewing this permission (open + no verdict yet).
   *  While true the card shows the pulsing Reviewing state and every action
   *  stays disabled; the 120px code area never deforms. */
  reviewing?: boolean;
  /** AUTO-017 §4.3: jump to Settings → Agent engine → Auto-review card.
   *  Emitted by the unavailable-degradation recovery row; the pane owns
   *  navigation + machine routing, this card only renders outcomes. */
  goToAutoReviewSettings?: boolean;
}>();

const emit = defineEmits<{
  submit: [answer: string | Record<string, JsonValue>];
  decline: [];
  cancel: [];
  retryOffer: [];
  /** Every keystroke, so leaving the pane cannot lose an unsubmitted answer. */
  draft: [text: string];
  /** AUTO-017 §4.3 recovery: open the Auto-review settings card. */
  gotoSettings: [];
  /** AUTO-017 §4.3 recovery: switch this thread to Full access (the pane
   *  reuses its §3.6 confirmation before any gear change is applied). */
  switchFullAccess: [];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const answer = ref(props.draft ?? "");
const submitting = ref(false);
const outcome = ref<"accepted" | "declined" | "cancelled" | "withdrawn" | "gone" | null>(null);
const settled = computed(() => props.settledOutcome ?? outcome.value);
const receiptDismissed = ref(false);
const answerExpanded = ref(false);
/** Per-instance id for the expanded answer region, from Vue's useId():
 *  unique per component instance even when two panes show receipts whose
 *  interaction ids differ only by characters a sanitizer would erase
 *  (`int/c:3` vs `int_c_3`). The toggle only advertises it via
 *  aria-controls while the region is actually in the DOM (expanded). */
const answerRegionId = `thread-interaction-region-${useId().replace(/[^a-zA-Z0-9_-]/g, "_")}`;
const answerEchoEl = ref<HTMLElement | null>(null);
/** Whether the two-line clamp actually hides part of the echo right now.
 *  Measured from the rendered element (scrollHeight vs clientHeight), not
 *  from character counts: 60 CJK characters can wrap past two lines at
 *  320px while a longer latin string fits on a wide pane. Re-measured on
 *  mount, when the answer changes, and whenever the echo's box resizes
 *  (viewport/pane changes) via a single ResizeObserver. */
const answerTruncated = ref(false);
let answerObserver: ResizeObserver | null = null;
function measureAnswerTruncation(): void {
  const el = answerEchoEl.value;
  if (!el) {
    answerTruncated.value = false;
    return;
  }
  answerTruncated.value = el.scrollHeight > el.clientHeight + 1;
}
watch(settled, (value) => {
  if (value) {
    receiptDismissed.value = false;
    answerExpanded.value = false;
    answerTruncated.value = false;
  }
});
const expandLabel = computed(() => zh.value
  ? (answerExpanded.value ? "收起全文" : "看全文")
  : (answerExpanded.value ? "Show less" : "Show full answer"));
const errorCode = ref<string | null>(null);
const rootEl = ref<HTMLElement | null>(null);
const cardEl = ref<HTMLElement | null>(null);
const answerEl = ref<HTMLTextAreaElement | null>(null);
const isPermission = computed(() => props.interaction.kind === "permission" || props.interaction.kind === "approval");
const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
const errorLabel = computed(() => {
  if (!errorCode.value) return "";
  return zh.value
    ? `提交失败（${errorCode.value}），请重试`
    : `Could not submit (${errorCode.value}). Try again.`;
});
const heading = computed(() => isPermission.value
  ? (zh.value ? "权限请求" : "Permission request")
  : (zh.value ? "需要你的回答" : "Your answer needed"));
const prompt = computed(() => props.interaction.prompt || (isPermission.value ? t("permissionRequired") : ""));
// AUTO-017 §4 (PR-2 three keys on the wire): reason / unavailable sub-code.
// Reason text is rendered as a plain-text node (never v-html), 13px --fg.
const threadLocale = computed(() => resolveThreadLocale(props.locale));
const cardCopy = computed(() => autoReviewCardCopy(threadLocale.value));
const autoReason = computed(() => {
  const reason = props.interaction.autoReviewReason;
  return isPermission.value && typeof reason === "string" && reason.trim() ? reason.trim() : null;
});
const autoReasonLine = computed(() => autoReason.value ? autoReviewNeedsDecisionText(threadLocale.value, autoReason.value) : null);
const autoUnavailable = computed(() => isPermission.value && props.interaction.autoReviewUnavailable === true);
const autoUnavailableReason = computed<AutoReviewUnavailableReason | undefined>(() =>
  isAutoReviewUnavailableReason(props.interaction.autoReviewUnavailableReason) ? props.interaction.autoReviewUnavailableReason : undefined);
const autoUnavailableLine = computed(() => autoUnavailable.value ? autoReviewUnavailableText(threadLocale.value, autoUnavailableReason.value) : null);
/** Reviewing holds every action disabled but never implies a verdict. */
const isReviewing = computed(() => Boolean(props.reviewing) && !settled.value);
/** Red-line (`prompt-each-time`) cards carry no always-allow affordance:
 *  the kernel already strips `allow_always` from offered outcomes, and the
 *  unavailable row repeats that no-shortcut guarantee (C-5). */
const offersAllowOnce = computed(() => permissionOutcomes.value.some((option) => option.value === "allow_once"));
/**
 * The confirmation state that decides whether any choice may be shown.
 * A set on the wire is confirmed; otherwise the store's scoped-list check
 * decides, and a missing prop means that check already confirmed this
 * version reports no offer set.
 */
const effectiveOfferState = computed<InteractionOfferState>(() =>
  props.interaction.availableOutcomes !== undefined ? "confirmed" : props.offerState ?? "legacy-unavailable");
const permissionOutcomes = computed<Array<{ value: string; label: string }>>(() => {
  if (effectiveOfferState.value !== "confirmed") return [];
  const offered = props.interaction.availableOutcomes ?? [];
  return [
    { value: "allow_once", label: t("permissionAllowOnce") },
    { value: "allow_always", label: t("permissionAllowAlways") },
    { value: "reject_once", label: t("permissionRejectOnce") },
    { value: "reject_always", label: t("permissionRejectAlways") },
  ].filter((choice) => offered.includes(choice.value as never));
});
/** Labels for what the kernel recorded, including legacy persistent answers. */
const permissionOutcomeLabels = computed(() => [
  { value: "allow_once", label: t("permissionAllowOnce") },
  { value: "allow_always", label: t("permissionAllowAlways") },
  { value: "reject_once", label: t("permissionRejectOnce") },
  { value: "reject_always", label: t("permissionRejectAlways") },
  { value: "cancel", label: zh.value ? "已取消" : "Cancelled" },
]);
/** Cancelling dismisses the request; it is never one of the offered decisions. */
const offersNothing = computed(() => effectiveOfferState.value === "confirmed" && props.interaction.availableOutcomes?.length === 0);
/** Kernel-confirmed receipt in the reader's language — the raw outcome code
 *  (`accepted`, `declined`, …) is internal state, never user copy. For a
 *  permission the kernel-confirmed answer code is the reliable source, so a
 *  rejection still reads as a rejection instead of a generic "Submitted". */
const outcomeLabel = computed(() => {
  if (!settled.value) return "";
  if (isPermission.value && typeof props.interaction.answer === "string") {
    const chosen = permissionOutcomeLabels.value.find((option) => option.value === props.interaction.answer);
    if (chosen) return chosen.label;
  }
  if (zh.value) {
    switch (settled.value) {
      case "accepted": return "已提交";
      case "declined": return "已拒绝";
      case "cancelled": return "已取消";
      case "withdrawn": return "已撤回";
      case "gone": return "已失效";
    }
  }
  switch (settled.value) {
    case "accepted": return "Submitted";
    case "declined": return "Declined";
    case "cancelled": return "Cancelled";
    case "withdrawn": return "Withdrawn";
    case "gone": return "No longer available";
  }
});
/** The reader's own submitted answer, echoed on the receipt so they can see
 *  exactly what landed. Permission answers are outcome codes, not copy — the
 *  outcome label above already says what happened for those, and their codes
 *  are never echoed as an expandable "full text". */
const submittedAnswer = computed(() =>
  settled.value && !isPermission.value && typeof props.interaction.answer === "string" ? props.interaction.answer : "",
);
const receiptLabel = computed(() => zh.value ? "收起回执" : "Dismiss receipt");
watch(
  () => [submittedAnswer.value, answerExpanded.value, receiptDismissed.value] as const,
  () => {
    if (answerExpanded.value) return;
    void nextTick(measureAnswerTruncation);
  },
  { flush: "post" },
);
watch(answerEchoEl, (el, previous) => {
  if (previous) answerObserver?.unobserve(previous);
  if (el && typeof ResizeObserver !== "undefined") {
    answerObserver ??= new ResizeObserver(() => measureAnswerTruncation());
    answerObserver.observe(el);
  }
  // Expanding swaps the echo for the full region (el becomes null); that
  // must not clear the truncated verdict the toggle still depends on.
  if (el) measureAnswerTruncation();
});

/** Dismiss the receipt without dropping keyboard focus onto <body>: hand
 *  focus to THIS pane's composer. The receipt root sits inside its pane
 *  article (`.thread-pane`), so search from there — a document-wide query
 *  would land in the first split pane's composer, and another pane's open
 *  question textarea is never a valid target either. */
function dismissReceipt(): void {
  const pane = rootEl.value?.closest<HTMLElement>(".thread-pane");
  receiptDismissed.value = true;
  void nextTick(() => {
    const composer = pane?.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]');
    if (composer && !composer.disabled && composer.isConnected) composer.focus({ preventScroll: true });
  });
}
// Expanding deliberately leaves focus on the toggle button, so pressing it
// again collapses immediately; the full region itself stays Tab-reachable
// and scrollable (tabindex=0 in the template).

function requestCancel(): void {
  if (submitting.value || settled.value !== null) return;
  submitting.value = true;
  errorCode.value = null;
  emit("cancel");
}

function onOverlayKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  // Only the pane whose overlay currently holds focus may cancel its own
  // item. And when a real top-level layer (modal stack) is open, Escape
  // belongs to it — never cancel a permission underneath it.
  const active = document.activeElement;
  const card = cardEl.value;
  if (!card || !(active instanceof Node) || !card.contains(active)) return;
  if (modalLayers.value.length > 0) return;
  event.preventDefault();
  event.stopPropagation();
  requestCancel();
}

function isTypingSurface(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return Boolean(el.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox'], .cm-editor, .xterm"));
}

function isActiveInsideOtherInteraction(active: Element | null, ownRoot: HTMLElement | null): boolean {
  if (!(active instanceof Node)) return false;
  const owner = active instanceof Element ? active.closest('[data-test="thread-interaction"]') : null;
  return Boolean(owner && owner !== ownRoot);
}

onMounted(() => {
  document.addEventListener("keydown", onOverlayKeydown, true);
  measureAnswerTruncation();
  // A settled receipt is non-modal inline status: never move focus into it.
  if (settled.value) return;
  // Initial focus: move into the card only when the user is not typing and
  // no other interaction overlay already owns focus. Stealing focus here
  // would also silently choose which pending item Escape cancels.
  void nextTick(() => {
    autoGrow();
    const active = document.activeElement;
    const own = rootEl.value;
    if (isTypingSurface(active instanceof Element ? active : null)) return;
    if (isActiveInsideOtherInteraction(active instanceof Element ? active : null, own)) return;
    const question = isPermission.value ? null : (answerEl.value ?? cardEl.value?.querySelector<HTMLElement>('[data-test="thread-question-answer"]'));
    (question ?? cardEl.value)?.focus?.({ preventScroll: true });
  });
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onOverlayKeydown, true);
  answerObserver?.disconnect();
  answerObserver = null;
  // AUTO-017 §4 (C-3): when the card disappears while focused (hot-switch
  // withdrawal, expiry), hand focus to a surviving control in this pane —
  // the composer — instead of stranding it on <body>. Only when focus is
  // actually inside this card; settled receipts leave focus untouched.
  const active = document.activeElement;
  if (active instanceof Element && rootEl.value?.contains(active) && !settled.value) {
    const pane = rootEl.value?.closest<HTMLElement>(".thread-pane");
    const composer = pane?.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]');
    if (composer && !composer.disabled && composer.isConnected) {
      composer.focus({ preventScroll: true });
    }
  }
});

watch(
  () => [props.interaction.id, props.interaction.prompt] as const,
  () => {
    answer.value = props.draft ?? "";
    submitting.value = false;
    outcome.value = null;
    errorCode.value = null;
    void nextTick(autoGrow);
  },
);

function onAnswerInput(): void {
  autoGrow();
  emit("draft", answer.value);
}

function autoGrow(): void {
  const el = answerEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
}

function submit(): void {
  const value = answer.value.trim();
  if (!value || submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  emit("submit", value);
}

function onAnswerKeydown(event: KeyboardEvent): void {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    submit();
  }
}

function choosePermission(value: string): void {
  if (submitting.value || isReviewing.value) return;
  submitting.value = true;
  errorCode.value = null;
  emit("submit", value);
}

function settle(next: "declined" | "cancelled"): void {
  if (submitting.value) return;
  submitting.value = true;
  errorCode.value = null;
  if (next === "declined") emit("decline");
  else emit("cancel");
}

/** Called by the pane once the kernel confirms the decision. */
function finish(value: "accepted" | "declined" | "cancelled" | "gone", interactionId?: string): void {
  if (interactionId !== undefined && interactionId !== props.interaction.id) return;
  submitting.value = false;
  outcome.value = value;
}

/** Called by the pane when the kernel rejects the answer. */
function fail(code: string, interactionId?: string): void {
  if (interactionId !== undefined && interactionId !== props.interaction.id) return;
  submitting.value = false;
  errorCode.value = code;
}

defineExpose({ finish, fail });
</script>

<template>
  <div
    ref="rootEl"
    class="thread-interaction-root"
    :class="settled ? 'is-settled' : 'thread-interaction-overlay'"
    :data-settled="settled ? 'true' : undefined"
    data-test="thread-interaction"
    :data-kind="interaction.kind"
  >
    <!-- Settled receipt: short inline status in the pane flow, never a
         dialog. It must not cover the transcript or the composer, must not
         take focus, and collapses in place. -->
    <div
      v-if="settled && !receiptDismissed"
      class="thread-interaction-receipt"
      :class="{ 'is-permission': isPermission }"
      data-test="thread-interaction-receipt"
    >
      <ShieldAlert v-if="isPermission" :size="14" class="thread-interaction-receipt-icon" aria-hidden="true" />
      <CircleHelp v-else :size="14" class="thread-interaction-receipt-icon" aria-hidden="true" />
      <div class="thread-interaction-receipt-main">
        <span class="thread-interaction-receipt-head">
          <strong class="thread-interaction-outcome" role="status" data-test="thread-interaction-outcome">{{ outcomeLabel }}</strong>
          <span v-if="prompt" class="thread-interaction-receipt-prompt" :title="prompt">{{ prompt }}</span>
        </span>
        <span
          v-if="submittedAnswer && !answerExpanded"
          ref="answerEchoEl"
          class="thread-interaction-submitted"
          data-test="thread-interaction-submitted-answer"
          :title="submittedAnswer"
        >{{ submittedAnswer }}</span>
        <button
          v-if="submittedAnswer && answerTruncated"
          type="button"
          class="thread-interaction-submitted-toggle"
          data-test="thread-interaction-submitted-toggle"
          :aria-expanded="answerExpanded"
          :aria-controls="answerExpanded ? answerRegionId : undefined"
          @click="answerExpanded = !answerExpanded"
        >{{ expandLabel }}<ChevronDown :size="14" class="thread-interaction-toggle-chevron" :class="{ 'is-open': answerExpanded }" aria-hidden="true" /></button>
        <span
          v-if="submittedAnswer && answerExpanded"
          :id="answerRegionId"
          class="thread-interaction-submitted-full"
          data-test="thread-interaction-submitted-full"
          tabindex="0"
        >{{ submittedAnswer }}</span>
      </div>
      <button
        type="button"
        class="thread-interaction-receipt-close"
        data-test="thread-interaction-receipt-close"
        :aria-label="receiptLabel"
        :title="receiptLabel"
        @click="dismissReceipt"
      ><X :size="14" aria-hidden="true" /></button>
    </div>
    <div
      v-else-if="!settled && isPermission"
      ref="cardEl"
      class="thread-interaction-card is-permission"
      data-test="thread-permission"
      role="dialog"
      tabindex="-1"
      :aria-label="heading"
    >
      <header class="thread-interaction-head">
        <span class="thread-interaction-accent" aria-hidden="true" />
        <ShieldAlert :size="16" class="thread-interaction-icon" aria-hidden="true" />
        <span class="thread-interaction-heading">{{ heading }}</span>
        <span v-if="isReviewing" class="thread-interaction-reviewing" data-test="thread-permission-reviewing" role="status">
          <span class="thread-interaction-review-dot" aria-hidden="true" />
          {{ cardCopy.reviewing }}
        </span>
        <span v-else-if="submitting" class="thread-interaction-status" data-test="thread-interaction-submitting">
          <span class="thread-interaction-dot" aria-hidden="true" />
          {{ zh ? "提交中" : "Sending" }}
        </span>
      </header>
      <p class="thread-interaction-prompt">{{ prompt }}</p>
      <p v-if="autoReasonLine && !isReviewing" class="thread-permission-auto-reason" data-test="thread-permission-auto-reason">{{ autoReasonLine }}</p>
      <div v-if="autoUnavailableLine && !isReviewing" class="thread-permission-auto-unavailable" data-test="thread-permission-auto-unavailable">
        <p class="thread-permission-auto-unavailable-text">{{ autoUnavailableLine }}</p>
        <div class="thread-permission-auto-recovery">
          <button type="button" class="thread-interaction-secondary" data-test="thread-permission-auto-goto-settings" :disabled="submitting" @click="emit('gotoSettings')">{{ cardCopy.goToSettings }}</button>
          <button type="button" class="thread-interaction-secondary" data-test="thread-permission-auto-full-access" :disabled="submitting" @click="emit('switchFullAccess')">
            {{ cardCopy.switchToFullAccess }}
            <span class="thread-permission-auto-risk">{{ cardCopy.fullAccessRiskHint }}</span>
          </button>
          <span v-if="offersAllowOnce" class="thread-permission-auto-once-hint" data-test="thread-permission-auto-allow-once-hint">{{ cardCopy.allowOnceHint }}</span>
        </div>
      </div>
      <div v-if="!settled && permissionOutcomes.length > 0" class="thread-permission-actions">
        <button
          v-for="option in permissionOutcomes"
          :key="option.value"
          type="button"
          class="thread-permission-action"
          :class="{ allow: option.value.startsWith('allow'), reject: option.value.startsWith('reject') }"
          :data-test="`thread-permission-${option.value}`"
          :disabled="submitting || isReviewing || settled !== null"
          @click="choosePermission(option.value)"
        >{{ option.label }}</button>
      </div>
      <p v-if="offersNothing" class="thread-interaction-note" data-test="thread-permission-no-offer">{{ t("permissionNoOfferedChoice") }}</p>
      <p v-else-if="!settled && effectiveOfferState === 'checking'" class="thread-interaction-note" data-test="thread-permission-offer-checking">{{ t("permissionOfferChecking") }}</p>
      <div v-else-if="!settled && effectiveOfferState === 'check-failed'" class="thread-permission-offer-failed">
        <p class="thread-interaction-note" data-test="thread-permission-offer-check-failed">{{ t("permissionOfferCheckFailed") }}</p>
        <button type="button" class="thread-interaction-secondary" data-test="thread-permission-offer-retry" :disabled="submitting" @click="emit('retryOffer')">{{ t("permissionOfferRetry") }}</button>
      </div>
      <p v-else-if="!settled && effectiveOfferState === 'legacy-unavailable'" class="thread-interaction-note" data-test="thread-permission-offer-legacy">{{ t("permissionOfferLegacyUnavailable") }}</p>
      <p v-if="errorCode" class="thread-interaction-error" role="alert" data-test="thread-interaction-error" :title="errorCode">{{ errorLabel }}</p>
      <div v-if="!settled" class="thread-permission-dismiss">
        <button
          type="button"
          class="thread-interaction-secondary"
          data-test="thread-permission-cancel"
          :disabled="submitting || isReviewing"
          @click="requestCancel"
        >{{ t("permissionDismiss") }}</button>
      </div>
      <p v-else-if="settled" class="thread-interaction-outcome" role="status" data-test="thread-interaction-outcome">{{ outcomeLabel }}</p>
    </div>

    <form
      v-else-if="!settled"
      ref="cardEl"
      class="thread-interaction-card is-question"
      data-test="thread-question"
      role="dialog"
      tabindex="-1"
      :aria-label="heading"
      @submit.prevent="submit"
    >
      <header class="thread-interaction-head">
        <span class="thread-interaction-accent" aria-hidden="true" />
        <CircleHelp :size="16" class="thread-interaction-icon" aria-hidden="true" />
        <span class="thread-interaction-heading">{{ heading }}</span>
        <span v-if="submitting" class="thread-interaction-status" data-test="thread-interaction-submitting">
          <span class="thread-interaction-dot" aria-hidden="true" />
          {{ zh ? "提交中" : "Sending" }}
        </span>
      </header>
      <p class="thread-interaction-prompt">{{ prompt }}</p>
      <p class="thread-agent">{{ agentName }}</p>
      <textarea
        v-if="!settled"
        ref="answerEl"
        v-model="answer"
        class="thread-interaction-input"
        data-test="thread-question-answer"
        :aria-label="t('answer')"
        :disabled="submitting || settled !== null"
        maxlength="4000"
        rows="1"
        @input="onAnswerInput"
        @keydown="onAnswerKeydown"
      />
      <p v-else-if="submittedAnswer" class="thread-interaction-submitted" data-test="thread-interaction-submitted-answer">{{ submittedAnswer }}</p>
      <p v-if="errorCode" class="thread-interaction-error" role="alert" data-test="thread-interaction-error" :title="errorCode">{{ errorLabel }}</p>
      <p v-else-if="settled" class="thread-interaction-outcome" role="status" data-test="thread-interaction-outcome">{{ outcomeLabel }}</p>
      <div v-if="!settled" class="thread-question-actions">
        <button type="button" class="thread-interaction-primary" data-test="thread-question-submit" :disabled="submitting || !answer.trim()" @click="submit">
          {{ t('submitAnswer') }}
        </button>
        <button type="button" class="thread-interaction-secondary" data-test="thread-question-decline" :disabled="submitting" @click="settle('declined')">
          {{ t('declineAction') }}
        </button>
        <button type="button" class="thread-interaction-secondary" data-test="thread-question-cancel" :disabled="submitting" @click="settle('cancelled')">
          {{ t('cancel') }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.thread-interaction-root.is-settled {
  min-width: 0;
  background: transparent;
}
.thread-interaction-receipt {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.375rem 0.75rem;
  border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--accent) 5%, var(--surface));
  font-size: 0.75rem;
}
.thread-interaction-receipt.is-permission {
  background: color-mix(in srgb, var(--warning) 6%, var(--surface));
}
.thread-interaction-receipt-icon {
  flex: none;
  margin-top: 0.125rem;
  color: var(--accent);
}
.thread-interaction-receipt.is-permission .thread-interaction-receipt-icon {
  color: var(--warning);
}
.thread-interaction-receipt-main {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 0.125rem;
}
/* DOM order is head -> toggle -> expanded region so a natural Tab from
 *  the (still focused) toggle enters the expanded text; CSS order keeps
 *  the visual layout head -> text -> toggle unchanged. No focus trap:
 *  Tab continues on to the receipt close button and the composer. */
.thread-interaction-receipt-head { order: 0; }
.thread-interaction-receipt-main > .thread-interaction-submitted { order: 1; }
.thread-interaction-receipt-head {
  display: flex;
  align-items: baseline;
  gap: 0.375rem;
  min-width: 0;
}
.thread-interaction-receipt-head .thread-interaction-outcome {
  flex: none;
  color: var(--fg);
  font-size: 0.75rem;
  font-weight: 650;
}
.thread-interaction-receipt-prompt {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-interaction-submitted-full {
  order: 1;
  display: block;
  max-height: min(38dvh, 18rem);
  overflow-y: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.45;
  overscroll-behavior: contain;
}
.thread-interaction-submitted-full:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.thread-interaction-submitted-toggle {
  order: 2;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 2rem;
  margin: 0;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.thread-interaction-submitted-toggle:active { background: var(--fill-hover); }
.thread-interaction-submitted-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.thread-interaction-toggle-chevron { transition: transform var(--dur-fast, 120ms) var(--ease, cubic-bezier(.23, 1, .32, 1)); }
.thread-interaction-toggle-chevron.is-open { transform: rotate(180deg); }
.thread-interaction-receipt-close {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 2.75rem;
  height: 2.75rem;
  min-width: 2.75rem;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-interaction-receipt-close:hover { background: var(--fill-hover); color: var(--fg); }
.thread-interaction-receipt-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.thread-interaction-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  min-width: 0;
  padding: 0.75rem;
  background: color-mix(in srgb, var(--fg) 12%, transparent);
}
.thread-interaction-card {
  display: grid;
  width: min(100%, 34rem);
  max-width: 100%;
  max-height: calc(100% - 0.25rem);
  overflow-y: auto;
  min-width: 0;
  gap: 0.5rem;
  border: 1px solid color-mix(in srgb, var(--border) 72%, transparent);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--surface) 96%, var(--accent));
  padding: 0.75rem 0.75rem 0.75rem 0.875rem;
  box-shadow: var(--shadow-select, 0 12px 32px rgb(0 0 0 / 18%));
  pointer-events: auto;
  animation: interaction-pop var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.thread-interaction-card.is-permission {
  border-color: color-mix(in srgb, var(--warning) 28%, var(--border));
  background: color-mix(in srgb, var(--warning) 4%, var(--surface));
}
.thread-interaction-head {
  position: relative;
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.375rem;
}
.thread-interaction-accent {
  position: absolute;
  top: -0.75rem;
  bottom: -0.75rem;
  left: -0.875rem;
  width: 3px;
  background: var(--accent);
}
.is-permission .thread-interaction-accent {
  background: var(--warning);
}
.thread-interaction-icon {
  flex: none;
  color: var(--accent);
}
.is-permission .thread-interaction-icon {
  color: var(--warning);
}
.thread-interaction-heading {
  overflow: hidden;
  color: var(--fg);
  font-size: 0.75rem;
  font-weight: 650;
  letter-spacing: 0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-interaction-status {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  margin-left: auto;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-interaction-dot {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  background: var(--accent);
}
/* AUTO-017 §4 reviewing state: pulsing dot, plain --fg text, all actions
   disabled; never a spinner that could read as progress toward allow. */
.thread-interaction-reviewing {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  margin-left: auto;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-interaction-review-dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 999px;
  background: var(--accent);
  animation: auto-review-pulse 1.2s ease-in-out infinite;
}
@keyframes auto-review-pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1); }
}
/* §4: ask reason — next line under the prompt, 13px --fg plain text,
   explicitly not warning-colored. Rendered as a text node (no HTML). */
.thread-permission-auto-reason {
  margin: 0;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.thread-permission-auto-unavailable {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  padding: 0.625rem 0.75rem;
  background: color-mix(in srgb, var(--warning) 6%, var(--surface));
}
.thread-permission-auto-unavailable-text {
  margin: 0;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.thread-permission-auto-recovery {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
}
.thread-permission-auto-risk {
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-permission-auto-once-hint {
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-interaction-prompt {
  margin: 0;
  overflow-wrap: anywhere;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.45;
  word-break: break-word;
}
.thread-agent {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-interaction-input {
  min-width: 0;
  width: 100%;
  max-height: 10rem;
  resize: none;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.5rem;
  font: inherit;
  field-sizing: content;
}
.thread-interaction-input:focus {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
  outline: 2px solid color-mix(in srgb, var(--accent) 22%, transparent);
  outline-offset: 1px;
}
.thread-permission-actions,
.thread-question-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}
.thread-permission-dismiss {
  display: flex;
  justify-content: flex-start;
}
.thread-permission-offer-failed {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.thread-interaction-note {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.thread-permission-action,
.thread-interaction-primary,
.thread-interaction-secondary {
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.thread-permission-action.allow,
.thread-interaction-primary {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: var(--accent);
  color: white;
}
.thread-permission-action.reject {
  color: var(--danger);
}
.thread-permission-action:disabled,
.thread-interaction-primary:disabled,
.thread-interaction-secondary:disabled {
  opacity: 0.55;
  cursor: default;
}
.thread-interaction-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-interaction-outcome {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-interaction-submitted {
  display: block;
  margin: 0;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.45;
  /* Two-line selectable echo; when the clamp actually hides text
     (measured, see answerTruncated) the toggle below expands it inline. */
  max-height: calc(1.45em * 2);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
@keyframes interaction-pop {
  from { opacity: 0; transform: translateY(8px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (max-width: 480px) {
  .thread-interaction-receipt { padding: 0.375rem 0.5rem; }
  .thread-interaction-overlay {
    padding: 0.5rem;
  }
  .thread-interaction-card {
    border-radius: 0.625rem;
  }
  .thread-interaction-input,
  .thread-permission-action,
  .thread-interaction-primary,
  .thread-interaction-secondary {
    min-height: 2.75rem;
  }
  .thread-interaction-heading {
    min-width: 0;
  }
  .thread-interaction-status {
    font-size: 0.625rem;
  }
}
@media (pointer: coarse) {
  .thread-interaction-input,
  .thread-permission-action,
  .thread-interaction-primary,
  .thread-interaction-secondary,
  .thread-interaction-submitted-toggle,
  .thread-interaction-receipt-close {
    min-height: 2.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-interaction-card {
    animation: none;
  }
  .thread-interaction-receipt-close { transition: none; }
  .thread-interaction-toggle-chevron { transition: none; }
  /* AUTO-017 §4: reduced motion disables the reviewing pulse entirely. */
  .thread-interaction-review-dot { animation: none; }
}
</style>
