<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { Check, Copy } from "lucide-vue-next";
import StreamMarkdown from "./StreamMarkdown.vue";

const props = defineProps<{
  input?: unknown;
  output?: unknown;
  content?: unknown;
  error?: string;
  markdownOutput?: boolean;
}>();
const { t } = useI18n();
const copied = ref<string | null>(null);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

function formatValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const text = value.map((entry) => {
      if (typeof entry === "string") return entry;
      const record = entry && typeof entry === "object" ? entry as Record<string, unknown> : null;
      if (typeof record?.text === "string") return record.text;
      if (record?.content && typeof record.content === "object") {
        const content = record.content as Record<string, unknown>;
        if (typeof content.text === "string") return content.text;
      }
      return JSON.stringify(entry);
    }).filter(Boolean).join("\n");
    return text || JSON.stringify(value, null, 2);
  }
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

const inputText = computed(() => formatValue(props.input));
const outputText = computed(() => formatValue(props.output ?? props.content));
const diffText = computed(() => {
  for (const value of [props.input, props.output, props.content]) {
    const record = value && typeof value === "object" ? value as Record<string, unknown> : null;
    const candidate = record?.diff ?? record?.patch;
    if (typeof candidate === "string" && /^(?:@@|---|\+\+\+|[+-])/m.test(candidate)) return candidate;
    if (typeof record?.oldText === "string" && typeof record?.newText === "string") {
      return [`--- before`, `+++ after`, ...record.oldText.split("\n").map((line) => `-${line}`), ...record.newText.split("\n").map((line) => `+${line}`)].join("\n");
    }
  }
  return "";
});
const diffLines = computed(() => diffText.value.split("\n"));

async function copy(label: string, text: string): Promise<void> {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copied.value = label;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = null; }, 1200);
  } catch { /* clipboard permission is optional; the text stays selectable */ }
}
</script>

<template>
  <div class="space-y-2" data-test="tool-detail">
    <section v-if="inputText" class="tool-detail-section">
      <header class="tool-detail-heading">
        <span>{{ t("tools.input") }}</span>
        <button type="button" data-test="tool-copy-input" :aria-label="t('tools.copyInput')" @click="copy('input', inputText)">
          <Check v-if="copied === 'input'" :size="12" /><Copy v-else :size="12" />
        </button>
      </header>
      <pre class="tool-detail-code thin-scroll">{{ inputText }}</pre>
    </section>
    <section v-if="diffText" class="tool-detail-section" data-test="tool-diff">
      <header class="tool-detail-heading">
        <span>{{ t("tools.diff") }}</span>
        <button type="button" data-test="tool-copy-diff" :aria-label="t('tools.copyDiff')" @click="copy('diff', diffText)">
          <Check v-if="copied === 'diff'" :size="12" /><Copy v-else :size="12" />
        </button>
      </header>
      <pre class="tool-detail-code thin-scroll"><span v-for="(line, index) in diffLines" :key="index" :class="line.startsWith('+') && !line.startsWith('+++') ? 'text-run' : line.startsWith('-') && !line.startsWith('---') ? 'text-danger-text' : 'text-fg-muted'">{{ line }}\n</span></pre>
    </section>
    <section v-else-if="outputText" class="tool-detail-section">
      <header class="tool-detail-heading">
        <span>{{ t("tools.output") }}</span>
        <button type="button" data-test="tool-copy-output" :aria-label="t('tools.copyOutput')" @click="copy('output', outputText)">
          <Check v-if="copied === 'output'" :size="12" /><Copy v-else :size="12" />
        </button>
      </header>
      <StreamMarkdown v-if="markdownOutput" :text="outputText" class="tool-detail-markdown" />
      <pre v-else class="tool-detail-code thin-scroll">{{ outputText }}</pre>
    </section>
    <section v-if="error" class="tool-detail-error" data-test="tool-detail-error">{{ error }}</section>
  </div>
</template>

<style scoped>
.tool-detail-section { min-width: 0; }
.tool-detail-heading { display: flex; align-items: center; justify-content: space-between; gap: .5rem; margin-bottom: .25rem; color: var(--fg-muted); font-size: .6875rem; text-transform: uppercase; letter-spacing: .04em; }
.tool-detail-heading button { display: grid; width: 1.5rem; height: 1.5rem; place-items: center; border: 0; border-radius: var(--r-item); background: transparent; color: var(--fg-muted); cursor: pointer; }
.tool-detail-heading button:hover { background: var(--fill-hover); color: var(--fg); }
.tool-detail-code { margin: 0; max-height: 18rem; overflow: auto; white-space: pre-wrap; word-break: break-word; border: 1px solid var(--hairline); border-radius: var(--r-item); background: rgb(var(--c-bg) / .55); padding: .5rem .625rem; color: var(--fg); font: 500 .6875rem/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.tool-detail-markdown { border: 1px solid var(--hairline); border-radius: var(--r-item); background: rgb(var(--c-bg) / .55); padding: .5rem .625rem; font-size: .75rem; }
.tool-detail-error { white-space: pre-wrap; word-break: break-word; border-radius: var(--r-item); background: rgb(var(--c-danger) / .1); padding: .5rem .625rem; color: var(--danger-text); font: 500 .6875rem/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
</style>
