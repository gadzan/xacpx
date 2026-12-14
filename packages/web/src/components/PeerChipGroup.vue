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
  locale?: string;
}>();
const emit = defineEmits<{ mention: [member: AvatarMember]; inspect: [member: AvatarMember] }>();
const { t, locale: i18nLocale } = useI18n();
const zh = computed(() => (props.locale ?? i18nLocale.value).startsWith("zh"));

const visible = computed(() => props.members.filter((member) => member.retired !== true));
const hidden = computed(() => props.members.length - visible.value.length + (props.disabledCount ?? 0));
const running = computed(() => new Set(props.runningIds ?? []));
const online = computed(() => props.onlineIds ? new Set(props.onlineIds) : null);
const allNames = computed(() => props.members.map((member) => name(member)).filter(Boolean).join(" · "));
const hiddenNames = computed(() => props.members
  .filter((member) => !visible.value.includes(member))
  .map((member) => name(member)));
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let suppressedMemberId: string | null = null;

function cancelPress(): void {
  if (pressTimer) clearTimeout(pressTimer);
  pressTimer = null;
}
function startPress(member: AvatarMember): void {
  cancelPress();
  suppressedMemberId = null;
  pressTimer = setTimeout(() => {
    pressTimer = null;
    suppressedMemberId = member.id;
    emit("inspect", member);
  }, 450);
}
function mention(member: AvatarMember): void {
  if (suppressedMemberId === member.id) {
    suppressedMemberId = null;
    return;
  }
  suppressedMemberId = null;
  if (member.enabled === false) return;
  emit("mention", member);
}
function inspect(member: AvatarMember): void {
  cancelPress();
  suppressedMemberId = null;
  emit("inspect", member);
}
onBeforeUnmount(cancelPress);

function name(member: AvatarMember): string {
  return member.name ?? member.id;
}
function state(member: AvatarMember): "running" | "online" | "offline" | "disabled" {
  if (member.enabled === false) return "disabled";
  if (running.value.has(member.id)) return "running";
  if (online.value && !online.value.has(member.id)) return "offline";
  return "online";
}
function statusLabel(member: AvatarMember): string {
  const status = state(member);
  const role = member.id === props.leadId ? (zh.value ? "主持伙伴" : "Lead") : (zh.value ? "伙伴" : "Member");
  if (status === "online") return `${name(member)} · ${role}`;
  const activity = status === "running" ? (zh.value ? "发言中" : "Speaking")
    : status === "offline" ? (zh.value ? "离线" : "Offline")
      : (zh.value ? "已停用" : "Disabled");
  return `${name(member)} · ${role} · ${activity}`;
}

function memberTitle(member: AvatarMember): string {
  return `${statusLabel(member)} · ${t('group.memberActions', { name: name(member) })}`;
}

const hiddenTitle = computed(() => {
  if (hidden.value <= 0) return "";
  const names = hiddenNames.value.join(" · ");
  const count = zh.value ? `还有 ${hidden.value} 位` : `${hidden.value} more`;
  return names ? `${count} · ${names}` : count;
});
</script>

<template>
  <div
    v-if="members.length"
    class="peer-chip-group"
    data-test="peer-chip-group"
    :title="allNames"
    aria-live="polite"
    aria-relevant="text"
  >
    <button
      v-for="member in visible"
      :key="member.id"
      type="button"
      class="peer-chip"
      :data-test="`peer-chip-${member.id}`"
      :data-state="state(member)"
      :aria-label="statusLabel(member)"
      :aria-disabled="member.enabled === false"
      :title="memberTitle(member)"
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
      <span v-if="state(member) !== 'online'" class="peer-chip-dot" :class="state(member)" aria-hidden="true" />
    </button>
    <span
      v-if="hidden > 0"
      class="peer-chip-more"
      data-test="peer-chip-more"
      role="note"
      :title="hiddenTitle"
      :aria-label="hiddenTitle"
    >+{{ hidden }}</span>
    <span class="peer-chip-arrows" aria-hidden="true">
      <ArrowRight :size="10" /><ArrowLeft :size="10" />
    </span>
  </div>
</template>

<style scoped>
.peer-chip-group { display: flex; min-width: 0; max-width: 100%; flex-wrap: wrap; align-items: center; gap: .25rem; }
.peer-chip { display: inline-flex; min-width: 0; max-width: min(100%, 10rem); align-items: center; gap: .3rem; border: 1px solid var(--hairline); border-radius: var(--r-pill); background: rgb(var(--c-bg) / .6); padding: .125rem .4rem .125rem .2rem; color: var(--fg-muted); font: inherit; font-size: .6875rem; cursor: pointer; transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease); }
.peer-chip:hover { background: var(--fill-hover); color: var(--fg); }
.peer-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.peer-chip[data-state="running"] { border-color: color-mix(in srgb, var(--accent) 28%, var(--hairline)); background: color-mix(in srgb, var(--accent) 9%, var(--surface)); color: var(--accent); }
.peer-chip[data-state="offline"], .peer-chip[data-state="disabled"] { opacity: .62; }
.peer-chip[data-state="disabled"] { cursor: default; }
.peer-chip-name { min-width: 0; max-width: 7rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; color: var(--fg); }
.peer-chip-lead { flex: none; color: var(--warn); }
.peer-chip-dot { width: .375rem; height: .375rem; flex: none; border-radius: 999px; background: var(--fg-muted); }
.peer-chip-dot.running { background: var(--accent); animation: peer-pulse 1.6s ease-in-out infinite; }
.peer-chip-dot.offline { background: var(--fg-muted); opacity: .45; }
.peer-chip-dot.disabled { background: var(--fg-muted); opacity: .35; }
.peer-chip-more { border: 1px solid var(--hairline); border-radius: var(--r-pill); background: var(--fill-track); padding: .125rem .4rem; color: var(--fg-muted); font-size: .6875rem; white-space: nowrap; }
.peer-chip-arrows { display: inline-flex; margin-left: .125rem; color: var(--fg-muted); opacity: .5; }
@keyframes peer-pulse { 50% { opacity: .35; } }
@media (pointer: coarse) { .peer-chip { min-height: 2.75rem; padding-inline: .5rem; } }
@media (prefers-reduced-motion: reduce) { .peer-chip-dot.running { animation: none; } .peer-chip { transition: none; } }
</style>
