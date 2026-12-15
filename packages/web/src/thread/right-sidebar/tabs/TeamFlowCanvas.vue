<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Maximize2, X } from "lucide-vue-next";
import { lockBodyScroll, pushModal, unlockBodyScroll } from "../../../lib/mobile-back";
import {
  flowStatusTone,
  layoutTeamFlow,
  type FlowBoardRole,
  type FlowBoardTask,
  type FlowBoardTaskActionState,
} from "../../team-flow-model";
import TeamFlowNodeDetail from "./TeamFlowNodeDetail.vue";

const props = withDefaults(defineProps<{
  tasks: FlowBoardTask[];
  roles?: FlowBoardRole[];
  /** Compact node cards and gaps for the narrow right-sidebar lot. */
  compact?: boolean;
  /** Allow the one-click large-modal view. */
  expandable?: boolean;
  testId?: string;
  modalTestId?: string;
  emptyLabel?: string;
  /** Enables cancel / retry controls for a live goal batch; omitted for previews. */
  taskActions?: FlowBoardTaskActionState | null;
}>(), {
  roles: () => [],
  compact: true,
  expandable: true,
  testId: "team-flow-canvas",
  modalTestId: "team-flow-board-modal",
  emptyLabel: "",
  taskActions: null,
});

const emit = defineEmits<{
  "task-cancel": [taskId: string];
  "task-retry": [taskId: string, note: string];
}>();

const { t } = useI18n();
const slotRef = ref<HTMLElement | null>(null);
const slotWidth = ref(0);
const modalRef = ref<HTMLElement | null>(null);
const modalWidth = ref(0);
/** Below this the roomy left-to-right board needs a sideways scroll, so we stack instead. */
const ROOMY_MIN_WIDTH = 640;
const board = computed(() => (
  props.compact
    ? layoutTeamFlow(props.tasks, props.roles, { compact: true, maxWidth: slotWidth.value || 360 })
    : layoutTeamFlow(props.tasks, props.roles)
));
const modalBoard = computed(() => (
  modalWidth.value > 0 && modalWidth.value < ROOMY_MIN_WIDTH
    ? layoutTeamFlow(props.tasks, props.roles, { compact: true, maxWidth: modalWidth.value - 24 })
    : layoutTeamFlow(props.tasks, props.roles)
));
const selectedId = ref<string | null>(null);
const modalOpen = ref(false);

let slotObserver: ResizeObserver | null = null;
let modalObserver: ResizeObserver | null = null;
let bodyLocked = false;

function lockBody(): void {
  if (bodyLocked) return;
  bodyLocked = true;
  lockBodyScroll();
}

function unlockBody(): void {
  if (!bodyLocked) return;
  bodyLocked = false;
  unlockBodyScroll();
}

function measure(ref: HTMLElement | null, target: typeof slotWidth): void {
  const width = ref?.clientWidth ?? 0;
  if (width > 0 && Math.abs(width - target.value) > 1) target.value = width;
}

/** Rebinds on every element swap: the stage only exists once the board has nodes. */
function observeWidth(element: HTMLElement | null, target: typeof slotWidth): ResizeObserver | null {
  measure(element, target);
  if (typeof ResizeObserver === "undefined" || !element) return null;
  const observer = new ResizeObserver(() => { measure(element, target); });
  observer.observe(element);
  return observer;
}

watch(slotRef, (element, previous) => {
  if (element !== previous) {
    slotObserver?.disconnect();
    slotObserver = null;
  }
  slotObserver = observeWidth(element, slotWidth);
}, { immediate: true, flush: "post" });

let releaseBack: (() => void) | null = null;
let modalLayerId = 0;

/** One place drops the back layer, so no path can leave it registered. */
function releaseModalLayer(): void {
  const release = releaseBack;
  releaseBack = null;
  release?.();
}

watch(modalOpen, async (open) => {
  modalObserver?.disconnect();
  modalObserver = null;
  if (!open) {
    releaseModalLayer();
    unlockBody();
    return;
  }
  lockBody();
  modalLayerId += 1;
  const id = `team-flow-modal-${modalLayerId}`;
  releaseModalLayer();
  releaseBack = pushModal({ id, close: closeModal });
  await nextTick();
  if (modalOpen.value) modalObserver = observeWidth(modalRef.value, modalWidth);
});

onBeforeUnmount(() => {
  slotObserver?.disconnect();
  slotObserver = null;
  modalObserver?.disconnect();
  modalObserver = null;
  releaseModalLayer();
  modalOpen.value = false;
  unlockBody();
});

const selected = computed(() => board.value.nodes.find((node) => node.id === selectedId.value) ?? null);
const modalSelected = computed(() => modalBoard.value.nodes.find((node) => node.id === selectedId.value) ?? null);

const KNOWN_STATUS = new Set([
  "planned", "queued", "pending", "running", "dispatching", "dispatched", "succeeded",
  "completed", "failed", "blocked", "cancelled", "idle",
]);

function focusNode(id: string): void {
  selectedId.value = selectedId.value === id ? null : id;
}

function cancelSelected(): void {
  if (!props.taskActions || !selected.value) return;
  emit("task-cancel", selected.value.id);
}

function retrySelected(note: string): void {
  if (!props.taskActions || !selected.value) return;
  emit("task-retry", selected.value.id, note);
}

function cancelModalSelected(): void {
  if (!props.taskActions || !modalSelected.value) return;
  emit("task-cancel", modalSelected.value.id);
}

function retryModalSelected(note: string): void {
  if (!props.taskActions || !modalSelected.value) return;
  emit("task-retry", modalSelected.value.id, note);
}

function statusLabel(status: string | undefined): string {
  if (!status) return "";
  const key = status.trim().toLowerCase();
  return KNOWN_STATUS.has(key) ? t(`team.status.${key}`) : status;
}

function openModal(): void {
  modalOpen.value = true;
}

function closeModal(): void {
  modalOpen.value = false;
}
</script>

<template>
  <section class="team-flow-canvas" :data-test="testId">
    <header v-if="board.nodes.length" class="team-flow-board-head">
      <span class="team-flow-board-meta" data-test="team-flow-board-meta">
        {{ t("team.flow.nodeCount", { count: board.nodes.length }) }}
      </span>
      <button
        v-if="expandable"
        type="button"
        class="team-flow-board-expand"
        data-test="team-flow-board-expand"
        :aria-label="t('team.flow.expand')"
        :title="t('team.flow.expand')"
        @click="openModal"
      >
        <Maximize2 :size="13" aria-hidden="true" />
      </button>
    </header>

    <p v-if="!board.nodes.length" class="team-muted" data-test="team-flow-board-empty">
      {{ emptyLabel || t("team.flow.empty") }}
    </p>

    <div v-else ref="slotRef" class="team-flow-scroll thin-scroll">
      <div class="team-flow-stage" :style="{ width: `${board.width}px`, height: `${board.height}px` }">
        <svg
          class="team-flow-edges"
          :width="board.width"
          :height="board.height"
          :viewBox="`0 0 ${board.width} ${board.height}`"
          aria-hidden="true"
        >
          <path
            v-for="edge in board.edges"
            :key="`${edge.from}->${edge.to}`"
            :d="edge.d"
            class="team-flow-edge"
            :class="`is-${edge.tone}`"
            data-test="team-flow-edge"
            :data-from="edge.from"
            :data-to="edge.to"
            fill="none"
            stroke-width="1.5"
            stroke-linecap="round"
          />
        </svg>

        <button
          v-for="node in board.nodes"
          :key="node.id"
          type="button"
          class="team-flow-node"
          :class="[`is-${flowStatusTone(node.status)}`, { 'is-selected': selectedId === node.id }]"
          data-test="team-flow-node"
          :data-task-id="node.id"
          :data-layer="String(node.layer)"
          :data-status="node.status ?? 'planned'"
          :style="{ left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, height: `${node.height}px` }"
          :aria-pressed="selectedId === node.id"
          @click="focusNode(node.id)"
        >
          <span class="team-flow-node-title">{{ node.title }}</span>
          <span class="team-flow-node-foot">
            <span class="team-flow-node-role">{{ node.roleTitle }}</span>
            <span class="team-status-badge" :class="`is-${flowStatusTone(node.status)}`">{{ statusLabel(node.status) }}</span>
          </span>
        </button>
      </div>
    </div>

    <TeamFlowNodeDetail
      :node="selected"
      :siblings="board.nodes"
      :show-actions="Boolean(taskActions)"
      :busy="selected ? taskActions?.busy?.[selected.id] ?? '' : ''"
      :action-error="selected ? taskActions?.errors?.[selected.id] ?? '' : ''"
      @cancel="cancelSelected"
      @retry="retrySelected"
    />

    <Teleport to="body">
      <div
        v-if="modalOpen"
        class="team-flow-modal-backdrop"
        :data-test="modalTestId"
        role="dialog"
        aria-modal="true"
        :aria-label="t('team.flow.title')"
        @click.self="closeModal"
      >
        <section class="team-flow-modal">
          <header class="team-flow-modal-head">
            <h3>{{ t("team.flow.title") }}</h3>
            <button
              type="button"
              class="team-flow-modal-close"
              data-test="team-flow-board-modal-close"
              :aria-label="t('team.flow.close')"
              :title="t('team.flow.close')"
              @click="closeModal"
            >
              <X :size="15" aria-hidden="true" />
            </button>
          </header>
          <div ref="modalRef" class="team-flow-scroll thin-scroll">
            <div class="team-flow-stage" data-test="team-flow-canvas" :style="{ width: `${modalBoard.width}px`, height: `${modalBoard.height}px` }">
              <svg
                class="team-flow-edges"
                :width="modalBoard.width"
                :height="modalBoard.height"
                :viewBox="`0 0 ${modalBoard.width} ${modalBoard.height}`"
                aria-hidden="true"
              >
                <path
                  v-for="edge in modalBoard.edges"
                  :key="`modal-${edge.from}->${edge.to}`"
                  :d="edge.d"
                  class="team-flow-edge"
                  :class="`is-${edge.tone}`"
                  data-test="team-flow-edge"
                  :data-from="edge.from"
                  :data-to="edge.to"
                  fill="none"
                  stroke-width="1.5"
                  stroke-linecap="round"
                />
              </svg>
              <button
                v-for="node in modalBoard.nodes"
                :key="`modal-${node.id}`"
                type="button"
                class="team-flow-node"
                :class="[`is-${flowStatusTone(node.status)}`, { 'is-selected': selectedId === node.id }]"
                data-test="team-flow-node"
                :data-task-id="node.id"
                :data-layer="String(node.layer)"
                :data-status="node.status ?? 'planned'"
                :style="{ left: `${node.x}px`, top: `${node.y}px`, width: `${node.width}px`, height: `${node.height}px` }"
                @click="focusNode(node.id)"
              >
                <span class="team-flow-node-title">{{ node.title }}</span>
                <span class="team-flow-node-foot">
                  <span class="team-flow-node-role">{{ node.roleTitle }}</span>
                  <span class="team-status-badge" :class="`is-${flowStatusTone(node.status)}`">{{ statusLabel(node.status) }}</span>
                </span>
              </button>
            </div>
          </div>
          <div class="team-flow-modal-detail">
            <TeamFlowNodeDetail
              :node="modalSelected"
              :siblings="modalBoard.nodes"
              :show-actions="Boolean(taskActions)"
              :busy="modalSelected ? taskActions?.busy?.[modalSelected.id] ?? '' : ''"
              :action-error="modalSelected ? taskActions?.errors?.[modalSelected.id] ?? '' : ''"
              @cancel="cancelModalSelected"
              @retry="retryModalSelected"
            />
          </div>
        </section>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.team-flow-canvas {
  display: grid;
  gap: 0.5rem;
  min-width: 0;
  max-width: 100%;
}
.team-flow-board-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
}
.team-flow-board-meta { color: var(--fg-muted); font-size: 0.6875rem; }
.team-flow-board-expand {
  display: grid;
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) ease, color var(--dur-fast, 140ms) ease;
}
.team-flow-board-expand:hover { background: var(--fill-hover); color: var(--fg); }
.team-flow-board-expand:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-flow-scroll {
  min-width: 0;
  max-width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  padding-bottom: 0.25rem;
  overscroll-behavior-x: contain;
}
.team-flow-stage {
  position: relative;
  flex: none;
  border-radius: 0.875rem;
  background:
    radial-gradient(circle at 1px 1px, color-mix(in srgb, var(--fg-muted) 18%, transparent) 1px, transparent 0)
    0 0 / 16px 16px,
    var(--surface);
  box-shadow: inset 0 0 0 1px var(--hairline);
}
.team-flow-edges { position: absolute; inset: 0; pointer-events: none; }
.team-flow-edge {
  stroke: color-mix(in srgb, var(--fg-muted) 45%, transparent);
  transition: stroke var(--dur-fast, 140ms) ease;
}
.team-flow-edge.is-running { stroke: color-mix(in srgb, var(--accent) 70%, transparent); }
.team-flow-edge.is-succeeded { stroke: color-mix(in srgb, var(--success, #2f855a) 65%, transparent); }
.team-flow-edge.is-failed { stroke: color-mix(in srgb, var(--danger) 60%, transparent); }
.team-flow-edge.is-blocked { stroke: color-mix(in srgb, var(--warning, #b7791f) 60%, transparent); }
.team-flow-node {
  position: absolute;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 0.375rem;
  border: 1px solid var(--hairline);
  border-left-width: 3px;
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.5rem 0.5625rem;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition:
    border-color var(--dur-fast, 140ms) ease,
    box-shadow var(--dur-fast, 140ms) ease,
    transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.team-flow-node:hover { box-shadow: 0 2px 10px rgb(0 0 0 / 10%); }
.team-flow-node:active { transform: scale(0.985); }
.team-flow-node:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-flow-node.is-selected { box-shadow: 0 0 0 2px var(--accent); }
.team-flow-node.is-planned { border-left-color: color-mix(in srgb, var(--fg-muted) 55%, transparent); }
.team-flow-node.is-running { border-left-color: var(--accent); }
.team-flow-node.is-succeeded { border-left-color: var(--success, #2f855a); }
.team-flow-node.is-failed { border-left-color: var(--danger); }
.team-flow-node.is-blocked { border-left-color: var(--warning, #b7791f); }
.team-flow-node-title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.3;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.team-flow-node-foot { display: flex; align-items: center; justify-content: space-between; gap: 0.375rem; min-width: 0; }
.team-flow-node-role {
  min-width: 0;
  overflow: hidden;
  border-radius: 999px;
  background: var(--fill-hover);
  padding: 0.0625rem 0.375rem;
  color: var(--fg-muted);
  font-size: 0.625rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.team-status-badge {
  flex: none;
  border-radius: 999px;
  padding: 0.0625rem 0.375rem;
  background: var(--fill-hover);
  color: var(--fg-muted);
  font-size: 0.5625rem;
  font-weight: 600;
  line-height: 1.4;
}
.team-status-badge.is-running { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.team-status-badge.is-succeeded { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #2f855a); }
.team-status-badge.is-failed, .team-status-badge.is-blocked, .team-status-badge.is-cancelled {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
}
.team-flow-node-detail {
  display: grid;
  gap: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 0.75rem;
  background: var(--raised);
  padding: 0.625rem;
  min-width: 0;
}
.team-flow-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; min-width: 0; }
.team-flow-detail-head strong { min-width: 0; font-size: 0.8125rem; font-weight: 600; overflow-wrap: anywhere; }
.team-flow-detail-role { display: flex; flex-wrap: wrap; gap: 0.3125rem; align-items: baseline; }
.team-flow-detail-role, .team-flow-detail-duty, .team-flow-detail-upstream, .team-flow-detail-summary, .team-flow-detail-error {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.team-flow-detail-upstream span, .team-flow-detail-summary span { color: var(--fg-muted); }
.team-flow-detail-upstream span::after, .team-flow-detail-summary span::after { content: " "; }
.team-flow-detail-role strong { color: var(--fg); font-weight: 550; }
.team-flow-detail-error { color: var(--danger); }
.team-flow-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 95;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 42%);
  padding: 1rem;
}
.team-flow-modal {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  width: min(960px, 100%);
  max-height: min(78vh, 720px);
  overflow: hidden;
  border-radius: 1rem;
  background: var(--bg);
  box-shadow: 0 24px 60px rgb(0 0 0 / 32%);
}
.team-flow-modal-detail { border-top: 1px solid var(--hairline); padding: 0.625rem 0.75rem; overflow-y: auto; }
.team-flow-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  border-bottom: 1px solid var(--hairline);
  padding: 0.625rem 0.75rem;
}
.team-flow-modal-head h3 { margin: 0; font-size: 0.875rem; font-weight: 600; }
.team-flow-modal-close {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.team-flow-modal-close:hover { background: var(--fill-hover); color: var(--fg); }
.team-flow-modal .team-flow-scroll { padding: 0.75rem; overflow-y: auto; }
@media (max-width: 390px) {
  .team-flow-node { border-radius: 0.625rem; }
  .team-flow-modal { max-height: 84vh; border-radius: 0.875rem; }
}
@media (prefers-reduced-motion: reduce) {
  .team-flow-node, .team-flow-edge, .team-flow-board-expand { transition: none; }
  .team-flow-node:active { transform: none; }
}
</style>
