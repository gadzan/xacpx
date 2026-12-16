<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Bot, Hash, MessageSquare, Users, X } from "lucide-vue-next";
import { resolveThreadLocale } from "../thread/text";

export interface WindowTabItem {
  key: string;
  title: string;
  kind?: "session" | "direct" | "group" | "topic";
  hint?: string;
  dirty?: boolean;
  activity?: "running" | "pending" | null;
}

const props = defineProps<{
  tabs: WindowTabItem[];
  activeKey: string | null;
  locale?: string;
}>();

const emit = defineEmits<{
  select: [key: string];
  close: [key: string];
  "close-others": [key: string];
  "close-all": [];
  reorder: [payload: { from: number; to: number }];
}>();

const MENU_MARGIN = 8;

const scroller = ref<HTMLElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const menuKey = ref<string | null>(null);
const menuX = ref(0);
const menuY = ref(0);
const draggingKey = ref<string | null>(null);
const overKey = ref<string | null>(null);

const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
const labels = computed(() => (zh.value
  ? {
    closeTab: "关闭标签页",
    closeOthers: "关闭其他",
    closeAll: "关闭全部",
    running: "运行中",
    pending: "等待中",
    dirty: "未保存",
    closeNamed: (name: string) => `关闭 ${name}`,
    tabList: "窗口标签页",
  }
  : {
    closeTab: "Close tab",
    closeOthers: "Close others",
    closeAll: "Close all",
    running: "Running",
    pending: "Pending",
    dirty: "Unsaved",
    closeNamed: (name: string) => `Close ${name}`,
    tabList: "Window tabs",
  }));

const menuTab = computed(() => (menuKey.value === null
  ? null
  : props.tabs.find((tab) => tab.key === menuKey.value) ?? null));

function iconFor(tab: WindowTabItem) {
  if (tab.kind === "direct") return Bot;
  if (tab.kind === "group") return Users;
  if (tab.kind === "topic") return Hash;
  return MessageSquare;
}

function fullTitle(tab: WindowTabItem): string {
  return tab.hint || tab.title;
}

function closeLabel(tab: WindowTabItem): string {
  return labels.value.closeNamed(tab.title);
}

function activityLabel(activity: "running" | "pending"): string {
  return activity === "running" ? labels.value.running : labels.value.pending;
}

function select(key: string): void {
  emit("select", key);
}

function onAuxClick(event: MouseEvent, key: string): void {
  if (event.button !== 1) return;
  event.preventDefault();
  emit("close", key);
}

function onKeydown(event: KeyboardEvent, index: number): void {
  if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
    event.preventDefault();
    const buttons = Array.from(
      scroller.value?.querySelectorAll<HTMLElement>('[data-test="workbench-window-tab"] .window-tab-main') ?? [],
    );
    const next = buttons[index + (event.key === "ArrowRight" ? 1 : -1)];
    next?.focus();
    return;
  }
  if (event.key === "Delete"
    || ((event.metaKey || event.ctrlKey || event.altKey) && event.key.toLowerCase() === "w")) {
    event.preventDefault();
    emit("close", props.tabs[index].key);
  }
}

function onDragStart(event: DragEvent, key: string): void {
  draggingKey.value = key;
  overKey.value = key;
  event.dataTransfer?.setData("text/x-xacpx-window-tab", key);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function onDragOver(event: DragEvent, key: string): void {
  event.preventDefault();
  overKey.value = key;
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
}

function onDrop(event: DragEvent, targetKey: string): void {
  event.preventDefault();
  const dragged = draggingKey.value
    ?? (typeof event.dataTransfer?.getData === "function"
      ? event.dataTransfer.getData("text/x-xacpx-window-tab")
      : "");
  draggingKey.value = null;
  overKey.value = null;
  if (!dragged || dragged === targetKey) return;
  const from = props.tabs.findIndex((tab) => tab.key === dragged);
  const to = props.tabs.findIndex((tab) => tab.key === targetKey);
  if (from < 0 || to < 0 || from === to) return;
  emit("reorder", { from, to });
}

function onDragEnd(): void {
  draggingKey.value = null;
  overKey.value = null;
}

function onWheel(event: WheelEvent): void {
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (!delta) return;
  const element = scroller.value;
  if (!element) return;
  element.scrollLeft += delta;
  event.preventDefault();
}

function closeMenu(): void {
  menuKey.value = null;
}

async function clampMenuPosition(): Promise<void> {
  await nextTick();
  const element = menuEl.value;
  if (!element || menuKey.value === null) return;
  const rect = typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
  const width = Math.max(rect?.width ?? 0, element.offsetWidth || 0);
  const height = Math.max(rect?.height ?? 0, element.offsetHeight || 0);
  const viewportWidth = typeof window === "undefined" ? 0 : window.innerWidth;
  const viewportHeight = typeof window === "undefined" ? 0 : window.innerHeight;
  const maxX = Math.max(MENU_MARGIN, viewportWidth - width - MENU_MARGIN);
  const maxY = Math.max(MENU_MARGIN, viewportHeight - height - MENU_MARGIN);
  menuX.value = Math.min(Math.max(MENU_MARGIN, menuX.value), maxX);
  menuY.value = Math.min(Math.max(MENU_MARGIN, menuY.value), maxY);
}

function openMenu(tab: WindowTabItem, event: MouseEvent): void {
  menuKey.value = tab.key;
  menuX.value = event.clientX;
  menuY.value = event.clientY;
  void clampMenuPosition();
}

function runMenu(action: "close" | "close-others" | "close-all"): void {
  const key = menuKey.value;
  closeMenu();
  if (action === "close-all") {
    emit("close-all");
    return;
  }
  if (key === null) return;
  if (action === "close") emit("close", key);
  else emit("close-others", key);
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || menuKey.value === null) return;
  event.preventDefault();
  closeMenu();
}

function onWindowPointerDown(event: PointerEvent): void {
  if (menuKey.value === null) return;
  const target = event.target;
  const menu = menuEl.value;
  if (menu && target instanceof Node && (target === menu || menu.contains(target))) return;
  closeMenu();
}

async function revealActive(): Promise<void> {
  await nextTick();
  const key = props.activeKey;
  if (key === null) return;
  const root = scroller.value;
  if (!root) return;
  const tabs = Array.from(root.querySelectorAll<HTMLElement>('[data-test="workbench-window-tab"]'));
  const active = tabs.find((element) => element.dataset.scopeKey === key);
  if (active && typeof active.scrollIntoView === "function") {
    active.scrollIntoView({ inline: "nearest" });
  }
}

watch(() => props.activeKey, () => { void revealActive(); });
watch(() => props.tabs.map((tab) => tab.key).join("\u0000"), () => {
  void revealActive();
  if (menuKey.value !== null && !props.tabs.some((tab) => tab.key === menuKey.value)) closeMenu();
});

onMounted(() => {
  window.addEventListener("keydown", onWindowKeydown);
  window.addEventListener("pointerdown", onWindowPointerDown);
  void revealActive();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown);
  window.removeEventListener("pointerdown", onWindowPointerDown);
});
</script>

<template>
  <div class="window-tab-strip" data-test="workbench-window-tabs" @wheel="onWheel">
    <div
      ref="scroller"
      class="window-tab-scroller"
      role="tablist"
      aria-orientation="horizontal"
      :aria-label="labels.tabList"
    >
      <div
        v-for="(tab, index) in tabs"
        :key="tab.key"
        class="window-tab"
        :class="{
          active: tab.key === activeKey,
          'is-active': tab.key === activeKey,
          dragging: draggingKey === tab.key,
          'is-dragging': draggingKey === tab.key,
          over: overKey === tab.key && draggingKey !== tab.key,
          'is-over': overKey === tab.key && draggingKey !== tab.key,
        }"
        data-test="workbench-window-tab"
        :data-scope-key="tab.key"
        :data-kind="tab.kind || 'session'"
        :data-active="tab.key === activeKey ? 'true' : 'false'"
        :aria-selected="tab.key === activeKey ? 'true' : 'false'"
        role="presentation"
        draggable="true"
        @click="select(tab.key)"
        @auxclick="onAuxClick($event, tab.key)"
        @contextmenu.prevent.stop="openMenu(tab, $event)"
        @dragstart="onDragStart($event, tab.key)"
        @dragover="onDragOver($event, tab.key)"
        @drop="onDrop($event, tab.key)"
        @dragend="onDragEnd"
      >
        <button
          type="button"
          role="tab"
          class="window-tab-main"
          :aria-selected="tab.key === activeKey"
          :aria-label="tab.title"
          :tabindex="tab.key === activeKey ? 0 : -1"
          @click.stop="select(tab.key)"
          @keydown="onKeydown($event, index)"
        >
          <component :is="iconFor(tab)" :size="13" class="window-tab-icon" :title="fullTitle(tab)" />
          <span class="window-tab-label" :title="fullTitle(tab)">{{ tab.title }}</span>
          <span
            v-if="tab.activity"
            class="window-tab-activity"
            :class="tab.activity === 'running' ? 'is-running' : 'is-pending'"
            :data-activity="tab.activity"
            :title="activityLabel(tab.activity)"
          />
          <span
            v-if="tab.dirty"
            class="window-tab-dirty"
            :title="labels.dirty"
          />
        </button>
        <button
          type="button"
          class="window-tab-close"
          data-test="workbench-window-tab-close"
          :title="closeLabel(tab)"
          :aria-label="closeLabel(tab)"
          @click.stop="emit('close', tab.key)"
        ><X :size="12" /></button>
      </div>
    </div>

    <div
      v-if="menuTab"
      ref="menuEl"
      class="window-tab-menu"
      role="menu"
      data-test="workbench-window-tab-menu"
      :style="{ left: `${menuX}px`, top: `${menuY}px` }"
    >
      <button
        type="button"
        role="menuitem"
        class="window-tab-menu-item"
        data-test="workbench-window-menu-close"
        @click="runMenu('close')"
      ><span>{{ labels.closeTab }}</span></button>
      <button
        type="button"
        role="menuitem"
        class="window-tab-menu-item"
        data-test="workbench-window-menu-close-others"
        @click="runMenu('close-others')"
      ><span>{{ labels.closeOthers }}</span></button>
      <button
        type="button"
        role="menuitem"
        class="window-tab-menu-item"
        data-test="workbench-window-menu-close-all"
        @click="runMenu('close-all')"
      ><span>{{ labels.closeAll }}</span></button>
    </div>
  </div>
</template>

<style scoped>
.window-tab-strip {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  height: 2.75rem;
  user-select: none;
  -webkit-touch-callout: none;
}
.window-tab-scroller {
  display: flex;
  align-items: center;
  gap: 0.1875rem;
  flex: 1 1 auto;
  min-width: 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  scroll-behavior: smooth;
}
.window-tab-scroller::-webkit-scrollbar {
  display: none;
}
.window-tab {
  position: relative;
  display: flex;
  align-items: center;
  flex: none;
  min-width: 0;
  max-width: 14rem;
  height: 1.875rem;
  border: 1px solid transparent;
  border-radius: 0.5625rem;
  color: var(--fg-muted);
  cursor: pointer;
  transition:
    background-color var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    box-shadow var(--dur-fast) var(--ease),
    opacity var(--dur-fast) var(--ease);
}
.window-tab:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.window-tab.is-active {
  border-color: var(--hairline-strong);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-select);
}
.window-tab.is-active:hover {
  background: var(--raised);
}
.window-tab.is-dragging {
  opacity: 0.45;
}
.window-tab.is-over {
  background: var(--fill-hover);
  border-color: var(--hairline-strong);
}
.window-tab-main {
  display: flex;
  align-items: center;
  gap: 0.3125rem;
  min-width: 0;
  height: 100%;
  padding: 0 0.375rem 0 0.5625rem;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  transition: transform var(--dur-micro) var(--ease);
}
.window-tab-main:active {
  transform: scale(0.985);
}
.window-tab.is-active .window-tab-main {
  font-weight: 600;
}
.window-tab-main:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: -2px;
}
.window-tab-icon {
  flex: none;
  opacity: 0.8;
}
.window-tab.is-active .window-tab-icon {
  color: var(--accent);
  opacity: 1;
}
.window-tab-label {
  min-width: 0;
  max-width: 11.5rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.window-tab-activity {
  flex: none;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
}
.window-tab-activity.is-running {
  background: var(--accent);
}
.window-tab-activity.is-pending {
  background: var(--warning);
}
.window-tab-dirty {
  flex: none;
  width: 0.3125rem;
  height: 0.3125rem;
  border-radius: 999px;
  background: var(--warning);
}
.window-tab-close {
  display: grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  flex: none;
  margin-right: 0.1875rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  opacity: 0;
  transition:
    opacity var(--dur-fast) var(--ease),
    background-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}
.window-tab.is-active .window-tab-close,
.window-tab:hover .window-tab-close,
.window-tab:focus-within .window-tab-close,
.window-tab:focus-visible .window-tab-close,
.window-tab-close:focus-visible {
  opacity: 1;
}
.window-tab-close:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.window-tab-close:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: -2px;
}
.window-tab-menu {
  position: fixed;
  z-index: 100;
  display: grid;
  min-width: 8rem;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-menu, 0.625rem);
  background: var(--surface);
  box-shadow: var(--shadow-card, 0 8px 24px rgb(0 0 0 / 18%));
}
.window-tab-menu-item {
  padding: 0.375rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease);
}
.window-tab-menu-item:hover {
  background: var(--fill-hover);
}
@media (pointer: coarse) {
  .window-tab {
    height: 2.5rem;
  }
  .window-tab-close {
    width: 2.25rem;
    height: 2.25rem;
    opacity: 1;
  }
  .window-tab-menu-item {
    min-height: 2.75rem;
  }
}
@keyframes window-tab-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
@media (prefers-reduced-motion: no-preference) {
  .window-tab-activity.is-running {
    animation: window-tab-pulse 1.4s ease-in-out infinite;
  }
}
@media (prefers-reduced-motion: reduce) {
  .window-tab-scroller {
    scroll-behavior: auto;
  }
  .window-tab,
  .window-tab-main,
  .window-tab-close,
  .window-tab-menu-item {
    transition: none;
  }
  .window-tab-main:active {
    transform: none;
  }
  .window-tab-activity.is-running {
    animation: none;
  }
}
</style>
