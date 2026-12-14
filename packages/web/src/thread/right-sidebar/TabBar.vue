<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Maximize2, Minimize2, PanelRightClose, Plus } from "lucide-vue-next";
import { getTabKind, listTabKinds } from "./registry";
import type { RightSidebarTabKind, RightSidebarTabKindMeta, RightSidebarTabState } from "./types";
import AddTabDropdown from "./AddTabDropdown.vue";

const props = defineProps<{
  tabs: RightSidebarTabState[];
  activeTabId: string | null;
  locale?: string;
  maximized: boolean;
  /** Add-menu kinds the host allows right now (defaults to every enabled kind). */
  kinds?: RightSidebarTabKindMeta[];
}>();

const emit = defineEmits<{
  activate: [tabId: string];
  close: [tabId: string];
  "close-others": [tabId: string];
  "close-all": [];
  reorder: [payload: { from: number; to: number }];
  add: [kind: RightSidebarTabKind];
  "toggle-maximize": [];
  collapse: [];
}>();

const zh = computed(() => (props.locale ?? "en").startsWith("zh"));
const menuKinds = computed(() => props.kinds ?? listTabKinds());
const ui = (cn: string, en: string): string => (zh.value ? cn : en);
const labels = computed(() => ({
  add: ui("打开标签页", "Open a tab"),
  close: ui("关闭标签页", "Close tab"),
  closeOthers: ui("关闭其他标签页", "Close other tabs"),
  closeAll: ui("关闭全部标签页", "Close all tabs"),
  maximize: ui("最大化", "Maximize"),
  restore: ui("还原", "Restore"),
  collapse: ui("收起右侧栏", "Collapse sidebar"),
  tabList: ui("右侧栏标签页", "Right sidebar tabs"),
}));

const addOpen = ref(false);
const menuTabId = ref<string | null>(null);
const menuX = ref(0);
const menuY = ref(0);
const strip = ref<HTMLElement | null>(null);
const addWrap = ref<HTMLElement | null>(null);
/** Which edge the add menu hangs from: near the right edge it would overflow. */
const addAlign = ref<"left" | "right">("left");
const dragFrom = ref<number | null>(null);
const dragOver = ref<number | null>(null);

const menuTab = computed(() => props.tabs.find((tab) => tab.id === menuTabId.value) ?? null);

function tabLabel(tab: RightSidebarTabState): string {
  if (tab.title) return tab.title;
  const meta = getTabKind(tab.kind);
  return meta ? (zh.value ? meta.labelZh : meta.labelEn) : tab.kind;
}

function tabIcon(kind: RightSidebarTabKind) {
  return getTabKind(kind)?.icon;
}

/** A tab added past the strip's edge must be seen, not guessed at. */
async function revealActive(): Promise<void> {
  await nextTick();
  const bar = strip.value;
  const id = props.activeTabId;
  if (!bar || !id) return;
  const element = bar.querySelector<HTMLElement>(`[data-tab-id="${id.replace(/["\\]/g, "\\$&")}"]`);
  if (!element) return;
  const barRect = bar.getBoundingClientRect();
  const tabRect = element.getBoundingClientRect();
  if (tabRect.left < barRect.left) bar.scrollLeft -= barRect.left - tabRect.left;
  else if (tabRect.right > barRect.right) bar.scrollLeft += tabRect.right - barRect.right;
}

watch(() => props.activeTabId, () => { void revealActive(); });
onMounted(() => { void revealActive(); });

function activate(tab: RightSidebarTabState): void {
  if (props.activeTabId === tab.id) return;
  emit("activate", tab.id);
}

function toggleAdd(): void {
  addOpen.value = !addOpen.value;
  menuTabId.value = null;
  if (!addOpen.value) return;
  const wrap = addWrap.value;
  const bar = wrap?.parentElement;
  if (!wrap || !bar) return;
  // A 12rem menu hanging left from a right-edge trigger would leave the panel.
  const wrapRect = wrap.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  addAlign.value = wrapRect.left + 208 > barRect.right ? "right" : "left";
}

function pick(kind: RightSidebarTabKind): void {
  addOpen.value = false;
  emit("add", kind);
}

function openMenu(tab: RightSidebarTabState, event: MouseEvent): void {
  addOpen.value = false;
  menuTabId.value = tab.id;
  const host = strip.value?.getBoundingClientRect();
  menuX.value = Math.max(4, Math.min(event.clientX - (host?.left ?? 0), (host?.width ?? 200) - 132));
  menuY.value = event.clientY - (strip.value?.getBoundingClientRect().top ?? 0);
}

function closeMenu(): void {
  menuTabId.value = null;
}

function runMenu(action: "close" | "close-others" | "close-all"): void {
  const tabId = menuTabId.value;
  closeMenu();
  if (action === "close-all") emit("close-all");
  else if (action === "close" && tabId) emit("close", tabId);
  else if (tabId) emit("close-others", tabId);
}

function onDragStart(index: number, event: DragEvent): void {
  dragFrom.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    // Firefox refuses to start a drag without payload.
    event.dataTransfer.setData("text/plain", String(index));
  }
}

function onDragOver(index: number, event: DragEvent): void {
  if (dragFrom.value === null) return;
  event.preventDefault();
  dragOver.value = index;
}

function onDrop(index: number): void {
  const from = dragFrom.value;
  dragFrom.value = null;
  dragOver.value = null;
  if (from === null || from === index) return;
  emit("reorder", { from, to: index });
}

function onDragEnd(): void {
  dragFrom.value = null;
  dragOver.value = null;
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as HTMLElement | null;
  if (target?.closest(".rsb-tab-menu")) return;
  closeMenu();
  if (addOpen.value && !target?.closest(".rsb-add-wrap")) addOpen.value = false;
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  if (menuTabId.value) {
    event.preventDefault();
    closeMenu();
    return;
  }
  if (addOpen.value) {
    event.preventDefault();
    addOpen.value = false;
  }
}

document.addEventListener("pointerdown", onDocumentPointerDown, true);
document.addEventListener("keydown", onDocumentKeydown);
watch(() => props.tabs.length, () => closeMenu());
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown, true);
  document.removeEventListener("keydown", onDocumentKeydown);
});
</script>

<template>
  <div class="rsb-tabbar" data-test="right-sidebar-tab-bar" @contextmenu.prevent>
    <div ref="strip" class="rsb-tab-strip" role="tablist" :aria-label="labels.tabList">
      <div
        v-for="(tab, index) in tabs"
        :key="tab.id"
        class="rsb-tab"
        :class="{
          'is-active': tab.id === activeTabId,
          'is-dragging': dragFrom === index,
          'is-drop-target': dragOver === index && dragFrom !== index,
        }"
        role="tab"
        draggable="true"
        :tabindex="tab.id === activeTabId ? 0 : -1"
        :aria-selected="tab.id === activeTabId"
        :title="tabLabel(tab)"
        :data-test="`right-sidebar-tab`"
        :data-kind="tab.kind"
        :data-tab-id="tab.id"
        @click="activate(tab)"
        @keydown.enter.prevent="activate(tab)"
        @keydown.space.prevent="activate(tab)"
        @auxclick.prevent="($event.button === 1) && emit('close', tab.id)"
        @contextmenu.prevent.stop="openMenu(tab, $event)"
        @dragstart="onDragStart(index, $event)"
        @dragover="onDragOver(index, $event)"
        @drop.prevent="onDrop(index)"
        @dragend="onDragEnd"
      >
        <component :is="tabIcon(tab.kind)" v-if="tabIcon(tab.kind)" :size="13" class="rsb-tab-icon" aria-hidden="true" />
        <span class="rsb-tab-label">{{ tabLabel(tab) }}</span>
        <button
          type="button"
          class="rsb-tab-close"
          :data-test="`right-sidebar-tab-close`"
          :aria-label="labels.close"
          :title="labels.close"
          @click.stop="emit('close', tab.id)"
        ><span aria-hidden="true">×</span></button>
      </div>
    </div>

    <div ref="addWrap" class="rsb-add-wrap" :class="{ 'is-right': addAlign === 'right' }">
      <button
        type="button"
        class="rsb-add"
        data-test="right-sidebar-add"
        :aria-label="labels.add"
        :title="labels.add"
        aria-haspopup="menu"
        :aria-expanded="addOpen"
        @click.stop="toggleAdd"
      ><Plus :size="14" aria-hidden="true" /></button>
      <AddTabDropdown
        v-if="addOpen"
        :kinds="menuKinds"
        :open-kinds="tabs.map((tab) => tab.kind)"
        :locale="locale"
        @pick="pick"
      />
    </div>

    <div class="rsb-tabbar-actions">
      <button
        type="button"
        class="rsb-bar-button"
        data-test="right-sidebar-maximize"
        :aria-label="maximized ? labels.restore : labels.maximize"
        :title="maximized ? labels.restore : labels.maximize"
        :aria-pressed="maximized"
        @click="emit('toggle-maximize')"
      >
        <Minimize2 v-if="maximized" :size="13" aria-hidden="true" />
        <Maximize2 v-else :size="13" aria-hidden="true" />
      </button>
      <button
        type="button"
        class="rsb-bar-button"
        data-test="right-sidebar-collapse"
        :aria-label="labels.collapse"
        :title="labels.collapse"
        @click="emit('collapse')"
      ><PanelRightClose :size="13" aria-hidden="true" /></button>
    </div>

    <div
      v-if="menuTab"
      class="rsb-tab-menu"
      role="menu"
      data-test="right-sidebar-tab-menu"
      :style="{ left: `${menuX}px`, top: `${menuY}px` }"
      tabindex="-1"
    >
      <button type="button" role="menuitem" class="rsb-menu-item" data-test="right-sidebar-menu-close" @click="runMenu('close')">
        <span>{{ labels.close }}</span>
      </button>
      <button
        v-if="tabs.length > 1"
        type="button"
        role="menuitem"
        class="rsb-menu-item"
        data-test="right-sidebar-menu-close-others"
        @click="runMenu('close-others')"
      ><span>{{ labels.closeOthers }}</span></button>
      <button type="button" role="menuitem" class="rsb-menu-item" data-test="right-sidebar-menu-close-all" @click="runMenu('close-all')">
        <span>{{ labels.closeAll }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.rsb-tabbar {
  position: relative;
  /* Above the body: the tab menu is taller than the bar and must paint over
     whatever tab is showing, not behind it. */
  z-index: 2;
  display: flex;
  flex: none;
  align-items: flex-end;
  height: 36px;
  padding: 0 0.375rem;
  border-bottom: 1px solid var(--hairline);
  background: var(--panel-bg, var(--surface));
  gap: 0.25rem;
}
.rsb-tab-strip {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: flex-end;
  gap: 0.125rem;
  overflow-x: auto;
  scrollbar-width: none;
}
.rsb-tab-strip::-webkit-scrollbar { display: none; }
.rsb-tab {
  display: flex;
  max-width: 11rem;
  height: 30px;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  padding: 0 0.375rem 0 0.625rem;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 0.5rem 0.5rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  cursor: default;
  transition: background 120ms ease, color 120ms ease;
}
.rsb-tab:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); color: var(--fg); }
.rsb-tab.is-active {
  border-color: var(--hairline);
  background: var(--surface);
  color: var(--fg);
  font-weight: 550;
}
.rsb-tab.is-dragging { opacity: 0.5; }
.rsb-tab.is-drop-target { box-shadow: inset 2px 0 0 var(--accent); }
.rsb-tab-icon { flex: none; opacity: 0.8; }
.rsb-tab-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rsb-tab-close {
  display: grid;
  width: 1rem;
  height: 1rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font-size: 0.875rem;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background 120ms ease;
}
.rsb-tab:hover .rsb-tab-close,
.rsb-tab.is-active .rsb-tab-close,
.rsb-tab:focus-visible .rsb-tab-close { opacity: 1; }
.rsb-tab-close:hover { background: color-mix(in srgb, var(--fg) 12%, transparent); color: var(--fg); }
.rsb-add-wrap { position: relative; flex: none; align-self: center; }
.rsb-add-wrap.is-right .rsb-add-menu { left: auto; right: 0; }
.rsb-add,
.rsb-bar-button {
  display: grid;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.rsb-add:hover,
.rsb-bar-button:hover { background: color-mix(in srgb, var(--fg) 8%, transparent); color: var(--fg); }
.rsb-tabbar-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.125rem;
  padding-bottom: 0.1875rem;
}
.rsb-tab-menu {
  position: absolute;
  z-index: 40;
  display: grid;
  min-width: 8rem;
  padding: 0.25rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--surface);
  box-shadow: var(--shadow-card, 0 8px 24px rgb(0 0 0 / 18%));
}
.rsb-menu-item {
  padding: 0.375rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.rsb-menu-item:hover { background: color-mix(in srgb, var(--fg) 8%, transparent); }
@media (pointer: coarse) {
  .rsb-tab-close { width: 1.5rem; height: 1.5rem; opacity: 1; }
  .rsb-add, .rsb-bar-button { width: 2.75rem; height: 2.75rem; }
  .rsb-tabbar { height: auto; min-height: 2.75rem; }
  .rsb-menu-item { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-tab, .rsb-tab-close { transition: none; }
}
</style>
