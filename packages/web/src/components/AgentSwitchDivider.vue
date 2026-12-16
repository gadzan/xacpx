<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight, X } from "lucide-vue-next";
import type { ThreadSwitchTarget } from "../thread/store";
import AgentIcon from "./AgentIcon.vue";

export interface AgentSwitchPending {
  revision: number;
  busy?: boolean;
  running?: boolean;
}

const props = defineProps<{
  to: ThreadSwitchTarget;
  from?: ThreadSwitchTarget | null;
  ownerInstanceId?: string;
  instanceName?: (instanceId: string) => string;
  compact?: boolean;
  /** Present only for the thread's one real pending switch; historical
   *  boundaries never carry a cancel affordance. */
  pending?: AgentSwitchPending | null;
}>();
const emit = defineEmits<{ cancel: [revision: number] }>();
const { t } = useI18n();

type SegmentKind = "machine" | "agent" | "model" | "effort";

interface Segment {
  key: SegmentKind;
  text: string;
  title: string;
  driver?: string | null;
}

const cancelQueued = ref(false);
let cancelTimer: ReturnType<typeof setTimeout> | undefined;
const cancelling = computed(() => Boolean(props.pending?.busy) || cancelQueued.value);

watch(() => props.pending?.revision, () => {
  clearTimeout(cancelTimer);
  cancelQueued.value = false;
});
onBeforeUnmount(() => clearTimeout(cancelTimer));

function cancelPending(): void {
  const pending = props.pending;
  if (!pending || cancelling.value) return;
  cancelQueued.value = true;
  // Cancel is an emit, so suppress repeat taps while the parent processes it.
  // Release the tap lock so an RPC failure can be retried.
  cancelTimer = setTimeout(() => { cancelQueued.value = false; }, 900);
  emit("cancel", pending.revision);
}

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

function segments(target: ThreadSwitchTarget): Segment[] {
  const machine = target.executionInstanceId && target.executionInstanceId !== props.ownerInstanceId
    ? String(props.instanceName?.(target.executionInstanceId) ?? target.executionInstanceId)
    : "";
  const parts: Segment[] = [];
  if (machine) parts.push({ key: "machine", text: `@${machine}`, title: machine });
  if (target.agent) parts.push({ key: "agent", text: target.agent, title: target.agent, driver: target.agent });
  if (target.model) parts.push({ key: "model", text: target.model, title: target.model });
  if (target.effort) parts.push({ key: "effort", text: target.effort, title: target.effort });
  return parts;
}

const fromLabel = computed(() => props.from ? label(props.from) : "");
const toLabel = computed(() => label(props.to));
const pendingAriaLabel = computed(() => {
  const pending = props.pending;
  if (!pending) return "";
  const base = t("switch.pending", { target: toLabel.value });
  return pending.running ? `${base} ${t("switch.pendingHint")}` : base;
});
const fromSegments = computed(() => props.from ? segments(props.from) : []);
const toSegments = computed(() => segments(props.to));
</script>

<template>
  <div
    :data-test="compact ? 'timeline-agent-switch' : 'msg-agent-switch'"
    class="agent-switch-divider"
    :class="{ 'is-compact': compact, 'is-pending': Boolean(pending) }"
    :data-pending="pending ? 'true' : undefined"
    :role="pending ? 'status' : 'separator'"
    :aria-label="pending
      ? pendingAriaLabel
      : t('switch.boundary', { from: fromLabel || t('switch.title'), to: toLabel })"
  >
    <span class="agent-switch-line" aria-hidden="true" />
    <span class="agent-switch-center">
      <template v-if="pending">
        <span class="agent-switch-pending-copy">
          <span data-test="pending-switch">{{ t('switch.pending', { target: toLabel }) }}</span>
          <span v-if="pending.running" class="agent-switch-pending-hint" data-test="pending-switch-running">{{ t('switch.pendingHint') }}</span>
        </span>
        <button
          type="button"
          class="agent-switch-cancel"
          data-test="cancel-pending-switch"
          :disabled="cancelling"
          :aria-busy="cancelling"
          :aria-label="t('switch.cancel')"
          :title="t('switch.cancel')"
          @click="cancelPending"
        ><X :size="12" aria-hidden="true" /></button>
      </template>
      <span v-else class="agent-switch-labels">
        <span
          v-if="fromLabel"
          data-test="agent-switch-from"
          class="agent-switch-group is-from"
          :title="fromLabel"
        >
          <template v-for="(part, index) in fromSegments" :key="part.key">
            <span v-if="index > 0" class="agent-switch-sep" aria-hidden="true">{{ " · " }}</span>
            <span class="agent-switch-part" :class="`is-${part.key}`" :title="part.title">
              <AgentIcon v-if="part.driver" :driver="part.driver" :title="part.title" :size="13" />
              <span class="agent-switch-text">{{ part.text }}</span>
            </span>
          </template>
        </span>
        <ArrowRight v-if="fromLabel" :size="13" class="agent-switch-arrow" aria-hidden="true" />
        <span
          data-test="agent-switch-to"
          class="agent-switch-group is-to"
          :title="toLabel"
        >
          <template v-for="(part, index) in toSegments" :key="part.key">
            <span v-if="index > 0" class="agent-switch-sep" aria-hidden="true">{{ " · " }}</span>
            <span class="agent-switch-part" :class="`is-${part.key}`" :title="part.title">
              <AgentIcon v-if="part.driver" :driver="part.driver" :title="part.title" :size="13" />
              <span class="agent-switch-text">{{ part.text }}</span>
            </span>
          </template>
        </span>
      </span>
    </span>
    <span class="agent-switch-line" aria-hidden="true" />
  </div>
</template>

<style scoped>
.agent-switch-divider {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.25rem 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.35;
}
.agent-switch-line {
  height: 1px;
  min-width: 0.5rem;
  flex: 1;
  background: var(--hairline);
}
.agent-switch-center {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  max-width: 100%;
}
.agent-switch-labels {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.25rem 0.375rem;
}
.agent-switch-group {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.125rem 0.3125rem;
}
.agent-switch-part {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  max-width: 9rem;
  color: inherit;
  line-height: 1.15;
}
.agent-switch-part.is-agent {
  color: var(--fg-muted);
  font-weight: 600;
}
.agent-switch-group.is-to .agent-switch-part {
  color: var(--fg-muted);
}
.agent-switch-group.is-to .agent-switch-part.is-agent {
  color: var(--fg);
}
.agent-switch-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agent-switch-sep {
  flex: 0 0 auto;
  color: var(--fg-subtle);
  font-size: 0.625rem;
  line-height: 1;
}
.agent-switch-arrow {
  flex: 0 0 auto;
  color: var(--fg-subtle);
}
.agent-switch-divider.is-compact {
  font-size: 0.75rem;
}
.agent-switch-pending-copy {
  display: inline-flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.125rem 0.375rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.35;
  text-align: center;
}
.agent-switch-pending-copy [data-test="pending-switch"] {
  min-width: 0;
  overflow-wrap: anywhere;
}
.agent-switch-pending-hint {
  color: var(--fg-muted);
  opacity: 0.8;
}
.agent-switch-cancel {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  cursor: pointer;
  transition: background-color var(--dur-fast, 140ms) var(--ease), color var(--dur-fast, 140ms) var(--ease);
}
.agent-switch-cancel:hover:not(:disabled) {
  background: var(--fill-hover);
  color: var(--fg);
}
.agent-switch-cancel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.agent-switch-cancel:disabled {
  cursor: default;
  opacity: 0.5;
}
@media (max-width: 640px) {
  .agent-switch-divider {
    gap: 0.375rem;
  }
  .agent-switch-center {
    width: 100%;
    justify-content: center;
  }
  .agent-switch-labels {
    width: 100%;
  }
  .agent-switch-group {
    width: 100%;
    gap: 0.25rem;
  }
  .agent-switch-sep {
    display: none;
  }
  .agent-switch-part {
    max-width: calc(50% - 0.25rem);
  }
  .agent-switch-line {
    min-width: 0.25rem;
  }
}
@media (pointer: coarse) {
  .agent-switch-cancel {
    width: 2rem;
    height: 2rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .agent-switch-cancel {
    transition: none;
  }
}
</style>
