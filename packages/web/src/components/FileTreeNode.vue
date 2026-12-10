<script setup lang="ts">
import { computed, inject, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  ChevronRight,
  Copy,
  Download,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from "lucide-vue-next";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import { confirm } from "../lib/use-confirm";
import { iconForFile, dirname, formatBytes } from "../lib/file-icons";
import {
  copyNameFor,
  downloadBase64File,
  type FilesTreeEntry,
  type createWorkspaceFiles,
} from "../lib/workspace-files";

type FilesController = ReturnType<typeof createWorkspaceFiles>;
type InlineMode = "file" | "dir" | "rename" | null;
type GitStatusValue = string | {
  code?: string;
  status?: string;
  index?: string;
  worktree?: string;
  conflicted?: boolean;
};

const props = defineProps<{
  files: FilesController;
  entry: FilesTreeEntry;
  depth: number;
  /** Optional marker supplied by a tree host; also accepted on the entry itself. */
  gitStatus?: GitStatusValue;
  /** Workspace-wide `relativePath -> code` map, forwarded through every child. */
  gitStatuses?: Record<string, string>;
  /** Explicit copy locale; defaults to the active i18n locale like the rest of the tree. */
  locale?: string;
}>();

const emit = defineEmits<{
  "open-file": [path: string];
  "search-folder": [path: string];
  renamed: [from: string, to: string];
  deleted: [path: string];
}>();

const { t, locale } = useI18n();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const renameInput = ref<HTMLInputElement | null>(null);
const zh = computed(() => String(props.locale ?? locale.value).toLowerCase().startsWith("zh"));
const GIT_LABELS: Record<string, { en: string; zh: string; tone: string }> = {
  M: { en: "Modified", zh: "已修改", tone: "modified" },
  A: { en: "Added", zh: "新增", tone: "added" },
  D: { en: "Deleted", zh: "已删除", tone: "deleted" },
  R: { en: "Renamed", zh: "已重命名", tone: "renamed" },
  C: { en: "Copied", zh: "已复制", tone: "added" },
  U: { en: "Conflict", zh: "冲突", tone: "conflict" },
  "?": { en: "Untracked", zh: "未跟踪", tone: "untracked" },
  "!": { en: "Ignored", zh: "已忽略", tone: "ignored" },
};
const gitMark = computed(() => {
  const raw = props.gitStatus
    ?? props.gitStatuses?.[props.entry.relativePath]
    ?? (props.entry as FilesTreeEntry & { gitStatus?: GitStatusValue }).gitStatus;
  if (!raw) return null;
  const rawCode = typeof raw === "string" ? raw : [raw.code, raw.worktree, raw.index, raw.status].find((value) => value?.trim());
  const code = typeof rawCode === "string" ? rawCode.trim() : "";
  const normalized = typeof raw !== "string" && raw.conflicted ? "U" : code;
  if (!normalized || normalized === " ") return null;
  const key = normalized[0]!.toUpperCase();
  const label = GIT_LABELS[key] ?? { en: normalized, zh: normalized, tone: "muted" };
  return { code: key, tone: label.tone, title: zh.value ? label.zh : label.en };
});

const state = computed(() => props.files.state);
const isDir = computed(() => props.entry.isDir);
const expanded = computed(() => state.value.expanded.has(props.entry.relativePath));
const loading = computed(() => state.value.loadingDirs.has(props.entry.relativePath));
const children = computed(() => props.files.directoryEntries(props.entry.relativePath));
const menuOpen = ref(false);
const inline = ref<InlineMode>(null);
const inlineName = ref("");

function closeMenu(): void {
  menuOpen.value = false;
}

function toggle(): void {
  if (isDir.value) void props.files.toggleDirectory(props.entry.relativePath);
  else emit("open-file", props.entry.relativePath);
}

function beginRename(): void {
  closeMenu();
  inline.value = "rename";
  inlineName.value = props.entry.name;
  void nextTick(() => {
    renameInput.value?.focus();
    renameInput.value?.select();
  });
}

function beginCreate(kind: "file" | "dir"): void {
  closeMenu();
  if (!expanded.value) void props.files.toggleDirectory(props.entry.relativePath);
  inline.value = kind;
  inlineName.value = "";
  void nextTick(() => {
    renameInput.value?.focus();
    renameInput.value?.select();
  });
}

function cancelInline(): void {
  inline.value = null;
  inlineName.value = "";
}

async function submitInline(): Promise<void> {
  const mode = inline.value;
  const name = inlineName.value.trim();
  if (!mode || !name) return cancelInline();
  inline.value = null;
  inlineName.value = "";
  if (mode === "rename") {
    if (name === props.entry.name) return;
    const next = await props.files.rename(props.entry.relativePath, name);
    if (next) {
      host?.toast(t("files.toast.renamed", { name }));
      emit("renamed", props.entry.relativePath, next);
      if (!isDir.value) emit("open-file", next);
    }
  } else {
    if (mode === "file") await props.files.createFile(props.entry.relativePath, name);
    else await props.files.mkdir(props.entry.relativePath, name);
    if (!state.value.operationError) host?.toast(t("files.toast.created", { name }));
  }
}

async function copyEntry(): Promise<void> {
  closeMenu();
  const targetName = copyNameFor(props.entry.name, props.files.directoryEntries(dirname(props.entry.relativePath)));
  const parent = dirname(props.entry.relativePath);
  const target = parent ? `${parent}/${targetName}` : targetName;
  const result = await props.files.copy(props.entry.relativePath, target);
  if (result) host?.toast(t("files.toast.copied", { name: targetName }));
}

async function downloadEntry(): Promise<void> {
  closeMenu();
  const result = await props.files.download(props.entry.relativePath);
  if (!result) return;
  downloadBase64File(result, props.entry.name);
  host?.toast(t("files.toast.downloaded", { name: props.entry.name }));
}

async function deleteEntry(): Promise<void> {
  closeMenu();
  const ok = await confirm({
    title: t("files.menu.deleteTitle", { name: props.entry.name }),
    message: isDir.value ? t("files.menu.deleteFolderBody") : t("files.menu.deleteBody"),
    confirmLabel: t("common.delete"),
    tone: "danger",
  });
  if (!ok) return;
  const removed = await props.files.remove(props.entry.relativePath, isDir.value);
  if (removed) {
    host?.toast(t("files.toast.deleted", { name: props.entry.name }));
    emit("deleted", props.entry.relativePath);
  }
}

function searchFolder(): void {
  closeMenu();
  emit("search-folder", props.entry.relativePath);
}

function onMenuClick(event: MouseEvent): void {
  event.stopPropagation();
  menuOpen.value = !menuOpen.value;
}

function onContextMenu(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
  menuOpen.value = true;
}

function meta(): string {
  if (isDir.value) return "";
  return formatBytes(props.entry.size);
}

defineExpose({ beginRename, closeMenu });
</script>

<template>
  <div class="files-tree-node" :data-test="`tree-node-${entry.relativePath}`">
    <div class="files-tree-row" :class="{ 'is-dir': isDir }" @contextmenu="onContextMenu">
      <button
        type="button"
        class="files-tree-main"
        data-test="tree-row"
        :data-path="entry.relativePath"
        :data-depth="depth"
        :style="{ '--tree-depth': String(depth) }"
        :aria-expanded="isDir ? expanded : undefined"
        @click="toggle"
      >
        <ChevronRight v-if="isDir" :size="12" class="files-tree-chevron" :class="{ open: expanded }" />
        <span v-else class="files-tree-chevron-spacer" />
        <span v-if="isDir" class="files-tree-folder" aria-hidden="true">
          <FolderOpen :size="14" class="files-tree-icon folder files-tree-folder-icon" :class="{ 'is-folder-hidden': !expanded }" />
          <Folder :size="14" class="files-tree-icon folder files-tree-folder-icon" :class="{ 'is-folder-hidden': expanded }" />
        </span>
        <component :is="iconForFile(entry.name)" v-else :size="14" class="files-tree-icon" />
        <span v-if="inline !== 'rename'" class="files-tree-label" :class="{ dir: isDir }" :title="entry.relativePath">{{ entry.name }}</span>
        <input
          v-else
          ref="renameInput"
          v-model="inlineName"
          class="files-tree-inline"
          data-test="inline-name"
          data-ring="container"
          @click.stop
          @keydown.enter.prevent="submitInline"
          @keydown.esc.prevent="cancelInline"
          @blur="cancelInline"
        />
        <span v-if="gitMark" class="files-tree-git" :class="`is-${gitMark.tone}`" :data-status="gitMark.code" data-test="tree-git-status" role="img" :aria-label="gitMark.title" :title="gitMark.title">{{ gitMark.code }}</span>
        <span v-if="inline !== 'rename' && meta()" class="files-tree-size">{{ meta() }}</span>
      </button>
      <button
        type="button"
        class="files-tree-more"
        :aria-label="t('files.more')"
        :data-test="`tree-more-${entry.relativePath}`"
        @click="onMenuClick"
      ><MoreHorizontal :size="14" /></button>

      <div v-if="menuOpen" class="files-tree-menu" data-test="tree-menu" @click.stop>
        <template v-if="isDir">
          <button type="button" @click="beginCreate('file')"><FilePlus2 :size="13" />{{ t("files.menu.newFile") }}</button>
          <button type="button" @click="beginCreate('dir')"><FolderPlus :size="13" />{{ t("files.menu.newFolder") }}</button>
          <button type="button" @click="searchFolder"><Search :size="13" />{{ t("files.menu.searchInFolder") }}</button>
        </template>
        <button type="button" @click="beginRename"><Pencil :size="13" />{{ t("files.menu.rename") }}</button>
        <button type="button" @click="copyEntry"><Copy :size="13" />{{ t("files.menu.copy") }}</button>
        <button v-if="!isDir" type="button" @click="downloadEntry"><Download :size="13" />{{ t("files.menu.download") }}</button>
        <button type="button" class="danger" @click="deleteEntry"><Trash2 :size="13" />{{ t("files.menu.delete") }}</button>
      </div>
    </div>

    <div v-if="isDir && expanded" class="files-tree-children">
      <div v-if="inline === 'file' || inline === 'dir'" class="files-tree-create" :style="{ '--tree-indent': `${(depth + 1) * 12 + 22}px` }">
        <input
          ref="renameInput"
          v-model="inlineName"
          class="files-tree-inline"
          data-test="inline-create"
          data-ring="container"
          :placeholder="inline === 'dir' ? t('files.menu.newFolder') : t('files.menu.newFile')"
          @keydown.enter.prevent="submitInline"
          @keydown.esc.prevent="cancelInline"
          @blur="cancelInline"
        />
      </div>
      <FileTreeNode
        v-for="child in children"
        :key="child.relativePath"
        :files="files"
        :entry="child"
        :depth="depth + 1"
        :git-statuses="props.gitStatuses"
        :locale="props.locale"
        @open-file="emit('open-file', $event)"
        @search-folder="emit('search-folder', $event)"
        @renamed="(from, to) => emit('renamed', from, to)"
        @deleted="emit('deleted', $event)"
      />
      <div v-if="loading" class="files-tree-note" :style="{ '--tree-indent': `${(depth + 1) * 12 + 22}px` }">
        {{ t("files.loading") }}
      </div>
      <div
        v-else-if="!children.length && state.tree[entry.relativePath]"
        class="files-tree-note"
        :style="{ '--tree-indent': `${(depth + 1) * 12 + 22}px` }"
      >{{ t("files.tree.emptyFolder") }}</div>
    </div>

    <div v-if="menuOpen" class="files-tree-menu-backdrop" @click="closeMenu" />
  </div>
</template>

<style scoped>
.files-tree-node {
  position: relative;
  min-width: 0;
}
.files-tree-row {
  position: relative;
  display: flex;
  max-width: 100%;
  align-items: center;
  min-width: 0;
  border-radius: 5px;
  color: var(--fg-muted);
  transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.files-tree-row:hover {
  background: var(--fill-hover);
}
.files-tree-main {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  min-width: 0;
  max-width: 100%;
  min-height: 28px;
  padding-right: 3px;
  padding-left: min(calc(var(--tree-depth, 0) * 12px + 4px), 38%);
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.files-tree-chevron {
  flex: none;
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.files-tree-chevron.open {
  transform: rotate(90deg);
}
.files-tree-chevron-spacer {
  width: 12px;
  flex: none;
}
.files-tree-icon {
  flex: none;
  color: var(--fg-muted);
}
.files-tree-icon.folder {
  color: var(--accent);
}
.files-tree-folder {
  display: grid;
  width: 14px;
  height: 14px;
  flex: none;
}
.files-tree-folder-icon {
  grid-area: 1 / 1;
  transition: opacity var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.files-tree-folder-icon.is-folder-hidden {
  opacity: 0;
  transform: scale(.82);
}
.files-tree-label {
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font: 12px var(--font-mono);
}
.files-tree-label.dir {
  color: var(--fg);
  font-weight: 600;
}
.files-tree-size {
  flex: none;
  margin-left: auto;
  color: var(--fg-muted);
  font: 10px var(--font-mono);
  opacity: .62;
}
.files-tree-git {
  display: inline-grid;
  min-width: 1rem;
  height: 1rem;
  flex: none;
  place-items: center;
  border-radius: 3px;
  background: color-mix(in srgb, var(--fg-muted) 10%, transparent);
  color: var(--fg-muted);
  font: 600 9px/1 var(--font-mono);
}
.files-tree-git.is-modified { background: color-mix(in srgb, var(--warning) 14%, transparent); color: var(--warning); }
.files-tree-git.is-added { background: color-mix(in srgb, var(--success) 13%, transparent); color: var(--success); }
.files-tree-git.is-renamed { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.files-tree-git.is-untracked { background: color-mix(in srgb, var(--accent) 9%, transparent); color: var(--accent); }
.files-tree-git.is-deleted, .files-tree-git.is-conflict { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
/* `!` is porcelain's ignored marker, not a conflict: muted, never danger. */
.files-tree-git.is-ignored { background: transparent; color: var(--fg-muted); opacity: .52; }
.files-tree-more {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: none;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  opacity: 0;
  cursor: pointer;
  transition: opacity var(--dur-micro, 100ms) linear, background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear;
}
.files-tree-row:hover .files-tree-more,
.files-tree-more:focus-visible {
  opacity: 1;
}
.files-tree-more:hover {
  background: var(--fill-strong);
  color: var(--fg);
}
.files-tree-menu {
  position: absolute;
  top: calc(100% - 2px);
  right: 4px;
  z-index: 30;
  display: grid;
  min-width: 168px;
  max-width: calc(100vw - 16px);
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: files-menu-in var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.files-tree-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.files-tree-menu button:hover {
  background: var(--fill-hover);
}
.files-tree-menu button.danger {
  color: var(--danger);
}
.files-tree-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 29;
}
.files-tree-children {
  min-width: 0;
  margin-left: 7px;
  border-left: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
  padding-left: 1px;
}
.files-tree-inline {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  flex: 1;
  height: 24px;
  padding: 0 6px;
  border: 1px solid var(--hairline-strong);
  border-radius: 5px;
  outline: none;
  background: var(--raised);
  color: var(--fg);
  font: 12px var(--font-mono);
}
.files-tree-inline:focus,
.files-tree-inline:focus-visible {
  border-color: color-mix(in srgb, var(--fg) 32%, var(--border));
  box-shadow: none;
}
.files-tree-create {
  padding: 3px 4px 3px min(var(--tree-indent, 0px), 45%);
}
.files-tree-note {
  padding-top: 3px;
  padding-bottom: 4px;
  padding-left: min(var(--tree-indent, 0px), 45%);
  color: var(--fg-muted);
  font-size: 10px;
}
@keyframes files-menu-in {
  from { opacity: 0; transform: translateY(-4px) scale(0.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}
@media (max-width: 720px), (pointer: coarse) {
  .files-tree-more { opacity: 1; min-width: 2.75rem; height: 2.75rem; }
  .files-tree-main { min-height: 2.75rem; }
  .files-tree-inline { height: 2.75rem; }
  .files-tree-menu button { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .files-tree-chevron,
  .files-tree-row,
  .files-tree-more,
  .files-tree-menu,
  .files-tree-folder-icon {
    transition: none;
    animation: none;
  }
}
</style>
