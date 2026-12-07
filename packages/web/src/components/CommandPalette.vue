<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { MessageSquare, Search } from "lucide-vue-next";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";

const props = defineProps<{ store: ThreadEngine; locale?: string }>();
const emit = defineEmits<{ close: []; "select-scope": [scope: ThreadScope] }>();

const query = ref("");
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
const loading = ref(false);
let previouslyFocused: HTMLElement | null = null;

interface Row {
  scope: ThreadScope;
  title: string;
  kind: string;
  instanceName: string;
}

const rows = computed<Row[]>(() => {
  const instances = props.store.data.remoteInstances;
  const all = instances.flatMap((instance) => props.store.threadsFor(instance.instanceId).map((thread) => ({
    scope: { instanceId: instance.instanceId, threadId: thread.id },
    title: thread.title || thread.id,
    kind: thread.kind,
    instanceName: props.store.instanceNameFor(instance.instanceId),
  })));
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return all;
  return all.filter((row) => {
    const haystack = `${row.title} ${row.kind} ${row.instanceName} ${row.scope.threadId}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
});

function clampActive(): void {
  if (active.value >= rows.value.length) active.value = Math.max(0, rows.value.length - 1);
}

function choose(row: Row): void {
  emit("select-scope", row.scope);
  emit("close");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
  } else if (event.key === "ArrowDown") {
    event.preventDefault();
    if (rows.value.length) active.value = Math.min(active.value + 1, rows.value.length - 1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    active.value = Math.max(active.value - 1, 0);
  } else if (event.key === "Enter") {
    event.preventDefault();
    const row = rows.value[active.value];
    if (row) choose(row);
  }
}

onMounted(() => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Focus must never wait for any instance: a slow or hung thread list would
  // otherwise leave the user's keystrokes in the composer behind the panel.
  void nextTick(() => input.value?.focus());
  loading.value = true;
  void (async () => {
    try {
      await props.store.loadRemoteInstances(true);
    } catch {
      // Keep whatever instances are already cached; the search still works.
    }
    await Promise.allSettled(props.store.data.remoteInstances.map((instance) =>
      props.store.loadThreads({ instanceId: instance.instanceId, limit: 200 }),
    ));
    loading.value = false;
  })();
});
onBeforeUnmount(() => previouslyFocused?.focus());
</script>

<template>
  <div class="palette-scrim" data-test="command-palette" role="dialog" aria-modal="true" :aria-label="locale?.startsWith('zh') ? '快速跳转' : 'Quick jump'" @click.self="emit('close')">
    <div class="palette-panel" @keydown="onKeydown">
      <div class="palette-search">
        <Search :size="16" aria-hidden="true" />
        <input
          ref="input"
          v-model="query"
          data-test="command-palette-input"
          :placeholder="locale?.startsWith('zh') ? '搜索所有机器上的会话…' : 'Search threads across every machine…'"
          @input="active = 0; clampActive()"
        />
        <kbd>Esc</kbd>
      </div>
      <ul class="palette-list">
        <li v-for="(row, index) in rows" :key="scopeKey(row.scope)">
          <button
            type="button"
            class="palette-row"
            :class="{ active: index === active }"
            data-test="command-palette-row"
            @mouseenter="active = index"
            @click="choose(row)"
          >
            <MessageSquare :size="14" aria-hidden="true" />
            <span class="palette-title">{{ row.title }}</span>
            <span class="palette-kind">{{ row.kind }}</span>
            <span class="palette-instance">{{ row.instanceName }}</span>
          </button>
        </li>
        <li v-if="loading" class="palette-empty">{{ locale?.startsWith('zh') ? '正在加载…' : 'Loading…' }}</li>
        <li v-else-if="!rows.length" class="palette-empty">{{ locale?.startsWith('zh') ? '没有匹配的会话' : 'No matching threads' }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.palette-scrim {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: min(12vh, 6rem) 1rem 1rem;
  background: color-mix(in srgb, var(--bg) 62%, transparent);
  backdrop-filter: blur(6px);
}
.palette-panel {
  width: min(100%, 40rem);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 24px 80px rgb(0 0 0 / 28%);
}
.palette-search {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-height: 3rem;
  padding: 0 0.875rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
}
.palette-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
}
.palette-search input::placeholder { color: var(--fg-muted); }
.palette-search kbd {
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.palette-list { max-height: min(24rem, 60vh); margin: 0; padding: 0.375rem; overflow-y: auto; list-style: none; }
.palette-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2.75rem;
  padding: 0.5rem 0.625rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  text-align: left;
  cursor: pointer;
}
.palette-row:hover, .palette-row.active { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--fg); }
.palette-title { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.palette-kind, .palette-instance { max-width: 9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; }
.palette-kind { color: var(--accent); }
.palette-empty { padding: 1.25rem 0.75rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
</style>
