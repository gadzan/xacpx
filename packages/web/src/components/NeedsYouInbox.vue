<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { Inbox, X } from "lucide-vue-next";
import type { JsonValue } from "@ganglion/xacpx-relay-protocol";
import type { NeedsYouEntry } from "./needs-you";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{
  entries: NeedsYouEntry[];
  loading: boolean;
  error: string;
  locale?: string;
  respond: (entry: NeedsYouEntry, answer: string | Record<string, JsonValue>) => Promise<void>;
}>();
const emit = defineEmits<{ close: []; "open-scope": [scope: { instanceId: string; threadId: string }] }>();

const drafts = reactive<Record<string, string>>({});
const busyId = ref("");
const actionError = ref("");
const zh = computed(() => props.locale?.startsWith("zh") ?? false);

async function answer(entry: NeedsYouEntry, value: string | Record<string, JsonValue>): Promise<void> {
  if (busyId.value) return;
  busyId.value = entry.interaction.id;
  actionError.value = "";
  try {
    await props.respond(entry, value);
    delete drafts[entry.interaction.id];
  } catch (cause) {
    actionError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busyId.value = "";
  }
}

function openScope(entry: NeedsYouEntry): void {
  emit("open-scope", { instanceId: entry.instanceId, threadId: entry.interaction.threadId });
}

const overrideContext = computed(() => ({
  entries: props.entries,
  loading: props.loading,
  error: props.error,
  actionError: actionError.value,
  busyId: busyId.value,
  close: () => emit("close"),
  openScope,
  answer,
}));
const overrideContextKey = computed(() => [
  props.loading,
  props.error,
  actionError.value,
  busyId.value,
  ...props.entries.map((entry) => `${entry.instanceId}:${entry.interaction.id}:${entry.interaction.status}`),
].join("|"));
</script>

<template>
  <PluginSlot name="inbox" replace :context="overrideContext" :context-key="overrideContextKey">
  <aside class="inbox-drawer" data-test="needs-you-inbox" role="dialog" aria-modal="true" :aria-label="zh ? '待你处理' : 'Needs you'">
    <header class="inbox-header">
      <div>
        <h2><Inbox :size="16" aria-hidden="true" />{{ zh ? "待你处理" : "Needs you" }}</h2>
        <p>{{ entries.length }} {{ zh ? "项待处理" : "open" }}</p>
      </div>
      <button type="button" data-test="needs-you-close" :aria-label="zh ? '关闭' : 'Close'" @click="emit('close')"><X :size="16" /></button>
    </header>
    <div class="inbox-body">
      <p v-if="error" class="inbox-error" data-test="needs-you-error">{{ error }}</p>
      <p v-if="loading && !entries.length" class="inbox-empty">{{ zh ? "正在加载…" : "Loading…" }}</p>
      <p v-else-if="!entries.length" class="inbox-empty" data-test="needs-you-empty">{{ zh ? "暂时没有待处理事项" : "Nothing needs you right now" }}</p>
      <article v-for="entry in entries" :key="`${entry.instanceId}:${entry.interaction.id}`" class="inbox-entry" data-test="needs-you-entry">
        <div class="inbox-meta">
          <span>{{ entry.instanceName }}</span>
          <span>{{ entry.interaction.kind }}</span>
        </div>
        <p class="inbox-prompt">{{ entry.interaction.prompt }}</p>
        <div class="inbox-actions">
          <button type="button" data-test="needs-you-open" @click="emit('open-scope', { instanceId: entry.instanceId, threadId: entry.interaction.threadId })">
            {{ zh ? "打开会话" : "Open thread" }}
          </button>
          <template v-if="entry.interaction.kind === 'question'">
            <input v-model="drafts[entry.interaction.id]" :data-test="`needs-you-answer-${entry.interaction.id}`" :placeholder="zh ? '输入回答…' : 'Type an answer…'" />
            <button type="button" :disabled="!drafts[entry.interaction.id]?.trim() || Boolean(busyId)" data-test="needs-you-submit" @click="answer(entry, drafts[entry.interaction.id]!.trim())">
              {{ zh ? "回答" : "Answer" }}
            </button>
          </template>
          <template v-else>
            <button type="button" :disabled="Boolean(busyId)" data-test="needs-you-approve" @click="answer(entry, 'allow_once')">{{ zh ? "批准" : "Approve" }}</button>
            <button type="button" class="danger" :disabled="Boolean(busyId)" data-test="needs-you-reject" @click="answer(entry, 'reject_once')">{{ zh ? "拒绝" : "Reject" }}</button>
          </template>
        </div>
      </article>
      <p v-if="actionError" class="inbox-error">{{ actionError }}</p>
    </div>
  </aside>
  </PluginSlot>
</template>

<style scoped>
.inbox-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  z-index: 70;
  display: flex;
  width: min(100%, 28rem);
  flex-direction: column;
  border-left: 1px solid var(--border);
  background: var(--surface);
  box-shadow: -20px 0 60px rgb(0 0 0 / 22%);
}
.inbox-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 1rem; border-bottom: 1px solid var(--border); }
.inbox-header h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; color: var(--fg); font-size: 0.9375rem; }
.inbox-header p { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.inbox-header button, .inbox-actions button {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  cursor: pointer;
}
.inbox-header button { display: grid; width: 2rem; height: 2rem; place-items: center; }
.inbox-body { min-height: 0; flex: 1; padding: 0.75rem; overflow-y: auto; }
.inbox-empty { padding: 2rem 1rem; color: var(--fg-muted); text-align: center; font-size: 0.8125rem; }
.inbox-entry { padding: 0.875rem; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--bg); }
.inbox-entry + .inbox-entry { margin-top: 0.625rem; }
.inbox-meta { display: flex; justify-content: space-between; gap: 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; }
.inbox-prompt { margin: 0.5rem 0; color: var(--fg); font-size: 0.8125rem; line-height: 1.5; white-space: pre-wrap; }
.inbox-actions { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.inbox-actions button { min-height: 2rem; padding: 0 0.625rem; font-size: 0.75rem; }
.inbox-actions button:hover { border-color: var(--accent); }
.inbox-actions button.danger { color: var(--danger); }
.inbox-actions input { min-width: 8rem; flex: 1; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.75rem; }
.inbox-error { margin: 0 0 0.75rem; padding: 0.625rem; border-radius: 0.5rem; color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); font-size: 0.75rem; }
</style>
