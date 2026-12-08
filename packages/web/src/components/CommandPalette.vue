<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Command, MessageSquare, Search } from "lucide-vue-next";
import type { ThreadScope, ThreadEngine } from "../thread/store";
import { scopeKey } from "../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost, type WorkbenchCommandEntry } from "../thread/plugin-ui";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{ store: ThreadEngine; locale?: string }>();
const emit = defineEmits<{ close: []; "select-scope": [scope: ThreadScope] }>();

const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const query = ref("");
const active = ref(0);
const input = ref<HTMLInputElement | null>(null);
const loading = ref(false);
let previouslyFocused: HTMLElement | null = null;
let loadEpoch = 0;

interface Row {
  key: string;
  title: string;
  kind: string;
  instanceName: string;
  description?: string;
  shortcut?: string;
  scope?: ThreadScope;
  command?: WorkbenchCommandEntry;
}

function matches(row: Row, terms: string[]): boolean {
  if (!terms.length) return true;
  const haystack = [
    row.title,
    row.kind,
    row.instanceName,
    row.description ?? "",
    row.shortcut ?? "",
    row.scope?.threadId ?? "",
    ...(row.command?.keywords ?? []),
  ].join(" ").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

const rows = computed<Row[]>(() => {
  const instances = props.store.data.remoteInstances;
  const threadRows: Row[] = instances.flatMap((instance) => props.store.threadsFor(instance.instanceId).map((thread) => ({
    key: scopeKey({ instanceId: instance.instanceId, threadId: thread.id }),
    scope: { instanceId: instance.instanceId, threadId: thread.id },
    title: thread.title || thread.id,
    kind: thread.kind,
    instanceName: props.store.instanceNameFor(instance.instanceId),
  })));
  const commandRows: Row[] = (host?.visibleCommands(host.getState()) ?? []).map((command) => ({
    key: `plugin:${command.pluginId}:${command.id}`,
    title: command.label,
    kind: command.category ?? "command",
    instanceName: command.pluginId,
    description: command.description,
    shortcut: command.shortcut,
    command,
  }));
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return [...threadRows, ...commandRows].filter((row) => matches(row, terms));
});

function clampActive(): void {
  if (active.value >= rows.value.length) active.value = Math.max(0, rows.value.length - 1);
}

function close(): void {
  emit("close");
}

function openScope(scope: ThreadScope): void {
  emit("select-scope", scope);
  emit("close");
}

function choose(row: Row): void {
  if (row.command && host) void host.runCommand(row.command, { state: host.getState() });
  else if (row.scope) emit("select-scope", row.scope);
  emit("close");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    event.preventDefault();
    close();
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

async function refresh(): Promise<void> {
  const current = ++loadEpoch;
  loading.value = true;
  try {
    await props.store.loadRemoteInstances(true);
  } catch {
    // Keep whatever instances are already cached; the search still works.
  }
  const instances = [...props.store.data.remoteInstances];
  await Promise.allSettled(instances.map((instance) =>
    props.store.loadThreads({ instanceId: instance.instanceId, limit: 200 }),
  ));
  if (current === loadEpoch) loading.value = false;
}

const paletteContext = computed(() => ({
  store: props.store,
  query: query.value,
  rows: rows.value,
  loading: loading.value,
  active: active.value,
  close,
  openScope,
  refresh,
  run: choose,
}));
const paletteContextKey = computed(() => [
  query.value,
  loading.value,
  active.value,
  rows.value.map((row) => row.key).join(","),
].join("|"));

watch(rows, clampActive, { flush: "post" });
onMounted(() => {
  previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Focus must never wait for any instance: a slow or hung thread list would
  // otherwise leave the user's keystrokes in the composer behind the panel.
  void nextTick(() => input.value?.focus());
  void refresh();
});
onBeforeUnmount(() => {
  loadEpoch += 1;
  previouslyFocused?.focus();
});
</script>

<template>
  <PluginSlot name="command-palette" replace :context="paletteContext" :context-key="paletteContextKey">
    <div class="palette-scrim" data-test="command-palette" role="dialog" aria-modal="true" :aria-label="locale?.startsWith('zh') ? '快速跳转' : 'Quick jump'" @click.self="close">
      <div class="palette-panel" @keydown="onKeydown">
        <div class="palette-search">
          <Search :size="16" aria-hidden="true" />
          <input
            ref="input"
            v-model="query"
            data-test="command-palette-input"
            data-ring="container"
            :placeholder="locale?.startsWith('zh') ? '搜索所有机器上的会话与命令…' : 'Search threads and commands across every machine…'"
            @input="active = 0; clampActive()"
          />
          <kbd>Esc</kbd>
        </div>
        <ul class="palette-list">
          <li v-for="(row, index) in rows" :key="row.key">
            <button
              type="button"
              class="palette-row"
              :class="{ active: index === active }"
              data-test="command-palette-row"
              :data-plugin-command="row.command ? `${row.command.pluginId}:${row.command.id}` : undefined"
              @mouseenter="active = index"
              @click="choose(row)"
            >
              <Command v-if="row.command" :size="14" aria-hidden="true" />
              <MessageSquare v-else :size="14" aria-hidden="true" />
              <span class="palette-title">{{ row.title }}</span>
              <span v-if="row.description" class="palette-description" :title="row.description">{{ row.description }}</span>
              <span class="palette-kind">{{ row.kind }}</span>
              <span class="palette-instance">{{ row.instanceName }}</span>
              <kbd v-if="row.shortcut" class="palette-shortcut">{{ row.shortcut }}</kbd>
            </button>
          </li>
          <li v-if="loading" class="palette-empty">{{ locale?.startsWith('zh') ? '正在加载…' : 'Loading…' }}</li>
          <li v-else-if="!rows.length" class="palette-empty">{{ locale?.startsWith('zh') ? '没有匹配的会话或命令' : 'No matching threads or commands' }}</li>
        </ul>
      </div>
    </div>
  </PluginSlot>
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
.palette-description { max-width: 14rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); font-size: 0.75rem; }
.palette-kind, .palette-instance { max-width: 9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; }
.palette-kind { color: var(--accent); }
.palette-shortcut { flex: 0 0 auto; padding: 0.125rem 0.375rem; border: 1px solid var(--border); border-radius: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.palette-empty { padding: 1.25rem 0.75rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
@media (max-width: 640px) {
  .palette-description, .palette-instance { display: none; }
}
</style>
