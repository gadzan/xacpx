<script setup lang="ts">
import { computed } from "vue";
import { ArrowLeft, ChevronDown, Inbox, MoreHorizontal, Search } from "lucide-vue-next";
import BrandLogo from "./BrandLogo.vue";
import ConnectionBadge from "./ConnectionBadge.vue";
import type { ConnectionStatus } from "./connection-state";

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
}>(), { locale: "en", pageIndex: 0, pageCount: 1, inboxCount: 0, backDisabled: false, home: false, status: "online" });
const emit = defineEmits<{ back: []; "quick-switch": []; search: []; inbox: []; more: [] }>();
const zh = computed(() => props.locale.startsWith("zh"));
const pageLabel = computed(() => props.pageCount > 1 ? `${props.pageIndex + 1} / ${props.pageCount}` : "");
const labels = computed(() => zh.value
  ? { back: "返回", switch: "快速切换会话", search: "快速跳转", inbox: "待你处理", more: "更多操作" }
  : { back: "Back", switch: "Quick switch conversation", search: "Quick jump", inbox: "Needs you", more: "More actions" });
</script>

<template>
  <div class="mobile-session-bar" data-test="mobile-session-bar">
    <button v-if="!home" type="button" class="mobile-session-icon" data-test="mobile-back" :aria-label="labels.back" :disabled="backDisabled" @click="emit('back')"><ArrowLeft :size="19" /></button>
    <div v-if="home" class="mobile-session-brand" data-test="mobile-home-brand">
      <BrandLogo mark-only :size="19" />
      <strong>xacpx</strong>
      <ConnectionBadge :status="status" :locale="locale" />
    </div>
    <button v-else type="button" class="mobile-session-title" data-test="mobile-session-title" :aria-label="labels.switch" @click="emit('quick-switch')">
      <span class="mobile-session-copy"><strong>{{ title }}</strong><small>{{ subtitle }}</small></span>
      <span v-if="pageLabel" class="mobile-session-page" data-test="mobile-session-page">{{ pageLabel }}</span>
      <ChevronDown :size="14" />
    </button>
    <button type="button" class="mobile-session-icon" data-test="workbench-command-open" :aria-label="labels.search" @click="emit('search')"><Search :size="17" /></button>
    <button type="button" class="mobile-session-icon mobile-session-inbox" data-test="workbench-inbox-open" :aria-label="labels.inbox" @click="emit('inbox')">
      <Inbox :size="17" />
      <span v-if="inboxCount > 0" class="mobile-session-count" data-test="workbench-inbox-count">{{ inboxCount }}</span>
    </button>
    <button type="button" class="mobile-session-icon" data-test="mobile-more" :aria-label="labels.more" @click="emit('more')"><MoreHorizontal :size="19" /></button>
  </div>
</template>

<style scoped>
.mobile-session-bar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.125rem;
  min-height: calc(2.75rem + env(safe-area-inset-top, 0px));
  padding: env(safe-area-inset-top, 0px) 0.375rem 0;
  border-bottom: 1px solid var(--hairline);
  background: color-mix(in srgb, var(--surface) 88%, transparent);
  backdrop-filter: blur(18px) saturate(1.4);
}
.mobile-session-icon {
  position: relative;
  display: inline-grid;
  flex: none;
  width: 2.5rem;
  height: 2.5rem;
  place-items: center;
  border: 0;
  border-radius: 0.625rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}
.mobile-session-icon:hover,
.mobile-session-icon:active { background: var(--fill-hover); color: var(--fg); }
.mobile-session-icon:disabled { opacity: 0.36; cursor: default; }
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
  font-size: 0.8125rem;
  font-weight: 650;
  letter-spacing: 0.02em;
  text-transform: uppercase;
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
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  border-radius: 0.625rem;
  background: transparent;
  color: var(--fg);
  padding: 0 0.25rem;
  text-align: left;
  cursor: pointer;
}
.mobile-session-title:hover { background: var(--fill-hover); }
.mobile-session-copy { display: flex; min-width: 0; flex: 1; flex-direction: column; align-items: flex-start; line-height: 1.15; }
.mobile-session-copy strong,
.mobile-session-copy small { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mobile-session-copy strong { font-size: 0.8125rem; font-weight: 600; letter-spacing: -0.01em; }
.mobile-session-copy small { color: var(--fg-muted); font-size: 0.625rem; }
.mobile-session-page { flex: none; color: var(--fg-muted); font-size: 0.625rem; font-variant-numeric: tabular-nums; }
.mobile-session-count {
  position: absolute;
  top: 0.25rem;
  right: 0.25rem;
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
</style>
