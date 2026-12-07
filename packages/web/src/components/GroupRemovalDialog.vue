<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, LoaderCircle, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { groupRemovalImpact, type GroupRemovalImpact } from "../lib/bot-group-api";
import { useModalA11y } from "../lib/use-modal-a11y";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
}>();
const emit = defineEmits<{
  close: [];
  removed: [mode: "archived" | "deleted"];
}>();

const { t } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const loading = ref(true);
const busy = ref<"archive" | "delete" | null>(null);
const error = ref("");
const impact = ref<GroupRemovalImpact | null>(null);
const needsPlugin = ref(false);
let epoch = 0;
let accountEpoch = 0;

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
    if (current === epoch) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === epoch) loading.value = false;
  }
}
onMounted(() => void load());
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  impact.value = null;
  void load();
});

function close(): void {
  if (busy.value) return;
  epoch += 1;
  emit("close");
}
useModalA11y(dialog, close);

async function archive(): Promise<void> {
  if (busy.value) return;
  busy.value = "archive";
  error.value = "";
  try {
    await props.store.archiveThread(props.scope, true, props.thread.revision);
    emit("removed", "archived");
    emit("close");
    return;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = null;
  }
}

async function remove(): Promise<void> {
  if (busy.value || !canDelete.value) return;
  busy.value = "delete";
  error.value = "";
  try {
    await props.store.deleteThread(props.scope, "delete", props.thread.revision);
    await props.store.loadThreads({ instanceId: props.scope.instanceId, kind: "topic" }).catch(() => undefined);
    emit("removed", "deleted");
    emit("close");
    return;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="group-removal-scrim" data-test="group-removal-dialog">
      <section ref="dialog" class="group-removal-dialog" role="dialog" aria-modal="true" aria-labelledby="group-removal-title" tabindex="-1">
        <header class="group-removal-header">
          <div>
            <h2 id="group-removal-title">{{ t('group.manage.deleteConfirmTitle', { title: thread.title }) }}</h2>
            <p>{{ t('group.manage.deleteBotsKept') }}</p>
          </div>
          <button type="button" class="group-removal-icon" :aria-label="t('common.close')" data-test="group-removal-close" @click="close"><X :size="16" /></button>
        </header>

        <p v-if="loading" class="group-removal-loading"><LoaderCircle :size="15" class="spinning" />{{ t('bot.removal.loading') }}</p>
        <ul v-else-if="impact" class="group-removal-impact" data-test="group-removal-impact">
          <li>{{ t('group.manage.deleteTopics', { count: impact.topicCount }) }}</li>
          <li v-if="impact.activeTurnCount || impact.activeMemberCount">{{ t('group.manage.deleteRuns') }}</li>
          <li>{{ t('group.manage.deleteWorktrees') }}</li>
        </ul>

        <p v-if="impact && !canDelete" class="group-removal-warning" data-test="group-removal-worktrees">
          <AlertTriangle :size="14" />{{ needsPlugin ? t('group.manage.deleteNeedsPlugin') : (impact.worktreeCount ?? 0) > 0 ? t('bot.topic.worktreeWarning') : t('group.manage.deleteRuns') }}
        </p>
        <p v-if="error" class="group-removal-error" role="alert" data-test="group-removal-error">{{ error }}</p>

        <footer class="group-removal-actions">
          <button type="button" class="group-removal-secondary" data-test="group-removal-archive" :disabled="Boolean(busy) || loading" @click="archive">
            <LoaderCircle v-if="busy === 'archive'" :size="14" class="spinning" />{{ t('bot.topic.archive') }}
          </button>
          <button type="button" class="group-removal-danger" data-test="group-removal-delete" :disabled="Boolean(busy) || loading || !canDelete" @click="remove">
            <LoaderCircle v-if="busy === 'delete'" :size="14" class="spinning" />{{ t('group.manage.delete') }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.group-removal-scrim { position: fixed; inset: 0; z-index: 80; display: grid; place-items: center; padding: 1rem; background: rgb(0 0 0 / 0.38); }
.group-removal-dialog { width: min(31rem, 100%); border: 1px solid var(--border); border-radius: 1rem; background: var(--surface); padding: 1rem; box-shadow: 0 24px 80px rgb(0 0 0 / 0.3); }
.group-removal-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.group-removal-header h2 { margin: 0; font-size: 1.0625rem; }
.group-removal-header p { margin: 0.375rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.group-removal-icon { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.group-removal-loading { display: flex; align-items: center; gap: 0.375rem; margin: 1rem 0 0; color: var(--fg-muted); font-size: 0.8125rem; }
.group-removal-impact { display: grid; gap: 0.375rem; margin: 0.875rem 0 0; padding-left: 1.125rem; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.45; }
.group-removal-warning { display: flex; align-items: flex-start; gap: 0.375rem; margin: 0.875rem 0 0; border-radius: 0.5rem; background: color-mix(in srgb, var(--warning, #b7791f) 10%, transparent); padding: 0.5rem 0.625rem; color: var(--warning, #8a5a00); font-size: 0.75rem; }
.group-removal-error { margin: 0.75rem 0 0; color: var(--danger); font-size: 0.75rem; }
.group-removal-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
.group-removal-actions button { display: inline-flex; align-items: center; gap: 0.3125rem; min-height: 2rem; border-radius: 0.5rem; padding: 0 0.875rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.group-removal-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.group-removal-danger { border: 1px solid var(--danger); background: var(--danger); color: #fff; }
.group-removal-actions button:disabled { opacity: 0.5; cursor: default; }
.spinning { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 600px) { .group-removal-scrim { place-items: end center; padding: 0; } .group-removal-dialog { width: 100%; border-radius: 1rem 1rem 0 0; } }
</style>
