<script setup lang="ts">
import { computed } from "vue";
import StreamMarkdown from "./StreamMarkdown.vue";
import ReasoningPanel from "./ReasoningPanel.vue";
import PlanPanel from "./PlanPanel.vue";
import ToolCallPanel from "./ToolCallPanel.vue";
import AgentMessageCard from "./AgentMessageCard.vue";
import type { ToolStepView, TurnPartView } from "../lib/turn-parts";

const props = defineProps<{
  parts: TurnPartView[];
  /** Hide the live usage row inside the transcript; the header popover owns it. */
  hideUsage?: boolean;
}>();

/** Consecutive tool parts collapse into one panel, matching the runtime's
 *  interleaved stream (tool → tool → text → tool). */
type RenderItem =
  | { key: string; type: "markdown"; text: string; streaming: boolean }
  | { key: string; type: "reasoning"; text: string; streaming: boolean }
  | { key: string; type: "tools"; steps: ToolStepView[] }
  | { key: string; type: "plan"; entries: Extract<TurnPartView, { type: "plan" }>["entries"] }
  | { key: string; type: "agent-message"; message: Extract<TurnPartView, { type: "agent-message" }>["message"] }
  | { key: string; type: "unknown"; label: string; detail: string };

/** A stream can emit a whitespace-only segment while a model pauses, or an
 *  empty plan/agent-message frame before its content arrives. Those frames are
 *  real events but not readable parts; keeping them would add a phantom gap in
 *  the activity column. */
function hasVisibleContent(part: TurnPartView): boolean {
  if (part.type === "markdown" || part.type === "reasoning") return part.text.trim().length > 0;
  if (part.type === "plan") return part.entries.length > 0;
  if (part.type === "agent-message") {
    const message = part.message;
    return message.text.trim().length > 0
      || message.status !== undefined
      || message.completion !== undefined
      || message.durationMs !== undefined;
  }
  return true;
}

const items = computed<RenderItem[]>(() => {
  const out: RenderItem[] = [];
  for (const part of props.parts) {
    if (part.type === "usage") continue;
    if (!hasVisibleContent(part)) continue;
    if (part.type === "tool") {
      const previous = out.at(-1);
      if (previous?.type === "tools") previous.steps.push(part.step);
      else out.push({ key: `tools:${part.step.toolCallId}`, type: "tools", steps: [part.step] });
      continue;
    }
    out.push(part);
  }
  return out;
});
</script>

<template>
  <div v-if="items.length" class="turn-parts" data-test="turn-parts">
    <template v-for="item in items" :key="item.key">
      <StreamMarkdown v-if="item.type === 'markdown'" data-test="turn-narrative" :text="item.text" :streaming="item.streaming" class="turn-markdown turn-part" data-part="text" />
      <ReasoningPanel v-else-if="item.type === 'reasoning'" class="turn-part" data-part="reasoning" :reasoning="item.text" :streaming="item.streaming" :default-open="false" />
      <PlanPanel v-else-if="item.type === 'plan'" class="turn-part" data-part="plan" :entries="item.entries" />
      <ToolCallPanel v-else-if="item.type === 'tools'" class="turn-part" data-part="tools" :steps="item.steps" />
      <AgentMessageCard v-else-if="item.type === 'agent-message'" class="turn-part" data-part="agent-message" :message="item.message" anchored />
      <details v-else class="turn-unknown turn-part" data-part="unknown" data-test="turn-unknown">
        <summary>{{ item.label }}</summary>
        <pre class="thin-scroll">{{ item.detail }}</pre>
      </details>
    </template>
  </div>
</template>

<style scoped>
.turn-parts {
  display: flex;
  min-width: 0;
  max-width: 100%;
  flex-direction: column;
  gap: 0.625rem;
  user-select: text;
  -webkit-user-select: text;
}

.turn-parts > .turn-part {
  min-width: 0;
  max-width: 100%;
}

/* AgentMessageCard carries its own card margins for standalone placement;
   inside this stack the gap owns the rhythm, so the card must not add a second
   one. */
.turn-parts :deep(.agent-message-card) {
  margin-block: 0;
}

.turn-markdown {
  font-size: 0.9375rem;
  line-height: 1.62;
}

.turn-markdown :deep(a),
.turn-markdown :deep(pre),
.turn-markdown :deep(table) {
  max-width: 100%;
}

.turn-unknown {
  border: 1px dashed var(--hairline-strong);
  border-radius: var(--r-item);
  padding: 0.375rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
}

.turn-unknown pre {
  margin: 0.25rem 0 0;
  max-height: 12rem;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  font-size: 0.6875rem;
}

@media (prefers-reduced-motion: reduce) {
  .turn-part {
    animation: none;
    transition: none;
  }
}
</style>
