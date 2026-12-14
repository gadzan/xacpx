<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleX,
  Clock3,
  Inbox,
  LoaderCircle,
  MessageSquareText,
  Search,
  Server,
  ShieldCheck,
  X,
} from "lucide-vue-next";
import type { JsonValue } from "@ganglion/xacpx-relay-protocol";
import { lockBodyScroll, modalLayers, unlockBodyScroll } from "../lib/mobile-back";
import {
  needsYouCategory,
  needsYouCounts,
  type NeedsYouEntry,
  type NeedsYouFilter,
} from "./needs-you";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{
  entries: NeedsYouEntry[];
  loading: boolean;
  error: string;
  locale?: string;
  respond: (entry: NeedsYouEntry, answer: string | Record<string, JsonValue>) => Promise<void>;
  retryOffer?: (entry: NeedsYouEntry) => Promise<void>;
}>();
const emit = defineEmits<{ close: []; "open-scope": [scope: { instanceId: string; threadId: string }] }>();

const FILTERS = ["all", "permission", "question"] as const;
const COPY = {
  en: {
    title: "Needs you",
    open: "{n} open",
    all: "All",
    permission: "Permissions",
    question: "Questions",
    filterGroup: "Filter pending items",
    search: "Search prompts or machines",
    clearSearch: "Clear search",
    loading: "Loading…",
    empty: "Nothing needs you right now",
    emptyHint: "Permissions and questions from your machines will show up here.",
    noResults: "Nothing matches this view",
    noResultsHint: "Try another filter or a different search.",
    clearFilters: "Clear filters",
    permissionBadge: "Permission",
    approvalBadge: "Approval",
    questionBadge: "Question",
    openThread: "Open thread",
    approve: "Approve",
    allowAlways: "Allow always",
    reject: "Deny",
    rejectAlways: "Always reject",
    noOptions: "No options are available for this request.",
    offerChecking: "Checking what this request offers…",
    offerCheckFailed: "Couldn't confirm the available options.",
    offerRetry: "Try again",
    offerLegacyUnavailable: "This version doesn't provide verifiable options.",
    answer: "Answer",
    sending: "Sending…",
    answerPlaceholder: "Type an answer…",
    close: "Close",
    keyboardHint: "↑↓ Navigate · Enter Open/Focus · Esc Clear/Close",
    justNow: "Just now",
    unknownTime: "Unknown time",
    respondFailed: "Couldn’t send. Your draft is safe.",
  },
  zh: {
    title: "待你处理",
    open: "{n} 项待处理",
    all: "全部",
    permission: "权限审批",
    question: "提问回答",
    filterGroup: "筛选待处理事项",
    search: "搜索内容或机器",
    clearSearch: "清除搜索",
    loading: "正在加载…",
    empty: "暂时没有待处理事项",
    emptyHint: "机器发来的审批和提问会出现在这里。",
    noResults: "没有匹配的待处理事项",
    noResultsHint: "换个筛选条件或搜索词试试。",
    clearFilters: "清除筛选",
    permissionBadge: "权限",
    approvalBadge: "审批",
    questionBadge: "提问",
    openThread: "打开会话",
    approve: "批准",
    allowAlways: "始终允许",
    reject: "拒绝",
    rejectAlways: "始终拒绝",
    noOptions: "此请求没有可用的选项。",
    offerChecking: "正在确认此请求提供的选项…",
    offerCheckFailed: "无法确认可用的选项。",
    offerRetry: "重试",
    offerLegacyUnavailable: "此版本没有提供可核对的选项。",
    answer: "回答",
    sending: "发送中…",
    answerPlaceholder: "输入回答…",
    close: "关闭",
    keyboardHint: "↑↓ 选择 · Enter 定位 · Esc 清除/关闭",
    justNow: "刚刚",
    unknownTime: "时间未知",
    respondFailed: "发送失败，草稿已保留。",
  },
} as const;

const zh = computed(() => props.locale?.startsWith("zh") ?? false);
const copy = computed(() => COPY[zh.value ? "zh" : "en"]);
const query = ref("");
const activeFilter = ref<NeedsYouFilter>("all");
const drafts = reactive<Record<string, string>>({});
const busy = reactive<Record<string, boolean>>({});
const errors = reactive<Record<string, string>>({});
const composing = reactive<Record<string, boolean>>({});
const dialog = ref<HTMLElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);
const activeKey = ref<string | null>(null);

const counts = computed(() => needsYouCounts(props.entries));
const openLabel = computed(() => copy.value.open.replace("{n}", String(counts.value.all)));
const normalizedQuery = computed(() => query.value.trim().toLowerCase());
const visibleEntries = computed(() => {
  const term = normalizedQuery.value;
  return props.entries.filter((entry) => {
    if (activeFilter.value !== "all" && needsYouCategory(entry.interaction) !== activeFilter.value) return false;
    if (!term) return true;
    return [
      entry.instanceName,
      entry.instanceId,
      entry.interaction.prompt,
      entry.interaction.kind,
      kindLabel(entry),
    ].some((value) => value.toLowerCase().includes(term));
  });
});
const filterOptions = computed(() => FILTERS.map((key) => ({
  key,
  label: key === "all" ? copy.value.all : key === "permission" ? copy.value.permission : copy.value.question,
  count: counts.value[key],
  icon: key === "all" ? Inbox : key === "permission" ? ShieldCheck : MessageSquareText,
})));
const busyKeys = computed(() => Object.keys(busy).filter((key) => busy[key]));
const busyId = computed(() => busyKeys.value[0] ?? "");
const actionError = computed(() => Object.values(errors).find(Boolean) ?? "");
const hasEntries = computed(() => props.entries.length > 0);
const showNoResults = computed(() => hasEntries.value && !props.loading && visibleEntries.value.length === 0);

function entryKey(entry: NeedsYouEntry): string {
  return `${entry.instanceId}:${entry.interaction.id}`;
}

/** DOM id for a card, referenced by the search input's aria-activedescendant. */
function articleId(entry: NeedsYouEntry): string {
  return `needs-you-entry-${entry.instanceId}-${entry.interaction.id}`;
}

const activeIndex = computed(() => visibleEntries.value.findIndex((entry) => entryKey(entry) === activeKey.value));
const activeEntry = computed(() => (activeIndex.value >= 0 ? visibleEntries.value[activeIndex.value] : undefined));
const activeEntryId = computed(() => activeEntry.value ? articleId(activeEntry.value) : null);

// Self-heal the highlight: an entry that leaves the visible list (answered,
// filtered out, settled elsewhere) clamps to the same position — or the
// last item when the list shrank past it — so triage never loses its place.
// An empty list clears the highlight; null stays null until navigation.
watch(visibleEntries, (next, previous) => {
  const current = activeKey.value;
  if (current === null) return;
  if (next.some((entry) => entryKey(entry) === current)) return;
  if (!next.length) {
    activeKey.value = null;
    return;
  }
  const oldIndex = (previous ?? []).findIndex((entry) => entryKey(entry) === current);
  const clamped = oldIndex < 0 ? 0 : Math.min(oldIndex, next.length - 1);
  activeKey.value = entryKey(next[clamped]!);
});

function isBusy(entry: NeedsYouEntry): boolean {
  return Boolean(busy[entryKey(entry)]);
}

type PermissionAnswerButton = { testId: string; label: string; answer: string; allow: boolean };

function entryOfferState(entry: NeedsYouEntry): string {
  if (entry.interaction.availableOutcomes !== undefined) return "confirmed";
  return entry.offerState ?? "legacy-unavailable";
}

/** The decisions this permission request actually offers, once confirmed.
 *  An unconfirmed offer contributes no button at all — not even a one-shot:
 *  the reader must never be offered a decision nobody has verified. A
 *  generic "Approve" also never stands in for a persistent grant: when the
 *  only allow the agent offered lasts, the button says so. */
function permissionButtons(entry: NeedsYouEntry): PermissionAnswerButton[] {
  if (entryOfferState(entry) !== "confirmed") return [];
  const offered = entry.interaction.availableOutcomes ?? [];
  const allow = offered.includes("allow_once") ? "allow_once"
    : offered.includes("allow_always") ? "allow_always" : undefined;
  const reject = offered.includes("reject_once") ? "reject_once"
    : offered.includes("reject_always") ? "reject_always" : undefined;
  return [
    ...(allow
      ? [{
        testId: allow === "allow_once" ? "needs-you-approve" : "needs-you-allow-always",
        label: allow === "allow_once" ? copy.value.approve : copy.value.allowAlways,
        answer: allow, allow: true,
      }]
      : []),
    ...(reject
      ? [{
        testId: reject === "reject_once" ? "needs-you-reject" : "needs-you-reject-always",
        label: reject === "reject_once" ? copy.value.reject : copy.value.rejectAlways,
        answer: reject, allow: false,
      }]
      : []),
  ];
}

function kindLabel(entry: NeedsYouEntry): string {
  if (entry.interaction.kind === "question") return copy.value.questionBadge;
  if (entry.interaction.kind === "approval") return copy.value.approvalBadge;
  return copy.value.permissionBadge;
}

function kindIcon(entry: NeedsYouEntry) {
  return entry.interaction.kind === "question" ? MessageSquareText : ShieldCheck;
}

function absoluteTime(iso: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return copy.value.unknownTime;
  return new Date(timestamp).toLocaleString(zh.value ? "zh-CN" : "en", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function relativeTime(iso: string): string {
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return copy.value.unknownTime;
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return copy.value.justNow;
  const formatter = new Intl.RelativeTimeFormat(zh.value ? "zh-CN" : "en", { numeric: "auto" });
  if (elapsed < 3_600_000) return formatter.format(-Math.round(elapsed / 60_000), "minute");
  if (elapsed < 86_400_000) return formatter.format(-Math.round(elapsed / 3_600_000), "hour");
  if (elapsed < 604_800_000) return formatter.format(-Math.round(elapsed / 86_400_000), "day");
  return new Date(timestamp).toLocaleString(zh.value ? "zh-CN" : "en", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function answer(entry: NeedsYouEntry, value: string | Record<string, JsonValue>): Promise<void> {
  const key = entryKey(entry);
  if (busy[key]) return;
  busy[key] = true;
  delete errors[key];
  try {
    await props.respond(entry, value);
    delete drafts[key];
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    errors[key] = detail ? `${copy.value.respondFailed} ${detail}` : copy.value.respondFailed;
  } finally {
    delete busy[key];
  }
}

function submitAnswer(entry: NeedsYouEntry): void {
  const key = entryKey(entry);
  if (busy[key] || composing[key]) return;
  const value = (drafts[key] ?? "").trim();
  if (!value) return;
  void answer(entry, value);
}

function onAnswerKeydown(event: KeyboardEvent, entry: NeedsYouEntry): void {
  if (event.key !== "Enter") return;
  if (event.isComposing || event.keyCode === 229 || composing[entryKey(entry)]) return;
  event.preventDefault();
  submitAnswer(entry);
}

function setFilter(next: NeedsYouFilter): void {
  activeFilter.value = next;
}

function setQuery(next: string): void {
  query.value = next;
}

function clearFilters(): void {
  activeFilter.value = "all";
  query.value = "";
  void nextTick(() => searchInput.value?.focus());
}

function openScope(entry: NeedsYouEntry): void {
  emit("open-scope", { instanceId: entry.instanceId, threadId: entry.interaction.threadId });
}

function articleFor(entry: NeedsYouEntry): HTMLElement | null {
  return document.getElementById(articleId(entry));
}

function focusAnswerInput(entry: NeedsYouEntry): void {
  void nextTick(() => {
    const input = dialog.value?.querySelector<HTMLInputElement>(`[data-test="needs-you-answer-${entry.interaction.id}"]`);
    input?.focus({ preventScroll: true });
    input?.select();
  });
}

/** Arrow navigation guard: never hijack arrows while typing in an answer
 *  field, a textarea/select, or editable content, and never with modifiers
 *  or during IME composition. The search box keeps its own focus. */
function onEntryKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const items = visibleEntries.value;
  const active = document.activeElement;
  const inAnswerField = active instanceof HTMLElement && Boolean(
    active.closest(".inbox-answer-input")
    || active.closest("textarea")
    || active.closest("select")
    || active.closest("[contenteditable]")
  );
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (inAnswerField || !items.length) return;
    event.preventDefault();
    // Baseline is the card holding focus when there is one (its focusin
    // already synced activeKey in real browsers); otherwise the tracked
    // highlight. Focus never lingers on the previous card's buttons.
    const focusedCard = active instanceof HTMLElement ? active.closest<HTMLElement>(".inbox-entry") : null;
    const focusedIndex = focusedCard?.id ? items.findIndex((entry) => articleId(entry) === focusedCard.id) : -1;
    const current = focusedIndex >= 0 ? focusedIndex : activeIndex.value;
    const nextIndex = event.key === "ArrowDown"
      ? (current < 0 ? 0 : (current + 1) % items.length)
      : (current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length);
    const target = items[nextIndex]!;
    activeKey.value = entryKey(target);
    const card = articleFor(target);
    card?.scrollIntoView?.({ block: "nearest" });
    // Focus safety: from the search box the focus stays for filtering;
    // from anywhere else (including a stale action button) it moves to
    // the newly highlighted card so it never lingers on a dangerous
    // button of the previous card.
    if (active !== searchInput.value) card?.focus?.({ preventScroll: true });
    return;
  }
  if (event.key !== "Enter" || event.defaultPrevented) return;
  const focusedCard = active instanceof HTMLElement ? active.closest<HTMLElement>(".inbox-entry") : null;
  const entry = (focusedCard?.id ? items.find((candidate) => articleId(candidate) === focusedCard.id) : undefined) ?? activeEntry.value;
  if (!entry) return;
  // Enter only acts from the search box or the highlighted card itself.
  // On a real button/link the native activation (or the answer field's
  // own handler) owns the key — never intercepted here.
  const onCardItself = active instanceof HTMLElement && active.id === articleId(entry);
  if (active !== searchInput.value && !onCardItself) return;
  event.preventDefault();
  if (entry.interaction.kind === "question") {
    if (isBusy(entry)) openScope(entry);
    else focusAnswerInput(entry);
  } else {
    // Permissions/approvals open the thread for context — Enter here must
    // never approve or reject on the user's behalf.
    openScope(entry);
  }
}

function close(): void {
  emit("close");
}

function focusables(): HTMLElement[] {
  if (!dialog.value) return [];
  return Array.from(dialog.value.querySelectorAll<HTMLElement>(
    'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
  ));
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key !== "Tab") return;
  const items = focusables();
  if (!items.length) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === dialog.value)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (event.isComposing || event.keyCode === 229) return;
  // WorkbenchShell owns this drawer's history entry (id "needs-you"). A nested
  // dialog on top owns Escape; otherwise close this drawer in place.
  const top = modalLayers.value[modalLayers.value.length - 1];
  if (top && top.id !== "needs-you") return;
  // Two-step Escape from a non-empty search box: clear the query first
  // (focus stays for the next search), close only on the second press.
  if (document.activeElement === searchInput.value && query.value) {
    event.preventDefault();
    event.stopPropagation();
    query.value = "";
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  close();
}

let previouslyFocused: HTMLElement | null = null;
// WorkbenchShell owns this drawer's modal/back layer (id "needs-you"), so it is
// registered once by the shell. This component only adds Escape, focus trapping,
// focus restore and the scroll lock; registering another layer here would make a
// single Back gesture pop two history entries.
onMounted(() => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lockBodyScroll();
  document.addEventListener("keydown", onDocumentKeydown);
  void nextTick(() => {
    const compact = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 640px)").matches;
    if (!compact) searchInput.value?.focus();
    else dialog.value?.focus();
  });
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onDocumentKeydown);
  unlockBodyScroll();
  previouslyFocused?.focus?.();
  previouslyFocused = null;
});

const overrideContext = computed(() => ({
  entries: props.entries,
  visibleEntries: visibleEntries.value,
  counts: counts.value,
  filter: activeFilter.value,
  query: query.value,
  loading: props.loading,
  error: props.error,
  actionError: actionError.value,
  busyId: busyId.value,
  close,
  openScope,
  answer,
  setFilter,
  setQuery,
  clearFilters,
}));
const overrideContextKey = computed(() => [
  props.loading,
  props.error,
  actionError.value,
  busyId.value,
  busyKeys.value.join(","),
  Object.entries(errors).map(([key, message]) => `${key}=${message}`).join("|"),
  activeFilter.value,
  query.value,
  ...props.entries.map((entry) => `${entry.instanceId}:${entry.interaction.id}:${entry.interaction.status}`),
].join("|"));
</script>

<template>
  <PluginSlot name="inbox" replace :context="overrideContext" :context-key="overrideContextKey">
  <div class="inbox-layer" @click.self="close">
    <aside
      ref="dialog"
      class="inbox-drawer"
      data-test="needs-you-inbox"
      role="dialog"
      aria-modal="true"
      :aria-label="copy.title"
      tabindex="-1"
      @keydown="onPanelKeydown"
      @keydown.capture="onEntryKeydown"
    >
      <div class="inbox-grabber" aria-hidden="true" />
      <header class="inbox-header">
        <div class="inbox-heading">
          <span class="inbox-mark" aria-hidden="true"><Inbox :size="17" /></span>
          <div>
            <h2>{{ copy.title }}</h2>
            <p data-test="needs-you-count">{{ openLabel }}</p>
          </div>
        </div>
        <button type="button" class="inbox-close" data-test="needs-you-close" :aria-label="copy.close" @click="close"><X :size="17" /></button>
      </header>

      <div v-if="hasEntries" class="inbox-controls">
        <label class="inbox-search">
          <Search :size="14" aria-hidden="true" />
          <input
            ref="searchInput"
            v-model="query"
            type="search"
            data-test="needs-you-search"
            :placeholder="copy.search"
            :aria-label="copy.search"
            :aria-activedescendant="activeEntryId || undefined"
          />
          <button v-if="query" type="button" class="inbox-search-clear" data-test="needs-you-search-clear" :aria-label="copy.clearSearch" @click="query = ''; searchInput?.focus()"><X :size="12" /></button>
        </label>
        <p class="inbox-keyboard-hint" aria-hidden="true">{{ copy.keyboardHint }}</p>
        <div class="inbox-filters" role="group" :aria-label="copy.filterGroup">
          <button
            v-for="option in filterOptions"
            :key="option.key"
            type="button"
            class="inbox-filter"
            :class="{ 'is-active': activeFilter === option.key }"
            :data-test="`needs-you-filter-${option.key}`"
            :aria-pressed="activeFilter === option.key"
            @click="setFilter(option.key)"
          >
            <component :is="option.icon" :size="13" aria-hidden="true" />
            <span>{{ option.label }}</span>
            <span class="inbox-filter-count">{{ option.count }}</span>
          </button>
        </div>
      </div>

      <div class="inbox-body">
        <p v-if="error" class="inbox-error" data-test="needs-you-error" role="alert">{{ error }}</p>
        <p v-if="loading && !hasEntries" class="inbox-empty" data-test="needs-you-loading">
          <LoaderCircle :size="18" class="spinning" aria-hidden="true" />
          <span>{{ copy.loading }}</span>
        </p>
        <div v-else-if="!hasEntries" class="inbox-empty" data-test="needs-you-empty">
          <span class="inbox-empty-mark" aria-hidden="true"><Inbox :size="20" /></span>
          <strong>{{ copy.empty }}</strong>
          <p>{{ copy.emptyHint }}</p>
        </div>
        <div v-else-if="showNoResults" class="inbox-empty" data-test="needs-you-no-results">
          <span class="inbox-empty-mark" aria-hidden="true"><Search :size="18" /></span>
          <strong>{{ copy.noResults }}</strong>
          <p>{{ copy.noResultsHint }}</p>
          <button type="button" class="inbox-clear-filters" data-test="needs-you-clear-filters" @click="clearFilters">{{ copy.clearFilters }}</button>
        </div>

        <article
          v-for="entry in visibleEntries"
          :id="articleId(entry)"
          :key="entryKey(entry)"
          tabindex="-1"
          class="inbox-entry"
          :class="[`is-${needsYouCategory(entry.interaction)}`, { 'is-busy': isBusy(entry), 'is-active': activeKey === entryKey(entry) }]"
          :data-test="`needs-you-entry`"
          :data-active="activeKey === entryKey(entry) ? 'true' : undefined"
          :aria-busy="isBusy(entry)"
          @focusin="activeKey = entryKey(entry)"
        >
          <header class="inbox-entry-head">
            <span class="inbox-kind-icon" aria-hidden="true">
              <component :is="kindIcon(entry)" :size="14" />
            </span>
            <div class="inbox-origin">
              <span class="inbox-machine" :title="entry.instanceName || entry.instanceId">
                <Server :size="12" aria-hidden="true" />
                <span>{{ entry.instanceName || entry.instanceId }}</span>
              </span>
              <span class="inbox-entry-meta">
                <span class="inbox-kind" :data-test="`needs-you-kind-${entry.interaction.id}`">{{ kindLabel(entry) }}</span>
                <span class="inbox-time" :title="absoluteTime(entry.interaction.createdAt)" :data-test="`needs-you-time-${entry.interaction.id}`">
                  <Clock3 :size="11" aria-hidden="true" />
                  {{ relativeTime(entry.interaction.createdAt) }}
                </span>
              </span>
            </div>
          </header>

          <p class="inbox-prompt">{{ entry.interaction.prompt }}</p>

          <footer class="inbox-entry-footer">
            <button type="button" class="inbox-open" data-test="needs-you-open" @click="openScope(entry)">
              <ArrowUpRight :size="13" aria-hidden="true" />
              {{ copy.openThread }}
            </button>

            <form v-if="entry.interaction.kind === 'question'" class="inbox-answer-form" @submit.prevent="submitAnswer(entry)">
              <input
                v-model="drafts[entryKey(entry)]"
                class="inbox-answer-input"
                :data-test="`needs-you-answer-${entry.interaction.id}`"
                :placeholder="copy.answerPlaceholder"
                :aria-label="copy.answerPlaceholder"
                :disabled="isBusy(entry)"
                @keydown="onAnswerKeydown($event, entry)"
                @compositionstart="composing[entryKey(entry)] = true"
                @compositionend="composing[entryKey(entry)] = false"
              />
              <button
                type="submit"
                class="inbox-answer-submit"
                data-test="needs-you-submit"
                :disabled="isBusy(entry) || !(drafts[entryKey(entry)] ?? '').trim()"
                @click="submitAnswer(entry)"
              >
                <LoaderCircle v-if="isBusy(entry)" :size="13" class="spinning" aria-hidden="true" />
                <span v-if="isBusy(entry)" data-test="needs-you-busy">{{ copy.sending }}</span>
                <span v-else>{{ copy.answer }}</span>
              </button>
            </form>

            <div v-else-if="permissionButtons(entry).length > 0" class="inbox-permission-actions">
              <button
                v-for="button in permissionButtons(entry)"
                :key="button.testId"
                type="button"
                :class="button.allow ? 'inbox-approve' : 'inbox-deny'"
                :data-test="button.testId"
                :disabled="isBusy(entry)"
                @click="answer(entry, button.answer)"
              >
                <LoaderCircle v-if="isBusy(entry) && button.allow" :size="13" class="spinning" aria-hidden="true" />
                <Check v-else-if="button.allow" :size="13" aria-hidden="true" />
                <CircleX v-else :size="13" aria-hidden="true" />
                <span v-if="isBusy(entry) && button.allow" data-test="needs-you-busy">{{ copy.sending }}</span>
                <span v-else>{{ button.label }}</span>
              </button>
            </div>
            <p v-else-if="entryOfferState(entry) === 'confirmed'" class="inbox-offer-note" data-test="needs-you-offer-none">{{ copy.noOptions }}</p>
            <p v-else-if="entryOfferState(entry) === 'checking'" class="inbox-offer-note" data-test="needs-you-offer-checking">{{ copy.offerChecking }}</p>
            <div v-else-if="entryOfferState(entry) === 'check-failed'" class="inbox-offer-failed">
              <p class="inbox-offer-note" data-test="needs-you-offer-check-failed">{{ copy.offerCheckFailed }}</p>
              <button v-if="retryOffer" type="button" class="inbox-open" data-test="needs-you-offer-retry" @click="retryOffer(entry)">{{ copy.offerRetry }}</button>
            </div>
            <p v-else class="inbox-offer-note" data-test="needs-you-offer-legacy">{{ copy.offerLegacyUnavailable }}</p>
          </footer>

          <p v-if="errors[entryKey(entry)]" class="inbox-entry-error" role="alert" :data-test="`needs-you-entry-error-${entry.interaction.id}`">
            <CircleAlert :size="13" aria-hidden="true" />
            <span>{{ errors[entryKey(entry)] }}</span>
          </p>
        </article>
      </div>
    </aside>
  </div>
  </PluginSlot>
</template>

<style scoped>
.inbox-layer {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  justify-content: flex-end;
  background: color-mix(in srgb, var(--bg) 48%, transparent);
  backdrop-filter: blur(3px);
  animation: inbox-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.inbox-drawer {
  display: flex;
  width: min(100%, 29rem);
  height: 100dvh;
  flex-direction: column;
  border-left: 1px solid var(--hairline-strong);
  background: var(--raised);
  box-shadow: -1.5rem 0 3.5rem color-mix(in srgb, var(--bg) 48%, transparent);
  color: var(--fg);
  outline: none;
  animation: inbox-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.inbox-grabber { display: none; }
.inbox-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  border-bottom: 1px solid var(--hairline);
  padding: 1rem 1rem 0.875rem;
}
.inbox-heading { display: flex; min-width: 0; align-items: center; gap: 0.625rem; }
.inbox-mark {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border-radius: 0.5625rem;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}
.inbox-header h2 { margin: 0; font-size: 0.9375rem; font-weight: 650; letter-spacing: -0.01em; }
.inbox-header p { margin: 0.1875rem 0 0; color: var(--fg-muted); font-size: 0.6875rem; }
.inbox-close {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.5625rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.inbox-close:hover { background: var(--fill-hover); color: var(--fg); }
.inbox-controls { display: grid; gap: 0.5rem; border-bottom: 1px solid var(--hairline); padding: 0.75rem 1rem; }
.inbox-search {
  display: flex;
  min-height: 2.375rem;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.5625rem;
  background: var(--bg);
  padding: 0 0.5rem;
  color: var(--fg-subtle);
}
.inbox-search:focus-within { border-color: color-mix(in srgb, var(--accent) 58%, var(--hairline-strong)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 10%, transparent); }
.inbox-search input { min-width: 0; flex: 1; border: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.75rem; outline: none; }
.inbox-search input::-webkit-search-cancel-button { display: none; }
.inbox-search-clear { display: grid; width: 1.5rem; height: 1.5rem; flex: none; place-items: center; border: 0; border-radius: 999px; background: transparent; color: var(--fg-subtle); cursor: pointer; }
.inbox-search-clear:hover { background: var(--fill-hover); color: var(--fg); }
.inbox-filters { display: flex; gap: 0.375rem; overflow-x: auto; padding-bottom: 0.0625rem; scrollbar-width: none; }
.inbox-filters::-webkit-scrollbar { display: none; }
.inbox-filter {
  display: inline-flex;
  min-height: 2rem;
  flex: none;
  align-items: center;
  gap: 0.3125rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  padding: 0 0.5625rem;
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.inbox-filter:hover { background: var(--fill-hover); color: var(--fg); }
.inbox-filter.is-active { border-color: color-mix(in srgb, var(--accent) 40%, var(--hairline)); background: color-mix(in srgb, var(--accent) 9%, transparent); color: var(--accent); }
.inbox-filter-count { border-radius: 999px; background: var(--fill-hover); padding: 0.0625rem 0.3125rem; font-size: 0.625rem; font-variant-numeric: tabular-nums; }
.inbox-filter.is-active .inbox-filter-count { background: color-mix(in srgb, var(--accent) 15%, transparent); }
.inbox-body { display: flex; min-height: 0; flex: 1; flex-direction: column; gap: 0.625rem; overflow-y: auto; overscroll-behavior: contain; padding: 0.75rem 1rem 1.25rem; }
.inbox-error { display: flex; margin: 0; border: 1px solid color-mix(in srgb, var(--danger) 24%, var(--hairline)); border-radius: 0.5625rem; background: color-mix(in srgb, var(--danger) 9%, transparent); padding: 0.5rem 0.625rem; color: var(--danger); font-size: 0.75rem; line-height: 1.45; }
.inbox-empty { display: grid; justify-items: center; gap: 0.375rem; padding: 3.5rem 1.25rem; color: var(--fg-muted); text-align: center; font-size: 0.75rem; }
.inbox-empty-mark { display: grid; width: 2.75rem; height: 2.75rem; place-items: center; border-radius: 999px; background: var(--fill-hover); color: var(--fg-subtle); }
.inbox-empty strong { color: var(--fg); font-size: 0.8125rem; font-weight: 600; }
.inbox-empty p { max-width: 16rem; margin: 0; line-height: 1.5; }
.inbox-empty .spinning { margin-bottom: 0.25rem; color: var(--accent); }
.inbox-clear-filters { min-height: 2rem; margin-top: 0.375rem; border: 1px solid var(--hairline-strong); border-radius: 0.5rem; background: transparent; color: var(--fg); padding: 0 0.75rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.inbox-entry {
  display: grid;
  gap: 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--surface);
  padding: 0.75rem;
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--warning) 55%, transparent);
}
.inbox-entry.is-question { box-shadow: inset 2px 0 0 color-mix(in srgb, var(--accent) 55%, transparent); }
.inbox-entry.is-busy { border-color: color-mix(in srgb, var(--accent) 30%, var(--hairline)); }
.inbox-entry.is-active { border-color: color-mix(in srgb, var(--accent) 55%, var(--hairline)); background: color-mix(in srgb, var(--accent) 6%, var(--surface)); outline: none; }
.inbox-keyboard-hint { margin: 0; color: var(--fg-subtle); font-size: 0.625rem; letter-spacing: 0.01em; }
.inbox-entry-head { display: flex; min-width: 0; align-items: center; gap: 0.5rem; }
.inbox-kind-icon { display: grid; width: 1.75rem; height: 1.75rem; flex: none; place-items: center; border-radius: 0.5rem; background: color-mix(in srgb, var(--warning) 12%, transparent); color: var(--warning); }
.inbox-entry.is-question .inbox-kind-icon { background: color-mix(in srgb, var(--accent) 11%, transparent); color: var(--accent); }
.inbox-origin { display: grid; min-width: 0; flex: 1; gap: 0.1875rem; }
.inbox-machine { display: flex; min-width: 0; align-items: center; gap: 0.3125rem; color: var(--fg); font-size: 0.75rem; font-weight: 600; }
.inbox-machine span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.inbox-entry-meta { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.375rem; color: var(--fg-subtle); font-size: 0.625rem; }
.inbox-kind { border-radius: 999px; background: color-mix(in srgb, var(--warning) 11%, transparent); padding: 0.0625rem 0.375rem; color: var(--warning); font-weight: 600; }
.inbox-entry.is-question .inbox-kind { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); }
.inbox-time { display: inline-flex; min-width: 0; align-items: center; gap: 0.1875rem; }
.inbox-prompt { margin: 0; color: var(--fg); font-size: 0.8125rem; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.inbox-entry-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.inbox-open { display: inline-flex; min-height: 2rem; flex: none; align-items: center; gap: 0.25rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--accent); padding: 0 0.3125rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.inbox-open:hover { background: color-mix(in srgb, var(--accent) 9%, transparent); }
.inbox-answer-form { display: flex; min-width: 0; flex: 1 1 11rem; gap: 0.375rem; }
.inbox-answer-input { min-width: 0; flex: 1; height: 2.25rem; border: 1px solid var(--hairline-strong); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.75rem; outline: none; }
.inbox-answer-input:focus { border-color: color-mix(in srgb, var(--accent) 58%, var(--hairline-strong)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 10%, transparent); }
.inbox-answer-submit, .inbox-approve, .inbox-deny {
  display: inline-flex;
  min-height: 2rem;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 0.3125rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
}
.inbox-answer-submit, .inbox-approve { border-color: var(--accent); background: var(--accent); color: var(--on-accent); }
.inbox-deny { color: var(--danger); }
.inbox-permission-actions { display: flex; margin-left: auto; gap: 0.375rem; }
.inbox-offer-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.inbox-offer-failed { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-left: auto; }
.inbox-answer-submit:disabled, .inbox-approve:disabled, .inbox-deny:disabled, .inbox-open:disabled { opacity: 0.55; cursor: default; }
.inbox-entry-error { display: flex; margin: 0; align-items: flex-start; gap: 0.3125rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 9%, transparent); padding: 0.375rem 0.5rem; color: var(--danger); font-size: 0.6875rem; line-height: 1.45; }
.inbox-entry-error svg { margin-top: 0.0625rem; flex: none; }
.inbox-close:focus-visible, .inbox-filter:focus-visible, .inbox-search-clear:focus-visible, .inbox-clear-filters:focus-visible, .inbox-open:focus-visible, .inbox-answer-submit:focus-visible, .inbox-approve:focus-visible, .inbox-deny:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
@keyframes inbox-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes inbox-slide { from { transform: translateX(1.25rem); opacity: 0.4; } to { transform: none; opacity: 1; } }
@keyframes inbox-sheet-up { from { transform: translateY(1.5rem); opacity: 0.4; } to { transform: none; opacity: 1; } }
@media (max-width: 640px) {
  .inbox-layer { align-items: flex-end; }
  .inbox-drawer {
    width: 100%;
    height: auto;
    max-height: 90dvh;
    border-top: 1px solid var(--hairline-strong);
    border-left: 0;
    border-radius: 1rem 1rem 0 0;
    padding-bottom: env(safe-area-inset-bottom, 0);
    animation: inbox-sheet-up var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  }
  .inbox-grabber { display: block; width: 2.25rem; height: 0.25rem; margin: 0.5rem auto 0; border-radius: 999px; background: var(--hairline-strong); }
  .inbox-header { padding: 0.75rem 1rem 0.75rem; }
  .inbox-controls { padding: 0.625rem 1rem; }
  .inbox-search { min-height: 2.75rem; }
  .inbox-search-clear { width: 2.75rem; height: 2.75rem; margin-right: -0.5rem; }
  .inbox-filter { min-height: 2.75rem; padding: 0 0.6875rem; font-size: 0.75rem; }
  .inbox-body { padding: 0.75rem 1rem calc(1.25rem + env(safe-area-inset-bottom, 0)); }
  .inbox-close { width: 2.75rem; height: 2.75rem; }
  .inbox-open { min-height: 2.75rem; }
  .inbox-answer-form { flex-basis: 100%; }
  .inbox-answer-input { height: 2.75rem; font-size: 0.8125rem; }
  .inbox-answer-submit, .inbox-approve, .inbox-deny { min-height: 2.75rem; padding: 0 0.75rem; font-size: 0.75rem; }
  .inbox-permission-actions { margin-left: 0; flex: 1 1 100%; }
  .inbox-approve, .inbox-deny { flex: 1; }
  .inbox-clear-filters { min-height: 2.75rem; }
  .inbox-keyboard-hint { display: none; }
}
@media (pointer: coarse) {
  .inbox-keyboard-hint { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .inbox-layer, .inbox-drawer { animation: none; }
  .spinning { animation: none; }
}
</style>
