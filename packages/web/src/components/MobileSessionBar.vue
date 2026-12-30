<script setup lang="ts">
import { computed } from "vue";
import { ArrowLeft, ChevronDown, Inbox, MoreHorizontal, Search, UsersRound } from "lucide-vue-next";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import BrandLogo from "./BrandLogo.vue";
import ConnectionBadge from "./ConnectionBadge.vue";
import GroupAvatarStack, { type AvatarMember } from "./GroupAvatarStack.vue";
import type { ConnectionStatus } from "./connection-state";

/** The one floating glass row above a mobile conversation or the mobile home.
 *  Conversation keeps only back + title + `more`; search and inbox live inside
 *  the `more` quick-actions sheet. Home keeps search + inbox + `more`.
 *  The bar itself never blocks touches in empty spacing; controls re-enable
 *  pointer events for themselves. */
const props = withDefaults(defineProps<{
  title: string;
  subtitle: string;
  locale?: string;
  pageIndex?: number;
  pageCount?: number;
  inboxCount?: number;
  backDisabled?: boolean;
  home?: boolean;
  status?: ConnectionStatus;
  /** Real identity glyph for the title capsule: Bot avatar, group stack, or agent mark. */
  kind?: string;
  /** TOPIC-008: a Bot topic (parent direct) draws the Bot avatar, not a stack. */
  groupTopic?: boolean;
  driver?: string | null;
  avatar?: BotAvatarConfig;
  members?: AvatarMember[];
  /** Per-conversation activity; connection status above describes the instance. */
  activity?: "idle" | "running" | "pending";
  /** Team entry is available for this conversation. */
  teamAvailable?: boolean;
  /** Any member running or waiting for approval. */
  teamEnabled?: boolean;
  /** Aggregate member state text. */
  teamStatus?: string;
  /** Count shown in the aggregate state badge. */
  teamCount?: number;
  /** Why the team entry is disabled, when it is. */
  teamDisabledReason?: string;
}>(), { locale: "en", pageIndex: 0, pageCount: 1, inboxCount: 0, backDisabled: false, home: false, status: "online", activity: "idle", teamAvailable: false, teamEnabled: false, teamStatus: "", teamCount: 0, teamDisabledReason: "" });
const emit = defineEmits<{ back: []; "quick-switch": []; search: []; inbox: []; more: []; team: [] }>();
const zh = computed(() => props.locale.startsWith("zh"));
const pageLabel = computed(() => props.pageCount > 1 ? `${props.pageIndex + 1} / ${props.pageCount}` : "");
const disabledMembers = computed(() => (props.members ?? []).filter((member) => member.enabled === false || member.retired === true).length);
const labels = computed(() => zh.value
  ? { back: "返回", switch: "快速切换会话", search: "快速跳转", inbox: "待你处理", more: "更多操作", team: "团队", ready: "团队", off: "团队", running: "正在运行", pending: "等待确认" }
  : { back: "Back", switch: "Quick switch conversation", search: "Quick jump", inbox: "Needs you", more: "More actions", team: "Team", ready: "Team", off: "Team", running: "Running", pending: "Needs confirmation" });
const teamStateLabel = computed(() => {
  if (props.teamDisabledReason) return props.teamDisabledReason;
  const state = props.teamStatus || (props.teamEnabled ? labels.value.running : "");
  return [labels.value.team, state].filter(Boolean).join(" · ");
});
const activityLabel = computed(() => props.activity === "running" ? labels.value.running : labels.value.pending);
</script>

<template>
  <div
    class="mobile-session-bar"
    :class="{
      'is-home': home,
      'is-conversation': !home,
      'is-running': activity === 'running',
      'is-pending': activity === 'pending',
      'is-group': kind === 'group' || kind === 'topic',
      'is-bot': kind === 'direct',
    }"
    data-test="mobile-session-bar"
  >
    <div class="mobile-session-bar-frost" aria-hidden="true" />

    <template v-if="home">
      <div class="mobile-session-brand" data-test="mobile-home-brand">
        <BrandLogo mark-only :size="20" />
        <strong>xacpx</strong>
        <ConnectionBadge :status="status" :locale="locale" />
      </div>
      <button
        type="button"
        class="glass-control mobile-session-circle"
        data-test="workbench-command-open"
        :aria-label="labels.search"
        :title="labels.search"
        @click="emit('search')"
      ><Search :size="18" aria-hidden="true" /></button>
      <button
        type="button"
        class="glass-control mobile-session-circle mobile-session-inbox"
        data-test="workbench-inbox-open"
        :aria-label="labels.inbox"
        :title="labels.inbox"
        @click="emit('inbox')"
      >
        <Inbox :size="18" aria-hidden="true" />
        <span v-if="inboxCount > 0" class="mobile-session-count" data-test="workbench-inbox-count" aria-hidden="true">{{ inboxCount }}</span>
      </button>
      <button
        type="button"
        class="glass-control mobile-session-circle"
        data-test="mobile-more"
        :aria-label="labels.more"
        :title="labels.more"
        @click="emit('more')"
      ><MoreHorizontal :size="20" aria-hidden="true" /></button>
    </template>

    <template v-else>
      <button
        type="button"
        class="glass-control mobile-session-circle"
        data-test="mobile-back"
        :aria-label="labels.back"
        :title="labels.back"
        :disabled="backDisabled"
        @click="emit('back')"
      ><ArrowLeft :size="20" aria-hidden="true" /></button>
      <button
        type="button"
        class="glass-control mobile-session-title"
        data-test="mobile-session-title"
        :aria-label="labels.switch"
        :title="labels.switch"
        @click="emit('quick-switch')"
      >
        <span class="mobile-session-avatar ui-well">
          <BotAvatar
            v-if="kind === 'direct' || (kind === 'topic' && !groupTopic)"
            :avatar="avatar"
            :driver="driver"
            :name="title"
            :size="30"
            static
          />
          <GroupAvatarStack
            v-else-if="kind === 'group' || (kind === 'topic' && groupTopic)"
            :bots="members ?? []"
            :size="30"
            :name="title"
            :total-count="members?.length ?? 0"
            :disabled-count="disabledMembers"
            decorative
          />
          <AgentIcon v-else :driver="driver" :size="18" />
        </span>
        <span class="mobile-session-copy">
          <strong :title="title">{{ title }}</strong>
          <small :title="subtitle">{{ subtitle }}</small>
        </span>
        <span
          v-if="activity !== 'idle'"
          class="mobile-session-activity"
          :class="`is-${activity}`"
          role="img"
          :aria-label="activityLabel"
          data-test="mobile-session-activity"
        ><span class="mobile-session-activity-dot" aria-hidden="true" /></span>
        <span v-if="pageLabel" class="mobile-session-page" data-test="mobile-session-page">{{ pageLabel }}</span>
        <ChevronDown :size="14" class="mobile-session-chevron" />
      </button>
      <span class="mobile-session-trailing">
        <button
          v-if="teamAvailable"
          type="button"
          class="glass-control mobile-session-circle mobile-session-team"
          :class="{ 'is-active': teamEnabled }"
          data-test="mobile-team-open"
          :data-team-mode="teamEnabled ? 'ready' : 'off'"
          :data-team-state="teamStatus || undefined"
          :aria-label="teamStateLabel"
          :title="teamStateLabel"
          :aria-pressed="teamEnabled"
          :disabled="Boolean(teamDisabledReason)"
          @click="emit('team')"
        >
          <UsersRound :size="19" aria-hidden="true" />
          <span v-if="teamCount > 0" class="mobile-session-team-count" data-test="mobile-team-count" aria-hidden="true">{{ teamCount }}</span>
          <span v-else-if="teamEnabled" class="mobile-session-team-dot" data-test="mobile-team-dot" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="glass-control mobile-session-circle"
          data-test="mobile-more"
          :aria-label="labels.more"
          :title="labels.more"
          @click="emit('more')"
        ><MoreHorizontal :size="20" aria-hidden="true" /></button>
      </span>
    </template>
  </div>
</template>

<style scoped>
.mobile-session-bar {
  position: relative;
  z-index: 30;
  display: flex;
  flex: none;
  max-width: 100vw;
  height: calc(3.25rem + env(safe-area-inset-top, 0px));
  align-items: center;
  gap: 0.375rem;
  padding: env(safe-area-inset-top, 0px) 0.625rem 0;
  background: transparent;
  isolation: isolate;
  /* Only real controls receive touches; blank spacing stays transparent to the
     conversation or list sliding underneath. */
  pointer-events: none;
}
.mobile-session-bar.is-conversation {
  display: grid;
  grid-template-columns: 2.75rem minmax(0, 1fr) auto;
  min-width: 0;
}
.mobile-session-bar.is-conversation .mobile-session-title { width: 100%; }
@media (max-width: 1023px) {
  /* Float over the scrolling list/conversation instead of reserving a solid
     in-flow strip; consumers pad the content inset for readability. */
  .mobile-session-bar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
  }
}
/* A feathered tint, not a band: the blur and the page tone finish inside the
   bar's own 52px, so the content below starts on the page instead of on a
   divider. The mask keeps the blur thinning toward content. */
.mobile-session-bar-frost {
  position: absolute;
  inset: 0 0 auto;
  z-index: -1;
  height: 100%;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--bg) 92%, transparent) 0%,
    color-mix(in srgb, var(--bg) 76%, transparent) 62%,
    color-mix(in srgb, var(--bg) 0%, transparent) 100%
  );
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
  -webkit-mask-image: linear-gradient(180deg, #000 0%, #000 58%, transparent 100%);
  mask-image: linear-gradient(180deg, #000 0%, #000 58%, transparent 100%);
  pointer-events: none;
}
.mobile-session-circle {
  display: inline-grid;
  flex: none;
  width: 2.75rem;
  height: 2.75rem;
  place-items: center;
  border-radius: 999px;
  color: var(--fg);
  cursor: pointer;
  pointer-events: auto;
  transition: transform 140ms cubic-bezier(0.2, 0.8, 0.2, 1), color 140ms ease;
}
.mobile-session-circle:active { transform: scale(0.94); }
.mobile-session-circle:disabled { opacity: 0.36; cursor: default; transform: none; }
.mobile-session-circle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.mobile-session-brand {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  padding: 0 0.375rem;
  color: var(--fg);
}
.mobile-session-brand strong {
  font-size: 0.9375rem;
  font-weight: 650;
  letter-spacing: -0.01em;
}
.mobile-session-brand :deep(.connection-badge) {
  min-height: 0;
  border: 0;
  padding: 0;
  background: transparent;
}
.mobile-session-brand :deep(.connection-label) { display: none; }
.mobile-session-title {
  display: flex;
  flex: 1;
  min-width: 0;
  min-height: 2.75rem;
  align-items: center;
  gap: 0.4375rem;
  border-radius: 999px;
  padding: 0 0.625rem 0 0.1875rem;
  color: var(--fg);
  text-align: center;
  cursor: pointer;
  pointer-events: auto;
}
.mobile-session-title:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.mobile-session-avatar {
  display: grid;
  flex: none;
  width: 2.25rem;
  height: 2.25rem;
  place-items: center;
  border-radius: 999px;
  color: var(--fg-muted);
}
.mobile-session-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  line-height: 1.18;
}
.mobile-session-copy strong,
.mobile-session-copy small {
  width: 100%;
  overflow: hidden;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mobile-session-copy strong { font-size: 0.8125rem; font-weight: 600; letter-spacing: -0.01em; }
.mobile-session-copy small { color: var(--fg-muted); font-size: 0.6875rem; }
.mobile-session-activity {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-width: 0.75rem;
  min-height: 1.5rem;
  pointer-events: none;
}
.mobile-session-activity-dot {
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 999px;
  background: var(--fg-muted);
}
.mobile-session-activity.is-running .mobile-session-activity-dot {
  background: var(--accent);
  animation: mobile-session-breathe 1.8s ease-in-out infinite;
}
.mobile-session-activity.is-pending .mobile-session-activity-dot {
  background: var(--warning, var(--accent));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--warning, var(--accent)) 20%, transparent);
}
@keyframes mobile-session-breathe {
  0%, 100% { opacity: 0.55; transform: scale(0.9); }
  50% { opacity: 1; transform: scale(1); }
}
.mobile-session-chevron { flex: none; color: var(--fg-muted); }
.mobile-session-trailing {
  display: flex;
  flex: none;
  width: auto;
  min-width: 2.75rem;
  align-items: center;
  justify-content: flex-end;
  gap: 0.25rem;
  pointer-events: none;
}
.mobile-session-team { position: relative; }
.mobile-session-team-dot {
  position: absolute;
  top: 0.55rem;
  right: 0.55rem;
  width: 0.45rem;
  height: 0.45rem;
  border-radius: 999px;
  background: rgb(var(--c-warn, 217 119 6));
  box-shadow: 0 0 0 2px var(--bg);
}
.mobile-session-team.is-active .mobile-session-team-dot { background: rgb(var(--c-run, 34 197 94)); }
.mobile-session-team-count {
  position: absolute;
  top: 0.1rem;
  right: 0.1rem;
  display: grid;
  min-width: 1.05rem;
  height: 1.05rem;
  place-items: center;
  border-radius: 999px;
  background: var(--fg);
  color: var(--bg);
  padding: 0 0.2rem;
  font-size: 0.5625rem;
  font-weight: 700;
  line-height: 1;
}
.mobile-session-team.is-active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
}
.mobile-session-trailing > * { pointer-events: auto; }
.mobile-session-page {
  flex: none;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}
.mobile-session-count {
  position: absolute;
  top: 0.1875rem;
  right: 0.1875rem;
  display: grid;
  min-width: 0.9375rem;
  height: 0.9375rem;
  place-items: center;
  border-radius: 999px;
  background: var(--accent);
  color: var(--on-accent);
  padding: 0 0.25rem;
  font-size: 0.5625rem;
  font-weight: 700;
  line-height: 1;
}
.mobile-session-inbox { position: relative; }
/* 320px and 390px phones: keep every control at 44px while giving the title
   capsule a little more breathing room from the page counter. */
@media (max-width: 390px) {
  .mobile-session-bar { padding-right: 0.5rem; padding-left: 0.5rem; gap: 0.25rem; }
  .mobile-session-title { gap: 0.3125rem; padding-right: 0.4375rem; }
  .mobile-session-copy strong { font-size: 0.78125rem; }
  .mobile-session-page { font-size: 0.625rem; }
}
@media (prefers-reduced-transparency: reduce) {
  .mobile-session-bar-frost {
    background: var(--bg);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    -webkit-mask-image: none;
    mask-image: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mobile-session-circle { transition: none; }
  .mobile-session-activity-dot { animation: none; transform: none; }
}
</style>
