<script setup lang="ts">
import { computed } from "vue";
import { Clock3, X } from "lucide-vue-next";
import type { PendingTopicSwitchDto, SwitchIntentDto } from "@ganglion/xacpx-relay-protocol";
import { switchTargetLabel } from "../lib/switch-target";
import { useInstancesStore } from "../stores/instances";

const props = defineProps<{
  pending: SwitchIntentDto | PendingTopicSwitchDto;
  ownerInstanceId?: string;
}>();
const emit = defineEmits<{ cancel: [revision: number] }>();
const instances = useInstancesStore();
const target = computed(() => switchTargetLabel(props.pending.target, {
  ownerInstanceId: props.ownerInstanceId,
  includeMachine: true,
  machineName: (id) => instances.byId(id)?.name ?? id,
}));
</script>

<template>
  <div
    data-test="pending-switch"
    class="mx-2 flex min-h-11 items-center gap-2 rounded-lg border border-accent/25 bg-accent-soft px-3 py-1.5 text-xs text-fg sm:mx-3"
    role="status"
  >
    <Clock3 :size="14" class="shrink-0 text-accent" aria-hidden="true" />
    <span class="min-w-0 flex-1">
      <span class="font-medium text-fg">{{ $t("switch.pending", { target }) }}</span>
      <span class="ml-1 text-fg-muted">{{ $t("switch.pendingHint") }}</span>
    </span>
    <button
      type="button"
      data-test="cancel-pending-switch"
      class="flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 font-medium text-accent-text transition-colors hover:bg-accent/10"
      @click="emit('cancel', pending.revision)"
    >
      <X :size="13" class="shrink-0" aria-hidden="true" />
      {{ $t("switch.cancel") }}
    </button>
  </div>
</template>
