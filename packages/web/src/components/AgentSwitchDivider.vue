<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight, RefreshCw } from "lucide-vue-next";
import type { ThreadSwitchTarget } from "../thread/store";

const props = defineProps<{
  to: ThreadSwitchTarget;
  from?: ThreadSwitchTarget | null;
  ownerInstanceId?: string;
  instanceName?: (instanceId: string) => string;
  compact?: boolean;
}>();
const { t } = useI18n();

function label(target: ThreadSwitchTarget): string {
  return [
    target.executionInstanceId && target.executionInstanceId !== props.ownerInstanceId
      ? `@${props.instanceName?.(target.executionInstanceId) ?? target.executionInstanceId}`
      : undefined,
    target.agent,
    target.model,
    target.effort,
  ].filter((part): part is string => Boolean(part)).join(" · ");
}
const fromLabel = computed(() => props.from ? label(props.from) : "");
const toLabel = computed(() => label(props.to));
</script>

<template>
  <div
    :data-test="compact ? 'timeline-agent-switch' : 'msg-agent-switch'"
    class="agent-switch-divider"
    role="separator"
    :aria-label="t('switch.boundary', { from: fromLabel || t('switch.title'), to: toLabel })"
  >
    <span class="agent-switch-line" aria-hidden="true" />
    <RefreshCw :size="12" class="shrink-0 text-accent" aria-hidden="true" />
    <span class="agent-switch-labels">
      <span v-if="fromLabel" data-test="agent-switch-from" class="max-w-[40%] truncate font-mono" :title="fromLabel">{{ fromLabel }}</span>
      <ArrowRight v-if="fromLabel" :size="12" class="shrink-0" aria-hidden="true" />
      <span data-test="agent-switch-to" class="max-w-[40%] truncate font-medium text-fg" :title="toLabel">{{ toLabel }}</span>
    </span>
    <span class="agent-switch-line" aria-hidden="true" />
  </div>
</template>

<style scoped>
.agent-switch-divider { display: flex; align-items: center; gap: .5rem; padding: .25rem 0; color: var(--fg-muted); font-size: .75rem; }
.agent-switch-line { height: 1px; min-width: 1rem; flex: 1; background: var(--hairline-strong); }
.agent-switch-labels { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; justify-content: center; gap: .125rem .375rem; }
</style>
