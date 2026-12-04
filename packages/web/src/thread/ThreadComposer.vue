<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ThreadKindAdapter } from "./kind-adapters";
import type { ThreadComposerPayload, ThreadMentionDraft } from "./types";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";
const props = defineProps<{
  adapter: ThreadKindAdapter;
  disabled?: boolean;
  streaming?: boolean;
  placeholder?: string;
  /** Stable `instanceId:threadId`; when absent the draft lives in memory only. */
  draftKey?: string;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  send: [payload: ThreadComposerPayload];
  stop: [];
  stopAll: [];
}>();

const text = ref("");
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));
const placeholder = computed(() => props.placeholder ?? props.adapter.composer.placeholder);
const canSend = computed(() => !props.disabled && text.value.trim().length > 0);
const DRAFT_PREFIX = "xacpx.thread.draft:";

function draftStorageKey(): string | undefined {
  return props.draftKey ? `${DRAFT_PREFIX}${props.draftKey}` : undefined;
}

function readDraft(): string {
  const key = draftStorageKey();
  if (!key) return "";
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
}

watch(
  () => props.draftKey,
  () => { text.value = readDraft(); },
  { immediate: true },
);

watch(text, (value) => {
  const key = draftStorageKey();
  if (!key) return;
  try {
    if (value.length > 0) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Private-mode/quota failures must never block typing or sending.
  }
});

/** ASCII handles only: the server owns real membership validation. */
function mentionsFromText(value: string): ThreadMentionDraft[] | undefined {
  if (!props.adapter.composer.showMentions) return undefined;
  const mentions: ThreadMentionDraft[] = [];
  for (const match of value.matchAll(/@([a-zA-Z0-9][a-zA-Z0-9_.-]*)/g)) {
    const start = match.index;
    if (start === undefined) continue;
    mentions.push({ range: [start, start + match[0].length], handle: match[1]! });
  }
  return mentions.length ? mentions : undefined;
}

function submit(): void {
  if (!canSend.value) return;
  const value = text.value;
  text.value = "";
  const key = draftStorageKey();
  if (key) {
    try { localStorage.removeItem(key); } catch { /* storage may be blocked */ }
  }
  emit("send", { text: value, mentions: mentionsFromText(value) });
}
</script>

<template>
  <form class="thread-composer" data-test="thread-composer" @submit.prevent="submit">
    <div v-if="$slots.attachments" class="thread-composer-attachments">
      <slot name="attachments" />
    </div>

    <div class="thread-composer-input">
      <textarea
        v-model="text"
        class="thread-composer-text"
        data-test="thread-composer-text"
        :placeholder="placeholder"
        :disabled="disabled"
        rows="2"
        @keydown.enter.exact.prevent="submit"
      />
      <div class="thread-composer-actions">
        <button
          v-if="streaming"
          type="button"
          class="thread-composer-secondary"
          data-test="thread-composer-stop"
          @click="emit('stop')"
        >{{ t('stop') }}</button>
        <button
          v-if="streaming && adapter.capabilities.stopAll"
          type="button"
          class="thread-composer-secondary"
          data-test="thread-composer-stop-all"
          @click="emit('stopAll')"
        >{{ t('stopAll') }}</button>
        <button
          type="submit"
          class="thread-composer-send"
          data-test="thread-composer-send"
          :disabled="!canSend"
        >{{ t('send') }}</button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.thread-composer {
  border-top: 1px solid var(--border);
  padding: 0.75rem;
  background: var(--surface);
}
.thread-composer-input {
  display: grid;
  gap: 0.5rem;
}
.thread-composer-text {
  width: 100%;
  resize: vertical;
  min-height: 3.25rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.625rem 0.75rem;
  font: inherit;
}
.thread-composer-text:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.thread-composer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
.thread-composer-secondary,
.thread-composer-send {
  border-radius: 0.5rem;
  padding: 0.375rem 0.75rem;
  font: inherit;
  cursor: pointer;
}
.thread-composer-secondary {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--fg-muted);
}
.thread-composer-send {
  border: 0;
  background: var(--accent);
  color: white;
}
.thread-composer-send:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
