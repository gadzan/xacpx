<script setup lang="ts">
import { Check, LoaderCircle, RotateCcw } from "lucide-vue-next";
import { botSettingsText } from "./labels";

const props = defineProps<{
  status: "idle" | "saving" | "saved" | "error";
  error?: string;
  locale?: string;
}>();
const emit = defineEmits<{ retry: [] }>();
const text = (key: Parameters<typeof botSettingsText>[1]) => botSettingsText(props.locale, key);
</script>

<template>
  <span v-if="status === 'saving'" class="bot-settings-save-status" role="status" data-test="bot-settings-save-status">
    <LoaderCircle :size="13" class="bot-settings-save-spin" aria-hidden="true" />{{ text("saving") }}
  </span>
  <span v-else-if="status === 'saved'" class="bot-settings-save-status" role="status" data-test="bot-settings-save-status">
    <Check :size="13" aria-hidden="true" />{{ text("saved") }}
  </span>
  <span v-else-if="status === 'error'" class="bot-settings-save-status is-error" role="alert" data-test="bot-settings-save-status">
    {{ error || text("saveFailed") }}
    <button type="button" data-test="bot-settings-save-retry" @click="emit('retry')">
      <RotateCcw :size="12" aria-hidden="true" />{{ text("retry") }}
    </button>
  </span>
  <span v-else class="bot-settings-save-status" data-test="bot-settings-save-status" aria-hidden="true" />
</template>

<style scoped>
.bot-settings-save-status { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 1.5rem; color: var(--fg-subtle); font-size: 0.6875rem; white-space: nowrap; }
.bot-settings-save-status.is-error { color: var(--danger); white-space: normal; }
.bot-settings-save-status button { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 2.75rem; margin: -0.625rem 0; border: 0; background: transparent; color: var(--fg); font: inherit; font-weight: 600; cursor: pointer; }
.bot-settings-save-spin { animation: bot-settings-spin 0.9s linear infinite; }
@keyframes bot-settings-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .bot-settings-save-spin { animation: none; } }
</style>
