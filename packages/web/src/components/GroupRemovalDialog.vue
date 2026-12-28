<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, GitBranch, Layers3, LoaderCircle, ShieldCheck, Users, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import GroupAvatarStack from "./GroupAvatarStack.vue";
import { threadAvatarMembers } from "../lib/bot-avatar-state";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { groupRemovalImpact, type GroupRemovalImpact } from "../lib/bot-group-api";
import { useModalA11y } from "../lib/use-modal-a11y";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  removed: [mode: "archived" | "deleted"];
}>();

const { t, locale: i18nLocale } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const loading = ref(true);
const busy = ref<"archive" | "delete" | null>(null);
const error = ref("");
const errorMode = ref<"load" | "archive" | "delete">("load");
const impact = ref<GroupRemovalImpact | null>(null);
const needsPlugin = ref(false);
let epoch = 0;
let accountEpoch = 0;
let disposed = false;

const COPY = {
  en: {
    remove: "Delete Group",
    irreversible: "Permanent",
    topics: "Topics",
    members: "Running",
    worktrees: "Worktrees",
    retry: "Retry",
    removeFailed: "Deletion did not finish",
    loadFailed: "Could not check what this will change",
    workspace: "The shared workspace is not deleted with this Group.",
  },
  zh: {
    remove: "删除群组",
    irreversible: "不可撤销",
    topics: "话题",
    members: "运行中",
    worktrees: "工作树",
    retry: "重试",
    removeFailed: "删除没有完成",
    loadFailed: "无法检查删除会影响什么",
    workspace: "共享工作区不会随群组一起删除。",
  },
} as const;

const isZh = computed(() => (props.locale ?? i18nLocale.value ?? "").toLowerCase().startsWith("zh"));
const copy = computed(() => (isZh.value ? COPY.zh : COPY.en));
const removalIdentity = computed(() => `${props.scope.instanceId}:${props.scope.threadId}:${props.thread.id}`);
const pane = computed(() => props.store.pane(props.scope));
const members = computed(() => threadAvatarMembers(
  props.thread,
  pane.value?.thread?.id === props.thread.id ? pane.value.members : [],
  pane.value?.thread?.id === props.thread.id ? pane.value.events : [],
));
const disabledMembers = computed(() => members.value.filter((member) => member.enabled === false).length);
const canDelete = computed(() => Boolean(impact.value)
  && !needsPlugin.value
  && (impact.value?.worktreeCount ?? 0) === 0
  && (impact.value?.activeTurnCount ?? 0) === 0
  && (impact.value?.activeMemberCount ?? 0) === 0);

async function load(): Promise<void> {
  const current = ++epoch;
  accountEpoch = props.store.accountEpoch();
  loading.value = true;
  error.value = "";
  errorMode.value = "load";
  needsPlugin.value = false;
  try {
    const response = await groupRemovalImpact(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
    });
    if (current !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    if (response.ok) {
      impact.value = response.data;
    } else if (response.unavailable) {
      needsPlugin.value = true;
      const topicCount = props.store.threadsForKinds(props.scope.instanceId, ["topic"])
        .filter((thread) => thread.parentThreadId === props.thread.id).length;
      impact.value = {
        topicCount,
        activeMemberCount: props.store.activeTurn(props.scope) ? 1 : 0,
        activeTurnCount: props.store.activeTurn(props.scope) ? 1 : 0,
        worktreeCount: 0,
      };
    } else {
      throw new Error(response.message);
    }
  } catch (cause) {
    if (current === epoch && accountEpoch === props.store.accountEpoch()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      errorMode.value = "load";
    }
  } finally {
    if (current === epoch) loading.value = false;
  }
}
onMounted(() => void load());
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
watch(removalIdentity, () => {
  impact.value = null;
  busy.value = null;
  error.value = "";
  errorMode.value = "load";
  needsPlugin.value = false;
  void load();
});

function close(): void {
  if (busy.value) return;
  epoch += 1;
  emit("close");
}
useModalA11y(dialog, close, { onEscape: () => Boolean(busy.value) });

async function archive(): Promise<void> {
  if (busy.value || loading.value) return;
  busy.value = "archive";
  error.value = "";
  const current = epoch;
  const account = props.store.accountEpoch();
  const scope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
  const threadId = props.thread.id;
  const revision = props.thread.revision;
  let stale = false;
  const stillCurrent = (): boolean => !disposed && current === epoch && account === props.store.accountEpoch()
    && scope.instanceId === props.scope.instanceId && scope.threadId === props.scope.threadId
    && threadId === props.thread.id;
  const assertAlive = (): void => {
    if (!stillCurrent()) {
      stale = true;
      throw new Error("stale removal");
    }
  };
  try {
    await props.store.archiveThread(scope, true, revision);
    assertAlive();
    emit("removed", "archived");
    emit("close");
  } catch (cause) {
    if (!stale && stillCurrent()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      errorMode.value = "archive";
    }
  } finally {
    if (current === epoch) busy.value = null;
  }
}

async function remove(): Promise<void> {
  if (busy.value || !canDelete.value) return;
  busy.value = "delete";
  error.value = "";
  const current = epoch;
  const account = props.store.accountEpoch();
  const scope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
  const threadId = props.thread.id;
  const revision = props.thread.revision;
  let stale = false;
  const stillCurrent = (): boolean => !disposed && current === epoch && account === props.store.accountEpoch()
    && scope.instanceId === props.scope.instanceId && scope.threadId === props.scope.threadId
    && threadId === props.thread.id;
  const assertAlive = (): void => {
    if (!stillCurrent()) {
      stale = true;
      throw new Error("stale removal");
    }
  };
  try {
    await props.store.deleteThread(scope, "delete", revision);
    await props.store.loadThreads({ instanceId: scope.instanceId, kind: "topic" }).catch(() => undefined);
    assertAlive();
    emit("removed", "deleted");
    emit("close");
  } catch (cause) {
    if (!stale && stillCurrent()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      errorMode.value = "delete";
    }
  } finally {
    if (current === epoch) busy.value = null;
  }
}

function retry(): void {
  if (busy.value) return;
  if (errorMode.value === "archive") void archive();
  else if (errorMode.value === "delete") void remove();
  else void load();
}
</script>

<template>
  <Teleport to="body">
    <div class="group-removal-scrim" data-test="group-removal-dialog" @click.self="close">
      <section
        ref="dialog"
        class="group-removal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="group-removal-title"
        aria-describedby="group-removal-description"
        :aria-busy="busy ? 'true' : 'false'"
        tabindex="-1"
      >
        <header class="group-removal-header">
          <div class="group-removal-identity">
            <span class="group-removal-avatar" data-test="group-removal-avatar">
              <GroupAvatarStack
                :bots="members"
                :size="48"
                :name="thread.title ?? thread.id"
                :total-count="members.length"
                :disabled-count="disabledMembers"
                decorative
              />
            </span>
            <div class="group-removal-heading">
              <p class="group-removal-kicker">{{ copy.remove }}</p>
              <h2 id="group-removal-title">{{ thread.title ?? thread.id }}</h2>
              <p id="group-removal-description" class="group-removal-description">{{ t('group.manage.deleteBotsKept') }}</p>
              <span class="group-removal-risk"><AlertTriangle :size="11" />{{ copy.irreversible }}</span>
            </div>
          </div>
          <button
            type="button"
            class="group-removal-icon"
            :aria-label="t('common.close')"
            data-test="group-removal-close"
            :disabled="Boolean(busy)"
            @click="close"
          ><X :size="17" /></button>
        </header>

        <p v-if="loading" class="group-removal-loading" data-test="group-removal-loading">
          <LoaderCircle :size="15" class="spinning" />{{ t('bot.removal.loading') }}
        </p>

        <template v-else-if="impact">
          <div class="group-removal-impact" data-test="group-removal-impact">
            <div class="group-removal-metrics">
              <div class="group-removal-metric">
                <Layers3 :size="14" aria-hidden="true" />
                <strong>{{ impact.topicCount }}</strong>
                <span>{{ copy.topics }}</span>
              </div>
              <div class="group-removal-metric" :class="{ 'is-active': impact.activeMemberCount > 0 || impact.activeTurnCount > 0 }">
                <Users :size="14" aria-hidden="true" />
                <strong>{{ impact.activeMemberCount }}</strong>
                <span>{{ copy.members }}</span>
              </div>
              <div class="group-removal-metric" :class="{ 'is-warning': impact.worktreeCount > 0 }">
                <GitBranch :size="14" aria-hidden="true" />
                <strong>{{ impact.worktreeCount }}</strong>
                <span>{{ copy.worktrees }}</span>
              </div>
            </div>
            <ul class="group-removal-consequences">
              <li>{{ t('group.manage.deleteTopics', { count: impact.topicCount }) }}</li>
              <li v-if="impact.activeTurnCount || impact.activeMemberCount">{{ t('group.manage.deleteRuns') }}</li>
              <li>{{ t('group.manage.deleteWorktrees') }}</li>
            </ul>
          </div>

          <p class="group-removal-workspace" data-test="group-removal-workspace">
            <ShieldCheck :size="14" aria-hidden="true" />{{ copy.workspace }}
          </p>

          <p v-if="!canDelete" class="group-removal-warning" data-test="group-removal-worktrees">
            <AlertTriangle :size="14" />{{ needsPlugin ? t('group.manage.deleteNeedsPlugin') : (impact.worktreeCount ?? 0) > 0 ? t('bot.topic.worktreeWarning') : t('group.manage.deleteRuns') }}
          </p>
        </template>

        <div v-if="error" class="group-removal-error" role="alert" data-test="group-removal-error">
          <AlertTriangle :size="15" aria-hidden="true" />
          <div class="group-removal-error-copy">
            <strong>{{ errorMode === "load" ? copy.loadFailed : copy.removeFailed }}</strong>
            <p>{{ error }}</p>
            <button type="button" class="group-removal-retry" data-test="group-removal-retry" :disabled="Boolean(busy)" @click="retry">
              <LoaderCircle v-if="busy" :size="13" class="spinning" />{{ copy.retry }}
            </button>
          </div>
        </div>

        <footer class="group-removal-actions">
          <button type="button" class="group-removal-secondary" data-test="group-removal-cancel" :disabled="Boolean(busy)" @click="close">{{ t('common.cancel') }}</button>
          <button v-if="errorMode !== 'archive' || !error" type="button" class="group-removal-secondary" data-test="group-removal-archive" :disabled="Boolean(busy) || loading" @click="archive">
            <LoaderCircle v-if="busy === 'archive'" :size="14" class="spinning" />{{ t('bot.topic.archive') }}
          </button>
          <button v-if="errorMode !== 'delete' || !error" type="button" class="group-removal-danger" data-test="group-removal-delete" :disabled="Boolean(busy) || loading || !canDelete" @click="remove">
            <LoaderCircle v-if="busy === 'delete'" :size="14" class="spinning" />{{ t('group.manage.delete') }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.group-removal-scrim {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  overflow: auto;
  padding: 1rem;
  background: var(--scrim);
  animation: group-removal-scrim-in 0.16s ease-out both;
}
.group-removal-dialog {
  width: min(32rem, 100%);
  max-height: min(86vh, 48rem);
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border);
  border-radius: 1.125rem;
  background: var(--surface);
  padding: 1.125rem;
  box-shadow: var(--shadow-dialog);
  animation: group-removal-dialog-in 0.2s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}
.group-removal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.group-removal-identity {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: 0.75rem;
}
.group-removal-avatar { display: grid; flex: none; place-items: center; }
.group-removal-heading { min-width: 0; }
.group-removal-kicker {
  margin: 0 0 0.125rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.group-removal-heading h2 {
  margin: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 650;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.group-removal-description {
  margin: 0.25rem 0 0;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.group-removal-risk {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  margin-top: 0.375rem;
  border-radius: 999px;
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  padding: 0.125rem 0.5rem;
  color: var(--danger);
  font-size: 0.6875rem;
  font-weight: 600;
}
.group-removal-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.group-removal-icon:hover:not(:disabled) { background: color-mix(in srgb, var(--fg) 7%, transparent); }
.group-removal-icon:disabled { opacity: 0.4; cursor: default; }
.group-removal-loading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin: 1.25rem 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.group-removal-impact { margin-top: 1rem; }
.group-removal-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
}
.group-removal-metric {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  column-gap: 0.375rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--bg);
  padding: 0.625rem 0.75rem;
  color: var(--fg-muted);
}
.group-removal-metric svg { grid-row: span 2; }
.group-removal-metric strong {
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 650;
  line-height: 1.15;
}
.group-removal-metric span { font-size: 0.6875rem; line-height: 1.25; }
.group-removal-metric.is-active {
  border-color: color-mix(in srgb, var(--warning) 35%, var(--border));
  background: color-mix(in srgb, var(--warning) 8%, var(--bg));
}
.group-removal-metric.is-active strong { color: var(--warning); }
.group-removal-metric.is-warning {
  border-color: color-mix(in srgb, var(--danger) 30%, var(--border));
  background: color-mix(in srgb, var(--danger) 7%, var(--bg));
}
.group-removal-metric.is-warning strong { color: var(--danger); }
.group-removal-consequences {
  display: grid;
  gap: 0.375rem;
  margin: 0.5rem 0 0;
  padding-left: 1.125rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.group-removal-workspace {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
  margin: 0.75rem 0 0;
  border-radius: 0.5rem;
  background: var(--bg);
  padding: 0.5rem 0.625rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.group-removal-workspace svg,
.group-removal-warning svg { flex: none; margin-top: 0.0625rem; }
.group-removal-warning {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
  margin: 0.75rem 0 0;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--warning) 10%, transparent);
  padding: 0.5rem 0.625rem;
  color: var(--warning);
  font-size: 0.75rem;
  line-height: 1.45;
}
.group-removal-error {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin-top: 1rem;
  border: 1px solid color-mix(in srgb, var(--danger) 28%, var(--border));
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  padding: 0.625rem 0.75rem;
  color: var(--danger);
  font-size: 0.75rem;
  line-height: 1.45;
  animation: group-removal-error-in 0.18s ease-out both;
}
.group-removal-error > svg { flex: none; margin-top: 0.0625rem; }
.group-removal-error-copy { display: grid; min-width: 0; gap: 0.375rem; }
.group-removal-error-copy strong { font-size: 0.75rem; font-weight: 650; }
.group-removal-error-copy p { margin: 0; overflow-wrap: anywhere; }
.group-removal-retry {
  justify-self: start;
  display: inline-flex;
  min-height: 1.875rem;
  align-items: center;
  gap: 0.25rem;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border));
  border-radius: 0.5rem;
  background: var(--surface);
  padding: 0 0.625rem;
  color: var(--danger);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.group-removal-retry:disabled { opacity: 0.55; cursor: default; }
.group-removal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1.125rem;
}
.group-removal-actions button {
  display: inline-flex;
  min-height: 2.25rem;
  align-items: center;
  justify-content: center;
  gap: 0.3125rem;
  border-radius: 0.5625rem;
  padding: 0 0.9375rem;
  font: inherit;
  font-size: 0.8125rem;
  font-weight: 550;
  cursor: pointer;
}
.group-removal-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.group-removal-danger { border: 1px solid color-mix(in srgb, var(--danger) 42%, var(--border)); background: color-mix(in srgb, var(--danger) 8%, transparent); color: var(--danger); }
.group-removal-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 14%, transparent); }
.group-removal-actions button:disabled { opacity: 0.5; cursor: default; }
.spinning { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes group-removal-scrim-in { from { opacity: 0; } }
@keyframes group-removal-dialog-in { from { opacity: 0; transform: translateY(6px) scale(0.985); } }
@keyframes group-removal-error-in { from { opacity: 0; transform: translateY(-3px); } }
@media (max-width: 600px) {
  .group-removal-scrim { place-items: end center; padding: 0; }
  .group-removal-dialog {
    width: 100%;
    max-height: 92vh;
    border-radius: 1.25rem 1.25rem 0 0;
    padding: 1rem calc(1rem + env(safe-area-inset-left)) calc(1rem + env(safe-area-inset-bottom));
    transform-origin: 50% 100%;
  }
  .group-removal-icon { width: 2.75rem; height: 2.75rem; }
  .group-removal-actions { flex-wrap: wrap; }
  .group-removal-actions button { min-height: 2.75rem; flex: 1 1 0; }
  .group-removal-retry { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .group-removal-scrim,
  .group-removal-dialog,
  .group-removal-error,
  .spinning { animation: none; }
}
</style>
