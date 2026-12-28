<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, FolderLock, Layers3, LoaderCircle, ShieldCheck, Timer, Users, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotAvatar from "./BotAvatar.vue";
import { avatarForThread } from "../lib/bot-avatar-state";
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

const { t, locale: i18nLocale } = useI18n();
const dialog = ref<HTMLElement | null>(null);
const loading = ref(true);
const removing = ref(false);
const error = ref("");
const errorMode = ref<"load" | "remove">("load");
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

const COPY = {
  en: {
    remove: "Remove bot",
    irreversible: "Permanent",
    topics: "Topics",
    groups: "Groups",
    running: "Running",
    groupsHeading: "Groups it belongs to",
    workspace: "Workspace",
    workspaceHint: "Kept by default. Tick to delete it together with the bot.",
    publicWorkspace: "This is a public workspace. It is never deleted with the bot.",
    removeFailed: "Removal did not finish",
    loadFailed: "Could not check what removal will change",
    retry: "Retry",
  },
  zh: {
    remove: "移除 Bot",
    irreversible: "不可撤销",
    topics: "话题",
    groups: "群聊",
    running: "运行中",
    groupsHeading: "所在群聊",
    workspace: "工作区",
    workspaceHint: "默认保留；勾选后会随 Bot 一起删除。",
    publicWorkspace: "这是公共工作区，绝不会随 Bot 一起删除。",
    removeFailed: "移除没有完成",
    loadFailed: "无法检查移除会影响什么",
    retry: "重试",
  },
} as const;

const isZh = computed(() => (props.locale ?? i18nLocale.value ?? "").toLowerCase().startsWith("zh"));
const copy = computed(() => (isZh.value ? COPY.zh : COPY.en));
const removalIdentity = computed(() => `${props.scope.instanceId}:${props.scope.threadId}:${props.thread.id}`);
const avatar = computed(() => avatarForThread(props.thread));
const workspace = computed<WorkspaceHandle | undefined>(() => impact.value?.workspace);
const workspaceName = computed(() => {
  const value = workspace.value;
  return value?.name || value?.path || value?.cwd || value?.workspaceId || value?.id || "";
});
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
useModalA11y(dialog, close, { onEscape: () => removing.value });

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
  errorMode.value = "load";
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
  succeeded.value = false;
  result.value = null;
  warnings.value = [];
  needsPlugin.value = false;
  topics.value = "keep";
  detachGroups.value = true;
  deleteWorkspace.value = false;
  removing.value = false;
  error.value = "";
  errorMode.value = "load";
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
  warnings.value = [];
  const scope = { instanceId: props.scope.instanceId, threadId: props.scope.threadId };
  const account = props.store.accountEpoch();
  const revision = props.thread.revision;
  const threadId = props.thread.id;
  const token = epoch;
  let stale = false;
  const stillCurrent = (): boolean => !disposed && token === epoch && account === props.store.accountEpoch()
    && scope.instanceId === props.scope.instanceId && scope.threadId === props.scope.threadId
    && threadId === props.thread.id;
  const assertAlive = (): void => {
    if (!stillCurrent()) {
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
    error.value = "";
    succeeded.value = true;
  } catch (cause) {
    if (!stale && stillCurrent()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      errorMode.value = "remove";
    }
  } finally {
    if (token === epoch) removing.value = false;
  }
}

function retry(): void {
  if (removing.value) return;
  if (errorMode.value === "remove") void confirm();
  else void load();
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
    <div class="bot-removal-scrim" data-test="bot-removal-dialog" @click.self="close">
      <section
        ref="dialog"
        class="bot-removal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-removal-title"
        aria-describedby="bot-removal-description"
        :aria-busy="removing ? 'true' : 'false'"
        tabindex="-1"
      >
        <header class="bot-removal-header">
          <div class="bot-removal-identity">
            <span class="bot-removal-avatar" data-test="bot-removal-avatar" aria-hidden="true">
              <BotAvatar :avatar="avatar" :name="thread.title ?? thread.id" :size="48" static />
            </span>
            <div class="bot-removal-heading">
              <p class="bot-removal-kicker">{{ copy.remove }}</p>
              <h2 id="bot-removal-title">{{ thread.title ?? thread.id }}</h2>
              <p id="bot-removal-description" class="bot-removal-description">{{ t('bot.removal.body') }}</p>
              <span class="bot-removal-risk"><AlertTriangle :size="11" />{{ copy.irreversible }}</span>
            </div>
          </div>
          <button
            type="button"
            class="bot-removal-icon"
            data-test="bot-removal-close"
            :aria-label="t('bot.removal.close')"
            :disabled="removing"
            @click="close"
          ><X :size="17" /></button>
        </header>

        <div v-if="loading" class="bot-removal-loading" data-test="bot-removal-loading">
          <LoaderCircle :size="16" class="spinning" />{{ t('bot.removal.loading') }}
        </div>

        <template v-else-if="impact">
          <template v-if="!succeeded">
            <div class="bot-removal-metrics" data-test="bot-removal-impact">
              <div class="bot-removal-metric">
                <Layers3 :size="14" aria-hidden="true" />
                <strong>{{ impact.topicCount }}</strong>
                <span>{{ copy.topics }}</span>
              </div>
              <div class="bot-removal-metric">
                <Users :size="14" aria-hidden="true" />
                <strong>{{ impact.groups.length }}</strong>
                <span>{{ copy.groups }}</span>
              </div>
              <div class="bot-removal-metric" :class="{ 'is-active': impact.activeTurnCount > 0 }">
                <Timer :size="14" aria-hidden="true" />
                <strong>{{ impact.activeTurnCount }}</strong>
                <span>{{ copy.running }}</span>
              </div>
            </div>

            <fieldset v-if="!needsPlugin" class="bot-removal-fieldset" data-test="bot-removal-topics">
              <legend>{{ t('bot.topic.label') }}</legend>
              <label><input v-model="topics" type="radio" value="keep" :disabled="removing" />{{ t('bot.removal.topicsKeep') }}</label>
              <label><input v-model="topics" type="radio" value="archive" :disabled="removing" />{{ t('bot.removal.topicsArchive') }}</label>
              <label><input v-model="topics" type="radio" value="delete" :disabled="removing" />{{ t('bot.removal.topicsDelete') }}</label>
            </fieldset>

            <section v-if="!needsPlugin && impact.groups.length" class="bot-removal-group-block">
              <p class="bot-removal-section-title">{{ copy.groupsHeading }}</p>
              <label class="bot-removal-check" data-test="bot-removal-detach-groups">
                <input v-model="detachGroups" type="checkbox" :disabled="removing" />
                <span>{{ t('bot.removal.detachGroups') }}</span>
              </label>
              <ul class="bot-removal-groups" data-test="bot-removal-groups">
                <li v-for="group in impact.groups" :key="group.threadId">{{ group.title }}</li>
              </ul>
            </section>

            <p v-if="needsPlugin" class="bot-removal-warning" data-test="bot-removal-plugin-required">{{ t('bot.removal.pluginRequired') }}</p>
            <p v-if="groupsBlocked" class="bot-removal-warning">{{ t('bot.removal.groupMany', { title: impact.groups[0]?.title ?? '' }) }}</p>

            <section v-if="!needsPlugin && workspace" class="bot-removal-workspace">
              <div class="bot-removal-workspace-heading">
                <FolderLock :size="15" aria-hidden="true" />
                <span>{{ copy.workspace }}</span>
                <span v-if="workspaceName" class="bot-removal-workspace-name" :title="workspaceName">{{ workspaceName }}</span>
              </div>
              <label v-if="canDeleteWorkspace" class="bot-removal-check" data-test="bot-removal-delete-workspace">
                <input v-model="deleteWorkspace" type="checkbox" :disabled="removing" />
                <span>
                  {{ t('bot.removal.workspace') }}
                  <small>{{ copy.workspaceHint }}</small>
                </span>
              </label>
              <p v-else-if="workspaceBusy" class="bot-removal-warning" data-test="bot-removal-workspace-in-use">
                <ShieldCheck :size="14" aria-hidden="true" />{{ t('bot.removal.workspaceInUse') }}
              </p>
              <p v-else class="bot-removal-workspace-protected" data-test="bot-removal-workspace-protected">
                <ShieldCheck :size="14" aria-hidden="true" />{{ copy.publicWorkspace }}
              </p>
            </section>

            <p v-if="impact.activeTurnCount" class="bot-removal-warning" data-test="bot-removal-active">
              <AlertTriangle :size="14" />{{ t('bot.removal.activeTurnWarning') }}
            </p>
          </template>

          <div v-if="succeeded" class="bot-removal-result" data-test="bot-removal-result">
            <strong>{{ summary() }}</strong>
            <ul v-if="warnings.length" data-test="bot-removal-warnings">
              <li v-for="warning in warnings" :key="warning">{{ warning }}</li>
            </ul>
          </div>
        </template>

        <div v-if="error" class="bot-removal-error" role="alert" data-test="bot-removal-error">
          <AlertTriangle :size="15" aria-hidden="true" />
          <div class="bot-removal-error-copy">
            <strong>{{ errorMode === "load" ? copy.loadFailed : copy.removeFailed }}</strong>
            <p>{{ error }}</p>
            <button type="button" class="bot-removal-retry" data-test="bot-removal-retry" :disabled="removing" @click="retry">
              <LoaderCircle v-if="removing" :size="13" class="spinning" />{{ copy.retry }}
            </button>
          </div>
        </div>

        <footer class="bot-removal-actions">
          <button v-if="!succeeded" type="button" class="bot-removal-secondary" data-test="bot-removal-cancel" :disabled="removing" @click="close">{{ t('common.cancel') }}</button>
          <button v-if="!succeeded && !error" type="button" class="bot-removal-danger" data-test="bot-removal-confirm" :disabled="confirmDisabled" @click="confirm">
            <LoaderCircle v-if="removing" :size="14" class="spinning" />{{ needsPlugin ? t('bot.topic.archive') : t('bot.removal.confirm') }}
          </button>
          <button v-else-if="succeeded" type="button" class="bot-removal-primary" data-test="bot-removal-done" @click="close">{{ t('bot.removal.close') }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.bot-removal-scrim {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  place-items: center;
  overflow: auto;
  padding: 1rem;
  background: var(--scrim);
  animation: bot-removal-scrim-in 0.16s ease-out both;
}
.bot-removal-dialog {
  width: min(32rem, 100%);
  max-height: min(86vh, 48rem);
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border);
  border-radius: 1.125rem;
  background: var(--surface);
  padding: 1.125rem;
  box-shadow: var(--shadow-dialog);
  animation: bot-removal-dialog-in 0.2s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}
.bot-removal-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}
.bot-removal-identity {
  display: flex;
  min-width: 0;
  align-items: flex-start;
  gap: 0.75rem;
}
.bot-removal-avatar {
  display: grid;
  flex: none;
  place-items: center;
}
.bot-removal-heading { min-width: 0; }
.bot-removal-kicker {
  margin: 0 0 0.125rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.bot-removal-heading h2 {
  margin: 0;
  overflow: hidden;
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 650;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bot-removal-description {
  margin: 0.25rem 0 0;
  color: var(--fg-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}
.bot-removal-risk {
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
.bot-removal-icon {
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
.bot-removal-icon:hover:not(:disabled) { background: color-mix(in srgb, var(--fg) 7%, transparent); }
.bot-removal-icon:disabled { opacity: 0.4; cursor: default; }
.bot-removal-loading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 1.25rem 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
.bot-removal-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
  margin-top: 1rem;
}
.bot-removal-metric {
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
.bot-removal-metric svg { grid-row: span 2; }
.bot-removal-metric strong {
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 650;
  line-height: 1.15;
}
.bot-removal-metric span { font-size: 0.6875rem; line-height: 1.25; }
.bot-removal-metric.is-active {
  border-color: color-mix(in srgb, var(--warning) 35%, var(--border));
  background: color-mix(in srgb, var(--warning) 8%, var(--bg));
}
.bot-removal-metric.is-active strong { color: var(--warning); }
.bot-removal-fieldset {
  display: grid;
  gap: 0.125rem;
  margin: 1rem 0 0;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  padding: 0.5rem 0.75rem 0.625rem;
}
.bot-removal-fieldset legend {
  padding: 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.bot-removal-fieldset label,
.bot-removal-check {
  display: flex;
  min-height: 2rem;
  align-items: center;
  gap: 0.5rem;
  color: var(--fg);
  font-size: 0.8125rem;
  line-height: 1.4;
}
.bot-removal-fieldset input,
.bot-removal-check input {
  width: 0.9375rem;
  height: 0.9375rem;
  margin: 0;
  accent-color: var(--accent);
}
.bot-removal-group-block { margin-top: 1rem; }
.bot-removal-section-title {
  margin: 0 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.bot-removal-check { margin-top: 0.25rem; }
.bot-removal-check small {
  display: block;
  margin-top: 0.125rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.4;
}
.bot-removal-groups {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin: 0.375rem 0 0 1.5rem;
  padding: 0;
  list-style: none;
}
.bot-removal-groups li {
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  padding: 0.125rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.bot-removal-workspace {
  margin-top: 1rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--bg);
  padding: 0.625rem 0.75rem;
}
.bot-removal-workspace-heading {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.375rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.bot-removal-workspace-name {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 400;
  letter-spacing: 0;
  text-overflow: ellipsis;
  text-transform: none;
  white-space: nowrap;
}
.bot-removal-workspace .bot-removal-check { margin-top: 0.375rem; }
.bot-removal-workspace-protected {
  display: flex;
  align-items: flex-start;
  gap: 0.375rem;
  margin: 0.375rem 0 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.45;
}
.bot-removal-workspace-protected svg,
.bot-removal-warning svg { flex: none; margin-top: 0.0625rem; }
.bot-removal-warning {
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
.bot-removal-result {
  display: grid;
  gap: 0.5rem;
  margin-top: 1rem;
  border: 1px solid color-mix(in srgb, var(--success) 22%, var(--border));
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--success) 8%, transparent);
  padding: 0.75rem;
  font-size: 0.8125rem;
}
.bot-removal-result ul { margin: 0; padding-left: 1rem; color: var(--fg-muted); font-size: 0.75rem; }
.bot-removal-error {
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
  animation: bot-removal-error-in 0.18s ease-out both;
}
.bot-removal-error > svg { flex: none; margin-top: 0.0625rem; }
.bot-removal-error-copy { display: grid; min-width: 0; gap: 0.375rem; }
.bot-removal-error-copy strong { font-size: 0.75rem; font-weight: 650; }
.bot-removal-error-copy p { margin: 0; overflow-wrap: anywhere; }
.bot-removal-retry {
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
.bot-removal-retry:disabled { opacity: 0.55; cursor: default; }
.bot-removal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1.125rem;
}
.bot-removal-actions button {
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
.bot-removal-secondary { border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
.bot-removal-danger { border: 1px solid color-mix(in srgb, var(--danger) 42%, var(--border)); background: color-mix(in srgb, var(--danger) 8%, transparent); color: var(--danger); }
.bot-removal-danger:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 14%, transparent); }
.bot-removal-primary { border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); }
.bot-removal-actions button:disabled { opacity: 0.5; cursor: default; }
.spinning { animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes bot-removal-scrim-in { from { opacity: 0; } }
@keyframes bot-removal-dialog-in { from { opacity: 0; transform: translateY(6px) scale(0.985); } }
@keyframes bot-removal-error-in { from { opacity: 0; transform: translateY(-3px); } }
@media (max-width: 600px) {
  .bot-removal-scrim { place-items: end center; padding: 0; }
  .bot-removal-dialog {
    width: 100%;
    max-height: 92vh;
    border-radius: 1.25rem 1.25rem 0 0;
    padding: 1rem calc(1rem + env(safe-area-inset-left)) calc(1rem + env(safe-area-inset-bottom));
    transform-origin: 50% 100%;
  }
  .bot-removal-icon { width: 2.75rem; height: 2.75rem; }
  .bot-removal-fieldset label,
  .bot-removal-check { min-height: 2.75rem; }
  .bot-removal-actions button { min-height: 2.75rem; flex: 1; }
  .bot-removal-retry { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .bot-removal-scrim,
  .bot-removal-dialog,
  .bot-removal-error,
  .spinning { animation: none; }
}
</style>
