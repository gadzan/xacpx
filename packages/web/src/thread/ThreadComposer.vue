<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ThreadKindAdapter } from "./kind-adapters";
import type { ThreadCommandSummary, ThreadComposerPayload, ThreadMentionDraft } from "./types";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";
import PluginSlot from "./PluginSlot.vue";
import type { ThreadScope } from "./store";
const props = defineProps<{
  adapter: ThreadKindAdapter;
  disabled?: boolean;
  streaming?: boolean;
  placeholder?: string;
  /** Stable `instanceId:threadId`; when absent the draft lives in memory only. */
  draftKey?: string;
  /** Commands advertised by `plugin.commands.list`; empty when unavailable. */
  commands?: ThreadCommandSummary[];
  scope?: ThreadScope;
  thread?: unknown;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  send: [payload: ThreadComposerPayload];
  stop: [];
  stopAll: [];
  commandsNeeded: [];
}>();

const text = ref("");
const textarea = ref<HTMLTextAreaElement | null>(null);
const commandIndex = ref(0);
const commandMenuDismissed = ref(false);
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));
const placeholder = computed(() => props.placeholder ?? props.adapter.composer.placeholder);
const canSend = computed(() => !props.disabled && text.value.trim().length > 0);

/** The leading token only; a space or newline closes the command palette. */
const commandToken = computed(() => {
  const firstLine = text.value.split("\n", 1)[0] ?? "";
  const trimmed = firstLine.trimStart();
  if (!trimmed.startsWith("/")) return "";
  const token = trimmed.split(/\s+/, 1)[0] ?? "";
  return token === trimmed ? token : "";
});
const matchingCommands = computed(() => {
  const query = commandToken.value.toLowerCase();
  if (!query) return [];
  return (props.commands ?? []).filter((command) =>
    command.name.toLowerCase().startsWith(query)
    || command.aliases.some((alias) => alias.toLowerCase().startsWith(query)),
  ).slice(0, 8);
});
const showCommandMenu = computed(() =>
  !props.disabled
  && !commandMenuDismissed.value
  && commandToken.value.length > 0
  && matchingCommands.value.length > 0,
);

function requestCommands(): void {
  emit("commandsNeeded");
}

function chooseCommand(command: ThreadCommandSummary): void {
  const token = commandToken.value;
  const rest = token ? text.value.slice(text.value.indexOf(token) + token.length).trimStart() : "";
  text.value = `${command.name}${rest ? ` ${rest}` : " "}`;
  commandMenuDismissed.value = true;
  commandIndex.value = 0;
  void nextTick(() => {
    textarea.value?.focus();
    const end = text.value.length;
    textarea.value?.setSelectionRange(end, end);
  });
}

function onEnter(): void {
  if (showCommandMenu.value) {
    const exact = matchingCommands.value.find(
      (command) => command.name.toLowerCase() === commandToken.value.toLowerCase(),
    );
    if (exact) {
      commandMenuDismissed.value = true;
      submit();
      return;
    }
    const chosen = matchingCommands.value[commandIndex.value];
    if (chosen) {
      chooseCommand(chosen);
      return;
    }
  }
  submit();
}

function isSubmitKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (!showCommandMenu.value) {
    if (isSubmitKey(event)) {
      event.preventDefault();
      submit();
    }
    return;
  }
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const delta = event.key === "ArrowDown" ? 1 : -1;
    commandIndex.value = (commandIndex.value + delta + matchingCommands.value.length) % matchingCommands.value.length;
    return;
  }
  if (event.key === "Tab") {
    event.preventDefault();
    const chosen = matchingCommands.value[commandIndex.value];
    if (chosen) chooseCommand(chosen);
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    commandMenuDismissed.value = true;
    return;
  }
  if (isSubmitKey(event)) {
    event.preventDefault();
    onEnter();
  }
}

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
  commandMenuDismissed.value = false;
  commandIndex.value = 0;
  if (value.trimStart().startsWith("/")) requestCommands();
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

/** Append `@handle ` at the end and keep the caret there. Used by the group
 *  member chips; the text parser turns it into a mention on submit. */
function insertMention(handle: string): void {
  const clean = handle.replace(/[^a-zA-Z0-9_.-]/g, "");
  if (!clean) return;
  text.value = text.value.length === 0 || text.value.endsWith(" ") || text.value.endsWith("\n")
    ? `${text.value}@${clean} `
    : `${text.value} @${clean} `;
  void nextTick(() => {
    textarea.value?.focus();
    const end = text.value.length;
    textarea.value?.setSelectionRange(end, end);
  });
}

defineExpose({ insertMention });
</script>

<template>
  <form class="thread-composer" data-test="thread-composer" @submit.prevent="submit">
    <PluginSlot name="composer.above" :context="{ scope, thread, draftKey }" />
    <div v-if="$slots.attachments" class="thread-composer-attachments">
      <slot name="attachments" />
    </div>

    <div class="thread-composer-input">
      <div v-if="showCommandMenu" class="thread-command-menu" data-test="thread-command-menu" role="listbox" :aria-label="t('commands')">
        <button
          v-for="(command, index) in matchingCommands"
          :key="command.name"
          type="button"
          role="option"
          class="thread-command-item"
          data-test="thread-command-item"
          :aria-selected="index === commandIndex"
          @mousedown.prevent="chooseCommand(command)"
        >
          <span class="thread-command-name">{{ command.name }}</span>
          <span class="thread-command-description">{{ command.description }}</span>
          <span v-if="command.usage" class="thread-command-usage">{{ command.usage }}</span>
        </button>
      </div>
      <textarea
        ref="textarea"
        v-model="text"
        class="thread-composer-text"
        data-test="thread-composer-text"
        :placeholder="placeholder"
        :disabled="disabled"
        rows="2"
        @keydown="onKeydown"
      />
      <div class="thread-composer-actions">
        <PluginSlot name="composer.toolbar" :context="{ scope, thread, draftKey, disabled: disabled ?? false, streaming: streaming ?? false }" />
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
    <PluginSlot name="composer.below" :context="{ scope, thread, draftKey }" />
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
  position: relative;
}
.thread-command-menu {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 0.375rem);
  z-index: 20;
  display: grid;
  max-height: 14rem;
  overflow-y: auto;
  padding: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.625rem;
  background: var(--surface);
  box-shadow: 0 8px 24px color-mix(in srgb, black 18%, transparent);
}
.thread-command-item {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 0.125rem 0.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.thread-command-item[aria-selected="true"],
.thread-command-item:hover {
  background: var(--fill-hover, color-mix(in srgb, var(--fg) 8%, transparent));
}
.thread-command-name {
  font-weight: 600;
}
.thread-command-description {
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.thread-command-usage {
  grid-column: 1 / -1;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-family: var(--font-mono, monospace);
}
@media (prefers-reduced-motion: no-preference) {
  .thread-command-menu {
    animation: thread-command-in 120ms ease-out;
  }
  @keyframes thread-command-in {
    from { opacity: 0; transform: translateY(0.25rem); }
    to { opacity: 1; transform: translateY(0); }
  }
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
