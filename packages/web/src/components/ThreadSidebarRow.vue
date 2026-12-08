<script setup lang="ts">
import { computed } from "vue";
import { Archive, Pin, PinOff, Power, SplitSquareHorizontal, Trash2 } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import PluginSlot from "../thread/PluginSlot.vue";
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
  pin: [];
  restore: [];
  context: [event: MouseEvent];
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
  context: (event: MouseEvent) => emit("context", event),
};
const disabledMembers = computed(() => (props.members ?? []).filter((member) => member.enabled === false || member.retired === true).length);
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
    :class="{ active, archived: thread.status === 'archived', pinned, disabled, 'thread-row-nested': depth }"
    :data-test="`thread-row-${thread.id}`"
    :data-depth="depth ?? 0"
    @contextmenu.prevent="emit('context', $event)"
  >
    <button type="button" class="thread-row-main" @click="emit('open', false)">
      <span v-if="thread.kind === 'direct'" class="thread-row-avatar">
        <BotAvatar :avatar="avatar" :driver="store.driverFor({ instanceId, threadId: thread.id }) ?? thread.executionDriver" :name="thread.title || thread.profileId" :size="32" static />
      </span>
      <span v-else-if="thread.kind === 'group' || thread.kind === 'topic'" class="thread-row-avatar">
        <GroupAvatarStack :bots="members ?? []" :size="32" :name="thread.title || kindLabel" :total-count="members?.length ?? 0" :disabled-count="disabledMembers" decorative />
      </span>
      <span v-else class="thread-row-avatar thread-row-session-glyph" aria-hidden="true">
        <SplitSquareHorizontal :size="15" />
      </span>
      <span class="thread-kind" :data-test="`thread-kind-${thread.id}`">{{ kindLabel }}</span>
      <span v-if="!renaming" class="thread-row-title" :title="thread.title || thread.id">
        {{ thread.title || thread.id }}
      </span>
      <span v-if="disabled" class="thread-row-disabled" data-test="thread-disabled-label">{{ t('disabled') }}</span>
      <input
        v-else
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
        <button v-if="disabled && thread.kind !== 'topic'" type="button" :data-test="`thread-restore-${thread.id}`" :aria-label="t('enable')" @click.stop="emit('restore')"><Power :size="13" /></button>
        <template v-else>
        <button type="button" :data-test="`thread-pin-${thread.id}`" :aria-label="t(pinned ? 'unpinThread' : 'pinThread')" @click.stop="emit('pin')">
          <PinOff v-if="pinned" :size="13" />
          <Pin v-else :size="13" />
        </button>
        <button type="button" data-test="thread-rename" :aria-label="t('renameThread')" @click.stop="emit('rename')">{{ t('rename') }}</button>
        <button type="button" data-test="thread-split" :aria-label="t('openInSplit')" @click.stop="emit('open', true)">
          <SplitSquareHorizontal :size="14" />
        </button>
        <button type="button" data-test="thread-archive" :aria-label="t(thread.status === 'archived' ? 'unarchiveThread' : 'archiveThread')" @click.stop="emit('archive')">
          <Archive :size="14" />
        </button>
        <button
          type="button"
          class="danger"
          data-test="thread-delete"
          :aria-label="t(deleteConfirm ? 'confirmDeleteThread' : 'deleteThread')"
          @click.stop="emit('delete')"
        ><Trash2 :size="14" /></button>
        </template>
        <PluginSlot name="sidebar.thread-actions" :context="{ scope: { instanceId, threadId: thread.id }, thread }" />
      </PluginSlot>
    </div>
    <slot name="context" />
  </li>
</template>

<style scoped>
.thread-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 0.5rem;
  padding: 0.125rem;
}
.thread-row:hover { background: var(--bg); }
.thread-row.active { background: color-mix(in srgb, var(--accent) 12%, transparent); }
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
  border-left: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  transform: translateY(-50%) rotate(-45deg);
}
.thread-row-avatar {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 2rem;
  height: 2rem;
  --avatar-ring: rgb(var(--c-surface));
}
.thread-row:hover .thread-row-avatar { --avatar-ring: rgb(var(--c-bg)); }
.thread-row.active .thread-row-avatar { --avatar-ring: color-mix(in srgb, var(--accent) 12%, var(--surface)); }
.thread-row-session-glyph {
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg-muted);
}
.thread-row-main {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--fg);
  padding: 0.375rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.thread-kind {
  flex: none;
  border-radius: 0.25rem;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0.0625rem 0.25rem;
  font-size: 0.625rem;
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
  border-radius: 0.25rem;
  outline: none;
  background: var(--bg);
  color: var(--fg);
  padding: 0.125rem 0.25rem;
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
.thread-row:focus-within .thread-row-actions {
  display: flex;
}
@media (hover: none) {
  .thread-row-actions { display: flex; }
}
.thread-row-actions button {
  display: inline-grid;
  place-items: center;
  min-width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.25rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0 0.1875rem;
  font: inherit;
  font-size: 0.625rem;
  cursor: pointer;
}
.thread-row-actions button:hover { color: var(--fg); background: var(--surface); }
.thread-row-actions button.danger:hover { color: var(--danger); }
</style>
