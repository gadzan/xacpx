<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AudioLines, ChevronLeft, ChevronRight, FileWarning, LoaderCircle, X } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import type { ManagedAttachment, ReadManagedAttachment } from "../lib/attachments";
import { attachmentObjectUrl, formatAttachmentBytes, rpcUnavailable } from "../lib/attachments";
import { lockBodyScroll, modalLayers, pushModal, unlockBodyScroll } from "../lib/mobile-back";

const props = withDefaults(defineProps<{
  open: boolean;
  attachments: readonly ManagedAttachment[];
  scope: ThreadScope;
  store: ThreadEngine;
  locale?: "en" | "zh";
}>(), {
  locale: "en",
});

const emit = defineEmits<{ close: [] }>();
let unregisterModal: (() => void) | null = null;

interface LoadedAttachment {
  attachment: ManagedAttachment;
  url?: string;
  loading: boolean;
  error?: string;
}

const labels = computed(() => props.locale === "zh"
  ? {
    title: "会话附件",
    empty: "此会话还没有图片或音频附件。",
    unavailable: "附件插件未启用，无法预览受管附件。",
    loading: "加载中…",
    close: "关闭附件查看",
    previous: "上一张",
    next: "下一张",
    audio: "音频附件",
    failed: "无法读取此附件",
    counter: "第 {index} 张，共 {total} 张",
    openImage: "打开图片",
  }
  : {
    title: "Thread attachments",
    empty: "No image or audio attachments in this thread yet.",
    unavailable: "The attachments plugin is disabled, so managed files cannot be previewed.",
    loading: "Loading…",
    close: "Close attachments",
    previous: "Previous image",
    next: "Next image",
    audio: "Audio attachment",
    failed: "Could not read this attachment",
    counter: "Image {index} of {total}",
    openImage: "Open image",
  });

const loaded = ref<LoadedAttachment[]>([]);
const unavailable = ref(false);
const activeImage = ref<number | null>(null);
const scopeKey = computed(() => `${props.scope.instanceId}:${props.scope.threadId}`);
let epoch = 0;
const objectUrls = new Set<string>();

const images = computed(() => loaded.value
  .map((entry, index) => ({ entry, index }))
  .filter(({ entry }) => entry.attachment.kind === "image" && entry.url));
const currentImage = computed(() => activeImage.value === null ? null : images.value[activeImage.value] ?? null);
const counterLabel = computed(() => activeImage.value === null ? "" : labels.value.counter
  .replace("{index}", String(activeImage.value + 1))
  .replace("{total}", String(images.value.length)));

function mimeType(attachment: ManagedAttachment): string {
  return attachment.mimeType || (props.locale === "zh" ? "未知类型" : "Unknown type");
}

function revokeAll(): void {
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls.clear();
}

function releaseLoaded(): void {
  revokeAll();
  loaded.value = [];
}

async function load(): Promise<void> {
  const current = ++epoch;
  releaseLoaded();
  unavailable.value = false;
  activeImage.value = null;
  loaded.value = props.attachments.map((attachment) => ({ attachment, loading: true }));
  for (let index = 0; index < props.attachments.length; index += 1) {
    const attachment = props.attachments[index]!;
    try {
      const result = await props.store.rpc<ReadManagedAttachment>("plugin.attachments.read", {
        instanceId: props.scope.instanceId,
        threadId: props.scope.threadId,
        attachmentId: attachment.id,
      }, { instanceId: props.scope.instanceId });
      if (current !== epoch) return;
      if (!result || typeof result.contentBase64 !== "string") {
        loaded.value[index] = { attachment, loading: false, error: labels.value.failed };
        continue;
      }
      const url = result.mimeType.startsWith("image/") || result.mimeType.startsWith("audio/")
        ? attachmentObjectUrl(result.contentBase64, result.mimeType)
        : undefined;
      if (url) objectUrls.add(url);
      loaded.value[index] = {
        attachment,
        loading: false,
        ...(url ? { url } : {}),
      };
    } catch (error) {
      if (current !== epoch) return;
      if (rpcUnavailable(error)) {
        unavailable.value = true;
        loaded.value[index] = { attachment, loading: false };
        continue;
      }
      loaded.value[index] = {
        attachment,
        loading: false,
        error: error instanceof Error ? error.message : labels.value.failed,
      };
    }
  }
}

watch(() => props.open, (open) => {
  if (open) void load();
  else {
    epoch += 1;
    releaseLoaded();
  }
}, { immediate: true });

watch(() => props.attachments.map((entry) => entry.id).join("|"), () => {
  if (props.open) void load();
});

watch(scopeKey, () => {
  epoch += 1;
  releaseLoaded();
  activeImage.value = null;
  if (props.open) void load();
});

watch(() => props.open, (open) => {
  if (open && !unregisterModal) addModalLayer();
  if (!open && unregisterModal) removeModalLayer();
});

onMounted(() => {
  if (props.open && !unregisterModal) addModalLayer();
});

onBeforeUnmount(() => {
  epoch += 1;
  releaseLoaded();
  removeModalLayer();
});

function addModalLayer(): void {
  unregisterModal = pushModal({ id: "attachment-viewer", close: closeViewer });
  lockBodyScroll();
  document.addEventListener("keydown", onKeydown, true);
}

function removeModalLayer(): void {
  if (!unregisterModal) return;
  unregisterModal();
  unregisterModal = null;
  unlockBodyScroll();
  document.removeEventListener("keydown", onKeydown, true);
}

function closeViewer(): void {
  if (activeImage.value !== null) activeImage.value = null;
  else emit("close");
}

function openImage(index: number): void {
  activeImage.value = index;
}

function stepImage(delta: number): void {
  if (activeImage.value === null) return;
  const length = images.value.length;
  if (!length) return;
  activeImage.value = (activeImage.value + delta + length) % length;
}

function onKeydown(event: KeyboardEvent): void {
  if (!props.open) return;
  if (modalLayers.value[modalLayers.value.length - 1]?.close !== closeViewer) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeViewer();
    return;
  }
  if (activeImage.value === null) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    event.stopPropagation();
    stepImage(-1);
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    event.stopPropagation();
    stepImage(1);
  }
}
</script>

<template>
  <Teleport v-if="open" to="body">
    <div
      class="attachment-viewer-backdrop"
      data-test="attachment-viewer"
      role="dialog"
      aria-modal="true"
      :aria-label="labels.title"
      tabindex="-1"
      @click.self="closeViewer"
      @keydown="onKeydown"
    >
      <section class="attachment-viewer">
        <header class="attachment-viewer-header">
          <div class="attachment-viewer-heading">
            <h2>{{ labels.title }}</h2>
            <span class="attachment-viewer-count">
              {{ loaded.length }} {{ props.locale === "zh" ? "个附件" : (loaded.length === 1 ? "attachment" : "attachments") }}
            </span>
          </div>
          <button
            type="button"
            class="attachment-viewer-close"
            data-test="attachment-viewer-close"
            :aria-label="labels.close"
            :title="labels.close"
            @click="closeViewer"
          >
            <X :size="17" />
          </button>
        </header>

        <p v-if="unavailable" class="attachment-viewer-note" data-test="attachment-viewer-unavailable">
          {{ labels.unavailable }}
        </p>
        <p v-else-if="!attachments.length" class="attachment-viewer-note">{{ labels.empty }}</p>

        <div v-else class="attachment-viewer-grid">
          <figure
            v-for="(entry, index) in loaded"
            :key="entry.attachment.id"
            class="attachment-viewer-item"
            :data-test="`attachment-viewer-item-${entry.attachment.id}`"
          >
            <template v-if="entry.loading">
              <div class="attachment-viewer-placeholder">
                <LoaderCircle :size="18" class="spinning" />
                <span>{{ labels.loading }}</span>
              </div>
            </template>
            <template v-else-if="entry.error">
              <div class="attachment-viewer-placeholder is-error">
                <FileWarning :size="18" />
                <span>{{ entry.error }}</span>
              </div>
            </template>
            <button
              v-else-if="entry.attachment.kind === 'image' && entry.url"
              type="button"
              class="attachment-viewer-image"
              :aria-label="(labels.openImage ?? 'Open image') + ': ' + entry.attachment.filename"
              @click="openImage(images.findIndex((image) => image.entry === entry))"
            >
              <img :src="entry.url" :alt="entry.attachment.filename" loading="lazy" />
            </button>
            <AudioLines v-else-if="entry.attachment.kind === 'audio'" :size="18" class="attachment-viewer-audio-icon" />
            <audio
              v-if="entry.attachment.kind === 'audio' && entry.url"
              class="attachment-viewer-audio"
              controls
              preload="metadata"
              :aria-label="labels.audio"
              :src="entry.url"
            />
            <figcaption class="attachment-viewer-caption">
              <span class="attachment-viewer-name" :title="entry.attachment.filename">{{ entry.attachment.filename }}</span>
              <span class="attachment-viewer-meta">
                {{ mimeType(entry.attachment) }} · {{ formatAttachmentBytes(entry.attachment.size) }}
              </span>
            </figcaption>
          </figure>
        </div>

        <div
          v-if="activeImage !== null && images[activeImage]"
          class="attachment-lightbox"
          data-test="attachment-lightbox"
          @click.self="activeImage = null"
        >
          <button
            v-if="images.length > 1"
            type="button"
            class="attachment-lightbox-nav is-previous"
            :aria-label="labels.previous"
            :title="labels.previous"
            @click="stepImage(-1)"
          >
            <ChevronLeft :size="22" />
          </button>
          <div class="attachment-lightbox-toolbar">
            <span class="attachment-lightbox-name" :title="currentImage?.entry.attachment.filename">
              {{ currentImage?.entry.attachment.filename }}
            </span>
            <span class="attachment-lightbox-detail">
              {{ currentImage ? mimeType(currentImage.entry.attachment) : "" }} ·
              {{ currentImage ? formatAttachmentBytes(currentImage.entry.attachment.size) : "" }} ·
              {{ counterLabel }}
            </span>
          </div>
          <img
            :src="images[activeImage]!.entry.url"
            :alt="currentImage?.entry.attachment.filename"
            :title="currentImage?.entry.attachment.filename"
            @click.self="activeImage = null"
          />
          <button
            v-if="images.length > 1"
            type="button"
            class="attachment-lightbox-nav is-next"
            :aria-label="labels.next"
            :title="labels.next"
            @click="stepImage(1)"
          >
            <ChevronRight :size="22" />
          </button>
          <button
            type="button"
            class="attachment-lightbox-close"
            data-test="attachment-lightbox-close"
            :aria-label="labels.close"
            :title="labels.close"
            @click="activeImage = null"
          >
            <X :size="20" />
          </button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.attachment-viewer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, black 55%, transparent);
  backdrop-filter: blur(6px);
}
.attachment-viewer {
  position: relative;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  width: min(54rem, 100%);
  max-height: min(84vh, 46rem);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, black 35%, transparent);
}
.attachment-viewer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  min-width: 0;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--border);
}
.attachment-viewer-header h2 {
  margin: 0;
  font-size: 0.9375rem;
}
.attachment-viewer-heading { display: flex; min-width: 0; align-items: baseline; gap: 0.5rem; }
.attachment-viewer-count { color: var(--fg-muted); font-size: 0.6875rem; }
.attachment-viewer-close {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.875rem;
  height: 1.875rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.attachment-viewer-close:hover {
  background: var(--fill-strong);
  color: var(--fg);
}
.attachment-viewer-note {
  margin: 0;
  padding: 1.25rem 1rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.attachment-viewer-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
  gap: 0.75rem;
  overflow-y: auto;
  padding: 1rem;
}
.attachment-viewer-item {
  display: grid;
  align-content: start;
  min-width: 0;
  margin: 0;
  gap: 0.375rem;
}
.attachment-viewer-image {
  display: block;
  overflow: hidden;
  width: 100%;
  aspect-ratio: 4 / 3;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--bg);
  padding: 0;
  cursor: zoom-in;
}
.attachment-viewer-image img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.attachment-viewer-placeholder {
  display: grid;
  place-items: center;
  gap: 0.375rem;
  aspect-ratio: 4 / 3;
  border: 1px dashed var(--border);
  border-radius: 0.625rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.attachment-viewer-placeholder.is-error {
  color: var(--danger);
}
.attachment-viewer-audio-icon {
  justify-self: center;
  color: var(--fg-muted);
}
.attachment-viewer-audio {
  width: 100%;
  height: 2.25rem;
}
.attachment-viewer-caption {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.attachment-viewer-caption span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
}
.attachment-viewer-name {
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attachment-viewer-meta { flex: none; white-space: nowrap; }
.attachment-lightbox {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: color-mix(in srgb, black 76%, transparent);
}
.attachment-lightbox img {
  max-width: calc(100% - 6rem);
  max-height: calc(100% - 5rem);
  object-fit: contain;
  border-radius: 0.5rem;
}
.attachment-lightbox-toolbar {
  position: absolute;
  inset: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-width: 0;
  padding: 0.75rem;
  color: white;
  background: linear-gradient(to bottom, rgb(0 0 0 / 48%), transparent);
}
.attachment-lightbox-name,
.attachment-lightbox-detail {
  overflow: hidden;
  min-width: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.attachment-lightbox-name { font-size: 0.8125rem; font-weight: 600; }
.attachment-lightbox-detail { margin-left: auto; opacity: 0.75; font-size: 0.6875rem; }
.attachment-lightbox-nav,
.attachment-lightbox-close {
  position: absolute;
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border: 0;
  border-radius: 999px;
  background: color-mix(in srgb, white 14%, transparent);
  color: white;
  cursor: pointer;
}
.attachment-lightbox-nav.is-previous { left: 1rem; }
.attachment-lightbox-nav.is-next { right: 1rem; }
.attachment-lightbox-close { top: 1rem; right: 1rem; }
.spinning { animation: viewer-spin 900ms linear infinite; }
@media (max-width: 600px) {
  .attachment-viewer-backdrop { padding: 0; align-items: end; }
  .attachment-viewer {
    width: 100%;
    max-height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    border-radius: 1rem 1rem 0 0;
  }
  .attachment-viewer-grid { grid-template-columns: 1fr; padding: 0.75rem; }
  .attachment-lightbox img { max-width: 100%; }
}
@media (pointer: coarse) {
  .attachment-viewer-close,
  .attachment-lightbox-nav,
  .attachment-lightbox-close { width: 2.75rem; height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
@keyframes viewer-spin { to { transform: rotate(360deg); } }
</style>
