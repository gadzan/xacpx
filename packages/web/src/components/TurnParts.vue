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

const items = computed<RenderItem[]>(() => {
  const out: RenderItem[] = [];
  for (const part of props.parts) {
    if (part.type === "usage") continue;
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
      <StreamMarkdown v-if="item.type === 'markdown'" data-test="turn-narrative" :text="item.text" :streaming="item.streaming" class="turn-markdown" />
      <ReasoningPanel v-else-if="item.type === 'reasoning'" :reasoning="item.text" :streaming="item.streaming" :default-open="false" />
      <PlanPanel v-else-if="item.type === 'plan'" :entries="item.entries" />
      <ToolCallPanel v-else-if="item.type === 'tools'" :steps="item.steps" />
      <AgentMessageCard v-else-if="item.type === 'agent-message'" :message="item.message" anchored />
      <details v-else class="turn-unknown" data-test="turn-unknown">
        <summary>{{ item.label }}</summary>
        <pre class="thin-scroll">{{ item.detail }}</pre>
      </details>
    </template>
  </div>
</template>

<style scoped>
.turn-parts { display: grid; gap: .5rem; min-width: 0; user-select: text; -webkit-user-select: text; }
.turn-markdown { font-size: .875rem; line-height: 1.6; }
.turn-unknown { border: 1px dashed var(--hairline-strong); border-radius: var(--r-item); padding: .375rem .5rem; color: var(--fg-muted); font-size: .75rem; }
.turn-unknown pre { margin: .25rem 0 0; max-height: 12rem; overflow: auto; white-space: pre-wrap; word-break: break-word; font-size: .6875rem; }
</style>
