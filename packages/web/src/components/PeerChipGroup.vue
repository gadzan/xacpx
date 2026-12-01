<script setup lang="ts">
import { computed } from "vue";
import { ArrowLeft, ArrowRight } from "lucide-vue-next";
import type { PeerMessageHistoryEntry } from "@ganglion/xacpx-relay-protocol";

const props = defineProps<{ messages: PeerMessageHistoryEntry[] }>();
const emit = defineEmits<{ click: [] }>();
const chips = computed(() => {
  const grouped = new Map<string, { key: string; direction: "sent" | "received"; name: string; count: number }>();
  for (const message of props.messages) {
    const key = `${message.direction}:${message.peer.handle}`;
    const chip = grouped.get(key);
    if (chip) chip.count += 1;
    else grouped.set(key, {
      key,
      direction: message.direction,
      name: message.peer.displayName || message.peer.handle,
      count: 1,
    });
  }
  return [...grouped.values()];
});
</script>

<template>
  <button
    v-if="chips.length"
    type="button"
    data-test="turn-peer-summary"
    class="flex flex-wrap items-center gap-1.5 bg-transparent p-0 text-left"
    :aria-expanded="false"
    :title="$t('turnTrace.toggleTrace')"
    @click="emit('click')"
  >
    <span
      v-for="chip in chips"
      :key="chip.key"
      data-test="turn-peer-chip"
      :data-direction="chip.direction"
      :data-arrow="chip.direction === 'sent' ? 'right' : 'left'"
      class="inline-flex max-w-full items-center gap-1 rounded-lg border border-hairline bg-bg/60 px-2 py-1 text-xs text-fg-muted shadow-press transition-colors hover:bg-fill-hover hover:text-fg dark:bg-white/[0.04]"
    >
      <ArrowRight v-if="chip.direction === 'sent'" :size="12" class="shrink-0 text-accent" />
      <ArrowLeft v-else :size="12" class="shrink-0 text-accent" />
      <span class="truncate font-medium text-fg">{{ chip.name }}</span>
      <span v-if="chip.count > 1" class="shrink-0">×{{ chip.count }}</span>
    </span>
  </button>
</template>
