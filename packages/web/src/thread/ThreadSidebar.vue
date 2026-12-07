<script setup lang="ts">
import { computed, inject, onMounted, ref } from "vue";
import { Archive, FolderTree, Plus, RefreshCw, Search, SplitSquareHorizontal, Trash2 } from "lucide-vue-next";
import type { Thread, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "./store";
import { useThreadStore } from "./store";
import { adapterFor, creatableKinds as defaultCreatableKinds } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import PluginSlot from "./PluginSlot.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName, ensureInstanceNames } from "./instance-name";
import { avatarForThread, threadAvatarMembers } from "../lib/bot-avatar-state";
import BotAvatar from "../components/BotAvatar.vue";
import GroupAvatarStack, { type AvatarMember } from "../components/GroupAvatarStack.vue";

const props = defineProps<{
  store?: ThreadEngine;
  activeScope?: ThreadScope | null;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  open: [payload: { scope: ThreadScope; split: boolean }];
  create: [payload: { instanceId: string; kind: ThreadKind }];
}>();

const store: ThreadEngine = props.store ?? useThreadStore();
const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const createKinds = computed(() => pluginHost?.creatableKinds.value ?? defaultCreatableKinds());
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const search = ref("");
const archiveFilter = ref<"active" | "archived" | "all">("active");
const expanded = ref<Record<string, boolean>>({});
const renamingKey = ref<string | null>(null);
const renameDraft = ref("");
const deleteKey = ref<string | null>(null);
const createMenuFor = ref<string | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const listRevision = ref(0);

const instanceIds = computed(() => {
  const ids = new Set(store.data.remoteInstances.map((instance) => instance.instanceId));
  for (const list of Object.values(store.data.lists)) {
    if (list.query.instanceId) ids.add(list.query.instanceId);
  }
  return [...ids].sort();
});

const onlineIds = computed(() =>
  new Set(store.data.remoteInstances.filter((instance) => instance.online).map((instance) => instance.instanceId)),
);

function threadsFor(instanceId: string): Thread[] {
  void listRevision.value;
  const query = search.value.trim().toLowerCase();
  return store.threadsFor(instanceId).filter((thread) => {
    if (archiveFilter.value === "active" && thread.status !== "active") return false;
    if (archiveFilter.value === "archived" && thread.status !== "archived") return false;
    if (!query) return true;
    return thread.id.toLowerCase().includes(query)
      || (thread.title ?? "").toLowerCase().includes(query);
  });
}

function workspacesFor(instanceId: string) {
  return store.workspacesForInstance(instanceId);
}

function isExpanded(instanceId: string): boolean {
  return expanded.value[instanceId] !== false;
}

function toggleInstance(instanceId: string): void {
  expanded.value = { ...expanded.value, [instanceId]: !isExpanded(instanceId) };
}

function threadKey(instanceId: string, thread: Thread): string {
  return `${instanceId}:${thread.id}`;
}

function threadEvents(instanceId: string, thread: Thread) {
  return store.pane({ instanceId, threadId: thread.id })?.events ?? [];
}

function groupMembers(instanceId: string, thread: Thread): AvatarMember[] {
  const pane = store.pane({ instanceId, threadId: thread.id });
  return threadAvatarMembers(thread, pane?.members ?? [], pane?.events ?? []);
}

function groupDisabledCount(instanceId: string, thread: Thread): number {
  return groupMembers(instanceId, thread).filter((member) => member.enabled === false || member.retired === true).length;
}

function isActive(instanceId: string, thread: Thread): boolean {
  return props.activeScope?.instanceId === instanceId && props.activeScope.threadId === thread.id;
}

function open(instanceId: string, thread: Thread, split: boolean): void {
  emit("open", { scope: { instanceId, threadId: thread.id }, split });
}

function beginRename(instanceId: string, thread: Thread): void {
  renamingKey.value = threadKey(instanceId, thread);
  renameDraft.value = thread.title ?? "";
}

async function commitRename(instanceId: string, thread: Thread): Promise<void> {
  if (renamingKey.value !== threadKey(instanceId, thread)) return;
  const title = renameDraft.value.trim();
  renamingKey.value = null;
  if (!title || title === thread.title) return;
  try {
    await store.updateThread({ instanceId, threadId: thread.id }, { title });
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function toggleArchive(instanceId: string, thread: Thread): Promise<void> {
  deleteKey.value = null;
  try {
    await store.archiveThread(
      { instanceId, threadId: thread.id },
      thread.status !== "archived",
      thread.revision,
    );
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function confirmDelete(instanceId: string, thread: Thread): Promise<void> {
  const key = threadKey(instanceId, thread);
  if (deleteKey.value !== key) {
    deleteKey.value = key;
    return;
  }
  deleteKey.value = null;
  try {
    await store.deleteThread({ instanceId, threadId: thread.id }, "detach", thread.revision);
    listRevision.value += 1;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function chooseCreate(instanceId: string, kind: ThreadKind): void {
  createMenuFor.value = null;
  emit("create", { instanceId, kind });
}

async function refresh(): Promise<void> {
  loading.value = true;
  error.value = null;
  try {
    await store.loadRemoteInstances(true);
    await Promise.allSettled(instanceIds.value.flatMap((instanceId) => [
      store.loadThreads({ instanceId }),
      store.loadInstanceWorkspaces(instanceId),
    ]));
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
    listRevision.value += 1;
  }
}

onMounted(() => {
  void ensureInstanceNames(store);
  void refresh();
});

function kindLabel(kind: ThreadKind): string {
  if (kind === "session") return t("kindSession");
  if (kind === "direct") return t("kindDirect");
  if (kind === "group") return t("kindGroup");
  if (kind === "topic") return t("kindTopic");
  return pluginHost?.adapterFor(kind).fallbackTitle ?? adapterFor(kind).fallbackTitle;
}

function createLabel(item: { kind: ThreadKind; label: string; pluginId: string }): string {
  return item.pluginId === "builtin" ? kindLabel(item.kind) : item.label;
}
</script>

<template>
  <aside class="thread-sidebar" data-test="thread-sidebar">
    <header class="thread-sidebar-header">
      <div>
        <p class="thread-sidebar-eyebrow">{{ t('sidebarEyebrow') }}</p>
        <h2 class="thread-sidebar-title">{{ t('threads') }}</h2>
      </div>
      <button
        type="button"
        class="thread-sidebar-icon"
        data-test="thread-sidebar-refresh"
        :aria-label="t('refreshThreads')"
        :disabled="loading"
        @click="refresh"
      ><RefreshCw :size="16" :class="{ spinning: loading }" /></button>
    </header>

    <PluginSlot name="sidebar.top" :context="{ scope: activeScope ?? undefined }" />
    <PluginSlot name="sidebar.sections" :context="{ scope: activeScope ?? undefined }">
    <label class="thread-sidebar-search">
      <Search :size="15" aria-hidden="true" />
      <input
        v-model="search"
        data-test="thread-sidebar-search"
        type="search"
        :placeholder="t('searchThreads')"
        :aria-label="t('searchThreads')"
      />
    </label>

    <select v-model="archiveFilter" class="thread-sidebar-filter" data-test="thread-sidebar-filter" :aria-label="t('statusFilter')">
      <option value="active">{{ t('filterActive') }}</option>
      <option value="archived">{{ t('filterArchived') }}</option>
      <option value="all">{{ t('filterAll') }}</option>
    </select>

    <p v-if="error" class="thread-sidebar-error" role="alert">{{ error }}</p>

    <div v-if="instanceIds.length === 0 && !loading" class="thread-sidebar-empty" data-test="thread-sidebar-empty">
      {{ t('noInstances') }}
    </div>

    <div class="thread-sidebar-scroll">
      <section v-for="instanceId in instanceIds" :key="instanceId" class="thread-instance" :data-instance-id="instanceId">
        <div class="thread-instance-header">
          <button type="button" class="thread-instance-toggle" @click="toggleInstance(instanceId)">
            <span class="thread-instance-dot" :class="{ online: onlineIds.has(instanceId) }" aria-hidden="true" />
            <span class="thread-instance-name" :title="instanceId">{{ displayInstanceName(store, instanceId) }}</span>
          </button>
          <button
            type="button"
            class="thread-sidebar-icon"
            :data-test="`thread-sidebar-new-${instanceId}`"
            :aria-label="t('newThreadAria')"
            @click="createMenuFor = createMenuFor === instanceId ? null : instanceId"
          ><Plus :size="15" /></button>
        </div>

        <div v-if="createMenuFor === instanceId" class="thread-create-menu" :data-test="`thread-create-menu-${instanceId}`">
          <button v-for="item in createKinds" :key="item.kind" type="button" :data-test="`thread-create-${item.kind}`" @click="chooseCreate(instanceId, item.kind)">{{ createLabel(item) }}</button>
        </div>

        <template v-if="isExpanded(instanceId)">
          <div v-if="workspacesFor(instanceId).length" class="thread-workspaces" :data-test="`thread-workspaces-${instanceId}`">
            <p class="thread-workspaces-title"><FolderTree :size="13" /> {{ t('workspaces') }}</p>
            <ul>
              <li v-for="workspace in workspacesFor(instanceId)" :key="workspace.id" :title="workspace.cwd">
                {{ workspace.name }}
              </li>
            </ul>
          </div>

          <p v-if="threadsFor(instanceId).length === 0" class="thread-instance-empty">{{ t('noThreadsMatch') }}</p>
          <ul class="thread-list">
            <li
              v-for="thread in threadsFor(instanceId)"
              :key="thread.id"
              class="thread-row"
              :class="{ active: isActive(instanceId, thread), archived: thread.status === 'archived' }"
              :data-test="`thread-row-${thread.id}`"
            >
              <button type="button" class="thread-row-main" @click="open(instanceId, thread, false)">
                <span v-if="thread.kind === 'direct'" class="thread-row-avatar">
                  <BotAvatar :avatar="avatarForThread(thread, threadEvents(instanceId, thread))" :driver="store.driverFor({ instanceId, threadId: thread.id })" :name="thread.title || thread.profileId" :size="32" static />
                </span>
                <span v-else-if="thread.kind === 'group' || thread.kind === 'topic'" class="thread-row-avatar">
                  <GroupAvatarStack :bots="groupMembers(instanceId, thread)" :size="32" :name="thread.title || kindLabel(thread.kind)" :total-count="groupMembers(instanceId, thread).length" :disabled-count="groupDisabledCount(instanceId, thread)" decorative />
                </span>
                <span class="thread-kind" :data-test="`thread-kind-${thread.id}`">{{ kindLabel(thread.kind) }}</span>
                <span v-if="renamingKey !== threadKey(instanceId, thread)" class="thread-row-title">
                  {{ thread.title || thread.id }}
                </span>
                <input
                  v-else
                  v-model="renameDraft"
                  class="thread-rename"
                  data-test="thread-rename-input"
                  @click.stop
                  @keydown.enter.prevent="commitRename(instanceId, thread)"
                  @keydown.esc.prevent="renamingKey = null"
                  @blur="commitRename(instanceId, thread)"
                />
              </button>
              <div class="thread-row-actions">
                <button type="button" data-test="thread-rename" :aria-label="t('renameThread')" @click.stop="beginRename(instanceId, thread)">{{ t('rename') }}</button>
                <button type="button" data-test="thread-split" :aria-label="t('openInSplit')" @click.stop="open(instanceId, thread, true)">
                  <SplitSquareHorizontal :size="14" />
                </button>
                <button type="button" data-test="thread-archive" :aria-label="thread.status === 'archived' ? t('unarchiveThread') : t('archiveThread')" @click.stop="toggleArchive(instanceId, thread)">
                  <Archive :size="14" />
                </button>
                <button
                  type="button"
                  class="danger"
                  data-test="thread-delete"
                  :aria-label="deleteKey === threadKey(instanceId, thread) ? t('confirmDeleteThread') : t('deleteThread')"
                  @click.stop="confirmDelete(instanceId, thread)"
                ><Trash2 :size="14" /></button>
                <PluginSlot name="sidebar.thread-actions" :context="{ scope: { instanceId, threadId: thread.id }, thread }" />
              </div>
            </li>
          </ul>
        </template>
      </section>
    </div>
    </PluginSlot>
    <PluginSlot name="sidebar.bottom" :context="{ scope: activeScope ?? undefined }" />
  </aside>
</template>

<style scoped>
.thread-sidebar {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  background: var(--surface);
  border-right: 1px solid var(--border);
}
.thread-sidebar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.875rem 0.875rem 0.5rem;
}
.thread-sidebar-eyebrow {
  margin: 0;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}
.thread-sidebar-title {
  margin: 0;
  font-size: 1.125rem;
}
.thread-sidebar-icon {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-sidebar-icon:hover {
  background: var(--bg);
  color: var(--fg);
}
.thread-sidebar-icon:disabled {
  cursor: wait;
  opacity: 0.6;
}
.thread-sidebar-search {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0 0.875rem;
  padding: 0.375rem 0.5rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  color: var(--fg-muted);
  background: var(--bg);
}
.thread-sidebar-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 0.8125rem;
}
.thread-sidebar-filter {
  margin: 0.5rem 0.875rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.25rem 0.375rem;
  font: inherit;
  font-size: 0.75rem;
}
.thread-sidebar-error {
  margin: 0.25rem 0.875rem;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-sidebar-empty,
.thread-instance-empty {
  color: var(--fg-muted);
  font-size: 0.75rem;
  padding: 0.5rem 0.875rem;
}
.thread-sidebar-scroll {
  min-height: 0;
  overflow-y: auto;
  padding: 0.25rem 0.5rem 1rem;
}
.thread-instance {
  margin-top: 0.5rem;
}
.thread-instance-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.thread-instance-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--fg-muted);
  padding: 0.25rem 0.375rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.thread-instance-dot {
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 999px;
  background: var(--fg-muted);
}
.thread-instance-dot.online {
  background: var(--success);
}
.thread-instance-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-create-menu {
  display: grid;
  gap: 0.125rem;
  margin: 0.25rem 0.375rem;
  padding: 0.25rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
}
.thread-create-menu button {
  text-align: left;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  padding: 0.3125rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
}
.thread-create-menu button:hover {
  background: var(--surface);
}
.thread-workspaces {
  margin: 0.25rem 0.375rem 0.5rem;
  padding: 0.375rem 0.5rem;
  border: 1px dashed var(--border);
  border-radius: 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-workspaces-title {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  margin: 0 0 0.25rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-workspaces ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
}
.thread-workspaces li {
  padding: 0.0625rem 0.3125rem;
  border-radius: 0.25rem;
  background: var(--surface);
  color: var(--fg);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.thread-row {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  border-radius: 0.5rem;
  padding: 0.125rem;
}
.thread-row:hover {
  background: var(--bg);
}
.thread-row.active {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.thread-row.archived .thread-row-title {
  color: var(--fg-muted);
}
.thread-row-avatar {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 2rem;
  height: 2rem;
  --avatar-ring: rgb(var(--c-surface));
}
.thread-row:hover .thread-row-avatar {
  --avatar-ring: rgb(var(--c-bg));
}
.thread-row.active .thread-row-avatar {
  --avatar-ring: color-mix(in srgb, var(--accent) 12%, var(--surface));
}
.thread-row-main {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  flex: 1;
  border: 0;
  background: transparent;
  color: var(--fg);
  padding: 0.375rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.thread-kind {
  flex: none;
  border-radius: 0.25rem;
  background: var(--surface);
  color: var(--fg-muted);
  padding: 0.0625rem 0.25rem;
  font-size: 0.625rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-row-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-rename {
  min-width: 0;
  width: 100%;
  border: 1px solid var(--accent);
  border-radius: 0.25rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.125rem 0.25rem;
  font: inherit;
  font-size: 0.8125rem;
}
.thread-row-actions {
  display: none;
  align-items: center;
  gap: 0.0625rem;
}
.thread-row:hover .thread-row-actions,
.thread-row:focus-within .thread-row-actions {
  display: flex;
}
@media (hover: none) {
  .thread-row-actions {
    display: flex;
  }
}
.thread-row-actions button {
  display: inline-grid;
  place-items: center;
  min-width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.25rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0 0.1875rem;
  font: inherit;
  font-size: 0.625rem;
  cursor: pointer;
}
.thread-row-actions button:hover {
  color: var(--fg);
  background: var(--surface);
}
.thread-row-actions button.danger:hover {
  color: var(--danger);
}
.spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
</style>
