<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { MessageSquare, Plus, Search, X } from "lucide-vue-next";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import AgentIcon from "./AgentIcon.vue";
import MobileSheet from "./MobileSheet.vue";

type PaneState = "idle" | "running" | "pending";

const props = withDefaults(defineProps<{
  open: boolean;
  store: ThreadEngine;
  panes: ThreadScope[];
  focused: number;
  locale?: string;
}>(), { locale: "en" });
const emit = defineEmits<{
  close: [];
  focus: [index: number];
  "close-pane": [index: number];
  "open-scope": [scope: ThreadScope];
}>();
const query = ref("");
const zh = computed(() => props.locale.startsWith("zh"));
const labels = computed(() => zh.value
  ? {
      manage: "管理分页", open: "已打开", add: "添加分页", current: "当前",
      running: "正在运行", pending: "等待确认", close: "关闭分页", focus: "切换到此分页",
      search: "搜索会话或机器…", emptyOpen: "还没有分页", emptyAdd: "没有可添加的会话",
      emptyMatch: "没有匹配的会话", pick: "打开此会话",
    }
  : {
      manage: "Manage pages", open: "Open pages", add: "Add page", current: "Current",
      running: "Running", pending: "Needs confirmation", close: "Close page", focus: "Switch to pane",
      search: "Search conversations or machines…", emptyOpen: "No pages are open", emptyAdd: "No conversations available",
      emptyMatch: "No matching conversations", pick: "Open this conversation",
    });
const openKeys = computed(() => new Set(props.panes.map(scopeKey)));
const available = computed(() => props.store.data.remoteInstances.flatMap((instance) => props.store.threadsFor(instance.instanceId)
  .filter((thread) => !openKeys.value.has(scopeKey({ instanceId: instance.instanceId, threadId: thread.id })))
  .map((thread) => ({
    scope: { instanceId: instance.instanceId, threadId: thread.id },
    title: thread.title || thread.id,
    driver: thread.executionDriver,
    instanceName: props.store.instanceNameFor(instance.instanceId),
  }))));
const filtered = computed(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return available.value;
  return available.value.filter((row) => {
    const haystack = `${row.title} ${row.instanceName}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
});
const addEmpty = computed(() => query.value.trim() ? labels.value.emptyMatch : labels.value.emptyAdd);
watch(() => props.open, (open) => {
  if (open) query.value = "";
});
function paneTitle(scope: ThreadScope): string {
  return props.store.pane(scope)?.thread?.title || scope.threadId;
}
function paneState(scope: ThreadScope): PaneState {
  if (props.store.pendingApprovalCount(scope) > 0) return "pending";
  return props.store.activeTurn(scope) ? "running" : "idle";
}
function stateLabel(state: PaneState): string {
  if (state === "running") return labels.value.running;
  if (state === "pending") return labels.value.pending;
  return "";
}
function focusLabel(scope: ThreadScope, index: number): string {
  const parts = [labels.value.focus, paneTitle(scope), props.store.instanceNameFor(scope.instanceId)];
  const state = paneState(scope);
  if (state !== "idle") parts.push(stateLabel(state));
  if (index === props.focused) parts.push(labels.value.current);
  return parts.join(" · ");
}
function pick(scope: ThreadScope): void {
  emit("open-scope", scope);
  emit("close");
}
</script>

<template>
  <MobileSheet v-if="open" :title="labels.manage" test-id="mobile-split-pages-sheet" :locale="locale" @close="emit('close')">
    <section class="split-open">
      <h3>{{ labels.open }}</h3>
      <div
        v-for="(scope, index) in panes"
        :key="scopeKey(scope)"
        class="split-row"
        :class="{ current: index === focused, 'is-running': paneState(scope) === 'running', 'is-pending': paneState(scope) === 'pending' }"
        data-test="split-page-row"
      >
        <button
          type="button"
          data-test="split-page-focus"
          :aria-label="focusLabel(scope, index)"
          :aria-current="index === focused ? 'page' : undefined"
          @click="emit('focus', index); emit('close')"
        >
          <MessageSquare :size="16" />
          <span class="split-row-label">
            <strong :title="paneTitle(scope)">{{ paneTitle(scope) }}</strong>
            <small>{{ store.instanceNameFor(scope.instanceId) }}</small>
          </span>
          <span class="split-row-badges">
            <span v-if="paneState(scope) !== 'idle'" class="split-state" :class="`is-${paneState(scope)}`">
              <span class="split-state-dot" aria-hidden="true" />{{ stateLabel(paneState(scope)) }}
            </span>
            <span v-if="index === focused" class="split-current">{{ labels.current }}</span>
          </span>
        </button>
        <button
          v-if="panes.length > 1"
          type="button"
          class="split-close"
          data-test="split-page-close"
          :title="`${labels.close}: ${paneTitle(scope)}`"
          :aria-label="`${labels.close}: ${paneTitle(scope)}`"
          @click.stop="emit('close-pane', index)"
        ><X :size="15" /></button>
      </div>
      <p v-if="!panes.length" class="split-empty" data-test="mobile-split-pages-empty">{{ labels.emptyOpen }}</p>
    </section>

    <section class="split-add">
      <h3>{{ labels.add }}</h3>
      <label class="split-search"><Search :size="15" /><input v-model="query" type="search" data-test="mobile-split-add-search" data-ring="container" :placeholder="labels.search" /></label>
      <button v-for="row in filtered" :key="scopeKey(row.scope)" type="button" data-test="mobile-split-add-pick" :aria-label="`${labels.pick}: ${row.title}`" @click="pick(row.scope)">
        <AgentIcon :driver="row.driver" :title="row.title" :size="16" />
        <span class="split-add-label"><strong :title="row.title">{{ row.title }}</strong><small>{{ row.instanceName }}</small></span>
        <Plus :size="15" />
      </button>
      <p v-if="!filtered.length" class="split-empty" data-test="mobile-split-add-empty">{{ addEmpty }}</p>
    </section>
  </MobileSheet>
</template>

<style scoped>
.split-open, .split-add { padding: 0.25rem 0.375rem 0.5rem; }
.split-open + .split-add { margin-top: 0.375rem; border-top: 1px solid var(--border); }
.split-open h3, .split-add h3 { margin: 0; padding: 0.5rem 0.375rem 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; }
.split-row { display: flex; min-width: 0; align-items: center; gap: 0.25rem; border-radius: 0.5rem; }
.split-row.current { background: var(--bg); }
.split-row > button:first-child { display: flex; min-width: 0; min-height: 2.75rem; flex: 1; align-items: center; gap: 0.625rem; padding: 0.5rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; transition: background-color 140ms ease; }
.split-row > button:first-child:hover { background: color-mix(in srgb, var(--bg) 72%, transparent); }
.split-row > button:first-child:focus-visible, .split-close:focus-visible, .split-add > button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.split-row-label, .split-add-label { display: flex; min-width: 0; flex: 1; flex-direction: column; }
.split-row strong, .split-add strong { overflow: hidden; font-size: 0.8125rem; text-overflow: ellipsis; white-space: nowrap; }
.split-row small, .split-add small { overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.split-row-badges { display: inline-flex; flex: none; align-items: center; gap: 0.3125rem; }
.split-current { color: var(--accent); font-size: 0.625rem; font-weight: 700; text-transform: uppercase; }
.split-state { display: inline-flex; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.625rem; font-weight: 600; white-space: nowrap; }
.split-state-dot { width: 0.375rem; height: 0.375rem; border-radius: 999px; background: var(--fg-muted); }
.split-state.is-running { color: var(--fg); }
.split-state.is-running .split-state-dot { background: var(--accent); animation: split-state-breathe 1.8s ease-in-out infinite; }
.split-state.is-pending { color: var(--warning); }
.split-state.is-pending .split-state-dot { background: var(--warning); }
.split-close { display: grid; width: 2.75rem; height: 2.75rem; flex: none; place-items: center; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; transition: color 140ms ease, background-color 140ms ease; }
.split-close:hover { background: color-mix(in srgb, var(--danger) 8%, transparent); color: var(--danger); }
.split-search { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; margin: 0.25rem 0 0.375rem; padding: 0 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg-muted); transition: border-color var(--dur-base) var(--ease); }
.split-search:focus-within { border-color: color-mix(in srgb, var(--fg) 30%, var(--border)); }
.split-search input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.875rem; }
.split-add > button { display: flex; min-height: 2.75rem; align-items: center; gap: 0.625rem; width: 100%; padding: 0.5rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; transition: background-color 140ms ease; }
.split-add > button:hover { background: var(--bg); }
.split-empty { margin: 0; padding: 1.25rem 0.5rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
@keyframes split-state-breathe {
  0%, 100% { opacity: 0.55; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1); }
}
@media (max-width: 390px) {
  .split-row > button:first-child, .split-add > button { gap: 0.5rem; padding: 0.5rem 0.375rem; }
  .split-row-badges { gap: 0.25rem; }
  .split-current { font-size: 0.5625rem; }
}
@media (prefers-reduced-motion: reduce) {
  .split-row > button:first-child, .split-close, .split-add > button, .split-state-dot { transition: none; animation: none; transform: none; }
}
</style>
