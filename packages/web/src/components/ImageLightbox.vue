<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Expand,
  FileWarning,
  LoaderCircle,
  Minus,
  Plus,
  Shrink,
  X,
} from "lucide-vue-next";
import { closeLightbox, stepLightbox, useImageLightbox } from "../lib/use-image-lightbox";
import { copyImageAsPng } from "../lib/image-clipboard";
import { useModalA11y } from "../lib/use-modal-a11y";
import { navigateBack } from "../lib/mobile-back";
import { useIsMobile } from "../lib/use-dropdown";

const { t, locale } = useI18n();
const { current, counter, hasPrev, hasNext } = useImageLightbox();
const isMobile = useIsMobile();

const dialogEl = ref<HTMLElement | null>(null);
const imageEl = ref<HTMLImageElement | null>(null);
useModalA11y(dialogEl, closeLightbox);

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.2;
const DOUBLE_CLICK_SCALE = 2;
const MOBILE_DOUBLE_CLICK_SCALE = 2.5;
const MOVE_TOLERANCE_PX = 6;
const SWIPE_THRESHOLD_PX = 48;
const DOUBLE_TAP_MS = 280;
const SINGLE_TAP_DELAY_MS = 300;

const scale = ref(1);
const panX = ref(0);
const panY = ref(0);
const dragDx = ref(0);
const originalScale = ref(1);
const imageLoading = ref(true);
const imageFailed = ref(false);
const retryKey = ref(0);
const chromeVisible = ref(true);
const copyBusy = ref(false);
const copyFeedback = ref<"" | "copied" | "failed">("");
let copyEpoch = 0;
let copyTimer: number | null = null;
let disposed = false;
const dragging = ref(false);
const wheeling = ref(false);
let lastMobileDoubleAt = 0;

const labels = computed(() => {
  const zh = locale.value.startsWith("zh");
  return {
    image: zh ? "图片" : "Image",
    loading: t("common.loading"),
    failed: zh ? "图片载入失败" : "Image could not be loaded",
    retry: t("common.retry"),
    save: zh ? "保存原图" : "Save original",
    close: t("common.close"),
    prev: t("chat.lightboxPrev"),
    next: t("chat.lightboxNext"),
    zoomOut: zh ? "缩小" : "Zoom out",
    zoomIn: zh ? "放大" : "Zoom in",
    fit: zh ? "适应窗口" : "Fit to window",
    actual: zh ? "原始大小" : "Actual size",
    zoomLevel: zh ? "缩放比例" : "Zoom level",
    copy: zh ? "复制图片" : "Copy image",
    copied: zh ? "图片已复制" : "Image copied",
    copyFailed: zh ? "复制失败" : "Copy failed",
  };
});

const src = computed(() => current.value?.src ?? "");
const title = computed(() => current.value?.alt || basename(src.value) || labels.value.image);
const downloadName = computed(() => basename(src.value) || current.value?.alt || "image");
const dialogLabel = computed(() => current.value?.alt || title.value);
const percent = computed(() => Math.max(1, Math.round(scale.value * 100)));
const imageTransform = computed(
  () => `translate3d(${panX.value + dragDx.value}px, ${panY.value}px, 0) scale(${scale.value})`,
);
const isInteracting = computed(() => dragging.value || wheeling.value);
const actualScale = computed(() => Math.max(MIN_SCALE, originalScale.value));
const isActualSize = computed(() => Math.abs(scale.value - actualScale.value) < 0.01);

function basename(value: string): string {
  if (!value || value.startsWith("data:") || value.startsWith("blob:")) return "";
  try {
    const path = new URL(value, window.location.href).pathname;
    return decodeURIComponent(path.split("/").filter(Boolean).pop() ?? "");
  } catch {
    return "";
  }
}

function clampScale(value: number): number {
  return Math.min(Math.max(value, MIN_SCALE), MAX_SCALE);
}

function stagePoint(clientX: number, clientY: number): { x: number; y: number } {
  const rect = dialogEl.value?.getBoundingClientRect();
  if (!rect) return { x: 0, y: 0 };
  return { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
}

function applyScale(nextScale: number, focalX = 0, focalY = 0): void {
  const clamped = clampScale(nextScale);
  if (clamped === MIN_SCALE) {
    scale.value = MIN_SCALE;
    panX.value = 0;
    panY.value = 0;
    dragDx.value = 0;
    return;
  }
  if (clamped === scale.value) return;
  const ratio = clamped / scale.value;
  panX.value = focalX - (focalX - panX.value) * ratio;
  panY.value = focalY - (focalY - panY.value) * ratio;
  scale.value = clamped;
}

function zoomAtPoint(factor: number, clientX?: number, clientY?: number): void {
  const point =
    clientX === undefined || clientY === undefined ? { x: 0, y: 0 } : stagePoint(clientX, clientY);
  applyScale(scale.value * factor, point.x, point.y);
}

function resetViewport(): void {
  scale.value = MIN_SCALE;
  panX.value = 0;
  panY.value = 0;
  dragDx.value = 0;
}

function toggleActualSize(): void {
  if (!isActualSize.value) {
    applyScale(actualScale.value);
    return;
  }
  resetViewport();
}

function onImageDoubleClick(event: MouseEvent): void {
  if (performance.now() - lastMobileDoubleAt < 600) return;
  if (scale.value !== MIN_SCALE) {
    resetViewport();
    return;
  }
  zoomAtPoint(isMobile.value ? MOBILE_DOUBLE_CLICK_SCALE : DOUBLE_CLICK_SCALE, event.clientX, event.clientY);
}

function onWheel(event: WheelEvent): void {
  if (isMobile.value) return;
  const pinchZoom = event.ctrlKey || event.metaKey;
  if (!pinchZoom && (event.target as HTMLElement | null)?.closest("button, a, header, [data-test='lightbox-toolbar']")) {
    return;
  }
  if (pinchZoom) event.preventDefault();
  if (!event.deltaY) return;
  event.preventDefault();
  wheeling.value = true;
  if (wheelIdleTimer) window.clearTimeout(wheelIdleTimer);
  wheelIdleTimer = window.setTimeout(() => {
    wheeling.value = false;
    wheelIdleTimer = null;
  }, 90);
  const delta = Math.max(-40, Math.min(40, event.deltaY));
  zoomAtPoint(Math.exp(-delta * 0.01), event.clientX, event.clientY);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.altKey) return;
  if (event.key === "+" || event.key === "=") {
    event.preventDefault();
    zoomAtPoint(ZOOM_STEP);
    return;
  }
  if (event.key === "-" || event.key === "_") {
    event.preventDefault();
    zoomAtPoint(1 / ZOOM_STEP);
    return;
  }
  if (event.key === "0") {
    event.preventDefault();
    resetViewport();
    return;
  }
  if (
    (event.metaKey || event.ctrlKey)
    && !event.altKey
    && !event.shiftKey
    && event.key.toLowerCase() === "c"
    && !event.isComposing
    && event.keyCode !== 229
    && !imageLoading.value
    && !imageFailed.value
    && !window.getSelection()?.toString()
  ) {
    event.preventDefault();
    void copyImage();
    return;
  }
  if (event.metaKey || event.ctrlKey) return;
  if (event.key === "ArrowLeft" && hasPrev.value) {
    event.preventDefault();
    step(-1);
    return;
  }
  if (event.key === "ArrowRight" && hasNext.value) {
    event.preventDefault();
    step(1);
  }
}

function step(delta: number): void {
  if (delta < 0 ? !hasPrev.value : !hasNext.value) return;
  stepLightbox(delta);
  resetViewport();
}

function applyLoadedImage(image: HTMLImageElement): void {
  imageLoading.value = false;
  imageFailed.value = false;
  const fittedWidth = image.clientWidth || image.getBoundingClientRect().width || image.naturalWidth;
  originalScale.value = fittedWidth > 0 ? Math.max(MIN_SCALE, image.naturalWidth / fittedWidth) : 1;
}

function syncLoadedImage(): void {
  void nextTick(() => {
    const image = imageEl.value;
    if (image && image.complete && image.naturalWidth > 0) {
      applyLoadedImage(image);
    }
  });
}

function onImageLoad(event: Event): void {
  applyLoadedImage(event.target as HTMLImageElement);
}

function onImageError(): void {
  imageLoading.value = false;
  imageFailed.value = true;
  chromeVisible.value = true;
  resetViewport();
}

function retryImage(): void {
  imageLoading.value = true;
  imageFailed.value = false;
  retryKey.value += 1;
  syncLoadedImage();
}

async function saveImage(): Promise<void> {
  const originalSrc = src.value;
  if (!originalSrc) return;
  const filename = downloadName.value;
  let downloadUrl = originalSrc;
  let objectUrl = "";

  // `<a download>` cannot rename a cross-origin resource. When CORS permits,
  // save a Blob; otherwise leave the browser its native original-URL download path.
  try {
    const response = await fetch(originalSrc);
    if (response.ok) {
      objectUrl = URL.createObjectURL(await response.blob());
      downloadUrl = objectUrl;
    }
  } catch {
    // A blocked fetch does not mean a server-authorized native download is blocked.
  }

  const anchor = document.createElement("a");
  anchor.href = downloadUrl;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.target = "_blank";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  if (objectUrl) window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000);
}

const copyFeedbackLabel = computed(() =>
  copyFeedback.value === "copied"
    ? labels.value.copied
    : copyFeedback.value === "failed"
      ? labels.value.copyFailed
      : "",
);
const copyButtonLabel = computed(() =>
  copyFeedback.value === "copied"
    ? labels.value.copied
    : copyFeedback.value === "failed"
      ? labels.value.copyFailed
      : labels.value.copy,
);

function clearCopyTimer(): void {
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
    copyTimer = null;
  }
}

function resetCopyState(): void {
  copyEpoch += 1;
  clearCopyTimer();
  copyBusy.value = false;
  copyFeedback.value = "";
}

async function copyImage(): Promise<void> {
  const targetSrc = src.value;
  if (!targetSrc || copyBusy.value || imageLoading.value || imageFailed.value) return;
  const epoch = ++copyEpoch;
  const isCurrent = () => !disposed && epoch === copyEpoch;
  copyBusy.value = true;
  copyFeedback.value = "";
  clearCopyTimer();
  try {
    await copyImageAsPng({ src: targetSrc, image: imageEl.value, isCurrent });
    if (!isCurrent()) return;
    copyFeedback.value = "copied";
  } catch {
    if (!isCurrent()) return;
    copyFeedback.value = "failed";
  } finally {
    if (isCurrent()) {
      copyBusy.value = false;
      copyTimer = window.setTimeout(() => {
        copyTimer = null;
        if (isCurrent()) copyFeedback.value = "";
      }, 1800);
    }
  }
}

function close(): void {
  navigateBack();
}

function toggleChrome(): void {
  chromeVisible.value = !chromeVisible.value;
}

// Pointer gestures. One map owns every active contact so a second finger can turn an
// in-flight swipe/pan into a pinch without losing the first finger's anchor.
interface Contact {
  x: number;
  y: number;
}

interface PinchStart {
  distance: number;
  centerX: number;
  centerY: number;
  pointX: number;
  pointY: number;
  scale: number;
  panX: number;
  panY: number;
}

interface GestureStart {
  pointerId: number;
  x: number;
  y: number;
  onImage: boolean;
  onBackdrop: boolean;
  touch: boolean;
  moved: boolean;
  hadPinch: boolean;
}

const contacts = new Map<number, Contact>();
let gesture: GestureStart | null = null;
let panStart: { pointerId: number; x: number; y: number; panX: number; panY: number } | null = null;
let swipeDelta = 0;
let swipeVertical = false;
let pinchStart: PinchStart | null = null;
let multiTouch = false;
let lastTapAt = 0;
let lastTapX = 0;
let lastTapY = 0;
let tapTimer: number | null = null;
let wheelIdleTimer: number | null = null;

function clearTapTimer(): void {
  if (tapTimer !== null) {
    window.clearTimeout(tapTimer);
    tapTimer = null;
  }
}

function scheduleChromeToggle(): void {
  clearTapTimer();
  tapTimer = window.setTimeout(() => {
    tapTimer = null;
    toggleChrome();
  }, SINGLE_TAP_DELAY_MS);
}

function beginPinch(): void {
  const points = [...contacts.values()].slice(0, 2);
  if (points.length < 2) return;
  const [a, b] = points as [Contact, Contact];
  const centerX = (a.x + b.x) / 2;
  const centerY = (a.y + b.y) / 2;
  const point = stagePoint(centerX, centerY);
  pinchStart = {
    distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
    centerX,
    centerY,
    pointX: point.x,
    pointY: point.y,
    scale: scale.value,
    panX: panX.value,
    panY: panY.value,
  };
  panStart = null;
  swipeDelta = 0;
  dragDx.value = 0;
  dragging.value = false;
}

function onPointerDown(event: PointerEvent): void {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("button, a, header, [data-test='lightbox-toolbar']")) return;
  if (lastTapAt && performance.now() - lastTapAt < DOUBLE_TAP_MS) clearTapTimer();

  contacts.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (contacts.size === 1) {
    const onImage = Boolean(target?.closest('[data-test="lightbox-image"]'));
    gesture = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      onImage,
      onBackdrop: target === event.currentTarget || !onImage,
      touch: event.pointerType === "touch",
      moved: false,
      hadPinch: false,
    };
    multiTouch = false;
    pinchStart = null;
    swipeDelta = 0;
    swipeVertical = false;
    dragDx.value = 0;
    panStart =
      scale.value > MIN_SCALE && onImage
        ? {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            panX: panX.value,
            panY: panY.value,
          }
        : null;
    if (panStart) dragging.value = true;
    return;
  }

  multiTouch = true;
  if (gesture) gesture.hadPinch = true;
  clearTapTimer();
  beginPinch();
}

function onPointerMove(event: PointerEvent): void {
  if (!contacts.has(event.pointerId)) return;
  contacts.set(event.pointerId, { x: event.clientX, y: event.clientY });

  if (contacts.size >= 2 && pinchStart) {
    const points = [...contacts.values()].slice(0, 2);
    if (points.length < 2) return;
    const [a, b] = points as [Contact, Contact];
    const centerX = (a.x + b.x) / 2;
    const centerY = (a.y + b.y) / 2;
    const distance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
    const nextScale = clampScale((pinchStart.scale * distance) / pinchStart.distance);
    const ratio = nextScale / pinchStart.scale;
    scale.value = nextScale;
    if (nextScale === MIN_SCALE) {
      panX.value = 0;
      panY.value = 0;
    } else {
      panX.value =
        pinchStart.pointX - (pinchStart.pointX - pinchStart.panX) * ratio + (centerX - pinchStart.centerX);
      panY.value =
        pinchStart.pointY - (pinchStart.pointY - pinchStart.panY) * ratio + (centerY - pinchStart.centerY);
    }
    if (gesture) gesture.moved = true;
    dragging.value = true;
    return;
  }

  if (panStart && panStart.pointerId === event.pointerId && scale.value > MIN_SCALE) {
    const dx = event.clientX - panStart.x;
    const dy = event.clientY - panStart.y;
    if (Math.hypot(dx, dy) > MOVE_TOLERANCE_PX && gesture) gesture.moved = true;
    panX.value = panStart.panX + dx;
    panY.value = panStart.panY + dy;
    return;
  }

  if (!gesture || gesture.pointerId !== event.pointerId) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  if (Math.hypot(dx, dy) > MOVE_TOLERANCE_PX) gesture.moved = true;
  if (!gesture.touch || !isMobile.value || !gesture.onImage || scale.value !== MIN_SCALE) return;
  if (Math.abs(dx) > MOVE_TOLERANCE_PX) swipeVertical = Math.abs(dy) > Math.abs(dx);
  swipeDelta = swipeVertical ? 0 : dx;
  dragDx.value = swipeDelta;
}

function endGesture(): void {
  gesture = null;
  contacts.clear();
  panStart = null;
  pinchStart = null;
  multiTouch = false;
  swipeDelta = 0;
  swipeVertical = false;
  dragDx.value = 0;
  dragging.value = false;
}

function onPointerUp(event: PointerEvent): void {
  const wasPinch = multiTouch || contacts.size > 1;
  contacts.delete(event.pointerId);

  if (contacts.size > 0) {
    pinchStart = null;
    if (gesture) gesture.hadPinch = true;
    const remaining = [...contacts.values()][0];
    if (remaining) {
      gesture = {
        pointerId: [...contacts.keys()][0] ?? event.pointerId,
        x: remaining.x,
        y: remaining.y,
        onImage: gesture?.onImage ?? false,
        onBackdrop: false,
        touch: gesture?.touch ?? false,
        moved: true,
        hadPinch: true,
      };
      panStart =
        scale.value > MIN_SCALE && gesture.onImage
          ? {
              pointerId: gesture.pointerId,
              x: remaining.x,
              y: remaining.y,
              panX: panX.value,
              panY: panY.value,
            }
          : null;
    }
    return;
  }

  const start = gesture;
  const upX = event.clientX;
  const upY = event.clientY;
  const moved = start?.moved ?? false;
  const hadPinch = start?.hadPinch || wasPinch;
  const shouldSwipe =
    Boolean(start?.onImage) &&
    isMobile.value &&
    scale.value === MIN_SCALE &&
    !hadPinch &&
    !swipeVertical &&
    Math.abs(swipeDelta) >= SWIPE_THRESHOLD_PX;

  if (shouldSwipe) {
    const direction = swipeDelta < 0 ? 1 : -1;
    dragDx.value = 0;
    endGesture();
    step(direction);
    return;
  }

  const tapped = !moved && !hadPinch && Math.abs(swipeDelta) < MOVE_TOLERANCE_PX;
  dragDx.value = 0;
  endGesture();

  if (!tapped) return;
  if (start?.onImage && isMobile.value) {
    const now = performance.now();
    const isDouble =
      lastTapAt > 0 &&
      now - lastTapAt <= DOUBLE_TAP_MS &&
      Math.hypot(upX - lastTapX, upY - lastTapY) <= 28;
    if (isDouble) {
      clearTapTimer();
      lastMobileDoubleAt = now;
      if (scale.value !== MIN_SCALE) resetViewport();
      else zoomAtPoint(MOBILE_DOUBLE_CLICK_SCALE, upX, upY);
      lastTapAt = 0;
      return;
    }
    lastTapAt = now;
    lastTapX = upX;
    lastTapY = upY;
    scheduleChromeToggle();
    return;
  }
  if (start?.onBackdrop) close();
}

function onPointerCancel(): void {
  clearTapTimer();
  endGesture();
}

watch(src, () => {
  resetCopyState();
  resetViewport();
  imageLoading.value = true;
  imageFailed.value = false;
  retryKey.value = 0;
  originalScale.value = 1;
  chromeVisible.value = true;
  clearTapTimer();
  lastTapAt = 0;
  syncLoadedImage();
});

onMounted(() => {
  syncLoadedImage();
});

onBeforeUnmount(() => {
  disposed = true;
  resetCopyState();
  clearTapTimer();
  if (wheelIdleTimer !== null) window.clearTimeout(wheelIdleTimer);
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="dialogEl"
      class="lightbox"
      :class="{ 'is-mobile': isMobile, 'is-interacting': isInteracting }"
      role="dialog"
      aria-modal="true"
      :aria-label="dialogLabel"
      tabindex="-1"
      data-test="image-lightbox"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @wheel="onWheel"
      @keydown="onKeydown"
    >
      <div class="lightbox-scrim" aria-hidden="true" />

      <div class="lightbox-stage">
        <img
          v-if="current && !imageFailed"
          ref="imageEl"
          :key="`${src}:${retryKey}`"
          class="lightbox-image"
          :class="{ 'is-loading': imageLoading }"
          :src="src"
          :alt="current.alt ?? ''"
          :style="{ transform: imageTransform }"
          draggable="false"
          data-test="lightbox-image"
          @load="onImageLoad"
          @error="onImageError"
          @dblclick.prevent.stop="onImageDoubleClick"
        />
      </div>

      <div v-if="imageLoading" class="lightbox-status" role="status" data-test="lightbox-loading">
        <LoaderCircle class="lightbox-spinner" :size="16" aria-hidden="true" />
        <span>{{ labels.loading }}</span>
      </div>
      <div v-else-if="imageFailed" class="lightbox-status lightbox-status-error" role="alert" data-test="lightbox-error">
        <FileWarning :size="18" aria-hidden="true" />
        <span>{{ labels.failed }}</span>
        <button type="button" class="lightbox-retry" data-test="lightbox-retry" @pointerdown.stop @click.stop="retryImage">
          {{ labels.retry }}
        </button>
      </div>

      <header v-if="chromeVisible" class="lightbox-header" data-test="lightbox-header" @pointerdown.stop>
        <button
          type="button"
          class="lightbox-icon lightbox-close"
          :aria-label="labels.close"
          :title="labels.close"
          data-test="lightbox-close"
          @click.stop="close"
        >
          <X :size="isMobile ? 20 : 16" aria-hidden="true" />
        </button>
        <div class="lightbox-title" :title="title" data-test="lightbox-label">{{ title }}</div>
        <div v-if="current && !imageLoading && !imageFailed" class="lightbox-header-actions">
          <button
            type="button"
            class="lightbox-icon lightbox-copy"
            :aria-label="copyButtonLabel"
            :title="copyButtonLabel"
            :disabled="copyBusy"
            data-test="lightbox-copy"
            @pointerdown.stop
            @click.stop="copyImage"
          >
            <LoaderCircle v-if="copyBusy" class="lightbox-spinner" :size="isMobile ? 20 : 16" aria-hidden="true" />
            <Check v-else-if="copyFeedback === 'copied'" :size="isMobile ? 20 : 16" aria-hidden="true" />
            <Copy v-else :size="isMobile ? 20 : 16" aria-hidden="true" />
          </button>
          <a
            class="lightbox-icon lightbox-save"
            :href="src"
            :download="downloadName"
            :aria-label="labels.save"
            :title="labels.save"
            data-test="lightbox-download"
            @click.prevent.stop="saveImage"
          >
            <Download :size="isMobile ? 20 : 16" aria-hidden="true" />
          </a>
        </div>
      </header>

      <div
        v-if="copyFeedback"
        class="lightbox-copy-status"
        :class="{ 'is-error': copyFeedback === 'failed' }"
        data-test="lightbox-copy-status"
        role="status"
        aria-live="polite"
      >{{ copyFeedbackLabel }}</div>

      <span
        v-if="isMobile && chromeVisible && counter && (hasPrev || hasNext)"
        class="lightbox-counter lightbox-counter-mobile"
        data-test="lightbox-counter"
        aria-live="polite"
      >
        {{ counter }}
      </span>

      <div
        v-if="!isMobile && !imageLoading && !imageFailed"
        class="lightbox-toolbar"
        data-test="lightbox-toolbar"
        role="toolbar"
        :aria-label="labels.zoomLevel"
      >
        <button
          type="button"
          class="lightbox-tool"
          :aria-label="labels.zoomOut"
          :title="labels.zoomOut"
          :disabled="scale <= MIN_SCALE"
          data-test="lightbox-zoom-out"
          @click="zoomAtPoint(1 / ZOOM_STEP)"
        >
          <Minus :size="16" aria-hidden="true" />
        </button>
        <span class="lightbox-percent" data-test="lightbox-zoom-value" :title="labels.zoomLevel">
          {{ percent }}%
        </span>
        <button
          type="button"
          class="lightbox-tool"
          :aria-label="labels.zoomIn"
          :title="labels.zoomIn"
          :disabled="scale >= MAX_SCALE"
          data-test="lightbox-zoom-in"
          @click="zoomAtPoint(ZOOM_STEP)"
        >
          <Plus :size="16" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="lightbox-tool"
          :aria-label="isActualSize ? labels.fit : labels.actual"
          :title="isActualSize ? labels.fit : labels.actual"
          data-test="lightbox-fit"
          @click="toggleActualSize"
        >
          <Shrink v-if="isActualSize" :size="16" aria-hidden="true" />
          <Expand v-else :size="16" aria-hidden="true" />
        </button>

        <template v-if="counter && (hasPrev || hasNext)">
          <span class="lightbox-divider" aria-hidden="true" />
          <div class="lightbox-collection">
            <button
              type="button"
              class="lightbox-tool"
              :aria-label="labels.prev"
              :title="labels.prev"
              :disabled="!hasPrev"
              data-test="lightbox-prev"
              @click="step(-1)"
            >
              <ChevronLeft :size="16" aria-hidden="true" />
            </button>
            <span class="lightbox-counter" data-test="lightbox-counter" aria-live="polite">{{ counter }}</span>
            <button
              type="button"
              class="lightbox-tool"
              :aria-label="labels.next"
              :title="labels.next"
              :disabled="!hasNext"
              data-test="lightbox-next"
              @click="step(1)"
            >
              <ChevronRight :size="16" aria-hidden="true" />
            </button>
          </div>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: rgba(12, 12, 14, 0.88);
  color: #fff;
  touch-action: none;
  user-select: none;
  -webkit-backdrop-filter: blur(3px);
  backdrop-filter: blur(3px);
}

.lightbox-scrim {
  position: absolute;
  inset: 0;
}

.lightbox-stage {
  position: absolute;
  inset: 64px 24px 104px;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.lightbox-image {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  pointer-events: auto;
  cursor: zoom-in;
  transform-origin: center center;
  transition: transform 140ms var(--ease, cubic-bezier(0.23, 1, 0.32, 1)), opacity 120ms ease;
  will-change: transform;
}

.lightbox-image.is-loading {
  opacity: 0;
}

.lightbox.is-interacting .lightbox-image {
  transition: none;
  cursor: grabbing;
}

.lightbox-header {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-height: 56px;
  padding: max(12px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) 12px
    max(16px, env(safe-area-inset-left));
  background: linear-gradient(180deg, rgba(8, 8, 10, 0.66), rgba(8, 8, 10, 0));
  pointer-events: none;
}

.lightbox-title {
  order: 1;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: rgba(255, 255, 255, 0.92);
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.01em;
  text-align: left;
}

.lightbox-icon {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  pointer-events: auto;
  transition: background 120ms ease, transform 120ms ease;
}

.lightbox-icon:hover {
  background: rgba(255, 255, 255, 0.18);
}
.lightbox-icon:disabled {
  opacity: 0.65;
  cursor: wait;
}
.lightbox-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  order: 3;
}
.lightbox-copy-status {
  position: absolute;
  top: calc(max(12px, env(safe-area-inset-top)) + 44px);
  right: max(16px, env(safe-area-inset-right));
  z-index: 3;
  padding: 6px 12px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 999px;
  background: rgba(28, 28, 30, 0.78);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  pointer-events: none;
  -webkit-backdrop-filter: blur(16px) saturate(1.3);
  backdrop-filter: blur(16px) saturate(1.3);
}
.lightbox-copy-status.is-error {
  border-color: rgba(255, 120, 110, 0.55);
  color: #ffd9d4;
}

.lightbox-icon:active {
  transform: scale(0.94);
}

.lightbox-close {
  order: 3;
}

.lightbox-save {
  order: 2;
}

.lightbox-toolbar {
  position: absolute;
  bottom: max(24px, env(safe-area-inset-bottom));
  left: 50%;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: calc(100vw - 32px);
  padding: 4px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.78);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.32);
  transform: translateX(-50%);
  -webkit-backdrop-filter: blur(18px) saturate(1.3);
  backdrop-filter: blur(18px) saturate(1.3);
}

.lightbox-tool {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 999px;
  color: rgba(255, 255, 255, 0.9);
}

.lightbox-tool:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.lightbox-tool:active:not(:disabled) {
  transform: scale(0.94);
}

.lightbox-tool:disabled {
  opacity: 0.34;
}

.lightbox-percent {
  min-width: 48px;
  padding: 0 6px;
  color: rgba(255, 255, 255, 0.78);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.lightbox-divider {
  width: 1px;
  height: 18px;
  margin: 0 3px;
  background: rgba(255, 255, 255, 0.16);
}

.lightbox-collection {
  display: flex;
  align-items: center;
  gap: 2px;
}

.lightbox-counter {
  min-width: 38px;
  color: rgba(255, 255, 255, 0.72);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
  white-space: nowrap;
}

.lightbox-counter-mobile {
  position: absolute;
  top: max(70px, calc(env(safe-area-inset-top) + 58px));
  left: 50%;
  z-index: 2;
  padding: 5px 10px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(20, 20, 22, 0.58);
  transform: translateX(-50%);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
}

.lightbox-status {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 48px);
  padding: 10px 14px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(24, 24, 27, 0.72);
  color: rgba(255, 255, 255, 0.82);
  font-size: 12px;
  transform: translate(-50%, -50%);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
}

.lightbox-status-error {
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border-radius: 18px;
  text-align: center;
}

.lightbox-retry {
  padding: 7px 14px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  font-size: 12px;
  font-weight: 500;
}

.lightbox-retry:hover {
  background: rgba(255, 255, 255, 0.24);
}

.lightbox-spinner {
  animation: lightbox-spin 900ms linear infinite;
}

@keyframes lightbox-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 1023px) {
  .lightbox {
    background: #000;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }

  .lightbox-header {
    display: grid;
    grid-template-columns: 44px minmax(0, 1fr) auto;
    min-height: 56px;
    padding: max(10px, env(safe-area-inset-top)) 12px 10px;
  }

  .lightbox-close {
    order: 1;
  }

  .lightbox-title {
    order: 2;
    max-width: 52vw;
    justify-self: center;
    padding: 7px 12px;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 999px;
    background: rgba(22, 22, 24, 0.5);
    color: rgba(255, 255, 255, 0.9);
    font-size: 12px;
    text-align: center;
    -webkit-backdrop-filter: blur(16px) saturate(1.3);
    backdrop-filter: blur(16px) saturate(1.3);
  }

  .lightbox-header-actions {
    order: 3;
    justify-self: end;
  }
  .lightbox-copy-status {
    top: calc(max(10px, env(safe-area-inset-top)) + 56px);
    right: 12px;
    min-height: 44px;
    display: flex;
    align-items: center;
  }

  .lightbox-icon {
    width: 44px;
    height: 44px;
    border-color: rgba(255, 255, 255, 0.16);
    background: rgba(28, 28, 30, 0.46);
    -webkit-backdrop-filter: blur(16px) saturate(1.3);
    backdrop-filter: blur(16px) saturate(1.3);
  }

  .lightbox-stage {
    inset: 0;
  }

  .lightbox-image {
    max-width: 100vw;
    max-height: 100vh;
    cursor: default;
    transition: transform 90ms var(--ease, cubic-bezier(0.23, 1, 0.32, 1)), opacity 120ms ease;
  }

  .lightbox-toolbar {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .lightbox-image,
  .lightbox-icon,
  .lightbox-tool {
    transition: none;
  }

  .lightbox-spinner {
    animation: none;
  }
}
</style>
