<script setup lang="ts">
import { computed } from "vue";
import { ChevronRight } from "lucide-vue-next";
import type { RightSidebarTabKind, RightSidebarTabKindMeta } from "./types";

const props = defineProps<{
  kinds: RightSidebarTabKindMeta[];
  locale?: string;
}>();

const emit = defineEmits<{ pick: [kind: RightSidebarTabKind] }>();

const zh = computed(() => (props.locale ?? "en").startsWith("zh"));
const ui = (cn: string, en: string): string => (zh.value ? cn : en);
const label = (meta: RightSidebarTabKindMeta): string => (zh.value ? meta.labelZh : meta.labelEn);
</script>

<template>
  <div class="rsb-empty" data-test="right-sidebar-empty">
    <div class="rsb-empty-copy">
      <span class="rsb-empty-eyebrow">{{ ui('右侧栏', 'Right sidebar') }}</span>
      <strong class="rsb-empty-title">{{ ui('把要并排看的放到这里', 'Keep what you read beside the chat') }}</strong>
      <span class="rsb-empty-desc">{{ ui('文件、终端与审阅都能开成标签页，切换聊天时它们留在原处。', 'Files, terminals and reviews open as tabs that stay put while you switch conversations.') }}</span>
    </div>
    <div class="rsb-empty-list">
      <button
        v-for="meta in kinds"
        :key="meta.kind"
        type="button"
        class="rsb-empty-item"
        :data-test="`right-sidebar-empty-${meta.kind}`"
        :aria-label="label(meta)"
        @click="emit('pick', meta.kind)"
      >
        <component :is="meta.icon" :size="16" class="rsb-empty-icon" aria-hidden="true" />
        <span class="rsb-empty-label">{{ label(meta) }}</span>
        <ChevronRight :size="14" class="rsb-empty-chevron" aria-hidden="true" />
      </button>
    </div>
    <p class="rsb-empty-hint">{{ ui('之后可用 + 添加更多。', 'Add more with + any time.') }}</p>
  </div>
</template>

<style scoped>
.rsb-empty {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 1.5rem;
  overflow-y: auto;
  padding: 1.5rem 0.75rem 1rem;
}
.rsb-empty-copy { display: grid; gap: 0.5rem; }
.rsb-empty-eyebrow {
  color: var(--fg-subtle, var(--fg-muted));
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.rsb-empty-title { color: var(--fg); font-size: 1.0625rem; font-weight: 550; line-height: 1.25; }
.rsb-empty-desc { color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.6; }
.rsb-empty-list { display: grid; }
.rsb-empty-item {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.75rem 0.25rem;
  border: 0;
  border-bottom: 1px solid var(--hairline);
  background: transparent;
  color: var(--fg);
  font-size: 0.875rem;
  text-align: left;
  cursor: pointer;
}
.rsb-empty-item:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); }
.rsb-empty-icon { flex: none; color: var(--fg-muted); }
.rsb-empty-label { flex: 1; min-width: 0; }
.rsb-empty-chevron { flex: none; color: var(--fg-muted); }
.rsb-empty-hint { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; }
@media (pointer: coarse) {
  .rsb-empty-item { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-empty-item { transition: none; }
}
</style>
