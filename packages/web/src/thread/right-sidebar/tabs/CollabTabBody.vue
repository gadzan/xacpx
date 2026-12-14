<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowDownRight, ArrowUpRight, Ban, LoaderCircle, RefreshCw, SendHorizontal } from "lucide-vue-next";
import type { Thread, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import { isPluginUnavailable } from "../../../lib/bot-group-api";

type Mode = "message" | "delegate" | "handoff" | "review";
type Direction = "inbound" | "outbound";
type RecordStatus = "sent" | "running" | "completed" | "failed" | "cancelled";

export interface CollabEnvelope {
  id: string;
  mode: "message" | "broadcast" | "delegate" | "handoff" | "review_request" | "review_verdict";
  sourceThreadId: string;
  sourceTitle: string;
  targetThreadId: string;
  targetTitle: string;
  status: RecordStatus;
  summary: string;
  replyText?: string;
  targetTurnId?: string;
  correlationId?: string;
  parentEnvelopeId?: string;
  round?: number;
  maxRounds?: number;
  verdict?: "request" | "approve" | "request_changes";
  createdAt: string;
}

export interface CollabReceiptSnapshot {
  provenIds: string[];
  unconfirmedIds: string[];
  total: number;
}

interface CollabRecord {
  id: string;
  mode: Mode;
  direction: Direction;
  peerThreadId: string;
  peerName?: string;
  status: RecordStatus;
  summary?: string;
  resultPreview?: string;
  targetTurnId?: string;
  createdAt?: string | number;
  envelopeMode: CollabEnvelope["mode"];
  correlationId?: string;
  parentEnvelopeId?: string;
  round?: number;
  maxRounds?: number;
}

/**
 * Shared collaboration workspace body. The drawer and the right-sidebar tab
 * both render this; only the surrounding chrome differs.
 *
 * Host contract (all three surfaces): `store`, `scope`, `tabId`, `active`,
 * `locale`, `state`; emits `patchState`, `openScope`, `titleChange`.
 * `showChrome` is an internal extra: the drawer already owns a header.
 */
const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  tabId: string;
  active: boolean;
  locale?: string;
  state?: Record<string, unknown>;
  showChrome?: boolean;
}>(), { showChrome: true });

const emit = defineEmits<{
  patchState: [patch: Record<string, unknown>];
  openScope: [scope: ThreadScope];
  titleChange: [title: string];
}>();

const { t } = useI18n();

const mode = ref<Mode>("message");
const MODES: Mode[] = ["message", "delegate", "handoff", "review"];
const targets = ref<Thread[]>([]);
const selectedIds = ref<Set<string>>(new Set());
const text = ref("");
const autoReturn = ref(true);
const attachCount = ref(5);
const busy = ref(false);
const error = ref("");
const notice = ref("");
const unavailable = ref(false);
const loading = ref(false);
const records = ref<CollabRecord[]>([]);
const cancellingId = ref("");
const verdictBusyId = ref("");
const verdictNotes = ref<Record<string, string>>({});
const partialFailure = ref<{ ids: string[]; unconfirmedIds: string[]; total: number; nextMessage?: boolean } | null>(null);

const PROVEN_UNDELIVERED_CODES = new Set([
  "not-found",
  "collab-self-target",
  "collab-loop",
  "collab-depth-exceeded",
  "invalid-collab",
  "invalid-review-round",
  "invalid-attachment",
]);
function isProvenUndelivered(reason: unknown): boolean {
  if (!(reason instanceof Error)) return false;
  const code = (reason as { code?: unknown }).code;
  return typeof code === "string" && PROVEN_UNDELIVERED_CODES.has(code);
}

let targetsEpoch = 0;
let recordsEpoch = 0;
let scopeEpoch = 0;
let disposed = false;

const botTargets = computed(() => targets.value.filter((thread) => thread.kind === "direct" || thread.kind === "group"));
const sessionTargets = computed(() => targets.value.filter((thread) => thread.kind === "session" || thread.kind === "topic"));
const canSubmit = computed(() => selectedIds.value.size > 0 && text.value.trim().length > 0 && !busy.value && !unavailable.value && Boolean(props.scope));
const runningCount = computed(() => records.value.filter((record) => record.status === "running" || record.status === "sent").length);
const lastReceipt = computed<CollabReceiptSnapshot | null>(() => {
  const raw = props.state?.lastReceipt;
  if (!raw || typeof raw !== "object") return null;
  const snapshot = raw as Partial<CollabReceiptSnapshot>;
  if (!Array.isArray(snapshot.provenIds) || !Array.isArray(snapshot.unconfirmedIds) || typeof snapshot.total !== "number") return null;
  return { provenIds: snapshot.provenIds, unconfirmedIds: snapshot.unconfirmedIds, total: snapshot.total };
});
function partialNameFor(id: string): string {
  return targetName(targets.value.find((thread) => thread.id === id) ?? ({ id } as Thread));
}
const partialNames = computed(() => (partialFailure.value?.ids ?? []).map(partialNameFor));
const unconfirmedNames = computed(() => (partialFailure.value?.unconfirmedIds ?? []).map(partialNameFor));
const lastReceiptProvenNames = computed(() => (lastReceipt.value?.provenIds ?? []).map(partialNameFor));
const lastReceiptUnconfirmedNames = computed(() => (lastReceipt.value?.unconfirmedIds ?? []).map(partialNameFor));

function emitReceipt(snapshot: CollabReceiptSnapshot | null): void {
  emit("patchState", { lastReceipt: snapshot });
}

function mergeFanOutFailure(
  peerThreadIds: string[],
  results: PromiseSettledResult<unknown>[],
  sent: { rawText: string; targets: string[] },
): void {
  const provenIds: string[] = [];
  const unconfirmedIds: string[] = [];
  peerThreadIds.forEach((id, index) => {
    const result = results[index];
    if (result?.status !== "rejected") return;
    (isProvenUndelivered(result.reason) ? provenIds : unconfirmedIds).push(id);
  });
  if (provenIds.length === 0 && unconfirmedIds.length === 0) {
    partialFailure.value = null;
    emitReceipt(null);
    if (text.value === sent.rawText) text.value = "";
    notice.value = t("collab.sent");
    return;
  }
  const startedNextMessage = text.value.trim() !== sent.rawText.trim()
    || selectedIds.value.size !== sent.targets.length
    || sent.targets.some((id) => !selectedIds.value.has(id));
  partialFailure.value = { ids: provenIds, unconfirmedIds, total: peerThreadIds.length, ...(startedNextMessage ? { nextMessage: true } : {}) };
  emitReceipt({ provenIds: [...provenIds], unconfirmedIds: [...unconfirmedIds], total: peerThreadIds.length });
  if (!startedNextMessage) selectedIds.value = new Set(provenIds);
  notice.value = "";
}

function modeLabel(value: Mode): string {
  return t(`collab.mode.${value}`);
}

function envelopeMode(value: CollabEnvelope["mode"]): Mode {
  if (value === "review_request" || value === "review_verdict") return "review";
  if (value === "broadcast") return "message";
  return value;
}

function toRecord(envelope: CollabEnvelope): CollabRecord {
  const threadId = props.scope?.threadId ?? "";
  const outbound = envelope.sourceThreadId === threadId;
  return {
    id: envelope.id,
    mode: envelopeMode(envelope.mode),
    direction: outbound ? "outbound" : "inbound",
    peerThreadId: outbound ? envelope.targetThreadId : envelope.sourceThreadId,
    peerName: outbound ? envelope.targetTitle : envelope.sourceTitle,
    status: envelope.status,
    summary: envelope.summary,
    resultPreview: envelope.replyText,
    targetTurnId: envelope.targetTurnId?.trim() ? envelope.targetTurnId : undefined,
    createdAt: envelope.createdAt,
    envelopeMode: envelope.mode,
    correlationId: envelope.correlationId,
    parentEnvelopeId: envelope.parentEnvelopeId,
    round: envelope.round,
    maxRounds: envelope.maxRounds,
  };
}

function targetName(thread: Thread): string {
  return thread.title?.trim() || thread.id;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function loadTargets(): Promise<void> {
  const scope = props.scope;
  if (!scope) return;
  const epoch = ++targetsEpoch;
  const instanceId = scope.instanceId;
  const kinds: ThreadKind[] = ["direct", "group", "session", "topic"];
  try {
    const pages = await Promise.all(kinds.map((kind) =>
      props.store.loadThreads({ instanceId, kind }).catch(() => null)));
    if (disposed || epoch !== targetsEpoch) return;
    const seen = new Set<string>();
    const next: Thread[] = [];
    for (const page of pages) {
      for (const thread of page?.items ?? []) {
        if (thread.id === scope.threadId || seen.has(thread.id)) continue;
        seen.add(thread.id);
        next.push(thread);
      }
    }
    targets.value = next;
    selectedIds.value = new Set([...selectedIds.value].filter((id) => seen.has(id)));
  } catch {
    if (!disposed && epoch === targetsEpoch) targets.value = [];
  }
}

async function loadRecords(): Promise<void> {
  const scope = props.scope;
  if (!scope) return;
  const epoch = ++recordsEpoch;
  loading.value = true;
  try {
    const result = await props.store.rpc<{ envelopes?: CollabEnvelope[] }>("plugin.collab.list", {
      instanceId: scope.instanceId,
      threadId: scope.threadId,
      direction: "all",
      limit: 30,
    }, { instanceId: scope.instanceId });
    if (disposed || epoch !== recordsEpoch) return;
    records.value = (result?.envelopes ?? []).map(toRecord);
  } catch (cause) {
    if (disposed || epoch !== recordsEpoch) return;
    records.value = [];
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
  } finally {
    if (!disposed && epoch === recordsEpoch) loading.value = false;
  }
}

async function loadAll(): Promise<void> {
  if (!props.scope) return;
  await Promise.all([loadTargets(), loadRecords()]);
}

function toggleTarget(id: string): void {
  const next = new Set(selectedIds.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selectedIds.value = next;
  error.value = "";
  if (partialFailure.value) {
    const ids = partialFailure.value.ids.filter((entry) => entry !== id);
    const unconfirmedIds = partialFailure.value.unconfirmedIds.filter((entry) => entry !== id);
    partialFailure.value = ids.length || unconfirmedIds.length ? { ...partialFailure.value, ids, unconfirmedIds } : null;
  }
}

function selectMode(next: Mode): void {
  mode.value = next;
  error.value = "";
  notice.value = "";
  partialFailure.value = null;
}

const modeTabRefs = ref<(HTMLElement | null)[]>([]);

function setModeTabRef(element: HTMLElement | null, index: number): void {
  modeTabRefs.value[index] = element;
}

function onModeKeydown(event: KeyboardEvent, index: number): void {
  const lastIndex = MODES.length - 1;
  let nextIndex: number | undefined;
  if (event.key === "ArrowRight") nextIndex = index === lastIndex ? 0 : index + 1;
  else if (event.key === "ArrowLeft") nextIndex = index === 0 ? lastIndex : index - 1;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = lastIndex;
  if (nextIndex === undefined) return;
  event.preventDefault();
  selectMode(MODES[nextIndex]!);
  modeTabRefs.value[nextIndex]?.focus();
}

function isReviewRequest(record: CollabRecord): boolean {
  if (record.direction !== "inbound" || record.envelopeMode !== "review_request") return false;
  if (record.status === "cancelled" || record.status === "failed") return false;
  return !records.value.some((entry) => entry.parentEnvelopeId === record.id && entry.envelopeMode === "review_verdict");
}

function isFinalReviewRound(record: CollabRecord): boolean {
  const round = record.round ?? 1;
  const maxRounds = record.maxRounds ?? 3;
  return round >= maxRounds;
}

async function submitVerdict(record: CollabRecord, verdict: "approve" | "request_changes"): Promise<void> {
  const scope = props.scope;
  if (!scope || !isReviewRequest(record) || verdictBusyId.value) return;
  const { instanceId, threadId } = scope;
  const epoch = scopeEpoch;
  const note = (verdictNotes.value[record.id] ?? "").trim();
  const maxRounds = record.maxRounds ?? 3;
  const nextRound = Math.min((record.round ?? 1) + 1, maxRounds);
  const prompt = note || (verdict === "approve" ? t("collab.review.approvePrompt") : t("collab.review.requestChangesPrompt"));
  verdictBusyId.value = record.id;
  error.value = "";
  notice.value = "";
  try {
    await props.store.rpc("plugin.collab.reviewLoop", {
      instanceId,
      sourceThreadId: threadId,
      targetThreadId: record.peerThreadId,
      prompt,
      round: nextRound,
      maxRounds,
      verdict,
      correlationId: record.correlationId,
      parentEnvelopeId: record.id,
    }, { instanceId });
    if (disposed || epoch !== scopeEpoch) return;
    const nextNotes = { ...verdictNotes.value };
    delete nextNotes[record.id];
    verdictNotes.value = nextNotes;
    notice.value = t("collab.review.sent");
  } catch (cause) {
    if (disposed || epoch !== scopeEpoch) return;
    verdictBusyId.value = "";
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
    return;
  }
  if (disposed || epoch !== scopeEpoch) return;
  verdictBusyId.value = "";
  await loadRecords();
}

async function submit(): Promise<void> {
  const scope = props.scope;
  if (!canSubmit.value || !scope) return;
  const { instanceId, threadId } = scope;
  const epoch = scopeEpoch;
  busy.value = true;
  error.value = "";
  notice.value = "";
  emitReceipt(null);
  const peerThreadIds = [...selectedIds.value];
  const rawText = text.value;
  const content = rawText.trim();
  try {
    if (mode.value === "message") {
      await props.store.rpc("plugin.collab.send", {
        instanceId,
        sourceThreadId: threadId,
        targetThreadIds: peerThreadIds,
        text: content,
        mode: peerThreadIds.length > 1 ? "broadcast" : "message",
      }, { instanceId });
      if (disposed || epoch !== scopeEpoch) return;
      partialFailure.value = null;
      if (text.value === rawText) text.value = "";
      notice.value = t("collab.sent");
    } else {
      const sendToPeer = (targetThreadId: string) => {
        if (mode.value === "delegate") {
          return props.store.rpc("plugin.collab.delegate", {
            instanceId,
            sourceThreadId: threadId,
            targetThreadId,
            task: content,
            autoReturn: autoReturn.value,
          }, { instanceId });
        }
        if (mode.value === "handoff") {
          return props.store.rpc("plugin.collab.handoff", {
            instanceId,
            sourceThreadId: threadId,
            targetThreadId,
            summary: content,
            includeRecentMessages: Math.min(20, Math.max(0, Math.floor(attachCount.value) || 0)),
          }, { instanceId });
        }
        return props.store.rpc("plugin.collab.reviewLoop", {
          instanceId,
          sourceThreadId: threadId,
          targetThreadId,
          prompt: content,
        }, { instanceId });
      };
      const results = await Promise.allSettled(peerThreadIds.map(sendToPeer));
      if (disposed || epoch !== scopeEpoch) return;
      mergeFanOutFailure(peerThreadIds, results, { rawText, targets: peerThreadIds });
    }
  } catch (cause) {
    if (disposed || epoch !== scopeEpoch) return;
    busy.value = false;
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
    return;
  }
  if (disposed || epoch !== scopeEpoch) return;
  busy.value = false;
  await loadRecords();
}

async function cancel(record: CollabRecord): Promise<void> {
  const scope = props.scope;
  if (!scope || cancellingId.value) return;
  const epoch = scopeEpoch;
  cancellingId.value = record.id;
  error.value = "";
  try {
    await props.store.rpc("plugin.collab.cancel", {
      instanceId: scope.instanceId,
      envelopeId: record.id,
    }, { instanceId: scope.instanceId });
  } catch (cause) {
    if (disposed || epoch !== scopeEpoch) return;
    cancellingId.value = "";
    if (isPluginUnavailable(cause)) unavailable.value = true;
    else error.value = errorMessage(cause);
    return;
  }
  if (disposed || epoch !== scopeEpoch) return;
  cancellingId.value = "";
  await loadRecords();
}

function openPeer(record: CollabRecord): void {
  const scope = props.scope;
  if (!scope) return;
  emit("openScope", { instanceId: scope.instanceId, threadId: record.peerThreadId });
}

function statusLabel(status: RecordStatus): string {
  return t(`collab.status.${status}`);
}

function isUnconfirmedRecord(record: CollabRecord): boolean {
  return record.status === "failed" && !record.targetTurnId;
}

function recordTime(value: CollabRecord["createdAt"]): string {
  if (value === undefined) return "";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(props.locale) : "";
}

function scopeKeyOf(scope: ThreadScope | null): string {
  return scope ? `${scope.instanceId}::${scope.threadId}` : "";
}

/** Draft + receipt persistence. The host owns the store; this body only
 *  reports what changed, so a tab can be closed and reopened with the same
 *  compose state (and a drawer can mirror the returned-round receipt).
 *  A draft is scoped to its conversation: switching threads must never
 *  carry one conversation's recipients or text into another. */
watch([mode, text, autoReturn, attachCount, () => [...selectedIds.value].join(",")], () => {
  emit("patchState", {
    draft: {
      scopeKey: scopeKeyOf(props.scope),
      mode: mode.value,
      text: text.value,
      selectedIds: [...selectedIds.value],
      autoReturn: autoReturn.value,
      attachCount: attachCount.value,
    },
  });
});
watch(runningCount, (count) => emit("patchState", { runningCount: count }), { immediate: true });
watch(loading, (value) => emit("patchState", { loading: value }), { immediate: true });

function hydrateDraft(): void {
  const raw = props.state?.draft;
  if (!raw || typeof raw !== "object") return;
  const draft = raw as { scopeKey?: unknown; mode?: unknown; text?: unknown; selectedIds?: unknown; autoReturn?: unknown; attachCount?: unknown };
  // Only the same conversation's own draft may be restored.
  if (draft.scopeKey !== scopeKeyOf(props.scope)) return;
  if (typeof draft.mode === "string" && MODES.includes(draft.mode as Mode)) mode.value = draft.mode as Mode;
  if (typeof draft.text === "string") text.value = draft.text;
  if (Array.isArray(draft.selectedIds)) selectedIds.value = new Set(draft.selectedIds.filter((id): id is string => typeof id === "string"));
  if (typeof draft.autoReturn === "boolean") autoReturn.value = draft.autoReturn;
  if (typeof draft.attachCount === "number" && Number.isFinite(draft.attachCount)) attachCount.value = draft.attachCount;
}

function resetForScope(): void {
  records.value = [];
  targets.value = [];
  busy.value = false;
  verdictBusyId.value = "";
  cancellingId.value = "";
  error.value = "";
  notice.value = "";
  partialFailure.value = null;
  unavailable.value = false;
  // Fresh conversation: empty compose unless this very conversation has
  // its own stored draft.
  mode.value = "message";
  text.value = "";
  autoReturn.value = true;
  attachCount.value = 5;
  selectedIds.value = new Set();
  hydrateDraft();
}

watch(() => [props.scope?.instanceId, props.scope?.threadId, props.tabId], () => {
  scopeEpoch += 1;
  resetForScope();
  if (props.active && props.scope) void loadAll();
}, { immediate: true });

watch(() => props.active, (active) => {
  if (active && props.scope && !records.value.length && !unavailable.value) void loadAll();
});

onBeforeUnmount(() => {
  disposed = true;
  targetsEpoch += 1;
  recordsEpoch += 1;
  scopeEpoch += 1;
});

defineExpose({ refresh: loadAll });
</script>

<template>
  <div class="collab-tab-body thin-scroll" data-test="collab-tab-body" :data-tab-id="tabId">
    <header v-if="showChrome" class="collab-tab-head">
      <div class="collab-heading">
        <h2>{{ t("collab.title") }}</h2>
        <span v-if="runningCount" class="collab-running-count" data-test="collab-running-count">
          {{ runningCount }} {{ t("collab.runningCount") }}
        </span>
      </div>
      <button
        type="button"
        class="collab-icon-button"
        data-test="collab-tab-refresh"
        :aria-label="t('common.retry')"
        :title="t('common.retry')"
        :disabled="loading || !scope"
        @click="loadAll"
      >
        <RefreshCw :size="15" :class="{ spinning: loading }" aria-hidden="true" />
      </button>
    </header>

    <p v-if="!scope" class="collab-unavailable" data-test="collab-tab-unavailable" role="status">
      {{ t("collab.unavailable") }}
    </p>
    <p v-else-if="unavailable" class="collab-unavailable" data-test="collab-hub-unavailable" role="status">
      {{ t("collab.unavailable") }}
    </p>

    <template v-else>
      <section class="collab-compose" data-test="collab-hub-compose" :aria-label="t('collab.compose')">
        <div class="collab-mode-tabs" role="tablist" :aria-label="t('collab.modeLabel')">
          <button
            v-for="(value, index) in MODES"
            :key="value"
            :ref="(element) => setModeTabRef(element as HTMLElement | null, index)"
            type="button"
            role="tab"
            class="collab-mode-tab"
            :class="{ 'is-active': mode === value }"
            :aria-selected="mode === value"
            :tabindex="mode === value ? 0 : -1"
            :data-test="`collab-mode-${value}`"
            @click="selectMode(value)"
            @keydown="onModeKeydown($event, index)"
          >
            {{ modeLabel(value) }}
          </button>
        </div>

        <fieldset class="collab-targets">
          <legend>{{ t("collab.targets") }}</legend>
          <div v-if="botTargets.length" class="collab-target-group">
            <h3>{{ t("collab.partners") }}</h3>
            <label v-for="thread in botTargets" :key="thread.id" class="collab-target">
              <input
                type="checkbox"
                :checked="selectedIds.has(thread.id)"
                :data-test="`collab-target-${thread.id}`"
                @change="toggleTarget(thread.id)"
              >
              <span class="collab-target-name">{{ targetName(thread) }}</span>
              <span v-if="thread.kind === 'group'" class="collab-target-kind">{{ t("collab.group") }}</span>
            </label>
          </div>
          <div v-if="sessionTargets.length" class="collab-target-group">
            <h3>{{ t("collab.sessions") }}</h3>
            <label v-for="thread in sessionTargets" :key="thread.id" class="collab-target">
              <input
                type="checkbox"
                :checked="selectedIds.has(thread.id)"
                :data-test="`collab-target-${thread.id}`"
                @change="toggleTarget(thread.id)"
              >
              <span class="collab-target-name">{{ targetName(thread) }}</span>
              <span v-if="thread.kind === 'topic'" class="collab-target-kind">{{ t("collab.topic") }}</span>
            </label>
          </div>
          <p v-if="!targets.length" class="collab-empty">{{ t("collab.noTargets") }}</p>
        </fieldset>

        <label class="collab-field">
          <span>{{ t("collab.message") }}</span>
          <textarea
            v-model="text"
            data-test="collab-hub-text"
            rows="3"
            :placeholder="t(`collab.placeholder.${mode}`)"
          />
        </label>

        <label v-if="mode === 'delegate'" class="collab-check">
          <input v-model="autoReturn" type="checkbox" data-test="collab-auto-return">
          <span>{{ t("collab.autoReturn") }}</span>
        </label>
        <label v-if="mode === 'handoff'" class="collab-field collab-field-inline">
          <span>{{ t("collab.attachMessages") }}</span>
          <input
            v-model.number="attachCount"
            type="number"
            min="0"
            max="20"
            step="1"
            data-test="collab-attach-count"
          >
        </label>

        <div class="collab-compose-actions">
          <button
            type="button"
            class="collab-send"
            data-test="collab-hub-send"
            :disabled="!canSubmit"
            @click="submit"
          >
            <LoaderCircle v-if="busy" :size="15" class="spinning" aria-hidden="true" />
            <SendHorizontal v-else :size="15" aria-hidden="true" />
            {{ busy ? t("common.saving") : t("collab.send") }}
          </button>
        </div>
      </section>

      <p v-if="error" class="collab-error" role="alert" data-test="collab-hub-error">{{ error }}</p>
      <div v-if="partialFailure" class="collab-partial" data-test="collab-hub-partial" role="status">
        <p v-if="partialFailure.ids.length + partialFailure.unconfirmedIds.length >= partialFailure.total" class="collab-partial-summary">{{ t("collab.partialAll", { total: partialFailure.total }) }}</p>
        <p v-else class="collab-partial-summary">{{ t("collab.partialFailure", { count: partialFailure.ids.length + partialFailure.unconfirmedIds.length, total: partialFailure.total, sent: partialFailure.total - partialFailure.ids.length - partialFailure.unconfirmedIds.length }) }}</p>
        <p v-if="partialFailure.ids.length" class="collab-partial-names">{{ t("collab.partialTargets") }} {{ partialNames.join("、") }}</p>
        <p v-if="partialFailure.unconfirmedIds.length" class="collab-partial-names">{{ t("collab.partialUnconfirmed") }} {{ unconfirmedNames.join("、") }}</p>
        <p v-if="partialFailure.nextMessage" class="collab-partial-hint" data-test="collab-hub-sent-hint">{{ t("collab.partialSentHint") }}</p>
        <p v-else-if="partialFailure.ids.length" class="collab-partial-hint">{{ t("collab.partialRetryHint") }}</p>
        <p v-if="partialFailure.unconfirmedIds.length" class="collab-partial-hint">{{ t("collab.partialUnconfirmedHint") }}</p>
      </div>
      <p v-if="notice" class="collab-notice" role="status" data-test="collab-hub-notice">{{ notice }}</p>

      <section class="collab-records" data-test="collab-hub-records" :aria-label="t('collab.records')">
        <h3>{{ t("collab.records") }}</h3>
        <div v-if="!partialFailure && !busy && lastReceipt" class="collab-partial" data-test="collab-hub-last-receipt" role="status">
          <p v-if="lastReceipt.provenIds.length + lastReceipt.unconfirmedIds.length >= lastReceipt.total" class="collab-partial-summary">{{ t("collab.partialAll", { total: lastReceipt.total }) }}</p>
          <p v-else class="collab-partial-summary">{{ t("collab.partialFailure", { count: lastReceipt.provenIds.length + lastReceipt.unconfirmedIds.length, total: lastReceipt.total, sent: lastReceipt.total - lastReceipt.provenIds.length - lastReceipt.unconfirmedIds.length }) }}</p>
          <p v-if="lastReceipt.provenIds.length" class="collab-partial-names">{{ t("collab.partialTargets") }} {{ lastReceiptProvenNames.join("、") }}</p>
          <p v-if="lastReceipt.unconfirmedIds.length" class="collab-partial-names">{{ t("collab.partialUnconfirmed") }} {{ lastReceiptUnconfirmedNames.join("、") }}</p>
        </div>
        <p v-if="loading && !records.length" class="collab-empty" data-test="collab-hub-loading">{{ t("common.loading") }}</p>
        <p v-else-if="!records.length" class="collab-empty" data-test="collab-hub-empty">{{ t("collab.noRecords") }}</p>
        <ul v-else class="collab-record-list">
          <li v-for="record in records" :key="record.id" class="collab-record" :data-test="`collab-record-${record.id}`">
            <div class="collab-record-head">
              <span class="collab-direction" :class="`is-${record.direction}`" :title="record.direction === 'inbound' ? t('collab.inbound') : t('collab.outbound')">
                <ArrowDownRight v-if="record.direction === 'inbound'" :size="13" aria-hidden="true" />
                <ArrowUpRight v-else :size="13" aria-hidden="true" />
                {{ record.direction === "inbound" ? t("collab.inbound") : t("collab.outbound") }}
              </span>
              <span class="collab-mode-tag">{{ modeLabel(record.mode) }}</span>
              <span class="collab-status" :class="isUnconfirmedRecord(record) ? 'is-cancelled' : `is-${record.status}`" data-test="collab-record-status">{{ isUnconfirmedRecord(record) ? t("collab.recordUnconfirmed") : statusLabel(record.status) }}</span>
              <time v-if="recordTime(record.createdAt)" class="collab-record-time">{{ recordTime(record.createdAt) }}</time>
            </div>
            <button
              type="button"
              class="collab-peer"
              data-test="collab-record-peer"
              @click="openPeer(record)"
            >
              {{ record.peerName || record.peerThreadId }}
            </button>
            <p v-if="record.summary" class="collab-record-summary">{{ record.summary }}</p>
            <p v-if="record.resultPreview" class="collab-record-result">{{ record.resultPreview }}</p>
            <p v-if="isUnconfirmedRecord(record) && record.direction === 'outbound'" class="collab-record-result" data-test="collab-record-unconfirmed-hint">{{ t("collab.recordUnconfirmedHint") }}</p>
            <div v-if="isReviewRequest(record)" class="collab-review-actions" data-test="collab-review-actions">
              <p v-if="isFinalReviewRound(record)" class="collab-review-final" data-test="collab-review-final">{{ t("collab.review.finalRound") }}</p>
              <label class="collab-review-note">
                <span class="collab-review-note-label">{{ t("collab.review.note") }}</span>
                <input
                  v-model="verdictNotes[record.id]"
                  type="text"
                  class="collab-review-note-input"
                  :data-test="`collab-record-note-${record.id}`"
                  :placeholder="t('collab.review.notePlaceholder')"
                  :disabled="verdictBusyId === record.id"
                >
              </label>
              <div class="collab-review-buttons">
                <button
                  type="button"
                  class="collab-review-approve"
                  :data-test="`collab-record-approve-${record.id}`"
                  :disabled="verdictBusyId === record.id"
                  @click="submitVerdict(record, 'approve')"
                >
                  <LoaderCircle v-if="verdictBusyId === record.id" :size="13" class="spinning" aria-hidden="true" />
                  {{ t("collab.review.approve") }}
                </button>
                <button
                  type="button"
                  class="collab-review-changes"
                  :data-test="`collab-record-request-changes-${record.id}`"
                  :disabled="verdictBusyId === record.id"
                  @click="submitVerdict(record, 'request_changes')"
                >
                  {{ t("collab.review.requestChanges") }}
                </button>
              </div>
            </div>
            <button
              v-if="record.status === 'running' || record.status === 'sent'"
              type="button"
              class="collab-cancel"
              data-test="collab-record-cancel"
              :disabled="cancellingId === record.id"
              @click="cancel(record)"
            >
              <Ban :size="13" aria-hidden="true" />{{ t("collab.cancel") }}
            </button>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.collab-tab-body {
  display: grid;
  min-height: 0;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 0.75rem;
  padding: 0.75rem;
}
.collab-tab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 2rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--hairline);
}
.collab-heading { display: flex; align-items: baseline; gap: 0.5rem; min-width: 0; }
.collab-heading h2 { margin: 0; font-size: 0.875rem; font-weight: 650; }
.collab-running-count {
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  padding: 0.125rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.collab-icon-button {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  flex: none;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.collab-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.collab-icon-button:active:not(:disabled) { transform: scale(0.94); }
.collab-icon-button:disabled { opacity: 0.45; cursor: default; }
.collab-unavailable {
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--fill-track);
  padding: 0.75rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.45;
}
.collab-compose {
  display: grid;
  min-width: 0;
  gap: 0.625rem;
  border: 1px solid var(--hairline);
  border-radius: 0.875rem;
  background: var(--surface);
  padding: 0.625rem;
}
.collab-mode-tabs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.25rem;
  border-radius: 999px;
  background: var(--fill-track);
  padding: 0.25rem;
}
.collab-mode-tab {
  min-height: 1.875rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.collab-mode-tab:hover { color: var(--fg); }
.collab-mode-tab.is-active { background: var(--raised); color: var(--fg); box-shadow: var(--shadow-pop); }
.collab-mode-tab:active { transform: scale(0.97); }
.collab-targets { border: 0; margin: 0; padding: 0; display: grid; min-width: 0; gap: 0.375rem; }
.collab-targets legend { font-size: 0.6875rem; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; color: var(--fg-muted); padding: 0; }
.collab-target-group { min-width: 0; }
.collab-target-group h3 { margin: 0.25rem 0 0.375rem; font-size: 0.6875rem; font-weight: 650; color: var(--fg-muted); }
.collab-target {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  min-height: 2rem;
  border-radius: 0.5rem;
  padding: 0.125rem 0.375rem;
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear;
}
.collab-target:hover { background: var(--fill-hover); }
.collab-target input { accent-color: var(--accent); }
.collab-target-name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; }
.collab-target-kind {
  flex: none;
  border-radius: 999px;
  background: var(--fill-track);
  padding: 0.0625rem 0.4375rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.collab-field { display: grid; min-width: 0; gap: 0.375rem; font-size: 0.75rem; font-weight: 600; color: var(--fg-muted); }
.collab-field textarea,
.collab-field input[type="number"] {
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0.4375rem 0.5625rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
  resize: vertical;
}
.collab-field textarea:focus,
.collab-field input[type="number"]:focus { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
.collab-field-inline { grid-template-columns: minmax(0, 1fr) 5rem; align-items: end; }
.collab-check { display: flex; align-items: center; gap: 0.5rem; font-size: 0.75rem; cursor: pointer; }
.collab-check input { accent-color: var(--accent); }
.collab-compose-actions { display: flex; justify-content: flex-end; }
.collab-send {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2.125rem;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 0.8125rem;
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 650;
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.collab-send:hover:not(:disabled) { background: var(--c-accent-hover); }
.collab-send:active:not(:disabled) { transform: scale(0.97); }
.collab-send:disabled { opacity: 0.45; cursor: default; }
.collab-error {
  margin: 0;
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
  padding: 0.5rem 0.625rem;
  font-size: 0.8125rem;
}
.collab-notice {
  margin: 0;
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  padding: 0.5rem 0.625rem;
  font-size: 0.8125rem;
}
.collab-partial {
  display: grid;
  gap: 0.25rem;
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--fg);
  padding: 0.5rem 0.625rem;
  font-size: 0.8125rem;
  line-height: 1.45;
}
.collab-partial p { margin: 0; }
.collab-partial-names { font-weight: 650; overflow-wrap: anywhere; }
.collab-partial-hint { color: var(--fg-muted); font-size: 0.75rem; }
.collab-empty { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; }
.collab-records h3 { margin: 0 0 0.5rem; font-size: 0.8125rem; font-weight: 650; }
.collab-record-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5rem; }
.collab-record {
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--surface);
  padding: 0.5rem 0.625rem;
  display: grid;
  gap: 0.3125rem;
}
.collab-record-head { display: flex; align-items: center; flex-wrap: wrap; gap: 0.375rem; }
.collab-direction {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  border-radius: 999px;
  background: var(--fill-track);
  padding: 0.125rem 0.4375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 650;
}
.collab-direction.is-inbound { color: var(--accent); }
.collab-mode-tag {
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--accent);
  padding: 0.125rem 0.4375rem;
  font-size: 0.6875rem;
  font-weight: 650;
}
.collab-status {
  border-radius: 999px;
  background: var(--fill-track);
  padding: 0.125rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 650;
}
.collab-status.is-running { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); }
.collab-status.is-completed { background: color-mix(in srgb, var(--success, #2f855a) 14%, transparent); color: var(--success, #2f855a); }
.collab-status.is-failed { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.collab-status.is-cancelled { color: var(--fg-muted); }
.collab-record-time { margin-left: auto; color: var(--fg-muted); font-size: 0.6875rem; font-variant-numeric: tabular-nums; }
.collab-peer {
  justify-self: start;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 0;
  background: transparent;
  padding: 0;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 650;
  cursor: pointer;
  text-align: left;
  transition: color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.collab-peer:hover { color: var(--accent); }
.collab-peer:active { transform: scale(0.98); }
.collab-record-summary { margin: 0; font-size: 0.8125rem; line-height: 1.45; overflow-wrap: anywhere; }
.collab-record-result { margin: 0; font-size: 0.8125rem; color: var(--fg-muted); line-height: 1.45; overflow-wrap: anywhere; }
.collab-review-actions {
  display: grid;
  min-width: 0;
  gap: 0.5rem;
  border-top: 1px solid var(--hairline);
  padding-top: 0.625rem;
}
.collab-review-final { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.collab-review-note { display: grid; min-width: 0; gap: 0.25rem; }
.collab-review-note-label { color: var(--fg-muted); font-size: 0.6875rem; font-weight: 650; }
.collab-review-note-input {
  min-width: 0;
  border: 1px solid var(--hairline);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0.4375rem 0.5625rem;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
}
.collab-review-note-input:focus { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
.collab-review-buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.collab-review-approve,
.collab-review-changes {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.875rem;
  border-radius: 999px;
  padding: 0 0.6875rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 650;
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.collab-review-approve { border: 0; background: var(--accent); color: var(--on-accent); }
.collab-review-approve:hover:not(:disabled) { background: var(--c-accent-hover); }
.collab-review-changes { border: 1px solid var(--hairline-strong); background: transparent; color: var(--fg); }
.collab-review-changes:hover:not(:disabled) { background: var(--fill-hover); }
.collab-review-approve:active:not(:disabled),
.collab-review-changes:active:not(:disabled) { transform: scale(0.97); }
.collab-review-approve:disabled,
.collab-review-changes:disabled { opacity: 0.5; cursor: default; }
.collab-cancel {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 1.875rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--danger);
  padding: 0 0.5625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.collab-cancel:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 10%, transparent); }
.collab-cancel:active:not(:disabled) { transform: scale(0.97); }
.collab-cancel:disabled { opacity: 0.5; cursor: default; }
.spinning { animation: collab-spin 900ms linear infinite; }
@keyframes collab-spin { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  .collab-icon-button, .collab-send, .collab-cancel { min-height: 2.75rem; min-width: 2.75rem; }
  .collab-review-approve, .collab-review-changes { min-height: 2.75rem; }
}
@media (pointer: coarse) {
  .collab-mode-tab { min-height: 44px; }
  .collab-target { min-height: 44px; }
  .collab-review-approve, .collab-review-changes, .collab-cancel { min-height: 44px; }
  .collab-icon-button { min-width: 44px; min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .collab-icon-button,
  .collab-mode-tab,
  .collab-send,
  .collab-peer,
  .collab-cancel,
  .collab-review-approve,
  .collab-review-changes,
  .collab-target {
    transition: none;
  }
  .collab-icon-button:active:not(:disabled),
  .collab-mode-tab:active,
  .collab-send:active:not(:disabled),
  .collab-peer:active,
  .collab-review-approve:active:not(:disabled),
  .collab-review-changes:active:not(:disabled),
  .collab-cancel:active:not(:disabled) {
    transform: none;
  }
}
</style>
