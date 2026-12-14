<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Directive } from "vue";
import { Archive, CheckCheck, CircleDashed, LoaderCircle, MoreHorizontal, Pencil, Pin, PinOff, Power, SplitSquareHorizontal, Trash2 } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import PluginSlot from "../thread/PluginSlot.vue";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import GroupAvatarStack, { type AvatarMember } from "./GroupAvatarStack.vue";
import LiveTurnRow from "./LiveTurnRow.vue";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";

const props = defineProps<{
  instanceId: string;
  thread: Thread;
  store: ThreadEngine;
  active: boolean;
  pinned: boolean;
  depth?: number;
  kindLabel: string;
  avatar?: BotAvatarConfig;
  members?: AvatarMember[];
  unread: number;
  needsYou: number;
  running: boolean;
  /** A turn sits in the dispatch queue without a running attempt yet. */
  queued?: boolean;
  startedAt?: string;
  renaming: boolean;
  renameDraft: string;
  deleteConfirm: boolean;
  disabled?: boolean;
  locale?: ThreadLocale | string;
  /** `grid` renders a compact Bot/Group tile instead of a list row. */
  layout?: "list" | "grid";
  /** One-line persona preview; ignored when the row is running or in grid layout. */
  subtitle?: string;
}>();

const emit = defineEmits<{
  open: [split: boolean];
  rename: [];
  renameUpdate: [value: string];
  renameCommit: [];
  renameCancel: [];
  archive: [];
  delete: [];
  deleteCancel: [];
  pin: [];
  restore: [];
  markRead: [];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const actions = {
  open: (split = false) => emit("open", split),
  togglePin: () => emit("pin"),
  beginRename: () => emit("rename"),
  updateRename: (value: string) => emit("renameUpdate", value),
  commitRename: () => emit("renameCommit"),
  cancelRename: () => emit("renameCancel"),
  archive: () => emit("archive"),
  delete: () => emit("delete"),
  restore: () => emit("restore"),
};
const disabledMembers = computed(() => (props.members ?? []).filter((member) => member.enabled === false || member.retired === true).length);
const driver = computed(() => props.store.driverForThread(props.thread, props.instanceId));
const grid = computed(() => props.layout === "grid");
const botRow = computed(() => props.thread.kind === "direct" || props.thread.kind === "group");
const showKindLabel = computed(() => props.thread.kind !== "session" || props.kindLabel !== t("kindSession"));
const menuLabel = computed(() => resolveThreadLocale(props.locale) === "zh" ? "更多操作" : "More actions");
const markAsReadLabel = computed(() => resolveThreadLocale(props.locale) === "zh" ? "标为已读" : "Mark as read");
/**
 * One trailing status slot, highest signal wins (same order as Cindy's
 * sidebar right-status indicator): work in flight, then something waiting on
 * the user, then queued input, then unread history. A row never stacks two
 * signals, so its geometry cannot change when a second one arrives.
 */
const status = computed<"running" | "needs" | "queued" | "unread" | null>(() => {
  if (props.running) return "running";
  if (props.needsYou > 0) return "needs";
  if (props.queued) return "queued";
  if (props.unread > 0) return "unread";
  return null;
});
/** A Bot row explains running work in its subtitle instead of repeating the
 *  same state in the trailing slot. One row still carries one status. */
const inlineRunning = computed(() => !grid.value && botRow.value && props.running);
const trailingStatus = computed(() => inlineRunning.value ? null : status.value);
const hasSubtitle = computed(() => !grid.value
  && botRow.value
  && (inlineRunning.value || Boolean(props.subtitle?.trim())));
const queuedLabel = computed(() => resolveThreadLocale(props.locale) === "zh" ? "排队中" : "Queued");
const needsYouLabel = computed(() => `${t("needsYou")}: ${props.needsYou}`);
const activeTurn = computed(() => props.store.activeTurn({ instanceId: props.instanceId, threadId: props.thread.id }));
/** The row's real live stage: an open interaction means the turn is blocked on
 *  a person even when its attempt is still marked running. */
const liveStatus = computed<"thinking" | "executing" | "waiting" | "interrupted">(() => {
  if (props.needsYou > 0 || activeTurn.value?.state === "waiting-human") return "waiting";
  const turnState = activeTurn.value?.state;
  if (turnState === "accepted" || turnState === "routing") return "thinking";
  if (turnState === "paused") return "interrupted";
  return "executing";
});
const liveStageLabel = computed(() => {
  const zh = resolveThreadLocale(props.locale) === "zh";
  if (liveStatus.value === "waiting") return zh ? "等待确认" : "Needs confirmation";
  if (liveStatus.value === "thinking") return zh ? "思考中" : "Thinking";
  if (liveStatus.value === "interrupted") return zh ? "已中断" : "Interrupted";
  return t("running");
});
const statusLabel = computed(() => {
  if (status.value === "running") return t("running");
  if (status.value === "needs") return needsYouLabel.value;
  if (status.value === "queued") return queuedLabel.value;
  if (status.value === "unread") return `${t("unreadEvents")}: ${props.unread}`;
  return "";
});
const vFocus: Directive<HTMLInputElement> = {
  mounted(el) {
    el.focus();
    el.select();
  },
};
const slotContext = computed(() => ({
  scope: { instanceId: props.instanceId, threadId: props.thread.id },
  instanceId: props.instanceId,
  thread: props.thread,
  kind: props.thread.kind,
  depth: props.depth ?? 0,
  pinned: props.pinned,
  unread: props.unread,
  needsYou: props.needsYou,
  running: props.running,
  queued: props.queued ?? false,
  status: status.value,
  startedAt: props.startedAt,
  stage: liveStatus.value,
  disabled: props.disabled ?? false,
  actions,
}));
const badgeKey = computed(() => `badges:${props.pinned}:${status.value}:${liveStatus.value}:${props.unread}:${props.needsYou}:${props.running}:${props.startedAt ?? ""}`);
const menuOpen = ref(false);
const menuTrigger = ref<HTMLButtonElement | null>(null);
const menuPanel = ref<HTMLElement | null>(null);
const menuPoint = ref<{ x: number; y: number } | null>(null);
const menuPosition = ref({ top: "0.5rem", left: "0.5rem" });

function closeMenu(focusTrigger = false): void {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  menuPoint.value = null;
  if (props.deleteConfirm) emit("deleteCancel");
  if (focusTrigger) void nextTick(() => menuTrigger.value?.focus());
}

function placeMenu(): void {
  const width = menuPanel.value?.offsetWidth || 176;
  const margin = 8;
  const viewportWidth = window.innerWidth || 0;
  const viewportHeight = window.innerHeight || 0;
  const point = menuPoint.value;
  if (point) {
    // Context menus grow from the pointer and stay wholly on screen.
    const height = menuPanel.value?.offsetHeight || 216;
    let left = Math.min(Math.max(margin, point.x), Math.max(margin, viewportWidth - width - margin));
    let top = Math.min(Math.max(margin, point.y + 2), Math.max(margin, viewportHeight - height - margin));
    if (!viewportWidth) left = point.x;
    if (!viewportHeight) top = point.y + 2;
    menuPosition.value = { top: `${top}px`, left: `${left}px` };
    return;
  }
  const trigger = menuTrigger.value;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const height = menuPanel.value?.offsetHeight || 0;
  const gap = 4;
  let left = rect.right - width;
  if (viewportWidth) left = Math.min(Math.max(margin, left), viewportWidth - width - margin);
  let top = rect.bottom + gap;
  if (viewportHeight && height && top + height > viewportHeight - margin) {
    top = Math.max(margin, rect.top - height - gap);
  }
  menuPosition.value = { top: `${top}px`, left: `${left}px` };
}

function openMenu(): void {
  menuOpen.value = true;
  void nextTick(placeMenu);
}

function openMenuAt(event: MouseEvent): void {
  if (props.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  menuPoint.value = { x: event.clientX, y: event.clientY };
  openMenu();
}

function toggleMenu(): void {
  if (menuOpen.value) closeMenu();
  else {
    menuPoint.value = null;
    openMenu();
  }
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !menuOpen.value) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenu(true);
}

function onContextKeydown(event: KeyboardEvent): void {
  if (props.disabled) return;
  if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
  event.preventDefault();
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  menuPoint.value = { x: rect.left + 10, y: rect.bottom };
  openMenu();
}

function onMenuScroll(): void {
  closeMenu();
}

watch(menuOpen, (open) => {
  if (open) {
    document.addEventListener("keydown", onMenuKeydown, true);
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", onMenuScroll, true);
    return;
  }
  document.removeEventListener("keydown", onMenuKeydown, true);
  window.removeEventListener("resize", placeMenu);
  window.removeEventListener("scroll", onMenuScroll, true);
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onMenuKeydown, true);
  window.removeEventListener("resize", placeMenu);
  window.removeEventListener("scroll", onMenuScroll, true);
});

function onMenuAction(event: MouseEvent): void {
  if ((event.target as Element | null)?.closest("button")) closeMenu();
}

function startAction(action: () => void): void {
  closeMenu();
  action();
}

function onGridOpen(event: MouseEvent): void {
  emit("open", event.shiftKey);
}

function onGridAuxClick(event: MouseEvent): void {
  if (event.button !== 1) return;
  event.preventDefault();
  event.stopPropagation();
  emit("open", true);
}

function onGridPointerDown(event: MouseEvent): void {
  // Middle-click opens a split; suppress the browser's autoscroll gesture.
  if (event.button === 1) event.preventDefault();
}

function requestDelete(): void {
  const pending = props.deleteConfirm;
  emit("delete");
  if (pending || props.thread.kind === "direct" || props.thread.kind === "group") closeMenu();
}

const actionsKey = computed(() => [
  "actions",
  props.pinned,
  props.unread,
  props.needsYou,
  props.running,
  props.startedAt ?? "",
  liveStatus.value,
  props.thread.revision,
  props.thread.status,
  props.thread.title ?? "",
  props.renaming,
  props.deleteConfirm,
  props.disabled ?? false,
].join(":"));
</script>

<template>
  <li
    class="thread-row"
    :class="{ active, archived: thread.status === 'archived', pinned, disabled, 'thread-row-nested': depth, 'thread-row-grid': grid, 'menu-open': menuOpen }"
    :data-test="`thread-row-${thread.id}`"
    :data-depth="depth ?? 0"
    :data-layout="grid ? 'grid' : 'list'"
    @contextmenu="openMenuAt($event)"
  >
    <button
      v-if="grid"
      type="button"
      class="thread-row-grid-main"
      @click="onGridOpen"
      @auxclick="onGridAuxClick"
      @mousedown="onGridPointerDown"
      @keydown="onContextKeydown"
    >
      <span class="thread-row-grid-avatar">
        <BotAvatar v-if="thread.kind === 'direct'" :avatar="avatar" :driver="driver" :name="thread.title || thread.profileId" :size="40" static />
        <GroupAvatarStack v-else :bots="members ?? []" :size="40" :name="thread.title || kindLabel" :total-count="members?.length ?? 0" :disabled-count="disabledMembers" decorative />
        <span
          v-if="status"
          class="thread-row-grid-status"
          :class="`thread-row-grid-status-${status}`"
          :data-status="status"
          data-test="teammate-status-dot"
          role="img"
          :aria-label="statusLabel"
          :title="statusLabel"
        />
      </span>
      <input
        v-if="renaming"
        v-focus
        :value="renameDraft"
        class="thread-rename thread-grid-rename"
        data-test="thread-rename-input"
        data-ring="container"
        @click.stop
        @input="emit('renameUpdate', ($event.target as HTMLInputElement).value)"
        @keydown.enter.prevent="emit('renameCommit')"
        @keydown.esc.prevent="emit('renameCancel')"
        @blur="emit('renameCommit')"
      />
      <span v-else class="thread-row-grid-name" :title="thread.title || thread.id">
        {{ thread.title || thread.id }}
      </span>
    </button>

    <button v-else type="button" class="thread-row-main" @click="emit('open', false)" @keydown="onContextKeydown">
      <span v-if="thread.kind === 'direct'" class="thread-row-avatar">
        <BotAvatar :avatar="avatar" :driver="driver" :name="thread.title || thread.profileId" :size="32" static />
      </span>
      <span v-else-if="thread.kind === 'group' || thread.kind === 'topic'" class="thread-row-avatar">
        <GroupAvatarStack :bots="members ?? []" :size="32" :name="thread.title || kindLabel" :total-count="members?.length ?? 0" :disabled-count="disabledMembers" decorative />
      </span>
      <span v-else class="thread-row-avatar thread-row-session-glyph" aria-hidden="true">
        <AgentIcon :driver="driver" :size="16" />
      </span>
      <span class="thread-row-copy">
        <span class="thread-row-name">
          <span v-if="showKindLabel" class="thread-kind" :data-test="`thread-kind-${thread.id}`">{{ kindLabel }}</span>
          <input
            v-if="renaming"
            v-focus
            :value="renameDraft"
            class="thread-rename"
            data-test="thread-rename-input"
            data-ring="container"
            @click.stop
            @input="emit('renameUpdate', ($event.target as HTMLInputElement).value)"
            @keydown.enter.prevent="emit('renameCommit')"
            @keydown.esc.prevent="emit('renameCancel')"
            @blur="emit('renameCommit')"
          />
          <span v-else class="thread-row-title" :title="thread.title || thread.id">
            {{ thread.title || thread.id }}
          </span>
          <span v-if="disabled && !renaming" class="thread-row-disabled" data-test="thread-disabled-label">{{ t('disabled') }}</span>
        </span>
        <span v-if="hasSubtitle" class="thread-row-subtitle" :data-test="inlineRunning ? 'thread-subtitle-running' : 'thread-subtitle'" :title="inlineRunning ? undefined : subtitle">
          <template v-if="inlineRunning">
            <span class="thread-row-running-label" :class="{ 'is-waiting': liveStatus === 'waiting' }">{{ liveStageLabel }}</span>
            <LiveTurnRow v-if="startedAt" :started-at="startedAt" :status="liveStatus" :locale="locale" compact />
          </template>
          <template v-else>{{ subtitle }}</template>
        </span>
      </span>
    </button>
    <Pin v-if="grid && pinned" :size="11" class="thread-row-grid-pin" :aria-label="t('pinned')" data-test="thread-grid-pinned" />
    <div v-if="grid" class="thread-row-grid-plugin-badges" data-test="thread-row-grid-badges">
      <PluginSlot :key="badgeKey" :context-key="badgeKey" name="sidebar.row.badges" :context="slotContext" />
    </div>
    <div v-else class="thread-row-badges" data-test="thread-row-badges">
      <PluginSlot :key="badgeKey" :context-key="badgeKey" name="sidebar.row.badges" :context="slotContext">
        <Pin v-if="pinned" :size="11" class="thread-row-pin" :aria-label="t('pinned')" data-test="thread-pinned" />
        <span v-if="trailingStatus === 'running'" class="thread-row-spinner" role="img" :aria-label="t('running')" :title="t('running')" data-test="thread-status-running">
          <LoaderCircle :size="12" :stroke-width="1.75" aria-hidden="true" />
        </span>
        <LiveTurnRow v-if="trailingStatus === 'running'" :started-at="startedAt" :status="liveStatus" :locale="locale" compact />
        <span
          v-else-if="trailingStatus === 'needs'"
          class="thread-row-status-dot thread-row-status-needs"
          role="img"
          :aria-label="needsYouLabel"
          :title="needsYouLabel"
          data-test="needs-you-badge"
        />
        <span
          v-else-if="trailingStatus === 'queued'"
          class="thread-row-status-icon"
          role="img"
          :aria-label="queuedLabel"
          :title="queuedLabel"
          data-test="thread-status-queued"
        ><CircleDashed :size="13" :stroke-width="1.75" aria-hidden="true" /></span>
        <span
          v-else-if="trailingStatus === 'unread'"
          class="thread-row-badge thread-row-unread"
          role="img"
          :title="`${t('unreadEvents')}: ${unread}`"
          :aria-label="`${t('unreadEvents')}: ${unread}`"
          data-test="unread-badge"
        >{{ unread }}</span>
      </PluginSlot>
    </div>
    <div class="thread-row-actions">
      <PluginSlot :key="actionsKey" :context-key="actionsKey" name="sidebar.row.actions" :context="slotContext">
        <template v-if="disabled && thread.kind !== 'topic'">
          <button
            type="button"
            class="thread-row-default-action"
            :data-test="`thread-restore-${thread.id}`"
            :aria-label="t('enable')"
            @click.stop="emit('restore')"
          ><Power :size="13" /></button>
          <PluginSlot name="sidebar.thread-actions" :context="{ scope: { instanceId, threadId: thread.id }, thread }" />
        </template>
        <template v-else>
          <button
            ref="menuTrigger"
            type="button"
            class="thread-row-default-action"
            data-test="thread-row-menu"
            :aria-label="menuLabel"
            :title="menuLabel"
            aria-haspopup="menu"
            :aria-expanded="menuOpen"
            @click.stop="toggleMenu"
          ><MoreHorizontal :size="14" /></button>
          <div
            v-if="menuOpen"
            ref="menuPanel"
            class="thread-row-menu-panel"
            data-test="thread-row-menu-panel"
            role="menu"
            :aria-label="menuLabel"
            :style="{ top: menuPosition.top, left: menuPosition.left }"
            @click.stop="onMenuAction"
          >
            <button v-if="unread > 0" type="button" role="menuitem" data-test="thread-row-mark-read" @click.stop="startAction(() => emit('markRead'))">
              <CheckCheck :size="13" />
              {{ markAsReadLabel }}
            </button>
            <button type="button" role="menuitem" :data-test="`thread-pin-${thread.id}`" @click.stop="startAction(() => emit('pin'))">
              <PinOff v-if="pinned" :size="13" />
              <Pin v-else :size="13" />
              {{ t(pinned ? 'unpinThread' : 'pinThread') }}
            </button>
            <button type="button" role="menuitem" data-test="thread-rename" @click.stop="startAction(() => emit('rename'))">
              <Pencil :size="13" />
              {{ t('rename') }}
            </button>
            <button type="button" role="menuitem" data-test="thread-split" @click.stop="startAction(() => emit('open', true))">
              <SplitSquareHorizontal :size="13" />
              {{ t('openInSplit') }}
            </button>
            <button type="button" role="menuitem" data-test="thread-archive" @click.stop="startAction(() => emit('archive'))">
              <Archive :size="13" />
              {{ t(thread.status === 'archived' ? 'unarchiveThread' : 'archiveThread') }}
            </button>
            <button
              type="button"
              role="menuitem"
              class="danger"
              data-test="thread-delete"
              @click.stop="requestDelete"
            >
              <Trash2 :size="13" />
              {{ t(deleteConfirm ? 'confirmDeleteThread' : 'deleteThread') }}
            </button>
            <PluginSlot name="sidebar.thread-actions" :context="{ scope: { instanceId, threadId: thread.id }, thread }" />
          </div>
          <div v-if="menuOpen" class="thread-row-menu-backdrop" data-test="thread-row-menu-backdrop" @click.stop="closeMenu()" @contextmenu.prevent.stop />
        </template>
      </PluginSlot>
    </div>
  </li>
</template>

<style scoped>
.thread-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  border-radius: 10px;
  padding: 0.125rem 1.75rem 0.125rem 0.125rem;
  transition: background-color 120ms ease, box-shadow 120ms ease;
}
.thread-row:hover { background: var(--fill-hover); }
/* Selection paints inside the row: an inset ring plus the shared raised
   surface, never a real border, so selecting or clearing a row keeps every
   pixel of its height and its neighbours' offset identical. */
.thread-row.active {
  background: var(--raised);
  box-shadow: inset 0 0 0 1px var(--hairline-strong), var(--shadow-select);
}
.thread-row.archived .thread-row-title { color: var(--fg-muted); }
.thread-row.disabled .thread-row-title { color: var(--fg-muted); }
.thread-row-disabled { border-radius: 999px; background: color-mix(in srgb, var(--fg) 8%, transparent); color: var(--fg-muted); padding: 0.0625rem 0.3125rem; font-size: 0.5625rem; font-weight: 600; }
.thread-row-nested .thread-row-main { padding-left: 1.375rem; }
.thread-row-nested .thread-row-main::before {
  content: "";
  position: absolute;
  left: 0.9rem;
  top: 50%;
  width: 0.3rem;
  height: 0.3rem;
  border-left: 1px solid var(--hairline-strong);
  border-bottom: 1px solid var(--hairline-strong);
  transform: translateY(-50%) rotate(-45deg);
}
.thread-row-avatar {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 2rem;
  height: 2rem;
  --avatar-ring: rgb(var(--c-bg));
}
.thread-row:hover .thread-row-avatar { --avatar-ring: rgb(var(--c-surface-2)); }
.thread-row.active .thread-row-avatar { --avatar-ring: rgb(var(--c-raised)); }
.thread-row-session-glyph {
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg-muted);
}
.thread-row.active .thread-row-session-glyph { background: var(--surface-2); color: var(--fg); }
.thread-row-main {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--fg);
  padding: 0.4375rem 0.4375rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
/* Keyboard focus paints inside the row for the same reason selection does:
   the outer global ring would spill into the neighbouring row's pixels. */
.thread-row-main:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 55%, transparent);
}
.thread-kind {
  flex: none;
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--fg-muted);
  padding: 0.0625rem 0.3125rem;
  font-size: 0.5625rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-row-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-row-copy {
  display: grid;
  flex: 1;
  min-width: 0;
  row-gap: 0.125rem;
}
.thread-row-name {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  min-width: 0;
}
.thread-row-name .thread-row-title { flex: 0 1 auto; }
.thread-row-subtitle {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.25;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-row.active .thread-row-subtitle { color: color-mix(in srgb, var(--fg) 68%, transparent); }
.thread-row-running-label { color: var(--accent); margin-right: 0.25rem; }
.thread-row-running-label.is-waiting { color: var(--warning); }
.thread-row-subtitle :deep(.live-turn-row) {
  gap: 0.25rem;
  border-radius: 0;
  background: transparent;
  color: var(--accent);
  padding: 0;
  font-family: inherit;
  font-size: inherit;
  line-height: inherit;
}
.thread-row-grid {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
  min-height: 5.25rem;
  border-radius: 12px;
  padding: 0;
  animation: thread-grid-in var(--dur-overlay-in) var(--ease);
}
.thread-row-grid:hover { background: var(--fill-hover); }
.thread-row-grid.active {
  background: var(--raised);
  box-shadow: inset 0 0 0 1px var(--hairline-strong), var(--shadow-select);
}
.thread-row-grid-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  width: 100%;
  min-width: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: var(--fg);
  padding: 0.5rem 0.25rem;
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.thread-row-grid-main:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--accent) 55%, transparent);
}
.thread-row-grid-avatar {
  position: relative;
  display: grid;
  flex: none;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  --avatar-ring: rgb(var(--c-bg));
}
.thread-row-grid:hover .thread-row-grid-avatar,
.thread-row-grid.active .thread-row-grid-avatar { --avatar-ring: rgb(var(--c-raised)); }
.thread-row-grid-name {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
}
.thread-row-grid.disabled .thread-row-grid-main { opacity: 0.55; }
.thread-row-grid.disabled .thread-row-grid-name { color: var(--fg-muted); }
.thread-row-grid-pin {
  position: absolute;
  top: 0.25rem;
  left: 0.25rem;
  color: var(--accent);
  pointer-events: none;
}
.thread-row-grid-plugin-badges {
  position: absolute;
  top: 0.25rem;
  left: 0.25rem;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
}
.thread-row-grid-plugin-badges:empty { display: none; }
.thread-row-grid-status {
  position: absolute;
  right: -0.0625rem;
  bottom: 0.0625rem;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 999px;
  box-shadow: 0 0 0 2px var(--avatar-ring);
  transition: background-color 180ms ease, box-shadow 180ms ease;
}
.thread-row-grid-status-running {
  background: var(--warning);
  animation: thread-grid-breathe 2s ease-in-out infinite;
}
.thread-row-grid-status-needs { background: var(--danger); }
.thread-row-grid-status-queued { background: var(--fg-muted); }
.thread-row-grid-status-unread { background: var(--accent); }
.thread-row-grid .thread-row-actions {
  position: absolute;
  top: 0.125rem;
  right: 0.125rem;
  display: flex;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}
.thread-row-grid:hover .thread-row-actions,
.thread-row-grid:focus-within .thread-row-actions,
.thread-row-grid.menu-open .thread-row-actions {
  opacity: 1;
  pointer-events: auto;
}
.thread-row-grid .thread-row-default-action {
  position: static;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 0.375rem;
  background: color-mix(in srgb, var(--bg) 76%, transparent);
  transform: none;
}
.thread-row-grid .thread-row-default-action:hover { background: var(--surface); }
.thread-grid-rename { width: 100%; font-size: 0.75rem; }
.thread-row-badges {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  min-height: 1rem;
}
.thread-row-pin { flex: none; color: var(--accent); }
/* One 1rem slot for every trailing signal: the row's height never depends on
   which status is showing, and nothing pushes the `⋯` trigger around. */
.thread-row-spinner,
.thread-row-status-icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1rem;
  height: 1rem;
  color: var(--fg-muted);
}
.thread-row-spinner svg { animation: thread-row-spin 1s linear infinite; }
/* Running keeps its own pulse dot out of the chip: the ring above already
   says "in flight", two moving marks in one row is noise. */
.thread-row :deep(.live-turn-pulse) { display: none; }
.thread-row-subtitle :deep(.live-turn-pulse) { display: block; }
/* Semantic colours stay semantic on the selected row; they are not the row's
   foreground and must not invert with it. */
.thread-row.active .thread-row-spinner,
.thread-row.active .thread-row-status-icon { color: var(--fg); }
.thread-row-status-dot {
  flex: none;
  width: 0.5rem;
  height: 0.5rem;
  margin: 0 0.25rem;
  border-radius: 999px;
  background: var(--warning);
}
.thread-row-badge {
  display: inline-grid;
  flex: none;
  place-items: center;
  min-width: 1rem;
  height: 1rem;
  border-radius: 999px;
  padding: 0 0.25rem;
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1;
}
.thread-row-unread {
  background: var(--accent-soft);
  color: var(--accent);
}
.thread-rename {
  min-width: 0;
  width: 100%;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.375rem;
  outline: none;
  background: var(--bg);
  color: var(--fg);
  padding: 0.125rem 0.375rem;
  font: inherit;
  font-size: 0.8125rem;
}
.thread-rename:focus,
.thread-rename:focus-visible {
  border-color: color-mix(in srgb, var(--fg) 32%, var(--border));
  box-shadow: none;
}
.thread-row-actions {
  display: none;
  align-items: center;
  gap: 0.0625rem;
}
.thread-row:hover .thread-row-actions,
.thread-row:focus-within .thread-row-actions,
.thread-row.menu-open .thread-row-actions {
  display: flex;
}
.thread-row-default-action {
  position: absolute;
  top: 50%;
  right: 0.25rem;
  display: inline-grid;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.25rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  font: inherit;
  font-size: 0.625rem;
  cursor: pointer;
  transform: translateY(-50%);
}
.thread-row-default-action:hover { color: var(--fg); background: var(--surface); }
.thread-row-menu-panel {
  position: fixed;
  z-index: 41;
  display: grid;
  width: 11rem;
  padding: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: thread-row-menu-in var(--dur-overlay-in) var(--ease);
}
.thread-row-menu-panel button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.thread-row-menu-panel button:hover { background: var(--bg); }
.thread-row-menu-panel button.danger { color: var(--danger); }
.thread-row-menu-panel button.danger:hover { background: color-mix(in srgb, var(--danger) 10%, transparent); }
.thread-row-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
}
@keyframes thread-row-spin {
  to { transform: rotate(360deg); }
}
@keyframes thread-grid-breathe {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.55; transform: scale(0.82); }
}
@keyframes thread-grid-in {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes thread-row-menu-in {
  from { opacity: 0; transform: translateY(-3px) scale(0.98); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
/* Mobile breakpoint, not hover capability: narrow windows on a mouse-driven
   laptop still get thumb-sized targets, and touch laptops stay consistent. */
@media (max-width: 1023px) {
  .thread-row-actions { display: flex; }
  /* A phone list row is a full-width target: 52px tall, a 44px menu button on
     the trailing edge and a real safe scroll area behind the floating `+`. */
  .thread-row { padding-right: 3rem; }
  .thread-row-main {
    min-height: 3.25rem;
    gap: 0.5rem;
    padding: 0.5rem;
    font-size: 0.875rem;
  }
  .thread-row-default-action {
    right: 0;
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 0.5rem;
  }
  .thread-row-menu-panel button {
    min-height: 2.75rem;
    font-size: 0.8125rem;
  }
  .thread-row-grid { min-height: 5.75rem; padding: 0; }
  .thread-row-grid-main { padding: 0.5rem 0.25rem; }
  .thread-row-grid .thread-row-default-action {
    width: 1.75rem;
    height: 1.75rem;
    background: transparent;
    color: var(--fg-muted);
    opacity: 0.55;
  }
  .thread-row-grid .thread-row-default-action:hover,
  .thread-row-grid .thread-row-default-action:focus-visible {
    background: var(--surface);
    color: var(--fg);
    opacity: 1;
  }
}
@media (hover: none) {
  /* Wide touch screens have no hover to reveal the row menu, so keep the
     trailing action visible; size rules remain breakpoint-owned below. */
  .thread-row-actions {
    display: flex;
    opacity: 1;
  }
  .thread-row-grid .thread-row-actions {
    opacity: 1;
    pointer-events: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-row-menu-panel { animation: none; }
  .thread-row-spinner svg { animation: none; }
  .thread-row-grid { animation: none; }
  .thread-row-grid-status-running { animation: none; }
  .thread-row-subtitle :deep(.live-turn-pulse) { animation: none; }
}
</style>
