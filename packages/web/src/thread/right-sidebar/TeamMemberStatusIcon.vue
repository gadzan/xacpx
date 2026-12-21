<script setup lang="ts">
import { Circle, CircleAlert, CircleCheck, CircleX } from "lucide-vue-next";
import type { TeamMemberState } from "../team-client";

withDefaults(defineProps<{
  state?: TeamMemberState;
}>(), { state: "idle" });
</script>

<template>
  <span
    class="team-member-status-icon"
    :class="`is-${state}`"
    :data-state="state"
    aria-hidden="true"
  >
    <CircleAlert v-if="state === 'needs_approval'" :size="10" :stroke-width="2" />
    <CircleCheck v-else-if="state === 'completed'" :size="10" :stroke-width="2" />
    <CircleX v-else-if="state === 'failed'" :size="10" :stroke-width="2" />
    <span v-else-if="state === 'running'" class="run-mark">
      <span class="run-core" />
      <span class="run-ring" />
    </span>
    <Circle v-else :size="10" :stroke-width="2" />
  </span>
</template>

<style scoped>
.team-member-status-icon {
  display: grid;
  width: 12px;
  height: 12px;
  place-items: center;
  border: 1px solid var(--surface);
  border-radius: 999px;
  background: var(--surface);
  color: rgb(var(--c-fg-muted));
  line-height: 0;
}
.team-member-status-icon.is-running { color: rgb(var(--c-run)); }
.team-member-status-icon.is-needs_approval { color: rgb(var(--c-warn)); }
.team-member-status-icon.is-completed { color: rgb(var(--c-run)); }
.team-member-status-icon.is-failed { color: rgb(var(--c-danger-text)); }
.team-member-status-icon.is-idle { color: rgb(var(--c-fg-muted)); }
.run-mark {
  position: relative;
  display: grid;
  width: 10px;
  height: 10px;
  place-items: center;
}
.run-core {
  position: relative;
  z-index: 1;
  width: 4px;
  height: 4px;
  border-radius: 999px;
  background: currentColor;
}
.run-ring {
  position: absolute;
  inset: 0;
  border: 1px solid currentColor;
  border-radius: 999px;
  animation: member-run-breathe 1.6s ease-in-out infinite;
}
@keyframes member-run-breathe {
  0%, 100% { opacity: 0.45; transform: scale(0.78); }
  50% { opacity: 1; transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
  .run-ring { animation: none; opacity: 1; transform: none; }
}
</style>
