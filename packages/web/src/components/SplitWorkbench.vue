<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Bot, GripVertical, MessagesSquare, X, ArrowLeftToLine } from "lucide-vue-next";
import {
  SPLIT_MAX_COLUMNS,
  SPLIT_MIN_WIDTH_PX,
  paneKeyFor,
  primaryKeyFor,
  splitPrimaryKey,
  useSplitLayoutStore,
  type SplitColumn,
  type SplitLayoutState,
  type SplitPaneTarget,
} from "../stores/split-layout";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useInstancesStore } from "../stores/instances";
import { pushToast } from "../lib/use-toasts";
import ChatPane from "./ChatPane.vue";
import DirectBotPane from "./DirectBotPane.vue";
import SplitAddButton, { type SplitPickItem } from "./SplitAddButton.vue";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";

const props = defineProps<{
  primary: SplitPaneTarget;
  /** Desktop multi-column: the panes swap their own 44px header for the shared
   *  28px metadata strip, because this row already names the column. Single
   *  column (or a narrow viewport) keeps each pane's original header. */
  splitCompactHeader?: boolean;
}>();
const emit = defineEmits<{
  promote: [target: SplitPaneTarget];
  showFiles: [];
  navigateBot: [instanceId: string, botId: string];
  navigateGroup: [instanceId: string, groupId: string];
  back: [];
}>();

const { t } = useI18n();
const splitLayout = useSplitLayoutStore();
const instances = useInstancesStore();
const directBots = useDirectBotsStore();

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

function targetName(target: SplitPaneTarget): string {
  if (target.kind === "session") {
    return instances.findSessionRow(target.instanceId, target.sessionAlias)?.displayName
      || target.sessionAlias;
  }
  return (directBots.botsByInstance[target.instanceId] ?? []).find((b) => b.id === target.botId)?.name
    || target.botId;
}
function targetSub(target: SplitPaneTarget): string {
  const instanceName = instances.byId(target.instanceId)?.name ?? target.instanceId;
  if (target.kind === "session") {
    const agent = instances.findSessionRow(target.instanceId, target.sessionAlias)?.agent;
    return agent ? `${instanceName} · ${agent}` : instanceName;
  }
  return instanceName;
}
function columnBot(column: SplitColumn) {
  if (column.target.kind !== "bot") return undefined;
  const botId = column.target.botId;
  return (directBots.botsByInstance[column.target.instanceId] ?? []).find((b) => b.id === botId);
}
/** The Bot's own driver, for its avatar glyph in the column header. */
function columnBotDriver(column: SplitColumn): string | null | undefined {
  const bot = columnBot(column);
  if (!bot) return undefined;
  return instances.byId(column.target.instanceId)?.agents.find((a) => a.name === bot.agent)?.driver;
}
function columnDriver(column: SplitColumn): string | null | undefined {
  if (column.target.kind !== "session") return undefined;
  const row = instances.findSessionRow(column.target.instanceId, column.target.sessionAlias);
  return row?.driver
    ?? instances.byId(column.target.instanceId)?.agents.find((a) => a.name === row?.agent)?.driver;
}

function focusColumn(columnId: string): void {
  splitLayout.focusColumn(primaryKey.value, columnId);
}
function closeColumn(column: SplitColumn): void {
  splitLayout.removeColumn(
    primaryKey.value,
    column.id,
    column.target.kind === "session" ? { dismiss: true } : undefined,
  );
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
  if (result.primaryChanged) {
    const first = splitLayout.layoutsByPrimary[result.newPrimary]?.columns[0];
    if (first) emit("promote", first.target);
  }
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
// supplies the not-yet-open targets and performs the pick.
interface PickItem extends SplitPickItem {}

const pickItems = computed<PickItem[]>(() => {
  const taken = new Set(columns.value.map((column) => paneKeyFor(column.target)));
  const items: PickItem[] = [];
  for (const instance of instances.instances) {
    if (!instance.online) continue;
    for (const session of instance.sessions ?? []) {
      const target: SplitPaneTarget = { kind: "session", instanceId: instance.id, sessionAlias: session.alias };
      if (taken.has(paneKeyFor(target))) continue;
      const label = session.displayName || session.alias;
      items.push({
        key: `session:${instance.id}:${session.alias}`,
        kind: "session",
        target,
        label,
        sub: `${instance.name} · ${session.agent}`,
      });
    }
    for (const bot of directBots.botsByInstance[instance.id] ?? []) {
      if (!bot.enabled || bot.retired) continue;
      const target: SplitPaneTarget = { kind: "bot", instanceId: instance.id, botId: bot.id };
      if (taken.has(paneKeyFor(target))) continue;
      items.push({ key: `bot:${instance.id}:${bot.id}`, kind: "bot", target, label: bot.name, sub: instance.name });
    }
  }
  return items;
});

function onPickerOpened(): void {
  // Bots load lazily per instance; fetch whatever the picker may list.
  for (const instance of instances.instances) {
    if (!instance.online || directBots.botsLoaded[instance.id]) continue;
    void directBots.loadBots(instance.id).catch(() => {});
  }
}
function pick(item: PickItem): void {
  const added = splitLayout.addColumn(primaryKey.value, item.target, "manual");
  if (!added) {
    pushToast("info", columns.value.length >= MAX_COLUMNS ? "split.maxReached" : "split.alreadyOpen");
  }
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
  <div ref="containerRef" data-test="split-workbench" class="relative flex h-full min-h-0 overflow-x-auto">
    <!-- Reorder insertion seam, drawn in the scrolling content's own coordinates. -->
    <div v-if="headerDrag?.active && dropIndicatorLeft !== null" data-test="split-drop-indicator"
         class="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-accent"
         :style="{ left: `${dropIndicatorLeft ?? 0}px` }" aria-hidden="true" />
    <template v-for="(column, index) in columns" :key="column.id">
      <!-- Draggable divider between columns (Pointer Events; dblclick equalizes). -->
      <div v-if="index > 0" data-test="split-divider"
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
               class="flex min-h-0 min-w-0 flex-col"
               :style="{ flex: `${column.widthFraction} 1 0%`, minWidth: `${MIN_WIDTH_PX}px` }"
               @pointerdown="focusColumn(column.id)">
        <!-- Identity row (34px). Draggable: the grip and the blank header surface
             reorder the columns; the controls inside it do not. -->
        <header v-if="columns.length > 1" data-test="split-column-header"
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
                :title="targetSub(column.target)">{{ targetName(column.target) }}</span>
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
      <span class="truncate">{{ targetName(dragColumn!.target) }}</span>
    </div>
  </Teleport>
</template>
