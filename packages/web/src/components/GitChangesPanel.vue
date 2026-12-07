<script setup lang="ts">
import { computed, inject, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  Plus,
  RefreshCw,
  Undo2,
  X,
} from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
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

const { t } = useI18n();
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

const pluginManifest = computed(() => props.store.data.plugins.find((plugin) => plugin.id === "plugin-git"));
const gitEnabled = computed(() => props.enabled !== false && pluginManifest.value?.enabled !== false);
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

function fileStatus(path: string): GitFileStatus | undefined {
  return status.value?.files.find((file) => file.path === path);
}

function badge(path: string): string {
  const file = fileStatus(path);
  const value = file ? `${file.index}${file.worktree}`.trim() : "";
  return value || "M";
}

function splitPath(path: string): { dir: string; name: string } {
  return { dir: dirname(path), name: basename(path) };
}

function toggleGroup(key: string): void {
  collapsed.value = { ...collapsed.value, [key]: !collapsed.value[key] };
}

let statusRequest = 0;
let branchRequest = 0;

async function loadStatus(): Promise<void> {
  const current = target.value;
  if (!current || !gitEnabled.value) return;
  const account = props.store.accountEpoch();
  const workspace = current.workspace;
  const request = ++statusRequest;
  loading.value = true;
  error.value = "";
  errorCode.value = "";
  try {
    const result = await props.store.rpc<GitStatus>("plugin.git.status", {
      instanceId: current.instanceId,
      workspaceId: workspace,
    });
    if (request !== statusRequest || props.store.accountEpoch() !== account || target.value?.workspace !== workspace) return;
    status.value = result;
    if (!result.branch) branches.value = [];
  } catch (caught) {
    if (request !== statusRequest || props.store.accountEpoch() !== account || target.value?.workspace !== workspace) return;
    status.value = null;
    errorCode.value = rpcCode(caught);
    error.value = errorText(errorCode.value, rpcMessage(caught));
  } finally {
    if (request === statusRequest && props.store.accountEpoch() === account && target.value?.workspace === workspace) loading.value = false;
  }
}

async function loadBranches(): Promise<boolean> {
  const current = target.value;
  if (!current || !gitEnabled.value) return false;
  const request = ++branchRequest;
  branchLoading.value = true;
  try {
    const result = await props.store.rpc<BranchList>("plugin.git.branches", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
    });
    if (request === branchRequest) branches.value = result.branches;
    return true;
  } catch (caught) {
    const code = rpcCode(caught);
    if (code !== "not-a-git-repo") {
      errorCode.value = code;
      error.value = errorText(code, rpcMessage(caught));
    }
    return false;
  } finally {
    if (request === branchRequest) branchLoading.value = false;
  }
}

async function reload(): Promise<void> {
  await Promise.all([loadStatus(), loadBranches()]);
}

async function runPaths(
  name: string,
  paths: string[],
  operationName: "stage" | "unstage" | "discard" | "untrack",
): Promise<void> {
  const current = target.value;
  if (!current || paths.length === 0 || !gitEnabled.value) return;
  operation.value = operationName;
  error.value = "";
  errorCode.value = "";
  try {
    await props.store.rpc(`plugin.git.${name}`, {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      paths,
    });
    await loadStatus();
  } catch (caught) {
    errorCode.value = rpcCode(caught);
    error.value = errorText(errorCode.value, rpcMessage(caught));
  } finally {
    operation.value = "";
  }
}

async function stage(paths: string[]): Promise<void> {
  await runPaths("stage", paths, "stage");
}

async function unstage(paths: string[]): Promise<void> {
  await runPaths("unstage", paths, "unstage");
}

async function untrack(path: string): Promise<void> {
  await runPaths("untrack", [path], "untrack");
}

async function discard(path: string): Promise<void> {
  const confirmedTarget = target.value;
  if (!confirmedTarget) return;
  const untracked = status.value?.untracked.includes(path);
  const account = props.store.accountEpoch();
  const ok = await confirm({
    title: untracked ? t("files.git.discardUntrackedTitle") : t("files.git.discardTitle"),
    message: untracked
      ? t("files.git.discardUntrackedBody", { path })
      : t("files.git.discardBody", { path }),
    confirmLabel: untracked ? t("files.git.discardUntrackedConfirm") : t("files.git.discardConfirm"),
    tone: "danger",
  });
  if (!ok || account !== props.store.accountEpoch() || !sameTarget(confirmedTarget, target.value)) return;
  if (untracked) {
    operation.value = "discard";
    try {
      await props.store.rpc("plugin.files.delete", {
        instanceId: confirmedTarget.instanceId,
        workspaceId: confirmedTarget.workspace,
        path,
      });
      await loadStatus();
    } catch (caught) {
      errorCode.value = rpcCode(caught);
      error.value = errorText(errorCode.value, rpcMessage(caught));
    } finally {
      operation.value = "";
    }
    return;
  }
  await runPaths("discard", [path], "discard");
}

async function checkoutBranch(next: string): Promise<void> {
  const current = target.value;
  if (!current || !next || next === status.value?.branch) return;
  operation.value = "checkout";
  error.value = "";
  errorCode.value = "";
  try {
    await props.store.rpc("plugin.git.checkout", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      branch: next,
    });
    await reload();
  } catch (caught) {
    errorCode.value = rpcCode(caught);
    error.value = errorText(errorCode.value, rpcMessage(caught));
  } finally {
    operation.value = "";
  }
}

async function checkout(event: Event): Promise<void> {
  await checkoutBranch((event.target as HTMLSelectElement).value);
}

async function createBranch(): Promise<void> {
  const current = target.value;
  const name = branchName.value.trim();
  if (!current || !name) return;
  operation.value = "create-branch";
  error.value = "";
  errorCode.value = "";
  try {
    await props.store.rpc("plugin.git.createBranch", {
      instanceId: current.instanceId,
      workspaceId: current.workspace,
      name,
      ...(branchStart.value.trim() ? { base: branchStart.value.trim() } : {}),
    });
    branchName.value = "";
    branchStart.value = "";
    createOpen.value = false;
    await loadBranches();
  } catch (caught) {
    errorCode.value = rpcCode(caught);
    error.value = errorText(errorCode.value, rpcMessage(caught));
  } finally {
    operation.value = "";
  }
}

async function createBranchFrom(name: string, base = ""): Promise<void> {
  branchName.value = name;
  branchStart.value = base;
  await createBranch();
}

async function enableGit(): Promise<void> {
  try {
    await props.store.setPlugin("plugin-git", true);
    await reload();
  } catch { /* the disabled state remains */ }
}

function selectDiff(path: string, staged = false): void {
  selected.value = staged ? `staged:${path}` : path;
  emit("open-diff", { path, ...(staged ? { staged: true } : {}) });
}

function dismissError(): void {
  error.value = "";
  errorCode.value = "";
}

async function loadPlugins(): Promise<void> {
  if (props.store.data.plugins.length > 0) {
    pluginLoading.value = false;
    return;
  }
  try { await props.store.listPlugins(); } catch { /* direct RPC still works */ }
  finally { pluginLoading.value = false; }
}

watch(
  () => [props.scope?.instanceId, props.scope?.threadId, target.value?.workspace, target.value?.cwd, props.store.recentNamespace()] as const,
  () => {
    status.value = null;
    branches.value = [];
    selected.value = "";
    createOpen.value = false;
    branchName.value = "";
    branchStart.value = "";
    if (target.value && gitEnabled.value) void reload();
  },
  { immediate: true },
);

watch(gitEnabled, (enabled) => {
  if (enabled && target.value && !status.value) void reload();
});

onMounted(() => { void loadPlugins(); });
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
            :disabled="loading || Boolean(operation)"
            @click="reload"
          ><RefreshCw :size="13" :class="{ spin: loading }" /></button>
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
        <span class="git-count" data-test="git-change-count">{{ totalChanges }} {{ t("files.filesCount") }}</span>
      </div>

      <div v-if="error" class="git-error" data-test="git-error" role="alert">
        <span>{{ errorLabel }}</span>
        <button type="button" :aria-label="t('common.close')" @click="dismissError"><X :size="12" /></button>
      </div>
      <div v-else-if="isNotGit()" class="git-empty calm" data-test="git-not-repo">
        <GitBranch :size="22" />
        <strong>{{ t("files.notGitRepo") }}</strong>
        <span>{{ t("files.notGitRepoBody") }}</span>
      </div>

      <div class="git-groups">
        <div v-if="loading && !status" class="git-skeleton" aria-hidden="true">
          <span v-for="width in [80, 62, 74, 48, 68]" :key="width" :style="{ width: `${width}%` }" />
        </div>
        <div v-for="group in groups" :key="group.key" class="git-group" data-test="git-group">
          <div class="git-group-head">
            <button type="button" class="git-group-toggle" @click="toggleGroup(group.key)">
              <ChevronRight :size="11" :class="{ open: !collapsed[group.key] }" />
              <span>{{ group.label }}</span>
              <span class="git-group-count">{{ group.paths.length }}</span>
            </button>
            <button
              v-if="group.stageable && group.paths.length"
              type="button"
              class="git-group-action"
              data-test="git-stage-all"
              :disabled="Boolean(operation)"
              @click="stage(group.paths)"
            >{{ t("files.git.stageAll") }}</button>
          </div>
          <ul v-show="!collapsed[group.key]" class="git-file-list">
            <li v-for="path in group.paths" :key="`${group.key}:${path}`" class="git-file-row">
              <button
                type="button"
                class="git-file-main"
                data-test="git-file"
                :data-path="path"
                :class="{ selected: selected === path || selected === `staged:${path}` }"
                :title="path"
                @click="selectDiff(path, group.key === 'staged')"
              >
                <span class="git-badge" :class="`status-${badge(path)[0]}`">{{ badge(path) === "??" ? "U" : badge(path)[0] }}</span>
                <span class="git-file-name">
                  <span v-if="splitPath(path).dir" class="git-file-dir">{{ splitPath(path).dir }}/</span>{{ splitPath(path).name }}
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
  animation: git-create-in var(--dur-base) var(--ease);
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
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
  box-shadow: 0 0 0 3px var(--accent-soft);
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
  font: 600 11px inherit;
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
  font: 600 10px inherit;
  text-align: left;
  cursor: pointer;
}
.git-group-toggle svg {
  transition: transform var(--dur-base) var(--ease);
}
.git-group-toggle svg.open {
  transform: rotate(90deg);
}
.git-group-toggle:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.git-group-count {
  opacity: .65;
}
.git-group-action {
  height: 21px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--accent);
  font: 600 9.5px inherit;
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
  min-height: 26px;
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
  background: var(--fill-track);
  color: var(--fg-muted);
  font: 700 9px var(--font-mono);
}
.git-badge.status-M,
.git-badge.status-R {
  color: var(--warning);
}
.git-badge.status-A,
.git-badge.status-U {
  color: var(--success);
}
.git-badge.status-D {
  color: var(--danger);
}
.git-file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font: 11px var(--font-mono);
}
.git-file-dir {
  color: var(--fg-muted);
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
  transition: opacity var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease);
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
  animation: git-pulse 1.2s var(--ease) infinite alternate;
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
  .git-toolbar { min-height: 40px; }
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
}
</style>
