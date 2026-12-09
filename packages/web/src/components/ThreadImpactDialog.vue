<script setup lang="ts">
import { computed, defineComponent, h, onMounted, ref, type PropType, watch } from "vue";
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
import { useModalA11y, type ModalA11yOptions } from "../lib/use-modal-a11y";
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
const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
const impact = ref<TopicImpact | null>(null);
const loading = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
const lastErrorSource = ref<"load" | "confirm" | null>(null);
const confirming = ref(false);
let epoch = 0;

const canPreviewImpact = computed(() => props.thread?.kind === "topic");
const title = computed(() => props.action === "clear" ? t("impactTitleClear") : t("impactTitleDelete"));
const intro = computed(() => props.action === "clear" ? t("impactIntroClear") : t("impactIntroDelete"));
const target = computed(() => {
  const value = props.thread?.title?.trim();
  return value || (zh.value ? "此会话" : "This thread");
});
const irreversible = computed(() => props.action === "delete");
const confirmLabel = computed(() => props.action === "clear"
  ? (confirming.value ? t("impactClearing") : t("impactConfirmClear"))
  : (confirming.value ? t("impactDeleting") : t("impactConfirmDelete")));
const working = computed(() => confirming.value || loading.value);

function close(): void {
  if (confirming.value) return;
  emit("close");
}

/** Escape only lands while this dialog is the top layer, which keeps it above a nested confirm. */
function escapeLayer(): boolean {
  close();
  return true;
}

function reset(): void {
  epoch += 1;
  impact.value = null;
  loading.value = false;
  unavailable.value = false;
  error.value = null;
  lastErrorSource.value = null;
  confirming.value = false;
}

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  impact.value = null;
  error.value = null;
  lastErrorSource.value = null;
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
    else {
      error.value = cause instanceof Error ? cause.message : t("impactUnavailable");
      lastErrorSource.value = "load";
    }
  } finally {
    if (current === epoch) loading.value = false;
  }
}

async function confirm(): Promise<void> {
  if (confirming.value) return;
  const current = ++epoch;
  const account = props.store.accountEpoch();
  confirming.value = true;
  error.value = null;
  lastErrorSource.value = null;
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
    lastErrorSource.value = "confirm";
  } finally {
    if (current === epoch) confirming.value = false;
  }
}

function retry(): void {
  if (lastErrorSource.value === "confirm" || impact.value || !canPreviewImpact.value) void confirm();
  else void load();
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

const ImpactModalA11y = defineComponent({
  name: "ImpactModalA11y",
  props: {
    close: { type: Function as PropType<() => void>, required: true },
    options: { type: Object as PropType<ModalA11yOptions>, required: false },
  },
  setup(componentProps) {
    const panel = ref<HTMLElement | null>(null);
    useModalA11y(panel, componentProps.close, componentProps.options ?? {});
    onMounted(() => { panel.value = document.querySelector<HTMLElement>('[data-modal-panel="impact-dialog"]'); });
    return () => h("span", { style: "display: none", ariaHidden: true });
  },
});

</script>

<template>
  <Teleport v-if="open" to="body" disabled>
    <ImpactModalA11y
      :close="close"
      :options="{ onEscape: escapeLayer }"
    />
    <div class="impact-backdrop" data-test="thread-impact-dialog" @click.self="close">
      <section
        class="impact-dialog"
        data-modal-panel="impact-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
        :data-action="action"
        :aria-busy="confirming"
      >
        <div v-if="irreversible" class="impact-grabber" aria-hidden="true" />
        <header class="impact-header">
          <span class="impact-heading-icon" :class="irreversible ? 'is-danger-icon' : 'is-clear-icon'" aria-hidden="true">
            <AlertTriangle :size="17" />
          </span>
          <div class="impact-heading-text">
            <h2>{{ title }}</h2>
            <p class="impact-target" data-test="impact-target">
              <span>{{ target }}</span>
              <span class="impact-target-id">{{ scope.threadId }}</span>
            </p>
          </div>
          <button
            type="button"
            class="impact-close"
            data-test="impact-close"
            :aria-label="zh ? '关闭' : 'Close'"
            :title="zh ? '关闭' : 'Close'"
            :disabled="confirming"
            @click="close"
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>

        <div class="impact-body">
          <p class="impact-intro">{{ intro }}</p>
          <p v-if="irreversible" class="impact-warning" data-test="impact-irreversible">
            <AlertTriangle :size="13" aria-hidden="true" />
            {{ zh ? "此操作不可撤销。" : "This cannot be undone." }}
          </p>
          <p v-if="loading" class="impact-note" data-test="impact-loading">
            <LoaderCircle :size="13" class="spinning" /> {{ t("loading") }}
          </p>
          <p v-else-if="unavailable" class="impact-note" data-test="impact-unavailable">{{ t("impactUnavailable") }}</p>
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
          <p v-if="error" class="impact-note is-danger" role="alert" data-test="impact-error">{{ error }}</p>
          <div class="impact-icons" aria-hidden="true">
            <span><MessageSquare :size="12" /></span>
            <span><Paperclip :size="12" /></span>
            <span v-if="impact?.childTopicCount"><Archive :size="12" /></span>
          </div>
        </div>

        <footer class="impact-actions">
          <button type="button" class="impact-secondary" data-test="impact-cancel" :disabled="confirming" @click="close">{{ t("impactCancel") }}</button>
          <button
            v-if="error"
            type="button"
            class="impact-danger is-retry"
            data-test="impact-retry"
            :disabled="confirming || loading"
            @click="retry"
          >
            <LoaderCircle v-if="confirming" :size="13" class="spinning" />
            {{ zh ? "重试" : "Retry" }}
          </button>
          <button
            v-else
            type="button"
            class="impact-danger"
            data-test="impact-confirm"
            :disabled="confirming || loading"
            @click="confirm"
          >
            <LoaderCircle v-if="confirming" :size="13" class="spinning" />
            {{ confirmLabel }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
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
  max-height: min(calc(100dvh - 2rem), 42rem);
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, var(--bg) 55%, transparent);
  outline: none;
}
.impact-grabber { display: none; }
.impact-header {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  padding: 0.875rem 0.875rem 0.75rem 1rem;
  border-bottom: 1px solid var(--border);
}
.impact-heading-icon {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  place-items: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  color: var(--warning);
}
.impact-heading-icon.is-danger-icon {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.impact-heading-text { display: grid; gap: 0.1875rem; min-width: 0; }
.impact-header h2 { margin: 0; font-size: 1rem; line-height: 1.3; }
.impact-target { display: grid; gap: 0.0625rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; overflow-wrap: anywhere; }
.impact-target-id { font-family: var(--font-mono); font-size: 0.6875rem; opacity: 0.72; }
.impact-close {
  display: grid;
  flex: none;
  width: 2rem;
  height: 2rem;
  margin-left: auto;
  place-items: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  font: 400 1.25rem/1 inherit;
  cursor: pointer;
}
.impact-close:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.impact-close:disabled { opacity: 0.4; cursor: default; }
.is-danger { color: var(--danger); }
.impact-body { display: grid; gap: 0.75rem; padding: 1rem; }
.impact-intro, .impact-note { margin: 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.impact-note { display: flex; align-items: center; gap: 0.375rem; }
.impact-note.is-danger { color: var(--danger); }
.impact-warning {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
  margin: 0;
  border: 1px solid color-mix(in srgb, var(--danger) 24%, var(--border));
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--danger) 7%, transparent);
  padding: 0.5rem 0.625rem;
  color: var(--danger);
  font-size: 0.75rem;
  line-height: 1.4;
}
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
.impact-worktree-text { display: grid; gap: 0.125rem; min-width: 0; }
.impact-worktree code { color: var(--fg); font-family: var(--font-mono); font-size: 0.6875rem; overflow-wrap: anywhere; }
.impact-missing { color: var(--warning); }
.impact-icons { display: none; }
.impact-actions { display: flex; justify-content: flex-end; gap: 0.5rem; padding: 0.75rem 1rem; border-top: 1px solid var(--border); }
.impact-secondary, .impact-danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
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
.impact-danger.is-retry { border-color: var(--border); background: var(--surface); color: var(--fg); }
.impact-secondary:disabled, .impact-danger:disabled { opacity: 0.55; cursor: default; }
@media (max-width: 640px) {
  .impact-backdrop { align-items: end; padding: 0; }
  .impact-dialog {
    width: 100%;
    max-height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    border-bottom: 0;
    border-radius: 1.25rem 1.25rem 0 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  .impact-grabber {
    display: block;
    width: 2.25rem;
    height: 0.25rem;
    margin: 0.5rem auto 0;
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 20%, transparent);
  }
  .impact-header { padding: 0.75rem 0.75rem 0.75rem 0.875rem; }
  .impact-body { padding: 0.875rem; }
  .impact-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .impact-actions { position: sticky; bottom: 0; background: var(--surface); padding: 0.75rem 0.875rem; }
  .impact-secondary, .impact-danger { min-height: 2.75rem; }
  .impact-close { width: 2.75rem; height: 2.75rem; }
}
@media (pointer: coarse) {
  .impact-secondary, .impact-danger { min-height: 2.75rem; }
  .impact-close { width: 2.75rem; height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
@keyframes impact-spin { to { transform: rotate(360deg); } }
.spinning { animation: impact-spin 900ms linear infinite; }
</style>
