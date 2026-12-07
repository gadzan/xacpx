<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Compartment, EditorState, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, type DecorationSet } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { openSearchPanel } from "@codemirror/search";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { yaml } from "@codemirror/lang-yaml";
import { vue } from "@codemirror/lang-vue";
import { xml } from "@codemirror/lang-xml";
import { sql } from "@codemirror/lang-sql";
import { editorTheme, githubHighlight } from "../lib/cm-theme";

const props = defineProps<{
  modelValue: string;
  filename?: string;
  editable?: boolean;
  line?: number;
  lineRev?: number;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  save: [];
}>();

const host = ref<HTMLElement | null>(null);
let view: EditorView | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;
const editableCompartment = new Compartment();

function languageFor(name?: string): Extension[] {
  const extension = (name ?? "").split(".").pop()?.toLowerCase() ?? "";
  switch (extension) {
    case "js": case "jsx": case "mjs": case "cjs": return [javascript({ jsx: extension === "jsx" })];
    case "ts": return [javascript({ typescript: true })];
    case "tsx": return [javascript({ typescript: true, jsx: true })];
    case "json": return [json()];
    case "html": case "htm": return [html()];
    case "css": case "scss": case "less": return [css()];
    case "md": case "markdown": case "mdx": return [markdown()];
    case "py": return [python()];
    case "yaml": case "yml": return [yaml()];
    case "vue": return [vue()];
    case "xml": return [xml()];
    case "sql": return [sql()];
    default: return [];
  }
}

function editableExtension(on: boolean): Extension {
  return [EditorView.editable.of(on), EditorState.readOnly.of(!on)];
}

const flashEffect = StateEffect.define<number | null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    decorations = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(flashEffect)) {
        decorations = effect.value == null
          ? Decoration.none
          : Decoration.set([Decoration.line({ class: "cm-flash-line" }).range(effect.value)]);
      }
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function scrollToLine(line: number): void {
  if (!view) return;
  const lineNumber = Math.min(Math.max(Math.floor(line), 1), view.state.doc.lines);
  const position = view.state.doc.line(lineNumber).from;
  view.dispatch({ effects: [EditorView.scrollIntoView(position, { y: "center" }), flashEffect.of(position)] });
  if (flashTimer) clearTimeout(flashTimer);
  flashTimer = setTimeout(() => view?.dispatch({ effects: flashEffect.of(null) }), 1400);
  view.focus();
}

onMounted(() => {
  if (!host.value) return;
  view = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        basicSetup,
        editorTheme,
        githubHighlight,
        flashField,
        ...languageFor(props.filename),
        editableCompartment.of(editableExtension(props.editable === true)),
        keymap.of([{
          key: "Mod-s",
          preventDefault: true,
          run: () => { emit("save"); return true; },
        }]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit("update:modelValue", update.state.doc.toString());
        }),
      ],
    }),
  });
  if (props.line != null) void nextTick(() => scrollToLine(props.line!));
});

watch(() => props.modelValue, (value) => {
  if (view && value !== view.state.doc.toString()) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }
});

watch(() => props.editable, (editable) => {
  view?.dispatch({ effects: editableCompartment.reconfigure(editableExtension(editable === true)) });
});

watch(() => props.lineRev, () => {
  if (props.line != null) scrollToLine(props.line);
});

onBeforeUnmount(() => {
  if (flashTimer) clearTimeout(flashTimer);
  view?.destroy();
  view = null;
});

function openSearch(): void {
  if (view) openSearchPanel(view);
}

function focus(): void {
  view?.focus();
}

defineExpose({ openSearch, focus, scrollToLine, get view() { return view; } });
</script>

<template>
  <div ref="host" class="code-editor" data-test="code-editor" />
</template>

<style scoped>
.code-editor {
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.code-editor :deep(.cm-flash-line) {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  animation: editor-flash 1.3s var(--ease);
}
@keyframes editor-flash {
  0% { background: color-mix(in srgb, var(--accent) 26%, transparent); }
  100% { background: color-mix(in srgb, var(--accent) 10%, transparent); }
}
@media (prefers-reduced-motion: reduce) {
  .code-editor :deep(.cm-flash-line) { animation: none; }
}
</style>
