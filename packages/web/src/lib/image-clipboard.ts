export interface CopyImageAsPngOptions {
  src: string;
  /** Already-loaded element for the same src, used to (re-)encode PNG. */
  image?: HTMLImageElement | null;
  /** Checked before the clipboard write so a stale copy never lands. */
  isCurrent?: () => boolean;
}

function canvasToPngBlob(source: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = source.naturalWidth;
  canvas.height = source.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas 2d context is unavailable");
  // Throws for cross-origin-tainted sources when exported; surfaced honestly.
  context.drawImage(source, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("canvas PNG export returned no blob"));
    }, "image/png");
  });
}

function imageIsReady(image: HTMLImageElement | null | undefined): image is HTMLImageElement {
  return Boolean(image && image.complete && image.naturalWidth > 0 && image.naturalHeight > 0);
}

async function decodeBlobImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("image decode failed"));
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function fetchAsPng(src: string, image: HTMLImageElement | null | undefined): Promise<Blob | null> {
  let blob: Blob;
  try {
    const response = await fetch(src, { credentials: "same-origin" });
    if (!response.ok) return null;
    blob = await response.blob();
  } catch {
    return null;
  }
  if (blob.type === "image/png") return blob;
  if (blob.type && !blob.type.startsWith("image/")) return null;
  // Non-PNG raster (jpeg/webp/gif/...): re-encode through a canvas.
  if (imageIsReady(image)) return canvasToPngBlob(image);
  const decoded = await decodeBlobImage(blob);
  return canvasToPngBlob(decoded);
}

/**
 * Copy an image to the clipboard as PNG. Resolves only after the clipboard
 * write succeeds; every failure (unsupported API, network, decode, tainted
 * canvas, rejected write, superseded copy) rejects instead of pretending.
 */
export async function copyImageAsPng(options: CopyImageAsPngOptions): Promise<void> {
  if (
    typeof navigator === "undefined"
    || !navigator.clipboard?.write
    || typeof ClipboardItem === "undefined"
  ) {
    throw new Error("clipboard image writing is unavailable");
  }
  const { src, image, isCurrent } = options;
  let pngBlob: Blob | null = null;
  if (src) pngBlob = await fetchAsPng(src, image);
  if (!pngBlob && imageIsReady(image)) {
    pngBlob = await canvasToPngBlob(image);
  }
  if (!pngBlob) throw new Error("image could not be encoded as PNG");
  if (isCurrent && !isCurrent()) throw new Error("copy superseded");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
}
