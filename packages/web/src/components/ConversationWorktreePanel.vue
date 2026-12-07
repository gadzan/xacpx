<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { GitBranch, GitMerge, LoaderCircle, RefreshCw, ShieldCheck, Trash2, TriangleAlert } from "lucide-vue-next";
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
let epoch = 0;

const canCreate = computed(() => status.value?.isGit && !status.value.bound && !unavailable.value);
const canMerge = computed(() => Boolean(status.value?.bound && !status.value.merging && !unavailable.value));
const conflicts = computed(() => preview.value?.conflicts.length ? preview.value.conflicts : status.value?.conflicts ?? []);

function fail(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  loading.value = true;
  error.value = null;
  unavailable.value = false;
  try {
    const loaded = await worktreeStatus(props.store, props.scope);
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    status.value = loaded;
    targetBranch.value = loaded.baseBranch ?? "";
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    status.value = null;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = fail(cause);
  } finally {
    if (current === epoch) loading.value = false;
  }
}

async function operate(run: () => Promise<(() => void) | void>, success?: string): Promise<void> {
  if (busy.value) return;
  const current = ++epoch;
  const account = props.store.accountEpoch();
  busy.value = true;
  error.value = null;
  notice.value = null;
  let commit: (() => void) | void;
  try {
    commit = await run();
  } catch (cause) {
    if (current === epoch && account === props.store.accountEpoch()) error.value = fail(cause);
    return;
  } finally {
    if (current === epoch) busy.value = false;
  }
  if (current !== epoch || account !== props.store.accountEpoch()) return;
  commit?.();
  if (success) notice.value = success;
  await load();
}

function create(): void {
  void operate(async () => {
    await createWorktree(props.store, props.scope, {
      ...(branchName.value.trim() ? { branchName: branchName.value.trim() } : {}),
      ...(baseBranch.value.trim() ? { baseBranch: baseBranch.value.trim() } : {}),
    });
    return () => {
      branchName.value = "";
      baseBranch.value = "";
    };
  }, t("worktreeCreated"));
}

function previewMerge(): void {
  void operate(async () => {
    const next = await requestMergePreview(props.store, props.scope, targetBranch.value.trim() || undefined);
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
    await cleanupWorktree(props.store, props.scope, deleteBranch.value);
    return () => {
      deleteBranch.value = false;
      preview.value = null;
      status.value = null;
    };
  }, t("worktreeCleaned"));
}

watch(
  [() => props.scope.instanceId, () => props.scope.threadId, () => props.store.recentNamespace()],
  () => {
    status.value = null;
    preview.value = null;
    error.value = null;
    notice.value = null;
    busy.value = false;
    void load();
  },
  { immediate: true },
);
</script>

<template>
  <section class="worktree-panel" data-test="conversation-worktree-panel">
    <header class="worktree-header">
      <div class="worktree-title">
        <GitBranch :size="15" aria-hidden="true" />
        <h2>{{ t("worktree") }}</h2>
      </div>
      <button type="button" class="worktree-icon" data-test="worktree-refresh" :aria-label="t('worktreeRefresh')" :title="t('worktreeRefresh')" :disabled="loading || busy" @click="load">
        <RefreshCw :size="14" :class="{ spinning: loading }" />
      </button>
    </header>

    <p v-if="unavailable" class="worktree-note" data-test="worktree-unavailable">{{ t("worktreeUnavailable") }}</p>
    <p v-else-if="loading && !status" class="worktree-note" data-test="worktree-loading">
      <LoaderCircle :size="13" class="spinning" /> {{ t("worktreeLoading") }}
    </p>
    <p v-else-if="error && !status" class="worktree-note is-danger" role="alert" data-test="worktree-error">{{ error }}</p>
    <p v-else-if="status && !status.isGit" class="worktree-note" data-test="worktree-not-git">{{ t("worktreeNotGit") }}</p>

    <template v-if="status?.isGit && !unavailable">
      <dl class="worktree-facts" data-test="worktree-status">
        <div v-if="status.bound"><dt>{{ t("worktreePath") }}</dt><dd><code>{{ status.path }}</code></dd></div>
        <div v-if="status.branch"><dt>{{ t("worktreeBranch") }}</dt><dd>{{ status.branch }}</dd></div>
        <div v-if="status.baseBranch"><dt>{{ t("worktreeBase") }}</dt><dd>{{ status.baseBranch }}</dd></div>
        <div><dt>{{ t("worktreeAhead") }}</dt><dd>{{ status.ahead }}</dd></div>
        <div><dt>{{ t("worktreeBehind") }}</dt><dd>{{ status.behind }}</dd></div>
      </dl>
      <p v-if="status.merging" class="worktree-warning" data-test="worktree-merging">
        <TriangleAlert :size="13" /> {{ t("worktreeMerging") }}
      </p>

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
        <input v-model="branchName" data-test="worktree-branch-name" :placeholder="t('worktreeBranchName')" :disabled="busy" />
        <input v-model="baseBranch" data-test="worktree-base-branch" :placeholder="t('worktreeBaseBranch')" :disabled="busy" />
        <button type="submit" class="worktree-primary" data-test="worktree-create" :disabled="busy">
          {{ busy ? t("worktreeCreating") : t("worktreeCreate") }}
        </button>
      </form>

      <div v-if="status.bound" class="worktree-actions">
        <label class="worktree-target">
          <span>{{ t("worktreeTarget") }}</span>
          <input v-model="targetBranch" data-test="worktree-target" :disabled="busy" />
        </label>
        <button type="button" class="worktree-secondary" data-test="worktree-preview" :disabled="busy || status.merging" @click="previewMerge">
          {{ t("worktreePreview") }}
        </button>
        <button type="button" class="worktree-primary" data-test="worktree-merge" :disabled="busy || !canMerge" @click="merge">
          <GitMerge :size="13" /> {{ t("worktreeMerge") }}
        </button>
        <button v-if="status.merging" type="button" class="worktree-secondary" data-test="worktree-continue" :disabled="busy" @click="continueCurrentMerge">
          <ShieldCheck :size="13" /> {{ t("worktreeContinue") }}
        </button>
        <button v-if="status.merging" type="button" class="worktree-secondary is-danger" data-test="worktree-abort" :disabled="busy" @click="abortCurrentMerge">
          {{ t("worktreeAbort") }}
        </button>
        <label class="worktree-delete-branch">
          <input v-model="deleteBranch" type="checkbox" data-test="worktree-delete-branch" :disabled="busy" />
          <span>{{ t("worktreeDeleteBranch") }}</span>
        </label>
        <button type="button" class="worktree-secondary is-danger" data-test="worktree-cleanup" :disabled="busy || status.merging" @click="cleanup">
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

    <p v-if="notice" class="worktree-note is-success" data-test="worktree-notice">{{ notice }}</p>
    <p v-if="error && status" class="worktree-note is-danger" role="alert" data-test="worktree-error">{{ error }}</p>
  </section>
</template>

<style scoped>
.worktree-panel { display: grid; gap: 0.625rem; }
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
.worktree-note, .worktree-warning { display: flex; align-items: center; gap: 0.375rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.worktree-note.is-danger, .worktree-warning { color: var(--danger); }
.worktree-note.is-success { color: var(--success, var(--accent)); }
.worktree-facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 0.25rem 0.5rem;
  margin: 0;
  font-size: 0.75rem;
}
.worktree-facts > div { display: contents; }
.worktree-facts dt { color: var(--fg-muted); }
.worktree-facts dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.worktree-facts code { font-family: var(--font-mono); font-size: 0.6875rem; }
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
.worktree-target { display: grid; gap: 0.25rem; min-width: 10rem; flex: 1 1 10rem; color: var(--fg-muted); font-size: 0.6875rem; }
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
@media (max-width: 640px) {
  .worktree-create { grid-template-columns: 1fr; }
}
</style>
