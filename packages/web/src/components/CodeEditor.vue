<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Compartment, EditorState, Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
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
import { LockKeyhole, PencilLine } from "lucide-vue-next";
import { editorTheme, githubHighlight } from "../lib/cm-theme";
import { resolveThreadLocale } from "../thread/text";

const props = withDefaults(defineProps<{
  modelValue: string;
  filename?: string;
  editable?: boolean;
  wrap?: boolean;
  line?: number;
  lineRev?: number;
}>(), { wrap: false });

const emit = defineEmits<{
  "update:modelValue": [value: string];
  save: [];
}>();

const host = ref<HTMLElement | null>(null);
const shell = ref<HTMLElement | null>(null);
let view: EditorView | null = null;
let flashTimer: ReturnType<typeof setTimeout> | undefined;
const editableCompartment = new Compartment();
const wrapCompartment = new Compartment();

const zh = () => resolveThreadLocale() === "zh";

/** 1-based cursor line/column, kept live from the editor selection. */
const cursorLine = ref(1);
const cursorColumn = ref(1);
const copy = computed(() => ({
  readOnly: zh() ? "只读" : "Read-only",
  editing: zh() ? "可编辑" : "Editing",
  plain: zh() ? "纯文本" : "Plain text",
  position: zh() ? `第 ${cursorLine.value} 行，第 ${cursorColumn.value} 列` : `Line ${cursorLine.value}, column ${cursorColumn.value}`,
  language: zh() ? "语言" : "Language",
}));
const extension = computed(() => (props.filename ?? "").split(".").pop()?.toLowerCase() ?? "");
const languageNames: Record<string, string> = {
  js: "JavaScript", jsx: "JavaScript", mjs: "JavaScript", cjs: "JavaScript",
  ts: "TypeScript", tsx: "TypeScript", json: "JSON", html: "HTML", htm: "HTML",
  css: "CSS", scss: "SCSS", less: "Less", md: "Markdown", markdown: "Markdown", mdx: "MDX",
  py: "Python", yaml: "YAML", yml: "YAML", vue: "Vue", xml: "XML", sql: "SQL",
};
const languageLabel = computed(() => languageNames[extension.value] ?? "");

function languageFor(extension: string): Extension[] {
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

function wrapExtension(on: boolean): Extension {
  return on ? EditorView.lineWrapping : [];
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

/** True while an IME composition is open. Enter/Space and Cmd/Ctrl+S belong to the
 *  composition (picking a candidate, not saving), so the shortcuts must stand down. */
let composing = false;
const compositionGuard = Prec.highest(EditorView.domEventHandlers({
  compositionstart: () => { composing = true; },
  compositionend: () => { composing = false; },
  keydown: (event) => {
    if (!composing && !event.isComposing && event.keyCode !== 229) return false;
    // Swallow and keep the key from reaching the window-level save shortcut: during a
    // composition it is choosing a candidate, never "save".
    event.stopPropagation();
    return true;
  },
}));

function syncPosition(state: EditorState): void {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  cursorLine.value = line.number;
  cursorColumn.value = head - line.from + 1;
}

/** CodeMirror skips its own DOM handlers while a composition is open, so the editor never
 *  sees Cmd/Ctrl+S during IME input — and that keydown then travels on to the window save
 *  shortcut that owns the file. Catch it above the editor (capture phase, before both the
 *  content DOM and any window-level bubble listener) and stand down for that one key. */
function onWindowKeydown(event: KeyboardEvent): void {
  const legacy = event as KeyboardEvent & { keyCode?: number };
  if (!composing && !event.isComposing && legacy.keyCode !== 229) return;
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
  if (event.key.toLowerCase() !== "s") return;
  event.preventDefault();
  event.stopPropagation();
}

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
        compositionGuard,
        ...languageFor(extension.value),
        editableCompartment.of(editableExtension(props.editable === true)),
        wrapCompartment.of(wrapExtension(props.wrap === true)),
        keymap.of([{
          key: "Mod-s",
          preventDefault: true,
          run: () => { if (!composing) emit("save"); return true; },
        }]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit("update:modelValue", update.state.doc.toString());
          if (update.docChanged || update.selectionSet) syncPosition(update.state);
        }),
      ],
    }),
  });
  syncPosition(view.state);
  if (props.line != null) void nextTick(() => scrollToLine(props.line!));
  // Capture: run before the editor's own handlers and before anything listening on
  // window in the bubble phase (the file viewer's save shortcut).
  window.addEventListener("keydown", onWindowKeydown, { capture: true });
});

watch(() => props.modelValue, (value) => {
  if (view && value !== view.state.doc.toString()) {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
  }
});

watch(() => props.editable, (editable) => {
  // Saving flips the editor read-only (FileViewer owns that policy) and the browser drops
  // focus when `contentEditable` turns off. Recover it inside this component — back into the
  // editor when editing resumed, otherwise onto the shell — but never steal focus from another
  // control the user moved to in the meantime.
  const ownedFocus = Boolean(view) && document.activeElement === view!.contentDOM;
  view?.dispatch({ effects: editableCompartment.reconfigure(editableExtension(editable === true)) });
  if (!ownedFocus) return;
  void nextTick(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (props.editable) view?.focus();
    else shell.value?.focus();
  });
});

watch(() => props.wrap, (on) => {
  // Compartment reconfigure only: the EditorView (draft, caret, undo
  // stack, search panel) is never rebuilt when wrapping toggles.
  view?.dispatch({ effects: wrapCompartment.reconfigure(wrapExtension(on === true)) });
});

watch(() => props.lineRev, () => {
  if (props.line != null) scrollToLine(props.line);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onWindowKeydown, { capture: true });
  if (flashTimer) clearTimeout(flashTimer);
  composing = false;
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
  <div ref="shell" class="editor-shell" data-test="code-editor-shell" :data-wrap="props.wrap ? 'true' : 'false'" tabindex="-1">
    <div ref="host" class="code-editor" data-test="code-editor" />
    <div class="editor-status" data-test="code-editor-status">
      <span class="editor-chip is-mode" :data-mode="editable ? 'edit' : 'read'" data-test="code-editor-mode">
        <PencilLine v-if="editable" :size="11" /><LockKeyhole v-else :size="11" />
        {{ editable ? copy.editing : copy.readOnly }}
      </span>
      <span class="editor-chip" data-test="code-editor-language" :title="`${copy.language}: ${languageLabel || copy.plain}`">{{ languageLabel || copy.plain }}</span>
      <span class="editor-chip is-position" data-test="code-editor-position" :title="copy.position" :aria-label="copy.position">{{ cursorLine }}:{{ cursorColumn }}</span>
    </div>
  </div>
</template>

<style scoped>
.editor-shell {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.code-editor {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.editor-shell:focus-visible {
  /* Quiet recovery ring: focus lands here only when a save flipped the document read-only,
  so it marks the live surface without framing the whole editor. */
  outline: 2px solid color-mix(in srgb, var(--accent) 35%, transparent);
  outline-offset: -2px;
}
.editor-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  padding: 0.25rem 0.625rem;
  border-top: 1px solid var(--hairline);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.editor-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.25rem;
  max-width: 100%;
  padding: 0.0625rem 0.375rem;
  border-radius: 999px;
  background: var(--fill-strong);
  overflow-wrap: anywhere;
}
.editor-chip.is-mode[data-mode="read"] {
  color: var(--fg-muted);
}
.editor-chip.is-mode[data-mode="edit"] {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.editor-chip.is-position {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.code-editor :deep(.cm-flash-line) {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  animation: editor-flash 1.3s var(--ease);
}
@keyframes editor-flash {
  0% { background: color-mix(in srgb, var(--accent) 26%, transparent); }
  100% { background: color-mix(in srgb, var(--accent) 10%, transparent); }
}
@media (max-width: 390px) {
  .editor-status {
    padding: 0.25rem 0.5rem;
    gap: 0.25rem;
  }
  .editor-chip {
    padding: 0.0625rem 0.3125rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .code-editor :deep(.cm-flash-line) { animation: none; }
}
</style>
