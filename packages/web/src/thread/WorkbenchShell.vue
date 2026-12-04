<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Blocks, PanelLeftClose, PanelLeftOpen, Plus, TerminalSquare, X } from "lucide-vue-next";
import type { ThreadScope, ThreadEngine } from "./store";
import { scopeKey, useThreadStore } from "./store";
import { useIsMobile } from "../lib/use-dropdown";
import ThreadPane from "./ThreadPane.vue";
import ThreadSidebar from "./ThreadSidebar.vue";
import ThreadDialog from "./ThreadDialog.vue";
import PluginsPanel from "./PluginsPanel.vue";

type CreateKind = "session" | "direct" | "group";
type ToolKind = "terminal" | "desktop";

const props = defineProps<{
  store?: ThreadEngine;
  initialPanes?: ThreadScope[];
  autoLoad?: boolean;
}>();

const emit = defineEmits<{
  "active-scope": [scope: ThreadScope | null];
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const isMobile = useIsMobile();
const panes = ref<ThreadScope[]>(props.initialPanes ? [...props.initialPanes] : []);
const focused = ref(0);
const sidebarCollapsed = ref(false);
const mobileSidebarOpen = ref(false);
const pluginsOpen = ref(false);
const tool = ref<ToolKind | null>(null);
const dragFrom = ref<number | null>(null);
const dialogOpen = ref(false);
const dialogKind = ref<CreateKind>("session");
const dialogInstanceId = ref("");

const activeScope = computed(() => panes.value[focused.value] ?? null);
const activeTitle = computed(() => {
  const scope = activeScope.value;
  return scope ? store.pane(scope)?.thread?.title ?? scope.threadId : "Workbench";
});
const hasPanes = computed(() => panes.value.length > 0);
const sidebarVisible = computed(() => isMobile.value ? mobileSidebarOpen.value : !sidebarCollapsed.value);

watch(activeScope, (scope) => emit("active-scope", scope), { immediate: true });

watch(isMobile, (mobile) => {
  if (!mobile) mobileSidebarOpen.value = false;
});

function sameScope(left: ThreadScope, right: ThreadScope): boolean {
  return scopeKey(left) === scopeKey(right);
}

function focus(index: number): void {
  if (index < 0 || index >= panes.value.length) return;
  focused.value = index;
}

function openScope(scope: ThreadScope, split: boolean): void {
  const existing = panes.value.findIndex((candidate) => sameScope(candidate, scope));
  if (existing >= 0) {
    focus(existing);
  } else if (split || panes.value.length === 0) {
    panes.value = [...panes.value, scope];
    focused.value = panes.value.length - 1;
  } else {
    const next = [...panes.value];
    next[focused.value] = scope;
    panes.value = next;
  }
  if (isMobile.value) mobileSidebarOpen.value = false;
}

function closePane(index: number): void {
  const next = panes.value.filter((_, candidate) => candidate !== index);
  panes.value = next;
  if (next.length === 0) {
    focused.value = 0;
  } else if (index < focused.value) {
    focused.value -= 1;
  } else if (focused.value >= next.length) {
    focused.value = next.length - 1;
  }
}

function onDragStart(index: number): void {
  dragFrom.value = index;
}

function onDrop(index: number): void {
  const from = dragFrom.value;
  dragFrom.value = null;
  if (from === null || from === index) return;
  const next = [...panes.value];
  const [moved] = next.splice(from, 1);
  next.splice(index, 0, moved);
  panes.value = next;
  focused.value = index;
}

function openCreate(kind: CreateKind = "session", instanceId?: string): void {
  dialogKind.value = kind;
  dialogInstanceId.value = instanceId ?? activeScope.value?.instanceId ?? store.data.remoteInstances[0]?.instanceId ?? "";
  dialogOpen.value = true;
}

function created(payload: { scope: ThreadScope }): void {
  openScope(payload.scope, true);
  dialogOpen.value = false;
}

function openTool(next: ToolKind): void {
  tool.value = tool.value === next ? null : next;
}
</script>

<template>
  <div class="workbench-shell" data-test="workbench-shell" :class="{ 'sidebar-collapsed': sidebarCollapsed && !isMobile }">
    <div
      v-if="isMobile && mobileSidebarOpen"
      class="workbench-backdrop"
      data-test="workbench-sidebar-backdrop"
      @click="mobileSidebarOpen = false"
    />
    <div class="workbench-sidebar" :class="{ 'is-open': sidebarVisible, 'is-mobile': isMobile }" data-test="workbench-sidebar-host">
      <ThreadSidebar
        :store="store"
        :active-scope="activeScope"
        @open="openScope($event.scope, $event.split)"
        @create="openCreate($event.kind, $event.instanceId)"
      />
    </div>

    <main class="workbench-main">
      <header class="workbench-toolbar">
        <div class="workbench-toolbar-group">
          <button
            type="button"
            class="workbench-icon"
            data-test="workbench-sidebar-toggle"
            :aria-label="sidebarVisible ? 'Hide sidebar' : 'Show sidebar'"
            @click="isMobile ? mobileSidebarOpen = !mobileSidebarOpen : sidebarCollapsed = !sidebarCollapsed"
          >
            <PanelLeftClose v-if="sidebarVisible" :size="17" />
            <PanelLeftOpen v-else :size="17" />
          </button>
          <span class="workbench-title" data-test="workbench-title">{{ activeTitle }}</span>
        </div>

        <nav v-if="panes.length > 1" class="workbench-pane-tabs" aria-label="Open panes">
          <button
            v-for="(scope, index) in panes"
            :key="scopeKey(scope)"
            type="button"
            class="workbench-pane-tab"
            :class="{ active: focused === index }"
            :data-test="`workbench-pane-tab-${index}`"
            @click="focus(index)"
          >
            {{ store.pane(scope)?.thread?.title ?? scope.threadId }}
          </button>
        </nav>

        <div class="workbench-toolbar-group">
          <button
            v-if="$slots.terminal"
            type="button"
            class="workbench-icon"
            :class="{ active: tool === 'terminal' }"
            data-test="workbench-tool-terminal"
            aria-label="Toggle terminal"
            @click="openTool('terminal')"
          ><TerminalSquare :size="16" /></button>
          <button
            v-if="$slots.desktop"
            type="button"
            class="workbench-icon"
            :class="{ active: tool === 'desktop' }"
            data-test="workbench-tool-desktop"
            aria-label="Toggle desktop"
            @click="openTool('desktop')"
          ><Blocks :size="16" /></button>
          <button
            type="button"
            class="workbench-icon"
            :class="{ active: pluginsOpen }"
            data-test="workbench-plugins-toggle"
            aria-label="Toggle plugins panel"
            @click="pluginsOpen = !pluginsOpen"
          ><Blocks :size="16" /></button>
          <button type="button" class="workbench-new" data-test="workbench-new" @click="openCreate('session')">
            <Plus :size="15" /> New
          </button>
        </div>
      </header>

      <div class="workbench-body">
        <div v-if="!hasPanes" class="workbench-empty" data-test="workbench-empty">
          <h2>Open a thread</h2>
          <p>Choose a thread from the sidebar, or start a new one.</p>
          <button type="button" class="workbench-new" @click="openCreate('session')"><Plus :size="15" /> New session</button>
        </div>

        <div v-else class="workbench-panes" :class="{ 'is-mobile': isMobile }">
          <section
            v-for="(scope, index) in panes"
            :key="scopeKey(scope)"
            class="workbench-pane"
            :class="{ focused: focused === index, dragging: dragFrom === index }"
            :data-test="`workbench-pane-${index}`"
            @click="focus(index)"
            @dragover.prevent
            @drop.prevent="onDrop(index)"
          >
            <header
              class="workbench-pane-bar"
              draggable="true"
              @dragstart="onDragStart(index)"
              @dragend="dragFrom = null"
            >
              <span class="workbench-drag" aria-hidden="true">⋮⋮</span>
              <span class="workbench-pane-title">{{ store.pane(scope)?.thread?.title ?? scope.threadId }}</span>
              <button
                type="button"
                class="workbench-icon danger"
                :data-test="`workbench-pane-close-${index}`"
                aria-label="Close pane"
                @click.stop="closePane(index)"
              ><X :size="14" /></button>
            </header>
            <ThreadPane :scope="scope" :store="store" :auto-load="props.autoLoad" />
          </section>
        </div>

        <section v-if="tool" class="workbench-tool-panel" :data-test="`workbench-tool-panel-${tool}`">
          <header class="workbench-tool-panel-header">
            <strong>{{ tool === "terminal" ? "Terminal" : "Desktop" }}</strong>
            <button type="button" class="workbench-icon" aria-label="Close tool panel" @click="tool = null"><X :size="14" /></button>
          </header>
          <div class="workbench-tool-panel-body">
            <slot v-if="tool === 'terminal'" name="terminal" :scope="activeScope" />
            <slot v-else name="desktop" :scope="activeScope" />
          </div>
        </section>
      </div>
    </main>

    <aside v-if="pluginsOpen" class="workbench-plugins" data-test="workbench-plugins">
      <button type="button" class="workbench-plugins-close" aria-label="Close plugins panel" @click="pluginsOpen = false">
        <X :size="16" />
      </button>
      <PluginsPanel :store="store" :instance-id="activeScope?.instanceId" />
    </aside>

    <ThreadDialog
      :open="dialogOpen"
      :kind="dialogKind"
      :instance-id="dialogInstanceId || undefined"
      :store="store"
      @close="dialogOpen = false"
      @created="created"
    />
  </div>
</template>

<style scoped>
.workbench-shell {
  position: relative;
  display: flex;
  min-width: 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
}
.workbench-sidebar {
  width: 18rem;
  flex: none;
  min-height: 0;
  overflow: hidden;
  transition: width 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.workbench-shell.sidebar-collapsed .workbench-sidebar {
  width: 0;
}
.workbench-backdrop {
  position: fixed;
  inset: 0;
  z-index: 30;
  background: color-mix(in srgb, var(--bg) 50%, transparent);
}
.workbench-main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.workbench-toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.workbench-toolbar-group {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.workbench-title {
  max-width: 22rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  font-weight: 600;
}
.workbench-pane-tabs {
  display: flex;
  gap: 0.125rem;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.workbench-pane-tab {
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.3125rem 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  max-width: 10rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.workbench-pane-tab.active {
  background: var(--bg);
  color: var(--fg);
}
.workbench-icon {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.workbench-icon:hover,
.workbench-icon.active {
  background: var(--bg);
  color: var(--fg);
}
.workbench-icon.danger:hover {
  color: var(--danger);
}
.workbench-new {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.3125rem 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.workbench-new:hover {
  background: var(--bg);
}
.workbench-body {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
}
.workbench-empty {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 0.5rem;
  flex: 1;
  padding: 2rem;
  text-align: center;
  color: var(--fg-muted);
}
.workbench-empty h2 {
  margin: 0;
  color: var(--fg);
  font-size: 1.125rem;
}
.workbench-empty p {
  margin: 0 0 0.5rem;
  font-size: 0.8125rem;
}
.workbench-panes {
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
  gap: 1px;
  background: var(--border);
}
.workbench-pane {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
  outline: 0 solid transparent;
  transition: outline-color 150ms ease;
}
.workbench-pane.focused {
  outline: 2px solid color-mix(in srgb, var(--accent) 35%, transparent);
  outline-offset: -2px;
}
.workbench-pane.dragging {
  opacity: 0.6;
}
.workbench-pane-bar {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  padding: 0 0.375rem;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.workbench-drag {
  color: var(--fg-muted);
  font-size: 0.6875rem;
  letter-spacing: -0.15em;
  cursor: grab;
}
.workbench-pane-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
}
.workbench-plugins {
  position: relative;
  flex: none;
  width: min(24rem, 38vw);
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--surface);
}
.workbench-plugins-close {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  z-index: 1;
  display: inline-grid;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg-muted);
  cursor: pointer;
}
.workbench-tool-panel {
  flex: none;
  display: flex;
  flex-direction: column;
  height: min(22rem, 42%);
  border-top: 1px solid var(--border);
  background: var(--surface);
}
.workbench-tool-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 2rem;
  padding: 0 0.5rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.workbench-tool-panel-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
@media (max-width: 1023px) {
  .workbench-sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 40;
    width: min(20rem, 86vw);
    transform: translateX(-100%);
    transition: transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
    box-shadow: 1rem 0 3rem color-mix(in srgb, var(--bg) 55%, transparent);
  }
  .workbench-sidebar.is-open {
    transform: translateX(0);
  }
  .workbench-panes.is-mobile .workbench-pane {
    display: none;
  }
  .workbench-panes.is-mobile .workbench-pane.focused {
    display: flex;
  }
  .workbench-title {
    max-width: 10rem;
  }
  .workbench-plugins {
    position: fixed;
    inset: 0 0 0 auto;
    z-index: 45;
    width: min(26rem, 92vw);
  }
  .workbench-tool-panel {
    height: 45%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .workbench-sidebar,
  .workbench-pane {
    transition: none;
  }
}
</style>
