<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { Clock3, X } from "lucide-vue-next";
import type { ThreadSwitchTarget } from "../thread/store";

const props = defineProps<{
  target: ThreadSwitchTarget;
  revision: number;
  ownerInstanceId?: string;
  instanceName?: (instanceId: string) => string;
  busy?: boolean;
}>();
const emit = defineEmits<{ cancel: [revision: number] }>();
const { t } = useI18n();

const label = computed(() => [
  props.target.executionInstanceId && props.target.executionInstanceId !== props.ownerInstanceId
    ? `@${props.instanceName?.(props.target.executionInstanceId) ?? props.target.executionInstanceId}`
    : undefined,
  props.target.agent,
  props.target.model,
  props.target.effort,
].filter((part): part is string => Boolean(part)).join(" · "));
</script>

<template>
  <div data-test="pending-switch" class="pending-switch" role="status">
    <Clock3 :size="14" class="shrink-0 text-accent" aria-hidden="true" />
    <span class="min-w-0 flex-1">
      <span class="font-medium text-fg">{{ t("switch.pending", { target: label }) }}</span>
      <span class="ml-1 text-fg-muted">{{ t("switch.pendingHint") }}</span>
    </span>
    <button type="button" data-test="cancel-pending-switch" :disabled="busy" @click="emit('cancel', revision)">
      <X :size="13" class="shrink-0" aria-hidden="true" />{{ t("switch.cancel") }}
    </button>
  </div>
</template>

<style scoped>
.pending-switch { display: flex; min-height: 2.75rem; align-items: center; gap: .5rem; margin: .5rem .75rem 0; border: 1px solid rgb(var(--c-accent) / .25); border-radius: var(--r-btn); background: var(--accent-soft); padding: .375rem .75rem; color: var(--fg-muted); font-size: .75rem; }
.pending-switch button { display: flex; min-height: 2.75rem; flex: none; align-items: center; gap: .25rem; border: 0; border-radius: var(--r-btn); background: transparent; padding: 0 .5rem; color: var(--accent-text); font: inherit; font-weight: 500; cursor: pointer; }
.pending-switch button:hover { background: rgb(var(--c-accent) / .1); }
.pending-switch button:disabled { cursor: default; opacity: .55; }
@media (max-width: 767px) { .pending-switch { margin-inline: .5rem; } }
</style>
