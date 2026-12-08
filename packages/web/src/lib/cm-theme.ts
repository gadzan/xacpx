import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

/** Syntax colours resolve against the same light/dark tokens as the rest of the app. */
export const githubHighlight = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "var(--c-syn-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--c-syn-string)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--c-syn-number)" },
  { tag: [tags.comment, tags.blockComment, tags.lineComment], color: "var(--c-syn-comment)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--c-syn-function)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--c-syn-type)" },
  { tag: [tags.tagName], color: "var(--c-syn-tag)" },
  { tag: [tags.attributeName], color: "var(--c-syn-attribute)" },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: "var(--c-syn-property)" },
  { tag: [tags.constant(tags.variableName), tags.standard(tags.name)], color: "var(--c-syn-constant)" },
  { tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3], color: "var(--c-syn-heading)", fontWeight: "600" },
  { tag: [tags.link, tags.url], color: "var(--c-syn-link)", textDecoration: "underline" },
  { tag: [tags.invalid], color: "var(--danger)" },
]));

export const editorTheme: Extension = EditorView.theme({
  "&": {
    height: "100%",
    minHeight: "0",
    backgroundColor: "transparent",
    color: "var(--fg)",
    fontSize: "12.5px",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.65",
    overflow: "auto",
  },
  ".cm-content": { padding: "8px 0 24px", caretColor: "var(--accent)" },
  ".cm-line": { padding: "0 12px 0 8px" },
  ".cm-gutters": {
    backgroundColor: "color-mix(in srgb, var(--surface) 55%, transparent)",
    color: "var(--fg-muted)",
    border: "0",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 10px", minWidth: "28px" },
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--raised) 45%, transparent)" },
  ".cm-activeLineGutter": {
    backgroundColor: "color-mix(in srgb, var(--raised) 55%, transparent)",
    color: "var(--fg)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in srgb, var(--accent) 24%, transparent)",
  },
  ".cm-cursor": { borderLeftColor: "var(--accent)" },
  ".cm-panels": { backgroundColor: "var(--surface)", color: "var(--fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "5px 8px", fontFamily: "inherit" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": {
    fontSize: "12px",
    fontFamily: "inherit",
  },
  ".cm-panel.cm-search input[type=text]": {
    backgroundColor: "var(--bg)",
    color: "var(--fg)",
    border: "1px solid var(--border)",
    borderRadius: "5px",
    padding: "3px 6px",
  },
  ".cm-panel.cm-search input[type=text]:focus, .cm-panel.cm-search input[type=text]:focus-visible": {
    outline: "none",
    boxShadow: "none",
    borderColor: "color-mix(in srgb, var(--fg) 32%, var(--border))",
  },
  ".cm-panel.cm-search button": {
    backgroundColor: "var(--raised)",
    color: "var(--fg)",
    border: "1px solid var(--border)",
    borderRadius: "5px",
    backgroundImage: "none",
  },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warning) 30%, transparent)" },
  ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--accent) 40%, transparent)" },
});
