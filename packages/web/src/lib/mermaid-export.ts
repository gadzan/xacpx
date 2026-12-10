// Export a rendered mermaid diagram as a standalone SVG or a PNG the user can paste anywhere.
//
// The canvas is NOT tainted: render-mermaid forces `htmlLabels:false`, so there is no
// <foreignObject>, and a sanitized mermaid SVG carries no external references — every glyph is a
// native <text> and every colour is inline or in the svg's own <style>. That is what makes
// drawImage + toBlob legal here.

import { utf8ToBase64 } from "./mermaid-source";
import { readSvgIntrinsicSize } from "./svg-size";

const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_SCALE = 2;
const EXPORT_TIMEOUT_MS = 15_000;

export interface SvgExportOptions {
  /** Opaque surface filled behind the diagram so it reads on any host. */
  background?: string;
  scale?: number;
}

/** Wrap serialized SVG markup as a `data:` URL an `<Image>` can load. `Image` rejects markup
 *  without an `xmlns`, and `btoa` throws on CJK labels, so the bytes go through the shared
 *  UTF-8 encoder. */
export function buildSvgDataUrl(svgMarkup: string): string {
  let markup = svgMarkup.trim();
  const open = /^<svg\b([^>]*)>/i.exec(markup);
  if (open && !/\bxmlns\s*=/i.test(open[1])) {
    markup = `<svg xmlns="${SVG_NS}"${open[1]}>${markup.slice(open[0].length)}`;
  }
  return `data:image/svg+xml;base64,${utf8ToBase64(markup)}`;
}

/** A filename for an exported diagram, derived from the source so several downloads in one
 *  conversation stay distinguishable. Falls back to a plain `diagram.<ext>` when the seed has
 *  nothing ASCII-sluggable in it (e.g. a CJK-only first line). */
export function pngFileName(seedText: string): string {
  const firstLine = (seedText ?? "").split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
  const slug = firstLine
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug === "" ? "diagram.png" : `diagram-${slug}.png`;
}

export function svgFileName(seedText: string): string {
  return pngFileName(seedText).replace(/\.[^.]*$/, ".svg");
}

function parseRgba(value: string): [number, number, number, number] | null {
  const match = /rgba?\(([^)]+)\)/i.exec(value);
  if (!match) return null;
  const parts = match[1].split(",").map((part) => parseFloat(part.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) return null;
  const alpha = parts.length >= 4 ? parts[3] : 1;
  if (!Number.isFinite(alpha) || alpha <= 0) return null;
  return [parts[0], parts[1], parts[2], Math.min(1, alpha)];
}

function blend(top: [number, number, number, number], bottom: [number, number, number]): [number, number, number] {
  const alpha = top[3];
  return [
    Math.round(top[0] * alpha + bottom[0] * (1 - alpha)),
    Math.round(top[1] * alpha + bottom[1] * (1 - alpha)),
    Math.round(top[2] * alpha + bottom[2] * (1 - alpha)),
  ];
}

function themeBaseColor(): [number, number, number] {
  if (typeof document === "undefined" || typeof window === "undefined") return [255, 255, 255];
  const root = document.documentElement;
  const triplet = window.getComputedStyle(root).getPropertyValue("--c-bg").trim();
  const channels = triplet.split(/\s+/).map(Number);
  if (channels.length === 3 && channels.every((channel) => Number.isFinite(channel))) {
    return [channels[0], channels[1], channels[2]];
  }
  const body = parseRgba(window.getComputedStyle(document.body).backgroundColor);
  if (body && body[3] >= 1) return [body[0], body[1], body[2]];
  return root.classList.contains("dark") ? [14, 15, 18] : [247, 248, 250];
}

/** Resolve the actual surface colour behind `el` instead of relying on a hard-coded white.
 *  Semi-transparent chrome (the viewer backdrop, glass surfaces) is composited over the current
 *  theme canvas so a downloaded PNG stays readable in light and dark themes. */
export function resolveExportBackground(el?: Element | null): string {
  if (typeof document === "undefined" || typeof window === "undefined") return "#ffffff";
  const base = themeBaseColor();
  const layers: Array<[number, number, number, number]> = [];
  let node: Element | null = el ?? document.body;
  while (node) {
    const color = parseRgba(window.getComputedStyle(node).backgroundColor);
    if (color) layers.push(color);
    node = node.parentElement;
  }
  let result = base;
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    result = blend(layers[index]!, result);
  }
  return `rgb(${result[0]}, ${result[1]}, ${result[2]})`;
}

function parseSvgAttributeSize(svgEl: SVGSVGElement): { width: number; height: number } | null {
  const width = Number.parseFloat(svgEl.getAttribute("width") ?? "");
  const height = Number.parseFloat(svgEl.getAttribute("height") ?? "");
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? { width, height }
    : null;
}

/** Prefer the live viewBox/intrinsic box; a detached fixture in jsdom has neither, so its
 *  explicit width/height attributes are the only honest size left. */
function resolveSvgSize(svgEl: SVGSVGElement): { width: number; height: number } | null {
  return readSvgIntrinsicSize(svgEl) ?? parseSvgAttributeSize(svgEl);
}

/** Serialize a clone of the live SVG with explicit intrinsic width/height, a namespace Image can
 *  load, and an optional theme-coloured backdrop rect. The source SVG and its DOM are untouched. */
export function serializeMermaidSvg(svgEl: SVGSVGElement, options: { background?: string } = {}): string {
  const size = resolveSvgSize(svgEl);
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", SVG_NS);
  clone.style.maxWidth = "none";
  clone.style.transform = "none";
  if (size) {
    clone.setAttribute("width", String(size.width));
    clone.setAttribute("height", String(size.height));
    clone.style.width = "";
    clone.style.height = "";
  }

  const background = options.background?.trim();
  if (background) {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("x", "0");
    rect.setAttribute("y", "0");
    rect.setAttribute("width", size ? String(size.width) : "100%");
    rect.setAttribute("height", size ? String(size.height) : "100%");
    rect.setAttribute("fill", background);
    rect.setAttribute("pointer-events", "none");
    clone.insertBefore(rect, clone.firstChild);
  }

  return new XMLSerializer().serializeToString(clone);
}

/** Load an SVG data URL with a bounded wait: a broken/missing image must reject instead of
 *  leaving the export button spinning forever. */
function loadSvgImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    let settled = false;
    let timer: number | null = null;
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) window.clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      if (error) reject(error);
      else resolve(image);
    };
    timer = window.setTimeout(() => finish(new Error("svg image load timed out")), EXPORT_TIMEOUT_MS);
    image.onload = () => finish();
    image.onerror = () => finish(new Error("svg image load failed"));
    image.src = dataUrl;
  });
}

/** Rasterize a live SVG to a 2x PNG Blob, with the current theme surface filled behind it. */
export async function svgToPngBlob(svgEl: SVGSVGElement, options: SvgExportOptions = {}): Promise<Blob> {
  const size = resolveSvgSize(svgEl);
  if (!size) throw new Error("svg has no usable size");
  const scale = options.scale ?? DEFAULT_SCALE;
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("invalid export scale");
  const background = options.background?.trim() || resolveExportBackground(svgEl);
  const markup = serializeMermaidSvg(svgEl);

  const image = await loadSvgImage(buildSvgDataUrl(markup));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(size.width * scale));
  canvas.height = Math.max(1, Math.round(size.height * scale));
  if (canvas.width <= 0 || canvas.height <= 0) throw new Error("canvas has no usable size");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const blob = await new Promise<Blob | null>((resolve, reject) => {
    let settled = false;
    let timer: number | null = null;
    const finish = (value: Blob | null, error?: Error): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) window.clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    timer = window.setTimeout(() => finish(null, new Error("png encode timed out")), EXPORT_TIMEOUT_MS);
    try {
      canvas.toBlob((value) => finish(value), "image/png");
    } catch (error) {
      finish(null, error instanceof Error ? error : new Error("png encode failed"));
    }
  });
  if (!blob) throw new Error("png encode failed");
  return blob;
}

/** Trigger a browser download and always release the temporary anchor and object URL. */
export function downloadBlob(blob: Blob, filename: string): void {
  let url = "";
  let anchor: HTMLAnchorElement | null = null;
  try {
    url = URL.createObjectURL(blob);
    anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor?.remove();
    if (url) URL.revokeObjectURL(url);
  }
}

/** Backward-compatible thin wrapper used by the inline mermaid controls. */
export async function downloadSvgAsPng(
  svgEl: SVGSVGElement,
  opts: { background: string; scale?: number; fileName?: string },
): Promise<void> {
  try {
    const blob = await svgToPngBlob(svgEl, { background: opts.background, scale: opts.scale });
    downloadBlob(blob, opts.fileName ?? "diagram.png");
  } catch {
    // Export is a convenience; a failed inline download must not surface as an unhandled rejection.
  }
}
