<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ClipboardCopy, Copy, Download, FileImage, LoaderCircle, RotateCcw, TriangleAlert, X, ZoomIn, ZoomOut } from "lucide-vue-next";
import { computeFit, createPanZoom, zoomToRectCenter, ZOOM_IN_FACTOR, ZOOM_OUT_FACTOR } from "../lib/pan-zoom";
import { attachPanZoomGestures } from "../lib/pan-zoom-gestures";
import { readSvgIntrinsicSize } from "../lib/svg-size";
import { useModalA11y } from "../lib/use-modal-a11y";
import { modalLayers, navigateBack } from "../lib/mobile-back";
import { decodeMermaidSource, encodeMermaidSource } from "../lib/mermaid-source";
import { downloadBlob, pngFileName, resolveExportBackground, serializeMermaidSvg, svgFileName, svgToPngBlob } from "../lib/mermaid-export";
import { hydrateMermaidBlocks } from "../lib/render-mermaid";
import { useThemeStore } from "../stores/theme";
import { resolveThreadLocale } from "../thread/text";

// Rendered only while open (parent v-if) → mount/unmount == open/close.
const props = defineProps<{
  svg: string;
  /** Diagram source. The message host only passes the rendered SVG, so when this is
   *  omitted the viewer recovers the source from the originating `pre.mermaid-block`
   *  (matched by the exact svg markup it was opened from). */
  source?: string;
  locale?: string;
}>();
const emit = defineEmits<{ close: [] }>();

const zh = () => resolveThreadLocale(props.locale) === "zh";
const copy = {
  viewer: () => (zh() ? "图示查看器" : "Diagram viewer"),
  close: () => (zh() ? "关闭" : "Close"),
  zoomOut: () => (zh() ? "缩小" : "Zoom out"),
  zoomIn: () => (zh() ? "放大" : "Zoom in"),
  reset: () => (zh() ? "重置到 100%" : "Reset to 100%"),
  diagram: () => (zh() ? "图示" : "Diagram"),
  source: () => (zh() ? "源码" : "Source"),
  copySource: () => (zh() ? "复制 Mermaid 源码" : "Copy Mermaid source"),
  copied: () => (zh() ? "已复制" : "Copied"),
  copyFailed: () => (zh() ? "复制失败" : "Copy failed"),
  copyImage: () => (zh() ? "复制图片（PNG）" : "Copy image (PNG)"),
  imageCopied: () => (zh() ? "图片已复制" : "Image copied"),
  imageCopyFailed: () => (zh() ? "复制图片失败" : "Copy image failed"),
  downloadSvg: () => (zh() ? "下载 SVG" : "Download SVG"),
  downloadPng: () => (zh() ? "下载 PNG" : "Download PNG"),
  exportFailed: () => (zh() ? "导出失败" : "Export failed"),
  exportGroup: () => (zh() ? "导出图示" : "Export diagram"),
  unavailable: () => (zh() ? "这份插图没有可用的源码。" : "No diagram source is available for this view."),
  failed: () => (zh() ? "图示渲染失败" : "Diagram failed to render"),
  failedHint: () => (zh() ? "源码仍然完整，可以直接查看或复制。" : "The source below is intact — you can read or copy it."),
  retry: () => (zh() ? "重新渲染" : "Retry render"),
  showSource: () => (zh() ? "查看源码" : "View source"),
  rendering: () => (zh() ? "正在渲染…" : "Rendering…"),
};

const dialogEl = ref<HTMLElement | null>(null);
const stageEl = ref<HTMLElement | null>(null);
const transform = ref("translate(0px, 0px) scale(1)");
const zoomPercent = ref(100);
const panZoom = createPanZoom();

const markup = ref(props.svg.includes("<svg") ? props.svg : "");
const sourceText = ref("");
const mode = ref<"diagram" | "source">("diagram");
const rendering = ref(false);
const renderError = ref(false);
const copied = ref(false);
const copyFailed = ref(false);
const exportFeedback = ref<"idle" | "image-copied" | "image-copy-failed" | "download-failed">("idle");
const exportBusy = ref(false);
let exportEpoch = 0;

let disposed = false;
let renderEpoch = 0;
let copyTimer: ReturnType<typeof setTimeout> | null = null;
let exportTimer: ReturnType<typeof setTimeout> | null = null;

function apply(): void {
  transform.value = panZoom.toTransform();
  zoomPercent.value = Math.round(panZoom.state.scale * 100);
}

const hasDiagram = computed(() => Boolean(markup.value) && !renderError.value);
const statusLabel = computed(() => {
  if (exportFeedback.value === "image-copied") return copy.imageCopied();
  if (exportFeedback.value === "image-copy-failed") return copy.imageCopyFailed();
  if (exportFeedback.value === "download-failed") return copy.exportFailed();
  if (copyFailed.value) return copy.copyFailed();
  if (copied.value) return copy.copied();
  return "";
});
const statusError = computed(() =>
  exportFeedback.value === "image-copy-failed" || exportFeedback.value === "download-failed" || copyFailed.value,
);

function currentSvg(): SVGSVGElement | null {
  return dialogEl.value?.querySelector<SVGSVGElement>(".mv-content svg") ?? null;
}

useModalA11y(dialogEl, () => emit("close"));

let detach: (() => void) | null = null;

/** Theme-independent signature of a rendered diagram: mermaid keeps the role and the
 *  label text stable, while a theme change only rewrites colours (style/fill/stroke).
 *  That lets the source survive a re-render even when the exact markup has moved on. */
function svgSignature(svg: Element | null): string {
  if (!svg) return "";
  const role = svg.getAttribute("aria-roledescription") ?? "";
  const viewBox = svg.getAttribute("viewBox") ?? "";
  const text = (svg.textContent ?? "").replace(/\s+/g, " ").trim();
  return `${role}|${viewBox}|${text}`;
}

/** Recover the diagram source from the message block this SVG was expanded from: the host
 *  hands over markup only, and `pre.mermaid-block[data-mermaid]` keeps the exact source.
 *  Match on the exact markup first, then on the theme-independent signature so a theme
 *  switch (which re-renders the block) does not orphan the viewer from its source. */
function recoverSource(): string {
  if (props.source) return props.source;
  if (!props.svg) return "";
  const wanted = svgSignature(new DOMParser().parseFromString(props.svg, "text/html").querySelector("svg"));
  let signatureMatch = "";
  for (const block of Array.from(document.querySelectorAll<HTMLElement>("pre.mermaid-block[data-mermaid]"))) {
    const svg = block.querySelector("svg");
    if (svg && svg.outerHTML === props.svg) return decodeMermaidSource(block.getAttribute("data-mermaid") ?? "");
    if (!signatureMatch && wanted && svgSignature(svg) === wanted) {
      signatureMatch = decodeMermaidSource(block.getAttribute("data-mermaid") ?? "");
    }
  }
  return signatureMatch;
}

/** Size the svg to its intrinsic box and fit it inside the stage; false when nothing is measurable. */
function fitStage(): boolean {
  const stage = stageEl.value;
  const svg = stage?.querySelector("svg");
  if (!stage || !svg) return false;
  const size = readSvgIntrinsicSize(svg);
  if (!size) return false;
  svg.style.maxWidth = "none";
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  const rect = stage.getBoundingClientRect();
  const fit = computeFit(rect.width, rect.height, size.width, size.height, { align: "center" });
  if (!fit) return false;
  panZoom.setHome(fit.scale, fit.x, fit.y);
  apply();
  return true;
}

/** Render from source when the host had no markup to hand over (failed/empty svg). The
 *  probe lives inside the overlay so mermaid's label-contrast pass can read live styles;
 *  it is always removed, and every await re-checks epoch + disposed so a stale render
 *  never overwrites newer content. */
async function renderFromSource(): Promise<void> {
  const host = dialogEl.value;
  const source = sourceText.value;
  renderError.value = false;
  if (!host || !source) {
    renderError.value = true;
    return;
  }
  const current = ++renderEpoch;
  rendering.value = true;
  // hydrateMermaidBlocks only matches blocks BELOW its root, so the probe needs a wrapper.
  const holder = document.createElement("div");
  const probe = document.createElement("pre");
  probe.className = "mermaid-block mv-probe";
  probe.setAttribute("data-mermaid", encodeMermaidSource(source));
  // A hand-built node gets no Vue scope id, so scoped CSS can never hide it: inline the
  // hiding styles, otherwise the probe's rendered copy flashes over the overlay.
  probe.style.cssText = "position:fixed;left:-10000px;top:0;width:60rem;visibility:hidden;pointer-events:none;";
  holder.appendChild(probe);
  // The document root, not the overlay: mermaid's label-contrast pass needs live computed
  // styles, and the overlay's children are Vue-managed — a bare DOM node appended there
  // is dropped on the next re-render (which the render itself causes).
  document.body.appendChild(holder);
  try {
    await hydrateMermaidBlocks(holder, useThemeStore().mode, () => disposed || current !== renderEpoch);
    if (disposed || current !== renderEpoch) return;
    const svg = probe.querySelector("svg");
    if (!svg) {
      renderError.value = true;
      return;
    }
    markup.value = svg.outerHTML;
    exportEpoch += 1;
    clearExportFeedback();
    await nextTick();
    if (disposed || current !== renderEpoch) return;
    fitStage();
  } finally {
    holder.remove();
    if (current === renderEpoch) rendering.value = false;
  }
}

function adoptMarkup(next: string): void {
  const epoch = ++renderEpoch;
  exportEpoch += 1;
  clearExportFeedback();
  renderError.value = false;
  markup.value = next.includes("<svg") ? next : "";
  if (!markup.value) {
    void renderFromSource();
    return;
  }
  void nextTick(() => {
    if (disposed || epoch !== renderEpoch) return;
    fitStage();
  });
}

onMounted(() => {
  document.addEventListener("keydown", onViewerKeydown);
  sourceText.value = recoverSource();
  const stage = stageEl.value;
  if (stage) detach = attachPanZoomGestures(stage, panZoom, apply, { oneFingerTouchPan: true });
  // Open on a fitted, centered view (scaled down to fit the stage, never up) rather than at
  // native size in the corner. Reset jumps to 100%, so fitting is only the first impression.
  if (markup.value) fitStage();
  else void renderFromSource();
  if (!sourceText.value && !markup.value) renderError.value = true;
});

onBeforeUnmount(() => {
  disposed = true;
  renderEpoch += 1;
  exportEpoch += 1;
  document.removeEventListener("keydown", onViewerKeydown);
  detach?.();
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
  if (exportTimer) clearTimeout(exportTimer);
  exportTimer = null;
});

watch(() => props.svg, (next) => adoptMarkup(next));
watch(() => props.source, (next) => {
  const value = next ?? recoverSource();
  if (value === sourceText.value) return;
  sourceText.value = value;
  if (!markup.value) void renderFromSource();
});

function zoomButton(factor: number): void {
  const rect = stageEl.value?.getBoundingClientRect() ?? { width: 0, height: 0 };
  zoomToRectCenter(panZoom, rect, factor);
  apply();
}

/** "Reset" is an explicit 100% view (native size, centered), not the fitted first impression —
 *  the percentage readout is therefore absolute, never relative to the fit. */
function resetToHundred(): void {
  const stage = stageEl.value;
  const svg = stage?.querySelector("svg");
  const size = svg ? readSvgIntrinsicSize(svg) : null;
  const rect = stage?.getBoundingClientRect();
  if (!stage || !rect || !size) {
    panZoom.reset();
    apply();
    return;
  }
  panZoom.state.scale = 1;
  panZoom.state.x = (rect.width - size.width) / 2;
  panZoom.state.y = (rect.height - size.height) / 2;
  apply();
}

function retryRender(): void {
  sourceText.value = sourceText.value || recoverSource();
  mode.value = "diagram";
  void renderFromSource();
}

function showSourceMode(): void {
  mode.value = "source";
}

function clearCopyFeedback(): void {
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
  copied.value = false;
  copyFailed.value = false;
}

function clearExportFeedback(): void {
  if (exportTimer) clearTimeout(exportTimer);
  exportTimer = null;
  exportFeedback.value = "idle";
}

function setExportFeedback(next: Exclude<typeof exportFeedback.value, "idle">): void {
  if (disposed) return;
  clearExportFeedback();
  exportFeedback.value = next;
  exportTimer = setTimeout(() => {
    exportTimer = null;
    exportFeedback.value = "idle";
  }, 1600);
}

function copyWithFallback(text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  let area: HTMLTextAreaElement | null = null;
  let ok = false;
  try {
    area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    area?.remove();
    dialogEl.value?.focus();
  }
  return ok;
}

async function copySource(): Promise<void> {
  const text = sourceText.value;
  if (!text) return;
  clearExportFeedback();
  let ok = false;
  const clipboard = navigator.clipboard;
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text);
      ok = true;
    } catch {
      ok = copyWithFallback(text);
    }
  } else {
    ok = copyWithFallback(text);
  }
  // The await above can outlive the viewer; changing state or arming a timer then would leave
  // an orphan feedback state on a component that no longer exists.
  if (disposed) return;
  copied.value = ok;
  copyFailed.value = !ok;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(clearCopyFeedback, 1600);
}

async function copyImage(): Promise<void> {
  const svg = currentSvg();
  if (!svg || exportBusy.value) return;
  clearCopyFeedback();
  clearExportFeedback();
  const epoch = exportEpoch;
  exportBusy.value = true;
  try {
    const blob = await svgToPngBlob(svg, {
      background: resolveExportBackground(dialogEl.value),
      scale: 2,
    });
    if (disposed || epoch !== exportEpoch) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error("clipboard image writing is unavailable");
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    if (disposed || epoch !== exportEpoch) return;
    setExportFeedback("image-copied");
  } catch {
    if (!disposed && epoch === exportEpoch) setExportFeedback("image-copy-failed");
  } finally {
    if (!disposed) exportBusy.value = false;
  }
}

async function downloadSvg(): Promise<void> {
  const svg = currentSvg();
  if (!svg || exportBusy.value) return;
  clearCopyFeedback();
  clearExportFeedback();
  const epoch = exportEpoch;
  exportBusy.value = true;
  try {
    const markup = serializeMermaidSvg(svg);
    if (disposed || epoch !== exportEpoch) return;
    downloadBlob(new Blob([markup], { type: "image/svg+xml" }), svgFileName(sourceText.value));
  } catch {
    if (!disposed && epoch === exportEpoch) setExportFeedback("download-failed");
  } finally {
    if (!disposed) exportBusy.value = false;
  }
}

async function downloadPng(): Promise<void> {
  const svg = currentSvg();
  if (!svg || exportBusy.value) return;
  clearCopyFeedback();
  clearExportFeedback();
  const epoch = exportEpoch;
  exportBusy.value = true;
  try {
    const blob = await svgToPngBlob(svg, {
      background: resolveExportBackground(dialogEl.value),
      scale: 2,
    });
    if (disposed || epoch !== exportEpoch) return;
    downloadBlob(blob, pngFileName(sourceText.value));
  } catch {
    if (!disposed && epoch === exportEpoch) setExportFeedback("download-failed");
  } finally {
    if (!disposed) exportBusy.value = false;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const active = document.activeElement;
  return [target, active].some((candidate) =>
    candidate instanceof Element
    && Boolean(candidate.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), .cm-editor, .xterm")),
  );
}

function ownsTopLayer(): boolean {
  const top = modalLayers.value[modalLayers.value.length - 1];
  return !top || top.id === "mermaid-viewer";
}

function onViewerKeydown(event: KeyboardEvent): void {
  if (mode.value !== "diagram" || event.defaultPrevented || event.isComposing) return;
  if (event.metaKey || event.ctrlKey || event.altKey || !ownsTopLayer() || isTypingTarget(event.target)) return;
  let handled = false;
  if (event.key === "+" || event.key === "=") {
    zoomButton(ZOOM_IN_FACTOR);
    handled = true;
  } else if (event.key === "-" || event.key === "_") {
    zoomButton(ZOOM_OUT_FACTOR);
    handled = true;
  } else if (event.key === "0") {
    resetToHundred();
    handled = true;
  }
  if (handled) event.preventDefault();
}

// Background (not the diagram) click closes — but a drag-to-pan that starts and ends on the empty
// stage also synthesizes a click, so ignore it if the pointer moved beyond a small threshold.
let downX = 0;
let downY = 0;
function onStagePointerDown(e: PointerEvent): void {
  downX = e.clientX;
  downY = e.clientY;
}
function onStageClick(e: MouseEvent): void {
  if (e.target !== stageEl.value) return; // clicked the diagram, not the backdrop
  if (Math.abs(e.clientX - downX) > 4 || Math.abs(e.clientY - downY) > 4) return; // was a drag
  navigateBack();
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="dialogEl"
      class="mermaid-viewer"
      data-test="mermaid-viewer"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      :aria-label="copy.viewer()"
    >
      <div ref="stageEl" class="mv-stage" :class="{ 'is-source': mode === 'source' }" @pointerdown="onStagePointerDown" @click="onStageClick">
        <!-- eslint-disable-next-line vue/no-v-html -- SVG already DOMPurify-sanitized by render-mermaid -->
        <div v-show="mode === 'diagram' && markup" class="mv-content" data-test="mermaid-viewer-diagram" :style="{ transform }" v-html="markup" />
        <div v-if="rendering" class="mv-note" data-test="mermaid-viewer-rendering">
          <LoaderCircle :size="16" class="mv-spin" />{{ copy.rendering() }}
        </div>
        <div v-else-if="mode === 'diagram' && renderError" class="mv-error" data-test="mermaid-viewer-error" role="alert">
          <TriangleAlert :size="18" class="mv-error-icon" />
          <strong>{{ copy.failed() }}</strong>
          <span class="mv-error-hint">{{ sourceText ? copy.failedHint() : copy.unavailable() }}</span>
          <div class="mv-error-actions">
            <button v-if="sourceText" type="button" class="mv-action" data-test="mermaid-viewer-retry" @click="retryRender">{{ copy.retry() }}</button>
            <button v-if="sourceText" type="button" class="mv-action" data-test="mermaid-viewer-error-source" @click="showSourceMode">{{ copy.showSource() }}</button>
          </div>
        </div>
      </div>

      <div class="mv-toolbar" data-test="mermaid-viewer-toolbar">
        <div class="mv-modes" role="group" :aria-label="copy.diagram()" data-test="mermaid-viewer-modes">
          <button
            type="button"
            class="mv-mode"
            :class="{ 'is-active': mode === 'diagram' }"
            :aria-pressed="mode === 'diagram'"
            data-test="mermaid-viewer-mode-diagram"
            @click="mode = 'diagram'"
          >{{ copy.diagram() }}</button>
          <button
            type="button"
            class="mv-mode"
            :class="{ 'is-active': mode === 'source' }"
            :aria-pressed="mode === 'source'"
            data-test="mermaid-viewer-mode-source"
            @click="mode = 'source'"
          >{{ copy.source() }}</button>
        </div>
        <div v-if="mode === 'diagram'" class="mv-zoom" role="group" :aria-label="copy.reset()">
          <button type="button" class="mv-control" data-test="mermaid-viewer-zoom-out" :aria-label="copy.zoomOut()" :title="copy.zoomOut()" @click="zoomButton(ZOOM_OUT_FACTOR)"><ZoomOut :size="16" /></button>
          <span class="mv-percent" data-test="mermaid-viewer-zoom-level" aria-live="polite">{{ zoomPercent }}%</span>
          <button type="button" class="mv-control" data-test="mermaid-viewer-zoom-in" :aria-label="copy.zoomIn()" :title="copy.zoomIn()" @click="zoomButton(ZOOM_IN_FACTOR)"><ZoomIn :size="16" /></button>
          <button type="button" class="mv-control" data-test="mermaid-viewer-reset" :aria-label="copy.reset()" :title="copy.reset()" @click="resetToHundred"><RotateCcw :size="16" /></button>
        </div>
        <div v-if="mode === 'diagram' && hasDiagram" class="mv-export" role="group" :aria-label="copy.exportGroup()" data-test="mermaid-viewer-export">
          <button
            type="button"
            class="mv-control"
            data-test="mermaid-viewer-copy-image"
            :disabled="exportBusy"
            :aria-label="copy.copyImage()"
            :title="copy.copyImage()"
            @click="copyImage"
          ><Check v-if="exportFeedback === 'image-copied'" :size="16" /><ClipboardCopy v-else :size="16" /></button>
          <button
            type="button"
            class="mv-control"
            data-test="mermaid-viewer-download-svg"
            :disabled="exportBusy"
            :aria-label="copy.downloadSvg()"
            :title="copy.downloadSvg()"
            @click="downloadSvg"
          ><Download :size="16" /></button>
          <button
            type="button"
            class="mv-control"
            data-test="mermaid-viewer-download-png"
            :disabled="exportBusy"
            :aria-label="copy.downloadPng()"
            :title="copy.downloadPng()"
            @click="downloadPng"
          ><FileImage :size="16" /></button>
        </div>
        <div class="mv-actions">
          <span v-if="statusLabel" class="mv-copy-state" :class="{ 'is-error': statusError }" role="status" data-test="mermaid-viewer-copy-state">{{ statusLabel }}</span>
          <button
            type="button"
            class="mv-control"
            data-test="mermaid-viewer-copy"
            :disabled="!sourceText"
            :aria-label="copy.copySource()"
            :title="copy.copySource()"
            @click="copySource"
          ><Check v-if="copied" :size="16" /><Copy v-else :size="16" /></button>
          <button type="button" class="mv-control" data-test="mermaid-viewer-close" :aria-label="copy.close()" :title="copy.close()" @click="navigateBack"><X :size="16" /></button>
        </div>
      </div>

      <pre v-show="mode === 'source'" class="mv-source" data-test="mermaid-viewer-source"><code>{{ sourceText || copy.unavailable() }}</code></pre>
    </div>
  </Teleport>
</template>

<style scoped>
.mermaid-viewer {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  backdrop-filter: blur(2px);
}
.mv-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  cursor: grab;
  touch-action: none;
}
.mv-stage:active {
  cursor: grabbing;
}
.mv-stage.is-source {
  /* The source listing owns its own scrolling surface above the stage. */
  cursor: default;
}
.mv-content {
  transform-origin: 0 0;
  width: max-content;
}
.mv-content :deep(svg) {
  display: block;
}
.mv-note {
  position: absolute;
  inset: auto 0 50% 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.mv-spin {
  animation: mv-spin 1s linear infinite;
}
@keyframes mv-spin {
  to { transform: rotate(360deg); }
}
.mv-error {
  position: absolute;
  inset: 0;
  display: grid;
  align-content: center;
  justify-items: center;
  gap: 0.5rem;
  padding: 1.5rem;
  text-align: center;
}
.mv-error-icon {
  color: var(--danger);
}
.mv-error strong {
  color: var(--fg);
  font-size: 0.9375rem;
}
.mv-error-hint {
  max-width: 24rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}
.mv-error-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.5rem;
  margin-top: 0.25rem;
}
.mv-action {
  min-height: 2.25rem;
  padding: 0 0.875rem;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  color: var(--fg);
  font-size: 0.8125rem;
  cursor: pointer;
}
.mv-action:hover {
  border-color: var(--fg-muted);
}
.mv-toolbar {
  position: absolute;
  top: calc(0.5rem + env(safe-area-inset-top));
  left: 0.5rem;
  right: 0.5rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  pointer-events: none;
}
.mv-toolbar > * {
  pointer-events: auto;
}
.mv-modes,
.mv-zoom,
.mv-export,
.mv-actions {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 0.125rem;
  padding: 0.125rem;
  border-radius: 0.625rem;
  background: var(--surface);
  box-shadow: 0 0 0 1px var(--border), 0 0.25rem 0.75rem color-mix(in srgb, var(--bg) 45%, transparent);
}
.mv-actions {
  gap: 0.25rem;
  margin-left: auto;
}
.mv-export {
  gap: 0.125rem;
  margin-left: auto;
}
.mv-export ~ .mv-actions {
  margin-left: 0.125rem;
}
.mv-mode {
  min-height: 1.75rem;
  padding: 0 0.625rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-base) var(--ease), color var(--dur-base) var(--ease);
}
.mv-mode.is-active {
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  color: var(--fg);
}
.mv-mode:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.mv-control {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  border: none;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  cursor: pointer;
  transition: background-color var(--dur-base) var(--ease);
}
.mv-control:hover:enabled {
  background: var(--fill-hover);
}
.mv-control:disabled {
  opacity: 0.4;
  cursor: default;
}
.mv-control:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.mv-percent {
  min-width: 2.75rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.mv-copy-state {
  padding: 0 0.375rem;
  color: var(--accent);
  font-size: 0.6875rem;
  white-space: nowrap;
}
.mv-copy-state.is-error {
  color: var(--danger);
}
.mv-source {
  position: absolute;
  top: calc(3.5rem + env(safe-area-inset-top));
  left: 0.75rem;
  right: 0.75rem;
  bottom: 0.75rem;
  margin: 0;
  overflow: auto;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface);
  color: var(--fg);
  font: 500 0.75rem/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  white-space: pre;
}
.mv-source code {
  background: transparent;
  padding: 0;
  color: inherit;
  font: inherit;
}
@media (max-width: 720px) {
  .mv-source {
    top: calc(6.25rem + env(safe-area-inset-top));
    left: 0.5rem;
    right: 0.5rem;
    bottom: 0.5rem;
  }
}
@media (pointer: coarse) {
  .mv-control {
    width: 2.75rem;
    height: 2.75rem;
  }
  .mv-mode,
  .mv-action {
    min-height: 2.75rem;
  }
  .mv-mode {
    padding: 0 0.875rem;
  }
}
@media (max-width: 520px) {
  .mv-toolbar {
    gap: 0.25rem;
  }
  .mv-export,
  .mv-actions {
    max-width: 100%;
  }
  .mv-export {
    margin-left: 0;
  }
  .mv-actions {
    justify-content: flex-end;
    margin-left: auto;
  }
  .mv-export ~ .mv-actions {
    margin-left: auto;
  }
  .mv-copy-state {
    max-width: 7rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}
@media (max-width: 360px) {
  .mv-mode {
    padding: 0 0.5rem;
  }
  .mv-percent {
    min-width: 2rem;
  }
  .mv-copy-state:not(.is-error) {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mv-spin { animation: none; }
  .mv-mode, .mv-control { transition: none; }
}
</style>
