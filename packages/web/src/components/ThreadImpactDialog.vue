<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertTriangle, Archive, LoaderCircle, MessageSquare, Paperclip, Waypoints } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import {
  deleteTopic,
  pluginApiUnavailable,
  topicImpact,
  type TopicImpact,
} from "../lib/topic-worktree-trace-api";
import { forgetForkOrigin } from "../lib/topic-nav";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  open: boolean;
  store: ThreadEngine;
  scope: ThreadScope;
  thread?: Thread | null;
  action: "clear" | "delete";
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  close: [];
  cleared: [scope: ThreadScope];
  deleted: [payload: { scope: ThreadScope; cancelledTurns: number }];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const impact = ref<TopicImpact | null>(null);
const loading = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
const confirming = ref(false);
let epoch = 0;

const canPreviewImpact = computed(() => props.thread?.kind === "topic");
const title = computed(() => props.action === "clear" ? t("impactTitleClear") : t("impactTitleDelete"));
const intro = computed(() => props.action === "clear" ? t("impactIntroClear") : t("impactIntroDelete"));
const confirmLabel = computed(() => props.action === "clear"
  ? (confirming.value ? t("impactClearing") : t("impactConfirmClear"))
  : (confirming.value ? t("impactDeleting") : t("impactConfirmDelete")));

function reset(): void {
  epoch += 1;
  impact.value = null;
  loading.value = false;
  unavailable.value = false;
  error.value = null;
  confirming.value = false;
}

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  impact.value = null;
  error.value = null;
  unavailable.value = false;
  if (!canPreviewImpact.value) {
    unavailable.value = true;
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const loaded = await topicImpact(props.store, props.scope, props.action);
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    impact.value = loaded;
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = cause instanceof Error ? cause.message : t("impactUnavailable");
  } finally {
    if (current === epoch) loading.value = false;
  }
}

function close(): void {
  if (!confirming.value) emit("close");
}

async function confirm(): Promise<void> {
  if (confirming.value) return;
  const current = ++epoch;
  const account = props.store.accountEpoch();
  confirming.value = true;
  error.value = null;
  try {
    if (props.action === "clear") {
      await props.store.clearThread(props.scope);
      if (current !== epoch || account !== props.store.accountEpoch()) return;
      emit("cleared", props.scope);
    } else if (canPreviewImpact.value && !unavailable.value) {
      const result = await deleteTopic(props.store, props.scope);
      if (current !== epoch || account !== props.store.accountEpoch()) return;
      forgetForkOrigin(props.scope, props.store.recentNamespace() ?? "");
      emit("deleted", { scope: props.scope, cancelledTurns: result.cancelledTurns });
    } else {
      await props.store.deleteThread(props.scope, "delete");
      if (current !== epoch || account !== props.store.accountEpoch()) return;
      forgetForkOrigin(props.scope, props.store.recentNamespace() ?? "");
      emit("deleted", { scope: props.scope, cancelledTurns: 0 });
    }
    emit("close");
  } catch (cause) {
    if (current !== epoch) return;
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === epoch) confirming.value = false;
  }
}

watch(
  [() => props.open, () => props.action, () => props.scope.instanceId, () => props.scope.threadId, () => props.thread?.kind, () => props.store.recentNamespace()],
  () => {
    if (!props.open) {
      reset();
      return;
    }
    confirming.value = false;
    void load();
  },
  { immediate: true },
);
</script>

<template>
  <div v-if="open" class="impact-backdrop" data-test="thread-impact-dialog" @click.self="close" @keydown.esc="close">
    <section class="impact-dialog" role="dialog" aria-modal="true" :aria-label="title">
      <header class="impact-header">
        <AlertTriangle :size="18" :class="action === 'delete' ? 'is-danger' : ''" aria-hidden="true" />
        <h2>{{ title }}</h2>
      </header>
      <div class="impact-body">
        <p class="impact-intro">{{ intro }}</p>
        <p v-if="loading" class="impact-note" data-test="impact-loading">
          <LoaderCircle :size="13" class="spinning" /> {{ t("loading") }}
        </p>
        <p v-else-if="unavailable" class="impact-note" data-test="impact-unavailable">{{ t("impactUnavailable") }}</p>
        <p v-else-if="error" class="impact-note is-danger" role="alert" data-test="impact-error">{{ error }}</p>
        <dl v-else-if="impact" class="impact-grid" data-test="impact-counts">
          <div><dt>{{ t("impactActiveTurns") }}</dt><dd data-test="impact-active-turns">{{ impact.activeTurnCount }}</dd></div>
          <div><dt>{{ t("impactEvents") }}</dt><dd>{{ impact.eventCount }}</dd></div>
          <div><dt>{{ t("impactMessages") }}</dt><dd data-test="impact-messages">{{ impact.messageCount }}</dd></div>
          <div><dt>{{ t("impactChildTopics") }}</dt><dd>{{ impact.childTopicCount }}</dd></div>
          <div><dt>{{ t("impactAttachments") }}</dt><dd>{{ impact.attachmentCount }}</dd></div>
        </dl>
        <div v-if="impact" class="impact-worktree" data-test="impact-worktree">
          <Waypoints :size="14" aria-hidden="true" />
          <span v-if="impact.worktree.bound" class="impact-worktree-text">
            {{ t("impactWorktreeBound") }}
            <code v-if="impact.worktree.path">{{ impact.worktree.path }}</code>
            <span v-if="!impact.worktree.exists" class="impact-missing">{{ t("impactWorktreeMissing") }}</span>
          </span>
          <span v-else>{{ t("impactNoWorktree") }}</span>
        </div>
        <div class="impact-icons" aria-hidden="true">
          <span><MessageSquare :size="12" /></span>
          <span><Paperclip :size="12" /></span>
          <span v-if="impact?.childTopicCount"><Archive :size="12" /></span>
        </div>
        <p v-if="error && impact" class="impact-note is-danger" role="alert" data-test="impact-error">{{ error }}</p>
      </div>
      <footer class="impact-actions">
        <button type="button" class="impact-secondary" data-test="impact-cancel" :disabled="confirming" @click="close">{{ t("impactCancel") }}</button>
        <button
          type="button"
          class="impact-danger"
          data-test="impact-confirm"
          :disabled="confirming || loading"
          @click="confirm"
        >{{ confirmLabel }}</button>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.impact-backdrop {
  position: fixed;
  inset: 0;
  z-index: 75;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 58%, transparent);
  backdrop-filter: blur(4px);
}
.impact-dialog {
  width: min(28rem, 100%);
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, var(--bg) 55%, transparent);
}
.impact-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.875rem 1rem;
  border-bottom: 1px solid var(--border);
}
.impact-header h2 { margin: 0; font-size: 1rem; }
.is-danger { color: var(--danger); }
.impact-body { display: grid; gap: 0.75rem; padding: 1rem; }
.impact-intro, .impact-note { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.impact-note { display: flex; align-items: center; gap: 0.375rem; }
.impact-note.is-danger { color: var(--danger); }
.impact-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  margin: 0;
}
.impact-grid > div {
  display: grid;
  gap: 0.125rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  padding: 0.5rem 0.625rem;
}
.impact-grid dt { color: var(--fg-muted); font-size: 0.6875rem; }
.impact-grid dd { margin: 0; color: var(--fg); font-size: 1rem; font-weight: 650; font-variant-numeric: tabular-nums; }
.impact-worktree {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  padding: 0.5rem 0.625rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.impact-worktree-text { display: grid; gap: 0.125rem; }
.impact-worktree code { color: var(--fg); font-family: var(--font-mono); font-size: 0.6875rem; overflow-wrap: anywhere; }
.impact-missing { color: var(--warning); }
.impact-icons { display: none; }
.impact-actions { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.75rem 1rem; border-top: 1px solid var(--border); }
.impact-secondary, .impact-danger {
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.impact-secondary { background: transparent; color: var(--fg); }
.impact-danger { border-color: color-mix(in srgb, var(--danger) 45%, var(--border)); background: color-mix(in srgb, var(--danger) 12%, var(--surface)); color: var(--danger); }
.impact-secondary:disabled, .impact-danger:disabled { opacity: 0.55; cursor: default; }
@media (max-width: 640px) {
  .impact-backdrop { align-items: end; padding: 0; }
  .impact-dialog { width: 100%; border-radius: 1rem 1rem 0 0; padding-bottom: env(safe-area-inset-bottom, 0); }
}
</style>
