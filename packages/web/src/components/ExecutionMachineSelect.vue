<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useInstancesStore } from "../stores/instances";

const props = defineProps<{
  modelValue: string;
  ownerInstanceId: string;
  testId?: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const { t } = useI18n();
const instances = useInstancesStore();

const options = computed(() => {
  const owner = instances.byId(props.ownerInstanceId);
  const rows = [{ id: "", name: owner?.name ?? props.ownerInstanceId, online: true, owner: true }];
  for (const instance of instances.instances) {
    if (instance.id === props.ownerInstanceId) continue;
    if (!instance.online) continue;
    rows.push({ id: instance.id, name: instance.name, online: instance.online, owner: false });
  }
  if (props.modelValue && !rows.some((row) => row.id === props.modelValue)) {
    const selected = instances.byId(props.modelValue);
    rows.push({ id: props.modelValue, name: selected?.name ?? props.modelValue, online: selected?.online ?? false, owner: false });
  }
  return rows;
});
</script>

<template>
  <select
    :data-test="testId ?? 'execution-machine'"
    :value="modelValue"
    :disabled="disabled"
    class="h-9 w-full rounded-lg border border-hairline bg-bg/60 px-2 text-sm text-fg outline-none transition-colors hover:border-hairline-strong disabled:opacity-50 dark:bg-white/[0.04]"
    @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)"
  >
    <option v-for="option in options" :key="option.id" :value="option.id">
      {{ option.owner
        ? t("execution.thisMachine", { name: option.name })
        : option.online ? option.name : t("execution.offlineMachine", { name: option.name }) }}
    </option>
  </select>
</template>
