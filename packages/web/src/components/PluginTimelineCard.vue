<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { PluginUIHost, TimelineCardContext, TimelineCardMatch } from "../thread/plugin-ui";

const props = defineProps<{
  host: PluginUIHost;
  card: TimelineCardMatch;
  context: TimelineCardContext;
}>();
const emit = defineEmits<{ fallback: [] }>();
const mountEl = ref<HTMLElement | null>(null);
let cleanup: (() => void) | undefined;
let disposed = false;

function stop(): void {
  const current = cleanup;
  cleanup = undefined;
  try { current?.(); } catch (error) { console.error("plugin timeline cleanup failed", error); }
}
function render(): void {
  if (disposed || !mountEl.value) return;
  stop();
  try {
    cleanup = props.host.renderTimelineCard(props.card, mountEl.value, props.context);
  } catch (error) {
    // The host already cleaned the failed mount. Signal the timeline so the
    // native structured card can take over without losing the event.
    console.error("plugin timeline card failed", error);
    emit("fallback");
  }
}
onMounted(render);
watch(
  () => [props.card.id, props.context.event?.id, props.host.revision.value, props.context.thread],
  render,
);
onBeforeUnmount(() => {
  disposed = true;
  stop();
});
</script>

<template>
  <div ref="mountEl" class="plugin-timeline-card" data-test="plugin-timeline-card" :data-card="card.id" />
</template>

<style scoped>
.plugin-timeline-card { min-width: 0; }
</style>
