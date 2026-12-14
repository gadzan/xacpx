<script setup lang="ts">
/**
 * Right-sidebar side chat: a lightweight follow-up conversation that hangs
 * off the main thread's instance and workspace without touching the main
 * timeline.
 *
 * The side conversation is an independent `session` thread created on the
 * first send, inheriting the main thread's workspace, agent, model and effort
 * (`turns.send.target`) without binding its lifecycle to the main thread (no
 * `parentThreadId`): archiving or deleting the main conversation neither
 * disables nor cascade-deletes it. It is a normal session, not a Bot, so it
 * stays out of the partner grid and remains reachable in the session list.
 * Its real thread id is persisted in this tab's state through `patchState`:
 * collapsing and reopening the panel keeps the same tab and conversation,
 * while clicking + to add another side-chat tab starts with empty state and
 * never binds old same-name history to the new conversation.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { ArrowRight, Eraser, Loader2, Send, Square } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../../store";
import { rpcCode, rpcMessage, workspaceTargetFor } from "../../../lib/workspace-files";
import { sideChatCreateRequest, sideChatRows, sideChatSubmitIntent, type SideChatRow } from "./side-chat-rows";

const props = defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  tabId: string;
  active: boolean;
  locale?: string;
  state?: Record<string, unknown>;
}>();

const emit = defineEmits<{
  patchState: [patch: Record<string, unknown>];
  openScope: [scope: ThreadScope];
  openFile: [payload: { path: string; line?: number }];
  openDiff: [payload: { path: string; staged?: boolean }];
  titleChange: [title: string];
}>();

const zh = computed(() => (props.locale ?? "").toLowerCase().startsWith("zh"));
const localized = (en: string, textZh: string): string => (zh.value ? textZh : en);

const draft = ref("");
const error = ref("");
const sending = ref(false);
const stopping = ref(false);
const sideThreadId = ref<string | null>(null);
const sideInstanceId = ref<string | null>(null);
const messageList = ref<HTMLElement | null>(null);

let disposed = false;
let loadEpoch = 0;
/** Bumped whenever the host points this tab at another conversation, so work
 *  started under the previous conversation can never write its side-thread id
 *  or a draft into the new one. */
let sessionEpoch = 0;

const scopeIdentity = computed(() => (props.scope ? `${props.scope.instanceId}\u0000${props.scope.threadId}` : ""));

const mainPane = computed(() => (props.scope ? props.store.pane(props.scope) : null));
const mainThread = computed(() => mainPane.value?.thread ?? null);
const mainTitle = computed(() => mainThread.value?.title?.trim()
  || (props.scope ? props.store.data.recentThreads.find((entry) => entry.threadId === props.scope?.threadId)?.title : "")
  || localized("this conversation", "此会话"));
const instanceId = computed(() => props.scope?.instanceId ?? "");
const sideScope = computed<ThreadScope | null>(() => {
  const threadId = sideThreadId.value;
  const instance = sideInstanceId.value ?? instanceId.value;
  return threadId && instance ? { instanceId: instance, threadId } : null;
});
const sidePane = computed(() => (sideScope.value ? props.store.pane(sideScope.value) : null));
const rows = computed<SideChatRow[]>(() => (sidePane.value ? sideChatRows(sidePane.value.events) : []));
const activeTurn = computed(() => (sideScope.value ? props.store.activeTurn(sideScope.value) : undefined));
const running = computed(() => !!activeTurn.value);
const loadingTimeline = computed(() => sidePane.value?.timelineLoading === true);
const timelineError = computed(() => sidePane.value?.timelineError ?? "");
const workspaceLabel = computed(() => {
  const target = props.scope ? workspaceTargetFor(props.store, props.scope) : null;
  return target?.workspace ?? "";
});
const sendTarget = computed(() => {
  const thread = mainThread.value;
  if (!thread) return undefined;
  const agent = thread.switchTarget?.agent;
  if (!agent) return undefined;
  return {
    agent,
    ...(thread.switchTarget?.model ? { model: thread.switchTarget.model } : {}),
    ...(thread.switchTarget?.effort ? { effort: thread.switchTarget.effort } : {}),
    ...(thread.executionInstanceId ? { executionInstanceId: thread.executionInstanceId } : {}),
  };
});
const canSend = computed(() => !!props.scope && draft.value.trim().length > 0 && !sending.value && !running.value);
const sideTitle = computed(() => {
  const base = mainTitle.value;
  return zh.value ? `追问 · ${base}` : `Side chat · ${base}`;
});

function restoreState(): void {
  const threadId = props.state?.sideThreadId;
  const instance = typeof props.state?.sideInstanceId === "string" ? props.state.sideInstanceId : "";
  if (typeof threadId !== "string" || !threadId) return;
  const scopeInstance = props.scope?.instanceId ?? "";
  // A side thread belongs to the main conversation's instance. Never reuse
  // a persisted id that points at another instance/account on hydration.
  if (instance && scopeInstance && instance !== scopeInstance) return;
  sideThreadId.value = threadId;
  sideInstanceId.value = instance || scopeInstance || null;
}

function persistSide(threadId: string | null, instance: string | null): void {
  emit("patchState", { sideThreadId: threadId, sideInstanceId: instance });
}

async function scrollToEnd(): Promise<void> {
  await nextTick();
  const list = messageList.value;
  if (list) list.scrollTop = list.scrollHeight;
}

async function ensureTimeline(): Promise<void> {
  const scope = sideScope.value;
  if (!scope || !props.active) return;
  const epoch = ++loadEpoch;
  const session = sessionEpoch;
  if (sidePane.value?.timelineLoaded) return;
  try {
    await props.store.loadTimeline(scope);
  } catch {
    if (disposed || epoch !== loadEpoch || session !== sessionEpoch) return;
    // The pane keeps the failure in `timelineError`; the banner below reads it.
  }
}

async function send(): Promise<void> {
  const scope = props.scope;
  if (!scope || !instanceId.value || sending.value || running.value) return;
  const text = draft.value.trim();
  if (!text) return;
  // Everything below runs against the conversation that was current when the
  // reader pressed Enter. If the host switches conversations mid-flight, the
  // result belongs to the old one and must not touch the new tab's state.
  const originEpoch = sessionEpoch;
  const originIdentity = scopeIdentity.value;
  const originInstance = instanceId.value;
  const sameSession = () => !disposed && sessionEpoch === originEpoch && scopeIdentity.value === originIdentity;
  sending.value = true;
  error.value = "";
  try {
    let threadId = sideThreadId.value;
    if (!threadId) {
      const created = await props.store.createThread(sideChatCreateRequest({
        instanceId: originInstance,
        ...(mainThread.value?.workspaceId ? { workspaceId: mainThread.value.workspaceId } : {}),
        ...(sendTarget.value?.agent ? { agent: sendTarget.value.agent } : {}),
        title: sideTitle.value,
      }));
      if (!sameSession()) return;
      threadId = created.id;
      sideThreadId.value = created.id;
      sideInstanceId.value = originInstance;
      persistSide(created.id, originInstance);
    }
    const target = sendTarget.value;
    await props.store.send(
      { instanceId: sideInstanceId.value ?? originInstance, threadId },
      { text, ...(target ? { target } : {}) },
    );
    if (!sameSession()) return;
    draft.value = "";
    void scrollToEnd();
  } catch (cause) {
    if (!sameSession()) return;
    // Keep the draft and the thread created above: retrying the same send must
    // reuse that conversation rather than creating a duplicate side thread.
    const code = rpcCode(cause);
    error.value = code === "not-found" || code === "unknown-rpc"
      ? localized("This conversation is no longer available.", "这个会话已不可用。")
      : rpcMessage(cause) || localized("Could not send. Your draft is kept.", "发送失败，草稿已保留。");
  } finally {
    if (!disposed) sending.value = false;
  }
}

async function stop(): Promise<void> {
  const scope = sideScope.value;
  const turn = activeTurn.value;
  if (!scope || !turn || stopping.value) return;
  stopping.value = true;
  error.value = "";
  const session = sessionEpoch;
  try {
    await props.store.cancel(scope, { runId: turn.turnId });
  } catch (cause) {
    if (disposed || session !== sessionEpoch) return;
    error.value = rpcMessage(cause) || localized("Could not stop this reply", "无法停止这次回复");
  } finally {
    if (!disposed) stopping.value = false;
  }
}

async function reset(): Promise<void> {
  const scope = sideScope.value;
  const threadId = sideThreadId.value;
  sideThreadId.value = null;
  sideInstanceId.value = null;
  draft.value = "";
  error.value = "";
  persistSide(null, null);
  if (!scope || !threadId) return;
  try {
    // Keep the old conversation recoverable in the session list instead of
    // deleting it: the reader asked to start over, not to lose what was said.
    await props.store.archiveThread(scope, true);
  } catch {
    // Archiving is best-effort; the tab already stopped pointing at it.
  }
}

function promote(): void {
  const scope = sideScope.value;
  if (!scope) return;
  emit("openScope", scope);
}

function onKeydown(event: KeyboardEvent): void {
  const intent = sideChatSubmitIntent(event);
  if (intent === "ignore") return;
  if (intent === "newline") return;
  event.preventDefault();
  if (activeTurn.value) return;
  void send();
}

watch(scopeIdentity, (next, previous) => {
  // The first assignment is the mount path, already handled by `restoreState`.
  if (!previous || next === previous) return;
  sessionEpoch += 1;
  loadEpoch += 1;
  sending.value = false;
  stopping.value = false;
  draft.value = "";
  error.value = "";
  sideThreadId.value = null;
  sideInstanceId.value = null;
  restoreState();
  if (props.active) {
    void ensureTimeline();
    void scrollToEnd();
  }
});

watch(() => [props.active, sideThreadId.value, sideInstanceId.value, instanceId.value], () => {
  const scope = sideScope.value;
  if (scope && props.active) {
    void ensureTimeline();
    void scrollToEnd();
  }
}, { immediate: true });

watch(() => rows.value.length, () => { void scrollToEnd(); });

watch(() => sideTitle.value, (title) => { emit("titleChange", title); }, { immediate: true });

restoreState();

onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
});
</script>

<template>
  <div class="rsb-side" :data-tab-id="props.tabId">
    <header class="rsb-side-head">
      <span class="rsb-side-title" :title="sideTitle">{{ sideTitle }}</span>
      <div class="rsb-side-head-actions">
        <button
          v-if="sideThreadId"
          type="button"
          class="rsb-icon-btn"
          :aria-label="localized('Clear and start over', '清空重新追问')"
          :title="localized('Clear and start over', '清空重新追问')"
          data-test="sidechat-reset"
          @click="reset()"
        >
          <Eraser :size="14" aria-hidden="true" />
        </button>
        <button
          v-if="sideScope"
          type="button"
          class="rsb-icon-btn"
          :aria-label="localized('Promote to a main conversation', '转为主会话')"
          :title="localized('Open as a main conversation', '转为主会话')"
          data-test="sidechat-promote"
          @click="promote()"
        >
          <ArrowRight :size="14" aria-hidden="true" />
        </button>
      </div>
    </header>

    <p v-if="workspaceLabel" class="rsb-side-context" data-test="sidechat-context">
      {{ localized(`Follows ${workspaceLabel}`, `沿用工作区 ${workspaceLabel}`) }}
    </p>

    <div
      ref="messageList"
      class="rsb-side-messages"
      role="log"
      aria-live="polite"
      data-test="sidechat-log"
    >
      <p v-if="timelineError" class="rsb-side-note is-error" role="alert" data-test="sidechat-timeline-error">
        {{ localized("Could not load this side chat.", "无法加载这个追问会话。") }}
      </p>
      <p v-else-if="loadingTimeline && !rows.length" class="rsb-side-note" data-test="sidechat-loading">
        {{ localized("Loading…", "正在加载…") }}
      </p>
      <p v-else-if="!rows.length" class="rsb-side-note" data-test="sidechat-empty">
        {{ localized(
          "Ask a follow-up here without adding to the main conversation. It reuses this workspace.",
          "在这里追问，不会写进主会话。它会沿用当前工作区。",
        ) }}
      </p>
      <div
        v-for="row in rows"
        :key="row.id"
        :class="['rsb-side-row', `is-${row.role}`, { 'is-failed': row.failed }]"
        :data-test="`sidechat-row-${row.role}`"
      >
        <p class="rsb-side-text">{{ row.text }}</p>
        <span v-if="row.streaming && running" class="rsb-side-pending" data-test="sidechat-streaming">
          <Loader2 :size="11" class="rsb-spin" aria-hidden="true" />
          {{ localized("Replying…", "正在回复…") }}
        </span>
      </div>
      <p
        v-if="running && !rows.slice(-1).some((row) => row.role === 'assistant' && row.streaming)"
        class="rsb-side-note"
        data-test="sidechat-thinking"
      >
        <Loader2 :size="11" class="rsb-spin" aria-hidden="true" />
        {{ localized("Working…", "正在处理…") }}
      </p>
    </div>

    <p v-if="error" class="rsb-side-error" role="alert" data-test="sidechat-error">{{ error }}</p>

    <form class="rsb-side-composer" @submit.prevent="send()">
      <textarea
        v-model="draft"
        rows="1"
        class="rsb-side-input"
        data-test="sidechat-input"
        :placeholder="localized('Ask a follow-up…', '追问一句…')"
        :aria-label="localized('Side chat message', '追问消息')"
        :disabled="!props.scope"
        @keydown="onKeydown"
      />
      <button
        v-if="running"
        type="button"
        class="rsb-icon-btn is-stop"
        :disabled="stopping"
        :aria-label="localized('Stop replying', '停止回复')"
        :title="localized('Stop', '停止')"
        data-test="sidechat-stop"
        @click="stop()"
      >
        <Loader2 v-if="stopping" :size="14" class="rsb-spin" aria-hidden="true" />
        <Square v-else :size="13" aria-hidden="true" />
      </button>
      <button
        v-else
        type="submit"
        class="rsb-icon-btn is-send"
        :disabled="!canSend"
        :aria-label="localized('Send', '发送')"
        :title="localized('Send (Enter)', '发送（Enter）')"
        data-test="sidechat-send"
      >
        <Loader2 v-if="sending" :size="14" class="rsb-spin" aria-hidden="true" />
        <Send v-else :size="14" aria-hidden="true" />
      </button>
    </form>
    <p v-if="!props.scope" class="rsb-side-note" data-test="sidechat-no-scope">
      {{ localized("Open a conversation first to start a side chat.", "先打开一个会话，才能开始追问。") }}
    </p>
    <p v-else class="rsb-side-hint" data-test="sidechat-hint">
      {{ localized("Enter sends · Shift+Enter adds a line", "Enter 发送 · Shift+Enter 换行") }}
    </p>
  </div>
</template>

<style scoped>
.rsb-side {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  height: 100%;
  padding: 8px 10px 10px;
  color: rgb(var(--c-fg));
  font-size: 12.5px;
}
.rsb-side-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.rsb-side-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.rsb-side-head-actions { display: flex; gap: 2px; flex: 0 0 auto; }
.rsb-side-context {
  margin: 0;
  padding: 3px 8px;
  border-radius: var(--r-pill);
  background: var(--fill-hover);
  color: rgb(var(--c-fg-muted));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  align-self: flex-start;
  max-width: 100%;
}
.rsb-side-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px;
}
.rsb-side-row {
  max-width: 92%;
  padding: 6px 9px;
  border-radius: var(--r-card);
  background: var(--fill-hover);
}
.rsb-side-row.is-user {
  align-self: flex-end;
  background: var(--accent-soft);
  color: rgb(var(--c-fg));
}
.rsb-side-row.is-assistant { align-self: flex-start; }
.rsb-side-row.is-failed { background: rgba(var(--c-danger-overlay), .1); color: rgb(var(--c-danger-text)); }
.rsb-side-text {
  margin: 0;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.rsb-side-pending {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 3px;
  color: rgb(var(--c-fg-muted));
}
.rsb-side-note,
.rsb-side-hint {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin: 8px 2px;
  color: rgb(var(--c-fg-muted));
  line-height: 1.5;
}
.rsb-side-note.is-error { color: rgb(var(--c-danger-text)); }
.rsb-side-hint { margin: 0 2px; font-size: 11.5px; }
.rsb-side-error {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--r-input);
  background: rgba(var(--c-danger-overlay), .08);
  color: rgb(var(--c-danger-text));
}
.rsb-side-composer {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  padding: 4px;
  border-radius: var(--r-card);
  background: var(--fill-hover);
}
.rsb-side-input {
  flex: 1;
  min-width: 0;
  max-height: 132px;
  padding: 3px 4px;
  border: 0;
  background: transparent;
  color: rgb(var(--c-fg));
  font: inherit;
  line-height: 1.5;
  resize: none;
  outline: none;
}
.rsb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 auto;
  border: 0;
  border-radius: var(--r-item);
  background: transparent;
  color: rgb(var(--c-fg-muted));
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.rsb-icon-btn:hover:not(:disabled) { background: var(--fill-hover); color: rgb(var(--c-fg)); }
.rsb-icon-btn:disabled { opacity: .45; cursor: default; }
.rsb-icon-btn.is-send:not(:disabled) { color: rgb(var(--c-accent-text)); }
.rsb-icon-btn.is-stop:not(:disabled) { color: rgb(var(--c-danger-text)); }
.rsb-icon-btn:focus-visible { outline: 2px solid rgb(var(--c-accent)); outline-offset: 1px; }
.rsb-spin { animation: rsb-spin 900ms linear infinite; }
@keyframes rsb-spin { to { transform: rotate(360deg); } }

@media (pointer: coarse) {
  .rsb-icon-btn { width: 44px; height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-spin { animation: none; }
  .rsb-icon-btn { transition: none; }
}
</style>
