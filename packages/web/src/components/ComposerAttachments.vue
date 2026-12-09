<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { AudioLines, Image as ImageIcon, LoaderCircle, X } from "lucide-vue-next";
import type { StagedAttachment } from "../lib/attachments";
import { formatAttachmentBytes } from "../lib/attachments";

const props = withDefaults(defineProps<{
  attachments: readonly StagedAttachment[];
  disabled?: boolean;
  labels?: {
    remove?: string;
    uploading?: string;
  };
}>(), {
  disabled: false,
  labels: () => ({}),
});

const emit = defineEmits<{ remove: [localId: string] }>();

const { locale } = useI18n();
const zh = computed(() => locale.value.toLowerCase().startsWith("zh"));
const removeLabel = computed(() => props.labels?.remove ?? (zh.value ? "移除附件" : "Remove attachment"));
const uploadingLabel = computed(() => props.labels?.uploading ?? (zh.value ? "上传中…" : "Uploading…"));

const MIME_LABELS: Record<string, string> = {
  "image/png": "PNG",
  "image/jpeg": "JPG",
  "image/gif": "GIF",
  "image/webp": "WEBP",
  "image/avif": "AVIF",
  "image/bmp": "BMP",
  "audio/mpeg": "MP3",
  "audio/mp3": "MP3",
  "audio/wav": "WAV",
  "audio/x-wav": "WAV",
  "audio/ogg": "OGG",
  "audio/mp4": "M4A",
  "audio/x-m4a": "M4A",
  "audio/aac": "AAC",
  "audio/flac": "FLAC",
  "audio/webm": "WEBM",
};

function typeLabel(entry: StagedAttachment): string {
  const mime = entry.mimeType.trim().toLowerCase();
  if (MIME_LABELS[mime]) return MIME_LABELS[mime]!;
  const subtype = mime.split("/")[1]?.split("+")[0]?.replace(/^x-/, "").toUpperCase();
  if (subtype) return subtype;
  const extension = entry.filename.split(".").pop()?.toUpperCase();
  if (extension && extension !== entry.filename.toUpperCase()) return extension;
  return entry.kind === "image" ? "IMG" : "AUD";
}
</script>

<template>
  <div v-if="attachments.length" class="composer-attachments" data-test="composer-attachments">
    <div
      v-for="entry in attachments"
      :key="entry.localId"
      class="composer-attachment"
      :class="`is-${entry.status}`"
      :data-test="`attachment-${entry.localId}`"
      :data-kind="entry.kind"
      :data-status="entry.status"
      :aria-busy="entry.status === 'uploading' ? 'true' : undefined"
    >
      <img
        v-if="entry.kind === 'image' && entry.previewUrl"
        :src="entry.previewUrl"
        :alt="entry.filename"
        :title="entry.filename"
        class="composer-attachment-preview"
      />
      <span v-else-if="entry.kind === 'audio'" class="composer-attachment-icon" aria-hidden="true">
        <AudioLines :size="18" />
      </span>
      <span v-else class="composer-attachment-icon" aria-hidden="true">
        <ImageIcon :size="18" />
      </span>
      <span class="composer-attachment-copy">
        <span class="composer-attachment-name" :title="entry.filename">{{ entry.filename }}</span>
        <span class="composer-attachment-meta">
          <span class="composer-attachment-kind" data-test="attachment-kind">{{ typeLabel(entry) }}</span>
          <span class="composer-attachment-size" data-test="attachment-size">{{ formatAttachmentBytes(entry.size) }}</span>
          <span v-if="entry.status === 'uploading'" class="composer-attachment-status">
            · {{ uploadingLabel }}
          </span>
          <span v-else-if="entry.status === 'error'" class="composer-attachment-status is-error" :title="entry.error">
            · {{ entry.error }}
          </span>
        </span>
      </span>
      <LoaderCircle
        v-if="entry.status === 'uploading'"
        :size="14"
        class="composer-attachment-spinner"
        aria-hidden="true"
      />
      <button
        type="button"
        class="composer-attachment-remove"
        data-test="attachment-remove"
        :aria-label="removeLabel"
        :title="removeLabel"
        :disabled="disabled"
        @click="emit('remove', entry.localId)"
      >
        <X :size="14" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.composer-attachments {
  display: flex;
  flex-wrap: wrap;
  min-width: 0;
  gap: 0.375rem;
  padding-bottom: 0.125rem;
}
.composer-attachment {
  display: flex;
  align-items: center;
  min-width: 0;
  max-width: min(22rem, 100%);
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface-2);
  padding: 0.3125rem 0.4375rem 0.3125rem 0.3125rem;
}
.composer-attachment.is-error {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
}
.composer-attachment-preview,
.composer-attachment-icon {
  width: 2.5rem;
  height: 2.5rem;
  flex: 0 0 auto;
  border-radius: 0.5rem;
  object-fit: cover;
  background: var(--bg);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--fg) 8%, transparent);
}
.composer-attachment-icon {
  display: grid;
  place-items: center;
  background: linear-gradient(145deg, var(--accent-soft), color-mix(in srgb, var(--surface-2) 80%, var(--bg)));
  color: var(--accent);
}
.composer-attachment-copy {
  display: grid;
  min-width: 0;
  flex: 1 1 auto;
  gap: 0.0625rem;
}
.composer-attachment-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
  font-size: 0.75rem;
  font-weight: 600;
}
.composer-attachment-meta {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 0.25rem;
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.625rem;
}
.composer-attachment-kind {
  flex: 0 0 auto;
  border-radius: 999px;
  background: var(--fill-strong);
  color: var(--fg-muted);
  padding: 0.0625rem 0.3125rem;
  font-size: 0.53125rem;
  font-weight: 750;
  letter-spacing: 0.04em;
}
.composer-attachment-size {
  flex: 0 0 auto;
}
.composer-attachment-status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer-attachment-status.is-error,
.composer-attachment.is-error .composer-attachment-status {
  color: var(--danger);
}
.composer-attachment.is-error .composer-attachment-meta {
  color: var(--danger);
}
.composer-attachment-spinner {
  flex: 0 0 auto;
  color: var(--fg-muted);
  animation: attachment-spin 900ms linear infinite;
}
.composer-attachment-remove {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.composer-attachment-remove:hover:not(:disabled) {
  background: var(--fill-strong);
  color: var(--fg);
}
.composer-attachment-remove:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.composer-attachment-remove:disabled {
  cursor: default;
  opacity: 0.5;
}
@media (max-width: 640px) {
  .composer-attachment {
    width: 100%;
    max-width: 100%;
    padding: 0.375rem 0.375rem 0.375rem 0.5rem;
  }
  .composer-attachment-remove {
    width: 2.75rem;
    height: 2.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .composer-attachment-spinner { animation: none; }
}
@keyframes attachment-spin {
  to { transform: rotate(360deg); }
}
</style>
