<script setup lang="ts">
import { computed, ref } from "vue";
import { MessageSquare, Plus, Search, X } from "lucide-vue-next";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import AgentIcon from "./AgentIcon.vue";
import MobileSheet from "./MobileSheet.vue";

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
function paneTitle(scope: ThreadScope): string {
  return props.store.pane(scope)?.thread?.title || scope.threadId;
}
function pick(scope: ThreadScope): void {
  emit("open-scope", scope);
  emit("close");
}
</script>

<template>
  <MobileSheet v-if="open" :title="zh ? '管理分页' : 'Manage pages'" test-id="mobile-split-pages-sheet" :locale="locale" @close="emit('close')">
    <section class="split-open">
      <h3>{{ zh ? "已打开" : "Open pages" }}</h3>
      <div v-for="(scope, index) in panes" :key="scopeKey(scope)" class="split-row" :class="{ current: index === focused }" data-test="split-page-row">
        <button type="button" data-test="split-page-focus" @click="emit('focus', index); emit('close')">
          <MessageSquare :size="16" />
          <span><strong>{{ paneTitle(scope) }}</strong><small>{{ store.instanceNameFor(scope.instanceId) }}</small></span>
          <span v-if="index === focused" class="split-current">{{ zh ? "当前" : "Current" }}</span>
        </button>
        <button v-if="panes.length > 1" type="button" class="split-close" data-test="split-page-close" :aria-label="zh ? '关闭分页' : 'Close page'" @click="emit('close-pane', index)"><X :size="15" /></button>
      </div>
    </section>

    <section class="split-add">
      <h3>{{ zh ? "添加分页" : "Add page" }}</h3>
      <label class="split-search"><Search :size="15" /><input v-model="query" type="search" data-test="mobile-split-add-search" data-ring="container" :placeholder="zh ? '搜索会话或机器…' : 'Search conversations or machines…'" /></label>
      <button v-for="row in filtered" :key="scopeKey(row.scope)" type="button" data-test="mobile-split-add-pick" @click="pick(row.scope)">
        <AgentIcon :driver="row.driver" :title="row.title" :size="16" />
        <span><strong>{{ row.title }}</strong><small>{{ row.instanceName }}</small></span>
        <Plus :size="15" />
      </button>
      <p v-if="!filtered.length" class="split-empty" data-test="mobile-split-add-empty">{{ zh ? "没有可添加的会话" : "No conversations available" }}</p>
    </section>
  </MobileSheet>
</template>

<style scoped>
.split-open, .split-add { padding: 0.25rem 0.375rem 0.5rem; }
.split-open + .split-add { margin-top: 0.375rem; border-top: 1px solid var(--border); }
.split-open h3, .split-add h3 { margin: 0; padding: 0.5rem 0.375rem 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; }
.split-row { display: flex; align-items: center; gap: 0.25rem; border-radius: 0.5rem; }
.split-row.current { background: var(--bg); }
.split-row > button:first-child { display: flex; min-width: 0; min-height: 3rem; flex: 1; align-items: center; gap: 0.625rem; padding: 0.5rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; }
.split-row span, .split-add > button span { display: flex; min-width: 0; flex: 1; flex-direction: column; }
.split-row strong, .split-add strong { overflow: hidden; font-size: 0.8125rem; text-overflow: ellipsis; white-space: nowrap; }
.split-row small, .split-add small { overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.split-current { flex: none !important; color: var(--accent); font-size: 0.625rem; font-weight: 700; text-transform: uppercase; }
.split-close { display: grid; width: 2.75rem; height: 2.75rem; flex: none; place-items: center; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.split-close:hover { color: var(--danger); }
.split-search { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; margin: 0.25rem 0 0.375rem; padding: 0 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg-muted); transition: border-color var(--dur-base) var(--ease); }
.split-search:focus-within { border-color: color-mix(in srgb, var(--fg) 30%, var(--border)); }
.split-search input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.875rem; }
.split-add > button { display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 3rem; padding: 0.5rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; }
.split-add > button:hover { background: var(--bg); }
.split-empty { margin: 0; padding: 1.25rem 0.5rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
</style>
