<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, LoaderCircle, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import {
  botRemovalImpact,
  normalizeBotRemovalResult,
  removeBot,
  type BotRemovalImpact,
  type BotRemovalOptions,
  type BotRemovalResult,
  type WorkspaceHandle,
} from "../lib/bot-group-api";
import { useModalA11y } from "../lib/use-modal-a11y";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  removed: [result: BotRemovalResult];
}>();

const { t } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const loading = ref(true);
const removing = ref(false);
const error = ref("");
const warnings = ref<string[]>([]);
const result = ref<BotRemovalResult | null>(null);
const succeeded = ref(false);
const impact = ref<BotRemovalImpact | null>(null);
const needsPlugin = ref(false);
const topics = ref<NonNullable<BotRemovalOptions["topics"]>>("keep");
const detachGroups = ref(true);
const deleteWorkspace = ref(false);
let epoch = 0;
let accountEpoch = 0;
let disposed = false;

const workspace = computed<WorkspaceHandle | undefined>(() => impact.value?.workspace);
const canDeleteWorkspace = computed(() => workspace.value?.managed === true
  && workspace.value.inUse !== true
  && (workspace.value.occupiedByThreads ?? 0) === 0);
const workspaceBusy = computed(() => workspace.value?.managed === true
  && (workspace.value.inUse === true || (workspace.value.occupiedByThreads ?? 0) > 0));
const groupsBlocked = computed(() => !needsPlugin.value && Boolean(impact.value?.groups.length) && !detachGroups.value);
const confirmDisabled = computed(() => loading.value
  || removing.value
  || succeeded.value
  || !impact.value
  || groupsBlocked.value);

function close(): void {
  if (removing.value) return;
  epoch += 1;
  if (succeeded.value && result.value) emit("removed", result.value);
  emit("close");
}
useModalA11y(dialog, close);

async function fallbackImpact(): Promise<BotRemovalImpact> {
  const instanceId = props.scope.instanceId;
  await reloadThreadLists();
  const topicsForBot = props.store.threadsForKinds(instanceId, ["topic"])
    .filter((thread) => thread.parentThreadId === props.thread.id);
  const groupThreads = props.store.threadsForKinds(instanceId, ["group"]);
  if (!props.thread.profileId && groupThreads.length) throw new Error(t("bot.removal.safetyBlocked"));
  const listedGroups = groupThreads.filter((thread) => {
    const settings = thread.settings as Record<string, unknown> | undefined;
    const listed = Array.isArray(settings?.members) ? settings.members : [];
    return listed.some((entry) => {
      if (typeof entry !== "object" || entry === null) return false;
      const profileId = (entry as { profileId?: unknown }).profileId;
      return props.thread.profileId !== undefined && profileId === props.thread.profileId;
    });
  });
  const unresolved = groupThreads.filter((thread) => !listedGroups.includes(thread));
  const loaded = await Promise.all(unresolved.map(async (thread) => {
    const members = await props.store.loadMembers({ instanceId, threadId: thread.id });
    return members.some((member) => member.profileId === props.thread.profileId) ? thread : null;
  }));
  const groups = [...listedGroups, ...loaded.filter((thread) => thread !== null)]
    .map((thread) => ({ threadId: thread.id, title: thread.title ?? thread.id }));
  const active = props.store.activeTurn(props.scope);
  const registered = props.store.workspacesFor(props.scope).find((entry) => entry.id === props.thread.workspaceId);
  return {
    topicCount: topicsForBot.length,
    groups,
    activeTurnCount: active ? 1 : 0,
    ...(registered ? {
      workspace: {
        id: registered.id,
        name: registered.name,
        cwd: registered.cwd,
        managed: false,
        inUse: false,
      } satisfies WorkspaceHandle,
    } : {}),
  };
}

async function reloadThreadLists(): Promise<void> {
  await Promise.allSettled((["direct", "group", "topic"] as const).map((kind) => props.store.loadThreads({
    instanceId: props.scope.instanceId,
    kind,
  })));
}

async function load(): Promise<void> {
  const current = ++epoch;
  accountEpoch = props.store.accountEpoch();
  loading.value = true;
  error.value = "";
  needsPlugin.value = false;
  try {
    const response = await botRemovalImpact(props.store, {
      instanceId: props.scope.instanceId,
      threadId: props.scope.threadId,
    });
    if (current !== epoch || accountEpoch !== props.store.accountEpoch()) return;
    if (response.ok) {
      impact.value = response.data;
    } else if (response.unavailable) {
      const local = await fallbackImpact();
      if (current !== epoch || accountEpoch !== props.store.accountEpoch()) return;
      needsPlugin.value = true;
      impact.value = local;
    } else {
      throw new Error(response.message);
    }
    deleteWorkspace.value = false;
  } catch (cause) {
    if (current === epoch) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (current === epoch) loading.value = false;
  }
}
onMounted(() => void load());
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
});
watch(() => [props.scope.instanceId, props.scope.threadId], () => {
  impact.value = null;
  succeeded.value = false;
  result.value = null;
  warnings.value = [];
  needsPlugin.value = false;
  topics.value = "keep";
  detachGroups.value = true;
  deleteWorkspace.value = false;
  void load();
});

async function archiveOnly(revision: number): Promise<void> {
  await props.store.archiveThread(props.scope, true, revision);
}

function archivedValue(): BotRemovalResult {
  return {
    removed: false,
    archived: true,
    topicsArchived: 0,
    topicsDeleted: 0,
    groupsDetached: 0,
    workspaceDeleted: false,
    warnings: [],
  };
}

async function confirm(): Promise<void> {
  if (confirmDisabled.value) return;
  removing.value = true;
  error.value = "";
  warnings.value = [];
  const scope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
  const account = props.store.accountEpoch();
  const revision = props.thread.revision;
  const token = epoch;
  let stale = false;
  const assertAlive = (): void => {
    if (disposed || token !== epoch || account !== props.store.accountEpoch()
      || scope.instanceId !== props.scope.instanceId || scope.threadId !== props.scope.threadId) {
      stale = true;
      throw new Error("stale removal");
    }
  };
  const assertCanStart = (): void => {
    assertAlive();
    if (props.thread.revision !== revision) {
      stale = true;
      throw new Error("stale removal");
    }
  };
  try {
    assertCanStart();
    let value: BotRemovalResult;
    if (needsPlugin.value) {
      await archiveOnly(revision);
      assertAlive();
      value = archivedValue();
    } else {
      const response = await removeBot(props.store, {
        ...scope,
        topics: topics.value,
        detachGroups: detachGroups.value,
        deleteWorkspace: canDeleteWorkspace.value && deleteWorkspace.value,
      });
      assertAlive();
      if (response.ok) {
        value = normalizeBotRemovalResult(response.data);
      } else if (response.unavailable) {
        // Without the lifecycle plugin we cannot prove that the 50-item page
        // contains every child Topic, and a core delete would cascade over
        // Topics the user chose to keep. Archive is the only safe action.
        needsPlugin.value = true;
        await archiveOnly(revision);
        assertAlive();
        value = archivedValue();
      } else {
        throw new Error(response.message);
      }
    }
    await reloadThreadLists();
    assertAlive();
    result.value = value;
    warnings.value = value.warnings;
    succeeded.value = true;
  } catch (cause) {
    if (!stale) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    removing.value = false;
  }
}

function summary(): string {
  const value = result.value;
  if (!value) return "";
  const lines: string[] = [value.archived && !value.removed ? t("bot.removal.archived") : t("bot.removal.removed")];
  if (value.topicsArchived) lines.push(t("bot.topic.archive") + `: ${value.topicsArchived}`);
  if (value.topicsDeleted) lines.push(t("bot.topic.delete") + `: ${value.topicsDeleted}`);
  if (value.groupsDetached) lines.push(t("group.panel.title") + `: ${value.groupsDetached}`);
  if (value.workspaceDeleted) lines.push(t("bot.fields.dedicatedWorkspace") + ": 1");
  return lines.join(" · ");
}
</script>

<template>
  <Teleport to="body">
    <div class="bot-removal-scrim" data-test="bot-removal-dialog">
      <section
        ref="dialog"
        class="bot-removal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-removal-title"
        tabindex="-1"
      >
        <header class="bot-removal-header">
          <div>
            <h2 id="bot-removal-title">{{ t('bot.removal.title', { name: thread.title }) }}</h2>
            <p>{{ t('bot.removal.body') }}</p>
          </div>
          <button type="button" class="bot-removal-icon" data-test="bot-removal-close" :aria-label="t('bot.removal.close')" @click="close"><X :size="16" /></button>
        </header>

        <div v-if="loading" class="bot-removal-loading" data-test="bot-removal-loading">
          <LoaderCircle :size="16" class="spinning" />{{ t('bot.removal.loading') }}
        </div>

        <template v-else-if="impact">
          <p v-if="!succeeded" class="bot-removal-impact" data-test="bot-removal-impact">
            {{ impact.topicCount }} {{ t('bot.topic.label') }} · {{ impact.groups.length }} {{ t('group.panel.title') }} ·
            {{ impact.activeTurnCount }} {{ t('bot.run.running') }}
          </p>

          <fieldset v-if="!succeeded && !needsPlugin" class="bot-removal-fieldset" data-test="bot-removal-topics">
            <legend>{{ t('bot.topic.label') }}</legend>
            <label><input v-model="topics" type="radio" value="keep" />{{ t('bot.removal.topicsKeep') }}</label>
            <label><input v-model="topics" type="radio" value="archive" />{{ t('bot.removal.topicsArchive') }}</label>
            <label><input v-model="topics" type="radio" value="delete" />{{ t('bot.removal.topicsDelete') }}</label>
          </fieldset>

          <label v-if="!succeeded && !needsPlugin && impact.groups.length" class="bot-removal-check" data-test="bot-removal-detach-groups">
            <input v-model="detachGroups" type="checkbox" />
            <span>{{ t('bot.removal.detachGroups') }}</span>
          </label>
          <p v-if="!succeeded && !needsPlugin && impact.groups.length" class="bot-removal-list" data-test="bot-removal-groups">
            {{ impact.groups.map((group) => group.title).join(', ') }}
          </p>
          <p v-if="!succeeded && needsPlugin" class="bot-removal-warning" data-test="bot-removal-plugin-required">{{ t('bot.removal.pluginRequired') }}</p>
          <p v-if="groupsBlocked" class="bot-removal-warning">{{ t('bot.removal.groupMany', { title: impact.groups[0]?.title ?? '' }) }}</p>

          <label v-if="!succeeded && !needsPlugin && canDeleteWorkspace" class="bot-removal-check" data-test="bot-removal-delete-workspace">
            <input v-model="deleteWorkspace" type="checkbox" />
            <span>{{ t('bot.removal.workspace') }}</span>
          </label>
          <p v-else-if="!succeeded && !needsPlugin && workspaceBusy" class="bot-removal-warning" data-test="bot-removal-workspace-in-use">{{ t('bot.removal.workspaceInUse') }}</p>

          <div v-if="succeeded" class="bot-removal-result" data-test="bot-removal-result">
            <strong>{{ summary() }}</strong>
            <ul v-if="warnings.length" data-test="bot-removal-warnings">
              <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
            </ul>
          </div>

          <p v-if="!succeeded && !needsPlugin && impact.activeTurnCount" class="bot-removal-warning" data-test="bot-removal-active">
            <AlertTriangle :size="14" />{{ t('bot.removal.activeTurnWarning') }}
          </p>
        </template>

        <p v-if="error" class="bot-removal-error" role="alert" data-test="bot-removal-error">{{ error }}</p>

        <footer class="bot-removal-actions">
          <button v-if="!succeeded" type="button" class="bot-removal-secondary" @click="close">{{ t('common.cancel') }}</button>
          <button v-if="!succeeded" type="button" class="bot-removal-danger" data-test="bot-removal-confirm" :disabled="confirmDisabled" @click="confirm">
            <LoaderCircle v-if="removing" :size="14" class="spinning" />{{ needsPlugin ? t('bot.topic.archive') : t('bot.removal.confirm') }}
          </button>
          <button v-else type="button" class="bot-removal-primary" data-test="bot-removal-done" @click="close">{{ t('bot.removal.close') }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.bot-removal-scrim { position: fixed; inset: 0; z-index: 80; display: grid; place-items: center; padding: 1rem; background: rgb(0 0 0 / 0.38); }
.bot-removal-dialog { width: min(31rem, 100%); max-height: min(82vh, 46rem); overflow: auto; border: 1px solid var(--border); border-radius: 1rem; background: var(--surface); padding: 1rem; box-shadow: 0 24px 80px rgb(0 0 0 / 0.3); }
.bot-removal-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
.bot-removal-header h2 { margin: 0; font-size: 1.0625rem; }
.bot-removal-header p { margin: 0.375rem 0 0; color: var(--fg-muted); font-size: 0.8125rem; line-height: 1.5; }
.bot-removal-icon { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.bot-removal-icon:hover { background: color-mix(in srgb, var(--fg) 7%, transparent); }
.bot-removal-loading { display: flex; align-items: center; gap: 0.5rem; padding: 1rem 0; color: var(--fg-muted); font-size: 0.8125rem; }
.bot-removal-impact { margin: 0.875rem 0 0; color: var(--fg-muted); font-size: 0.75rem; }
.bot-removal-fieldset { display: grid; gap: 0.375rem; margin: 0.875rem 0 0; border: 0; padding: 0; }
.bot-removal-fieldset legend { margin-bottom: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; }
.bot-removal-fieldset label, .bot-removal-check { display: flex; align-items: center; gap: 0.5rem; font-size: 0.8125rem; }
.bot-removal-check { margin-top: 0.75rem; }
.bot-removal-list { margin: 0.25rem 0 0 1.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.bot-removal-warning { display: flex; align-items: flex-start; gap: 0.375rem; margin: 0.75rem 0 0; border-radius: 0.5rem; background: color-mix(in srgb, var(--warning, #b7791f) 10%, transparent); padding: 0.5rem 0.625rem; color: var(--warning, #8a5a00); font-size: 0.75rem; line-height: 1.45; }
.bot-removal-result { display: grid; gap: 0.5rem; margin-top: 0.875rem; border-radius: 0.625rem; background: color-mix(in srgb, var(--success, #2f855a) 9%, transparent); padding: 0.75rem; font-size: 0.8125rem; }
.bot-removal-result ul { margin: 0; padding-left: 1rem; color: var(--fg-muted); font-size: 0.75rem; }
.bot-removal-error { margin: 0.75rem 0 0; border-radius: 0.5rem; background: color-mix(in srgb, var(--danger) 9%, transparent); padding: 0.5rem 0.625rem; color: var(--danger); font-size: 0.75rem; }
.bot-removal-actions { display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1rem; }
.bot-removal-actions button { min-height: 2rem; border-radius: 0.5rem; padding: 0 0.875rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.bot-removal-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.bot-removal-danger { border: 1px solid var(--danger); background: var(--danger); color: #fff; }
.bot-removal-danger:disabled { opacity: 0.5; cursor: default; }
.bot-removal-primary { border: 1px solid var(--accent); background: var(--accent); color: #fff; }
.spinning { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 600px) { .bot-removal-scrim { place-items: end center; padding: 0; } .bot-removal-dialog { width: 100%; border-radius: 1rem 1rem 0 0; max-height: 90vh; } }
</style>
