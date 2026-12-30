<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Bot, MessageSquare, Users, X } from "lucide-vue-next";
import BotAvatar from "./BotAvatar.vue";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { windowTabButtonId } from "../lib/window-tabs";
import { resolveThreadLocale } from "../thread/text";

export interface WindowTabItem {
  key: string;
  title: string;
  kind?: "session" | "direct" | "group" | "topic";
  hint?: string;
  /** Muted topic subtitle (TOPIC-001 1.1): yields width before the Bot name. */
  subtitle?: string;
  /** Parent Bot avatar (SSOT-resolved by the Shell); topic tabs draw it 20px. */
  avatar?: BotAvatarConfig;
  dirty?: boolean;
  activity?: "running" | "pending" | null;
}

const props = defineProps<{
  tabs: WindowTabItem[];
  activeKey: string | null;
  locale?: string;
  panelIdFor?: (key: string) => string | undefined;
}>();

const emit = defineEmits<{
  select: [key: string];
  close: [key: string];
  "close-others": [key: string];
  "close-all": [];
  reorder: [payload: { from: number; to: number }];
}>();

const MENU_MARGIN = 8;

const rootEl = ref<HTMLElement | null>(null);
const scroller = ref<HTMLElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const menuKey = ref<string | null>(null);
const menuReturnFocusKey = ref<string | null>(null);
const menuX = ref(0);
const menuY = ref(0);
const rovingKey = ref<string | null>(null);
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
    tabActions: "标签页操作",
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
    tabActions: "Tab actions",
  }));

const menuTab = computed(() => (menuKey.value === null
  ? null
  : props.tabs.find((tab) => tab.key === menuKey.value) ?? null));

const focusableKey = computed<string | null>(() => {
  const tabs = props.tabs;
  if (!tabs.length) return null;
  if (rovingKey.value && tabs.some((tab) => tab.key === rovingKey.value)) return rovingKey.value;
  if (props.activeKey && tabs.some((tab) => tab.key === props.activeKey)) return props.activeKey;
  return tabs[0]!.key;
});

function iconFor(tab: WindowTabItem) {
  // Topic tabs are Bot tabs (TOPIC-001 1.1): the parent Bot identity leads.
  // The Hash glyph is retired; a missing avatar falls back to the Bot icon.
  if (tab.kind === "direct" || tab.kind === "topic") return Bot;
  if (tab.kind === "group") return Users;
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

function tabAriaLabel(tab: WindowTabItem): string {
  const parts = [tab.subtitle ? `${tab.title} (${tab.subtitle})` : tab.title];
  if (tab.hint && tab.hint !== tab.title) parts.push(tab.hint);
  if (tab.activity) parts.push(activityLabel(tab.activity));
  if (tab.dirty) parts.push(labels.value.dirty);
  return parts.join(" · ");
}

function tabElements(): HTMLElement[] {
  return Array.from(rootEl.value?.querySelectorAll<HTMLElement>('[data-test="workbench-window-tab"]') ?? []);
}

function focusMain(key: string): void {
  const target = tabElements().find((element) => element.dataset.scopeKey === key);
  const button = target?.querySelector<HTMLElement>(".window-tab-main");
  if (!button) return;
  rovingKey.value = key;
  button.focus({ preventScroll: true });
}

function focusOrderFor(key: string): string[] {
  const tabs = props.tabs;
  const index = tabs.findIndex((tab) => tab.key === key);
  const order: string[] = [];
  if (index >= 0) {
    const next = tabs[index + 1]?.key;
    const previous = tabs[index - 1]?.key;
    if (next) order.push(next);
    if (previous) order.push(previous);
  }
  if (props.activeKey && props.activeKey !== key) order.push(props.activeKey);
  for (const tab of tabs) {
    if (tab.key !== key && !order.includes(tab.key)) order.push(tab.key);
  }
  return order;
}

/** Explicit Shell hook: call after a confirmed close or any focus transfer. */
function focusTab(key?: string | null): boolean {
  const requested = typeof key === "string" && props.tabs.some((tab) => tab.key === key) ? key : null;
  const target = requested
    ?? (props.activeKey && props.tabs.some((tab) => tab.key === props.activeKey) ? props.activeKey : null)
    ?? props.tabs[0]?.key
    ?? null;
  if (!target) {
    rootEl.value?.focus({ preventScroll: true });
    return false;
  }
  focusMain(target);
  return true;
}

/**
 * Complete focus only for a synchronous close: if the parent removed all the
 * expected tabs before the next tick, move focus to the preferred survivor.
 * Async confirmations/cancellations leave no pending state; Shell calls
 * focusTab() explicitly after it decides to finish a close.
 */
function scheduleSyncCloseFocus(removedKeys: string[], targetOrder: string[], autoFocus = true): void {
  if (!autoFocus) return;
  void nextTick(() => {
    const remaining = new Set(props.tabs.map((tab) => tab.key));
    if (removedKeys.some((key) => remaining.has(key))) return;
    if (!props.tabs.length) {
      focusTab(null);
      return;
    }
    const target = targetOrder.find((key) => remaining.has(key))
      ?? (props.activeKey && remaining.has(props.activeKey) ? props.activeKey : null)
      ?? props.tabs[0]!.key;
    focusTab(target);
  });
}

function requestClose(key: string, mode: "single" | "others" = "single", autoFocus = true): void {
  if (mode === "others") {
    const others = props.tabs.filter((tab) => tab.key !== key).map((tab) => tab.key);
    emit("close-others", key);
    scheduleSyncCloseFocus(others, [key, ...focusOrderFor(key)], autoFocus);
    return;
  }
  const order = focusOrderFor(key);
  emit("close", key);
  scheduleSyncCloseFocus([key], order);
}

function focusWasInStrip(): boolean {
  const root = rootEl.value;
  const active = typeof document === "undefined" ? null : document.activeElement;
  return Boolean(root && active instanceof Node && (active === root || root.contains(active)));
}

function closeAll(): void {
  const removed = props.tabs.map((tab) => tab.key);
  emit("close-all");
  scheduleSyncCloseFocus(removed, []);
}

function select(key: string): void {
  emit("select", key);
}

function onTabMouseDown(event: MouseEvent): void {
  // Chromium focuses the under-cursor button during mousedown's default
  // action. Cancel only middle-button mousedown so auxclick still closes the
  // background tab without moving focus out of the composer or terminal.
  if (event.button === 1) event.preventDefault();
}

function onAuxClick(event: MouseEvent, key: string): void {
  if (event.button !== 1) return;
  event.preventDefault();
  // Middle-click on a background tab must not steal focus from the composer
  // or terminal; only hand off when focus was already inside the strip.
  requestClose(key, "single", focusWasInStrip());
}

function moveFocus(index: number): void {
  if (!props.tabs.length) return;
  const bounded = Math.min(Math.max(index, 0), props.tabs.length - 1);
  const tab = props.tabs[bounded];
  if (tab) focusMain(tab.key);
}

function onTabKeydown(event: KeyboardEvent, tab: WindowTabItem, index: number): void {
  if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
    event.preventDefault();
    event.stopPropagation();
    openMenuFromKeyboard(tab);
    return;
  }
  const target = event.target as HTMLElement | null;
  if (!target?.classList.contains("window-tab-main")) {
    if (event.key === "Escape" && menuKey.value !== null) {
      event.preventDefault();
      closeMenu(true);
    }
    return;
  }
  switch (event.key) {
    case "ArrowRight":
      event.preventDefault();
      moveFocus(index + 1);
      break;
    case "ArrowLeft":
      event.preventDefault();
      moveFocus(index - 1);
      break;
    case "Home":
      event.preventDefault();
      moveFocus(0);
      break;
    case "End":
      event.preventDefault();
      moveFocus(props.tabs.length - 1);
      break;
    case "Delete":
      event.preventDefault();
      requestClose(tab.key);
      break;
    default:
      if ((event.metaKey || event.ctrlKey || event.altKey) && event.key.toLowerCase() === "w") {
        event.preventDefault();
        requestClose(tab.key);
      }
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
  if (event.ctrlKey) return;
  const element = scroller.value;
  if (!element || element.scrollWidth <= element.clientWidth) return;
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
  if (!delta) return;
  element.scrollLeft += delta;
  event.preventDefault();
}

function closeMenu(restoreFocus = false): void {
  const returnKey = menuReturnFocusKey.value;
  menuKey.value = null;
  menuReturnFocusKey.value = null;
  if (restoreFocus && returnKey && props.tabs.some((tab) => tab.key === returnKey)) {
    focusMain(returnKey);
  }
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

function menuItems(): HTMLButtonElement[] {
  return Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
}

function focusMenuItem(index: number): void {
  const items = menuItems();
  if (!items.length) return;
  const bounded = ((index % items.length) + items.length) % items.length;
  items[bounded]!.focus({ preventScroll: true });
}

async function positionAndFocusMenu(): Promise<void> {
  await clampMenuPosition();
  if (menuKey.value === null) return;
  focusMenuItem(0);
}

function openMenuAt(tab: WindowTabItem, x: number, y: number): void {
  menuReturnFocusKey.value = tab.key;
  menuKey.value = tab.key;
  menuX.value = x;
  menuY.value = y;
  void positionAndFocusMenu();
}

function openMenu(tab: WindowTabItem, event: MouseEvent): void {
  openMenuAt(tab, event.clientX, event.clientY);
}

function openMenuFromKeyboard(tab: WindowTabItem): void {
  const element = tabElements().find((candidate) => candidate.dataset.scopeKey === tab.key);
  const rect = element && typeof element.getBoundingClientRect === "function"
    ? element.getBoundingClientRect()
    : null;
  openMenuAt(tab, rect ? rect.left + 4 : MENU_MARGIN, rect ? rect.bottom + 4 : MENU_MARGIN);
}

function onMenuKeydown(event: KeyboardEvent): void {
  const items = menuItems();
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  switch (event.key) {
    case "ArrowDown":
      event.preventDefault();
      focusMenuItem(current + 1);
      break;
    case "ArrowUp":
      event.preventDefault();
      focusMenuItem(current - 1);
      break;
    case "Home":
      event.preventDefault();
      focusMenuItem(0);
      break;
    case "End":
      event.preventDefault();
      focusMenuItem(items.length - 1);
      break;
    case "Escape":
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      break;
    case "Tab":
      closeMenu(true);
      break;
  }
}

function runMenu(action: "close" | "close-others" | "close-all"): void {
  const key = menuKey.value;
  if (action === "close-all") {
    closeMenu(true);
    closeAll();
    return;
  }
  if (key === null) return;
  closeMenu(true);
  requestClose(key, action === "close" ? "single" : "others");
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || menuKey.value === null) return;
  event.preventDefault();
  closeMenu(true);
}

function onWindowPointerDown(event: PointerEvent): void {
  if (menuKey.value === null) return;
  const target = event.target;
  const menu = menuEl.value;
  if (menu && target instanceof Node && (target === menu || menu.contains(target))) return;
  closeMenu(false);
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
    active.scrollIntoView({ inline: "nearest", block: "nearest" });
  }
}

watch(() => props.activeKey, (key) => {
  if (key && props.tabs.some((tab) => tab.key === key)) rovingKey.value = key;
  void revealActive();
});

watch(() => props.tabs.map((tab) => tab.key).join("\u0000"), () => {
  if (!props.tabs.some((tab) => tab.key === rovingKey.value)) {
    const active = props.activeKey && props.tabs.some((tab) => tab.key === props.activeKey)
      ? props.activeKey
      : null;
    rovingKey.value = active ?? props.tabs[0]?.key ?? null;
  }
  if (menuKey.value !== null && !props.tabs.some((tab) => tab.key === menuKey.value)) closeMenu(false);
  void revealActive();
}, { flush: "post" });

onMounted(() => {
  rovingKey.value = props.activeKey && props.tabs.some((tab) => tab.key === props.activeKey)
    ? props.activeKey
    : props.tabs[0]?.key ?? null;
  window.addEventListener("keydown", onWindowKeydown);
  window.addEventListener("pointerdown", onWindowPointerDown);
  void revealActive();
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown);
  window.removeEventListener("pointerdown", onWindowPointerDown);
});

defineExpose({ focusTab });
</script>

<template>
  <div
    ref="rootEl"
    class="window-tab-strip"
    data-test="workbench-window-tabs"
    tabindex="-1"
    @wheel="onWheel"
  >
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
        @mousedown="onTabMouseDown"
        @auxclick="onAuxClick($event, tab.key)"
        @contextmenu.prevent.stop="openMenu(tab, $event)"
        @keydown="onTabKeydown($event, tab, index)"
        @dragstart="onDragStart($event, tab.key)"
        @dragover="onDragOver($event, tab.key)"
        @drop="onDrop($event, tab.key)"
        @dragend="onDragEnd"
      >
        <button
          type="button"
          role="tab"
          class="window-tab-main"
          :id="windowTabButtonId(tab.key)"
          :aria-selected="tab.key === activeKey"
          :aria-label="tabAriaLabel(tab)"
          :aria-controls="panelIdFor?.(tab.key)"
          :tabindex="tab.key === focusableKey ? 0 : -1"
          @click.stop="select(tab.key)"
        >
          <BotAvatar
            v-if="(tab.kind === 'direct' || tab.kind === 'topic') && tab.avatar"
            :avatar="tab.avatar"
            :name="tab.title"
            :size="20"
            static
            class="window-tab-avatar"
            aria-hidden="true"
          />
          <component v-else :is="iconFor(tab)" :size="13" class="window-tab-icon" :title="fullTitle(tab)" />
          <span class="window-tab-label" :title="fullTitle(tab)">{{ tab.title }}</span>
          <span v-if="tab.subtitle" class="window-tab-subtitle" :title="fullTitle(tab)">· {{ tab.subtitle }}</span>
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
          :tabindex="tab.key === focusableKey ? 0 : -1"
          @click.stop="requestClose(tab.key)"
        ><X :size="12" /></button>
      </div>
    </div>

    <Transition name="ui-pop">
    <div
      v-if="menuTab"
      ref="menuEl"
      class="window-tab-menu"
      role="menu"
      :aria-label="labels.tabActions"
      data-test="workbench-window-tab-menu"
      :style="{ left: `${menuX}px`, top: `${menuY}px` }"
      @keydown="onMenuKeydown"
    >
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="window-tab-menu-item"
        data-test="workbench-window-menu-close"
        @click="runMenu('close')"
      ><span>{{ labels.closeTab }}</span></button>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="window-tab-menu-item"
        data-test="workbench-window-menu-close-others"
        @click="runMenu('close-others')"
      ><span>{{ labels.closeOthers }}</span></button>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="window-tab-menu-item"
        data-test="workbench-window-menu-close-all"
        @click="runMenu('close-all')"
      ><span>{{ labels.closeAll }}</span></button>
    </div>
    </Transition>
  </div>
</template>

<style scoped>
.window-tab-strip {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  align-items: flex-end;
  min-width: 0;
  height: 100%;
  /* UI-034 pitfall 1: the -1px overlap lives HERE, not on the active tab.
     overflow-x:auto on the scroller would clip a tab-level negative margin;
     lifting it to the strip lets the whole track cover the toolbar border. */
  margin-bottom: -1px;
  border-radius: 0.625rem;
  user-select: none;
  -webkit-touch-callout: none;
}
.window-tab-strip:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: -2px;
}
.window-tab-scroller {
  display: flex;
  align-items: flex-end;
  gap: 0.1875rem;
  flex: 1 1 auto;
  min-width: 0;
  /* Room for the 10px reverse-radius fillets at both ends; no mask fade. */
  padding-inline: 10px;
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
  /* UI-060: background/border/color must settle in the same frame as the
     0ms geometry switch (height, margin, radius, fillets). Animating them
     left a fading white pill on the departing tab and grey-body/white-ear
     on the arriving one. Only drag-related paints keep a transition. */
  transition:
    box-shadow var(--dur-fast) var(--ease),
    opacity var(--dur-fast) var(--ease);
}
.window-tab:not(.is-active):hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.window-tab.is-active {
  --tab-active-bg: var(--raised);
  --tab-active-border: rgb(var(--c-border));
  position: relative;
  z-index: 1;
  height: 2.25rem;
  border-top: 1px solid rgb(var(--c-border));
  border-right: 1px solid rgb(var(--c-border));
  border-bottom: 0;
  border-left: 1px solid rgb(var(--c-border));
  border-radius: 8px 8px 0 0;
  background: var(--tab-active-bg);
  color: var(--fg);
  box-shadow: none;
  /* UI-060: activation is one atomic frame — no colour transition may run
     on the arriving tab (its fillets already switch at 0ms). */
  transition: box-shadow var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease);
}
.dark .window-tab.is-active {
  --tab-active-bg: var(--surface);
  --tab-active-border: var(--hairline);
  border-top-color: var(--hairline);
  border-left-color: var(--hairline);
  border-right-color: var(--hairline);
}
/* UI-045 A + UI-051 C: concentric double fillets. Each 10px cell sits
   outside the active tab's bottom corner; an outer 1px ring in the tab's
   own border colour (var(--tab-active-border)) wraps a canvas-coloured
   inner disc. Cells tuck the full 10px in (left/right: -10px, NO extra -1px)
   so the r in [9px,10px] arc lands tangent on the tab's side edge and the
   inner disc fully covers the bottom 10px of the straight side border —
   at calc(-10px - 1px) that straight segment poked out as a 1px leg. */
.window-tab.is-active::before,
.window-tab.is-active::after {
  content: "";
  position: absolute;
  bottom: 0;
  width: 10px;
  height: 10px;
  pointer-events: none;
}
.window-tab.is-active::before {
  left: -10px;
  background:
    radial-gradient(circle at 0 0, transparent 8.75px, var(--tab-active-border) 9px, var(--tab-active-border) 9.75px, var(--tab-active-bg) 10px);
}
.window-tab.is-active::after {
  right: -10px;
  background:
    radial-gradient(circle at 100% 0, transparent 8.75px, var(--tab-active-border) 9px, var(--tab-active-border) 9.75px, var(--tab-active-bg) 10px);
}
.window-tab.is-dragging {
  opacity: 0.45;
}
.window-tab.is-over {
  box-shadow: inset 2px 0 0 var(--focus);
}
/* Inactive pills float 6px above the bottom line so their top edge aligns
   with the 36px active tab inside the 40px toolbar. */
.window-tab:not(.is-active) {
  margin-bottom: 6px;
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
  flex: none;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.window-tab-subtitle {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 400;
}
.window-tab-avatar {
  flex: none;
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
  box-shadow: var(--shadow-pop);
  transform-origin: top left;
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
.window-tab-menu-item:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: -2px;
  background: var(--fill-hover);
}
@media (pointer: coarse) {
  .window-tab {
    height: 2.5rem;
  }
  /* R2 (UI-037): the active rule (0,2,0) outranks the plain coarse tab rule
     (0,1,0), so restate both heights and cancel the inactive bottom offset
     here — touch tabs all become 40px with aligned top edges. */
  .window-tab.is-active {
    height: 2.5rem;
  }
  .window-tab:not(.is-active) {
    margin-bottom: 0;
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
