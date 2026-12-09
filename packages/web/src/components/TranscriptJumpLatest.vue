<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { ArrowDown } from "lucide-vue-next";

const props = defineProps<{ visible: boolean; unread?: number }>();
const emit = defineEmits<{ jump: [] }>();
const { t } = useI18n();
</script>

<template>
  <Transition name="ui-fade">
    <div v-if="visible" class="jump-scrim" aria-hidden="true" />
  </Transition>
  <Transition name="ui-float">
    <button
      v-if="visible"
      data-test="jump-latest"
      type="button"
      class="jump-latest"
      :aria-label="unread ? t('chat.jumpLatestUnread', { count: unread }) : t('chat.backToLatest')"
      :title="unread ? t('chat.jumpLatestUnread', { count: unread }) : t('chat.backToLatest')"
      @click="emit('jump')"
    >
      <ArrowDown :size="14" aria-hidden="true" />
      <span v-if="unread" data-test="jump-latest-count">{{ t('chat.jumpLatestUnread', { count: unread }) }}</span>
      <span v-else data-test="jump-latest-label">{{ t('chat.backToLatest') }}</span>
    </button>
  </Transition>
</template>

<style scoped>
.jump-scrim { position: absolute; inset: auto 0 0; height: calc(4.5rem + env(safe-area-inset-bottom, 0px)); pointer-events: none; background: linear-gradient(to top, rgb(var(--c-bg)) 12%, rgb(var(--c-bg) / .82) 48%, rgb(var(--c-bg) / 0)); }
.jump-latest { position: absolute; inset: auto 0 calc(.75rem + env(safe-area-inset-bottom, 0px)); z-index: 2; display: flex; width: max-content; max-width: calc(100% - 1.5rem); height: 2rem; align-items: center; gap: .375rem; margin: 0 auto; border: 1px solid var(--hairline-strong); border-radius: var(--r-pill); background: var(--raised); box-shadow: var(--shadow-pop); padding: 0 .75rem; color: var(--fg); font: inherit; font-size: .75rem; font-weight: 500; line-height: 1; cursor: pointer; transition: background-image 150ms ease, color 150ms ease, transform 150ms ease; }
.jump-latest :deep(svg) { flex: none; }
.jump-latest:hover { background-image: linear-gradient(var(--fill-hover), var(--fill-hover)); }
.jump-latest:active { transform: scale(.98); }
@media (prefers-reduced-motion: reduce) {
  .jump-latest { transition: none; }
}
</style>
