<script setup lang="ts">
import { computed } from "vue";
import { ArrowLeft, ChevronDown, Inbox, MoreHorizontal, Search } from "lucide-vue-next";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import BrandLogo from "./BrandLogo.vue";
import ConnectionBadge from "./ConnectionBadge.vue";
import GroupAvatarStack, { type AvatarMember } from "./GroupAvatarStack.vue";
import type { ConnectionStatus } from "./connection-state";

/** The one floating glass row above a mobile conversation or the mobile home.
 *  Everything that floats over content is a `glass-control`: back, title capsule,
 *  search, inbox and more. The bar itself is transparent, with a feathered tint
 *  that fades into the page instead of drawing a solid band and a hard divider. */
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
  driver?: string | null;
  avatar?: BotAvatarConfig;
  members?: AvatarMember[];
}>(), { locale: "en", pageIndex: 0, pageCount: 1, inboxCount: 0, backDisabled: false, home: false, status: "online" });
const emit = defineEmits<{ back: []; "quick-switch": []; search: []; inbox: []; more: [] }>();
const zh = computed(() => props.locale.startsWith("zh"));
const pageLabel = computed(() => props.pageCount > 1 ? `${props.pageIndex + 1} / ${props.pageCount}` : "");
const disabledMembers = computed(() => (props.members ?? []).filter((member) => member.enabled === false || member.retired === true).length);
const labels = computed(() => zh.value
  ? { back: "返回", switch: "快速切换会话", search: "快速跳转", inbox: "待你处理", more: "更多操作" }
  : { back: "Back", switch: "Quick switch conversation", search: "Quick jump", inbox: "Needs you", more: "More actions" });
</script>

<template>
  <div class="mobile-session-bar" :class="{ 'is-home': home }" data-test="mobile-session-bar">
    <div class="mobile-session-bar-frost" aria-hidden="true" />
    <div v-if="home" class="mobile-session-brand" data-test="mobile-home-brand">
      <BrandLogo mark-only :size="20" />
      <strong>xacpx</strong>
      <ConnectionBadge :status="status" :locale="locale" />
    </div>
    <button
      v-else
      type="button"
      class="glass-control mobile-session-circle"
      data-test="mobile-back"
      :aria-label="labels.back"
      :disabled="backDisabled"
      @click="emit('back')"
    ><ArrowLeft :size="20" /></button>
    <button
      v-if="!home"
      type="button"
      class="glass-control mobile-session-title"
      data-test="mobile-session-title"
      :aria-label="labels.switch"
      @click="emit('quick-switch')"
    >
      <span class="mobile-session-avatar ui-well">
        <BotAvatar
          v-if="kind === 'direct'"
          :avatar="avatar"
          :driver="driver"
          :name="title"
          :size="30"
          static
        />
        <GroupAvatarStack
          v-else-if="kind === 'group' || kind === 'topic'"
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
        <strong>{{ title }}</strong>
        <small>{{ subtitle }}</small>
      </span>
      <ChevronDown :size="14" class="mobile-session-chevron" />
    </button>
    <button
      v-if="home"
      type="button"
      class="glass-control mobile-session-circle"
      data-test="workbench-command-open"
      :aria-label="labels.search"
      @click="emit('search')"
    ><Search :size="18" /></button>
    <button
      type="button"
      class="glass-control mobile-session-circle mobile-session-inbox"
      data-test="workbench-inbox-open"
      :aria-label="labels.inbox"
      @click="emit('inbox')"
    >
      <Inbox :size="18" />
      <span v-if="inboxCount > 0" class="mobile-session-count" data-test="workbench-inbox-count">{{ inboxCount }}</span>
    </button>
    <span v-if="!home && pageLabel" class="mobile-session-page" data-test="mobile-session-page">{{ pageLabel }}</span>
    <button
      type="button"
      class="glass-control mobile-session-circle"
      data-test="mobile-more"
      :aria-label="labels.more"
      @click="emit('more')"
    ><MoreHorizontal :size="20" /></button>
  </div>
</template>

<style scoped>
.mobile-session-bar {
  position: relative;
  z-index: 2;
  display: flex;
  flex: none;
  height: calc(3.25rem + env(safe-area-inset-top, 0px));
  align-items: center;
  gap: 0.375rem;
  padding: env(safe-area-inset-top, 0px) 0.625rem 0;
  background: transparent;
  isolation: isolate;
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
  -webkit-backdrop-filter: blur(18px) saturate(1.5);
  backdrop-filter: blur(18px) saturate(1.5);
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
  text-align: left;
  cursor: pointer;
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
  align-items: flex-start;
  line-height: 1.18;
}
.mobile-session-copy strong,
.mobile-session-copy small {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mobile-session-copy strong { font-size: 0.8125rem; font-weight: 600; letter-spacing: -0.01em; }
.mobile-session-copy small { color: var(--fg-muted); font-size: 0.6875rem; }
.mobile-session-chevron { flex: none; color: var(--fg-muted); }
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
}
</style>
