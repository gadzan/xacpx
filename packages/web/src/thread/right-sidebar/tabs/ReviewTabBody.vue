<script setup lang="ts">
/**
 * Right-sidebar review tab: staged / unstaged / untracked changes for the
 * current workspace, with an inline unified diff and per-file stage actions.
 *
 * All data comes from the kernel's real `plugin.git.*` RPCs — the same
 * surface `GitChangesPanel.vue` uses — so nothing here is a browser-side
 * guess about repository state.
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  FileText,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../../store";
import { PLUGIN_ID } from "../../plugin-gate";
import {
  rpcCode,
  rpcMessage,
  workspaceTargetFor,
  type WorkspaceTarget,
} from "../../../lib/workspace-files";
import {
  changedFileCount,
  diffLines,
  diffStagedFlag,
  filterGroups,
  isBinaryDiff,
  pathBasename,
  pathDirectory,
  reviewGroups,
  statusLetter,
  type GitDiff,
  type GitStatus,
  type ReviewGroupKey,
} from "./review-tab-model";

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

const status = ref<GitStatus | null>(null);
const loading = ref(false);
const loadFailed = ref(false);
const error = ref("");
const errorCode = ref("");
const operation = ref("");
const query = ref("");
const searchInput = ref<HTMLInputElement | null>(null);
const collapsed = ref<Record<string, boolean>>({});
const selectedPath = ref("");
const selectedGroup = ref<ReviewGroupKey | null>(null);
const diff = ref<GitDiff | null>(null);
const diffLoading = ref(false);
const diffError = ref("");

const target = computed<WorkspaceTarget | null>(() => workspaceTargetFor(props.store, props.scope));
// DEV-022 B: git review belongs to the plugin-files domain; gate on the
// domain id through the unified store read (the plugin-git fragment id
// no longer registers, so the old check always read enabled).
const gitEnabled = computed(() => props.store.pluginCapabilityEnabled(
  PLUGIN_ID.files,
  props.scope && props.store.isConfirmedRelay() ? props.scope.instanceId : null,
));
const notGitRepo = computed(() => errorCode.value === "not-a-git-repo");
/** The machine (or its plugin build) has no git review RPC at all. */
const gitUnavailable = computed(() => errorCode.value === "unknown-rpc");
/** No workspace resolves for this conversation (or none is open yet). */
const noWorkspace = ref(false);

const groups = computed(() => reviewGroups(status.value));
const visibleGroups = computed(() => filterGroups(groups.value, query.value));
const total = computed(() => changedFileCount(status.value));
const filteredTotal = computed(() => visibleGroups.value.reduce((sum, group) => sum + group.paths.length, 0));
const branchLabel = computed(() => {
  const value = status.value;
  if (!value) return "";
  if (value.branch) return value.branch;
  return value.detached ? localized("detached", "游离 HEAD") : "";
});
const hasStaged = computed(() => (status.value?.staged.length ?? 0) > 0);
const stageAllPaths = computed(() => [...(status.value?.unstaged ?? []), ...(status.value?.untracked ?? [])]);

let loadEpoch = 0;
let disposed = false;
let diffEpoch = 0;
let workspaceRequested = false;

let lastPersisted = "";

function restoreState(): void {
  const savedPath = props.state?.reviewSelectedPath;
  const savedGroup = props.state?.reviewSelectedGroup;
  if (typeof savedPath === "string") selectedPath.value = savedPath;
  if (savedGroup === "staged" || savedGroup === "unstaged" || savedGroup === "untracked" || savedGroup === "conflicted") {
    selectedGroup.value = savedGroup;
  }
  lastPersisted = `${selectedPath.value}\u0000${selectedGroup.value ?? ""}`;
}

function persistSelection(): void {
  const key = `${selectedPath.value}\u0000${selectedGroup.value ?? ""}`;
  if (key === lastPersisted) return;
  lastPersisted = key;
  emit("patchState", {
    reviewSelectedPath: selectedPath.value,
    reviewSelectedGroup: selectedGroup.value,
  });
}

function isCurrent(epoch: number): boolean {
  return !disposed && epoch === loadEpoch;
}

/** The review tab can be the first surface opened in a fresh session, so it
 *  must be able to resolve its own workspace instead of waiting for a
 *  sidebar list that may never have been fetched. */
async function resolveTarget(): Promise<WorkspaceTarget | null> {
  const current = target.value;
  if (current || workspaceRequested || !props.scope) return current;
  workspaceRequested = true;
  try {
    await props.store.loadWorkspaces(props.scope);
  } catch {
    // A failed list leaves the tab on its empty state; the retry button reruns
    // the same path.
  }
  return target.value;
}

async function load(): Promise<void> {
  const current = await resolveTarget();
  const epoch = ++loadEpoch;
  const stillCurrent = () => isCurrent(epoch);
  if (!current || !gitEnabled.value) {
    status.value = null;
    loading.value = false;
    noWorkspace.value = !current;
    loadFailed.value = false;
    error.value = "";
    errorCode.value = "";
    return;
  }
  noWorkspace.value = false;
  loading.value = true;
  error.value = "";
  errorCode.value = "";
  loadFailed.value = false;
  try {
    const result = await props.store.rpc<GitStatus>("plugin.git.status", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
    });
    if (!stillCurrent()) return;
    status.value = result;
    if (selectedPath.value && selectedGroup.value
      && !reviewGroups(result).some((group) => group.key === selectedGroup.value && group.paths.includes(selectedPath.value))) {
      selectedPath.value = "";
      selectedGroup.value = null;
      diff.value = null;
      persistSelection();
    } else if (selectedPath.value && selectedGroup.value && !diff.value && !diffLoading.value) {
      // A restored selection reopens its diff once the status confirms the
      // path still belongs to that group.
      void openDiff(selectedPath.value, selectedGroup.value);
    }
  } catch (cause) {
    if (!stillCurrent()) return;
    status.value = null;
    errorCode.value = rpcCode(cause);
    const silent = errorCode.value === "not-a-git-repo" || errorCode.value === "unknown-rpc";
    error.value = silent ? "" : (rpcMessage(cause) || localized("Could not read the repository", "读取仓库失败"));
    loadFailed.value = !silent;
  } finally {
    if (stillCurrent()) loading.value = false;
  }
}

async function openDiff(path: string, group: ReviewGroupKey): Promise<void> {
  const current = target.value;
  if (!current) return;
  const epoch = ++diffEpoch;
  selectedPath.value = path;
  selectedGroup.value = group;
  persistSelection();
  diffLoading.value = true;
  diffError.value = "";
  diff.value = null;
  try {
    const result = await props.store.rpc<GitDiff>("plugin.git.diff", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      path,
      staged: diffStagedFlag(group),
    });
    if (disposed || epoch !== diffEpoch) return;
    diff.value = result;
  } catch (cause) {
    if (disposed || epoch !== diffEpoch) return;
    diffError.value = rpcMessage(cause) || localized("Could not read this diff", "读取该文件差异失败");
  } finally {
    if (!disposed && epoch === diffEpoch) diffLoading.value = false;
  }
}

function toggleRow(path: string, group: ReviewGroupKey): void {
  if (selectedPath.value === path && selectedGroup.value === group) {
    selectedPath.value = "";
    selectedGroup.value = null;
    diff.value = null;
    diffError.value = "";
    persistSelection();
    return;
  }
  void openDiff(path, group);
}

function toggleGroup(key: string): void {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

async function runPaths(name: "stage" | "unstage", paths: string[]): Promise<void> {
  const current = target.value;
  if (!current || !paths.length || operation.value) return;
  // Identify the write by the workspace it targets. The status reload below
  // bumps `loadEpoch`, so the operation flag must never be gated on it.
  const stillCurrent = () => !disposed
    && props.scope !== null
    && target.value !== null
    && target.value.instanceId === current.instanceId
    && target.value.workspace === current.workspace;
  operation.value = name;
  error.value = "";
  errorCode.value = "";
  try {
    await props.store.rpc(`plugin.git.${name}`, {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      paths,
    });
    if (stillCurrent()) await load();
  } catch (cause) {
    if (!stillCurrent()) return;
    errorCode.value = rpcCode(cause);
    error.value = rpcMessage(cause) || localized("Git rejected this change", "Git 拒绝了这次操作");
  } finally {
    if (!disposed) operation.value = "";
  }
}

function clearQuery(): void {
  query.value = "";
  searchInput.value?.focus();
}

function onQueryEscape(event: KeyboardEvent): void {
  if (!query.value || event.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  clearQuery();
}

function openInEditor(path: string): void {
  emit("openFile", { path });
}

const renderedDiff = computed(() => (diff.value ? diffLines(diff.value.diff) : []));
const diffBinary = computed(() => (diff.value ? isBinaryDiff(diff.value.diff) : false));
const diffEmpty = computed(() => !!diff.value && diff.value.diff.trim().length === 0);

watch(() => [props.active, target.value?.instanceId, target.value?.workspace, gitEnabled.value], () => {
  if (props.active) void load();
}, { immediate: true });

watch(() => props.scope, () => {
  status.value = null;
  diff.value = null;
  selectedPath.value = "";
  selectedGroup.value = null;
  noWorkspace.value = false;
  errorCode.value = "";
  if (props.active) void load();
});

restoreState();

onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
  diffEpoch += 1;
});
</script>

<template>
  <div class="rsb-review" :data-tab-id="props.tabId">
    <header class="rsb-review-head">
      <div class="rsb-review-summary">
        <span class="rsb-review-count" data-test="review-count">
          {{ localized(`${total} changed`, `${total} 个变更`) }}
          <template v-if="query.trim() && filteredTotal !== total">
            · {{ localized(`${filteredTotal} shown`, `显示 ${filteredTotal}`) }}
          </template>
        </span>
        <span v-if="branchLabel" class="rsb-review-branch" :title="status?.upstream">{{ branchLabel }}</span>
        <span v-if="status && (status.ahead > 0 || status.behind > 0)" class="rsb-review-ahead">
          ↑{{ status.ahead }} ↓{{ status.behind }}
        </span>
      </div>
      <div class="rsb-review-tools">
        <label class="rsb-review-search">
          <Search :size="14" aria-hidden="true" />
          <input
            ref="searchInput"
            :value="query"
            type="search"
            :placeholder="localized('Filter files', '过滤文件')"
            :aria-label="localized('Filter changed files', '过滤变更文件')"
            data-test="review-search"
            @input="query = ($event.target as HTMLInputElement).value"
            @keydown.esc="onQueryEscape"
          >
          <button
            v-if="query"
            type="button"
            class="rsb-icon-btn"
            :aria-label="localized('Clear filter', '清除过滤')"
            :title="localized('Clear filter', '清除过滤')"
            data-test="review-search-clear"
            @click="clearQuery"
          >
            <X :size="13" aria-hidden="true" />
          </button>
        </label>
        <button
          type="button"
          class="rsb-icon-btn"
          :disabled="loading || !gitEnabled"
          :aria-label="localized('Refresh changes', '刷新变更')"
          :title="localized('Refresh', '刷新')"
          data-test="review-refresh"
          @click="load()"
        >
          <Loader2 v-if="loading" :size="14" class="rsb-spin" aria-hidden="true" />
          <RefreshCw v-else :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="rsb-icon-btn"
          :disabled="!stageAllPaths.length || !!operation"
          :aria-label="localized('Stage all changes', '全部暂存')"
          :title="localized('Stage all', '全部暂存')"
          data-test="review-stage-all"
          @click="runPaths('stage', stageAllPaths)"
        >
          <Loader2 v-if="operation === 'stage'" :size="14" class="rsb-spin" aria-hidden="true" />
          <ArrowDownToLine v-else :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="rsb-icon-btn"
          :disabled="!hasStaged || !!operation"
          :aria-label="localized('Unstage all changes', '全部取消暂存')"
          :title="localized('Unstage all', '全部取消暂存')"
          data-test="review-unstage-all"
          @click="runPaths('unstage', status?.staged ?? [])"
        >
          <Loader2 v-if="operation === 'unstage'" :size="14" class="rsb-spin" aria-hidden="true" />
          <ArrowUpFromLine v-else :size="14" aria-hidden="true" />
        </button>
      </div>
    </header>

    <p v-if="error" class="rsb-review-error" role="alert" data-test="review-error">{{ error }}</p>

    <div v-if="!gitEnabled" class="rsb-review-empty" data-test="review-plugin-off">
      <p class="rsb-review-empty-title">{{ localized("The Git plugin is off", "Git 插件未启用") }}</p>
      <p class="rsb-review-empty-body">
        {{ localized("Turn it on in Settings → Plugins to review changes here.", "在「设置 → 插件」里打开它，就能在这里查看变更。") }}
      </p>
    </div>

    <div v-else-if="notGitRepo" class="rsb-review-empty" data-test="review-no-repo">
      <p class="rsb-review-empty-title">{{ localized("This workspace is not a Git repository", "当前工作区不是 Git 仓库") }}</p>
      <p class="rsb-review-empty-body">
        {{ localized("Initialize a repository to see staged, unstaged and untracked files.", "初始化仓库后，这里会显示已暂存、未暂存和未跟踪的文件。") }}
      </p>
    </div>

    <div v-else-if="gitUnavailable" class="rsb-review-empty" data-test="review-unavailable">
      <p class="rsb-review-empty-title">{{ localized("Review isn't available on this machine", "这台机器暂不支持审查") }}</p>
      <p class="rsb-review-empty-body">
        {{ localized("The Git plugin didn't answer here. Update the machine or check Settings → Plugins.", "这台机器没有响应 Git 插件。请更新它，或在「设置 → 插件」里检查。") }}
      </p>
    </div>

    <div v-else-if="noWorkspace" class="rsb-review-empty" data-test="review-no-workspace">
      <p class="rsb-review-empty-title">{{ localized("No workspace in this conversation", "这个会话还没有工作区") }}</p>
      <p class="rsb-review-empty-body">
        {{ localized("Open or add a workspace to review its changes here.", "打开或添加工作区后，就能在这里查看变更。") }}
      </p>
    </div>

    <div v-else-if="status && total === 0" class="rsb-review-empty" data-test="review-clean">
      <p class="rsb-review-empty-title">{{ localized("Working tree is clean", "工作区干净") }}</p>
      <p class="rsb-review-empty-body">
        {{ localized("Nothing staged or modified in this workspace.", "这个工作区没有已暂存或已修改的文件。") }}
      </p>
    </div>

    <div v-else-if="loadFailed" class="rsb-review-empty" data-test="review-load-failed">
      <p class="rsb-review-empty-title">{{ localized("Could not load changes", "无法加载变更") }}</p>
      <button type="button" class="rsb-text-btn" @click="load()">{{ localized("Try again", "重试") }}</button>
    </div>

    <p v-else-if="!status && loading" class="rsb-review-loading" data-test="review-loading">{{ localized("Loading changes…", "正在加载变更…") }}</p>

    <p v-else-if="status && query.trim() && filteredTotal === 0" class="rsb-review-loading" data-test="review-no-match">
      {{ localized("No file matches this filter", "没有文件匹配这个过滤条件") }}
    </p>

    <div v-else-if="status" class="rsb-review-groups thin-scroll" data-test="review-groups">
      <section v-for="group in visibleGroups" :key="group.key" class="rsb-review-group" :data-group="group.key">
        <button
          type="button"
          class="rsb-review-group-head"
          :aria-expanded="!collapsed[group.key]"
          :data-test="`review-group-${group.key}`"
          @click="toggleGroup(group.key)"
        >
          <ChevronRight :size="14" :class="['rsb-chev', { 'is-open': !collapsed[group.key] }]" aria-hidden="true" />
          <span class="rsb-review-group-label">
            {{ group.key === "conflicted" ? localized("Conflicted", "冲突")
              : group.key === "staged" ? localized("Staged", "已暂存")
                : group.key === "unstaged" ? localized("Unstaged", "未暂存")
                  : localized("Untracked", "未跟踪") }}
          </span>
          <span class="rsb-review-group-count">{{ group.paths.length }}</span>
        </button>
        <ul v-if="!collapsed[group.key]" class="rsb-review-list">
          <li v-for="path in group.paths" :key="`${group.key}:${path}`" class="rsb-review-item">
            <div
              :class="['rsb-review-row', { 'is-selected': selectedPath === path && selectedGroup === group.key }]"
            >
              <button
                type="button"
                class="rsb-review-row-main"
                :aria-expanded="selectedPath === path && selectedGroup === group.key"
                :title="path"
                :data-test="`review-row-${group.key}`"
                @click="toggleRow(path, group.key)"
              >
                <span :class="['rsb-review-badge', `is-${statusLetter(status, group.key, path).toLowerCase()}`]">
                  {{ statusLetter(status, group.key, path) }}
                </span>
                <span class="rsb-review-path">
                  <span class="rsb-review-path-dir">{{ pathDirectory(path) }}</span>
                  <span class="rsb-review-path-name">{{ pathBasename(path) }}</span>
                </span>
              </button>
              <div class="rsb-review-row-actions">
                <button
                  v-if="group.stageable"
                  type="button"
                  class="rsb-icon-btn"
                  :disabled="!!operation"
                  :aria-label="localized('Stage file', '暂存该文件')"
                  :title="localized('Stage', '暂存')"
                  :data-test="`review-stage-${group.key}`"
                  @click="runPaths('stage', [path])"
                >
                  <ArrowDownToLine :size="13" aria-hidden="true" />
                </button>
                <button
                  v-if="group.unstageable"
                  type="button"
                  class="rsb-icon-btn"
                  :disabled="!!operation"
                  :aria-label="localized('Unstage file', '取消暂存该文件')"
                  :title="localized('Unstage', '取消暂存')"
                  :data-test="`review-unstage-${group.key}`"
                  @click="runPaths('unstage', [path])"
                >
                  <ArrowUpFromLine :size="13" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  class="rsb-icon-btn"
                  :aria-label="localized('Open file', '打开文件')"
                  :title="localized('Open in editor', '在编辑器打开')"
                  :data-test="`review-open-${group.key}`"
                  @click="openInEditor(path)"
                >
                  <FileText :size="13" aria-hidden="true" />
                </button>
              </div>
            </div>
            <div
              v-if="selectedPath === path && selectedGroup === group.key"
              class="rsb-review-diff"
              :data-test="`review-diff-${group.key}`"
            >
              <p v-if="diffLoading" class="rsb-review-diff-note">{{ localized("Loading diff…", "正在加载差异…") }}</p>
              <p v-else-if="diffError" class="rsb-review-diff-note is-error" role="alert">{{ diffError }}</p>
              <p v-else-if="diffBinary" class="rsb-review-diff-note">{{ localized("Binary file — no text diff.", "二进制文件，没有文本差异。") }}</p>
              <p v-else-if="diffEmpty" class="rsb-review-diff-note">
                {{ localized("No diff against the last commit.", "与上次提交没有差异。") }}
              </p>
              <template v-else-if="diff">
                <pre class="rsb-review-diff-body thin-scroll"><code><span
                  v-for="(line, index) in renderedDiff"
                  :key="index"
                  :class="['rsb-diff-line', `is-${line.kind}`]"
                >{{ line.text }}
</span></code></pre>
                <p v-if="diff.truncated" class="rsb-review-diff-note">{{ localized("Diff truncated.", "差异已截断。") }}</p>
              </template>
              <div class="rsb-review-diff-actions">
                <button
                  v-if="group.stageable"
                  type="button"
                  class="rsb-text-btn"
                  :disabled="!!operation"
                  @click="runPaths('stage', [path])"
                >{{ localized("Stage this file", "暂存该文件") }}</button>
                <button
                  v-if="group.unstageable"
                  type="button"
                  class="rsb-text-btn"
                  :disabled="!!operation"
                  @click="runPaths('unstage', [path])"
                >{{ localized("Unstage this file", "取消暂存") }}</button>
                <button
                  type="button"
                  class="rsb-text-btn"
                  @click="emit('openDiff', { path, staged: diffStagedFlag(group.key) })"
                >{{ localized("Open diff view", "打开差异视图") }}</button>
              </div>
            </div>
          </li>
        </ul>
      </section>
      <p v-if="status.truncated" class="rsb-review-note">
        {{ localized("The repository has more changes than shown.", "仓库的变更比这里显示的多。") }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.rsb-review {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  height: 100%;
  padding: 8px 10px 12px;
  color: rgb(var(--c-fg));
  font-size: 12.5px;
}
.rsb-review-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rsb-review-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: rgb(var(--c-fg-muted));
}
.rsb-review-count {
  font-weight: 600;
  color: rgb(var(--c-fg));
}
.rsb-review-branch,
.rsb-review-ahead {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.rsb-review-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.rsb-review-search {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1 1 120px;
  min-width: 0;
  height: 28px;
  padding: 0 6px;
  border-radius: var(--r-input);
  background: var(--fill-hover);
  color: rgb(var(--c-fg-muted));
}
.rsb-review-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: rgb(var(--c-fg));
  font: inherit;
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
.rsb-icon-btn:focus-visible,
.rsb-review-row-main:focus-visible,
.rsb-review-group-head:focus-visible,
.rsb-text-btn:focus-visible {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: 1px;
}
.rsb-spin { animation: rsb-spin 900ms linear infinite; }
@keyframes rsb-spin { to { transform: rotate(360deg); } }
.rsb-review-error {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--r-input);
  background: rgba(var(--c-danger-overlay), .08);
  color: rgb(var(--c-danger-text));
}
.rsb-review-empty,
.rsb-review-loading {
  margin: 24px 8px;
  text-align: center;
  color: rgb(var(--c-fg-muted));
}
.rsb-review-empty-title {
  margin: 0 0 4px;
  font-weight: 600;
  color: rgb(var(--c-fg));
}
.rsb-review-empty-body { margin: 0; line-height: 1.5; }
.rsb-review-groups {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.rsb-review-group + .rsb-review-group { margin-top: 6px; }
.rsb-review-group-head {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 4px 2px;
  border: 0;
  background: transparent;
  color: rgb(var(--c-fg-muted));
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  text-align: left;
}
.rsb-review-group-label { flex: 1; min-width: 0; }
.rsb-review-group-count { font-variant-numeric: tabular-nums; }
.rsb-chev { transition: transform var(--dur-fast) var(--ease); }
.rsb-chev.is-open { transform: rotate(90deg); }
.rsb-review-list { margin: 0; padding: 0; list-style: none; }
.rsb-review-row {
  display: flex;
  align-items: center;
  gap: 2px;
  border-radius: var(--r-item);
  transition: background-color var(--dur-micro) var(--ease);
}
.rsb-review-row:hover { background: var(--fill-hover); }
.rsb-review-row.is-selected { background: var(--accent-soft); }
.rsb-review-row-main {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  padding: 5px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.rsb-review-badge {
  flex: 0 0 auto;
  width: 14px;
  text-align: center;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: rgb(var(--c-fg-muted));
}
.rsb-review-badge.is-a { color: rgb(var(--c-run)); }
.rsb-review-badge.is-d { color: rgb(var(--c-danger-text)); }
.rsb-review-badge.is-u { color: rgb(var(--c-warn)); }
.rsb-review-path {
  display: flex;
  align-items: baseline;
  gap: 0;
  min-width: 0;
  overflow: hidden;
}
.rsb-review-path-dir,
.rsb-review-path-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rsb-review-path-dir { color: rgb(var(--c-fg-muted)); flex: 0 1 auto; }
.rsb-review-path-name { flex: 0 0 auto; max-width: 100%; }
.rsb-review-row-actions { display: flex; gap: 1px; flex: 0 0 auto; }
.rsb-review-diff {
  margin: 2px 0 6px 8px;
  padding: 6px 0 0;
  border-left: 1px solid var(--hairline-strong);
}
.rsb-review-diff-body {
  margin: 0;
  max-height: 260px;
  overflow: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre;
}
.rsb-diff-line { display: block; padding: 0 6px; }
.rsb-diff-line.is-add { background: rgba(var(--c-run), .1); color: rgb(var(--c-run)); }
.rsb-diff-line.is-del { background: rgba(var(--c-danger), .1); color: rgb(var(--c-danger-text)); }
.rsb-diff-line.is-meta { color: rgb(var(--c-fg-muted)); }
.rsb-review-diff-note {
  margin: 2px 6px;
  color: rgb(var(--c-fg-muted));
}
.rsb-review-diff-note.is-error { color: rgb(var(--c-danger-text)); }
.rsb-review-diff-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 4px 0;
}
.rsb-text-btn {
  padding: 3px 7px;
  border: 1px solid var(--hairline-strong);
  border-radius: var(--r-btn);
  background: transparent;
  color: rgb(var(--c-fg));
  font: inherit;
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease);
}
.rsb-text-btn:hover:not(:disabled) { background: var(--fill-hover); }
.rsb-text-btn:disabled { opacity: .5; cursor: default; }
.rsb-review-note { margin: 6px 4px; color: rgb(var(--c-fg-muted)); }

@media (pointer: coarse) {
  .rsb-icon-btn { width: 44px; height: 44px; }
  .rsb-review-row-main { min-height: 44px; }
  .rsb-text-btn { min-height: 44px; padding: 0 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-spin { animation: none; }
  .rsb-chev,
  .rsb-icon-btn,
  .rsb-review-row { transition: none; }
}
</style>
