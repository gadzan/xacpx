<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { LoaderCircle, Server, SlidersHorizontal, Trash2, Users, X } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import { api } from "../api/client";
import { lockBodyScroll, modalLayers, pushModal, unlockBodyScroll } from "../lib/mobile-back";
import WorkspacesManager from "./WorkspacesManager.vue";
import AgentsManager from "./AgentsManager.vue";
import InstanceFeaturesPanel from "./InstanceFeaturesPanel.vue";
import PluginSlot from "../thread/PluginSlot.vue";

type Tab = "general" | "workspaces" | "agents" | "features";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId: string;
  locale?: string;
  initialTab?: Tab;
  relayManaged?: boolean;
}>(), { locale: "en", initialTab: "general", relayManaged: true });
const emit = defineEmits<{ close: []; changed: []; removed: [instanceId: string] }>();
const zh = computed(() => props.locale.startsWith("zh"));
const tab = ref<Tab>(props.initialTab);
/** UI-007 M-4/M-5: visible tabs in DOM order (general only on relay hosts)
 *  drive roving tabindex + arrow/Home/End navigation + tabpanel linking. */
const visibleTabs = computed<Tab[]>(() => props.relayManaged
  ? ["general", "workspaces", "agents", "features"]
  : ["workspaces", "agents", "features"]);
const activeTabId = computed(() => `manage-tabpanel-${tab.value}`);
const panelLabelId = computed(() => `manage-tab-${tab.value}`);
const tabRefs = ref<Array<HTMLButtonElement | null>>([]);
function setTabRef(index: number, el: unknown): void {
  tabRefs.value[index] = el as HTMLButtonElement | null;
}
function onTabsKeydown(event: KeyboardEvent): void {
  const tabs = visibleTabs.value;
  const current = tabs.indexOf(tab.value);
  if (current < 0) return;
  let next: number | null = null;
  if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
  else if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = tabs.length - 1;
  if (next === null) return;
  event.preventDefault();
  tab.value = tabs[next]!;
  void nextTick(() => tabRefs.value[next]?.focus({ preventScroll: true }));
}
const name = ref(props.store.instanceNameFor(props.instanceId));
const renaming = ref(false);
const removing = ref(false);
const confirmRemove = ref(false);
const renameError = ref("");
const removeError = ref("");
const panel = ref<HTMLElement | null>(null);

/** The relay reports this instance's presence; an instance the browser has not
 *  listed yet is honestly "unknown" instead of a guessed online/offline. */
const runtime = computed(() => props.store.data.remoteInstances.find((entry) => entry.instanceId === props.instanceId));
const status = computed<"online" | "offline" | "unknown">(() => {
  const entry = runtime.value;
  if (!entry) return "unknown";
  return entry.online ? "online" : "offline";
});
const statusLabel = computed(() => status.value === "offline"
  ? (zh.value ? "离线" : "Offline")
  : (zh.value ? "状态未知" : "Status unknown"));
const busy = computed(() => renaming.value || removing.value);

let scopeEpoch = 0;
let disposed = false;
let ownLayer: (() => void) | null = null;
let previouslyFocused: HTMLElement | null = null;

// WorkbenchShell owns a back-stack entry for this dialog (id "manage-instance").
// Standalone mounts (Settings) register their own fallback so Escape and the
// browser Back button still close it; registering a second layer under the shell
// would make one Back gesture pop two entries.
const LAYER_IDS = new Set(["manage-instance", "manage-instance-dialog"]);
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function requestClose(): void {
  if (disposed) return;
  emit("close");
}

function ownsTop(): boolean {
  const top = modalLayers.value[modalLayers.value.length - 1];
  return !top || LAYER_IDS.has(top.id);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    // A nested dialog (directory picker, confirm) on top owns Escape itself.
    if (!ownsTop() || removing.value) return;
    event.preventDefault();
    // Escape disarms the pending unpair before it closes the dialog.
    if (confirmRemove.value) {
      confirmRemove.value = false;
      return;
    }
    requestClose();
    return;
  }
  if (event.key !== "Tab" || !ownsTop() || !panel.value) return;
  const focusables = Array.from(panel.value.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (!focusables.length) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey && (active === first || active === panel.value)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

onMounted(() => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  lockBodyScroll();
  document.addEventListener("keydown", onKeydown);
  void nextTick(() => {
    if (disposed) return;
    if (!modalLayers.value.some((layer) => LAYER_IDS.has(layer.id))) {
      ownLayer = pushModal({ id: "manage-instance-dialog", close: requestClose, mobileOnly: false });
    }
    // Focus the panel, not the close button: the panel is the dialog itself, so
    // assistive tech announces the title, and a fresh open does not paint a
    // focus ring around a control the user has not reached yet.
    panel.value?.focus?.();
  });
});
onBeforeUnmount(() => {
  disposed = true;
  scopeEpoch += 1;
  ownLayer?.();
  ownLayer = null;
  document.removeEventListener("keydown", onKeydown);
  unlockBodyScroll();
  previouslyFocused?.focus?.();
  previouslyFocused = null;
});

watch(() => props.instanceId, (next) => {
  // A stale response from the previous instance must never write into the new one.
  scopeEpoch += 1;
  renaming.value = false;
  removing.value = false;
  confirmRemove.value = false;
  renameError.value = "";
  removeError.value = "";
  name.value = props.store.instanceNameFor(next);
  tab.value = props.initialTab;
});

async function rename(nextName?: string): Promise<void> {
  if (nextName !== undefined) name.value = nextName;
  const next = name.value.trim();
  if (!next || renaming.value || removing.value) return;
  const scope = scopeEpoch;
  const target = props.instanceId;
  renaming.value = true;
  renameError.value = "";
  try {
    await api.patch(`/api/instances/${encodeURIComponent(target)}`, { name: next });
    if (disposed || scope !== scopeEpoch) return;
    name.value = next;
    emit("changed");
    await props.store.loadRemoteInstances(true).catch(() => {});
  } catch (cause) {
    if (disposed || scope !== scopeEpoch) return;
    renameError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && scope === scopeEpoch) renaming.value = false;
  }
}

async function remove(confirmed = false): Promise<void> {
  if (removing.value || renaming.value) return;
  if (!confirmed && !confirmRemove.value) {
    confirmRemove.value = true;
    removeError.value = "";
    return;
  }
  const scope = scopeEpoch;
  const target = props.instanceId;
  removing.value = true;
  removeError.value = "";
  try {
    await api.del(`/api/instances/${encodeURIComponent(target)}`);
    if (disposed || scope !== scopeEpoch) return;
    emit("removed", target);
    emit("close");
  } catch (cause) {
    if (disposed || scope !== scopeEpoch) return;
    removeError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && scope === scopeEpoch) removing.value = false;
  }
}

const overrideContext = computed(() => ({
  store: props.store,
  instanceId: props.instanceId,
  name: name.value,
  tab: tab.value,
  relayManaged: props.relayManaged,
  busy: busy.value,
  confirmRemove: confirmRemove.value,
  error: renameError.value || removeError.value,
  status: status.value,
  close: requestClose,
  refresh: async () => { await props.store.loadRemoteInstances(true); emit("changed"); },
  rename,
  remove,
  setTab: (next: Tab) => { tab.value = next; },
}));
const overrideContextKey = computed(() => [
  props.instanceId,
  name.value,
  tab.value,
  props.relayManaged,
  busy.value,
  confirmRemove.value,
  renameError.value,
  removeError.value,
  status.value,
].join("|"));
</script>

<template>
  <PluginSlot name="manage-instance" replace :context="overrideContext" :context-key="overrideContextKey">
  <div class="manage-scrim" data-test="manage-instance-dialog" @click.self="requestClose">
    <section
      ref="panel"
      class="manage-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manage-instance-title"
      tabindex="-1"
      :aria-busy="busy ? 'true' : 'false'"
    >
      <header class="manage-header">
        <div class="manage-identity">
          <span class="manage-avatar" aria-hidden="true"><Server :size="17" /></span>
          <div class="manage-heading">
            <h2 id="manage-instance-title">{{ store.instanceNameFor(instanceId) }}</h2>
            <div class="manage-meta">
              <span v-if="status !== 'online'" class="manage-status" :data-state="status" data-test="manage-instance-status">
                <span class="manage-status-dot" aria-hidden="true" />{{ statusLabel }}
              </span>
              <span class="manage-id" :title="instanceId">{{ instanceId }}</span>
              <span v-if="runtime?.driver" class="manage-driver">{{ runtime.driver }}</span>
            </div>
          </div>
        </div>
        <button type="button" class="manage-close" data-test="manage-instance-close" :aria-label="zh ? '关闭' : 'Close'" @click="requestClose"><X :size="16" /></button>
      </header>

      <nav class="manage-tabs" role="tablist" :aria-label="zh ? '实例设置分类' : 'Instance settings'" @keydown="onTabsKeydown">
        <button v-if="relayManaged" :ref="(el) => setTabRef(0, el)" id="manage-tab-general" type="button" role="tab" :aria-selected="tab === 'general'" :aria-controls="activeTabId === 'manage-tabpanel-general' ? activeTabId : undefined" :tabindex="tab === 'general' ? 0 : -1" data-test="manage-tab-general" @click="tab = 'general'">{{ zh ? "实例" : "Instance" }}</button>
        <button :ref="(el) => setTabRef(relayManaged ? 1 : 0, el)" id="manage-tab-workspaces" type="button" role="tab" :aria-selected="tab === 'workspaces'" :aria-controls="activeTabId === 'manage-tabpanel-workspaces' ? activeTabId : undefined" :tabindex="tab === 'workspaces' ? 0 : -1" data-test="manage-tab-workspaces" @click="tab = 'workspaces'">{{ zh ? "工作区" : "Workspaces" }}</button>
        <button :ref="(el) => setTabRef(relayManaged ? 2 : 1, el)" id="manage-tab-agents" type="button" role="tab" :aria-selected="tab === 'agents'" :aria-controls="activeTabId === 'manage-tabpanel-agents' ? activeTabId : undefined" :tabindex="tab === 'agents' ? 0 : -1" data-test="manage-tab-agents" @click="tab = 'agents'"><Users :size="13" aria-hidden="true" />{{ zh ? "智能体" : "Agents" }}</button>
        <button :ref="(el) => setTabRef(relayManaged ? 3 : 2, el)" id="manage-tab-features" type="button" role="tab" :aria-selected="tab === 'features'" :aria-controls="activeTabId === 'manage-tabpanel-features' ? activeTabId : undefined" :tabindex="tab === 'features' ? 0 : -1" data-test="manage-tab-features" @click="tab = 'features'"><SlidersHorizontal :size="13" aria-hidden="true" />{{ zh ? "功能" : "Features" }}</button>
      </nav>

      <div :id="activeTabId" class="manage-body" role="tabpanel" :aria-labelledby="panelLabelId" tabindex="0">
        <template v-if="tab === 'general'">
          <template v-if="relayManaged">
            <section class="manage-card">
              <label class="field">
                <span>{{ zh ? "机器名称" : "Machine name" }}</span>
                <input
                  v-model="name"
                  data-test="manage-instance-name"
                  :disabled="renaming || removing"
                  @keydown.enter.prevent="rename()"
                />
              </label>
              <div class="manage-card-actions">
                <button type="button" class="primary" :disabled="busy || !name.trim()" data-test="manage-instance-rename" @click="rename()">
                  <LoaderCircle v-if="renaming" :size="14" class="spinning" aria-hidden="true" />
                  {{ renaming ? (zh ? "保存中…" : "Saving…") : zh ? "保存名称" : "Save name" }}
                </button>
              </div>
              <p v-if="renameError" class="manage-error" role="alert" data-test="manage-instance-error">{{ renameError }}</p>
            </section>

            <section class="manage-card danger-zone" :data-confirming="confirmRemove ? 'true' : 'false'">
              <h3>{{ zh ? "解除绑定" : "Unpair" }}</h3>
              <p>{{ zh ? "从当前账号移除这台机器，本地数据不会被删除。" : "Remove this machine from the current account. Local data is not deleted." }}</p>
              <div class="danger-actions">
                <button type="button" class="danger" :disabled="busy" data-test="manage-instance-remove" @click="remove()">
                  <LoaderCircle v-if="removing" :size="14" class="spinning" aria-hidden="true" />
                  <Trash2 v-else :size="14" aria-hidden="true" />
                  {{ removing
                    ? (zh ? "解除中…" : "Unpairing…")
                    : confirmRemove
                      ? (zh ? "确认解除绑定" : "Confirm unpair")
                      : (zh ? "解除绑定" : "Unpair") }}
                </button>
                <button v-if="confirmRemove" type="button" class="ghost" :disabled="busy" data-test="manage-instance-remove-cancel" @click="confirmRemove = false">{{ zh ? "取消" : "Cancel" }}</button>
              </div>
              <p v-if="removeError" class="manage-error" role="alert" data-test="manage-instance-remove-error">
                <span>{{ removeError }}</span>
                <button type="button" class="manage-retry" :disabled="busy" data-test="manage-instance-remove-retry" @click="remove(true)">{{ zh ? "重试" : "Retry" }}</button>
              </p>
            </section>
          </template>
          <WorkspacesManager v-else :store="store" :instance-id="instanceId" :locale="locale" />
        </template>
        <WorkspacesManager v-else-if="tab === 'workspaces'" :store="store" :instance-id="instanceId" :locale="locale" />
        <AgentsManager v-else-if="tab === 'agents'" :store="store" :instance-id="instanceId" :locale="locale" />
        <InstanceFeaturesPanel v-else-if="tab === 'features'" :store="store" :instance-id="instanceId" :locale="locale" />
      </div>
    </section>
  </div>
  </PluginSlot>
</template>

<style scoped>
.manage-scrim {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 62%, transparent);
  backdrop-filter: blur(6px);
  animation: manage-scrim-in 160ms ease-out both;
}
.manage-panel {
  display: flex;
  width: min(100%, 38rem);
  max-height: min(85vh, 48rem);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 1rem;
  background: var(--surface);
  box-shadow: 0 8px 32px rgb(0 0 0 / 14%);
  outline: none;
  animation: manage-panel-in 180ms cubic-bezier(.23, 1, .32, 1) both;
}
.manage-header { display: flex; flex: none; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 1rem 1rem 0.75rem; border-bottom: 1px solid var(--border); }
.manage-identity { display: flex; align-items: flex-start; gap: 0.625rem; min-width: 0; }
.manage-avatar {
  display: grid;
  width: 2.25rem;
  height: 2.25rem;
  flex: none;
  place-items: center;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  color: var(--accent);
}
.manage-heading { min-width: 0; }
.manage-panel h2 { margin: 0; color: var(--fg); font-size: 1rem; line-height: 1.35; overflow-wrap: anywhere; }
.manage-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 0.375rem; margin-top: 0.3125rem; }
.manage-status {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 999px;
  padding: 0.0625rem 0.4375rem;
  background: var(--fill-track);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1.45;
}
.manage-status-dot { width: 0.375rem; height: 0.375rem; border-radius: 999px; background: currentColor; }
.manage-status[data-state="offline"] { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
.manage-id { max-width: 100%; overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.manage-driver { border-radius: 999px; background: var(--fill-track); padding: 0.0625rem 0.375rem; color: var(--fg-muted); font-size: 0.625rem; }
.manage-close {
  display: grid;
  width: 2rem;
  height: 2rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.manage-close:hover { background: var(--fill-hover); color: var(--fg); }
.manage-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.manage-tabs {
  display: flex;
  flex: none;
  gap: 0.25rem;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
}
.manage-tabs::-webkit-scrollbar { display: none; }
.manage-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  flex: 0 0 auto;
  min-height: 2.25rem;
  padding: 0 0.75rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.8125rem;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.manage-tabs button:hover { background: var(--fill-hover); color: var(--fg); }
.manage-tabs button[aria-selected="true"] { background: var(--fill-strong); color: var(--fg); font-weight: 600; }
.manage-tabs button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.manage-body { flex: 1; min-height: 0; padding: 1rem; overflow-y: auto; overscroll-behavior: contain; }
.manage-card { display: grid; gap: 0.75rem; }
.manage-card-actions { display: flex; gap: 0.5rem; }
.field { display: flex; flex-direction: column; gap: 0.25rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.field input {
  min-height: 2.5rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.5rem 0.625rem;
  font: inherit;
  outline: none;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.field input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.primary, .danger, .ghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  min-height: 2.5rem;
  padding: 0 0.875rem;
  border: 1px solid var(--accent);
  border-radius: 0.5rem;
  background: var(--accent);
  color: var(--on-accent);
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: transform 120ms ease, background-color 140ms ease, opacity 140ms ease;
}
.primary:active, .danger:active { transform: scale(0.98); }
.primary:disabled, .danger:disabled, .ghost:disabled { cursor: default; opacity: 0.5; }
.primary:focus-visible, .danger:focus-visible, .ghost:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.danger-zone { margin-top: 1.25rem; padding: 0.875rem; border: 1px solid color-mix(in srgb, var(--danger) 26%, var(--border)); border-radius: 0.75rem; background: color-mix(in srgb, var(--danger) 4%, transparent); transition: background-color 160ms ease; }
.danger-zone[data-confirming="true"] { background: color-mix(in srgb, var(--danger) 8%, transparent); }
.danger-zone h3 { margin: 0; color: var(--danger); font-size: 0.8125rem; }
.danger-zone p { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.5; }
.danger-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.danger { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); background: color-mix(in srgb, var(--danger) 12%, var(--bg)); color: var(--danger); }
.ghost { border-color: var(--border); background: transparent; color: var(--fg); }
.manage-error { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin: 0; color: var(--danger); font-size: 0.75rem; line-height: 1.5; }
.manage-retry { min-height: 2rem; padding: 0 0.625rem; border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border)); border-radius: 0.375rem; background: transparent; color: var(--danger); font: inherit; font-size: 0.75rem; cursor: pointer; }
.spinning { animation: manage-spin 900ms linear infinite; }
@keyframes manage-spin { to { transform: rotate(360deg); } }
@keyframes manage-scrim-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes manage-panel-in { from { opacity: 0; transform: translateY(10px) scale(0.985); } to { opacity: 1; transform: none; } }
@media (pointer: coarse) {
  .manage-tabs button { min-height: 2.75rem; }
  .manage-close { width: 2.75rem; height: 2.75rem; }
  .primary, .danger, .ghost { min-height: 2.75rem; }
  .field input { min-height: 2.75rem; }
}
@media (max-width: 640px) {
  .manage-scrim { align-items: end; padding: 0; }
  .manage-panel {
    width: 100%;
    max-height: 90dvh;
    border-width: 1px 0 0;
    border-radius: 1rem 1rem 0 0;
    padding-bottom: env(safe-area-inset-bottom, 0);
    animation: manage-sheet-in 220ms cubic-bezier(.2, .8, .2, 1) both;
  }
  .manage-body { padding-bottom: 1.25rem; }
}
@keyframes manage-sheet-in { from { opacity: 0; transform: translateY(28px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .manage-scrim, .manage-panel { animation: none; }
  .spinning { animation: none; }
  .primary, .danger, .ghost, .manage-close, .manage-tabs button, .field input, .danger-zone { transition: none; }
}
</style>
