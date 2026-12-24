<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Undo2,
  X,
} from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import { PLUGIN_ID } from "../thread/plugin-gate";
import PluginSlot from "../thread/PluginSlot.vue";
import { confirm } from "../lib/use-confirm";
import { basename, dirname } from "../lib/file-icons";
import {
  rpcCode,
  rpcMessage,
  sameTarget,
  workspaceTargetFor,
  type WorkspaceTarget,
} from "../lib/workspace-files";
import {
  filesPanelWorkspaceKey,
  loadGitChangesPanelState,
  saveGitChangesPanelState,
} from "../lib/files-panel-state";

interface GitFileStatus {
  path: string;
  index: string;
  worktree: string;
  conflicted: boolean;
}

interface GitStatus {
  workspaceId: string;
  branch?: string;
  detached: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  staged: string[];
  unstaged: string[];
  untracked: string[];
  conflicted: string[];
  files: GitFileStatus[];
  truncated: boolean;
}

interface BranchList {
  current?: string;
  branches: string[];
}

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope?: ThreadScope | null;
  enabled?: boolean;
  locale?: string;
}>(), { enabled: true });

const emit = defineEmits<{
  "open-diff": [payload: { path: string; staged?: boolean }];
}>();

const { t, locale } = useI18n();
const localized = (en: string, zh: string) =>
  (props.locale ?? locale.value).toLowerCase().startsWith("zh") ? zh : en;
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);

const status = ref<GitStatus | null>(null);
const branches = ref<string[]>([]);
const loading = ref(false);
const branchLoading = ref(false);
const error = ref("");
const errorCode = ref("");
const operation = ref("");
const createOpen = ref(false);
const branchName = ref("");
const branchStart = ref("");
const collapsed = ref<Record<string, boolean>>({});
const selected = ref("");
const pluginLoading = ref(true);
const query = ref("");
const searchInput = ref<HTMLInputElement | null>(null);
function clearSearch(): void {
  query.value = "";
  searchInput.value?.focus();
}
function onSearchEscape(event: KeyboardEvent): void {
  // First Escape (with text) clears only the filter; an empty box lets the
  // event bubble so the surrounding drawer/panel can close as before.
  if (!query.value || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  event.stopPropagation();
  query.value = "";
}
const loadFailed = ref(false);

// DEV-022 B: git surfaces belong to the plugin-files domain; gate on the
// domain id through the unified store read (a missing fragment row used
// to read as enabled and kept commit/stage actions live with the domain
// off, while the enable button targeted a dead fragment id).
const paneInstanceId = computed(() => (props.scope && props.store.isConfirmedRelay() ? props.scope.instanceId : null));
const gitEnabled = computed(() => props.enabled !== false
  && props.store.pluginCapabilityEnabled(PLUGIN_ID.files, paneInstanceId.value));
const target = computed<WorkspaceTarget | null>(() => props.scope ? workspaceTargetFor(props.store, props.scope) : null);
const currentBranch = computed(() => status.value?.branch ?? (status.value?.detached ? t("files.detached") : ""));
const isDetached = computed(() => status.value?.detached === true);

const groups = computed(() => {
  const value = status.value;
  if (!value) return [];
  return [
    { key: "staged", label: t("files.staged"), paths: value.staged, stageable: false },
    { key: "unstaged", label: t("files.unstaged"), paths: value.unstaged, stageable: true },
    { key: "untracked", label: t("files.untracked"), paths: value.untracked, stageable: true },
    { key: "conflicted", label: t("files.conflicted"), paths: value.conflicted, stageable: false },
  ].filter((group) => group.paths.length > 0);
});

const totalChanges = computed(() => groups.value.reduce((total, group) => total + group.paths.length, 0));
const changedFileCount = computed(() => new Set(groups.value.flatMap((group) => group.paths)).size);
const search = computed(() => query.value.trim().toLowerCase());
const visibleGroups = computed(() => groups.value.map((group) => ({
  ...group,
  matches: search.value ? group.paths.filter((path) => path.toLowerCase().includes(search.value)) : group.paths,
})).filter((group) => group.matches.length));
const filesByPath = computed(() => new Map(status.value?.files.map((file) => [file.path, file])));

const context = computed(() => ({
  scope: props.scope ?? undefined,
  thread: props.scope ? props.store.pane(props.scope)?.thread : undefined,
  state: host?.getState(),
  workspace: target.value?.workspace,
  branch: status.value?.branch,
  detached: status.value?.detached,
  changes: totalChanges.value,
}));

const overrideContext = computed(() => ({
  ...context.value,
  status: status.value,
  groups: groups.value,
  branches: branches.value,
  currentBranch: currentBranch.value,
  loading: loading.value,
  branchLoading: branchLoading.value,
  error: errorLabel.value,
  operation: operation.value,
  actions: {
    refresh: reload,
    stage,
    unstage,
    untrack,
    discard,
    checkout: checkoutBranch,
    createBranch: createBranchFrom,
    openDiff: selectDiff,
    enableGit,
    dismissError,
  },
}));
const overrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  workspace: target.value?.workspace,
  branch: status.value?.branch,
  detached: status.value?.detached,
  changes: totalChanges.value,
  groups: groups.value.map((group) => `${group.key}:${group.paths.length}`),
  branches: branches.value.length,
  loading: loading.value,
  branchLoading: branchLoading.value,
  error: errorLabel.value,
  operation: operation.value,
  gitEnabled: gitEnabled.value,
}));

const errorLabel = computed(() => {
  if (!errorCode.value) return error.value;
  if (errorCode.value === "not-a-git-repo") return t("files.notGitRepoBody");
  return error.value || errorCode.value;
});

function isNotGit(): boolean {
  return errorCode.value === "not-a-git-repo";
}

function errorText(code: string, fallback: string): string {
  if (code === "not-a-git-repo") return "";
  if (code === "git-failed") return fallback;
  const known: Record<string, string> = {
    "unknown-branch": t("files.git.errors.unknownBranch"),
    "workspace-not-repo-root": t("files.git.errors.notRoot"),
    "files-write-disabled": t("files.menu.writeDisabled"),
    "unknown-rpc": t("files.pluginDisabledBody"),
  };
  return known[code] ?? fallback ?? code;
}

function badge(path: string, group: string): string {
  if (group === "untracked") return "?";
  if (group === "conflicted") return "U";
  const file = filesByPath.value.get(path);
  return (group === "staged" ? file?.index : file?.worktree)?.trim()[0] || "M";
}

function toggleGroup(key: string): void {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

let statusRequest = 0;
let branchRequest = 0;
let loadEpoch = 0;
let disposed = false;

function guardScope() {
  const epoch = loadEpoch;
  const account = props.store.accountEpoch();
  const instanceId = props.scope?.instanceId;
  const threadId = props.scope?.threadId;
  const workspace = target.value;
  return () => !disposed && epoch === loadEpoch && account === props.store.accountEpoch()
    && instanceId === props.scope?.instanceId && threadId === props.scope?.threadId
    && sameTarget(workspace, target.value) && workspace?.cwd === target.value?.cwd && gitEnabled.value;
}

async function loadStatus(): Promise<void> {
  const current = target.value;
  if (!current || !gitEnabled.value) return;
  const isCurrent = guardScope();
  const request = ++statusRequest;
  loading.value = true;
  error.value = "";
  errorCode.value = "";
  loadFailed.value = false;
  try {
    const result = await props.store.rpc<GitStatus>("plugin.git.status", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
    });
    if (request !== statusRequest || !isCurrent()) return;
    status.value = result;
    if (!result.branch) branches.value = [];
  } catch (caught) {
    if (request !== statusRequest || !isCurrent()) return;
    status.value = null;
    errorCode.value = rpcCode(caught);
    error.value = errorText(errorCode.value, rpcMessage(caught));
    loadFailed.value = !isNotGit();
  } finally {
    if (request === statusRequest && isCurrent()) loading.value = false;
  }
}

async function loadBranches(): Promise<void> {
  const current = target.value;
  if (!current || !gitEnabled.value) return;
  const isCurrent = guardScope();
  const request = ++branchRequest;
  branchLoading.value = true;
  try {
    const result = await props.store.rpc<BranchList>("plugin.git.branches", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
    });
    if (request === branchRequest && isCurrent()) branches.value = result.branches;
  } catch (caught) {
    if (request !== branchRequest || !isCurrent()) return;
    const code = rpcCode(caught);
    if (code !== "not-a-git-repo" && !errorCode.value && !error.value) {
      errorCode.value = code;
      error.value = errorText(code, rpcMessage(caught));
      loadFailed.value = true;
    }
  } finally {
    if (request === branchRequest && isCurrent()) branchLoading.value = false;
  }
}

async function reload(): Promise<void> {
  await Promise.all([loadStatus(), loadBranches()]);
}

async function runOperation(name: string, run: (isCurrent: () => boolean) => Promise<void>): Promise<void> {
  if (operation.value || !gitEnabled.value || disposed) return;
  const isCurrent = guardScope();
  operation.value = name;
  dismissError();
  try {
    await run(isCurrent);
  } catch (caught) {
    if (!isCurrent()) return;
    errorCode.value = rpcCode(caught);
    error.value = errorText(errorCode.value, rpcMessage(caught));
  } finally {
    if (isCurrent()) operation.value = "";
  }
}

async function runPaths(
  name: "stage" | "unstage" | "discard" | "untrack",
  paths: string[],
): Promise<void> {
  const current = target.value;
  if (!current || !paths.length) return;
  await runOperation(name, async (isCurrent) => {
    await props.store.rpc(`plugin.git.${name}`, {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      paths,
    });
    if (isCurrent()) await loadStatus();
  });
}

async function stage(paths: string[]): Promise<void> {
  await runPaths("stage", paths);
}

async function unstage(paths: string[]): Promise<void> {
  await runPaths("unstage", paths);
}

async function untrack(path: string): Promise<void> {
  await runPaths("untrack", [path]);
}

async function discard(path: string): Promise<void> {
  const confirmedTarget = target.value;
  if (!confirmedTarget || operation.value) return;
  const untracked = status.value?.untracked.includes(path);
  const isCurrent = guardScope();
  const ok = await confirm({
    title: untracked ? t("files.git.discardUntrackedTitle") : t("files.git.discardTitle"),
    message: untracked
      ? t("files.git.discardUntrackedBody", { path })
      : t("files.git.discardBody", { path }),
    confirmLabel: untracked ? t("files.git.discardUntrackedConfirm") : t("files.git.discardConfirm"),
    tone: "danger",
  });
  if (!ok || !isCurrent()) return;
  if (untracked) {
    await runOperation("discard", async (isCurrent) => {
      await props.store.rpc("plugin.files.delete", {
        instanceId: confirmedTarget.instanceId,
        workspaceId: confirmedTarget.workspace,
        path,
      });
      if (isCurrent()) await loadStatus();
    });
    return;
  }
  await runPaths("discard", [path]);
}

async function checkoutBranch(next: string): Promise<void> {
  const current = target.value;
  if (!current || !next || next === status.value?.branch) return;
  await runOperation("checkout", async (isCurrent) => {
    await props.store.rpc("plugin.git.checkout", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      branch: next,
    });
    if (isCurrent()) await reload();
  });
}

async function checkout(event: Event): Promise<void> {
  await checkoutBranch((event.target as HTMLSelectElement).value);
}

async function createBranch(): Promise<void> {
  const current = target.value;
  const name = branchName.value.trim();
  if (!current || !name) return;
  await runOperation("create-branch", async (isCurrent) => {
    await props.store.rpc("plugin.git.createBranch", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      name,
      ...(branchStart.value.trim() ? { base: branchStart.value.trim() } : {}),
    });
    if (!isCurrent()) return;
    branchName.value = "";
    branchStart.value = "";
    createOpen.value = false;
    await loadBranches();
  });
}

async function createBranchFrom(name: string, base = ""): Promise<void> {
  branchName.value = name;
  branchStart.value = base;
  await createBranch();
}

async function enableGit(): Promise<void> {
  try {
    await props.store.setPlugin(
      PLUGIN_ID.files,
      true,
      undefined,
      props.scope && props.store.isConfirmedRelay()
        ? { instanceId: props.scope.instanceId }
        : undefined,
    );
  } catch { /* the disabled state remains */ }
}

function selectDiff(path: string, staged = false): void {
  selected.value = staged ? `staged:${path}` : path;
  emit("open-diff", { path, ...(staged ? { staged: true } : {}) });
}

function dismissError(): void {
  error.value = "";
  errorCode.value = "";
  loadFailed.value = false;
}

async function loadPlugins(): Promise<void> {
  await props.store.ensureHostMode();
  // Relay panels load their own cell; see FilesPanel for the rule.
  const loaded = props.scope && props.store.isConfirmedRelay()
    ? props.store.pluginsForInstance(props.scope.instanceId).length > 0
    : props.store.data.plugins.length > 0;
  if (loaded) {
    pluginLoading.value = false;
    return;
  }
  try { await props.store.listPlugins(props.scope && props.store.isConfirmedRelay() ? { instanceId: props.scope.instanceId } : undefined); } catch { /* direct RPC still works */ }
  finally { if (!disposed) pluginLoading.value = false; }
}

let activeKey: { namespace: string; scopeKey: string; workspaceKey: string } | null = null;
let activeReady = false;

/** The git tab keeps only its own view state: the filter text and which groups
 *  the user folded shut. Everything else comes fresh from the daemon. */
function saveGitPanelState(): void {
  if (!activeReady || !activeKey || !activeKey.workspaceKey) return;
  saveGitChangesPanelState(activeKey.namespace, activeKey.scopeKey, {
    workspaceKey: activeKey.workspaceKey,
    query: query.value,
    collapsed: { ...collapsed.value },
  });
}

watch(
  [() => props.scope?.instanceId, () => props.scope?.threadId, () => target.value?.instanceId,
    () => target.value?.workspace, () => target.value?.cwd, () => props.store.recentNamespace(), gitEnabled],
  () => {
    saveGitPanelState();
    loadEpoch += 1;
    status.value = null;
    branches.value = [];
    selected.value = "";
    query.value = "";
    collapsed.value = {};
    loading.value = false;
    branchLoading.value = false;
    operation.value = "";
    dismissError();
    createOpen.value = false;
    branchName.value = "";
    branchStart.value = "";
    activeKey = null;
    activeReady = false;
    if (!target.value || !gitEnabled.value) return;
    const key = {
      namespace: props.store.recentNamespace() ?? "",
      scopeKey: `${props.scope?.instanceId}:${props.scope?.threadId}`,
      workspaceKey: filesPanelWorkspaceKey(target.value),
    };
    const stored = loadGitChangesPanelState(key.namespace, key.scopeKey);
    if (stored && stored.workspaceKey === key.workspaceKey) {
      query.value = stored.query;
      collapsed.value = { ...stored.collapsed };
    }
    activeKey = key;
    activeReady = true;
    void reload();
  },
  { immediate: true },
);

onMounted(() => { void loadPlugins(); });
onBeforeUnmount(() => {
  saveGitPanelState();
  disposed = true;
});
</script>

<template>
  <PluginSlot name="git.panel" replace :context="overrideContext" :context-key="overrideContextKey">
  <section class="git-panel" data-test="git-changes-panel" :aria-busy="loading">
    <div v-if="pluginLoading" class="git-empty">{{ t("files.loading") }}</div>
    <div v-else-if="!gitEnabled" class="git-empty" data-test="git-disabled">
      <GitBranch :size="22" />
      <strong>{{ t("files.git.pluginDisabled") }}</strong>
      <span>{{ t("files.git.pluginDisabledBody") }}</span>
      <button type="button" class="git-primary" data-test="git-enable" @click="enableGit">{{ t("files.enable") }}</button>
    </div>
    <div v-else-if="!scope || !target" class="git-empty" data-test="git-no-workspace">
      <GitBranch :size="22" />
      <span>{{ t("files.selectToBrowse") }}</span>
    </div>
    <template v-else>
      <div class="git-toolbar">
        <div class="git-branch-wrap">
          <GitBranch :size="12" />
          <select
            v-if="status && !isDetached"
            class="git-branch-select"
            data-test="git-branch"
            :value="status.branch"
            :disabled="Boolean(operation) || branchLoading"
            @change="checkout"
          >
            <option v-if="status.branch && !branches.includes(status.branch)" :value="status.branch">{{ status.branch }}</option>
            <option v-for="branch in branches" :key="branch" :value="branch">{{ branch }}</option>
          </select>
          <span v-else-if="isDetached" class="git-detached">{{ t("files.detached") }}</span>
          <span v-else class="git-detached">{{ t("files.loading") }}</span>
        </div>
        <div class="git-toolbar-actions">
          <PluginSlot name="git.toolbar" :context="context" />
          <button
            type="button"
            class="git-icon-btn"
            data-test="git-new-branch"
            :title="t('files.git.newBranch')"
            :disabled="Boolean(operation)"
            @click="createOpen = !createOpen"
          ><Plus :size="13" /></button>
          <button
            type="button"
            class="git-icon-btn"
            data-test="git-refresh"
            :title="t('files.refresh')"
            :disabled="loading || branchLoading || Boolean(operation)"
            @click="reload"
          ><RefreshCw :size="13" :class="{ spin: loading || branchLoading }" /></button>
        </div>
      </div>

      <div v-if="createOpen" class="git-create" data-test="git-create-branch">
        <input v-model="branchName" data-test="git-new-branch-name" :placeholder="t('files.git.branchName')" @keydown.enter.prevent="createBranch" />
        <div class="git-create-row">
          <input v-model="branchStart" :placeholder="t('files.git.startPoint')" />
          <button type="button" class="git-primary" data-test="git-submit-branch" :disabled="!branchName.trim() || Boolean(operation)" @click="createBranch">
            {{ t("files.git.create") }}
          </button>
        </div>
      </div>

      <div v-if="status" class="git-summary" data-test="git-summary">
        <span class="git-upstream" :title="status.upstream ?? ''">
          {{ status.upstream ?? t("files.git.noUpstream") }}
          <template v-if="status.ahead || status.behind"> · ↑{{ status.ahead }} ↓{{ status.behind }}</template>
        </span>
        <span class="git-count" data-test="git-change-count">{{ changedFileCount }} {{ t("files.filesCount") }}</span>
      </div>

      <div v-if="error" class="git-error" data-test="git-error" role="alert">
        <span>{{ errorLabel }}</span>
        <button v-if="loadFailed" type="button" class="git-retry" data-test="git-retry"
                :disabled="loading || branchLoading || Boolean(operation)" @click="reload">
          {{ localized("Retry", "重试") }}
        </button>
        <button type="button" :aria-label="t('common.close')" @click="dismissError"><X :size="12" /></button>
      </div>
      <div v-else-if="isNotGit()" class="git-empty calm" data-test="git-not-repo">
        <GitBranch :size="22" />
        <strong>{{ t("files.notGitRepo") }}</strong>
        <span>{{ t("files.notGitRepoBody") }}</span>
      </div>

      <label v-if="totalChanges" class="git-search">
        <Search :size="14" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="query"
          type="search"
          data-test="git-search"
          :aria-label="localized('Filter changed files', '筛选变更文件')"
          :placeholder="localized('Filter changed files', '筛选变更文件')"
          @keydown.escape="onSearchEscape"
        />
        <button
          v-if="query"
          type="button"
          class="git-search-clear"
          data-test="git-search-clear"
          :aria-label="localized('Clear search', '清空搜索')"
          :title="localized('Clear search', '清空搜索')"
          @click="clearSearch"
        ><X :size="14" aria-hidden="true" /></button>
      </label>

      <div class="git-groups">
        <div v-if="loading && !status" class="git-skeleton" aria-hidden="true">
          <span v-for="width in [80, 62, 74, 48, 68]" :key="width" :style="{ width: `${width}%` }" />
        </div>
        <div v-for="group in visibleGroups" :key="group.key" class="git-group" data-test="git-group">
          <div class="git-group-head">
            <button type="button" class="git-group-toggle" :aria-expanded="Boolean(search) || !collapsed[group.key]"
                    :disabled="Boolean(search)" @click="toggleGroup(group.key)">
              <ChevronRight :size="11" :class="{ open: search || !collapsed[group.key] }" />
              <span>{{ group.label }}</span>
              <span class="git-group-count">{{ group.matches.length }}<template v-if="group.matches.length !== group.paths.length"> / {{ group.paths.length }}</template></span>
            </button>
            <button
              v-if="group.stageable && !search"
              type="button"
              class="git-group-action"
              data-test="git-stage-all"
              :disabled="Boolean(operation)"
              @click="stage(group.paths)"
            >{{ t("files.git.stageAll") }}</button>
            <button
              v-else-if="group.key === 'staged' && !search"
              type="button"
              class="git-group-action"
              data-test="git-unstage-all"
              :disabled="Boolean(operation)"
              @click="unstage(group.paths)"
            >{{ t("files.git.unstageAll") }}</button>
            <button
              v-else-if="group.stageable && search && group.matches.length"
              type="button"
              class="git-group-action"
              data-test="git-stage-matching"
              :disabled="Boolean(operation)"
              @click="stage(group.matches)"
            >{{ t("files.git.stageMatching", { n: group.matches.length }) }}</button>
            <button
              v-else-if="group.key === 'staged' && search && group.matches.length"
              type="button"
              class="git-group-action"
              data-test="git-unstage-matching"
              :disabled="Boolean(operation)"
              @click="unstage(group.matches)"
            >{{ t("files.git.unstageMatching", { n: group.matches.length }) }}</button>
          </div>
          <ul v-show="search || !collapsed[group.key]" class="git-file-list">
            <li v-for="path in group.matches" :key="path" class="git-file-row">
              <button
                type="button"
                class="git-file-main"
                data-test="git-file"
                :data-path="path"
                :class="{ selected: selected === (group.key === 'staged' ? `staged:${path}` : path) }"
                :title="path"
                @click="selectDiff(path, group.key === 'staged')"
              >
                <span class="git-badge" :data-status="badge(path, group.key)">{{ badge(path, group.key) }}</span>
                <span class="git-file-label">
                  <span class="git-file-name">{{ basename(path) }}</span>
                  <span v-if="dirname(path)" class="git-file-dir"><bdi>{{ dirname(path) }}/</bdi></span>
                </span>
              </button>
              <button
                v-if="group.key === 'staged'"
                type="button"
                class="git-row-action"
                data-test="git-unstage"
                :title="t('files.git.unstage')"
                :disabled="Boolean(operation)"
                @click.stop="unstage([path])"
              >−</button>
              <button
                v-else-if="group.key !== 'conflicted'"
                type="button"
                class="git-row-action"
                data-test="git-stage"
                :title="t('files.git.stage')"
                :disabled="Boolean(operation)"
                @click.stop="stage([path])"
              >+</button>
              <button
                v-if="group.key !== 'untracked' && group.key !== 'conflicted'"
                type="button"
                class="git-row-action"
                data-test="git-untrack"
                :title="t('files.git.untrack')"
                :disabled="Boolean(operation)"
                @click.stop="untrack(path)"
              ><GitCommitHorizontal :size="11" /></button>
              <button
                v-if="group.key !== 'conflicted'"
                type="button"
                class="git-row-action danger"
                data-test="git-discard"
                :title="t('files.git.discard')"
                :disabled="Boolean(operation)"
                @click.stop="discard(path)"
              ><Undo2 :size="11" /></button>
            </li>
          </ul>
        </div>
        <div v-if="search && totalChanges && !visibleGroups.length" class="git-empty compact" data-test="git-no-matches">
          <span>{{ localized("No matching files", "没有匹配的文件") }}</span>
          <button type="button" class="git-group-action" data-test="git-clear-search" @click="clearSearch">
            {{ localized("Clear search", "清空搜索") }}
          </button>
        </div>
        <p v-if="status && !totalChanges" class="git-empty compact" data-test="git-clean">{{ t("files.noChanges") }}</p>
      </div>

      <div v-if="operation" class="git-operation">
        <Loader2 :size="11" class="spin" />
        <span>{{ t(`files.git.running.${operation}`) }}</span>
      </div>
    </template>
  </section>
  </PluginSlot>
</template>

<style scoped>
.git-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
  background: var(--surface);
  color: var(--fg);
}
.git-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-height: 36px;
  padding: 0 8px 0 10px;
  border-bottom: 1px solid var(--hairline);
}
.git-branch-wrap {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  color: var(--accent);
}
.git-branch-select {
  min-width: 0;
  max-width: 100%;
  height: 24px;
  padding: 0 2px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--fg);
  font: 600 11px var(--font-mono);
  cursor: pointer;
  text-overflow: ellipsis;
}
.git-detached {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font: 11px var(--font-mono);
}
.git-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.git-icon-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.git-icon-btn:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.git-icon-btn:disabled {
  opacity: .45;
  cursor: default;
}
.git-create {
  display: grid;
  gap: 4px;
  flex: none;
  padding: 6px 8px;
  border-bottom: 1px solid var(--hairline);
  background: var(--bg);
  animation: git-create-in var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.git-create input {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 5px;
  outline: none;
  background: var(--surface);
  color: var(--fg);
  font: 11px var(--font-mono);
}
.git-create input:focus {
  border-color: color-mix(in srgb, var(--fg) 32%, var(--border));
  box-shadow: none;
}
.git-create-row {
  display: flex;
  gap: 5px;
}
.git-create-row input {
  flex: 1;
  min-width: 0;
}
.git-primary {
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 5px;
  background: var(--accent);
  color: var(--on-accent);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.git-primary:disabled {
  opacity: .4;
  cursor: default;
}
.git-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 5px 10px;
  color: var(--fg-muted);
  font: 10px var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.git-upstream {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.git-count {
  flex: none;
}
.git-error {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  margin: 2px 8px 4px;
  padding: 5px 7px;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border));
  border-radius: 6px;
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  color: var(--danger);
  font-size: 10.5px;
  line-height: 1.4;
}
.git-error span {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.git-error button {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--danger);
  cursor: pointer;
}
.git-error .git-retry {
  width: auto;
  padding: 0 6px;
  font: inherit;
  font-weight: 600;
}
.git-search {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  margin: 4px 8px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--fg-muted);
  background: var(--bg);
}
.git-search input {
  flex: 1;
  min-width: 0;
  min-height: 32px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 12px;
}
.git-search:focus-within {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}
.git-search input:focus { outline: none; }
.git-search-clear {
  display: grid;
  width: 1.5rem;
  height: 1.5rem;
  flex: none;
  place-items: center;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.git-search-clear:hover {
  background: color-mix(in srgb, var(--fg) 8%, var(--surface));
  color: var(--fg);
}
.git-search-clear:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.git-groups {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 2px 6px 12px;
  scrollbar-width: thin;
}
.git-group {
  padding-top: 3px;
}
.git-group-head {
  display: flex;
  align-items: center;
  gap: 2px;
}
.git-group-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  min-height: 24px;
  padding: 0 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  font-size: 12px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.git-group-toggle svg {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.git-group-toggle svg.open {
  transform: rotate(90deg);
}
.git-group-toggle:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.git-group-toggle:disabled {
  cursor: default;
  background: transparent;
  color: var(--fg-muted);
}
.git-group-count {
  font-variant-numeric: tabular-nums;
  background: var(--fill-track);
  border-radius: 8px;
  padding: 1px 5px;
}
.git-group-action {
  height: 21px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.git-group-action:hover {
  background: var(--accent-soft);
}
.git-file-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.git-file-row {
  display: flex;
  align-items: center;
  min-width: 0;
}
.git-file-row:hover {
  border-radius: 5px;
  background: var(--fill-hover);
}
.git-file-main {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  min-height: 32px;
  padding: 0 5px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
}
.git-file-main.selected {
  background: var(--accent-soft);
}
.git-badge {
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  flex: none;
  border-radius: 3px;
  --status-color: var(--fg-muted);
  background: color-mix(in srgb, var(--status-color) 12%, transparent);
  color: var(--status-color);
  font: 700 9px var(--font-mono);
}
.git-badge[data-status="M"], .git-badge[data-status="U"] { --status-color: var(--warning); }
.git-badge[data-status="R"], .git-badge[data-status="C"] { --status-color: var(--accent); }
.git-badge[data-status="A"] { --status-color: var(--success); }
.git-badge[data-status="D"] { --status-color: var(--danger); }
.git-file-label {
  display: grid;
  min-width: 0;
  padding-block: 3px;
}
.git-file-name, .git-file-dir {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 11px var(--font-mono);
}
.git-file-dir {
  color: var(--fg-muted);
  direction: rtl;
  text-align: left;
  font-size: 10px;
}
.git-row-action {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: none;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  font: 600 13px var(--font-mono);
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--dur-micro, 100ms) linear, background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.git-row-action:active:not(:disabled) {
  transform: scale(0.94);
}
.git-file-row:hover .git-row-action,
.git-row-action:focus-visible {
  opacity: 1;
}
.git-row-action:hover {
  background: var(--fill-strong);
  color: var(--fg);
}
.git-row-action.danger:hover {
  color: var(--danger);
}
.git-row-action:disabled {
  opacity: .3;
  cursor: default;
}
.git-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 24px 18px;
  color: var(--fg-muted);
  text-align: center;
  font-size: 11px;
  line-height: 1.5;
}
.git-empty.compact {
  flex: none;
  padding: 16px 10px;
}
.git-empty.calm {
  flex: 1;
  min-height: 0;
}
.git-empty strong {
  color: var(--fg);
  font-size: 12px;
}
.git-empty svg {
  color: var(--fg-muted);
  opacity: .7;
}
.git-skeleton {
  display: grid;
  gap: 8px;
  padding: 9px 6px;
}
.git-skeleton span {
  height: 9px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--fg-muted) 12%, transparent);
  animation: git-pulse 1.2s var(--ease, cubic-bezier(0.25, 1, 0.5, 1)) infinite alternate;
}
.git-operation {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
  min-height: 28px;
  padding: 0 10px;
  border-top: 1px solid var(--hairline);
  color: var(--fg-muted);
  font-size: 10px;
}
.spin {
  animation: git-spin .9s linear infinite;
}
@keyframes git-spin {
  to { transform: rotate(360deg); }
}
@keyframes git-pulse {
  from { opacity: .45; }
  to { opacity: 1; }
}
@keyframes git-create-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (max-width: 720px) {
  .git-row-action { opacity: 1; }
  .git-panel button, .git-panel input, .git-branch-select { min-height: 44px; }
  .git-icon-btn, .git-row-action, .git-error button:not(.git-retry) { width: 44px; }
  .git-search input { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .git-group-toggle svg,
  .git-row-action,
  .git-create {
    transition: none;
    animation: none;
  }
  .git-skeleton span,
  .spin {
    animation: none;
  }
  .git-row-action:active:not(:disabled) {
    transform: none;
  }
}
</style>
