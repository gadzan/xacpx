<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  Check,
  Copy,
  Download,
  FileDiff,
  FileText,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Search,
  WrapText,
  X,
} from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import PluginSlot from "../thread/PluginSlot.vue";
import CodeEditor from "./CodeEditor.vue";
import { confirm } from "../lib/use-confirm";
import { dirname, formatBytes } from "../lib/file-icons";
import { parseUnifiedDiff, type ParsedDiff } from "../lib/unified-diff";
import {
  absoluteWorkspacePath,
  downloadBase64File,
  rpcCode,
  rpcMessage,
  workspaceTargetFor,
  type FilesDownloadResult,
  type FilesTreeEntry,
  type FilesTreeResult,
  type WorkspaceTarget,
} from "../lib/workspace-files";
import {
  centerDraftFor,
  centerTabsFor,
  clearCenterDraft,
  setCenterDraft,
} from "../lib/center-tabs";

interface ReadResult {
  path: string;
  content: string;
  revision?: number;
}

interface WriteResult {
  path: string;
  revision: number;
}

interface DiffResult {
  diff: string;
  path?: string;
  staged: boolean;
  truncated: boolean;
}

const props = defineProps<{
  store: ThreadEngine;
  scope?: ThreadScope | null;
  path?: string;
  diffPath?: string;
  staged?: boolean;
  line?: number;
  lineRev?: number;
  tabId?: string;
  locale?: string;
}>();

const emit = defineEmits<{
  dirty: [dirty: boolean];
  close: [];
  saved: [path: string];
  downloaded: [path: string];
}>();

const { t, locale } = useI18n();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const root = ref<HTMLElement | null>(null);
const editor = ref<InstanceType<typeof CodeEditor> | null>(null);

const loading = ref(false);
const error = ref("");
const errorCode = ref("");
const content = ref("");
const savedContent = ref("");
const revision = ref<number | undefined>();
const editing = ref(false);
const saving = ref(false);
const conflict = ref(false);
const metadata = ref<FilesTreeEntry | null>(null);
const workspaceRoot = ref("");
const diffResult = ref<DiffResult | null>(null);
const downloadedBusy = ref(false);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;
const contentCopied = ref(false);
let contentCopyTimer: ReturnType<typeof setTimeout> | undefined;
let contentCopyEpoch = 0;
let loadEpoch = 0;
let saveEpoch = 0;
let disposed = false;

const isZh = computed(() => (props.locale ?? locale.value).toLowerCase().startsWith("zh"));
const copyLabel = computed(() => t("files.menu.copyPath"));
const copiedLabel = computed(() => isZh.value ? "已复制" : "Copied");
const copyFailedLabel = computed(() => isZh.value ? "无法复制路径。" : "Couldn't copy the path.");
const copyContentLabel = computed(() => isDiff.value ? (isZh.value ? "复制差异" : "Copy diff") : (isZh.value ? "复制内容" : "Copy content"));
const copyContentFailedLabel = computed(() => isDiff.value ? (isZh.value ? "无法复制差异内容。" : "Couldn't copy the diff.") : (isZh.value ? "无法复制文件内容。" : "Couldn't copy the file contents."));
const WORD_WRAP_STORAGE_KEY = "xacpx.files.wordWrap";
function readWrapPreference(): boolean {
  try { return localStorage.getItem(WORD_WRAP_STORAGE_KEY) === "1"; }
  catch { return false; }
}
const wrapLines = ref(readWrapPreference());
const wrapLabel = computed(() => isZh.value ? "切换自动换行 (Alt+Z)" : "Toggle word wrap (Alt+Z)");
function setWrapLines(on: boolean): void {
  wrapLines.value = on;
  try { localStorage.setItem(WORD_WRAP_STORAGE_KEY, on ? "1" : "0"); }
  catch { /* storage disabled: the toggle still applies for this view */ }
}
const pathSegments = computed(() => title.value.split(/[\\/]+/).filter(Boolean));
const saveStatus = computed(() => saving.value ? t("files.saving") : dirty.value ? t("files.unsaved") : "");

const workspace = computed<WorkspaceTarget | null>(() => props.scope ? workspaceTargetFor(props.store, props.scope) : null);
const isDiff = computed(() => Boolean(props.diffPath));
const absolutePath = computed(() => {
  if (!workspace.value || !props.path) return "";
  return absoluteWorkspacePath(workspaceRoot.value || workspace.value.cwd, props.path);
});
const tabId = computed(() => props.tabId ?? (props.path ? `file:${props.path}` : ""));
const dirty = computed(() => !isDiff.value && editing.value && content.value !== savedContent.value);
const binary = computed(() => !isDiff.value && (metadata.value?.isBinary === true || content.value.includes("\u0000")));
const canEdit = computed(() => Boolean(props.path && !binary.value && content.value.length <= 1_000_000));
const sizeLabel = computed(() => metadata.value ? formatBytes(metadata.value.size) : "");
const lineCount = computed(() => content.value ? content.value.split("\n").length : 0);
const parsedDiff = computed<ParsedDiff | null>(() => diffResult.value ? parseUnifiedDiff(diffResult.value.diff) : null);
// What the one-click copy button sends to the clipboard: the raw diff in
// diff mode, otherwise the live buffer (content holds the unsaved draft
// while editing). Empty while loading, for binary files, and for empty
// files — those states hide the button entirely.
const copyableBody = computed(() => {
  if (loading.value) return "";
  if (isDiff.value) return diffResult.value?.diff ?? "";
  if (binary.value) return "";
  return content.value;
});
const diffLabel = computed(() => props.diffPath ? props.diffPath : "");
const title = computed(() => props.path ?? props.diffPath ?? "");
const context = computed(() => ({
  scope: props.scope ?? undefined,
  thread: props.scope ? props.store.pane(props.scope)?.thread : undefined,
  state: host?.getState(),
  path: props.path,
  diffPath: props.diffPath,
  staged: props.staged === true,
  dirty: dirty.value,
  editing: editing.value,
  binary: binary.value,
  revision: revision.value,
  save,
  reload,
}));

function errorLabel(code: string, fallback: string): string {
  const known: Record<string, string> = {
    "stale-write": t("files.staleConflict"),
    "files-write-disabled": t("files.writeDisabled"),
    "is-binary": t("files.binaryNotEditable"),
    "file-too-large": t("files.tooLarge"),
    "not-found": t("files.errors.notFound"),
    "path-outside-workspace": t("files.errors.outside"),
    "not-a-git-repo": t("files.notGitRepoBody"),
    "files-failed": fallback,
    "unknown-rpc": t("files.pluginDisabledBody"),
  };
  return known[code] ?? fallback ?? code;
}

function resetContentCopy(): void {
  contentCopyEpoch += 1;
  if (contentCopyTimer) clearTimeout(contentCopyTimer);
  contentCopyTimer = undefined;
  contentCopied.value = false;
}

function resetView(): void {
  resetContentCopy();
  saveEpoch += 1;
  saving.value = false;
  loading.value = false;
  error.value = "";
  errorCode.value = "";
  content.value = "";
  savedContent.value = "";
  revision.value = undefined;
  editing.value = false;
  conflict.value = false;
  metadata.value = null;
  workspaceRoot.value = "";
  diffResult.value = null;
}

function persistDraft(): void {
  if (!dirty.value || !tabId.value) return;
  setCenterDraft(
    props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "",
    tabId.value,
    content.value,
  );
}

function restoreDraft(sessionKey: string): string | undefined {
  return tabId.value ? centerDraftFor(sessionKey, tabId.value) : undefined;
}

async function loadMetadata(epoch: number, target: WorkspaceTarget, path: string): Promise<void> {
  try {
    const result = await props.store.rpc<FilesTreeResult>("plugin.files.tree", {
      instanceId: target.instanceId,
      workspaceId: target.workspace,
      path: dirname(path),
      depth: 1,
      includeHidden: true,
    });
    if (disposed || epoch !== loadEpoch) return;
    workspaceRoot.value = result.root;
    metadata.value = result.entries.find((entry) => entry.relativePath === path) ?? null;
  } catch {
    if (disposed || epoch !== loadEpoch) return;
    // Metadata is optional: Core files.read still gives the content and revision.
    metadata.value = null;
  }
}

async function load(): Promise<void> {
  const epoch = ++loadEpoch;
  const target = workspace.value;
  const path = props.path;
  resetView();
  if (disposed) return;
  if (!target) {
    errorCode.value = "unknown-workspace";
    error.value = t("files.noWorkspaceBody");
    return;
  }
  loading.value = true;
  try {
    if (isDiff.value && props.diffPath) {
      const result = await props.store.rpc<DiffResult>("plugin.git.diff", {
        instanceId: target.instanceId,
        workspaceId: target.workspace,
        path: props.diffPath,
        staged: props.staged === true,
      });
      if (disposed || epoch !== loadEpoch) return;
      diffResult.value = result;
      return;
    }
    if (!path) return;
    await loadMetadata(epoch, target, path);
    if (disposed || epoch !== loadEpoch) return;
    const absolute = absoluteWorkspacePath(workspaceRoot.value || target.cwd, path);
    const result = await props.store.rpc<ReadResult>("files.read", {
      instanceId: target.instanceId,
      path: absolute,
    });
    if (disposed || epoch !== loadEpoch || props.path !== path) return;
    content.value = result.content;
    savedContent.value = result.content;
    revision.value = result.revision;
    const sessionKey = props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "";
    const draft = restoreDraft(sessionKey);
    if (draft !== undefined && draft !== result.content && !binary.value && canEdit.value) {
      content.value = draft;
      editing.value = true;
    }
  } catch (caught) {
    if (disposed || epoch !== loadEpoch) return;
    errorCode.value = rpcCode(caught);
    error.value = errorLabel(errorCode.value, rpcMessage(caught));
  } finally {
    if (!disposed && epoch === loadEpoch) loading.value = false;
  }
}

async function save(overwrite = false): Promise<void> {
  const target = workspace.value;
  const path = props.path;
  if (!target || !path || !editing.value || saving.value) return;
  if (content.value.length > 1_000_000) {
    errorCode.value = "file-too-large";
    error.value = errorLabel("file-too-large", "");
    return;
  }
  const saveId = ++saveEpoch;
  const epoch = loadEpoch;
  const sentContent = content.value;
  saving.value = true;
  error.value = "";
  errorCode.value = "";
  conflict.value = false;
  try {
    const result = await props.store.rpc<WriteResult>("files.write", {
      instanceId: target.instanceId,
      path: absolutePath.value,
      content: sentContent,
      ...(overwrite || revision.value === undefined ? {} : { expectedRevision: revision.value }),
    });
    if (disposed || saveId !== saveEpoch || epoch !== loadEpoch || props.path !== path) return;
    savedContent.value = sentContent;
    revision.value = result.revision;
    editing.value = content.value !== sentContent;
    conflict.value = false;
    if (!editing.value && tabId.value) clearCenterDraft(props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "", tabId.value);
    emit("saved", path);
  } catch (caught) {
    if (disposed || saveId !== saveEpoch || epoch !== loadEpoch || props.path !== path) return;
    const code = rpcCode(caught);
    errorCode.value = code;
    error.value = errorLabel(code, rpcMessage(caught));
    conflict.value = code === "stale-write";
  } finally {
    if (!disposed && saveId === saveEpoch) saving.value = false;
  }
}

async function overwrite(): Promise<void> {
  const ok = await confirm({
    title: t("files.overwriteTitle"),
    message: t("files.overwriteBody", { name: title.value }),
    confirmLabel: t("files.overwriteConfirm"),
    tone: "danger",
  });
  if (ok) await save(true);
}

async function reload(): Promise<void> {
  if (saving.value) return;
  if (dirty.value) {
    const ok = await confirm({
      title: t("files.reloadTitle"),
      message: t("files.reloadBody", { name: title.value }),
      confirmLabel: t("files.reload"),
      tone: "danger",
    });
    if (!ok) return;
  }
  if (tabId.value) clearCenterDraft(props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "", tabId.value);
  await load();
}

function startEditing(): void {
  if (!canEdit.value || saving.value) return;
  conflict.value = false;
  error.value = "";
  errorCode.value = "";
  editing.value = true;
}

function cancelEditing(): void {
  if (saving.value) return;
  content.value = savedContent.value;
  editing.value = false;
  conflict.value = false;
  if (tabId.value) clearCenterDraft(props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "", tabId.value);
}

function fallbackCopyPath(value: string): boolean {
  const active = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = value;
  field.setAttribute("readonly", "");
  field.dataset.copyFallback = "true";
  field.style.position = "fixed";
  field.style.top = "0";
  field.style.left = "-9999px";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  field.setSelectionRange(0, value.length);
  let copiedNow = false;
  try { copiedNow = typeof document.execCommand === "function" && document.execCommand("copy"); } catch { /* clipboard rejected the copy */ } finally {
    field.remove();
    active?.focus?.({ preventScroll: true });
  }
  return copiedNow;
}

// Shared dual-path clipboard write: async Clipboard API first, then the
// hidden-textarea execCommand fallback (LAN HTTP has no Clipboard API).
async function writeClipboardText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fall through to the document copy command */ }
  return fallbackCopyPath(value);
}

async function copyPath(): Promise<void> {
  const value = absolutePath.value || title.value;
  if (!value) return;
  const copiedNow = await writeClipboardText(value);
  if (disposed) return;
  if (!copiedNow) {
    errorCode.value = "copy-failed";
    error.value = copyFailedLabel.value;
    return;
  }
  copied.value = true;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copiedTimer = undefined;
    if (!disposed) copied.value = false;
  }, 1600);
}

async function copyContent(): Promise<void> {
  const value = copyableBody.value;
  if (!value) return;
  const epoch = ++contentCopyEpoch;
  const copiedNow = await writeClipboardText(value);
  if (disposed || epoch !== contentCopyEpoch) return;
  if (!copiedNow) {
    errorCode.value = "copy-content-failed";
    error.value = copyContentFailedLabel.value;
    return;
  }
  contentCopied.value = true;
  if (contentCopyTimer) clearTimeout(contentCopyTimer);
  contentCopyTimer = setTimeout(() => {
    contentCopyTimer = undefined;
    if (!disposed && epoch === contentCopyEpoch) contentCopied.value = false;
  }, 1600);
}

async function downloadFile(): Promise<void> {
  const target = workspace.value;
  const path = props.path;
  if (!target || !path || downloadedBusy.value) return;
  const epoch = loadEpoch;
  downloadedBusy.value = true;
  try {
    const result = await props.store.rpc<FilesDownloadResult>("plugin.files.download", {
      instanceId: target.instanceId,
      workspaceId: target.workspace,
      path,
    });
    downloadBase64File(result);
    if (disposed || epoch !== loadEpoch || props.path !== path) return;
    emit("downloaded", path);
  } catch (caught) {
    if (disposed || epoch !== loadEpoch || props.path !== path) return;
    errorCode.value = rpcCode(caught);
    error.value = errorLabel(errorCode.value, rpcMessage(caught));
  } finally {
    if (!disposed) downloadedBusy.value = false;
  }
}

function openSearch(): void {
  editor.value?.openSearch();
}

function onRootKeydown(event: KeyboardEvent): void {
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.defaultPrevented
    && (event.code === "KeyZ" || event.key.toLowerCase() === "z")
    && !event.isComposing && event.keyCode !== 229) {
    if (isDiff.value || !binary.value) {
      event.preventDefault();
      setWrapLines(!wrapLines.value);
    }
  }
}

function onKeydown(event: KeyboardEvent): void {
  const modifier = event.metaKey || event.ctrlKey;
  const target = event.target as HTMLElement | null;
  const inFormField = Boolean(target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
  if (modifier && event.key.toLowerCase() === "s" && editing.value && !inFormField) {
    event.preventDefault();
    void save();
    return;
  }
  if (modifier && event.key.toLowerCase() === "f" && !isDiff.value && !binary.value) {
    if (inFormField) return;
    event.preventDefault();
    openSearch();
  }
}

watch(
  () => [props.scope?.instanceId, props.scope?.threadId, props.path, props.diffPath, props.staged] as const,
  () => { void load(); },
  { immediate: true },
);

watch(dirty, (value) => {
  emit("dirty", value);
  if (value) persistDraft();
  else if (tabId.value) clearCenterDraft(props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "", tabId.value);
}, { flush: "sync" });

watch(content, () => { if (dirty.value) persistDraft(); }, { flush: "sync" });

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
  saveEpoch += 1;
  resetContentCopy();
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = undefined;
  const sessionKey = props.scope ? `${props.scope.instanceId}::${props.scope.threadId}` : "";
  const tabStillOpen = Boolean(tabId.value) && centerTabsFor(sessionKey).some((tab) => tab.id === tabId.value);
  if (tabStillOpen) persistDraft();
  else if (tabId.value) clearCenterDraft(sessionKey, tabId.value);
  window.removeEventListener("keydown", onKeydown);
});

defineExpose({ openSearch, save, reload, get codeEditor() { return editor.value; } });
</script>

<template>
  <section ref="root" class="file-viewer" data-test="file-viewer" :data-path="title" @keydown="onRootKeydown">
    <header class="file-viewer-head">
      <FileDiff v-if="isDiff" :size="14" class="file-viewer-icon diff" />
      <FileText v-else :size="14" class="file-viewer-icon" />
      <nav class="file-viewer-path" data-test="file-viewer-path" :title="title" :aria-label="title">
        <span
          v-for="(segment, index) in pathSegments"
          :key="`${segment}-${index}`"
          class="file-viewer-path-part"
          :class="{ last: index === pathSegments.length - 1 }"
        >
          <span class="file-viewer-path-segment" :class="{ name: index === pathSegments.length - 1 }">{{ segment }}</span>
          <span v-if="index < pathSegments.length - 1" class="file-viewer-path-sep" aria-hidden="true">/</span>
        </span>
      </nav>
      <span v-if="sizeLabel" class="file-viewer-meta">{{ sizeLabel }}</span>
      <span v-if="lineCount && !isDiff" class="file-viewer-meta">{{ lineCount }}</span>
      <span v-if="binary" class="file-viewer-chip">{{ t("files.binary") }}</span>
      <span v-if="diffResult?.truncated" class="file-viewer-chip warn">{{ t("files.diffTruncated") }}</span>
      <span
        v-if="saveStatus"
        class="file-viewer-status"
        :class="{ saving }"
        :data-test="saving ? 'file-viewer-saving' : 'file-viewer-unsaved'"
        aria-live="polite"
      >{{ saveStatus }}</span>
      <span v-if="dirty" class="file-viewer-dirty" data-test="file-viewer-dirty" :aria-label="t('files.unsaved')" />
      <div class="file-viewer-actions">
        <PluginSlot name="editor.toolbar" :context="context" />
        <button
          type="button"
          class="file-viewer-btn file-viewer-copy"
          data-test="file-viewer-copy-path"
          :disabled="!title"
          :title="copied ? copiedLabel : copyLabel"
          :aria-label="copied ? copiedLabel : copyLabel"
          @click="copyPath"
        >
          <Check v-if="copied" :size="14" /><Copy v-else :size="14" />
          <span v-if="copied" class="file-viewer-copy-label" data-test="file-viewer-copied">{{ copiedLabel }}</span>
        </button>
        <button
          v-if="copyableBody.length > 0"
          type="button"
          class="file-viewer-btn file-viewer-copy"
          data-test="file-viewer-copy-content"
          :title="contentCopied ? copiedLabel : copyContentLabel"
          :aria-label="contentCopied ? copiedLabel : copyContentLabel"
          aria-live="polite"
          @click="copyContent"
        >
          <Check v-if="contentCopied" :size="14" /><FileText v-else :size="14" />
          <span v-if="contentCopied" class="file-viewer-copy-label" data-test="file-viewer-content-copied">{{ copiedLabel }}</span>
        </button>
        <button
          v-if="isDiff || !binary"
          type="button"
          class="file-viewer-btn"
          data-test="file-viewer-wrap"
          :aria-pressed="wrapLines"
          :class="{ 'is-active': wrapLines }"
          :title="wrapLabel"
          :aria-label="wrapLabel"
          @click="setWrapLines(!wrapLines)"
        ><WrapText :size="14" /></button>
        <button
          v-if="!isDiff && !binary"
          type="button"
          class="file-viewer-btn"
          data-test="file-viewer-find"
          :title="t('files.find')"
          @click="openSearch"
        ><Search :size="14" /></button>
        <button
          v-if="!isDiff && canEdit && !editing"
          type="button"
          class="file-viewer-btn"
          data-test="file-viewer-edit"
          :title="t('files.editFile')"
          @click="startEditing"
        ><Pencil :size="14" /></button>
        <template v-if="editing">
          <button
            type="button"
            class="file-viewer-btn primary"
            data-test="file-viewer-save"
            :disabled="saving || !dirty"
            :aria-busy="saving"
            :title="saving ? t('files.saving') : t('files.save')"
            @click="save()"
          ><Loader2 v-if="saving" :size="14" class="spin" /><Save v-else :size="14" /><span>{{ saving ? t("files.saving") : t("files.save") }}</span></button>
          <button type="button" class="file-viewer-btn" data-test="file-viewer-cancel" :disabled="saving" @click="cancelEditing">{{ t("files.cancel") }}</button>
        </template>
        <button
          v-if="!isDiff && (binary || !editing)"
          type="button"
          class="file-viewer-btn"
          data-test="file-viewer-download"
          :disabled="downloadedBusy"
          :title="t('files.menu.download')"
          @click="downloadFile"
        ><Loader2 v-if="downloadedBusy" :size="14" class="spin" /><Download v-else :size="14" /></button>
        <button
          type="button"
          class="file-viewer-btn"
          data-test="file-viewer-reload"
          :disabled="saving"
          :title="t('files.reload')"
          @click="reload"
        ><RefreshCw :size="14" /></button>
        <button type="button" class="file-viewer-btn" data-test="file-viewer-close" :aria-label="t('files.closeFile')" @click="emit('close')">
          <X :size="15" />
        </button>
      </div>
    </header>

    <div v-if="error || conflict" class="file-viewer-error" data-test="file-viewer-error" role="alert">
      <span>{{ error }}</span>
      <button v-if="conflict" type="button" class="file-viewer-danger-btn" data-test="file-viewer-overwrite" @click="overwrite">{{ t("files.overwrite") }}</button>
      <button v-if="conflict" type="button" data-test="file-viewer-reload-conflict" @click="reload">{{ t("files.reload") }}</button>
      <button type="button" class="file-viewer-error-close" :aria-label="t('common.close')" @click="error = ''; errorCode = ''; conflict = false"><X :size="12" /></button>
    </div>

    <div class="file-viewer-body">
      <div v-if="loading" class="file-viewer-loading" data-test="file-viewer-loading">
        <Loader2 :size="16" class="spin" />{{ t("files.loading") }}
      </div>
      <div v-else-if="isDiff" class="file-viewer-diff" :class="{ 'is-wrapped': wrapLines }" :data-wrap="wrapLines ? 'true' : 'false'" data-test="file-viewer-diff">
        <div v-if="parsedDiff && parsedDiff.rows.length" class="diff-rows">
          <div
            v-for="(row, index) in parsedDiff.rows"
            :key="index"
            class="diff-row"
            :class="row.type"
          >
            <span class="diff-no">{{ row.oldNo ?? "" }}</span>
            <span class="diff-no">{{ row.newNo ?? "" }}</span>
            <span class="diff-sign">{{ row.type === "add" ? "+" : row.type === "del" ? "−" : "" }}</span>
            <span class="diff-text">{{ row.type === "hunk" ? row.text : row.text }}</span>
          </div>
        </div>
        <p v-else class="file-viewer-note">{{ t("files.noDiffContent") }}</p>
      </div>
      <div v-else-if="binary" class="file-viewer-binary" data-test="file-viewer-binary">
        <FileText :size="28" />
        <strong>{{ t("files.binaryNotShown") }}</strong>
        <span>{{ t("files.binaryNotEditable") }}</span>
        <button type="button" class="file-viewer-primary" @click="downloadFile">{{ t("files.menu.download") }}</button>
      </div>
      <PluginSlot v-else name="editor.preview" replace :context="context">
        <CodeEditor
          ref="editor"
          v-model="content"
          :filename="path"
          :wrap="wrapLines"
          :editable="editing && !saving"
          :line="line"
          :line-rev="lineRev"
          @save="save()"
        />
      </PluginSlot>
    </div>
  </section>
</template>

<style scoped>
.file-viewer {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--bg);
  color: var(--fg);
}
.file-viewer-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-height: 37px;
  padding: 0 8px 0 10px;
  border-bottom: 1px solid var(--hairline);
  background: var(--surface);
}
.file-viewer-icon {
  flex: none;
  color: var(--accent);
}
.file-viewer-icon.diff {
  color: var(--warning);
}
.file-viewer-path {
  display: flex;
  align-items: baseline;
  gap: 1px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--fg);
  font: 11px var(--font-mono);
}
.file-viewer-path-part {
  display: inline-flex;
  align-items: baseline;
  min-width: 0;
  flex: 0 1 auto;
}
.file-viewer-path-part.last {
  flex: none;
  max-width: 100%;
}
.file-viewer-path-segment {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
}
.file-viewer-path-segment.name {
  color: var(--fg);
  font-weight: 600;
}
.file-viewer-path-sep {
  flex: none;
  margin: 0 1px;
  color: var(--fg-muted);
  opacity: .45;
}
.file-viewer-meta {
  flex: none;
  color: var(--fg-muted);
  font: 10px var(--font-mono);
  opacity: .8;
}
.file-viewer-chip {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--fill-track);
  color: var(--fg-muted);
  font-size: 9px;
  font-weight: 600;
}
.file-viewer-chip.warn {
  background: color-mix(in srgb, var(--warning) 14%, transparent);
  color: var(--warning);
}
.file-viewer-dirty {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}
.file-viewer-status {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 9px;
  font-weight: 600;
  white-space: nowrap;
}
.file-viewer-status.saving {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.file-viewer-copy-label {
  font-size: 9px;
}
.file-viewer-copy {
  min-width: 26px;
}
.file-viewer-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex: none;
}
.file-viewer-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 26px;
  height: 26px;
  padding: 0 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  font: 600 10px inherit;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.file-viewer-btn:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.file-viewer-btn.primary {
  background: var(--accent-soft);
  color: var(--accent);
}
.file-viewer-btn:disabled {
  opacity: .4;
  cursor: default;
}
.file-viewer-error {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  margin: 7px 10px 0;
  padding: 6px 8px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  border-radius: 7px;
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  color: var(--danger);
  font-size: 11px;
  line-height: 1.4;
}
.file-viewer-error > span {
  flex: 1;
  min-width: 0;
}
.file-viewer-error button {
  flex: none;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--surface);
  color: var(--fg);
  font: 600 10px inherit;
  cursor: pointer;
}
.file-viewer-error button.file-viewer-danger-btn {
  border-color: transparent;
  background: var(--danger);
  color: rgb(var(--c-on-danger));
}
.file-viewer-error button.file-viewer-error-close {
  display: grid;
  place-items: center;
  width: 22px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--danger);
}
.file-viewer-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.file-viewer-loading,
.file-viewer-note,
.file-viewer-binary {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 100%;
  padding: 24px;
  color: var(--fg-muted);
  font-size: 12px;
  text-align: center;
}
.file-viewer-loading {
  flex-direction: row;
}
.file-viewer-binary strong {
  color: var(--fg);
}
.file-viewer-primary {
  height: 28px;
  margin-top: 3px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: var(--accent);
  color: var(--on-accent);
  font: 600 11px inherit;
  cursor: pointer;
}
.file-viewer-diff {
  height: 100%;
  overflow: auto;
  font: 11.5px/1.6 var(--font-mono);
}
.diff-rows {
  min-width: max-content;
}
.diff-row {
  display: flex;
  min-height: 18px;
  border-left: 2px solid transparent;
}
.diff-row.add {
  border-left-color: var(--success);
  background: color-mix(in srgb, var(--success) 10%, transparent);
}
.diff-row.del {
  border-left-color: var(--danger);
  background: color-mix(in srgb, var(--danger) 9%, transparent);
}
.diff-row.hunk {
  margin-top: 4px;
  background: color-mix(in srgb, var(--accent) 6%, transparent);
  color: var(--fg-muted);
}
.diff-no {
  width: 38px;
  flex: none;
  padding-right: 7px;
  color: var(--fg-muted);
  text-align: right;
  user-select: none;
  opacity: .7;
}
.diff-sign {
  width: 15px;
  flex: none;
  color: var(--fg-muted);
  text-align: center;
  user-select: none;
}
.diff-row.add .diff-sign {
  color: var(--success);
}
.diff-row.del .diff-sign {
  color: var(--danger);
}
.diff-text {
  flex: 1;
  min-width: 0;
  padding-right: 12px;
  white-space: pre;
}
.file-viewer-diff.is-wrapped .diff-rows {
  min-width: 0;
}
.file-viewer-diff.is-wrapped .diff-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.file-viewer-btn.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}
.spin {
  animation: file-spin .9s linear infinite;
}
@keyframes file-spin {
  to { transform: rotate(360deg); }
}
@media (max-width: 1023px) {
  .file-viewer {
    padding-top: var(--mobile-bar-inset, 0px);
  }
}
@media (max-width: 720px) {
  .file-viewer-head {
    flex-wrap: wrap;
    row-gap: 2px;
    min-height: 42px;
    padding-block: 4px;
  }
  .file-viewer-path {
    flex: 1 1 calc(100% - 22px);
    max-width: 100%;
    flex-wrap: wrap;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .file-viewer-path-segment {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .file-viewer-actions {
    width: 100%;
    justify-content: flex-end;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .file-viewer-btn {
    min-height: 30px;
  }
}
@media (max-width: 639px) {
  .file-viewer-head {
    min-height: 48px;
    padding: 5px 8px;
  }
  .file-viewer-path {
    flex: 1 1 calc(100% - 22px);
    font-size: 12px;
    line-height: 1.45;
  }
  .file-viewer-status {
    min-height: 18px;
  }
  .file-viewer-btn {
    min-width: 44px;
    height: 44px;
    padding: 0 9px;
    font-size: 11px;
  }
  .file-viewer-copy {
    min-width: 44px;
  }
  .file-viewer-actions {
    gap: 1px;
  }
  .file-viewer-error {
    flex-wrap: wrap;
    margin: 7px 8px 0;
  }
  .file-viewer-error button {
    height: 44px;
    padding-inline: 10px;
  }
  .file-viewer-error button.file-viewer-error-close {
    width: 44px;
  }
  .file-viewer-primary {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .file-viewer-btn { transition: none; }
  .spin { animation: none; }
}
</style>
