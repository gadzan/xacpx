<script setup lang="ts">
import type { PeerMessageHistoryEntry } from "@ganglion/xacpx-relay-protocol";
import type { LiveTurn } from "../stores/chat";
import type { TurnPresentationItem } from "../lib/turn-presentation";
import LiveTurnAvatar from "./LiveTurnAvatar.vue";
import TraceLiveStack from "./TraceLiveStack.vue";
import TurnParts from "./TurnParts.vue";
import ThinkingDots from "./ThinkingDots.vue";

defineProps<{
  liveTurn: LiveTurn;
  driver?: string | null;
  liveStackNodes: TurnPresentationItem[];
  sentAgentMessageById: Map<string, PeerMessageHistoryEntry>;
}>();

const emit = defineEmits<{ openDetail: [] }>();
</script>

<template>
  <div class="flex gap-3">
    <LiveTurnAvatar class="hidden lg:block" :driver="driver" />
    <div data-test="msg-streaming" class="min-w-0 flex-1">
      <TraceLiveStack
        v-if="liveStackNodes.length"
        variant="inline"
        :nodes="liveStackNodes"
        :streaming="true"
        :max-items="1"
        @reveal="emit('openDetail')"
      />
      <TurnParts
        v-if="liveTurn.parts.length"
        :parts="liveTurn.parts"
        :streaming="true"
        :sent-agent-messages="sentAgentMessageById"
      />
      <ThinkingDots v-else data-test="live-working" />
    </div>
  </div>
</template>
