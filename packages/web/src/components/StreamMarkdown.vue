<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { renderMarkdown } from "../lib/render-markdown";
import { hydrateMermaidBlocks, resetMermaidBlocks } from "../lib/render-mermaid";
import { enhanceMermaidBlock } from "../lib/inline-mermaid";
import { resolveThreadLocale } from "../thread/text";
import MermaidViewer from "./MermaidViewer.vue";
import { useThemeStore } from "../stores/theme";
import { openLightbox, type LightboxImage } from "../lib/use-image-lightbox";

defineOptions({ inheritAttrs: false });

const { t, locale } = useI18n();
const zh = () => resolveThreadLocale(locale.value) === "zh";

const props = defineProps<{ text?: string; renderedHtml?: string; streaming?: boolean }>();

const theme = useThemeStore();
const rootEl = ref<HTMLElement | null>(null);
const html = ref("");
let renderFrame: number | null = null;
let disposed = false;

function cancelRenderFrame(): void {
  if (renderFrame === null) return;
  cancelAnimationFrame(renderFrame);
  renderFrame = null;
}

// Message images embedded in markdown (agent output like ![alt](data:...) or a
// workspace URL) open fullscreen in the lightbox. One delegated click listener on
// the root handles every re-render without rebinding per <img>; the swipeable set
// is the ordered images of this rendered segment, so a bubble with several inline
// images can be paged through. Only http(s)/data/blob srcs are viewable.
function onViewableImg(img: HTMLImageElement): boolean {
  // Use the RAW attribute: the DOM-resolved .src turns relative paths into
  // absolute http(s) URLs, which would admit broken relative links.
  const src = (img.getAttribute("src") ?? "").trim().toLowerCase();
  return /^(https?:)?\/\//.test(src) || src.startsWith("data:") || src.startsWith("blob:");
}
function segmentImageEls(): HTMLImageElement[] {
  const root = rootEl.value;
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLImageElement>("img")).filter(onViewableImg);
}

// Code-block copy. The rendered HTML carries an inert copy button, so a surface that
// renders the same markdown without a handler (the SDK element) never shows a control
// that does nothing; this host owns the delegated click, so it reveals and labels the
// button in the active locale after every render.
const COPY_FEEDBACK_MS = 1800;
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let copiedButton: HTMLButtonElement | null = null;

function setCopyButtonState(button: HTMLButtonElement, copied: boolean): void {
  const label = copied ? t("copy.copied") : t("copy.copy");
  button.textContent = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  if (copied) button.setAttribute("data-md-copied", "");
  else button.removeAttribute("data-md-copied");
}

function clearCopyFeedback(): void {
  if (copyTimer !== null) {
    clearTimeout(copyTimer);
    copyTimer = null;
  }
  if (copiedButton) setCopyButtonState(copiedButton, false);
  copiedButton = null;
}

function setWrapButtonState(button: HTMLButtonElement, block: HTMLElement): void {
  const wrapped = block.classList.contains("is-wrapped");
  const label = wrapped ? (zh() ? "取消换行" : "No wrap") : (zh() ? "换行" : "Wrap");
  const description = wrapped
    ? (zh() ? "关闭代码自动换行" : "Turn off code wrapping")
    : (zh() ? "开启代码自动换行" : "Turn on code wrapping");
  button.textContent = label;
  button.setAttribute("aria-label", description);
  button.setAttribute("title", description);
  button.setAttribute("aria-pressed", String(wrapped));
}

function ensureWrapButton(head: HTMLElement): void {
  const block = head.closest<HTMLElement>(".md-code-block");
  const copy = head.querySelector<HTMLButtonElement>("button[data-md-copy]");
  if (!block || !copy) return;
  let button = head.querySelector<HTMLButtonElement>("button[data-md-wrap]");
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.className = "md-code-wrap";
    button.setAttribute("data-md-wrap", "");
    head.insertBefore(button, copy);
  } else if (button.nextElementSibling !== copy) {
    head.insertBefore(button, copy);
  }
  head.classList.add("has-md-wrap");
  setWrapButtonState(button, block);
}

function revealCodeCopyButtons(): void {
  const root = rootEl.value;
  if (!root) return;
  root.querySelectorAll<HTMLElement>(".md-code-head").forEach((head) => {
    const button = head.querySelector<HTMLButtonElement>("button[data-md-copy]");
    if (button) {
      button.hidden = false;
      setCopyButtonState(button, false);
    }
    ensureWrapButton(head);
  });
}

async function writeClipboardText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand when Clipboard API is blocked or unavailable (e.g. LAN HTTP).
    }
  }
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  let area: HTMLTextAreaElement | null = null;
  try {
    area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.left = "0";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area?.remove();
  }
}

// The header sits outside the <pre>, so reading the pre's text copies the code (or the
// raw diff) and never the language label or the button itself.
async function copyCodeBlock(button: HTMLButtonElement): Promise<void> {
  const source = button.closest(".md-code-block")?.querySelector("pre")?.textContent ?? "";
  if (!source) return;
  const copied = await writeClipboardText(source);
  // `isConnected` catches a button replaced by a re-render. Component tests mount the root
  // detached from document.body, so fall back to the component root for that same guard.
  if (!copied || disposed || (!button.isConnected && !rootEl.value?.contains(button))) return;
  clearCopyFeedback();
  copiedButton = button;
  setCopyButtonState(button, true);
  copyTimer = setTimeout(() => {
    copyTimer = null;
    if (copiedButton) setCopyButtonState(copiedButton, false);
    copiedButton = null;
  }, COPY_FEEDBACK_MS);
}

function onRootClick(e: MouseEvent): void {
  const target = e.target;
  if (!(target instanceof Element)) return;
  // Copy first: a click on the button must never fall through to the image lightbox.
  const wrapButton = target.closest("button[data-md-wrap]");
  if (wrapButton instanceof HTMLButtonElement) {
    e.preventDefault();
    const block = wrapButton.closest<HTMLElement>(".md-code-block");
    if (!block) return;
    block.classList.toggle("is-wrapped");
    // A long line may have been scrolled sideways before wrapping; returning to the unwrapped
    // state must not keep the reader parked at the old scroll offset.
    const pre = block.querySelector<HTMLElement>("pre");
    if (pre) pre.scrollLeft = 0;
    setWrapButtonState(wrapButton, block);
    return;
  }
  const copyButton = target.closest("button[data-md-copy]");
  if (copyButton instanceof HTMLButtonElement) {
    e.preventDefault();
    void copyCodeBlock(copyButton);
    return;
  }
  if (target.tagName !== "IMG") return;
  const img = target as HTMLImageElement;
  if (!onViewableImg(img)) return;
  e.preventDefault();
  // Element identity, not src matching: the same image can appear twice in one
  // segment and each occurrence must page at its own position.
  const els = segmentImageEls();
  const index = Math.max(0, els.indexOf(img));
  const images: LightboxImage[] = els.map((el) => ({ src: el.getAttribute("src") ?? "", alt: el.alt || undefined }));
  openLightbox(images, index);
}

// Mermaid blocks are hydrated only when NOT streaming: a mid-stream fence (auto-closed by
// remend) holds a partial diagram that mermaid would fail to parse. During streaming the
// block shows its source (the <code> fallback); the finalized render hydrates it to SVG.
//
// hydrateMermaidBlocks is async, so two overlapping triggers on the same root (e.g. rapid
// theme toggles) could otherwise run concurrently. Chain every call through a per-instance
// promise so only one hydration pass runs at a time; a failed pass must not break the chain.
let hydrateChain: Promise<void> = Promise.resolve();

const viewerSvg = ref<string | null>(null);
let enhanceDetachers: Array<() => void> = [];
function detachEnhancers(): void {
  for (const d of enhanceDetachers) d();
  enhanceDetachers = [];
}
// After hydration, give each freshly-rendered diagram inline pan/zoom + a ⤢ that opens the
// fullscreen viewer. `data-mmd-enhanced` keeps the double-schedule-on-mount from wrapping the same
// block twice; it is cleared on a reset pass (below) because resetMermaidBlocks rebuilds the block
// from scratch, so the fresh SVG must be re-enhanced.
function enhanceRenderedBlocks(root: HTMLElement): void {
  root
    .querySelectorAll<HTMLElement>("pre.mermaid-block.mermaid-rendered:not([data-mmd-enhanced])")
    .forEach((block) => {
      block.setAttribute("data-mmd-enhanced", "1");
      enhanceDetachers.push(
        enhanceMermaidBlock(block, {
          onExpand: () => {
            viewerSvg.value = block.querySelector("svg")?.outerHTML ?? null;
          },
          // The enhancer is a DOM-only lib with no i18n of its own; `t` lives here.
          labels: {
            zoomOut: t("chat.mermaidZoomOut"),
            reset: t("chat.mermaidReset"),
            zoomIn: t("chat.mermaidZoomIn"),
            fullscreen: t("chat.mermaidFullscreen"),
            source: t("chat.mermaidSource"),
            download: t("chat.mermaidDownload"),
          },
        }),
      );
    });
}

// A block whose diagram failed to render keeps its <code> source (spec fallback); tag it with a
// localized label the CSS `::before` renders muted, so the failure is legible instead of just a
// tinted border. The label text sits in a data-attr (i18n lives here, not in the DOM-only lib);
// it is inert once the `.mermaid-error` class is gone, so no cleanup is needed on reset.
function labelErrorBlocks(root: HTMLElement): void {
  root
    .querySelectorAll<HTMLElement>("pre.mermaid-block.mermaid-error:not([data-mmd-error-label])")
    .forEach((block) => block.setAttribute("data-mmd-error-label", t("chat.mermaidError")));
}

// A hydration pass is stale — must not touch the DOM — if the component was disposed, streaming
// resumed, or the root is gone. Checked when the queued callback finally runs (an earlier pass may
// have been in-flight across a streaming/unmount transition) AND, via hydrateMermaidBlocks'
// shouldAbort hook, again after each async render before it commits SVG.
function hydrationStale(): boolean {
  return disposed || props.streaming === true || rootEl.value === null;
}

function scheduleHydrate(reset: boolean): void {
  if (props.streaming) return;
  hydrateChain = hydrateChain
    .then(async () => {
      await nextTick();
      if (hydrationStale()) return;
      const root = rootEl.value;
      if (root === null) return; // narrows for TS; hydrationStale already ruled it out
      if (reset) {
        detachEnhancers();
        // resetMermaidBlocks rebuilds each block's children, so drop the enhancement marker too —
        // otherwise the re-rendered SVG is skipped by enhanceRenderedBlocks and loses pan/zoom.
        root
          .querySelectorAll("pre.mermaid-block[data-mmd-enhanced]")
          .forEach((block) => block.removeAttribute("data-mmd-enhanced"));
        resetMermaidBlocks(root);
      }
      await hydrateMermaidBlocks(root, theme.mode, hydrationStale);
      if (!hydrationStale()) {
        enhanceRenderedBlocks(root);
        labelErrorBlocks(root);
      }
    })
    .catch(() => {}); // one failed pass must not break the chain
}

function render(): void {
  // Replacing v-html discards the current DOM, including any enhanced mermaid viewports; detach
  // their listeners first so a plain (finalized) re-render doesn't strand them until the next
  // theme switch or unmount. The freshly rendered HTML gets its own enhancers after hydration.
  detachEnhancers();
  // The copied state lives on a button that this render is about to replace; drop it so no
  // timer keeps a detached node alive.
  clearCopyFeedback();
  html.value = props.renderedHtml
    ?? renderMarkdown(props.text ?? "", { streaming: props.streaming });
  scheduleHydrate(false);
  void nextTick(revealCodeCopyButtons);
}

render(); // initial synchronous render (also seeds the throttle clock)
onMounted(() => {
  scheduleHydrate(false); // rootEl exists only after mount
  rootEl.value?.addEventListener("click", onRootClick);
  revealCodeCopyButtons();
});

watch(
  () => [props.text, props.renderedHtml],
  () => {
    if (
      props.renderedHtml !== undefined
      || !props.streaming
      || typeof requestAnimationFrame !== "function"
    ) {
      cancelRenderFrame();
      render();
      return;
    }
    if (renderFrame !== null) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = null;
      render();
    });
  },
);

// Streaming ended (or toggled): drop any pending frame render and paint the
// final full text immediately — the closing frame must never lag or be skipped.
watch(
  () => props.streaming,
  () => {
    cancelRenderFrame();
    render();
  },
);

// Theme switched: re-theme any already-rendered diagrams (the SVG cache is theme-keyed).
watch(
  () => theme.mode,
  () => scheduleHydrate(true),
);

// Locale switched: relabel the host-injected copy and wrap controls in place; the rendered
// markdown itself carries no locale-specific text.
watch(
  () => locale.value,
  () => {
    if (rootEl.value) revealCodeCopyButtons();
  },
);

onBeforeUnmount(() => {
  disposed = true;
  cancelRenderFrame();
  clearCopyFeedback();
  detachEnhancers();
  rootEl.value?.removeEventListener("click", onRootClick);
});
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -- input is sanitized by renderMarkdown (DOMPurify) -->
  <div ref="rootEl" class="stream-md text-sm" v-bind="$attrs" v-html="html" />
  <MermaidViewer v-if="viewerSvg" :svg="viewerSvg" :locale="locale" @close="viewerSvg = null" />
</template>

<style>
/* Tailwind's preflight strips element styling, so restore the markdown basics for
   v-html content. Non-scoped on purpose: scoped styles cannot reach v-html output. */
.stream-md {
  /* Long unbreakable runs (bare URLs, tokens, linkified <a>) must wrap instead of
     drawing past the bubble; pre/table overflow is handled by their scroll containers. */
  overflow-wrap: anywhere;
}
.stream-md > :first-child {
  margin-top: 0;
}
.stream-md > :last-child {
  margin-bottom: 0;
}
.stream-md p {
  margin: 0.45em 0;
  line-height: 1.6;
}
.stream-md h1,
.stream-md h2,
.stream-md h3,
.stream-md h4 {
  margin: 0.7em 0 0.32em;
  font-weight: 650;
  line-height: 1.35;
}
.stream-md h1 {
  font-size: 1.16em;
}
.stream-md h2 {
  font-size: 1.08em;
}
.stream-md h3 {
  font-size: 1em;
}
.stream-md h4 {
  font-size: 0.93em;
}
.stream-md ul,
.stream-md ol {
  margin: 0.45em 0;
  padding-left: 1.4em;
}
.stream-md ul {
  list-style: disc;
}
.stream-md ol {
  list-style: decimal;
}
.stream-md li {
  margin: 0.16em 0;
}
.stream-md a {
  /* Clickability lives in the underline, always on: prose, emphasis and inline code
     already own every other channel, so the underline is the one signal that says
     "this opens something". Colour and hover are secondary feedback. */
  color: rgb(var(--c-accent-text));
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  transition: color 0.12s ease;
}
.stream-md a:hover {
  color: rgb(var(--c-accent-hover));
}
@media (prefers-reduced-motion: reduce) {
  .stream-md a {
    transition: none;
  }
}
/* Inline code: a faint wash and mono type, nothing that reads as a button. No border,
   no underline, no accent colour — a bare `code` span must never look tappable, in
   light or dark. */
.stream-md code {
  /* A 4.5% fg wash (≈#F7F7F8 on white): enough to read as code, never a grey patch
     on the white workbench. */
  background: rgb(var(--c-fg) / 0.045);
  color: rgb(var(--c-fg));
  border-radius: 4px;
  padding: 0.1em 0.35em;
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  /* The bubble's width is the budget: an unbroken token wraps inside the pill
     instead of widening the timeline scroller. .stream-md already sets this on
     the block, and an inline code span is also the element that a long token
     sits on. */
  overflow-wrap: anywhere;
}
/* Code block: concave inset — page-tone trough with a hairline edge and the
   card radius, no shadow. Font stays 13px mono (type scale owns sizes). */
.stream-md pre {
  background: rgb(var(--c-bg) / 0.65);
  color: rgb(var(--c-fg));
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  padding: 0.65em 0.85em;
  /* The longest line scrolls inside the block. max-width + min-width keep the
     block the bubble's width, so it can never push the column. */
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  margin: 0.6em 0;
  box-shadow: none;
}
.stream-md pre::-webkit-scrollbar { height: 8px; }
.stream-md pre::-webkit-scrollbar-thumb { background: rgb(var(--c-fg-muted) / 0.28); border-radius: 8px; }
.stream-md pre::-webkit-scrollbar-track { background: transparent; }
/* Dark: the page tone is nearly black, so the trough has to come UP from the
   card instead of down into it. */
.dark .stream-md pre,
.dark .stream-md .mmd-source,
.dark .stream-md .mmd-viewport { background: rgb(255 255 255 / 0.035); }
.stream-md pre code {
  background: transparent;
  padding: 0;
  border-radius: 0;
  color: inherit;
  font-size: 12.5px;
  line-height: 1.55;
}
/* Fenced code block shell: one quiet header (language + copy) above the code. The
   shell owns the frame so the <pre> inside it is just the scrolling body. */
.stream-md .md-code-block {
  margin: 0.6em 0;
  max-width: 100%;
  min-width: 0;
  /* Keep intrinsic min-width of a long diff/code line inside the <pre> instead of
     letting it widen every ancestor; long rows then scroll inside the block. */
  width: 100%;
  contain: inline-size;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: rgb(var(--c-bg) / 0.65);
  overflow: hidden;
}
.dark .stream-md .md-code-block {
  background: rgb(255 255 255 / 0.035);
}
.stream-md .md-code-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 1.75rem;
  padding: 0.15rem 0.35rem 0.15rem 0.85em;
  border-bottom: 1px solid var(--hairline);
  /* Selecting code must never drag the header label or the button into the selection. */
  user-select: none;
  -webkit-user-select: none;
}
.stream-md .md-code-lang {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: rgb(var(--c-fg-muted));
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}
.stream-md .md-code-copy[hidden] {
  display: none;
}
.stream-md .md-code-wrap {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-height: 1.5rem;
  margin-left: auto;
  padding: 0 0.5rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: rgb(var(--c-fg-muted));
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  transition: color 0.12s ease, background-color 0.12s ease;
}
.stream-md .md-code-head.has-md-wrap .md-code-copy {
  margin-left: 0;
}
.stream-md .md-code-wrap:hover,
.stream-md .md-code-wrap:focus-visible {
  color: rgb(var(--c-fg));
  background: rgb(var(--c-fg) / 0.06);
}
.stream-md .md-code-wrap[aria-pressed="true"] {
  color: rgb(var(--c-accent));
}
.stream-md .md-code-copy {
  margin-left: auto;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 1.5rem;
  padding: 0 0.5rem;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: rgb(var(--c-fg-muted));
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  /* Selecting code must never drag the button's label into the selection. */
  user-select: none;
  -webkit-user-select: none;
  transition: color 0.12s ease, background-color 0.12s ease;
}
.stream-md .md-code-copy:hover,
.stream-md .md-code-copy:focus-visible {
  color: rgb(var(--c-fg));
  background: rgb(var(--c-fg) / 0.06);
}
.stream-md .md-code-copy[data-md-copied] {
  color: rgb(var(--c-run));
}
@media (prefers-reduced-motion: reduce) {
  .stream-md .md-code-copy,
  .stream-md .md-code-wrap {
    transition: none;
  }
}
@media (pointer: coarse) {
  .stream-md .md-code-copy {
    min-height: 40px;
    min-width: 44px;
    padding: 0 0.65rem;
  }
  .stream-md .md-code-wrap {
    min-height: 40px;
    min-width: 44px;
    padding: 0 0.65rem;
  }
}
.stream-md .md-code-block.is-wrapped > pre {
  overflow-x: hidden;
}
.stream-md .md-code-block.is-wrapped > pre,
.stream-md .md-code-block.is-wrapped > pre code,
.stream-md .md-code-block.is-wrapped > pre .md-diff-line {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.stream-md .md-code-block > pre,
.dark .stream-md .md-code-block > pre {
  margin: 0;
  border: none;
  border-radius: 0;
  background: transparent;
}
/* ```diff / ```patch: the same add/del/hunk language the file diff view uses, applied
   per row. Rows stay inline-blocks so the <pre> textContent is still the raw diff. */
.stream-md .md-diff {
  padding: 0.45em 0;
}
.stream-md .md-diff-line {
  display: inline-block;
  min-width: 100%;
  padding: 0 0.85em;
}
.stream-md .md-diff-add {
  background: color-mix(in srgb, var(--success) 10%, transparent);
  color: var(--success);
}
.stream-md .md-diff-del {
  background: color-mix(in srgb, var(--danger) 9%, transparent);
  color: var(--danger);
}
.stream-md .md-diff-hunk {
  background: color-mix(in srgb, var(--accent) 6%, transparent);
  color: rgb(var(--c-fg-muted));
}
.stream-md .md-diff-file {
  color: rgb(var(--c-fg-muted));
}
/* Cool syntax palette: keyword=accent, string=run, comment=fg-muted, number=info */
.stream-md .hljs-keyword,
.stream-md .hljs-built_in,
.stream-md .hljs-name,
.stream-md .hljs-tag {
  color: rgb(var(--c-accent));
}
.stream-md .hljs-string,
.stream-md .hljs-attr,
.stream-md .hljs-symbol {
  color: rgb(var(--c-run));
}
.stream-md .hljs-comment,
.stream-md .hljs-quote {
  color: rgb(var(--c-fg-muted));
}
.stream-md .hljs-number,
.stream-md .hljs-literal {
  color: rgb(var(--c-info));
}
.stream-md blockquote {
  border-left: 2px solid var(--hairline-strong);
  margin: 0.6em 0;
  padding-left: 0.8em;
  color: rgb(var(--c-fg-muted));
}
/* A wrapping div (emitted by the markdown renderer) provides horizontal scroll for wide
   tables. The <table> itself keeps normal table layout so columns stay aligned — setting
   display:block on the table would collapse the grid into a stacked single column. */
.stream-md .md-table-wrap {
  max-width: 100%;
  min-width: 0;
  overflow-x: auto;
  margin: 0.6em 0;
}
.stream-md .md-table-wrap::-webkit-scrollbar { height: 8px; }
.stream-md .md-table-wrap::-webkit-scrollbar-thumb { background: rgb(var(--c-fg-muted) / 0.28); border-radius: 8px; }
.stream-md .md-table-wrap::-webkit-scrollbar-track { background: transparent; }
.stream-md table {
  border-collapse: collapse;
}
.stream-md img {
  max-width: 100%;
  height: auto;
}
.stream-md th,
.stream-md td {
  border: 1px solid var(--hairline);
  padding: 0.3em 0.6em;
}
.stream-md hr {
  border: none;
  border-top: 1px solid var(--hairline);
  margin: 0.8em 0;
}
/* Mermaid: the pre.mermaid-block is a code-styled fallback until hydrated. Once rendered, the
   inline enhancer replaces its content with a bounded pan/zoom viewport + a controls bar, so the
   <pre> itself is just the positioning context — strip its code styling and let the viewport clip. */
.stream-md .mermaid-block.mermaid-rendered {
  position: relative;
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
  overflow: visible;
}
.stream-md .mermaid-block.mermaid-error {
  border-color: rgb(var(--c-danger, var(--c-border)));
}
/* Muted caption above the preserved source so a failed render reads as failed, not just tinted. */
.stream-md .mermaid-block.mermaid-error::before {
  content: attr(data-mmd-error-label);
  display: block;
  margin-bottom: 0.4em;
  color: rgb(var(--c-fg-muted));
  font-size: 12px;
}
.stream-md .mmd-viewport {
  /* Height is set inline by the enhancer to the fitted diagram height (capped there); the fallback
     max-height only applies if measurement was unavailable and no inline height was set. */
  max-height: 560px;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: rgb(var(--c-bg) / 0.65);
  box-shadow: none;
  touch-action: pan-y; /* one finger scrolls the page; the enhancer handles pinch + mouse drag */
  cursor: grab;
}
.stream-md .mmd-viewport:active {
  cursor: grabbing;
}
.stream-md .mmd-transform {
  transform-origin: 0 0;
  width: max-content;
}
.stream-md .mmd-transform svg {
  display: block;
}
/* Source view: the code-toggle button swaps the diagram for its text and back. Exactly one of the
   two is visible, and the view-only controls (zoom/reset/fullscreen) hide with the diagram. */
.stream-md .mmd-source {
  display: none;
  background: rgb(var(--c-bg) / 0.65);
  color: rgb(var(--c-fg));
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  padding: 0.65em 0.85em;
  margin: 0;
  max-height: 560px;
  overflow: auto;
  box-shadow: none;
  white-space: pre;
}
.stream-md .mermaid-block.mmd-source-mode .mmd-viewport {
  display: none;
}
.stream-md .mermaid-block.mmd-source-mode .mmd-source {
  display: block;
}
.stream-md .mermaid-block.mmd-source-mode .mmd-controls .mmd-view-only {
  display: none;
}
.stream-md .mmd-source code {
  background: transparent;
  padding: 0;
  color: inherit;
  font-size: 12.5px;
  line-height: 1.55;
}
.stream-md .mmd-controls {
  position: absolute;
  top: 6px;
  right: 6px;
  display: flex;
  gap: 4px;
  opacity: 0.5;
  transition: opacity 0.12s;
}
.stream-md .mermaid-block.mermaid-rendered:hover .mmd-controls,
.stream-md .mermaid-block.mermaid-rendered:focus-within .mmd-controls {
  opacity: 1;
}
.stream-md .mmd-controls button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.6rem;
  height: 1.6rem;
  font-size: 14px;
  line-height: 1;
  border-radius: 6px;
  border: 1px solid var(--hairline);
  background: rgb(var(--c-surface));
  color: rgb(var(--c-fg));
}
.stream-md .mmd-controls button:hover {
  background: rgb(var(--c-bg-raised, var(--c-surface)));
}
</style>
