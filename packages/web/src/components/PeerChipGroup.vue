<script setup lang="ts">
import { computed, onBeforeUnmount } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowLeft, ArrowRight, Crown } from "lucide-vue-next";
import type { AvatarMember } from "./GroupAvatarStack.vue";
import BotAvatar from "./BotAvatar.vue";

const props = defineProps<{
  members: AvatarMember[];
  /** Enabled members' ids that currently have a running turn/work item. */
  runningIds?: string[];
  /** Members known to be reachable. Omit when reachability is unknown. */
  onlineIds?: string[];
  leadId?: string;
  /** Disabled or retired members, kept in the count but not shown as chips. */
  disabledCount?: number;
}>();
const emit = defineEmits<{ mention: [member: AvatarMember]; inspect: [member: AvatarMember] }>();
const { t } = useI18n();

const visible = computed(() => props.members.filter((member) => member.enabled !== false && member.retired !== true));
const hidden = computed(() => props.members.length - visible.value.length + (props.disabledCount ?? 0));
const running = computed(() => new Set(props.runningIds ?? []));
const online = computed(() => props.onlineIds ? new Set(props.onlineIds) : null);
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let suppressClick = false;

function cancelPress(): void {
  if (pressTimer) clearTimeout(pressTimer);
  pressTimer = null;
}
function startPress(member: AvatarMember): void {
  cancelPress();
  pressTimer = setTimeout(() => {
    pressTimer = null;
    suppressClick = true;
    emit("inspect", member);
  }, 450);
}
function mention(member: AvatarMember): void {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  emit("mention", member);
}
function inspect(member: AvatarMember): void {
  cancelPress();
  emit("inspect", member);
}
onBeforeUnmount(cancelPress);

function name(member: AvatarMember): string {
  return member.name ?? member.id;
}
function state(member: AvatarMember): "running" | "online" | "offline" {
  if (running.value.has(member.id)) return "running";
  if (online.value && !online.value.has(member.id)) return "offline";
  return "online";
}
</script>

<template>
  <div v-if="members.length" class="peer-chip-group" data-test="peer-chip-group">
    <button
      v-for="member in visible"
      :key="member.id"
      type="button"
      class="peer-chip"
      :data-test="`peer-chip-${member.id}`"
      :data-state="state(member)"
      :title="t('group.memberActions', { name: name(member) })"
      @click="mention(member)"
      @pointerdown="startPress(member)"
      @pointerup="cancelPress"
      @pointerleave="cancelPress"
      @pointercancel="cancelPress"
      @contextmenu.prevent="inspect(member)"
    >
      <BotAvatar :avatar="member.avatar" :driver="member.driver" :name="name(member)" :size="16" static />
      <span class="peer-chip-name">{{ name(member) }}</span>
      <Crown v-if="member.id === leadId" :size="10" class="peer-chip-lead" aria-hidden="true" />
      <span class="peer-chip-dot" :class="state(member)" aria-hidden="true" />
    </button>
    <span v-if="hidden > 0" class="peer-chip-more" data-test="peer-chip-more">+{{ hidden }}</span>
    <span class="peer-chip-arrows" aria-hidden="true">
      <ArrowRight :size="10" /><ArrowLeft :size="10" />
    </span>
  </div>
</template>

<style scoped>
.peer-chip-group { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem; }
.peer-chip { display: inline-flex; max-width: 100%; align-items: center; gap: .3rem; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: rgb(var(--c-bg) / .6); padding: .125rem .4rem .125rem .2rem; color: var(--fg-muted); font: inherit; font-size: .6875rem; cursor: pointer; transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease); }
.peer-chip:hover { background: var(--fill-hover); color: var(--fg); }
.peer-chip-name { max-width: 7rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; color: var(--fg); }
.peer-chip-lead { flex: none; color: var(--warn); }
.peer-chip-dot { width: .375rem; height: .375rem; flex: none; border-radius: 999px; background: var(--run); }
.peer-chip-dot.running { background: var(--accent); animation: peer-pulse 1.2s ease-in-out infinite; }
.peer-chip-dot.offline { background: var(--fg-muted); opacity: .45; }
.peer-chip-more { border-radius: var(--r-pill); background: var(--fill-track); padding: .125rem .4rem; color: var(--fg-muted); font-size: .6875rem; }
.peer-chip-arrows { display: inline-flex; margin-left: .125rem; color: var(--fg-muted); opacity: .5; }
@keyframes peer-pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .peer-chip-dot.running { animation: none; } .peer-chip { transition: none; } }
</style>
