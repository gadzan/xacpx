<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onBeforeUpdate, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { FileDiff, FileText, LayoutPanelTop, MessageSquare, X } from "lucide-vue-next";
import {
  CENTER_TAB_DROP_END,
  type CenterTabDisplay,
} from "../lib/center-tabs";

const props = defineProps<{
  tabs: CenterTabDisplay[];
  activeId: string;
  locale?: string;
}>();

const emit = defineEmits<{
  select: [id: string];
  close: [id: string];
  reorder: [draggedId: string, targetId: string];
}>();

const { t } = useI18n();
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

function iconFor(tab: CenterTabDisplay) {
  if (tab.kind === "chat") return MessageSquare;
  if (tab.kind === "diff") return FileDiff;
  if (tab.kind === "view") return LayoutPanelTop;
  return FileText;
}

function labelFor(tab: CenterTabDisplay): string {
  if (tab.kind === "chat") return t("center.chat");
  return tab.title;
}

function closeLabel(tab: CenterTabDisplay): string {
  return t("center.closeTabNamed", { name: labelFor(tab) });
}

watch(() => props.tabs.length, () => nextTick(updateFades));
watch(() => props.activeId, () => nextTick(() => {
  updateFades();
  const active = tabButtons.value.find((element) => element.dataset.active === "true");
  active?.scrollIntoView({ block: "nearest", inline: "nearest" });
}));

let resizeObserver: ResizeObserver | null = null;
onBeforeUpdate(() => { tabButtons.value = []; });
onMounted(() => {
  updateFades();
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
        }"
        :data-test="`center-tab-${tab.kind}`"
        :data-tab-id="tab.id"
        :data-active="tab.id === activeId ? 'true' : 'false'"
        :draggable="tab.kind !== 'chat'"
        :title="tab.hint ?? tab.title"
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
          :tabindex="tab.id === activeId ? 0 : -1"
          @click.stop="select(tab.id)"
        >
          <component :is="iconFor(tab)" :size="13" class="center-tab-icon" />
          <span class="center-tab-label">{{ labelFor(tab) }}</span>
          <span v-if="tab.dirty" class="center-tab-dirty" data-test="center-tab-dirty" aria-hidden="true" />
        </button>
        <button
          v-if="tab.closable"
          type="button"
          class="center-tab-close"
          data-test="center-tab-close"
          :aria-label="closeLabel(tab)"
          @click.stop="requestClose(tab.id)"
        ><X :size="11" /></button>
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
  min-width: 0;
  min-height: 34px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
  user-select: none;
  -webkit-touch-callout: none;
}
.center-tab-scroller {
  display: flex;
  align-items: stretch;
  gap: 2px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  padding: 3px 5px 0;
  scrollbar-width: none;
}
.center-tab-scroller::-webkit-scrollbar {
  display: none;
}
.center-tab {
  display: flex;
  align-items: center;
  flex: none;
  min-width: 0;
  max-width: 13rem;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 6px 6px 0 0;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease);
}
.center-tab:hover {
  color: var(--fg);
}
.center-tab.active {
  border-color: var(--border);
  background: var(--bg);
  color: var(--fg);
  box-shadow: var(--shadow-select);
}
.center-tab.active::after {
  position: absolute;
  right: 6px;
  bottom: 0;
  left: 6px;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
  content: "";
}
.center-tab {
  position: relative;
}
.center-tab.dragging {
  opacity: .45;
}
.center-tab.over {
  background: var(--fill-hover);
}
.center-tab-main {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  height: 30px;
  padding: 0 5px 0 8px;
  border: 0;
  border-radius: inherit;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.center-tab.active .center-tab-main {
  font-weight: 600;
}
.center-tab-main:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 50%, transparent);
  outline-offset: -2px;
}
.center-tab-icon {
  flex: none;
  opacity: .8;
}
.center-tab.active .center-tab-icon {
  color: var(--accent);
  opacity: 1;
}
.center-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.center-tab-dirty {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 999px;
  background: var(--accent);
}
.center-tab-close {
  display: grid;
  place-items: center;
  width: 19px;
  height: 19px;
  flex: none;
  margin-right: 3px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  opacity: .55;
  transition: opacity var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease);
}
.center-tab:hover .center-tab-close,
.center-tab.active .center-tab-close {
  opacity: 1;
}
.center-tab-close:hover {
  background: var(--fill-strong);
  color: var(--fg);
}
.center-tab-drop-end {
  min-width: 10px;
  flex: 1;
  border-radius: 4px;
}
@media (max-width: 720px) {
  .center-tab-strip {
    min-height: 38px;
  }
  .center-tab {
    max-width: 10rem;
  }
  .center-tab-main {
    height: 34px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .center-tab,
  .center-tab-close {
    transition: none;
  }
}
</style>
