<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ArrowDown, ArrowUp, Clock3, Combine, Pause, Pencil, Play, X } from "lucide-vue-next";
import type { ThreadEvent, WorkItem } from "@ganglion/xacpx-relay-protocol";

const props = withDefaults(defineProps<{
  items: readonly WorkItem[];
  events?: readonly ThreadEvent[];
  members?: ReadonlyArray<{ id: string; name?: string }>;
  locale?: "en" | "zh";
  editingId?: string | null;
  allowEdit?: boolean;
  allowMove?: boolean;
  paused?: boolean;
  allowPause?: boolean;
  pausePending?: boolean;
  allowMerge?: boolean;
  clearPending?: boolean;
}>(), {
  events: () => [],
  members: () => [],
  locale: "en",
  editingId: null,
  allowEdit: false,
  allowMove: false,
  paused: false,
  allowPause: false,
  pausePending: false,
  allowMerge: false,
  clearPending: false,
});

const emit = defineEmits<{
  cancel: [queueItemId: string];
  edit: [payload: { queueItemId: string; turnId: string; text: string; hasAttachments: boolean }];
  move: [payload: { queueItemId: string; targetIndex: number }];
  togglePause: [paused: boolean];
  merge: [queueItemIds: string[]];
  clearAll: [queueItemIds: string[]];
}>();

const labels = computed(() => props.locale === "zh"
  ? {
    heading: (count: number) => `${count} 条消息排队中`,
    queued: "排队",
    blocked: "等待依赖",
    running: "正在执行",
    editing: "编辑中",
    edit: "编辑排队消息",
    moveUp: "上移排队消息",
    moveDown: "下移排队消息",
    mergeWithPrevious: "与上一条排队消息合并",
    pauseQueue: "暂停队列",
    resumeQueue: "继续发送",
    queuePaused: "队列已暂停",
    clearAll: "清空",
    clearAllConfirm: (count: number) => `确认清空 (${count})`,
    clearAllCancel: "取消",
    clearing: "清空中…",
    cancel: "取消排队消息",
    position: (index: number) => `排队位置 ${index}`,
    fallback: "排队消息",
  }
  : {
    heading: (count: number) => `${count} queued ${count === 1 ? "message" : "messages"}`,
    queued: "Queued",
    blocked: "Blocked",
    running: "Running",
    editing: "Editing",
    edit: "Edit queued message",
    moveUp: "Move queued message up",
    moveDown: "Move queued message down",
    mergeWithPrevious: "Merge with previous queued message",
    pauseQueue: "Pause queue",
    resumeQueue: "Resume",
    queuePaused: "Queue paused",
    clearAll: "Clear all",
    clearAllConfirm: (count: number) => `Confirm clear (${count})`,
    clearAllCancel: "Cancel",
    clearing: "Clearing…",
    cancel: "Cancel queued message",
    position: (index: number) => `Queued position ${index}`,
    fallback: "Queued message",
  });

function eventPayload(event: ThreadEvent): Record<string, unknown> {
  return event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
    ? (event.payload as Record<string, unknown>)
    : {};
}

function isSchedulerEvent(event: ThreadEvent, payload: Record<string, unknown>): boolean {
  if ((event as { actor?: unknown }).actor === "scheduler") return true;
  const metadata = payload.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const source = (metadata as Record<string, unknown>).source;
    if (source === "scheduler") return true;
  }
  return false;
}

function isHumanMessageEvent(event: ThreadEvent, payload: Record<string, unknown>): boolean {
  if (event.kind !== "message") return false;
  if (isSchedulerEvent(event, payload)) return false;
  if (payload.own === true || payload.role === "user" || (event as { actor?: unknown }).actor === "human") return true;
  if (event.memberId !== undefined || payload.memberId !== undefined || payload.speaker !== undefined || payload.author !== undefined) return false;
  const role = typeof payload.role === "string" ? payload.role : "";
  return !["assistant", "agent", "bot", "system"].includes(role);
}

function isRevisedMessageEvent(event: ThreadEvent, payload: Record<string, unknown>): boolean {
  return (event.kind === "lifecycle" && payload.action === "message.revised")
    || (event.kind as string) === "message.revised";
}

function payloadHasAttachments(payload: Record<string, unknown>): boolean {
  const direct = payload.attachments;
  if (Array.isArray(direct) && direct.length > 0) return true;
  const metadata = payload.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const nested = (metadata as Record<string, unknown>).attachments;
    if (Array.isArray(nested) && nested.length > 0) return true;
  }
  return false;
}

const turnTextState = computed(() => {
  const raw = new Map<string, string>();
  const preview = new Map<string, string>();
  const editable = new Set<string>();
  const hasAttachments = new Set<string>();
  for (const item of props.items) {
    if (preview.has(item.turnId)) continue;
    let scheduler = false;
    let hasHumanBase = false;
    let latestRevised: string | undefined;
    let latestBase: string | undefined;
    let fallbackText: string | undefined;
    for (let index = props.events.length - 1; index >= 0; index -= 1) {
      const event = props.events[index]!;
      if (event.turnId !== item.turnId) continue;
      const payload = eventPayload(event);
      if (isSchedulerEvent(event, payload)) scheduler = true;
      // Only the originating message event carries attachments; later
      // lifecycle payloads reference other turns and must not taint this one.
      if (event.kind === "message" && payloadHasAttachments(payload)) hasAttachments.add(item.turnId);
      const text = payload.text;
      if (typeof text !== "string" || !text.trim()) continue;
      if (fallbackText === undefined) fallbackText = text;
      if (latestRevised === undefined && isRevisedMessageEvent(event, payload)) {
        latestRevised = text;
      } else if (latestBase === undefined && isHumanMessageEvent(event, payload)) {
        hasHumanBase = true;
        latestBase = text;
      }
    }
    const chosen = latestRevised ?? latestBase ?? fallbackText;
    if (chosen !== undefined) {
      raw.set(item.turnId, chosen);
      preview.set(item.turnId, chosen.trim().replace(/\s+/g, " "));
    }
    if (!scheduler && (hasHumanBase || latestRevised !== undefined)) {
      editable.add(item.turnId);
    }
  }
  return { raw, preview, editable, hasAttachments };
});

const queuedOrder = computed(() => {
  const map = new Map<string, number>();
  let position = 0;
  for (const item of props.items) {
    if (item.state !== "running") map.set(item.id, ++position);
  }
  return map;
});

const pendingCount = computed(() => props.items.filter((item) => item.state !== "running").length);
// Release the in-flight mark as soon as the parent applies the new order,
// so a second click lands immediately; the 1.2s timer stays as fallback.
watch(() => props.items, () => {
  if (movingId.value) {
    const pending = moveTimers.get(movingId.value);
    if (pending) clearTimeout(pending);
    moveTimers.delete(movingId.value);
    movingId.value = "";
  }
  if (mergingId.value) {
    const pending = mergeTimers.get(mergingId.value);
    if (pending) clearTimeout(pending);
    mergeTimers.delete(mergingId.value);
    mergingId.value = "";
  }
});
// Movable items are exactly the queued first-round ones; running/blocked
// and roundtable (round > 1) rows never enter the target-index arithmetic
// (the server rejects round > 1 moves with conflict).
const movableItems = computed(() => props.items.filter((item) => item.state === "queued" && item.kind !== "roundtable"));
function movableIndex(id: string): number {
  return movableItems.value.findIndex((item) => item.id === id);
}
function canMove(item: WorkItem, direction: "up" | "down"): boolean {
  if (!props.allowMove || item.state !== "queued" || item.kind === "roundtable" || movableItems.value.length < 2) return false;
  if (isCancelling(item.id) || movingId.value || mergingId.value) return false;
  if (props.editingId === item.id) return false;
  const index = movableIndex(item.id);
  if (index < 0) return false;
  return direction === "up" ? index > 0 : index < movableItems.value.length - 1;
}
function moveItem(item: WorkItem, direction: "up" | "down"): void {
  if (!canMove(item, direction)) return;
  const index = movableIndex(item.id);
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  movingId.value = item.id;
  emit("move", { queueItemId: item.id, targetIndex });
  const timer = setTimeout(() => {
    if (movingId.value === item.id) movingId.value = "";
    moveTimers.delete(item.id);
  }, 1200);
  moveTimers.set(item.id, timer);
}
const memberNames = computed(() => {
  const names = new Map<string, string>();
  for (const member of props.members) {
    const name = member.name?.trim();
    if (name) names.set(member.id, name);
  }
  return names;
});

const cancelling = ref<string[]>([]);
const movingId = ref("");
const mergingId = ref("");
const cancelTimers = new Map<string, ReturnType<typeof setTimeout>>();
const moveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const mergeTimers = new Map<string, ReturnType<typeof setTimeout>>();

function stateLabel(item: WorkItem): string {
  if (item.state === "blocked") return labels.value.blocked;
  if (item.state === "running") return labels.value.running;
  return labels.value.queued;
}

function memberLabel(item: WorkItem): string | undefined {
  return item.memberId ? memberNames.value.get(item.memberId) : undefined;
}

function previewFor(item: WorkItem): string {
  return turnTextState.value.preview.get(item.turnId) ?? labels.value.fallback;
}

function isCancelling(id: string): boolean {
  return cancelling.value.includes(id);
}

function canEdit(item: WorkItem): boolean {
  return props.allowEdit
    && item.state === "queued"
    && turnTextState.value.editable.has(item.turnId)
    && !isCancelling(item.id);
}

function editItem(item: WorkItem): void {
  if (!canEdit(item)) return;
  const text = turnTextState.value.raw.get(item.turnId);
  if (typeof text !== "string") return;
  emit("edit", {
    queueItemId: item.id,
    turnId: item.turnId,
    text,
    hasAttachments: turnTextState.value.hasAttachments.has(item.turnId),
  });
}

// Merge mirrors edit eligibility on both neighbours and additionally
// fails closed on attachments, exactly like the server guard.
const turnItemCounts = computed(() => {
  const counts = new Map<string, number>();
  for (const item of props.items) counts.set(item.turnId, (counts.get(item.turnId) ?? 0) + 1);
  return counts;
});
function isMergeable(item: WorkItem): boolean {
  return props.allowMerge
    && item.state === "queued"
    && item.kind !== "roundtable"
    && (turnItemCounts.value.get(item.turnId) ?? 0) === 1
    && turnTextState.value.editable.has(item.turnId)
    && !turnTextState.value.hasAttachments.has(item.turnId);
}
function mergePrevious(item: WorkItem): WorkItem | undefined {
  if (!isMergeable(item)) return undefined;
  const index = props.items.indexOf(item);
  if (index <= 0) return undefined;
  const previous = props.items[index - 1]!;
  return isMergeable(previous) ? previous : undefined;
}
function canMerge(item: WorkItem): boolean {
  if (!mergePrevious(item)) return false;
  const previous = mergePrevious(item)!;
  if (mergingId.value || movingId.value) return false;
  if (isCancelling(item.id) || isCancelling(previous.id)) return false;
  if (props.editingId === item.id || props.editingId === previous.id) return false;
  return true;
}
function mergeItem(item: WorkItem): void {
  if (!canMerge(item)) return;
  const previous = mergePrevious(item)!;
  mergingId.value = item.id;
  emit("merge", [previous.id, item.id]);
  const timer = setTimeout(() => {
    if (mergingId.value === item.id) mergingId.value = "";
    mergeTimers.delete(item.id);
  }, 1200);
  mergeTimers.set(item.id, timer);
}

function togglePause(): void {
  if (!props.allowPause || props.pausePending) return;
  emit("togglePause", !props.paused);
}

// Clear-all is a two-step inline confirm: the first click arms, the second
// emits every queued id head-to-tail. Arming auto-expires (4s), on Escape/
// outside click, or whenever the queued set changes under it.
const queuedItems = computed(() => props.items.filter((item) => item.state === "queued"));
const clearConfirming = ref(false);
let clearConfirmTimer: ReturnType<typeof setTimeout> | null = null;
const clearableIds = computed(() => queuedItems.value.map((item) => item.id));
const canClearAll = computed(() => queuedItems.value.length >= 2);

function stopClearConfirmTimer(): void {
  if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
  clearConfirmTimer = null;
}
function exitClearConfirm(): void {
  clearConfirming.value = false;
  stopClearConfirmTimer();
}
function armClearConfirm(): void {
  clearConfirming.value = true;
  stopClearConfirmTimer();
  clearConfirmTimer = setTimeout(() => exitClearConfirm(), 4000);
}
function handleClearAllClick(): void {
  if (props.clearPending) return;
  if (!clearConfirming.value) {
    armClearConfirm();
    return;
  }
  const ids = [...clearableIds.value];
  exitClearConfirm();
  if (ids.length > 0) emit("clearAll", ids);
}
function onClearConfirmKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    exitClearConfirm();
  }
}
function onRootKeydown(event: KeyboardEvent): void {
  if (clearConfirming.value) onClearConfirmKeydown(event);
}
function onDocumentPointerDown(event: PointerEvent): void {
  if (!clearConfirming.value) return;
  const target = event.target;
  if (target instanceof Node && rootEl.value?.contains(target)) return;
  exitClearConfirm();
}
const rootEl = ref<HTMLElement | null>(null);
watch(() => [props.items, props.clearPending] as const, () => {
  if (clearConfirming.value) exitClearConfirm();
}, { deep: true });
watch(clearConfirming, (active) => {
  if (typeof document === "undefined") return;
  if (active) {
    document.addEventListener("pointerdown", onDocumentPointerDown, true);
    document.addEventListener("keydown", onClearConfirmKeydown, true);
  } else {
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    document.removeEventListener("keydown", onClearConfirmKeydown, true);
    stopClearConfirmTimer();
  }
});

function cancelItem(id: string): void {
  if (isCancelling(id)) return;
  cancelling.value = [...cancelling.value, id];
  emit("cancel", id);
  const timer = setTimeout(() => {
    cancelling.value = cancelling.value.filter((entry) => entry !== id);
    cancelTimers.delete(id);
  }, 1200);
  cancelTimers.set(id, timer);
}

onBeforeUnmount(() => {
  stopClearConfirmTimer();
  if (typeof document !== "undefined") {
    document.removeEventListener("pointerdown", onDocumentPointerDown, true);
    document.removeEventListener("keydown", onClearConfirmKeydown, true);
  }
  for (const timer of cancelTimers.values()) clearTimeout(timer);
  cancelTimers.clear();
  for (const timer of moveTimers.values()) clearTimeout(timer);
  moveTimers.clear();
  for (const timer of mergeTimers.values()) clearTimeout(timer);
  mergeTimers.clear();
});
</script>

<template>
  <section v-if="pendingCount > 0 || (paused && allowPause)" ref="rootEl" class="queue-strip" :class="{ 'is-paused': paused }" data-test="queue-strip" aria-live="polite" @keydown="onRootKeydown">
    <header class="queue-strip-header">
      <span class="queue-strip-title">
        <Clock3 :size="13" aria-hidden="true" />
        <span data-test="queue-count">{{ labels.heading(pendingCount) }}</span>
        <span v-if="paused" class="queue-paused-badge" data-test="queue-paused-badge">{{ labels.queuePaused }}</span>
      </span>
      <button
        v-if="allowPause"
        type="button"
        class="queue-pause-toggle"
        :class="{ 'is-resume': paused }"
        data-test="queue-pause-toggle"
        :aria-label="paused ? labels.resumeQueue : labels.pauseQueue"
        :title="paused ? labels.resumeQueue : labels.pauseQueue"
        :aria-busy="pausePending ? 'true' : undefined"
        :disabled="pausePending"
        @click="togglePause"
      >
        <Play v-if="paused" :size="13" />
        <Pause v-else :size="13" />
        <span class="queue-pause-label">{{ paused ? labels.resumeQueue : labels.pauseQueue }}</span>
      </button>
      <span v-if="canClearAll" class="queue-clear-group">
        <button
          v-if="clearConfirming"
          type="button"
          class="queue-clear-all is-confirm"
          data-test="queue-clear-all-confirm"
          :aria-label="labels.clearAllConfirm(clearableIds.length)"
          :disabled="clearPending"
          @click="handleClearAllClick"
        >{{ labels.clearAllConfirm(clearableIds.length) }}</button>
        <button
          v-if="clearConfirming"
          type="button"
          class="queue-clear-cancel"
          data-test="queue-clear-all-cancel"
          :aria-label="labels.clearAllCancel"
          :title="labels.clearAllCancel"
          @click="exitClearConfirm"
        >×</button>
        <button
          v-else
          type="button"
          class="queue-clear-all"
          data-test="queue-clear-all"
          :aria-label="labels.clearAll"
          :title="labels.clearAll"
          :aria-busy="clearPending ? 'true' : undefined"
          :disabled="clearPending"
          @click="handleClearAllClick"
        >{{ clearPending ? labels.clearing : labels.clearAll }}</button>
      </span>
    </header>
    <TransitionGroup tag="ul" name="queue" class="queue-strip-list">
      <li
        v-for="item in items"
        :key="item.id"
        class="queue-strip-item"
        :class="{ 'is-editing': editingId === item.id }"
        :data-test="`queue-item-${item.id}`"
        :data-queue-state="item.state"
        :data-queue-editing="editingId === item.id ? 'true' : undefined"
      >
        <span
          v-if="queuedOrder.get(item.id)"
          class="queue-order"
          data-test="queue-order"
          :title="labels.position(queuedOrder.get(item.id)!)"
        >#{{ queuedOrder.get(item.id) }}</span>
        <span class="queue-state-group">
          <span class="queue-state" :data-state="item.state">{{ stateLabel(item) }}</span>
          <span
            v-if="editingId === item.id"
            class="queue-editing-badge"
            data-test="queue-editing-badge"
          >{{ labels.editing }}</span>
        </span>
        <span class="queue-preview" :title="previewFor(item)">{{ previewFor(item) }}</span>
        <span v-if="memberLabel(item)" class="queue-member" :title="memberLabel(item)">
          {{ memberLabel(item) }}
        </span>
        <div v-if="item.state !== 'running'" class="queue-actions">
          <button
            v-if="mergePrevious(item)"
            type="button"
            class="queue-merge"
            data-test="queue-merge"
            :aria-label="labels.mergeWithPrevious"
            :title="labels.mergeWithPrevious"
            :aria-busy="mergingId === item.id ? 'true' : undefined"
            :disabled="!canMerge(item)"
            @click="mergeItem(item)"
          >
            <Combine :size="13" />
          </button>
          <button
            v-if="props.allowMove && item.state === 'queued' && item.kind !== 'roundtable' && movableItems.length >= 2"
            type="button"
            class="queue-move"
            data-test="queue-move-up"
            :aria-label="labels.moveUp"
            :title="labels.moveUp"
            :disabled="!canMove(item, 'up')"
            @click="moveItem(item, 'up')"
          >
            <ArrowUp :size="13" />
          </button>
          <button
            v-if="props.allowMove && item.state === 'queued' && item.kind !== 'roundtable' && movableItems.length >= 2"
            type="button"
            class="queue-move"
            data-test="queue-move-down"
            :aria-label="labels.moveDown"
            :title="labels.moveDown"
            :disabled="!canMove(item, 'down')"
            @click="moveItem(item, 'down')"
          >
            <ArrowDown :size="13" />
          </button>
          <button
            v-if="canEdit(item)"
            type="button"
            class="queue-edit"
            :class="{ 'is-active': editingId === item.id }"
            data-test="queue-edit"
            :aria-label="labels.edit"
            :title="labels.edit"
            :aria-pressed="editingId === item.id ? 'true' : 'false'"
            @click="editItem(item)"
          >
            <Pencil :size="13" />
          </button>
          <button
            type="button"
            class="queue-cancel"
            data-test="queue-cancel"
            :aria-label="labels.cancel"
            :title="labels.cancel"
            :aria-busy="isCancelling(item.id)"
            :disabled="isCancelling(item.id) || mergingId === item.id"
            @click="cancelItem(item.id)"
          >
            <X :size="14" />
          </button>
        </div>
      </li>
    </TransitionGroup>
  </section>
</template>

<style scoped>
.queue-strip {
  display: grid;
  gap: 0.375rem;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface-2);
  padding: 0.5rem 0.625rem;
}
.queue-strip.is-paused {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
}
.queue-strip-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.queue-strip-title {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}
.queue-paused-badge {
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  padding: 0.0625rem 0.4375rem;
  font-size: 0.625rem;
  font-weight: 700;
  text-transform: none;
  letter-spacing: 0;
}
.queue-pause-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  flex: 0 0 auto;
  min-height: 1.75rem;
  padding: 0.1875rem 0.5625rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg-muted);
  font: inherit;
  cursor: pointer;
}
.queue-pause-toggle:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.queue-pause-toggle.is-resume {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--on-accent);
}
.queue-pause-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.queue-pause-toggle:disabled {
  cursor: default;
  opacity: 0.55;
}
.queue-pause-label {
  text-transform: none;
  letter-spacing: 0;
  white-space: nowrap;
}
.queue-clear-group {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  flex: 0 1 auto;
  min-width: 0;
}
.queue-clear-all {
  display: inline-flex;
  align-items: center;
  min-height: 1.75rem;
  padding: 0.1875rem 0.5625rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg-muted);
  font: inherit;
  cursor: pointer;
}
.queue-clear-all:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.queue-clear-all.is-confirm {
  border-color: var(--danger);
  background: var(--danger);
  color: rgb(var(--c-on-danger));
  font-weight: 700;
}
.queue-clear-all:focus-visible,
.queue-clear-cancel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.queue-clear-all:disabled {
  cursor: default;
  opacity: 0.55;
}
.queue-clear-cancel {
  display: grid;
  place-items: center;
  width: 1.75rem;
  min-height: 1.75rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg-muted);
  font: inherit;
  cursor: pointer;
}
.queue-strip-list {
  display: grid;
  gap: 0.25rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.queue-strip-item {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto;
  grid-template-areas: "order state preview member cancel";
  align-items: center;
  min-width: 0;
  gap: 0.5rem;
  border-radius: 0.5rem;
  background: var(--surface);
  padding: 0.25rem 0.375rem 0.25rem 0.5rem;
  font-size: 0.75rem;
  transition: background-color 140ms ease, box-shadow 140ms ease;
}
.queue-strip-item.is-editing {
  background: color-mix(in srgb, var(--accent-soft) 55%, var(--surface));
  box-shadow: inset 0 0 0 1px var(--accent);
}
.queue-order {
  grid-area: order;
  display: inline-grid;
  place-items: center;
  min-width: 1.375rem;
  height: 1.375rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.5625rem;
  font-weight: 700;
}
.queue-state-group {
  grid-area: state;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  justify-self: start;
}
.queue-state {
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--fill-strong);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 700;
}
.queue-state[data-state="running"] {
  background: var(--accent-soft);
  color: var(--accent);
}
.queue-state[data-state="blocked"] {
  color: var(--warning);
}
.queue-editing-badge {
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 700;
}
.queue-preview {
  grid-area: preview;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
}
.queue-member {
  grid-area: member;
  min-width: 0;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-family: var(--font-mono);
  font-size: 0.625rem;
}
.queue-actions {
  grid-area: cancel;
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  justify-self: end;
}
.queue-edit,
.queue-cancel,
.queue-move,
.queue-merge {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.queue-edit:hover:not(:disabled),
.queue-edit.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}
.queue-cancel:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.queue-move:hover:not(:disabled),
.queue-merge:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}
.queue-edit:focus-visible,
.queue-cancel:focus-visible,
.queue-move:focus-visible,
.queue-merge:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.queue-edit:disabled,
.queue-cancel:disabled,
.queue-move:disabled,
.queue-merge:disabled {
  cursor: default;
  opacity: 0.55;
}
.queue-cancel[aria-busy="true"] {
  color: var(--danger);
}
.queue-enter-active,
.queue-leave-active {
  transition: opacity 130ms ease, transform 130ms ease;
}
.queue-enter-from,
.queue-leave-to {
  opacity: 0;
  transform: translateY(-0.25rem);
}
.queue-move {
  transition: transform 150ms ease;
}
@media (max-width: 640px) {
  .queue-strip {
    padding: 0.5rem;
  }
  .queue-strip-item {
    grid-template-columns: auto minmax(0, 1fr) auto;
    grid-template-areas:
      "order state cancel"
      "preview preview preview"
      "member member member";
    row-gap: 0.375rem;
    padding: 0.375rem 0.375rem 0.375rem 0.5rem;
  }
  .queue-preview {
    display: -webkit-box;
    overflow: hidden;
    overflow-wrap: anywhere;
    white-space: normal;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .queue-member {
    max-width: 100%;
  }
  .queue-edit,
  .queue-cancel,
  .queue-move,
  .queue-merge {
    width: 2.75rem;
    height: 2.75rem;
  }
  .queue-pause-toggle {
    min-height: 2.75rem;
    padding: 0.375rem 0.75rem;
  }
  .queue-clear-all {
    min-height: 2.75rem;
    padding: 0.375rem 0.75rem;
  }
  .queue-clear-cancel {
    width: 2.75rem;
    min-height: 2.75rem;
  }
  .queue-strip-header {
    flex-wrap: wrap;
  }
}
@media (prefers-reduced-motion: reduce) {
  .queue-strip-item,
  .queue-enter-active,
  .queue-leave-active,
  .queue-move,
  .queue-merge { transition: none; }
}
</style>
