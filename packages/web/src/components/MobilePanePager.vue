<script setup lang="ts">
import { computed } from "vue";
import { ChevronLeft, ChevronRight, Layers } from "lucide-vue-next";

const props = defineProps<{ pageIndex: number; pageCount: number; locale?: string }>();
const emit = defineEmits<{ previous: []; next: []; pages: [] }>();
const zh = computed(() => (props.locale ?? "en").startsWith("zh"));
</script>

<template>
  <nav v-if="pageCount > 1" class="mobile-pane-pager" data-test="mobile-pane-pager" :aria-label="zh ? '会话分页' : 'Conversation pages'">
    <button type="button" data-test="mobile-pane-previous" :aria-label="zh ? '上一页' : 'Previous page'" :disabled="pageIndex <= 0" @click="emit('previous')"><ChevronLeft :size="18" /></button>
    <button type="button" class="mobile-pane-label" data-test="mobile-pane-pages" @click="emit('pages')"><Layers :size="14" /><span>{{ pageIndex + 1 }} / {{ pageCount }}</span></button>
    <button type="button" data-test="mobile-pane-next" :aria-label="zh ? '下一页' : 'Next page'" :disabled="pageIndex >= pageCount - 1" @click="emit('next')"><ChevronRight :size="18" /></button>
  </nav>
</template>

<style scoped>
.mobile-pane-pager { position: fixed; bottom: calc(0.5rem + env(safe-area-inset-bottom, 0px)); left: 50%; z-index: 55; display: flex; align-items: center; gap: 0.125rem; padding: 0.1875rem; border: 1px solid var(--border); border-radius: 999px; background: color-mix(in srgb, var(--surface) 92%, transparent); box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 18%); backdrop-filter: blur(10px); transform: translateX(-50%); }
.mobile-pane-pager button { display: inline-flex; align-items: center; justify-content: center; min-width: 2.5rem; min-height: 2.5rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg); cursor: pointer; }
.mobile-pane-pager button:hover { background: var(--bg); }
.mobile-pane-pager button:disabled { opacity: 0.35; cursor: default; }
.mobile-pane-pager .mobile-pane-label { gap: 0.375rem; padding: 0 0.625rem; color: var(--fg-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
</style>
