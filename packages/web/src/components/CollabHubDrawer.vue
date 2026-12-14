<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RefreshCw, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { modalLayers, navigateBack } from "../lib/mobile-back";
import { useModalA11y } from "../lib/use-modal-a11y";
import CollabTabBody, { type CollabReceiptSnapshot } from "../thread/right-sidebar/tabs/CollabTabBody.vue";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  /** Kept optional for existing host wiring; the drawer works from scope alone. */
  thread?: Thread | null;
  locale?: string;
  lastReceipt?: CollabReceiptSnapshot | null;
}>();

const emit = defineEmits<{
  close: [];
  open: [scope: ThreadScope];
  receipt: [snapshot: CollabReceiptSnapshot | null];
}>();

const { t } = useI18n();

const panel = ref<HTMLElement | null>(null);
const body = ref<InstanceType<typeof CollabTabBody> | null>(null);
/** Shared body state: the drawer keeps the returned-round receipt here so the
 *  body can render it, and mirrors what the body reports (running count, so
 *  the drawer header matches the tab header). */
const bodyState = ref<Record<string, unknown>>({ lastReceipt: props.lastReceipt ?? null });
/** The refresh affordance mirrors the body's own list refresh, so a header
 *  click and a send-triggered refresh look identical. */
const loading = computed(() => bodyState.value.loading === true);
const runningCount = computed(() => typeof bodyState.value.runningCount === "number" ? bodyState.value.runningCount : 0);

watch(() => props.lastReceipt, (snapshot) => {
  bodyState.value = { ...bodyState.value, lastReceipt: snapshot ?? null };
});

let closed = false;

function close(): void {
  if (closed) return;
  closed = true;
  emit("close");
}

function requestClose(): void {
  if (closed) return;
  if (modalLayers.value.at(-1)?.close === close) {
    navigateBack();
    if (!closed) close();
    return;
  }
  close();
}

useModalA11y(panel, close, { mobileOnly: false });

function onPatchState(patch: Record<string, unknown>): void {
  bodyState.value = { ...bodyState.value, ...patch };
  // The receipt is the only drawer-level contract the body reports: forward
  // it so the owning pane keeps the returned round across close/reopen.
  if (Object.prototype.hasOwnProperty.call(patch, "lastReceipt")) {
    emit("receipt", (patch.lastReceipt as CollabReceiptSnapshot | null) ?? null);
  }
}

function openPeer(scope: ThreadScope): void {
  emit("open", scope);
  requestClose();
}

async function refresh(): Promise<void> {
  await body.value?.refresh();
}
</script>

<template>
  <Teleport to="body">
    <div class="collab-backdrop" data-test="collab-hub-backdrop" @click="requestClose" />
    <section
      ref="panel"
      class="collab-drawer"
      data-test="collab-hub-drawer"
      role="dialog"
      aria-modal="true"
      :aria-label="t('collab.title')"
      tabindex="-1"
    >
      <header class="collab-header">
        <div class="collab-heading">
          <h2>{{ t("collab.title") }}</h2>
          <span v-if="runningCount" class="collab-running-count" data-test="collab-running-count">
            {{ runningCount }} {{ t("collab.runningCount") }}
          </span>
        </div>
        <div class="collab-header-actions">
          <button
            type="button"
            class="collab-icon-button"
            data-test="collab-hub-refresh"
            :aria-label="t('common.retry')"
            :title="t('common.retry')"
            :disabled="loading"
            @click="refresh"
          >
            <RefreshCw :size="16" :class="{ spinning: loading }" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="collab-icon-button"
            data-test="collab-hub-close"
            :aria-label="t('common.close')"
            :title="t('common.close')"
            @click="requestClose"
          >
            <X :size="16" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div class="collab-body thin-scroll">
        <CollabTabBody
          ref="body"
          :store="store"
          :scope="scope"
          tab-id="collab-drawer"
          :active="true"
          :locale="locale"
          :state="bodyState"
          :show-chrome="false"
          @patch-state="onPatchState"
          @open-scope="openPeer"
        />
      </div>
    </section>
  </Teleport>
</template>

<style scoped>
.collab-backdrop {
  position: fixed;
  inset: 0;
  z-index: 75;
  background: color-mix(in srgb, var(--bg) 52%, transparent);
  backdrop-filter: blur(4px);
  animation: collab-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.collab-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  z-index: 76;
  display: flex;
  flex-direction: column;
  width: min(30rem, 94vw);
  border-left: 1px solid var(--hairline-strong);
  background: var(--raised);
  box-shadow: -1.25rem 0 3rem rgb(0 0 0 / 18%);
  color: var(--fg);
  animation: collab-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.collab-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 3.25rem;
  padding: 0.5rem 0.5rem 0.5rem 1rem;
  border-bottom: 1px solid var(--hairline);
}
.collab-heading { display: flex; align-items: baseline; gap: 0.5rem; min-width: 0; }
.collab-heading h2 { margin: 0; font-size: 1rem; font-weight: 650; }
.collab-running-count {
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  padding: 0.125rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.collab-header-actions { display: flex; align-items: center; gap: 0.125rem; }
.collab-icon-button {
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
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
.collab-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0;
}
.spinning { animation: collab-spin 900ms linear infinite; }
@keyframes collab-spin { to { transform: rotate(360deg); } }
@keyframes collab-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes collab-slide { from { transform: translateX(100%); } to { transform: translateX(0); } }
@media (max-width: 640px) {
  .collab-drawer { width: 100vw; border-left: 0; }
  .collab-icon-button { min-height: 2.75rem; min-width: 2.75rem; }
}
@media (pointer: coarse) {
  .collab-icon-button { min-width: 44px; min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .collab-backdrop,
  .collab-drawer,
  .spinning {
    animation: none;
  }
  .collab-icon-button { transition: none; }
  .collab-icon-button:active:not(:disabled) { transform: none; }
}
</style>
