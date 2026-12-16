<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Clock3, X } from "lucide-vue-next";
import type { ThreadSwitchTarget } from "../thread/store";

const props = defineProps<{
  target: ThreadSwitchTarget;
  revision: number;
  ownerInstanceId?: string;
  instanceName?: (instanceId: string) => string;
  busy?: boolean;
  /** True while a turn is still running; copy/presentation decides how to use it. */
  running?: boolean;
}>();
const emit = defineEmits<{ cancel: [revision: number] }>();
const { t, locale } = useI18n();
const zh = computed(() => locale.value.toLowerCase().startsWith("zh"));
const cancelQueued = ref(false);
const cancelling = computed(() => props.busy || cancelQueued.value);
let cancelTimer: ReturnType<typeof setTimeout> | undefined;

const modelLabel = computed(() => [
  props.target.agent,
  props.target.model,
  props.target.effort,
].filter((part): part is string => Boolean(part)).join(" · "));
const machineLabel = computed(() => {
  const id = props.target.executionInstanceId;
  return id && id !== props.ownerInstanceId ? `@${props.instanceName?.(id) ?? id}` : "";
});

function cancel(): void {
  if (cancelling.value) return;
  cancelQueued.value = true;
  // Cancel is an emit, so suppress repeat taps while the parent processes it.
  // Release the tap lock so an RPC failure can be retried.
  cancelTimer = setTimeout(() => { cancelQueued.value = false; }, 900);
  emit("cancel", props.revision);
}

watch(() => props.revision, () => {
  clearTimeout(cancelTimer);
  cancelQueued.value = false;
});
onBeforeUnmount(() => clearTimeout(cancelTimer));
</script>

<template>
  <div data-test="pending-switch" class="pending-switch" role="status">
    <Clock3 :size="15" class="shrink-0 text-accent" aria-hidden="true" />
    <div class="pending-copy">
      <strong>{{ zh ? "将在下一条消息切换" : "Switches on the next message" }}</strong>
      <span class="pending-target" :title="machineLabel ? `${modelLabel} · ${machineLabel}` : modelLabel">
        <span>{{ modelLabel }}</span>
        <span v-if="machineLabel" class="pending-machine">{{ machineLabel }}</span>
      </span>
      <span class="pending-hint">{{ t("switch.pendingHint") }}</span>
    </div>
    <button type="button" data-test="cancel-pending-switch" :disabled="cancelling" :aria-busy="cancelling"
            :aria-label="t('switch.cancel')" :title="t('switch.cancel')" @click="cancel">
      <X :size="13" class="shrink-0" aria-hidden="true" />
      {{ cancelling ? (zh ? "正在取消…" : "Cancelling…") : (zh ? "取消" : "Cancel") }}
    </button>
  </div>
</template>

<style scoped>
.pending-switch { display: flex; min-width: 0; align-items: center; gap: .5rem; margin: .5rem .75rem 0; border: 1px solid rgb(var(--c-accent) / .2); border-radius: var(--r-btn); background: var(--accent-soft); padding: .5rem .75rem; color: var(--fg-muted); font-size: .75rem; }
.pending-copy { display: grid; grid-template-columns: minmax(0, 1fr); flex: 1; min-width: 0; gap: .125rem; }
.pending-copy strong { color: var(--fg); font-weight: 600; }
.pending-target { display: flex; gap: .375rem; color: rgb(var(--c-accent-text)); }
.pending-target > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pending-target .pending-machine { flex: none; max-width: 40%; color: var(--fg-muted); }
.pending-hint { overflow-wrap: anywhere; }
.pending-switch button { display: flex; min-height: 2.75rem; min-width: 2.75rem; flex: none; justify-content: center; align-items: center; gap: .25rem; border: 1px solid rgb(var(--c-accent) / .2); border-radius: var(--r-btn); background: var(--surface); padding: 0 .625rem; color: rgb(var(--c-accent-text)); font: inherit; font-weight: 600; cursor: pointer; transition: background-color var(--dur-fast) var(--ease); }
.pending-switch button:not(:disabled):hover { background: var(--fill-hover); }
.pending-switch button:disabled { cursor: default; opacity: .55; }
@media (max-width: 767px) { .pending-switch { margin-inline: .5rem; } }
@media (prefers-reduced-motion: reduce) { .pending-switch button { transition: none; } }
</style>
