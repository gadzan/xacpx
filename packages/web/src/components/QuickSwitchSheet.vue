<script setup lang="ts">
import { computed, ref } from "vue";
import { Check, Search } from "lucide-vue-next";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import AgentIcon from "./AgentIcon.vue";
import MobileSheet from "./MobileSheet.vue";

const props = withDefaults(defineProps<{ store: ThreadEngine; locale?: string; activeScope?: ThreadScope | null }>(), { locale: "en", activeScope: null });
const emit = defineEmits<{ close: []; "select-scope": [scope: ThreadScope] }>();
const query = ref("");
const zh = computed(() => props.locale.startsWith("zh"));

const recent = computed(() => props.store.data.recentThreads.map((entry) => ({
  scope: { instanceId: entry.instanceId, threadId: entry.threadId },
  title: entry.title,
  kind: entry.kind,
  driver: entry.driver,
  instanceName: props.store.instanceNameFor(entry.instanceId),
})));
const all = computed(() => {
  const seen = new Set(recent.value.map((entry) => scopeKey(entry.scope)));
  return props.store.data.remoteInstances.flatMap((instance) => props.store.threadsFor(instance.instanceId)
    .filter((thread) => !seen.has(scopeKey({ instanceId: instance.instanceId, threadId: thread.id })))
    .map((thread) => ({
      scope: { instanceId: instance.instanceId, threadId: thread.id },
      title: thread.title || thread.id,
      kind: thread.kind,
      driver: thread.executionDriver,
      instanceName: props.store.instanceNameFor(instance.instanceId),
    })));
});
const filteredRecent = computed(() => filterRows(recent.value));
const filteredAll = computed(() => filterRows(all.value));

function filterRows<T extends { title: string; kind: string; instanceName: string }>(rows: T[]): T[] {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return rows;
  return rows.filter((row) => {
    const haystack = `${row.title} ${row.kind} ${row.instanceName}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
function current(scope: ThreadScope): boolean {
  return props.activeScope ? scopeKey(scope) === scopeKey(props.activeScope) : false;
}
function pick(scope: ThreadScope): void {
  emit("select-scope", scope);
  emit("close");
}
</script>

<template>
  <MobileSheet :title="zh ? '快速切换' : 'Quick switch'" test-id="quick-switch-sheet" :locale="locale" @close="emit('close')">
    <label class="quick-search">
      <Search :size="16" aria-hidden="true" />
      <input v-model="query" type="search" data-test="quick-switch-search" data-ring="container" :placeholder="zh ? '搜索会话、类型或机器…' : 'Search conversations, kind or machine…'" />
    </label>

    <section v-if="filteredRecent.length" class="quick-section">
      <h3>{{ zh ? "最近打开" : "Recently opened" }}</h3>
      <button v-for="row in filteredRecent" :key="scopeKey(row.scope)" type="button" data-test="quick-switch-recent" :aria-current="current(row.scope) ? 'true' : undefined" @click="pick(row.scope)">
        <AgentIcon :driver="row.driver" :title="row.title" :size="16" />
        <span class="quick-main"><strong>{{ row.title }}</strong><small>{{ row.kind }} · {{ row.instanceName }}</small></span>
        <Check v-if="current(row.scope)" :size="16" />
      </button>
    </section>

    <section v-if="filteredAll.length" class="quick-section">
      <h3>{{ zh ? "全部会话" : "All conversations" }}</h3>
      <button v-for="row in filteredAll" :key="scopeKey(row.scope)" type="button" data-test="quick-switch-all" :aria-current="current(row.scope) ? 'true' : undefined" @click="pick(row.scope)">
        <AgentIcon :driver="row.driver" :title="row.title" :size="16" />
        <span class="quick-main"><strong>{{ row.title }}</strong><small>{{ row.kind }} · {{ row.instanceName }}</small></span>
        <Check v-if="current(row.scope)" :size="16" />
      </button>
    </section>
    <p v-if="!filteredRecent.length && !filteredAll.length" class="quick-empty" data-test="quick-switch-empty">{{ zh ? "没有匹配的会话" : "No matching conversations" }}</p>
  </MobileSheet>
</template>

<style scoped>
.quick-search { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; margin: 0.25rem 0.375rem 0.5rem; padding: 0 0.75rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); color: var(--fg-muted); transition: border-color var(--dur-base) var(--ease); }
.quick-search:focus-within { border-color: color-mix(in srgb, var(--fg) 30%, var(--border)); }
.quick-search input { min-width: 0; flex: 1; border: 0; outline: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.875rem; }
.quick-section + .quick-section { margin-top: 0.5rem; }
.quick-section h3 { margin: 0; padding: 0.5rem 0.75rem 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.quick-section button { display: flex; align-items: center; gap: 0.625rem; width: 100%; min-height: 3.25rem; padding: 0.5rem 0.75rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); text-align: left; font: inherit; cursor: pointer; }
.quick-section button:hover, .quick-section button[aria-current="true"] { background: var(--bg); }
.quick-section button[aria-current="true"] { color: var(--accent); }
.quick-main { display: flex; min-width: 0; flex: 1; flex-direction: column; }
.quick-main strong { overflow: hidden; font-size: 0.8125rem; text-overflow: ellipsis; white-space: nowrap; }
.quick-main small { overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.quick-empty { margin: 0; padding: 2rem 1rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
</style>
