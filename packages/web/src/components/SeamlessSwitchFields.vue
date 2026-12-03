<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { AgentCapabilityState, AgentDto } from "@ganglion/xacpx-relay-protocol";
import ModelPicker from "./ModelPicker.vue";
import ExecutionMachineSelect from "./ExecutionMachineSelect.vue";

const props = defineProps<{
  agents: AgentDto[];
  agent: string;
  model: string;
  effort: string;
  state: { status: "loading" } | AgentCapabilityState;
  loading?: boolean;
  testPrefix?: string;
  ownerInstanceId?: string;
  executionInstanceId?: string;
  agentsLoading?: boolean;
  agentsError?: string;
}>();
const emit = defineEmits<{
  "update:agent": [value: string];
  "update:model": [value: string];
  "update:effort": [value: string];
  "update:executionInstanceId": [value: string];
  fetch: [];
}>();
const { t } = useI18n();
const options = computed(() => {
  const agents = props.agents.length ? props.agents : props.agent ? [{ name: props.agent, driver: props.agent }] : [];
  return agents.map((entry) => ({ value: entry.name, label: entry.name, driver: entry.driver }));
});
</script>

<template>
  <div class="space-y-3" :data-test="testPrefix ? `${testPrefix}-fields` : 'switch-fields'">
    <div v-if="ownerInstanceId">
      <label :for="`${testPrefix ?? 'switch'}-machine`" class="mb-1.5 block text-xs font-medium text-fg-muted">
        {{ t("execution.machine") }}
      </label>
      <ExecutionMachineSelect
        :id="`${testPrefix ?? 'switch'}-machine`"
        :model-value="executionInstanceId ?? ''"
        :owner-instance-id="ownerInstanceId"
        :test-id="testPrefix ? `${testPrefix}-machine` : 'switch-machine'"
        :disabled="loading"
        @update:model-value="emit('update:executionInstanceId', $event)"
      />
    </div>
    <div>
      <label :for="`${testPrefix ?? 'switch'}-agent`" class="mb-1.5 block text-xs font-medium text-fg-muted">
        {{ t("switch.agent") }}
      </label>
      <select
        :id="`${testPrefix ?? 'switch'}-agent`"
        :data-test="testPrefix ? `${testPrefix}-agent` : 'switch-agent'"
        :value="agent"
        :disabled="agentsLoading || !options.length"
        class="h-9 w-full rounded-lg border border-hairline bg-bg/60 px-2 text-sm text-fg outline-none transition-colors hover:border-hairline-strong disabled:opacity-50 dark:bg-white/[0.04]"
        @change="emit('update:agent', ($event.target as HTMLSelectElement).value)"
      >
        <option v-if="!options.length" value="">{{ agentsLoading ? t("execution.loadingAgents") : t("execution.noAgents") }}</option>
        <option v-for="option in options" :key="option.value" :value="option.value" :title="option.driver">
          {{ option.label }}
        </option>
      </select>
      <p v-if="agentsError" data-test="switch-agents-error" class="mt-1 text-xs text-danger-overlay">{{ agentsError }}</p>
    </div>
    <ModelPicker
      :state="state"
      :model="model"
      :effort="effort"
      :refreshing="loading"
      audience="session"
      :show-applies-later="false"
      :model-test-id="testPrefix ? `${testPrefix}-model` : 'switch-model'"
      :list-test-id="testPrefix ? `${testPrefix}-model-list` : 'switch-model-list'"
      @update:model="emit('update:model', $event)"
      @update:effort="emit('update:effort', $event)"
      @fetch="emit('fetch')"
    />
    <p class="text-xs text-fg-muted">{{ t("switch.pendingHint") }}</p>
  </div>
</template>
