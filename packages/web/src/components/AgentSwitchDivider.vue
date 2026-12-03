<script setup lang="ts">
import { computed } from "vue";
import { ArrowRight, RefreshCw } from "lucide-vue-next";
import type { ConversationAgentSwitchDto } from "@ganglion/xacpx-relay-protocol";
import { switchTargetLabel } from "../lib/switch-target";

const props = defineProps<{ agentSwitch: ConversationAgentSwitchDto; compact?: boolean }>();
const from = computed(() => switchTargetLabel(props.agentSwitch.fromTarget));
const to = computed(() => switchTargetLabel(props.agentSwitch.toTarget));
</script>

<template>
  <div
    :data-test="compact ? 'timeline-agent-switch' : 'msg-agent-switch'"
    class="flex items-center gap-2 px-1 py-1 text-xs text-fg-muted"
    role="separator"
    :aria-label="$t('switch.boundary', { from, to })"
  >
    <span class="h-px min-w-4 flex-1 bg-hairline" aria-hidden="true" />
    <RefreshCw :size="12" class="shrink-0 text-accent" aria-hidden="true" />
    <span class="flex min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5">
      <span data-test="agent-switch-from" class="max-w-[40%] truncate font-mono" :title="from">{{ from }}</span>
      <ArrowRight :size="12" class="shrink-0 text-fg-muted-overlay" aria-hidden="true" />
      <span data-test="agent-switch-to" class="max-w-[40%] truncate font-medium text-fg" :title="to">{{ to }}</span>
    </span>
    <span class="h-px min-w-4 flex-1 bg-hairline" aria-hidden="true" />
  </div>
</template>
