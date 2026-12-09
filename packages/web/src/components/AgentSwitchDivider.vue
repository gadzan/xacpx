<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight, RefreshCw } from "lucide-vue-next";
import type { ThreadSwitchTarget } from "../thread/store";
import AgentIcon from "./AgentIcon.vue";

const props = defineProps<{
  to: ThreadSwitchTarget;
  from?: ThreadSwitchTarget | null;
  ownerInstanceId?: string;
  instanceName?: (instanceId: string) => string;
  compact?: boolean;
}>();
const { t } = useI18n();

type SegmentKind = "machine" | "agent" | "model" | "effort";

interface Segment {
  key: SegmentKind;
  text: string;
  title: string;
  driver?: string | null;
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
const fromSegments = computed(() => props.from ? segments(props.from) : []);
const toSegments = computed(() => segments(props.to));
</script>

<template>
  <div
    :data-test="compact ? 'timeline-agent-switch' : 'msg-agent-switch'"
    class="agent-switch-divider"
    :class="{ 'is-compact': compact }"
    role="separator"
    :aria-label="t('switch.boundary', { from: fromLabel || t('switch.title'), to: toLabel })"
  >
    <span class="agent-switch-line" aria-hidden="true" />
    <span class="agent-switch-center">
      <span class="agent-switch-glyph" aria-hidden="true"><RefreshCw :size="12" /></span>
      <span class="agent-switch-labels">
        <span
          v-if="fromLabel"
          data-test="agent-switch-from"
          class="agent-switch-group is-from"
          :title="fromLabel"
        >
          <template v-for="(part, index) in fromSegments" :key="part.key">
            <span v-if="index > 0" class="agent-switch-sep" aria-hidden="true">{{ " · " }}</span>
            <span class="agent-switch-pill" :class="`is-${part.key}`" :title="part.title">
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
            <span class="agent-switch-pill" :class="`is-${part.key}`" :title="part.title">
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
}
.agent-switch-line {
  height: 1px;
  min-width: 0.5rem;
  flex: 1;
  background: var(--hairline-strong);
}
.agent-switch-center {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  max-width: 100%;
}
.agent-switch-glyph {
  display: inline-grid;
  place-items: center;
  width: 1.25rem;
  height: 1.25rem;
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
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
.agent-switch-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 0;
  max-width: 9rem;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 76%, var(--bg));
  color: var(--fg-muted);
  padding: 0.1875rem 0.4375rem;
  line-height: 1.15;
}
.agent-switch-group.is-to .agent-switch-pill {
  border-color: color-mix(in srgb, var(--accent) 18%, var(--hairline));
  background: color-mix(in srgb, var(--accent-soft) 72%, var(--surface));
  color: var(--fg);
}
.agent-switch-pill.is-agent {
  font-weight: 600;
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
  font-size: 0.6875rem;
}
.agent-switch-divider.is-compact .agent-switch-pill {
  padding: 0.125rem 0.375rem;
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
  .agent-switch-pill {
    max-width: calc(50% - 0.25rem);
  }
  .agent-switch-line {
    min-width: 0.25rem;
  }
}
</style>
