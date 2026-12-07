<script setup lang="ts">
import { AudioLines, Image as ImageIcon, LoaderCircle, X } from "lucide-vue-next";
import type { StagedAttachment } from "../lib/attachments";
import { formatAttachmentBytes } from "../lib/attachments";

withDefaults(defineProps<{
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
    >
      <img
        v-if="entry.kind === 'image' && entry.previewUrl"
        :src="entry.previewUrl"
        :alt="entry.filename"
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
          {{ formatAttachmentBytes(entry.size) }}
          <template v-if="entry.status === 'uploading'"> · {{ labels.uploading ?? "Uploading…" }}</template>
          <template v-else-if="entry.status === 'error'"> · {{ entry.error }}</template>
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
        :aria-label="labels.remove ?? 'Remove attachment'"
        :title="labels.remove ?? 'Remove attachment'"
        :disabled="disabled"
        @click="emit('remove', entry.localId)"
      >
        <X :size="13" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.composer-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  padding-bottom: 0.125rem;
}
.composer-attachment {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  min-width: 0;
  max-width: min(19rem, 100%);
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface-2);
  padding: 0.25rem 0.375rem 0.25rem 0.25rem;
}
.composer-attachment.is-error {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
}
.composer-attachment-preview,
.composer-attachment-icon {
  width: 2.25rem;
  height: 2.25rem;
  flex: 0 0 auto;
  border-radius: 0.375rem;
  object-fit: cover;
  background: var(--bg);
}
.composer-attachment-icon {
  display: grid;
  place-items: center;
  color: var(--fg-muted);
}
.composer-attachment-copy {
  display: grid;
  min-width: 0;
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
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.625rem;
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
  width: 1.375rem;
  height: 1.375rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.composer-attachment-remove:hover {
  background: var(--fill-strong);
  color: var(--fg);
}
@media (prefers-reduced-motion: reduce) {
  .composer-attachment-spinner { animation: none; }
}
@keyframes attachment-spin {
  to { transform: rotate(360deg); }
}
</style>
