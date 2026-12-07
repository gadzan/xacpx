<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle } from "lucide-vue-next";
import type { ToolStepView } from "../lib/turn-parts";
import ToolDetail from "./ToolDetail.vue";

const props = defineProps<{ step: ToolStepView; hydrating?: boolean }>();
const { t } = useI18n();
const detailOutput = computed(() => {
  const value = props.step.rawOutput ?? props.step.content;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((entry) => typeof entry === "string" ? entry : "").join("\n");
  return "";
});
const showErrorBanner = computed(() => {
  if (props.step.status !== "error" || !props.step.error?.trim()) return false;
  return !detailOutput.value.includes(props.step.error.trim());
});
</script>

<template>
  <div data-test="tool-step-body" class="space-y-1.5">
    <div v-if="hydrating" data-test="tool-step-hydrating" role="status" :aria-label="t('tools.loadingDetails')" class="space-y-1.5 rounded-lg border border-hairline bg-bg/55 p-2.5">
      <span class="sk-bar block h-2.5 w-2/3 rounded-sm bg-fg/[0.08]" />
      <span class="sk-bar block h-2.5 w-1/2 rounded-sm bg-fg/[0.06]" />
      <span class="sk-bar block h-2.5 w-3/5 rounded-sm bg-fg/[0.05]" />
    </div>
    <template v-else>
      <div v-if="showErrorBanner" data-test="tool-step-error" class="flex items-start gap-1.5 rounded-sm bg-danger/10 px-2 py-1.5 font-mono text-xs text-danger-text">
        <AlertTriangle :size="13" class="mt-0.5 shrink-0" />
        <span class="whitespace-pre-wrap break-words leading-relaxed">{{ step.error }}</span>
      </div>
      <p v-else-if="!detailOutput && step.status !== 'running'" data-test="tool-step-terminal-only" class="py-1 text-fg-muted">
        {{ t("tools.terminalOutputNotReported") }}
      </p>
      <ToolDetail
        v-if="step.rawInput !== undefined || step.rawOutput !== undefined || step.content !== undefined || step.error"
        :input="step.rawInput"
        :output="step.rawOutput"
        :content="step.content"
        :error="step.error"
      />
    </template>
  </div>
</template>
