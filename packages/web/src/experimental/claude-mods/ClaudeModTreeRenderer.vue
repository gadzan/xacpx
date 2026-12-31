<script setup lang="ts">
import { computed } from "vue";
import { renderMarkdown } from "../../lib/render-markdown";
import {
  boxStyle,
  imageDataUrl,
  normalizeClaudeModNode,
  normalizeClaudeModTree,
  progressModel,
  safeHref,
  selectOptions,
  stringProp,
  svgDataUrl,
  textStyle,
  themeColor,
} from "./tree";
import type {
  ClaudeModElement,
  ClaudeModNode,
  ClaudeModRendererInputPayload,
  ClaudeModRendererPressPayload,
  ClaudeModRendererSelectPayload,
} from "./types";

defineOptions({ name: "ClaudeModTreeRenderer" });

const props = withDefaults(defineProps<{
  tree?: unknown;
  node?: unknown;
  layout?: "dock" | "inline";
}>(), { layout: "dock" });

const emit = defineEmits<{
  press: [payload: ClaudeModRendererPressPayload];
  input: [payload: ClaudeModRendererInputPayload];
  select: [payload: ClaudeModRendererSelectPayload];
}>();

const isRoot = computed(() => props.node === undefined);
const normalizedRoot = computed(() => normalizeClaudeModTree(props.tree));
const normalizedNode = computed(() => normalizeClaudeModNode(props.node));
const nodeElement = computed<ClaudeModElement | null>(() => {
  const node = normalizedNode.value;
  return typeof node === "object" && node !== null ? node : null;
});

function keyOf(element: ClaudeModElement): string {
  return stringProp(element.props.key, stringProp(element.props.label, element.type));
}

function emitPress(payload: ClaudeModRendererPressPayload): void {
  emit("press", payload);
}

function emitInput(payload: ClaudeModRendererInputPayload): void {
  emit("input", payload);
}

function emitSelect(payload: ClaudeModRendererSelectPayload): void {
  emit("select", payload);
}

function pressButton(element: ClaudeModElement): void {
  if (!element.press) return;
  emitPress({
    plugin: element.press.plugin,
    handle: element.press.handle,
    key: keyOf(element),
  });
}

function onInputValue(element: ClaudeModElement, event: Event, kind: "change" | "submit"): void {
  if (!element.press) return;
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | null;
  emitInput({
    plugin: element.press.plugin,
    handle: element.press.handle,
    key: keyOf(element),
    kind,
    value: target?.value ?? "",
  });
}

function onSelectValue(element: ClaudeModElement, event: Event): void {
  if (!element.press) return;
  const target = event.target as HTMLSelectElement | null;
  emitSelect({
    plugin: element.press.plugin,
    handle: element.press.handle,
    key: keyOf(element),
    value: target?.value ?? "",
  });
}

function markdownHtml(element: ClaudeModElement): string {
  return renderMarkdown(stringProp(element.props.text));
}

function linkHref(element: ClaudeModElement): string | null {
  return safeHref(element.props.href);
}

function linkText(element: ClaudeModElement): string {
  return stringProp(element.props.label, stringProp(element.props.href));
}

function numberAttr(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function imageStyle(element: ClaudeModElement): Record<string, string> {
  const style: Record<string, string> = { objectFit: "contain" };
  const columns = numberAttr(element.props.columns);
  const rows = numberAttr(element.props.rows);
  if (columns) style.width = `${Math.min(columns * 8, 240)}px`;
  if (rows) style.height = `${Math.min(rows * 16, 160)}px`;
  return style;
}

function progressColor(element: ClaudeModElement): string | undefined {
  return themeColor(element.props.color);
}
</script>

<template>
  <div
    v-if="isRoot"
    class="claude-mod-tree"
    :class="`is-${layout}`"
    data-test="claude-mod-tree"
    :data-layout="layout"
  >
    <template v-if="Array.isArray(normalizedRoot)">
      <ClaudeModTreeRenderer
        v-for="(child, index) in normalizedRoot"
        :key="index"
        :node="child"
        :layout="layout"
        @press="emitPress"
        @input="emitInput"
        @select="emitSelect"
      />
    </template>
    <ClaudeModTreeRenderer
      v-else-if="normalizedRoot !== null"
      :node="normalizedRoot"
      :layout="layout"
      @press="emitPress"
      @input="emitInput"
      @select="emitSelect"
    />
  </div>
  <template v-else-if="normalizedNode !== null">
    <template v-if="typeof normalizedNode === 'string'">{{ normalizedNode }}</template>
    <template v-else-if="nodeElement">
      <div
        v-if="nodeElement.type === 'Box'"
        class="mod-box"
        :class="{
          'is-row': nodeElement.props.flexDirection === 'row',
          'is-row-reverse': nodeElement.props.flexDirection === 'row-reverse',
          'is-column-reverse': nodeElement.props.flexDirection === 'column-reverse',
          'is-hidden': nodeElement.props.display === 'none',
        }"
        :style="boxStyle(nodeElement.props)"
        data-mod-type="Box"
        :data-mod-key="keyOf(nodeElement)"
      >
        <ClaudeModTreeRenderer
          v-for="(child, index) in nodeElement.children ?? []"
          :key="index"
          :node="child"
          :layout="layout"
          @press="emitPress"
          @input="emitInput"
          @select="emitSelect"
        />
      </div>

      <span
        v-else-if="nodeElement.type === 'Text'"
        class="mod-text"
        :class="{ 'is-dim': nodeElement.props.dimColor === true, 'is-mono': nodeElement.props.mono === true }"
        :style="textStyle(nodeElement.props)"
        data-mod-type="Text"
      >
        <ClaudeModTreeRenderer
          v-for="(child, index) in nodeElement.children ?? []"
          :key="index"
          :node="child"
          :layout="layout"
          @press="emitPress"
          @input="emitInput"
          @select="emitSelect"
        />
      </span>

      <button
        v-else-if="nodeElement.type === 'Button'"
        type="button"
        class="mod-button"
        :class="{
          'is-primary': nodeElement.props.variant === 'primary',
          'is-dim': nodeElement.props.dimColor === true,
          'is-plain': nodeElement.props.plain === true,
        }"
        data-mod-type="Button"
        :data-mod-key="keyOf(nodeElement)"
        @click="pressButton(nodeElement)"
      >
        <template v-if="nodeElement.children?.length">
          <ClaudeModTreeRenderer
            v-for="(child, index) in nodeElement.children"
            :key="index"
            :node="child"
            :layout="layout"
            @press="emitPress"
            @input="emitInput"
            @select="emitSelect"
          />
        </template>
        <template v-else>{{ stringProp(nodeElement.props.label, keyOf(nodeElement)) }}</template>
      </button>

      <label
        v-else-if="nodeElement.type === 'Input'"
        class="mod-input"
        data-mod-type="Input"
        :data-mod-key="keyOf(nodeElement)"
      >
        <span v-if="stringProp(nodeElement.props.label)" class="mod-label">{{ stringProp(nodeElement.props.label) }}</span>
        <textarea
          v-if="typeof nodeElement.props.rows === 'number' && nodeElement.props.rows >= 2"
          class="mod-input-field"
          :rows="Math.min(nodeElement.props.rows, 12)"
          :value="stringProp(nodeElement.props.value)"
          :placeholder="stringProp(nodeElement.props.placeholder)"
          :aria-label="stringProp(nodeElement.props.label, keyOf(nodeElement))"
          @input="onInputValue(nodeElement, $event, 'change')"
          @keydown.enter.exact.prevent="onInputValue(nodeElement, $event, 'submit')"
        />
        <input
          v-else
          class="mod-input-field"
          type="text"
          :value="stringProp(nodeElement.props.value)"
          :placeholder="stringProp(nodeElement.props.placeholder)"
          :aria-label="stringProp(nodeElement.props.label, keyOf(nodeElement))"
          @input="onInputValue(nodeElement, $event, 'change')"
          @keydown.enter.prevent="onInputValue(nodeElement, $event, 'submit')"
        />
        <span v-if="stringProp(nodeElement.props.submitLabel)" class="mod-submit-hint">{{ stringProp(nodeElement.props.submitLabel) }}</span>
      </label>

      <label
        v-else-if="nodeElement.type === 'Select'"
        class="mod-select"
        data-mod-type="Select"
        :data-mod-key="keyOf(nodeElement)"
      >
        <span v-if="stringProp(nodeElement.props.label)" class="mod-label">{{ stringProp(nodeElement.props.label) }}</span>
        <select
          class="mod-select-field"
          :value="stringProp(nodeElement.props.value, selectOptions(nodeElement.props.options)[0]?.value)"
          :aria-label="stringProp(nodeElement.props.label, keyOf(nodeElement))"
          @change="onSelectValue(nodeElement, $event)"
        >
          <option
            v-for="option in selectOptions(nodeElement.props.options)"
            :key="option.value"
            :value="option.value"
          >{{ option.label }}</option>
        </select>
      </label>

      <template v-else-if="nodeElement.type === 'Link'">
        <a
          v-if="linkHref(nodeElement)"
          class="mod-link"
          :href="linkHref(nodeElement) ?? undefined"
          target="_blank"
          rel="noopener noreferrer"
          data-mod-type="Link"
        >
          <template v-if="nodeElement.children?.length">
            <ClaudeModTreeRenderer
              v-for="(child, index) in nodeElement.children"
              :key="index"
              :node="child"
              :layout="layout"
              @press="emitPress"
              @input="emitInput"
              @select="emitSelect"
            />
          </template>
          <template v-else>{{ linkText(nodeElement) }}</template>
        </a>
        <span v-else class="mod-link is-plain" data-mod-type="Link">{{ linkText(nodeElement) }}</span>
      </template>

      <pre
        v-else-if="nodeElement.type === 'Code'"
        class="mod-code"
        :data-language="stringProp(nodeElement.props.language)"
        data-mod-type="Code"
      ><code>{{ stringProp(nodeElement.props.source) }}</code></pre>

      <!-- Markdown goes through the shared renderer (markdown-it html:false + DOMPurify). -->
      <div
        v-else-if="nodeElement.type === 'Markdown'"
        class="mod-markdown"
        :class="{ 'is-dim': nodeElement.props.dimColor === true }"
        data-mod-type="Markdown"
        v-html="markdownHtml(nodeElement)"
      />

      <div
        v-else-if="nodeElement.type === 'Progress'"
        class="mod-progress"
        data-mod-type="Progress"
        role="progressbar"
        :aria-label="progressModel(nodeElement.props).label"
        :aria-valuenow="progressModel(nodeElement.props).percent ?? undefined"
        aria-valuemin="0"
        aria-valuemax="100"
      >
        <div class="mod-progress-head">
          <span>{{ progressModel(nodeElement.props).label }}</span>
          <span class="mod-progress-detail">{{ progressModel(nodeElement.props).detail }}</span>
        </div>
        <div class="mod-progress-track">
          <div
            class="mod-progress-fill"
            :class="{ 'is-indeterminate': progressModel(nodeElement.props).percent === null }"
            :style="{
              width: progressModel(nodeElement.props).percent === null ? '35%' : `${progressModel(nodeElement.props).percent}%`,
              backgroundColor: progressColor(nodeElement),
            }"
          />
        </div>
      </div>

      <template v-else-if="nodeElement.type === 'Svg'">
        <img
          v-if="svgDataUrl(nodeElement.props.source)"
          class="mod-svg"
          :src="svgDataUrl(nodeElement.props.source) ?? undefined"
          :alt="stringProp(nodeElement.props.alt, 'SVG')"
          :width="numberAttr(nodeElement.props.width)"
          :height="numberAttr(nodeElement.props.height)"
          data-mod-type="Svg"
        />
        <span v-else class="mod-image-alt" data-mod-type="Svg">{{ stringProp(nodeElement.props.alt, 'SVG') }}</span>
      </template>

      <template v-else-if="nodeElement.type === 'Image'">
        <img
          v-if="imageDataUrl(nodeElement.props.source)"
          class="mod-image"
          :src="imageDataUrl(nodeElement.props.source) ?? undefined"
          :alt="stringProp(nodeElement.props.alt, 'Image')"
          :style="imageStyle(nodeElement)"
          data-mod-type="Image"
        />
        <span v-else class="mod-image-alt" data-mod-type="Image">{{ stringProp(nodeElement.props.alt, 'Image') }}</span>
      </template>
    </template>
  </template>
</template>

<style scoped>
.claude-mod-tree {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 0.5rem;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.45;
}
.claude-mod-tree.is-inline {
  gap: 0.375rem;
}
.claude-mod-tree.is-dock {
  gap: 0.625rem;
}
.mod-box {
  display: flex;
  min-width: 0;
  flex-direction: column;
  box-sizing: border-box;
}
.mod-box.is-row { flex-direction: row; align-items: center; flex-wrap: wrap; }
.mod-box.is-row-reverse { flex-direction: row-reverse; align-items: center; flex-wrap: wrap; }
.mod-box.is-column-reverse { flex-direction: column-reverse; }
.mod-box.is-hidden { display: none; }
.mod-text {
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mod-text.is-dim { color: var(--fg-muted); }
.mod-text.is-mono { font-family: var(--font-mono); }
.mod-button {
  display: inline-flex;
  min-height: 2rem;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  width: fit-content;
  max-width: 100%;
  padding: 0.375rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--r-btn, 8px);
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color var(--dur-fast, 140ms) var(--ease, ease),
    border-color var(--dur-fast, 140ms) var(--ease, ease);
}
.mod-button:hover { background: var(--fill-hover); border-color: var(--border-hover, var(--border)); }
.mod-button:active { background: var(--fill-strong); }
.mod-button:focus-visible { outline: 2px solid var(--focus, var(--fg)); outline-offset: 2px; }
.mod-button.is-primary { border-color: transparent; background: var(--accent); color: var(--on-accent); }
.mod-button.is-primary:hover { background: var(--accent-hover, var(--accent)); }
.mod-button.is-dim { color: var(--fg-muted); }
.mod-button.is-plain { min-height: 1.75rem; padding: 0.1875rem 0.375rem; border-color: transparent; background: transparent; }
.mod-input,
.mod-select {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 0.25rem;
  color: var(--fg);
  font-size: 0.75rem;
}
.mod-label { color: var(--fg-muted); font-weight: 500; }
.mod-input-field,
.mod-select-field {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0.4375rem 0.625rem;
  border: 1px solid var(--border);
  border-radius: var(--r-input, 7px);
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
}
.mod-input-field::placeholder { color: var(--fg-faint); }
.mod-input-field:focus-visible,
.mod-select-field:focus-visible {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: 0 0 0 1px var(--border-focus);
}
.mod-submit-hint { color: var(--fg-faint); font-size: 0.6875rem; }
.mod-link { color: var(--fg); text-decoration: underline; text-underline-offset: 2px; }
.mod-link:hover { color: var(--fg-muted); }
.mod-link:focus-visible { outline: 2px solid var(--focus, var(--fg)); outline-offset: 2px; border-radius: 2px; }
.mod-link.is-plain { color: var(--fg-muted); text-decoration: none; }
.mod-code {
  margin: 0;
  max-height: 16rem;
  overflow: auto;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input, 7px);
  background: var(--raised);
  color: var(--fg);
  font-family: var(--font-mono);
  font-size: 0.75rem;
  line-height: 1.5;
  white-space: pre;
}
.mod-markdown {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.mod-markdown.is-dim { color: var(--fg-muted); }
.mod-markdown :deep(p) { margin: 0 0 0.375rem; }
.mod-markdown :deep(p:last-child) { margin-bottom: 0; }
.mod-markdown :deep(a) { color: var(--fg); text-decoration: underline; text-underline-offset: 2px; }
.mod-markdown :deep(code) { padding: 0.0625rem 0.25rem; border-radius: 4px; background: var(--fill-track); font-family: var(--font-mono); font-size: 0.75rem; }
.mod-markdown :deep(pre) { margin: 0.375rem 0; overflow: auto; padding: 0.5rem 0.625rem; border: 1px solid var(--hairline); border-radius: var(--r-input, 7px); background: var(--raised); }
.mod-markdown :deep(ul),
.mod-markdown :deep(ol) { margin: 0.25rem 0; padding-left: 1.25rem; }
.mod-progress { display: flex; min-width: 0; flex-direction: column; gap: 0.25rem; }
.mod-progress-head { display: flex; align-items: baseline; justify-content: space-between; gap: 0.5rem; font-size: 0.75rem; }
.mod-progress-detail { color: var(--fg-muted); font-variant-numeric: tabular-nums; }
.mod-progress-track {
  height: 0.3rem;
  overflow: hidden;
  border-radius: var(--r-pill, 999px);
  background: var(--fill-track);
}
.mod-progress-fill {
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width var(--dur-base, 180ms) var(--ease, ease);
}
.mod-progress-fill.is-indeterminate { opacity: 0.55; }
.mod-svg,
.mod-image {
  display: block;
  max-width: 100%;
  border: 1px solid var(--hairline);
  border-radius: var(--r-input, 7px);
  background: var(--raised);
}
.mod-svg { object-fit: contain; }
.mod-image-alt {
  display: inline-flex;
  min-height: 1.75rem;
  align-items: center;
  padding: 0.25rem 0.5rem;
  border: 1px dashed var(--border);
  border-radius: var(--r-input, 7px);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
@media (prefers-reduced-motion: reduce) {
  .mod-button,
  .mod-progress-fill { transition: none; }
}
</style>
