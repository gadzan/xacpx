<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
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
const { t, locale } = useI18n();
const zh = computed(() => String(locale.value).toLowerCase().startsWith("zh"));
const copied = ref<string | null>(null);
const lastCopied = ref<string | null>(null);
const copyFailed = ref(false);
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

function resetCopyTimer(): void {
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
}
onBeforeUnmount(resetCopyTimer);

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // The async clipboard is permission-gated in some browsers; use the
      // selection fallback below when it is unavailable or rejected.
    }
  }
  if (typeof document.execCommand !== "function") throw new Error("clipboard-unavailable");
  const area = document.createElement("textarea");
  const active = document.activeElement as HTMLElement | null;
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
    active?.focus?.();
  }
  if (!ok) throw new Error("clipboard-unavailable");
}

async function copy(label: string, text: string): Promise<void> {
  if (!text) return;
  lastCopied.value = label;
  copyFailed.value = false;
  try {
    await writeClipboard(text);
    copied.value = label;
  } catch {
    copied.value = null;
    copyFailed.value = true;
  }
  resetCopyTimer();
  copyTimer = setTimeout(() => {
    copied.value = null;
    copyFailed.value = false;
    lastCopied.value = null;
    copyTimer = null;
  }, 1800);
}
function feedback(label: string): string {
  if (lastCopied.value !== label) return "";
  return copyFailed.value ? (zh.value ? "复制失败" : "Copy failed") : (zh.value ? "已复制" : "Copied");
}
</script>

<template>
  <div class="tool-detail-root space-y-2" data-test="tool-detail">
    <section v-if="inputText" class="tool-detail-section">
      <header class="tool-detail-heading">
        <span>{{ t("tools.input") }}</span>
        <span class="tool-detail-copy-wrap">
          <span v-if="feedback('input')" data-test="tool-copy-feedback" role="status" class="tool-copy-feedback" :class="{ 'is-error': copyFailed }">{{ feedback("input") }}</span>
          <button type="button" data-test="tool-copy-input" class="tool-copy-button" :aria-label="t('tools.copyInput')" :title="t('tools.copyInput')" @click="copy('input', inputText)">
            <Check v-if="copied === 'input'" :size="12" /><Copy v-else :size="12" />
          </button>
        </span>
      </header>
      <pre class="tool-detail-code thin-scroll">{{ inputText }}</pre>
    </section>
    <section v-if="diffText" class="tool-detail-section" data-test="tool-diff">
      <header class="tool-detail-heading">
        <span>{{ t("tools.diff") }}</span>
        <span class="tool-detail-copy-wrap">
          <span v-if="feedback('diff')" data-test="tool-copy-feedback" role="status" class="tool-copy-feedback" :class="{ 'is-error': copyFailed }">{{ feedback("diff") }}</span>
          <button type="button" data-test="tool-copy-diff" class="tool-copy-button" :aria-label="t('tools.copyDiff')" :title="t('tools.copyDiff')" @click="copy('diff', diffText)">
            <Check v-if="copied === 'diff'" :size="12" /><Copy v-else :size="12" />
          </button>
        </span>
      </header>
      <pre class="tool-detail-code thin-scroll"><span v-for="(line, index) in diffLines" :key="index" :class="line.startsWith('+') && !line.startsWith('+++') ? 'text-run' : line.startsWith('-') && !line.startsWith('---') ? 'text-danger-text' : 'text-fg-muted'">{{ line }}
</span></pre>
    </section>
    <section v-else-if="outputText" class="tool-detail-section">
      <header class="tool-detail-heading">
        <span>{{ t("tools.output") }}</span>
        <span class="tool-detail-copy-wrap">
          <span v-if="feedback('output')" data-test="tool-copy-feedback" role="status" class="tool-copy-feedback" :class="{ 'is-error': copyFailed }">{{ feedback("output") }}</span>
          <button type="button" data-test="tool-copy-output" class="tool-copy-button" :aria-label="t('tools.copyOutput')" :title="t('tools.copyOutput')" @click="copy('output', outputText)">
            <Check v-if="copied === 'output'" :size="12" /><Copy v-else :size="12" />
          </button>
        </span>
      </header>
      <StreamMarkdown v-if="markdownOutput" :text="outputText" class="tool-detail-markdown" />
      <pre v-else class="tool-detail-code thin-scroll">{{ outputText }}</pre>
    </section>
    <section v-if="error" class="tool-detail-error" data-test="tool-detail-error">{{ error }}</section>
  </div>
</template>

<style scoped>
.tool-detail-root { width: 100%; min-width: 0; max-width: 100%; contain: inline-size; }
.tool-detail-section { min-width: 0; max-width: 100%; }
.tool-detail-heading { display: flex; min-width: 0; max-width: 100%; align-items: center; justify-content: space-between; gap: .5rem; margin-bottom: .25rem; color: var(--fg-muted); font-size: .6875rem; text-transform: uppercase; letter-spacing: .04em; }
.tool-detail-copy-wrap { display: inline-flex; min-width: 0; max-width: 100%; align-items: center; gap: .25rem; }
.tool-copy-feedback { color: var(--fg-muted); font-size: .625rem; letter-spacing: 0; text-transform: none; white-space: nowrap; }
.tool-copy-feedback.is-error { color: rgb(var(--c-danger-text)); }
.tool-copy-button { display: grid; flex: 0 0 auto; width: 1.5rem; height: 1.5rem; place-items: center; border: 0; border-radius: var(--r-item); background: transparent; color: var(--fg-muted); cursor: pointer; }
.tool-copy-button:hover, .tool-copy-button:focus-visible { background: var(--fill-hover); color: var(--fg); }
.tool-detail-code { margin: 0; min-width: 0; max-width: 100%; max-height: 18rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; border: 1px solid var(--hairline); border-radius: var(--r-item); background: rgb(var(--c-bg) / .55); padding: .5rem .625rem; color: var(--fg); font: 500 .6875rem/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.tool-detail-markdown { min-width: 0; max-width: 100%; overflow-wrap: anywhere; border: 1px solid var(--hairline); border-radius: var(--r-item); background: rgb(var(--c-bg) / .55); padding: .5rem .625rem; font-size: .75rem; }
.tool-detail-error { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; border-radius: var(--r-item); background: rgb(var(--c-danger) / .1); padding: .5rem .625rem; color: rgb(var(--c-danger-text)); font: 500 .6875rem/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
@media (pointer: coarse), (max-width: 1023px) {
  .tool-copy-button { width: 2.75rem; height: 2.75rem; }
  .tool-detail-heading { min-height: 2.75rem; }
}
</style>
