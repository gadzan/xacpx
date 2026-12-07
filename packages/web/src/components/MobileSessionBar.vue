<script setup lang="ts">
import { computed } from "vue";
import { ArrowLeft, ChevronDown, MoreHorizontal } from "lucide-vue-next";

const props = withDefaults(defineProps<{
  title: string;
  subtitle: string;
  locale?: string;
  pageIndex?: number;
  pageCount?: number;
  backDisabled?: boolean;
}>(), { locale: "en", pageIndex: 0, pageCount: 1, backDisabled: false });
const emit = defineEmits<{ back: []; "quick-switch": []; more: [] }>();
const zh = computed(() => props.locale.startsWith("zh"));
const pageLabel = computed(() => props.pageCount > 1 ? `${props.pageIndex + 1} / ${props.pageCount}` : "");
</script>

<template>
  <div class="mobile-session-bar" data-test="mobile-session-bar">
    <button type="button" data-test="mobile-back" :aria-label="zh ? '返回' : 'Back'" :disabled="backDisabled" @click="emit('back')"><ArrowLeft :size="19" /></button>
    <button type="button" class="mobile-session-title" data-test="mobile-session-title" :aria-label="zh ? '快速切换会话' : 'Quick switch conversation'" @click="emit('quick-switch')">
      <span class="mobile-session-copy"><strong>{{ title }}</strong><small>{{ subtitle }}</small></span>
      <span v-if="pageLabel" class="mobile-session-page" data-test="mobile-session-page">{{ pageLabel }}</span>
      <ChevronDown :size="15" />
    </button>
    <button type="button" data-test="mobile-more" :aria-label="zh ? '更多' : 'More'" @click="emit('more')"><MoreHorizontal :size="19" /></button>
  </div>
</template>

<style scoped>
.mobile-session-bar { display: flex; flex: none; align-items: center; gap: 0.25rem; min-height: 3.25rem; padding: 0 0.5rem; border-bottom: 1px solid var(--border); background: var(--surface); }
.mobile-session-bar button { display: inline-flex; align-items: center; justify-content: center; min-width: 2.75rem; min-height: 2.75rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg); cursor: pointer; }
.mobile-session-bar button:hover { background: var(--bg); }
.mobile-session-bar button:disabled { opacity: 0.4; cursor: default; }
.mobile-session-title { min-width: 0; flex: 1; justify-content: flex-start; gap: 0.375rem; padding: 0 0.5rem; }
.mobile-session-copy { display: flex; min-width: 0; flex: 1; flex-direction: column; align-items: flex-start; }
.mobile-session-copy strong, .mobile-session-copy small { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mobile-session-copy strong { font-size: 0.8125rem; }
.mobile-session-copy small { color: var(--fg-muted); font-size: 0.6875rem; }
.mobile-session-page { flex: none; color: var(--fg-muted); font-size: 0.6875rem; font-variant-numeric: tabular-nums; }
</style>
