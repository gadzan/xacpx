<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Check, ChevronDown, ChevronUp, Clock3, Copy } from "lucide-vue-next";
import type { ToolStepView } from "../lib/turn-parts";
import { extractToolCommandText, extractToolOutputText } from "../lib/tool-step-copy";
import ToolDetail from "./ToolDetail.vue";

const props = defineProps<{ step: ToolStepView; hydrating?: boolean; locale?: string }>();
const { t, locale } = useI18n();
const zh = computed(() => String(props.locale ?? locale.value).toLowerCase().startsWith("zh"));
const labels = computed(() => zh.value
  ? { expand: "展开完整输出", collapse: "收起输出", running: "运行中", success: "已完成", errorStatus: "失败" }
  : { expand: "Show full output", collapse: "Collapse output", running: "Running", success: "Done", errorStatus: "Failed" });
const outputExpanded = ref(false);
const detailOutput = computed(() => {
  const value = props.step.rawOutput ?? props.step.content;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((entry) => typeof entry === "string" ? entry : "").join("\n");
  return "";
});
const outputSize = computed(() => {
  const value = props.step.rawOutput ?? props.step.content;
  if (value === undefined || value === null) return 0;
  if (typeof value === "string") return value.length;
  try { return JSON.stringify(value)?.length ?? 0; } catch { return 0; }
});
/** A tool call's arguments can dwarf its output (`files.write` of a whole file), so the
 *  collapse decision is about the whole rendered block, not just the reply. */
const detailSize = computed(() => {
  const input = props.step.rawInput;
  if (input === undefined || input === null) return outputSize.value;
  const inputSize = typeof input === "string" ? input.length : (() => {
    try { return JSON.stringify(input)?.length ?? 0; } catch { return 0; }
  })();
  return Math.max(outputSize.value, inputSize);
});
const hasDetailOutput = computed(() => {
  const value = props.step.rawOutput ?? props.step.content;
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value !== "object" || Object.keys(value).length > 0;
});
const outputLines = computed(() => {
  const value = props.step.rawOutput ?? props.step.content;
  if (typeof value === "string") return value.split("\n").length;
  if (Array.isArray(value)) return value.length;
  return 1;
});
const outputNeedsCollapse = computed(() => detailSize.value > 1_600 || outputLines.value > 22);
const showErrorBanner = computed(() => {
  if (props.step.status !== "error" || !props.step.error?.trim()) return false;
  return !detailOutput.value.includes(props.step.error.trim());
});
const status = computed(() => {
  if (props.step.status === "running") return { tone: "running", label: labels.value.running };
  if (props.step.status === "error") return { tone: "error", label: labels.value.errorStatus };
  return { tone: "success", label: labels.value.success };
});
const duration = computed(() => {
  const value = props.step.durationMs;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "";
  if (value < 1_000) return `${Math.max(1, Math.round(value))}ms`;
  if (value < 60_000) return `${(value / 1_000).toFixed(value < 10_000 ? 1 : 0)}s`;
  return `${(value / 60_000).toFixed(1)}m`;
});
watch(() => props.step.toolCallId, () => { outputExpanded.value = false; resetStepCopy(); });
function toggleOutput(): void { outputExpanded.value = !outputExpanded.value; }

// One-click copy of the command / full output from the summary bar. The
// copied text is the step's complete payload (extractTool*Copy), never
// the collapsed rendering, so a folded long output still copies whole.
const commandText = computed(() => extractToolCommandText(props.step));
const outputCopyText = computed(() => extractToolOutputText(props.step));
const copiedKind = ref<"command" | "output" | null>(null);
const copyFailedKind = ref<"command" | "output" | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | null = null;
/** Guards the async copy settle: a late resolution from a superseded copy,
 *  a previous step, or an unmounted component must not write state or
 *  arm a timer into whatever is current. */
let copyEpoch = 0;
let unmounted = false;
function clearCopyTimer(): void {
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
}
function resetStepCopy(): void {
  copyEpoch += 1;
  clearCopyTimer();
  copiedKind.value = null;
  copyFailedKind.value = null;
}
onBeforeUnmount(() => {
  unmounted = true;
  copyEpoch += 1;
  clearCopyTimer();
});

/** Async clipboard first; a hidden readonly textarea via execCommand when
 *  the async API is unavailable or rejected. Throws only when both paths
 *  fail, so the button never claims a copy that did not happen. */
async function writeStepClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Permission-gated in some browsers; fall through to the textarea path.
    }
  }
  if (typeof document.execCommand !== "function") throw new Error("clipboard-unavailable");
  const active = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-9999px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } finally {
    area.remove();
    active?.focus?.({ preventScroll: true });
  }
  if (!ok) throw new Error("clipboard-unavailable");
}

async function copyStep(kind: "command" | "output", text: string | null): Promise<void> {
  if (!text) return;
  const epoch = ++copyEpoch;
  clearCopyTimer();
  copiedKind.value = null;
  copyFailedKind.value = null;
  try {
    await writeStepClipboard(text);
    if (unmounted || epoch !== copyEpoch) return;
    copiedKind.value = kind;
  } catch {
    if (unmounted || epoch !== copyEpoch) return;
    copyFailedKind.value = kind;
  }
  copyTimer = setTimeout(() => {
    copiedKind.value = null;
    copyFailedKind.value = null;
    copyTimer = null;
  }, 1800);
}

const stepCopyLabels = computed(() => zh.value
  ? { command: "复制命令", output: "复制输出", copied: "已复制", failed: "复制失败" }
  : { command: "Copy command", output: "Copy output", copied: "Copied", failed: "Copy failed" });
function stepCopyCaption(kind: "command" | "output"): string {
  if (copiedKind.value === kind) return stepCopyLabels.value.copied;
  if (copyFailedKind.value === kind) return stepCopyLabels.value.failed;
  return stepCopyLabels.value[kind];
}
</script>

<template>
  <div data-test="tool-step-body" class="tool-step-body">
    <div class="tool-step-summary">
      <div class="tool-step-heading">
        <strong :title="step.title">{{ step.title }}</strong>
        <small v-if="step.kind">{{ step.kind }}</small>
      </div>
      <span class="tool-step-status" :class="`is-${status.tone}`" :data-test="`tool-step-status-${status.tone}`">
        {{ status.label }}
      </span>
      <span v-if="duration" class="tool-step-duration" data-test="tool-step-duration">
        <Clock3 :size="11" />{{ duration }}
      </span>
      <span v-if="!hydrating && (commandText || outputCopyText)" class="tool-step-copy-actions">
        <button
          v-if="commandText"
          type="button"
          class="tool-step-copy-button"
          data-test="tool-step-copy-command"
          :aria-label="stepCopyLabels.command"
          :title="stepCopyLabels.command"
          @click="copyStep('command', commandText)"
        >
          <Check v-if="copiedKind === 'command'" :size="12" /><Copy v-else :size="12" />
          <span class="tool-step-copy-caption" :class="{ 'is-failed': copyFailedKind === 'command' }" role="status">{{ stepCopyCaption('command') }}</span>
        </button>
        <button
          v-if="outputCopyText"
          type="button"
          class="tool-step-copy-button"
          data-test="tool-step-copy-output"
          :aria-label="stepCopyLabels.output"
          :title="stepCopyLabels.output"
          @click="copyStep('output', outputCopyText)"
        >
          <Check v-if="copiedKind === 'output'" :size="12" /><Copy v-else :size="12" />
          <span class="tool-step-copy-caption" :class="{ 'is-failed': copyFailedKind === 'output' }" role="status">{{ stepCopyCaption('output') }}</span>
        </button>
      </span>
    </div>

    <div v-if="hydrating" data-test="tool-step-hydrating" role="status" :aria-label="t('tools.loadingDetails')" class="tool-step-hydrating">
      <span class="tool-step-skeleton is-wide" />
      <span class="tool-step-skeleton is-mid" />
      <span class="tool-step-skeleton is-short" />
    </div>
    <template v-else>
      <div v-if="showErrorBanner" data-test="tool-step-error" role="alert" class="tool-step-error">
        <AlertTriangle :size="13" class="tool-step-icon" />
        <span>{{ step.error }}</span>
      </div>
      <p v-else-if="!hasDetailOutput && step.status !== 'running'" data-test="tool-step-terminal-only" class="tool-step-terminal-only">
        {{ t("tools.terminalOutputNotReported") }}
      </p>
      <div class="tool-step-content" :class="{ 'is-output-collapsible': outputNeedsCollapse, 'is-output-expanded': outputExpanded }">
        <ToolDetail
          v-if="step.rawInput !== undefined || step.rawOutput !== undefined || step.content !== undefined || step.error"
          :input="step.rawInput"
          :output="step.rawOutput"
          :content="step.content"
          :error="showErrorBanner ? undefined : step.error"
        />
      </div>
      <button
        v-if="outputNeedsCollapse"
        type="button"
        class="tool-step-output-toggle"
        data-test="tool-output-toggle"
        :aria-expanded="outputExpanded"
        @click="toggleOutput"
      >
        <ChevronUp v-if="outputExpanded" :size="13" /><ChevronDown v-else :size="13" />
        {{ outputExpanded ? labels.collapse : labels.expand }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.tool-step-body { display: grid; min-width: 0; max-width: 100%; gap: 0.375rem; }
.tool-step-summary { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.tool-step-heading { display: flex; min-width: 0; flex: 1; flex-wrap: wrap; align-items: baseline; gap: 0.3125rem; }
.tool-step-heading strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.75rem; font-weight: 600; }
.tool-step-heading small { min-width: 0; overflow: hidden; color: var(--fg-muted); text-overflow: ellipsis; white-space: nowrap; font-size: 0.625rem; }
.tool-step-status { flex: none; border-radius: 999px; padding: 0.125rem 0.375rem; font-size: 0.625rem; font-weight: 600; }
.tool-step-status.is-running { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.tool-step-status.is-success { background: color-mix(in srgb, var(--success) 12%, transparent); color: var(--success); }
.tool-step-status.is-error { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.tool-step-duration { display: inline-flex; flex: none; align-items: center; gap: 0.1875rem; color: var(--fg-muted); font-size: 0.625rem; font-variant-numeric: tabular-nums; }
.tool-step-hydrating { display: grid; gap: 0.375rem; border: 1px solid var(--hairline); border-radius: var(--r-item); background: rgb(var(--c-bg) / 0.55); padding: 0.625rem; }
.tool-step-skeleton { display: block; height: 0.625rem; border-radius: var(--r-item); background: rgb(var(--c-fg) / 0.07); }
.tool-step-skeleton.is-wide { width: 67%; }
.tool-step-skeleton.is-mid { width: 50%; }
.tool-step-skeleton.is-short { width: 60%; }
.tool-step-error { display: flex; min-width: 0; align-items: flex-start; gap: 0.375rem; border-radius: var(--r-item); background: rgb(var(--c-danger) / 0.1); padding: 0.375rem 0.5rem; color: rgb(var(--c-danger-text)); font: 500 0.6875rem/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.tool-step-icon { flex: none; margin-top: 0.125rem; }
.tool-step-error span { min-width: 0; overflow-wrap: anywhere; word-break: break-word; white-space: pre-wrap; }
.tool-step-terminal-only { margin: 0; padding: 0.25rem 0; color: var(--fg-muted); font-size: 0.75rem; }
.tool-step-content { min-width: 0; max-width: 100%; }
.tool-step-content :deep(.tool-detail-code),
.tool-step-content :deep(.tool-detail-markdown) { transition: max-height 220ms var(--ease); }
.tool-step-content.is-output-collapsible :deep(.tool-detail-code),
.tool-step-content.is-output-collapsible :deep(.tool-detail-markdown) { max-height: 9.5rem; overflow: auto; }
/* Expanded means the whole block: no hard cap, so nothing is truncated at 56rem. The
 * blocks keep `overflow: auto`, which only has work left for horizontal overflow. */
.tool-step-content.is-output-expanded :deep(.tool-detail-code),
.tool-step-content.is-output-expanded :deep(.tool-detail-markdown) { max-height: none; }
.tool-step-output-toggle { display: inline-flex; min-height: 2rem; align-items: center; justify-content: center; gap: 0.25rem; border: 1px solid var(--border); border-radius: var(--r-item); background: var(--surface); color: var(--fg-muted); padding: 0 0.625rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.tool-step-copy-actions { display: inline-flex; flex: none; flex-wrap: wrap; align-items: center; gap: 0.25rem; margin-left: auto; }
.tool-step-copy-button { display: inline-flex; min-height: 1.5rem; align-items: center; gap: 0.25rem; border: 1px solid transparent; border-radius: var(--r-item); background: transparent; color: var(--fg-muted); padding: 0 0.375rem; font: inherit; font-size: 0.625rem; font-weight: 600; cursor: pointer; transition: background-color 120ms var(--ease), color 120ms var(--ease); }
.tool-step-copy-button:hover, .tool-step-copy-button:focus-visible { background: var(--fill-hover); color: var(--fg); }
.tool-step-copy-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tool-step-copy-caption { white-space: nowrap; }
.tool-step-copy-caption.is-failed { color: rgb(var(--c-danger-text)); }
.tool-step-output-toggle:hover { color: var(--fg); }
.tool-step-output-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (max-width: 480px), (pointer: coarse) {
  .tool-step-output-toggle { min-height: 2.75rem; }
  .tool-step-copy-button { min-height: 2.75rem; padding: 0 0.5rem; }
}
@media (prefers-reduced-motion: reduce) {
  .tool-step-content :deep(.tool-detail-code),
  .tool-step-content :deep(.tool-detail-markdown) { transition: none; }
  .tool-step-copy-button { transition: none; }
}
</style>
