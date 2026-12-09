<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { Check, Copy, GitBranch, GitMerge, LoaderCircle, RefreshCw, ShieldCheck, Trash2, TriangleAlert } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import {
  abortMerge,
  cleanupWorktree,
  continueMerge,
  createWorktree,
  mergePreview as requestMergePreview,
  mergeWorktree,
  pluginApiUnavailable,
  worktreeStatus,
  type MergePreview,
  type WorktreeStatus,
} from "../lib/topic-worktree-trace-api";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  thread?: Thread | null;
  locale?: ThreadLocale | string;
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const localized = (en: string, zh: string) => resolveThreadLocale(props.locale) === "zh" ? zh : en;
const status = ref<WorktreeStatus | null>(null);
const preview = ref<MergePreview | null>(null);
const loading = ref(false);
const busy = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
const notice = ref<string | null>(null);
const branchName = ref("");
const baseBranch = ref("");
const targetBranch = ref("");
const deleteBranch = ref(false);
const retry = shallowRef<(() => void) | null>(null);
const copying = ref(false);
const copied = ref(false);
const copyError = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
let loadEpoch = 0;
let disposed = false;

const canCreate = computed(() => status.value?.isGit && !status.value.bound && !unavailable.value);
const canMerge = computed(() => Boolean(status.value?.bound && !status.value.merging && !unavailable.value));
const locked = computed(() => loading.value || busy.value);
const conflicts = computed(() => preview.value?.conflicts.length ? preview.value.conflicts : status.value?.conflicts ?? []);
const privateWorkspace = computed(() => {
  const thread = props.thread ?? props.store.pane(props.scope)?.thread;
  const settings = thread?.settings as { botWorkspace?: { managed?: boolean; workspaceId?: string; path?: string } } | undefined;
  const workspace = settings?.botWorkspace;
  return workspace?.managed === true && (workspace.workspaceId
    ? workspace.workspaceId === thread?.workspaceId
    : Boolean(workspace.path && workspace.path === status.value?.path));
});

function fail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function guardScope() {
  const instanceId = props.scope.instanceId;
  const threadId = props.scope.threadId;
  const account = props.store.accountEpoch();
  return () => !disposed && account === props.store.accountEpoch()
    && props.scope.instanceId === instanceId && props.scope.threadId === threadId;
}

async function load(): Promise<void> {
  if (busy.value) return;
  const current = ++loadEpoch;
  const scopeIsCurrent = guardScope();
  const isCurrent = () => current === loadEpoch && scopeIsCurrent();
  loading.value = true;
  error.value = null;
  retry.value = null;
  unavailable.value = false;
  try {
    const loaded = await worktreeStatus(props.store, props.scope);
    if (!isCurrent()) return;
    if (!status.value?.bound || !loaded.bound) targetBranch.value = loaded.baseBranch ?? "";
    status.value = loaded;
  } catch (cause) {
    if (!isCurrent()) return;
    status.value = null;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else {
      error.value = fail(cause);
      retry.value = load;
    }
  } finally {
    if (isCurrent()) loading.value = false;
  }
}

async function operate(operation: () => Promise<(() => void) | void>, success?: string): Promise<void> {
  if (busy.value || loading.value) return;
  const current = loadEpoch;
  const scopeIsCurrent = guardScope();
  const isCurrent = () => current === loadEpoch && scopeIsCurrent();
  busy.value = true;
  error.value = null;
  retry.value = null;
  notice.value = null;
  let commit: (() => void) | void;
  try {
    commit = await operation();
  } catch (cause) {
    if (isCurrent()) {
      error.value = fail(cause);
      retry.value = () => { void operate(operation, success); };
    }
    return;
  } finally {
    if (isCurrent()) busy.value = false;
  }
  if (!isCurrent()) return;
  commit?.();
  if (success) notice.value = success;
  await load();
}

function create(): void {
  void operate(async () => {
    const branch = branchName.value.trim();
    const base = baseBranch.value.trim();
    await createWorktree(props.store, props.scope, {
      ...(branch ? { branchName: branch } : {}),
      ...(base ? { baseBranch: base } : {}),
    });
    return () => {
      branchName.value = "";
      baseBranch.value = "";
    };
  }, t("worktreeCreated"));
}

function previewMerge(): void {
  void operate(async () => {
    const target = targetBranch.value.trim() || undefined;
    const next = await requestMergePreview(props.store, props.scope, target);
    return () => { preview.value = next; };
  });
}

function merge(): void {
  void operate(async () => {
    const target = targetBranch.value.trim() || undefined;
    const result = await mergeWorktree(props.store, props.scope, target);
    return () => {
      if (result.conflicts.length) {
        preview.value = {
          clean: false,
          targetBranch: target ?? "",
          changedFiles: preview.value?.changedFiles ?? [],
          conflicts: result.conflicts,
        };
        error.value = null;
      } else {
        notice.value = t("worktreeMerged");
        preview.value = null;
      }
    };
  });
}

function continueCurrentMerge(): void {
  void operate(async () => {
    const result = await continueMerge(props.store, props.scope);
    return () => { notice.value = result.merged ? t("worktreeMerged") : null; };
  });
}

function abortCurrentMerge(): void {
  void operate(async () => {
    await abortMerge(props.store, props.scope);
    return () => { preview.value = null; };
  });
}

function cleanup(): void {
  void operate(async () => {
    const removeBranch = deleteBranch.value;
    await cleanupWorktree(props.store, props.scope, removeBranch);
    return () => {
      deleteBranch.value = false;
      preview.value = null;
      status.value = null;
    };
  }, t("worktreeCleaned"));
}

async function copyPath(): Promise<void> {
  const path = status.value?.path;
  if (!path || copying.value) return;
  const isCurrent = guardScope();
  copying.value = true;
  copyError.value = false;
  let ok = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(path);
      ok = true;
    } catch { /* Non-secure contexts and permission prompts can block Clipboard API. */ }
  }
  if (!isCurrent()) return;
  if (!ok && typeof document.execCommand === "function") {
    const focused = document.activeElement;
    const selection = document.createElement("textarea");
    selection.value = path;
    selection.readOnly = true;
    selection.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    document.body.append(selection);
    try {
      selection.select();
      ok = document.execCommand("copy");
    } catch { /* The browser may also disallow copying through execCommand. */ }
    finally {
      selection.remove();
      if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }
  }
  copying.value = false;
  copyError.value = !ok;
  copied.value = ok;
  clearTimeout(copiedTimer);
  if (ok) copiedTimer = setTimeout(() => { copied.value = false; }, 1600);
}

watch([branchName, baseBranch, targetBranch, deleteBranch], () => {
  retry.value = null;
});

watch(
  [() => props.scope.instanceId, () => props.scope.threadId, () => props.store.recentNamespace()],
  () => {
    status.value = null;
    preview.value = null;
    error.value = null;
    notice.value = null;
    busy.value = false;
    branchName.value = "";
    baseBranch.value = "";
    targetBranch.value = "";
    deleteBranch.value = false;
    copying.value = false;
    copied.value = false;
    copyError.value = false;
    clearTimeout(copiedTimer);
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(copiedTimer);
});
</script>

<template>
  <section class="worktree-panel" data-test="conversation-worktree-panel" :aria-busy="locked">
    <header class="worktree-header">
      <div class="worktree-title">
        <GitBranch :size="15" aria-hidden="true" />
        <h2>{{ t("worktree") }}</h2>
      </div>
      <button type="button" class="worktree-icon" data-test="worktree-refresh" :aria-label="t('worktreeRefresh')" :title="t('worktreeRefresh')" :disabled="locked" @click="load">
        <RefreshCw :size="14" :class="{ spinning: loading }" />
      </button>
    </header>

    <p v-if="unavailable" class="worktree-note" data-test="worktree-unavailable">{{ t("worktreeUnavailable") }}</p>
    <p v-else-if="loading && !status" class="worktree-note" data-test="worktree-loading">
      <LoaderCircle :size="13" class="spinning" /> {{ t("worktreeLoading") }}
    </p>
    <p v-else-if="status && !status.isGit" class="worktree-note" data-test="worktree-not-git">{{ t("worktreeNotGit") }}</p>

    <div v-if="status && (status.isGit || status.path)" class="worktree-card">
      <div class="worktree-badges">
        <span v-if="privateWorkspace" class="worktree-badge private" data-test="worktree-private">
          {{ localized("Private workspace", "专属私有工作区") }}
        </span>
        <span v-if="status.isGit" class="worktree-badge">
          {{ status.bound ? localized("Isolated worktree", "隔离工作树") : localized("Workspace repository", "工作区仓库") }}
        </span>
        <span v-if="status.isGit && !status.merging" class="worktree-badge" :class="{ dirty: status.dirtyFiles.length }">
          {{ status.dirtyFiles.length ? localized("Uncommitted changes", "未提交变更") : localized("Clean", "无未提交变更") }}
        </span>
      </div>
      <dl class="worktree-facts" data-test="worktree-status">
        <div v-if="status.branch"><dt>{{ t("worktreeBranch") }}</dt><dd><strong>{{ status.branch }}</strong></dd></div>
        <div v-if="status.path">
          <dt>{{ t("worktreePath") }}</dt>
          <dd class="worktree-path">
            <code :title="status.path">{{ status.path }}</code>
            <button type="button" class="worktree-secondary" data-test="worktree-copy-path" :disabled="copying" @click="copyPath">
              <Check v-if="copied" :size="13" aria-hidden="true" />
              <Copy v-else :size="13" aria-hidden="true" />
              <span aria-live="polite">{{ copied ? localized("Copied", "已复制") : localized("Copy path", "复制路径") }}</span>
            </button>
          </dd>
        </div>
        <div v-if="status.baseBranch"><dt>{{ t("worktreeBase") }}</dt><dd>{{ status.baseBranch }}</dd></div>
        <template v-if="status.isGit">
          <div><dt>{{ t("worktreeAhead") }}</dt><dd>{{ status.ahead }}</dd></div>
          <div><dt>{{ t("worktreeBehind") }}</dt><dd>{{ status.behind }}</dd></div>
        </template>
      </dl>
      <p v-if="copyError" class="worktree-note is-danger" role="alert">
        {{ localized("Couldn’t copy the path. Select it to copy manually.", "无法复制路径，可选中路径手动复制。") }}
      </p>
      <p v-if="status.merging" class="worktree-warning" data-test="worktree-merging">
        <TriangleAlert :size="13" /> {{ t("worktreeMerging") }}
      </p>
    </div>

    <template v-if="status?.isGit && !unavailable">
      <div v-if="status.dirtyFiles.length" class="worktree-list" data-test="worktree-dirty">
        <strong>{{ t("worktreeDirty") }}</strong>
        <code v-for="file in status.dirtyFiles.slice(0, 20)" :key="file">{{ file }}</code>
        <span v-if="status.dirtyFiles.length > 20">+{{ status.dirtyFiles.length - 20 }}</span>
      </div>
      <div v-if="conflicts.length" class="worktree-list is-danger" data-test="worktree-conflicts">
        <strong>{{ t("worktreeConflicts") }}</strong>
        <code v-for="file in conflicts.slice(0, 20)" :key="file">{{ file }}</code>
      </div>

      <form v-if="canCreate" class="worktree-create" data-test="worktree-create-form" @submit.prevent="create">
        <input v-model="branchName" data-test="worktree-branch-name" :aria-label="t('worktreeBranchName')" :placeholder="t('worktreeBranchName')" :disabled="locked" />
        <input v-model="baseBranch" data-test="worktree-base-branch" :aria-label="t('worktreeBaseBranch')" :placeholder="t('worktreeBaseBranch')" :disabled="locked" />
        <button type="submit" class="worktree-primary" data-test="worktree-create" :disabled="locked">
          {{ busy ? t("worktreeCreating") : t("worktreeCreate") }}
        </button>
      </form>

      <div v-if="status.bound" class="worktree-actions">
        <label class="worktree-target">
          <span>{{ t("worktreeTarget") }}</span>
          <input v-model="targetBranch" data-test="worktree-target" :disabled="locked" />
        </label>
        <button type="button" class="worktree-secondary" data-test="worktree-preview" :disabled="locked || status.merging" @click="previewMerge">
          {{ t("worktreePreview") }}
        </button>
        <button type="button" class="worktree-primary" data-test="worktree-merge" :disabled="locked || !canMerge" @click="merge">
          <GitMerge :size="13" /> {{ t("worktreeMerge") }}
        </button>
        <button v-if="status.merging" type="button" class="worktree-secondary" data-test="worktree-continue" :disabled="locked" @click="continueCurrentMerge">
          <ShieldCheck :size="13" /> {{ t("worktreeContinue") }}
        </button>
        <button v-if="status.merging" type="button" class="worktree-secondary is-danger" data-test="worktree-abort" :disabled="locked" @click="abortCurrentMerge">
          {{ t("worktreeAbort") }}
        </button>
        <label class="worktree-delete-branch">
          <input v-model="deleteBranch" type="checkbox" data-test="worktree-delete-branch" :disabled="locked" />
          <span>{{ t("worktreeDeleteBranch") }}</span>
        </label>
        <button type="button" class="worktree-secondary is-danger" data-test="worktree-cleanup" :disabled="locked || status.merging" @click="cleanup">
          <Trash2 :size="13" /> {{ t("worktreeCleanup") }}
        </button>
      </div>

      <div v-if="preview" class="worktree-preview" data-test="worktree-preview-result">
        <p :class="preview.clean ? 'is-clean' : 'is-danger'" data-test="worktree-preview-summary">
          {{ preview.clean ? t("worktreePreviewClean") : t("worktreeConflicts") }}
        </p>
        <p v-if="preview.targetBranch" class="worktree-note">{{ t("worktreeTarget") }}: {{ preview.targetBranch }}</p>
        <div v-if="preview.changedFiles.length" class="worktree-list">
          <strong>{{ t("worktreePreviewChanged") }}</strong>
          <code v-for="file in preview.changedFiles.slice(0, 30)" :key="file">{{ file }}</code>
        </div>
        <p v-else-if="preview.clean" class="worktree-note">{{ t("worktreeNoChanges") }}</p>
      </div>
    </template>

    <p v-if="notice" class="worktree-note is-success" role="status" data-test="worktree-notice">{{ notice }}</p>
    <p v-if="busy" class="worktree-note" role="status">
      <LoaderCircle :size="13" class="spinning" aria-hidden="true" /> {{ localized("Working…", "正在处理…") }}
    </p>
    <div v-if="error" class="worktree-error" data-test="worktree-error">
      <p class="worktree-note is-danger" role="alert">{{ error }}</p>
      <button v-if="retry" type="button" class="worktree-secondary" data-test="worktree-retry" :disabled="locked" @click="retry?.()">
        {{ localized("Retry", "重试") }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.worktree-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.625rem; }
.worktree-header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.worktree-title { display: flex; align-items: center; gap: 0.375rem; }
.worktree-title h2 { margin: 0; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--fg-muted); }
.worktree-icon {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.worktree-icon:hover { background: var(--fill-hover); color: var(--fg); }
.worktree-icon:disabled { opacity: 0.55; cursor: default; }
.spinning { animation: worktree-spin 0.9s linear infinite; }
@keyframes worktree-spin { to { transform: rotate(360deg); } }
.worktree-note, .worktree-warning { display: flex; align-items: center; gap: 0.375rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.worktree-note.is-danger, .worktree-warning { color: var(--danger); }
.worktree-note.is-success { color: var(--success, var(--accent)); }
.worktree-card {
  display: grid;
  gap: 0.625rem;
  padding: 0.75rem;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface);
}
.worktree-badges { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.worktree-badges:empty { display: none; }
.worktree-badge {
  padding: 0.2rem 0.5rem;
  border-radius: 1rem;
  color: var(--fg-muted);
  background: var(--fill-track);
  font-size: 0.6875rem;
  font-weight: 600;
}
.worktree-badge.private { color: var(--accent); background: var(--accent-soft); }
.worktree-badge.dirty { color: var(--warning); background: color-mix(in srgb, var(--warning) 12%, transparent); }
.worktree-facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 0.25rem 0.5rem;
  margin: 0;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.worktree-facts > div { display: contents; }
.worktree-facts dt { color: var(--fg-muted); }
.worktree-facts dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.worktree-facts code { font-family: var(--font-mono); font-size: 0.6875rem; }
.worktree-facts dt { align-self: start; }
.worktree-path { display: flex; align-items: start; flex-wrap: wrap; gap: 0.375rem 0.625rem; }
.worktree-path code { flex: 1 1 10rem; min-width: 0; user-select: text; }
.worktree-path button { min-width: 6rem; }
.worktree-list {
  display: grid;
  gap: 0.125rem;
  max-height: 9rem;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  padding: 0.5rem;
  font-size: 0.6875rem;
}
.worktree-list.is-danger { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); color: var(--danger); }
.worktree-list strong { color: var(--fg-muted); font-weight: 600; }
.worktree-list code { font-family: var(--font-mono); overflow-wrap: anywhere; }
.worktree-create { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.375rem; }
.worktree-create input, .worktree-target input {
  min-width: 0;
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.75rem;
}
.worktree-create button { grid-column: 1 / -1; }
.worktree-actions { display: flex; flex-wrap: wrap; align-items: end; gap: 0.375rem; }
.worktree-target { display: grid; gap: 0.25rem; min-width: 0; flex: 1 1 10rem; color: var(--fg-muted); font-size: 0.6875rem; }
.worktree-delete-branch { display: flex; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.worktree-delete-branch input { margin: 0; }
.worktree-primary, .worktree-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.worktree-primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.worktree-secondary { background: var(--surface); color: var(--fg); }
.worktree-secondary.is-danger { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); color: var(--danger); }
.worktree-primary:disabled, .worktree-secondary:disabled { opacity: 0.55; cursor: default; }
.worktree-preview { display: grid; gap: 0.375rem; border-top: 1px solid var(--border); padding-top: 0.5rem; }
.worktree-preview p { margin: 0; font-size: 0.75rem; }
.worktree-preview .is-clean { color: var(--accent); }
.worktree-preview .is-danger { color: var(--danger); }
.worktree-error {
  display: flex;
  align-items: start;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.625rem;
  border-radius: 0.5rem;
  background: color-mix(in srgb, var(--danger) 8%, transparent);
}
.worktree-error p, .worktree-preview p { overflow-wrap: anywhere; min-width: 0; }
.worktree-error button { flex: none; }
@media (max-width: 720px) {
  .worktree-create { grid-template-columns: 1fr; }
  .worktree-panel button, .worktree-create input, .worktree-target input, .worktree-delete-branch { min-height: 44px; }
  .worktree-panel button { min-width: 44px; }
  .worktree-create input, .worktree-target input { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .worktree-panel .spinning { animation: none; }
}
</style>
