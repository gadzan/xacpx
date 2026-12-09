<script setup lang="ts">
import { computed, nextTick } from "vue";
import { ChevronLeft, ChevronRight, Layers } from "lucide-vue-next";

type PaneState = "idle" | "running" | "pending";

const props = defineProps<{
  pageIndex: number;
  pageCount: number;
  locale?: string;
  /** Optional per-pane activity, in page order. The pager stays usable without it. */
  statuses?: PaneState[];
}>();
const emit = defineEmits<{ previous: []; next: []; pages: [] }>();
const zh = computed(() => (props.locale ?? "en").startsWith("zh"));
const labels = computed(() => zh.value
  ? { pages: "会话分页", previous: "上一页", next: "下一页", manage: "管理分页", running: "正在运行", pending: "等待确认" }
  : { pages: "Conversation pages", previous: "Previous page", next: "Next page", manage: "Manage pages", running: "Running", pending: "Needs confirmation" });

function state(index: number): PaneState {
  return props.statuses?.[index] ?? "idle";
}

function pageLabel(index: number): string {
  const base = zh.value ? `第 ${index + 1} 页，共 ${props.pageCount} 页` : `Page ${index + 1} of ${props.pageCount}`;
  const separator = zh.value ? "，" : ", ";
  const paneState = state(index);
  if (paneState === "running") return `${base}${separator}${labels.value.running}`;
  if (paneState === "pending") return `${base}${separator}${labels.value.pending}`;
  return base;
}

/** Go to a pane through the existing one-step emits so the pager needs no new
 *  parent contract. nextTick lets the focused prop advance between steps. */
async function goToPage(target: number): Promise<void> {
  if (target < 0 || target >= props.pageCount) return;
  for (let guard = 0; guard < props.pageCount; guard += 1) {
    if (props.pageIndex === target) return;
    if (props.pageIndex < target) emit("next");
    else emit("previous");
    await nextTick();
  }
}
</script>

<template>
  <nav v-if="pageCount > 1" class="mobile-pane-pager" data-test="mobile-pane-pager" :aria-label="labels.pages">
    <button type="button" data-test="mobile-pane-previous" :aria-label="labels.previous" :disabled="pageIndex <= 0" @click="emit('previous')"><ChevronLeft :size="18" /></button>
    <div class="mobile-pane-dots" role="group" :aria-label="zh ? '直接切换分屏' : 'Switch pane directly'">
      <button
        v-for="index in pageCount"
        :key="index"
        type="button"
        class="mobile-pane-dot-button"
        :class="{ 'is-current': index - 1 === pageIndex, 'is-running': state(index - 1) === 'running', 'is-pending': state(index - 1) === 'pending' }"
        data-test="mobile-pane-dot"
        :data-pane-index="index - 1"
        :data-state="state(index - 1)"
        :aria-label="pageLabel(index - 1)"
        :aria-current="index - 1 === pageIndex ? 'page' : undefined"
        @click="goToPage(index - 1)"
      ><span class="mobile-pane-dot" aria-hidden="true" /></button>
    </div>
    <button type="button" class="mobile-pane-label" data-test="mobile-pane-pages" :aria-label="labels.manage" @click="emit('pages')"><Layers :size="14" /><span>{{ pageIndex + 1 }} / {{ pageCount }}</span></button>
    <button type="button" data-test="mobile-pane-next" :aria-label="labels.next" :disabled="pageIndex >= pageCount - 1" @click="emit('next')"><ChevronRight :size="18" /></button>
  </nav>
</template>

<style scoped>
.mobile-pane-pager {
  position: fixed;
  bottom: calc(0.5rem + env(safe-area-inset-bottom, 0px));
  left: 50%;
  z-index: 55;
  display: flex;
  min-width: 0;
  max-width: calc(100vw - 1rem);
  align-items: center;
  gap: 0.0625rem;
  padding: 0.1875rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 92%, transparent);
  box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 18%);
  backdrop-filter: blur(10px);
  transform: translateX(-50%);
}
.mobile-pane-pager button {
  display: inline-flex;
  flex: none;
  min-width: 2.75rem;
  min-height: 2.75rem;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
  transition: background-color 140ms ease, transform 140ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.mobile-pane-pager button:hover { background: var(--bg); }
.mobile-pane-pager button:active { transform: scale(0.94); }
.mobile-pane-pager button:disabled { opacity: 0.35; cursor: default; transform: none; }
.mobile-pane-pager button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.mobile-pane-dots {
  display: flex;
  flex: 0 1 auto;
  min-width: 0;
  max-width: min(36vw, 10rem);
  align-items: center;
  overflow-x: auto;
  scrollbar-width: none;
}
.mobile-pane-dots::-webkit-scrollbar { display: none; }
.mobile-pane-dot-button { position: relative; }
.mobile-pane-dot {
  display: block;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg-muted) 48%, transparent);
  transition: background-color 160ms ease, width 160ms ease, transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.mobile-pane-dot-button.is-current .mobile-pane-dot { width: 1rem; background: var(--fg); }
.mobile-pane-dot-button.is-running .mobile-pane-dot { background: var(--accent); }
.mobile-pane-dot-button.is-pending .mobile-pane-dot { background: var(--warning); }
.mobile-pane-pager .mobile-pane-label { gap: 0.375rem; padding: 0 0.625rem; color: var(--fg-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
@media (max-width: 390px) {
  .mobile-pane-pager { gap: 0; padding: 0.125rem; }
  .mobile-pane-dots { max-width: 24vw; }
  .mobile-pane-pager .mobile-pane-label { gap: 0.25rem; padding: 0 0.4375rem; font-size: 0.6875rem; }
}
@media (prefers-reduced-motion: reduce) {
  .mobile-pane-pager button, .mobile-pane-dot { transition: none; }
}
@media (prefers-reduced-transparency: reduce) {
  .mobile-pane-pager { background: var(--surface); backdrop-filter: none; }
}
</style>
