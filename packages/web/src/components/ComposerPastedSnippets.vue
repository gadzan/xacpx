<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowDownToLine, ChevronDown, FileText, X } from "lucide-vue-next";
import {
  formatPastedCharCount,
  pastedSnippetPreview,
  type PastedTextSnippet,
} from "../lib/pasted-text";

const props = withDefaults(defineProps<{
  snippets: readonly PastedTextSnippet[];
  disabled?: boolean;
  locale?: string;
}>(), {
  disabled: false,
});

const emit = defineEmits<{
  inline: [id: string];
  remove: [id: string];
}>();

const { locale: i18nLocale } = useI18n();
const zh = computed(() => (props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));

const expandedId = ref<string | null>(null);

watch(() => props.snippets, (list) => {
  if (expandedId.value && !list.some((item) => item.id === expandedId.value)) {
    expandedId.value = null;
  }
});

const expandedSnippet = computed(() =>
  expandedId.value ? props.snippets.find((item) => item.id === expandedId.value) ?? null : null,
);

const copy = computed(() => zh.value
  ? {
    title: "已粘贴文本",
    lines: (count: number) => `${count} 行`,
    chars: (count: number) => `${formatPastedCharCount(count)} 字符`,
    preview: "预览已粘贴内容",
    inline: "展开到输入框编辑",
    inlineShort: "展开编辑",
    remove: "移除已粘贴片段",
  }
  : {
    title: "Pasted text",
    lines: (count: number) => `${count} ${count === 1 ? "line" : "lines"}`,
    chars: (count: number) => `${formatPastedCharCount(count)} chars`,
    preview: "Preview pasted text",
    inline: "Expand into input to edit",
    inlineShort: "Edit inline",
    remove: "Remove pasted snippet",
  });

function togglePreview(id: string): void {
  expandedId.value = expandedId.value === id ? null : id;
}

function previewLine(entry: PastedTextSnippet): string {
  return pastedSnippetPreview(entry.text, 64);
}
</script>

<template>
  <div v-if="snippets.length" class="composer-pasted-wrap" data-test="composer-pasted-snippets">
    <div class="composer-pasted-list">
      <div
        v-for="entry in snippets"
        :key="entry.id"
        class="composer-pasted-chip"
        :class="{ 'is-expanded': expandedId === entry.id }"
        :data-test="`pasted-snippet-${entry.id}`"
      >
        <button
          type="button"
          class="composer-pasted-trigger"
          data-test="pasted-snippet-toggle"
          :aria-expanded="expandedId === entry.id"
          :aria-label="`${copy.preview} (${copy.lines(entry.lines)})`"
          :title="previewLine(entry) || copy.preview"
          :disabled="disabled"
          @click="togglePreview(entry.id)"
        >
          <span class="composer-pasted-icon" aria-hidden="true">
            <FileText :size="14" />
          </span>
          <span class="composer-pasted-copy">
            <span class="composer-pasted-title">{{ copy.title }}</span>
            <span class="composer-pasted-meta" data-test="pasted-snippet-meta">
              {{ copy.lines(entry.lines) }} · {{ copy.chars(entry.chars) }}
            </span>
          </span>
          <ChevronDown
            :size="13"
            class="composer-pasted-chevron"
            :class="{ 'is-open': expandedId === entry.id }"
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          class="composer-pasted-action"
          data-test="pasted-snippet-inline"
          :aria-label="copy.inline"
          :title="copy.inline"
          :disabled="disabled"
          @click="emit('inline', entry.id)"
        >
          <ArrowDownToLine :size="13" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="composer-pasted-action"
          data-test="pasted-snippet-remove"
          :aria-label="copy.remove"
          :title="copy.remove"
          :disabled="disabled"
          @click="emit('remove', entry.id)"
        >
          <X :size="13" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div
      v-if="expandedSnippet"
      class="composer-pasted-preview"
      data-test="pasted-snippet-preview"
    >
      <div class="composer-pasted-preview-header">
        <span class="composer-pasted-preview-meta">
          {{ copy.title }} · {{ copy.lines(expandedSnippet.lines) }} · {{ copy.chars(expandedSnippet.chars) }}
        </span>
        <button
          type="button"
          class="composer-pasted-preview-inline"
          data-test="pasted-snippet-preview-inline"
          :disabled="disabled"
          @click="emit('inline', expandedSnippet.id)"
        >
          <ArrowDownToLine :size="12" aria-hidden="true" />
          <span>{{ copy.inlineShort }}</span>
        </button>
      </div>
      <pre class="composer-pasted-preview-body">{{ expandedSnippet.text }}</pre>
    </div>
  </div>
</template>

<style scoped>
.composer-pasted-wrap {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  min-width: 0;
  padding-bottom: 0.125rem;
}

.composer-pasted-list {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  gap: 0.375rem;
}

.composer-pasted-chip {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: min(22rem, 100%);
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--bg-subtle, var(--surface-subtle, rgba(128, 128, 128, 0.08)));
  padding: 0.1875rem 0.25rem 0.1875rem 0.375rem;
  gap: 0.125rem;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.composer-pasted-chip.is-expanded {
  border-color: var(--accent);
}

.composer-pasted-trigger {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 0.375rem;
  border: 0;
  background: transparent;
  color: inherit;
  padding: 0.125rem 0.25rem 0.125rem 0;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.composer-pasted-trigger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.composer-pasted-icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 0.375rem;
  background: var(--fill-hover, rgba(128, 128, 128, 0.12));
  color: var(--text-muted);
}

.composer-pasted-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.2;
}

.composer-pasted-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--text);
}

.composer-pasted-meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.6875rem;
  color: var(--text-muted);
}

.composer-pasted-chevron {
  flex: none;
  color: var(--text-muted);
  transition: transform 150ms ease;
}

.composer-pasted-chevron.is-open {
  transform: rotate(180deg);
}

.composer-pasted-action {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.composer-pasted-action:hover:not(:disabled) {
  background: var(--fill-hover, rgba(128, 128, 128, 0.14));
  color: var(--text);
}

.composer-pasted-action:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.composer-pasted-preview {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--bg-subtle, var(--surface-subtle, rgba(128, 128, 128, 0.06)));
  overflow: hidden;
}

.composer-pasted-preview-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.375rem 0.625rem;
  border-bottom: 1px solid var(--border);
  font-size: 0.6875rem;
  color: var(--text-muted);
}

.composer-pasted-preview-meta {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.composer-pasted-preview-inline {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--accent);
  padding: 0.125rem 0.375rem;
  font: inherit;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.composer-pasted-preview-inline:hover:not(:disabled) {
  background: var(--fill-hover, rgba(128, 128, 128, 0.12));
}

.composer-pasted-preview-body {
  margin: 0;
  padding: 0.5rem 0.625rem;
  max-height: 11rem;
  overflow: auto;
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 0.75rem;
  line-height: 1.45;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
}

@media (prefers-reduced-motion: reduce) {
  .composer-pasted-chip,
  .composer-pasted-chevron {
    transition: none;
  }
}
</style>
