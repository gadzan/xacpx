<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, ChevronDown, ChevronUp, GripVertical, MessagesSquare, Plus, Search, X, ArrowLeftToLine } from "lucide-vue-next";
import {
  SPLIT_MAX_COLUMNS,
  SPLIT_MIN_WIDTH_PX,
  primaryKeyFor,
  splitPrimaryKey,
  useSplitLayoutStore,
  type SplitColumn,
  type SplitLayoutState,
  type SplitPaneTarget,
} from "../stores/split-layout";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useChatStore } from "../stores/chat";
import { useInstancesStore } from "../stores/instances";
import { pushToast } from "../lib/use-toasts";
import { pageIndexForScroll, botColumnBusy } from "../lib/split-pager";
import ChatPane from "./ChatPane.vue";
import DirectBotPane from "./DirectBotPane.vue";
import MobileConnStrip from "./MobileConnStrip.vue";
import MobileSessionBar from "./MobileSessionBar.vue";
import SplitAddButton from "./SplitAddButton.vue";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import { buildSplitPickItems, takenPaneKeys, type SplitPickItem } from "../lib/split-pick-items";
import { splitBotDriver, splitTargetBranch, splitTargetDriver, splitTargetName, splitTargetSub } from "../lib/split-targets";
import { botPaneKeyFor } from "../stores/direct-bots";

const props = withDefaults(defineProps<{
  primary: SplitPaneTarget;
  /** Desktop multi-column: the panes swap their own 44px header for the shared
   *  28px metadata strip, because this row already names the column. Single
   *  column (or a narrow viewport) keeps each pane's original header. */
  splitCompactHeader?: boolean;
  /** Viewport width class. Below lg the same columns render as full-width pages
   *  (`scroll-snap`) instead of side-by-side panes. The default MUST stay: an
   *  absent Boolean prop resolves to `false` before any explicit `false`, so
   *  without it every mount would be treated as mobile. */
  isDesktop?: boolean;
}>(), { isDesktop: true });
const emit = defineEmits<{
  promote: [target: SplitPaneTarget];
  showFiles: [];
  navigateBot: [instanceId: string, botId: string];
  navigateGroup: [instanceId: string, groupId: string];
  back: [];
  /** A scoped page's title was tapped: open quick switch for that instance. */
  quickSwitch: [instanceId: string];
  /** Column 0's page bar asked for the session ⋯ sheet (its session IS the selection). */
  pageMore: [];
}>();

const { t } = useI18n();
const splitLayout = useSplitLayoutStore();
const instances = useInstancesStore();
const directBots = useDirectBotsStore();
const chat = useChatStore();

// Roots are a fragment (the container, the teleported drag pill), so a caller's
// `class` cannot be inherited automatically; bind attrs on the container.
defineOptions({ inheritAttrs: false });

const MIN_WIDTH_PX = SPLIT_MIN_WIDTH_PX;
const MAX_COLUMNS = SPLIT_MAX_COLUMNS;

const primaryKey = computed(() => primaryKeyFor(props.primary));
// Columns open dispatched sessions under the layout that hosts them (consumed
// via inject by DirectBotPane + DispatchedSessionCard).
provide(splitPrimaryKey, primaryKey);
// Prime the layout for this primary (creates + persists on first access). The
// reactive read below then tracks column edits without side effects in render.
watch(primaryKey, (key) => { splitLayout.ensureLayout(key); }, { immediate: true });
const layout = computed<SplitLayoutState>(() => splitLayout.layoutsByPrimary[primaryKey.value] ?? {
  columns: [],
  focusedColumnId: "",
  dismissedSessionKeys: [],
});
const columns = computed<SplitColumn[]>(() => layout.value.columns);
/** The panes render their compact 28px metadata row only once this row exists to
 *  carry the identity, i.e. on a real desktop multi-column workbench. */
const compactPanes = computed(() => props.splitCompactHeader === true && columns.value.length > 1);
/** Below lg the columns become full-width pages: only multi-page gets the pager. */
const mobile = computed(() => props.isDesktop === false);
const mobilePager = computed(() => mobile.value && columns.value.length > 1);

function columnBot(column: SplitColumn) {
  if (column.target.kind !== "bot") return undefined;
  const botId = column.target.botId;
  return (directBots.botsByInstance[column.target.instanceId] ?? []).find((b) => b.id === botId);
}
/** The Bot's own driver, for its avatar glyph in the column header. */
function columnBotDriver(column: SplitColumn): string | null | undefined {
  const bot = columnBot(column);
  return bot ? splitBotDriver(column.target, bot.agent) : undefined;
}
function columnDriver(column: SplitColumn): string | null | undefined {
  return splitTargetDriver(column.target);
}
function pageBranch(column: SplitColumn): string | null {
  return splitTargetBranch(column.target);
}

function focusColumn(columnId: string): void {
  splitLayout.focusColumn(primaryKey.value, columnId);
}
function closeColumn(column: SplitColumn): void {
  const nextPrimary = splitLayout.removeColumn(
    primaryKey.value,
    column.id,
    column.target.kind === "session" ? { dismiss: true } : undefined,
  );
  // Closing the first column re-keys the layout to the new first pane.
  if (nextPrimary !== primaryKey.value) {
    const first = splitLayout.layoutsByPrimary[nextPrimary]?.columns[0];
    if (first) emit("promote", first.target);
  }
}
function promoteColumn(column: SplitColumn): void {
  splitLayout.promoteToPrimary(primaryKey.value, column.id);
  emit("promote", column.target);
}
// --- column dividers: Pointer Events drag, dblclick equalizes ----------------
// Deltas are incremental (last-pointer vs current) over the container width, so a
// slow drag and a fast fling converge on the same fractions.
const containerRef = ref<HTMLElement | null>(null);
const dragState = ref<{ leftIndex: number; lastX: number; width: number; pointerId: number } | null>(null);
function onDividerPointerDown(event: PointerEvent, leftIndex: number): void {
  const width = containerRef.value?.getBoundingClientRect().width ?? 0;
  if (width <= 0) return;
  dragState.value = { leftIndex, lastX: event.clientX, width, pointerId: event.pointerId };
  (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
}
function onDividerPointerMove(event: PointerEvent, leftIndex: number): void {
  const drag = dragState.value;
  if (!drag || drag.pointerId !== event.pointerId || drag.leftIndex !== leftIndex) return;
  const dx = event.clientX - drag.lastX;
  drag.lastX = event.clientX;
  if (dx !== 0) splitLayout.resizeAdjacentColumns(primaryKey.value, drag.leftIndex, dx / drag.width);
}
function onDividerPointerUp(event: PointerEvent): void {
  if (dragState.value && dragState.value.pointerId === event.pointerId) dragState.value = null;
}
function onDividerDblClick(): void {
  splitLayout.equalizeColumns(primaryKey.value);
}

// --- column reorder: drag the column header ----------------------------------
// Pointer Events, like the divider drag beside it. The grip and the whole blank
// header surface drag; controls inside it never do (see NO_DRAG_SELECTOR). A
// 5px threshold keeps a click on the header a click (it still focuses the column).
const DRAG_THRESHOLD_PX = 5;
const EDGE_SCROLL_ZONE_PX = 40;
const NO_DRAG_SELECTOR = 'button, a, input, select, textarea, [data-no-drag], [role="menu"], [role="menuitem"]';
interface ReorderDrag {
  fromIndex: number;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
  x: number;
  y: number;
  /** Insertion seam, or null while the pointer is still over the source column's
   *  own seam — dropping there reads as no move, so no indicator renders. */
  dropIndex: number | null;
}
const headerDrag = ref<ReorderDrag | null>(null);
let edgeScrollTimer = 0;

function columnRects(): DOMRect[] {
  const container = containerRef.value;
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>('[data-test="split-column"]')]
    .map((el) => el.getBoundingClientRect());
}

/** Which seam the pointer is over, as an insertion index — or null while it is
 *  still over the source column's own seam. The seam is computed first without
 *  skipping anything: skipping the source seams inside the scan shifts every
 *  later seam one step left, so a 6px nudge past the threshold would already
 *  read as "move right". */
function dropIndexAt(clientX: number): number | null {
  const drag = headerDrag.value;
  if (!drag) return null;
  const rects = columnRects();
  let seam = rects.length;
  for (let i = 0; i < rects.length; i += 1) {
    if (clientX < rects[i]!.left + rects[i]!.width / 2) { seam = i; break; }
  }
  if (seam === drag.fromIndex || seam === drag.fromIndex + 1) return null;
  return seam;
}

function stopEdgeScroll(): void {
  if (!edgeScrollTimer) return;
  clearInterval(edgeScrollTimer);
  edgeScrollTimer = 0;
}

function autoScrollNearEdges(clientX: number): void {
  const container = containerRef.value;
  if (!container) return;
  const rect = container.getBoundingClientRect();
  const delta = clientX < rect.left + EDGE_SCROLL_ZONE_PX
    ? -12
    : clientX > rect.right - EDGE_SCROLL_ZONE_PX ? 12 : 0;
  if (delta === 0) {
    stopEdgeScroll();
    return;
  }
  if (edgeScrollTimer) return;
  edgeScrollTimer = window.setInterval(() => {
    container.scrollLeft += delta;
    const drag = headerDrag.value;
    if (drag?.active) drag.dropIndex = dropIndexAt(drag.x);
  }, 60);
}

function onHeaderPointerDown(event: PointerEvent, index: number): void {
  if (event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest(NO_DRAG_SELECTOR)) return;
  headerDrag.value = {
    fromIndex: index,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    active: false,
    x: event.clientX,
    y: event.clientY,
    dropIndex: null,
  };
}

function onHeaderPointerMove(event: PointerEvent): void {
  const drag = headerDrag.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.active) {
    // A few pixels of slop first: this surface is also the column's click target.
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD_PX) return;
    drag.active = true;
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }
  drag.dropIndex = dropIndexAt(event.clientX);
  autoScrollNearEdges(event.clientX);
}

function finishDrag(event: PointerEvent): void {
  const drag = headerDrag.value;
  if (!drag || drag.pointerId !== event.pointerId) return;
  headerDrag.value = null;
  stopEdgeScroll();
  if (!drag.active) return;
  if (drag.dropIndex === null) return;
  const toIndex = drag.dropIndex > drag.fromIndex ? drag.dropIndex - 1 : drag.dropIndex;
  const result = splitLayout.moveColumn(primaryKey.value, drag.fromIndex, toIndex);
  // The first column IS the layout primary: when the drag changed it, the global
  // selection has to follow or the sidebar and the workbench disagree. The new
  // primary is whatever now sits in column 0, which is not necessarily the
  // column the user dragged.
  followPrimaryChange(result);
}

function cancelDrag(event: PointerEvent): void {
  if (headerDrag.value?.pointerId !== event.pointerId) return;
  headerDrag.value = null;
  stopEdgeScroll();
}

function onReorderKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !headerDrag.value?.active) return;
  headerDrag.value = null;
  stopEdgeScroll();
}

/** Insertion seam, in the scrolling content's own coordinates. Null while the
 *  pointer is still over the source column's own seam — no indicator renders. */
const dropIndicatorLeft = computed<number | null>(() => {
  const drag = headerDrag.value;
  const container = containerRef.value;
  if (!drag?.active || !container || drag.dropIndex === null) return null;
  const rects = columnRects();
  // Viewport rects minus the scrolled distance: scrolling right moves the
  // content left under the viewport, so the content origin sits scrollLeft
  // to the LEFT of the container's viewport edge.
  const base = container.getBoundingClientRect().left - container.scrollLeft;
  if (drag.dropIndex <= 0) return (rects[0]?.left ?? 0) - base;
  if (drag.dropIndex >= rects.length) return (rects[rects.length - 1]?.right ?? 0) - base;
  return (rects[drag.dropIndex - 1]!.right + rects[drag.dropIndex]!.left) / 2 - base;
});

onMounted(() => document.addEventListener("keydown", onReorderKeydown, true));
/** The column being dragged, for the floating preview pill. */
const dragColumn = computed<SplitColumn | undefined>(() => {
  const drag = headerDrag.value;
  return drag?.active ? columns.value[drag.fromIndex] : undefined;
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onReorderKeydown, true);
  stopEdgeScroll();
});

// --- + 分栏 picker ---------------------------------------------------------------
// The button owns its open/query state (see SplitAddButton); the workbench only
// supplies the not-yet-open targets and performs the pick. The mobile add-page
// sheet lists the same targets through the same builder.
const pickItems = computed(() =>
  buildSplitPickItems(instances.instances, directBots.botsByInstance, takenPaneKeys(columns.value)),
);

function onPickerOpened(): void {
  // Bots load lazily per instance; fetch whatever the picker may list.
  for (const instance of instances.instances) {
    if (!instance.online || directBots.botsLoaded[instance.id]) continue;
    void directBots.loadBots(instance.id).catch(() => {});
  }
}
function pick(item: SplitPickItem): void {
  const added = splitLayout.addColumn(primaryKey.value, item.target, "manual");
  if (!added) {
    pushToast("info", columns.value.length >= MAX_COLUMNS ? "split.maxReached" : "split.alreadyOpen");
  }
}

// --- mobile pager (<lg): full-width pages, one visible at a time ----------------
// The scroll offset is the source of truth for gestures; `focusedColumnId` is the
// source of truth for everything else (sheets, dispatched cards, promote). They
// sync through a short scroll debounce, and a programmatic scroll suppresses the
// write-back so a smooth slide cannot fight the focus it is sliding towards.
const PAGE_SCROLL_DEBOUNCE_MS = 120;
const PROGRAMMATIC_SCROLL_MS = 500;
const focusedIndex = computed(() =>
  columns.value.findIndex((column) => column.id === layout.value.focusedColumnId),
);
let pageScrollTimer = 0;
let programmaticTimer = 0;
const pagerScrolling = ref(false);

function onPagerScroll(): void {
  if (!mobilePager.value || pagerScrolling.value) return;
  clearTimeout(pageScrollTimer);
  pageScrollTimer = window.setTimeout(() => {
    const el = containerRef.value;
    if (!el) return;
    const index = pageIndexForScroll(el.scrollLeft, el.clientWidth, columns.value.length);
    const column = columns.value[index];
    if (column && column.id !== layout.value.focusedColumnId) focusColumn(column.id);
  }, PAGE_SCROLL_DEBOUNCE_MS);
}

/** `scrollend` settles a slide immediately; the debounce above is the fallback
 *  for browsers that never fire it. */
function onPagerScrollEnd(): void {
  if (!mobilePager.value || pagerScrolling.value) return;
  clearTimeout(pageScrollTimer);
  onPagerScroll();
  const el = containerRef.value;
  if (!el) return;
  const index = pageIndexForScroll(el.scrollLeft, el.clientWidth, columns.value.length);
  const column = columns.value[index];
  if (column && column.id !== layout.value.focusedColumnId) focusColumn(column.id);
}

function scrollToPage(index: number): void {
  const el = containerRef.value;
  if (!mobilePager.value || !el || index < 0) return;
  const target = index * el.clientWidth;
  if (Math.abs(el.scrollLeft - target) < 1) return;
  pagerScrolling.value = true;
  el.scrollTo({ left: target, behavior: "smooth" });
  clearTimeout(programmaticTimer);
  programmaticTimer = window.setTimeout(() => { pagerScrolling.value = false; }, PROGRAMMATIC_SCROLL_MS);
}

// Everything that moves the focus (a sheet row, a dispatched card, a promote)
// slides the pager to it once the new column is in the DOM.
watch(
  () => [mobilePager.value, layout.value.focusedColumnId] as const,
  () => { void nextTick(() => scrollToPage(focusedIndex.value)); },
  { immediate: true },
);
onBeforeUnmount(() => {
  clearTimeout(pageScrollTimer);
  clearTimeout(programmaticTimer);
});

/** Is this column working right now? Drives the page rows' run dot. */
function columnBusy(column: SplitColumn): boolean {
  if (column.target.kind === "session") {
    return chat.busyFor(column.target.instanceId, column.target.sessionAlias);
  }
  const pane = directBots.botPanesByKey[botPaneKeyFor(column.target.instanceId, column.target.botId)];
  if (!pane?.conversationId || !pane.topicId) return false;
  const run = directBots.activeRunForTopic(column.target.instanceId, pane.conversationId, pane.topicId);
  return botColumnBusy(pane.conversationId, run?.state ?? null);
}
function followPrimaryChange(result: { newPrimary: string; primaryChanged: boolean }): void {
  if (!result.primaryChanged) return;
  const first = splitLayout.layoutsByPrimary[result.newPrimary]?.columns[0];
  if (first) emit("promote", first.target);
}

// --- prune columns whose session/Bot vanished server-side ---------------------
// Only once every involved instance finished loading its lists: a paginated fetch
// that has not reached a row yet must never drop its column.
// Prune columns whose session/Bot vanished server-side. A session list is only
// authoritative once fully loaded (`sessionsLoaded && !sessionsHasMore`): a
// paginated fetch that has not reached a row yet must never drop its column.
const listsSignature = computed(() => {
  const ids = new Set<string>([props.primary.instanceId]);
  for (const column of columns.value) ids.add(column.target.instanceId);
  return [...ids]
    .map((id) => {
      const instance = instances.byId(id);
      return `${id}:${instance?.sessionsLoaded ? 1 : 0}:${instance?.sessionsHasMore ? 1 : 0}:${directBots.botsLoaded[id] ? 1 : 0}`;
    })
    .join("|");
});
watch(listsSignature, () => {
  if (columns.value.length === 0) return;
  const ids = new Set<string>([props.primary.instanceId]);
  for (const column of columns.value) ids.add(column.target.instanceId);
  const ready = [...ids].every((id) => {
    const instance = instances.byId(id);
    return !!instance?.sessionsLoaded && !instance.sessionsHasMore && !!directBots.botsLoaded[id];
  });
  if (!ready) return;
  splitLayout.pruneMissingTargets(
    primaryKey.value,
    (target) => target.kind === "session"
      ? !!instances.findSessionRow(target.instanceId, target.sessionAlias)
      : (directBots.botsByInstance[target.instanceId] ?? []).some((b) => b.id === target.botId && !b.retired),
    true,
  );
});
</script>

<template>
  <!-- One container serves both layouts: side-by-side columns on desktop, and on
       <lg a scroll-snap pager whose pages are the same columns at full width. -->
  <div ref="containerRef"
       v-bind="$attrs"
       :data-test="mobilePager ? 'mobile-split-pager' : 'split-workbench'"
       class="relative flex h-full min-h-0 overflow-x-auto"
       :class="mobilePager ? 'w-full snap-x snap-mandatory no-scrollbar' : ''"
       @scroll.passive="onPagerScroll"
       @scrollend="onPagerScrollEnd">
    <!-- Reorder insertion seam, drawn in the scrolling content's own coordinates. -->
    <div v-if="headerDrag?.active && dropIndicatorLeft !== null" data-test="split-drop-indicator"
         class="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-accent"
         :style="{ left: `${dropIndicatorLeft ?? 0}px` }" aria-hidden="true" />
    <template v-for="(column, index) in columns" :key="column.id">
      <!-- Draggable divider between columns (Pointer Events; dblclick equalizes).
           Desktop only: pages never sit side by side. -->
      <div v-if="index > 0 && !mobilePager" data-test="split-divider"
           class="w-1 shrink-0 cursor-col-resize touch-none select-none self-stretch transition-colors hover:bg-accent/30"
           @pointerdown="onDividerPointerDown($event, index - 1)"
           @pointermove="onDividerPointerMove($event, index - 1)"
           @pointerup="onDividerPointerUp"
           @pointercancel="onDividerPointerUp"
           @dblclick="onDividerDblClick" />
      <!-- No focus ring on the column. Which pane is primary is already stated by
           the column header (its actions live there, and `设为主视图` is on the
           others), and a ring around whichever column you last touched read as a
           selection box rather than as information. `focusColumn` still tracks the
           focused column: it drives the layout primary and the promote target. -->
      <section data-test="split-column" :data-column-id="column.id"
               :class="mobilePager
                 ? 'flex h-full min-h-0 w-full shrink-0 snap-start snap-always flex-col'
                 : 'flex min-h-0 min-w-0 flex-col'"
               :style="mobilePager ? undefined : { flex: `${column.widthFraction} 1 0%`, minWidth: `${MIN_WIDTH_PX}px` }"
               @pointerdown="focusColumn(column.id)">
        <!-- Mobile page chrome: every Session page carries its own scoped bar (page
             0 == the selection, so its ⋯ is the real session sheet). Bot pages bring
             their own floating bar from DirectBotPane. -->
        <template v-if="mobilePager && column.target.kind === 'session'">
          <MobileSessionBar :instance-id="column.target.instanceId"
                            :session-alias="column.target.sessionAlias"
                            :branch="splitTargetBranch(column.target)"
                            :split-primary="primaryKey"
                            @back="emit('back')"
                            @quick-switch="emit('quickSwitch', column.target.instanceId)"
                            @more="index === 0 ? emit('pageMore') : splitLayout.openSplitSheet('pages', primaryKey)" />
          <!-- The (single) outer connection strip steps aside for the pager: each page
               shows it itself, right under its own bar. -->
          <MobileConnStrip />
        </template>
        <!-- Identity row (34px). Draggable: the grip and the blank header surface
             reorder the columns; the controls inside it do not. Desktop only. -->
        <header v-if="!mobilePager && columns.length > 1" data-test="split-column-header"
                class="flex h-[34px] shrink-0 cursor-grab select-none items-center gap-1.5 border-b border-hairline bg-surface px-2"
                :class="headerDrag?.active && headerDrag.fromIndex === index ? 'opacity-60 cursor-grabbing' : ''"
                @pointerdown="onHeaderPointerDown($event, index)"
                @pointermove="onHeaderPointerMove"
                @pointerup="finishDrag"
                @pointercancel="cancelDrag">
          <GripVertical :size="13" class="shrink-0 text-fg-muted/70" aria-hidden="true" />
          <AgentIcon v-if="column.target.kind === 'session'" :driver="columnDriver(column)" :size="14"
                     class="shrink-0" />
          <template v-else-if="columnBot(column)">
            <span class="relative flex shrink-0 items-center">
              <BotAvatar :avatar="columnBot(column)!.avatar"
                         :driver="columnBotDriver(column)"
                         :name="columnBot(column)!.name" :size="18"
                         :disabled="!columnBot(column)!.enabled" :retired="columnBot(column)!.retired" />
              <span class="absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full border border-surface"
                    :class="columnBot(column)!.enabled ? 'bg-run' : 'bg-fg-muted'" aria-hidden="true" />
            </span>
          </template>
          <MessagesSquare v-else :size="14" class="shrink-0 text-fg-muted" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate text-xs font-semibold text-fg"
                :title="splitTargetSub(column.target)">{{ splitTargetName(column.target) }}</span>
          <span v-if="index === 0" class="flex shrink-0 items-center gap-0.5">
            <slot name="actions" />
          </span>
          <span v-if="index > 0" class="flex shrink-0 items-center gap-0.5">
            <button type="button" data-test="split-promote"
                    class="grid h-6 w-6 place-items-center rounded-md text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                    :title="t('split.setPrimary')" :aria-label="t('split.setPrimary')"
                    @click.stop="promoteColumn(column)"><ArrowLeftToLine :size="13" /></button>
            <button type="button" data-test="split-close"
                    class="grid h-6 w-6 place-items-center rounded-md text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
                    :title="t('split.closePane')" :aria-label="t('split.closePane')"
                    @click.stop="closeColumn(column)"><X :size="13" /></button>
          </span>
          <!-- Split mode: the + button docks into the LAST column header
               (no standalone rail) while columns stay below the cap. -->
          <span v-if="index === columns.length - 1 && columns.length < MAX_COLUMNS"
                class="flex shrink-0 items-center">
            <SplitAddButton :items="pickItems" @opened="onPickerOpened" @pick="pick" />
          </span>
        </header>
        <div class="min-h-0 flex-1">
          <ChatPane v-if="column.target.kind === 'session'"
                    :instance-id="column.target.instanceId"
                    :session-alias="column.target.sessionAlias"
                    :pane-mode="index === 0 ? 'primary' : 'split'"
                    :split-compact-header="compactPanes"
                    @show-files="emit('showFiles')">
            <template #actions>
              <slot v-if="columns.length === 1" name="actions" />
              <SplitAddButton v-if="columns.length === 1" :items="pickItems" @opened="onPickerOpened" @pick="pick" />
            </template>
          </ChatPane>
          <DirectBotPane v-else
                         :instance-id="column.target.instanceId"
                         :bot-id="column.target.botId"
                         :topic-id="column.target.topicId"
                         :pane-mode="index === 0 ? 'primary' : 'split'"
                         :split-compact-header="compactPanes"
                         @navigate-bot="(instanceId, botId) => emit('navigateBot', instanceId, botId)"
                         @navigate-group="(instanceId, groupId) => emit('navigateGroup', instanceId, groupId)"
                         @back="emit('back')">
            <template #actions>
              <slot v-if="columns.length === 1" name="actions" />
              <SplitAddButton v-if="columns.length === 1" :items="pickItems" @opened="onPickerOpened" @pick="pick" />
            </template>
          </DirectBotPane>
        </div>
      </section>
    </template>
  </div>
  <!-- Drag preview: a teleported pill follows the pointer, so it is never clipped
       by the scrolling container and never eats the pointer events. -->
  <Teleport to="body">
    <div v-if="headerDrag?.active && dragColumn" data-test="split-drag-preview"
         class="pointer-events-none fixed z-50 flex max-w-56 items-center gap-1.5 rounded-full border border-hairline bg-raised px-2 py-1 text-xs font-medium text-fg shadow-float"
         :style="{ left: `${headerDrag!.x + 10}px`, top: `${headerDrag!.y - 26}px` }">
      <AgentIcon v-if="dragColumn!.target.kind === 'session'" :driver="columnDriver(dragColumn!)" :size="13" class="shrink-0" />
      <Bot v-else :size="13" class="shrink-0 text-fg-muted" aria-hidden="true" />
      <span class="truncate">{{ splitTargetName(dragColumn!.target) }}</span>
    </div>
  </Teleport>
</template>
