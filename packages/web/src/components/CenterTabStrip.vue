<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { FileDiff, FileText, LayoutPanelTop, LoaderCircle, MessageSquare, X } from "lucide-vue-next";
import {
  CENTER_TAB_DROP_END,
  type CenterTabDisplay,
} from "../lib/center-tabs";

/** Additive display fields. The workbench can opt into these without changing
 *  the stored tab shape; tabs that omit them keep the original appearance. */
type CenterTabItem = CenterTabDisplay & {
  running?: boolean;
  unread?: boolean;
};

const props = defineProps<{
  tabs: CenterTabItem[];
  activeId: string;
  locale?: string;
}>();

const emit = defineEmits<{
  select: [id: string];
  close: [id: string];
  reorder: [draggedId: string, targetId: string];
}>();

const { t, locale: i18nLocale } = useI18n();
const zh = computed(() => (props.locale ?? i18nLocale.value).startsWith("zh"));
const statusCopy = computed(() => (zh.value
  ? { running: "运行中", unread: "未读", dirty: "未保存" }
  : { running: "Running", unread: "Unread", dirty: "Unsaved" }));
const scroller = ref<HTMLElement | null>(null);
const tabButtons = ref<HTMLElement[]>([]);
const draggingId = ref<string | null>(null);
const overId = ref<string | null>(null);
const canLeft = ref(false);
const canRight = ref(false);

const maskStyle = computed(() => {
  if (!canLeft.value && !canRight.value) return {};
  const stops = [canLeft.value ? "transparent 0" : "#000 0"];
  if (canLeft.value) stops.push("#000 1.25rem");
  if (canRight.value) stops.push("#000 calc(100% - 1.25rem)");
  stops.push(canRight.value ? "transparent 100%" : "#000 100%");
  const gradient = `linear-gradient(to right, ${stops.join(", ")})`;
  return { maskImage: gradient, webkitMaskImage: gradient };
});

function updateFades(): void {
  const element = scroller.value;
  if (!element) return;
  canLeft.value = element.scrollLeft > 1;
  canRight.value = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
}

function onScroll(): void {
  updateFades();
}

function select(id: string): void {
  emit("select", id);
}

function requestClose(id: string): void {
  const tab = props.tabs.find((entry) => entry.id === id);
  if (!tab?.closable) return;
  emit("close", id);
}

function setTabButton(element: Element | null, index: number): void {
  if (!element) return;
  tabButtons.value[index] = element as HTMLElement;
}

function focusTab(index: number): void {
  const list = tabButtons.value.filter(Boolean);
  const next = list[Math.max(0, Math.min(list.length - 1, index))];
  next?.focus();
  next?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function scrollActiveIntoView(): void {
  const active = tabButtons.value.find((element) => element.getAttribute("aria-selected") === "true");
  const activeTab = active?.parentElement;
  if (activeTab && typeof activeTab.scrollIntoView === "function") {
    activeTab.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function onKeydown(event: KeyboardEvent, index: number): void {
  if (event.key === "ArrowRight") {
    event.preventDefault();
    focusTab(index + 1);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    focusTab(index - 1);
  } else if (event.key === "Delete" || event.key === "Backspace"
    || ((event.metaKey || event.ctrlKey || event.altKey) && event.key.toLowerCase() === "w")) {
    const tab = props.tabs[index];
    if (tab?.closable) {
      event.preventDefault();
      requestClose(tab.id);
    }
  }
}

function onDragStart(event: DragEvent, id: string): void {
  draggingId.value = id;
  overId.value = id;
  event.dataTransfer?.setData("text/x-xacpx-center-tab", id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
}

function onDragOver(event: DragEvent, id: string): void {
  event.preventDefault();
  overId.value = id;
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
}

function onDrop(event: DragEvent, targetId: string): void {
  event.preventDefault();
  const dragged = draggingId.value ?? event.dataTransfer?.getData("text/x-xacpx-center-tab") ?? "";
  draggingId.value = null;
  overId.value = null;
  if (!dragged || dragged === targetId) return;
  const source = props.tabs.find((tab) => tab.id === dragged);
  if (!source || source.kind === "chat") return;
  emit("reorder", dragged, targetId);
}

function onDragEnd(): void {
  draggingId.value = null;
  overId.value = null;
}

function onAuxClick(event: MouseEvent, id: string): void {
  if (event.button !== 1) return;
  event.preventDefault();
  requestClose(id);
}

function iconFor(tab: CenterTabItem) {
  if (tab.kind === "chat") return MessageSquare;
  if (tab.kind === "diff") return FileDiff;
  if (tab.kind === "view") return LayoutPanelTop;
  return FileText;
}

function labelFor(tab: CenterTabItem): string {
  if (tab.kind === "chat") return t("center.chat");
  return tab.title;
}

/** The visible label is deliberately short, so the full identity lives in the
 *  native tooltip: a file path, a diff path with its side, or a view title. */
function fullTitle(tab: CenterTabItem): string {
  return tab.hint || tab.path || tab.title;
}

function statusLabels(tab: CenterTabItem): string[] {
  const copy = statusCopy.value;
  const labels: string[] = [];
  if (tab.running) labels.push(copy.running);
  if (tab.unread) labels.push(copy.unread);
  if (tab.dirty) labels.push(copy.dirty);
  return labels;
}

function tabAriaLabel(tab: CenterTabItem): string {
  return [labelFor(tab), ...statusLabels(tab)].join(" · ");
}

function closeLabel(tab: CenterTabItem): string {
  return t("center.closeTabNamed", { name: labelFor(tab) });
}

watch(() => props.tabs.length, () => nextTick(updateFades));
watch(() => props.activeId, () => nextTick(() => {
  updateFades();
  scrollActiveIntoView();
}));

let resizeObserver: ResizeObserver | null = null;
onBeforeUpdate(() => { tabButtons.value = []; });
onMounted(() => {
  updateFades();
  nextTick(() => {
    updateFades();
    scrollActiveIntoView();
  });
  scroller.value?.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", updateFades);
  if (typeof ResizeObserver !== "undefined" && scroller.value) {
    resizeObserver = new ResizeObserver(updateFades);
    resizeObserver.observe(scroller.value);
  }
});

onBeforeUnmount(() => {
  scroller.value?.removeEventListener("scroll", onScroll);
  window.removeEventListener("resize", updateFades);
  resizeObserver?.disconnect();
  resizeObserver = null;
});
</script>

<template>
  <div class="center-tab-strip" data-test="center-tab-strip">
    <div
      ref="scroller"
      class="center-tab-scroller"
      :style="maskStyle"
      role="tablist"
      aria-orientation="horizontal"
      :aria-label="t('center.tabs')"
    >
      <div
        v-for="(tab, index) in tabs"
        :key="tab.id"
        class="center-tab"
        :class="{
          active: tab.id === activeId,
          dragging: draggingId === tab.id,
          over: overId === tab.id && draggingId !== tab.id,
          running: tab.running,
          unread: tab.unread,
        }"
        :data-test="`center-tab-${tab.kind}`"
        :data-tab-id="tab.id"
        :data-active="tab.id === activeId ? 'true' : 'false'"
        :draggable="tab.kind !== 'chat'"
        :title="fullTitle(tab)"
        @click="select(tab.id)"
        @auxclick="onAuxClick($event, tab.id)"
        @keydown="onKeydown($event, index)"
        @dragstart="onDragStart($event, tab.id)"
        @dragover="onDragOver($event, tab.id)"
        @drop="onDrop($event, tab.id)"
        @dragend="onDragEnd"
      >
        <button
          :ref="(element) => setTabButton(element as Element | null, index)"
          type="button"
          role="tab"
          class="center-tab-main"
          :aria-selected="tab.id === activeId"
          :aria-label="tabAriaLabel(tab)"
          :tabindex="tab.id === activeId ? 0 : -1"
          @click.stop="select(tab.id)"
        >
          <component :is="iconFor(tab)" :size="13" class="center-tab-icon" />
          <span class="center-tab-label">{{ labelFor(tab) }}</span>
          <span
            v-if="tab.running || tab.unread || tab.dirty"
            class="center-tab-status"
            aria-hidden="true"
          >
            <LoaderCircle
              v-if="tab.running"
              :size="11"
              class="center-tab-running"
              data-test="center-tab-running"
              :title="statusCopy.running"
            />
            <span
              v-if="tab.unread"
              class="center-tab-unread"
              data-test="center-tab-unread"
              :title="statusCopy.unread"
            />
            <span
              v-if="tab.dirty"
              class="center-tab-dirty"
              data-test="center-tab-dirty"
              :title="statusCopy.dirty"
            />
          </span>
        </button>
        <button
          v-if="tab.closable"
          type="button"
          class="center-tab-close"
          data-test="center-tab-close"
          :aria-label="closeLabel(tab)"
          :title="closeLabel(tab)"
          @click.stop="requestClose(tab.id)"
        ><X :size="12" /></button>
      </div>
      <div
        class="center-tab-drop-end"
        data-test="center-tab-drop-end"
        @dragover.prevent="overId = CENTER_TAB_DROP_END"
        @drop.prevent="onDrop($event, CENTER_TAB_DROP_END)"
      />
    </div>
  </div>
</template>

<style scoped>
.center-tab-strip {
  display: flex;
  align-items: stretch;
  flex: none;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 38px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
  user-select: none;
  -webkit-touch-callout: none;
}
.center-tab-scroller {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 4px 6px;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}
.center-tab-scroller::-webkit-scrollbar {
  display: none;
}
.center-tab {
  position: relative;
  display: flex;
  align-items: center;
  flex: none;
  height: 28px;
  min-width: 0;
  max-width: 14rem;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-base) var(--ease), border-color var(--dur-base) var(--ease), color var(--dur-fast) var(--ease), box-shadow var(--dur-base) var(--ease), opacity var(--dur-fast) var(--ease);
}
.center-tab:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.center-tab.active {
  border-color: var(--hairline-strong);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-select);
}
.center-tab.active:hover {
  background: var(--raised);
}
.center-tab.dragging {
  opacity: .45;
}
.center-tab.over {
  background: var(--fill-hover);
  border-color: var(--hairline-strong);
}
.center-tab-main {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 26px;
  padding: 0 6px 0 9px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: transform 100ms var(--ease);
}
.center-tab-main:active {
  transform: scale(.985);
}
.center-tab.active .center-tab-main {
  font-weight: 600;
}
.center-tab-main:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: -2px;
}
.center-tab-icon {
  flex: none;
  opacity: .8;
}
.center-tab.active .center-tab-icon {
  color: rgb(var(--c-accent-text));
  opacity: 1;
}
.center-tab-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.center-tab-status {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  margin-left: 1px;
}
.center-tab-running {
  flex: none;
  color: rgb(var(--c-accent-text));
  animation: center-tab-spin .9s linear infinite;
}
.center-tab-unread {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 18%, transparent);
}
.center-tab-dirty {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 999px;
  background: var(--warning);
}
.center-tab-close {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: none;
  margin-right: 3px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  opacity: .55;
  transition: opacity var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.center-tab:hover .center-tab-close,
.center-tab.active .center-tab-close {
  opacity: 1;
}
.center-tab-close:hover {
  background: var(--fill-strong);
  color: var(--fg);
}
.center-tab-close:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 52%, transparent);
  outline-offset: -2px;
  opacity: 1;
}
.center-tab-drop-end {
  min-width: 10px;
  flex: 1;
  align-self: stretch;
  border-radius: 999px;
}
@media (hover: hover) {
  .center-tab:not(.active):not(:hover):not(:focus-within) .center-tab-close {
    opacity: 0;
  }
}
@media (max-width: 720px), (pointer: coarse) {
  .center-tab-strip {
    min-height: 48px;
  }
  .center-tab-scroller {
    gap: 2px;
    padding: 2px 4px;
  }
  .center-tab {
    height: 44px;
    max-width: 11rem;
  }
  .center-tab-main {
    height: 42px;
    padding-left: 10px;
    font-size: 12px;
  }
  .center-tab-close {
    width: 44px;
    height: 44px;
    margin-right: 0;
    opacity: .85;
  }
}
@keyframes center-tab-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .center-tab,
  .center-tab-main,
  .center-tab-close {
    transition: none;
  }
  .center-tab-main:active {
    transform: none;
  }
  .center-tab-running {
    animation: none;
  }
}
</style>
