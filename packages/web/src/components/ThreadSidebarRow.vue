<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type Directive } from "vue";
import { Archive, MoreHorizontal, Pencil, Pin, PinOff, Power, SplitSquareHorizontal, Trash2 } from "lucide-vue-next";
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
  startedAt?: string;
  renaming: boolean;
  renameDraft: string;
  deleteConfirm: boolean;
  disabled?: boolean;
  locale?: ThreadLocale | string;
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
const showKindLabel = computed(() => props.thread.kind !== "session" || props.kindLabel !== t("kindSession"));
const menuLabel = computed(() => resolveThreadLocale(props.locale) === "zh" ? "更多操作" : "More actions");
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
  startedAt: props.startedAt,
  disabled: props.disabled ?? false,
  actions,
}));
const badgeKey = computed(() => `badges:${props.pinned}:${props.unread}:${props.needsYou}:${props.running}:${props.startedAt ?? ""}`);
const menuOpen = ref(false);
const menuTrigger = ref<HTMLButtonElement | null>(null);
const menuPanel = ref<HTMLElement | null>(null);
const menuPosition = ref({ top: "0.5rem", left: "0.5rem" });

function closeMenu(focusTrigger = false): void {
  if (!menuOpen.value) return;
  menuOpen.value = false;
  if (props.deleteConfirm) emit("deleteCancel");
  if (focusTrigger) void nextTick(() => menuTrigger.value?.focus());
}

function placeMenu(): void {
  const trigger = menuTrigger.value;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const width = menuPanel.value?.offsetWidth || 176;
  const height = menuPanel.value?.offsetHeight || 0;
  const margin = 8;
  const gap = 4;
  const viewportWidth = window.innerWidth || 0;
  const viewportHeight = window.innerHeight || 0;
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

function toggleMenu(): void {
  if (menuOpen.value) closeMenu();
  else openMenu();
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !menuOpen.value) return;
  event.preventDefault();
  event.stopPropagation();
  closeMenu(true);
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
    :class="{ active, archived: thread.status === 'archived', pinned, disabled, 'thread-row-nested': depth, 'menu-open': menuOpen }"
    :data-test="`thread-row-${thread.id}`"
    :data-depth="depth ?? 0"
    @contextmenu.prevent.stop="openMenu"
  >
    <button type="button" class="thread-row-main" @click="emit('open', false)">
      <span v-if="thread.kind === 'direct'" class="thread-row-avatar">
        <BotAvatar :avatar="avatar" :driver="driver" :name="thread.title || thread.profileId" :size="32" static />
      </span>
      <span v-else-if="thread.kind === 'group' || thread.kind === 'topic'" class="thread-row-avatar">
        <GroupAvatarStack :bots="members ?? []" :size="32" :name="thread.title || kindLabel" :total-count="members?.length ?? 0" :disabled-count="disabledMembers" decorative />
      </span>
      <span v-else class="thread-row-avatar thread-row-session-glyph" aria-hidden="true">
        <AgentIcon :driver="driver" :size="16" />
      </span>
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
    </button>
    <div class="thread-row-badges">
      <PluginSlot :key="badgeKey" :context-key="badgeKey" name="sidebar.row.badges" :context="slotContext">
        <Pin v-if="pinned" :size="11" class="thread-row-pin" :aria-label="t('pinned')" data-test="thread-pinned" />
        <span v-if="unread > 0" class="thread-row-badge thread-row-unread" :title="t('unreadEvents')" :aria-label="`${t('unreadEvents')}: ${unread}`" data-test="unread-badge">{{ unread }}</span>
        <span v-if="needsYou > 0" class="thread-row-badge thread-row-needs-you" :title="`${t('needsYou')}: ${needsYou}`" data-test="needs-you-badge">{{ t('needsYou') }}</span>
        <LiveTurnRow v-if="running" :started-at="startedAt" :label="t('running')" />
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
  border-radius: 10px;
  padding: 0.125rem 1.75rem 0.125rem 0.125rem;
  transition: background-color 120ms ease, box-shadow 120ms ease;
}
.thread-row:hover { background: var(--fill-hover); }
.thread-row.active {
  background: var(--raised);
  box-shadow: var(--shadow-select);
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
.thread-row-badges {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
}
.thread-row-pin { flex: none; color: var(--accent); }
.thread-row-badge {
  flex: none;
  border-radius: 999px;
  padding: 0.0625rem 0.3125rem;
  font-size: 0.625rem;
  font-weight: 600;
  line-height: 1.2;
}
.thread-row-unread {
  background: var(--accent-soft);
  color: var(--accent);
}
.thread-row-needs-you {
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  color: var(--danger);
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
}
@media (hover: none) {
  /* Wide touch screens have no hover to reveal the row menu, so keep the
     trailing action visible; size rules remain breakpoint-owned below. */
  .thread-row-actions {
    display: flex;
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-row-menu-panel { animation: none; }
}
</style>
