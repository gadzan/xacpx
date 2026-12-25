<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  ChevronDown,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  List,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  X,
} from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "../thread/plugin-ui";
import { PLUGIN_ID } from "../thread/plugin-gate";
import PluginSlot from "../thread/PluginSlot.vue";
import FileTreeNode from "./FileTreeNode.vue";
import GitChangesPanel from "./GitChangesPanel.vue";
import { threadSettings } from "../lib/bot-avatar-state";
import {
  createWorkspaceFiles,
  rpcCode,
  workspaceTargetFor,
  type FilesSearchHit,
  type WorkspaceTarget,
} from "../lib/workspace-files";
import {
  PERSISTED_EXPANDED_LIMIT,
  SEARCH_QUERY_LIMIT,
  filesPanelWorkspaceKey,
  loadFilesPanelState,
  parseFilesPanelTabState,
  saveFilesPanelState,
  type FilesPanelSnapshot,
  type FilesPanelTabHint,
} from "../lib/files-panel-state";

const props = defineProps<{
  store: ThreadEngine;
  scope?: ThreadScope | null;
  locale?: string;
  /** Compact state a tab persisted for this conversation; absent keeps the
   *  panel self-contained (mobile drawer and older hosts). */
  tabState?: Record<string, unknown>;
}>();

const emit = defineEmits<{
  close: [];
  "open-file": [payload: { path: string; line?: number }];
  "open-diff": [payload: { path: string; staged?: boolean }];
  "renamed-path": [payload: { from: string; to: string }];
  "deleted-path": [path: string];
  "patch-state": [patch: Record<string, unknown>];
}>();

const { t, locale } = useI18n();
const host = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const tab = ref<"files" | "changes">("files");
const showHidden = ref(readFlag("xacpx.files.showHidden"));
const searchInput = ref("");
const selectedFolder = ref("");
const rootMenuOpen = ref(false);
const rootInline = ref<"file" | "dir" | null>(null);
const rootName = ref("");
const rootInput = ref<HTMLInputElement | null>(null);
const visibleCount = ref(20);
const workspaceLoading = ref(false);
const pluginLoading = ref(true);

function readFlag(key: string): boolean {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}

function writeFlag(key: string, value: boolean): void {
  try { localStorage.setItem(key, value ? "1" : "0"); } catch { /* storage disabled */ }
}

// DEV-022 B: gate on the owning DOMAIN id through the unified store read
// (relay panes read only their instance cell; direct-local the global
// table — never borrowed across).
// The old fragment ids (plugin-files-explorer / plugin-git) no longer
// register, so a missing row used to read as "enabled" and the panel kept
// firing gated RPCs with the files domain off — and its enable button
// (keyed to the same dead id) could never turn the domain back on.
// (Neither files nor git actions render while the domain is off; the
// panel's own enable affordance below now targets the domain id.)
const paneInstanceId = computed(() => (props.scope && props.store.isConfirmedRelay() ? props.scope.instanceId : null));
const filesEnabled = computed(() => props.store.pluginCapabilityEnabled(PLUGIN_ID.files, paneInstanceId.value));
const gitEnabled = computed(() => props.store.pluginCapabilityEnabled(PLUGIN_ID.files, paneInstanceId.value));

const workspaces = computed(() => props.scope ? props.store.workspacesFor(props.scope) : []);
const workspace = computed(() => {
  const threadWorkspace = props.scope ? props.store.pane(props.scope)?.thread?.workspaceId : undefined;
  return workspaces.value.find((entry) => entry.id === threadWorkspace) ?? workspaces.value[0] ?? null;
});

const files = createWorkspaceFiles({
  rpc: (name, input) => props.store.rpc(name, input),
  target: (): WorkspaceTarget | null => props.scope ? workspaceTargetFor(props.store, props.scope) : null,
  accountEpoch: () => props.store.accountEpoch(),
  includeHidden: () => showHidden.value,
});

interface WorkspaceGitFile {
  path: string;
  index?: string;
  worktree?: string;
  conflicted?: boolean;
}

interface WorkspaceGitStatus {
  files?: WorkspaceGitFile[];
  untracked?: string[];
  conflicted?: string[];
}

/** One marker per changed path, using porcelain's working-tree letter first. */
function gitStatusMap(status: WorkspaceGitStatus): Record<string, string> {
  const map: Record<string, string> = {};
  const normalize = (path: string) => path.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const set = (path: string, code: string) => {
    const key = normalize(path);
    if (!key || !code) return;
    if (map[key] !== "U" || code === "U") map[key] = code;
  };
  for (const path of status.conflicted ?? []) set(path, "U");
  for (const path of status.untracked ?? []) set(path, "?");
  for (const file of status.files ?? []) {
    if (file.conflicted) {
      set(file.path, "U");
      continue;
    }
    const index = (file.index ?? "").trim().charAt(0).toUpperCase();
    const worktree = (file.worktree ?? "").trim().charAt(0).toUpperCase();
    const code = worktree || index;
    if (code) set(file.path, code);
  }
  return map;
}

const state = files.state;
const gitStatuses = ref<Record<string, string>>({});
let gitStatusRequest = 0;
const rootEntries = computed(() => files.directoryEntries(""));
const currentThread = computed(() => {
  if (!props.scope) return undefined;
  return props.store.pane(props.scope)?.thread
    ?? props.store.threadsFor(props.scope.instanceId).find((thread) => thread.id === props.scope?.threadId);
});
const dedicatedWorkspace = computed(() => {
  if (workspace.value?.kind === "dedicated") return true;
  if (!currentThread.value) return false;
  const settings = threadSettings(currentThread.value, props.scope ? props.store.pane(props.scope)?.events ?? [] : []);
  const botWorkspace = record(settings.botWorkspace);
  const nestedWorkspace = record(settings.workspace);
  const botDedicated = record(settings.botDedicatedWorkspace);
  return botWorkspace?.managed === true
    || nestedWorkspace?.managed === true
    || botDedicated?.managed === true
    || settings.botDedicatedWorkspace === true
    || settings.dedicatedWorkspace === true;
});
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
const isZh = computed(() => (props.locale ?? locale.value).toLowerCase().startsWith("zh"));
const privateWorkspaceLabel = computed(() => isZh.value ? "专属工作区" : "Private workspace");
const privateWorkspaceHint = computed(() => isZh.value
  ? "仅这个 Bot 可使用此专属工作区"
  : "Only this Bot can use this private workspace");
const retryLabel = computed(() => isZh.value ? "重试" : "Retry");
const searchComposing = ref(false);
const treeEl = ref<HTMLElement | null>(null);
const resultsEl = ref<HTMLElement | null>(null);
let loadEpoch = 0;
let disposed = false;
let treeScrollTop = 0;
let resultsScrollTop = 0;
let scrollPatchTimer: ReturnType<typeof setTimeout> | undefined;
let lastPatchSignal = "";
let restoring = false;
let activeContext: { namespace: string; scopeKey: string; workspaceKey: string } | null = null;
let activeReady = false;
const currentScopeKey = () => props.scope ? `${props.scope.instanceId}:${props.scope.threadId}` : "";
const workspaceName = computed(() => {
  const name = workspace.value?.name ?? "";
  if (!name) return "";
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] || name;
});
const hasTarget = computed(() => Boolean(props.scope && workspace.value));
const folderScope = computed(() => selectedFolder.value || state.searchRoot);
const visibleHits = computed(() => state.hits.slice(0, visibleCount.value));
const visibleMatches = computed(() => state.matches.slice(0, visibleCount.value));
const moreCount = computed(() => Math.max(0, (state.mode === "content" ? state.hits.length : state.matches.length) - visibleCount.value));
const searchingNow = computed(() => state.searching);
const showResultList = computed(() => state.query.trim().length > 0);
const searchPlaceholder = computed(() => state.mode === "content"
  ? t("files.searchContentPlaceholder")
  : t("files.searchPlaceholder"));

const pluginContext = computed(() => ({
  scope: props.scope ?? undefined,
  thread: props.scope ? props.store.pane(props.scope)?.thread : undefined,
  state: host?.getState(),
  workspace: workspace.value?.name,
  path: state.query ? undefined : selectedFolder.value || undefined,
}));

const panelError = computed(() => {
  if (state.operationErrorCode || state.operationError) return operationErrorLabel(state.operationErrorCode, state.operationError);
  if (state.searchErrorCode || state.searchError) return operationErrorLabel(state.searchErrorCode, state.searchError);
  if (state.errorCode || state.error) return operationErrorLabel(state.errorCode, state.error);
  return "";
});

const loading = computed(() => state.loadingRoot || state.loadingDirs.size > 0);
const retryKind = computed<"load" | "search" | "">(() => {
  if (state.searchErrorCode || state.searchError) return "search";
  if (state.errorCode || state.error) return "load";
  return "";
});
const searchEmpty = computed(() => showResultList.value
  && !searchingNow.value
  && !retryKind.value
  && (state.mode === "content" ? state.hits.length === 0 : state.matches.length === 0));

const overrideContext = computed(() => ({
  store: props.store,
  scope: props.scope ?? undefined,
  workspace: workspace.value,
  filesState: state,
  dedicatedWorkspace: dedicatedWorkspace.value,
  tab: tab.value,
  showHidden: showHidden.value,
  selectedFolder: selectedFolder.value,
  loading: loading.value,
  error: panelError.value,
  filesEnabled: filesEnabled.value,
  gitEnabled: gitEnabled.value,
  actions: {
    close: () => emit("close"),
    refresh,
    toggleHidden,
    setTab: (next: typeof tab.value) => { tab.value = next; },
    openFile: openResult,
    openDiff,
    useFolderScope,
    clearFolderScope,
    clearSearch,
    showMore,
    enableFiles,
    createFile: (path: string) => files.createFile(selectedFolder.value, path),
    mkdir: (path: string) => files.mkdir(selectedFolder.value, path),
  },
}));
const overrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  workspace: workspace.value,
  tab: tab.value,
  showHidden: showHidden.value,
  selectedFolder: selectedFolder.value,
  query: state.query,
  mode: state.mode,
  searching: state.searching,
  loading: loading.value,
  error: panelError.value,
  root: rootEntries.value.length,
  matches: state.matches.length,
  hits: state.hits.length,
  filesEnabled: filesEnabled.value,
  gitEnabled: gitEnabled.value,
}));

function operationErrorLabel(code: string, fallback: string): string {
  const known: Record<string, string> = {
    "symlink-not-allowed": t("files.errors.symlink"),
    "file-too-large": t("files.tooLarge"),
    "refuse-delete-root": t("files.errors.rootDelete"),
    "files-write-disabled": t("files.menu.writeDisabled"),
    "invalid-path": t("files.errors.invalidName"),
    "already-exists": t("files.errors.exists"),
    "invalid-regex": t("files.errors.invalidRegex"),
    "path-outside-workspace": t("files.errors.outside"),
    "unknown-rpc": t("files.pluginDisabledBody"),
    "method-not-found": t("files.pluginDisabledBody"),
    "plugin-unavailable": t("files.pluginDisabledBody"),
  };
  return known[code] ?? fallback ?? code;
}

function retryPanel(): void {
  if (!retryKind.value) return;
  if (retryKind.value === "search") {
    if (filesEnabled.value) void files.search(searchInput.value);
    return;
  }
  void refresh();
}

function dismissError(): void {
  state.operationError = "";
  state.operationErrorCode = "";
  state.searchError = "";
  state.searchErrorCode = "";
  state.error = "";
  state.errorCode = "";
}

async function loadPlugins(): Promise<void> {
  await props.store.ensureHostMode();
  // Relay panels load their own cell (cold included); the check is
  // about already-loaded state, never about borrowing global rows.
  const loaded = props.scope && props.store.isConfirmedRelay()
    ? props.store.pluginsForInstance(props.scope.instanceId).length > 0
    : props.store.data.plugins.length > 0;
  if (loaded) {
    pluginLoading.value = false;
    return;
  }
  try { await props.store.listPlugins(props.scope && props.store.isConfirmedRelay() ? { instanceId: props.scope.instanceId } : undefined); } catch { /* degrade to direct RPC */ }
  finally { if (!disposed) pluginLoading.value = false; }
}

async function ensureWorkspaces(epoch: number): Promise<void> {
  if (!props.scope || workspaces.value.length > 0) return;
  workspaceLoading.value = true;
  try { await props.store.loadWorkspaces(props.scope); } catch { /* the empty state explains it */ }
  finally { if (!disposed && epoch === loadEpoch) workspaceLoading.value = false; }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
function queueSearch(): void {
  if (searchTimer) clearTimeout(searchTimer);
  const scopeKey = currentScopeKey();
  const epoch = loadEpoch;
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    if (disposed || epoch !== loadEpoch || scopeKey !== currentScopeKey()) return;
    visibleCount.value = 20;
    resultsScrollTop = 0;
    if (filesEnabled.value) void files.search(searchInput.value);
  }, 240);
}

function clearSearch(): void {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = undefined;
  searchComposing.value = false;
  searchInput.value = "";
  selectedFolder.value = "";
  state.searchRoot = "";
  void files.search("");
}

function onSearchEscape(event: KeyboardEvent): void {
  if (event.isComposing || searchComposing.value || event.keyCode === 229) return;
  event.preventDefault();
  clearSearch();
}

function useFolderScope(path: string): void {
  selectedFolder.value = path;
  state.searchRoot = path;
  resultsScrollTop = 0;
  void nextTick(() => {
    if (!searchInput.value) {
      searchInput.value = "";
    }
    if (filesEnabled.value) void files.search(searchInput.value);
  });
}

function clearFolderScope(): void {
  selectedFolder.value = "";
  state.searchRoot = "";
  resultsScrollTop = 0;
  if (state.query.trim()) void files.search(state.query);
}

function showMore(): void {
  visibleCount.value += 20;
}

function openResult(path: string, line?: number): void {
  emit("open-file", { path, ...(line !== undefined && line > 0 ? { line } : {}) });
}

function openDiff(path: string, staged = false): void {
  tab.value = "changes";
  emit("open-diff", { path, ...(staged ? { staged: true } : {}) });
}

function beginRootCreate(kind: "file" | "dir"): void {
  rootMenuOpen.value = false;
  rootInline.value = kind;
  rootName.value = "";
  void nextTick(() => {
    rootInput.value?.focus();
    rootInput.value?.select();
  });
}

async function submitRootCreate(): Promise<void> {
  const kind = rootInline.value;
  const name = rootName.value.trim();
  if (!kind || !name) return;
  rootInline.value = null;
  rootName.value = "";
  if (kind === "file") await files.createFile("", name);
  else await files.mkdir("", name);
}

function cancelRootCreate(): void {
  rootInline.value = null;
  rootName.value = "";
}

function toggleHidden(): void {
  showHidden.value = !showHidden.value;
  writeFlag("xacpx.files.showHidden", showHidden.value);
  if (!hasTarget.value || !filesEnabled.value) return;
  void files.refresh();
}

async function loadGitStatuses(): Promise<void> {
  const target = props.scope ? workspaceTargetFor(props.store, props.scope) : null;
  if (!target || !gitEnabled.value) {
    gitStatusRequest += 1;
    gitStatuses.value = {};
    return;
  }
  const epoch = loadEpoch;
  const scopeKey = currentScopeKey();
  const account = props.store.accountEpoch();
  const request = ++gitStatusRequest;
  try {
    const status = await props.store.rpc<WorkspaceGitStatus>("plugin.git.status", {
      instanceId: target.instanceId,
      workspaceId: target.workspace,
    });
    const current = props.scope ? workspaceTargetFor(props.store, props.scope) : null;
    if (request !== gitStatusRequest || disposed || epoch !== loadEpoch || !gitEnabled.value
      || scopeKey !== currentScopeKey() || account !== props.store.accountEpoch()
      || !current || current.instanceId !== target.instanceId || current.workspace !== target.workspace
      || current.cwd !== target.cwd) return;
    gitStatuses.value = gitStatusMap(status);
  } catch {
    if (request === gitStatusRequest && !disposed && epoch === loadEpoch
      && scopeKey === currentScopeKey() && account === props.store.accountEpoch()) {
      gitStatuses.value = {};
    }
  }
}

async function refresh(): Promise<void> {
  if (disposed || !hasTarget.value || !filesEnabled.value) return;
  const epoch = loadEpoch;
  const scopeKey = currentScopeKey();
  void loadGitStatuses();
  await files.refresh();
  if (epoch !== loadEpoch || scopeKey !== currentScopeKey()) return;
}

async function enableFiles(): Promise<void> {
  try {
    // Write through this panel's confirmed instance routing; an
    // unscoped write would enable the plugin on the wrong machine.
    await props.store.setPlugin(
      PLUGIN_ID.files,
      true,
      undefined,
      props.scope && props.store.isConfirmedRelay()
        ? { instanceId: props.scope.instanceId }
        : undefined,
    );
    await nextTick();
    if (!disposed && hasTarget.value) {
      void loadGitStatuses();
      await files.refresh();
    }
  } catch { /* the disabled state remains visible */ }
}

function highlightSegments(text: string): Array<{ text: string; hit: boolean }> {
  const query = state.query.trim();
  if (!query) return [{ text, hit: false }];
  const pattern = state.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    const expression = new RegExp(pattern, `g${state.caseSensitive ? "" : "i"}`);
    const out: Array<{ text: string; hit: boolean }> = [];
    let last = 0;
    let match: RegExpExecArray | null;
    let guard = 0;
    while ((match = expression.exec(text)) && guard < 500) {
      guard += 1;
      if (match.index > last) out.push({ text: text.slice(last, match.index), hit: false });
      const hit = match[0];
      if (hit) out.push({ text: hit, hit: true });
      last = match.index + Math.max(1, hit.length);
      if (match.index === expression.lastIndex) expression.lastIndex += 1;
    }
    if (last < text.length) out.push({ text: text.slice(last), hit: false });
    return out.length ? out : [{ text, hit: false }];
  } catch {
    return [{ text, hit: false }];
  }
}

function hitLine(hit: FilesSearchHit): string {
  return hit.line > 0 ? `${hit.path}:${hit.line}` : hit.path;
}

/* -------------------------------------------------------------------------
 * Per-conversation state. The panel keeps an in-memory LRU snapshot per
 * (account, scope) so switching back paints instantly, and mirrors the compact
 * subset through `patch-state` so a page reload can rebuild it from `tabState`.
 * ---------------------------------------------------------------------- */

function snapshotFilesState(context: { workspaceKey: string }): FilesPanelSnapshot {
  return {
    workspaceKey: context.workspaceKey,
    showHidden: showHidden.value,
    subTab: tab.value,
    expanded: [...state.expanded],
    tree: { ...state.tree },
    root: state.root,
    truncated: state.truncated,
    skipped: [...state.skipped],
    gitStatuses: { ...gitStatuses.value },
    searchInput: searchInput.value,
    query: state.query,
    mode: state.mode,
    regex: state.regex,
    caseSensitive: state.caseSensitive,
    selectedFolder: selectedFolder.value,
    searchRoot: state.searchRoot,
    matches: [...state.matches],
    hits: state.hits.map((hit) => ({ ...hit })),
    searchTruncated: state.searchTruncated,
    visibleCount: visibleCount.value,
    treeScrollTop,
    resultsScrollTop,
    searchPending: state.searching || searchInput.value.trim() !== state.query.trim(),
  };
}

function saveActiveContext(): void {
  if (!activeReady || !activeContext || !activeContext.workspaceKey) return;
  // A root that never arrived (failed) or is mid-refresh is not a scene worth
  // restoring; the next visit reloads instead of showing an empty folder.
  if (state.loadingRoot || state.tree[""] === undefined) return;
  saveFilesPanelState(activeContext.namespace, activeContext.scopeKey, snapshotFilesState(activeContext));
}

function restoreSnapshot(snapshot: FilesPanelSnapshot): void {
  restoring = true;
  tab.value = snapshot.subTab;
  state.mode = snapshot.mode;
  state.regex = snapshot.regex;
  state.caseSensitive = snapshot.caseSensitive;
  selectedFolder.value = snapshot.selectedFolder;
  state.searchRoot = snapshot.searchRoot;
  searchInput.value = snapshot.searchInput;
  state.root = snapshot.root;
  state.tree = { ...snapshot.tree };
  state.expanded = new Set(snapshot.expanded);
  state.truncated = snapshot.truncated;
  state.skipped = [...snapshot.skipped];
  state.query = snapshot.query;
  state.matches = [...snapshot.matches];
  state.hits = snapshot.hits.map((hit) => ({ ...hit }));
  state.searchTruncated = snapshot.searchTruncated;
  state.searching = false;
  gitStatuses.value = { ...snapshot.gitStatuses };
  treeScrollTop = snapshot.treeScrollTop;
  resultsScrollTop = snapshot.resultsScrollTop;
}

/** Restore the tab, folders and search controls while the tree itself is
 *  re-fetched (page reload, or `showHidden` changed since the snapshot). */
function applyChrome(chrome: {
  subTab?: FilesPanelSnapshot["subTab"];
  expanded?: readonly string[];
  searchMode?: FilesPanelSnapshot["mode"];
  regex?: boolean;
  caseSensitive?: boolean;
  selectedFolder?: string;
  searchQuery?: string;
  treeScrollTop?: number;
}): void {
  restoring = true;
  if (chrome.subTab) tab.value = chrome.subTab;
  if (chrome.searchMode) state.mode = chrome.searchMode;
  if (chrome.regex !== undefined) state.regex = chrome.regex;
  if (chrome.caseSensitive !== undefined) state.caseSensitive = chrome.caseSensitive;
  const folder = chrome.selectedFolder ?? "";
  selectedFolder.value = folder;
  state.searchRoot = folder;
  searchInput.value = chrome.searchQuery ?? "";
  state.query = "";
  if (chrome.expanded) state.expanded = new Set(chrome.expanded);
  if (chrome.treeScrollTop !== undefined) treeScrollTop = chrome.treeScrollTop;
}

/** Reload every folder that was open, parent first. A directory that no
 *  longer exists is dropped instead of failing the whole restore. */
async function restoreExpanded(expanded: readonly string[], stale: () => boolean): Promise<void> {
  const ordered = [...expanded].sort((a, b) => a.split("/").length - b.split("/").length);
  const kept = new Set<string>();
  for (const dir of ordered) {
    if (stale()) return;
    const parent = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
    if (parent && !kept.has(parent)) continue;
    if (!(state.tree[parent] ?? []).some((entry) => entry.relativePath === dir && entry.isDir)) continue;
    if (state.tree[dir] === undefined) {
      await files.loadTree(dir, { quiet: true });
      if (stale()) return;
    }
    // Only a folder whose listing actually arrived stays open; a directory
    // that vanished or failed must not linger as a permanently empty branch.
    if (state.tree[dir] === undefined) continue;
    kept.add(dir);
  }
  state.expanded = kept;
}

function restoreScroll(): void {
  if (disposed || restoring || pluginLoading.value) return;
  if (showResultList.value) {
    if (resultsEl.value && state.query.trim().length > 0) resultsEl.value.scrollTop = resultsScrollTop;
  } else if (treeEl.value && state.tree[""] !== undefined) {
    treeEl.value.scrollTop = treeScrollTop;
  }
}

async function settleRestore(visible?: number): Promise<void> {
  await nextTick();
  restoring = false;
  if (visible !== undefined && visible !== visibleCount.value) {
    visibleCount.value = visible;
    await nextTick();
  }
  restoreScroll();
}

function emitPatch(): void {
  if (disposed || !activeReady || !activeContext || !activeContext.workspaceKey) return;
  // A reused instance can be handed a new scope before the pre-flush watcher
  // resets it; never deliver the previous conversation's payload to the new
  // listener. While leaving, the scroll position still reaches the LRU via
  // saveActiveContext().
  if (currentScopeKey() !== activeContext.scopeKey) return;
  const typedQuery = searchInput.value.trim();
  const patch: Record<string, unknown> = {
    workspaceKey: activeContext.workspaceKey,
    subTab: tab.value,
    expanded: [...state.expanded].slice(0, PERSISTED_EXPANDED_LIMIT),
    searchMode: state.mode,
    regex: state.regex,
    caseSensitive: state.caseSensitive,
    selectedFolder: selectedFolder.value,
    searchQuery: (typedQuery || state.query.trim()).slice(0, SEARCH_QUERY_LIMIT),
    treeScrollTop: Math.max(0, Math.round(treeScrollTop)),
  };
  const signal = JSON.stringify(patch);
  if (signal === lastPatchSignal) return;
  lastPatchSignal = signal;
  emit("patch-state", patch);
}

function scheduleScrollPatch(): void {
  if (scrollPatchTimer) return;
  scrollPatchTimer = setTimeout(() => {
    scrollPatchTimer = undefined;
    emitPatch();
  }, 200);
}

function onTreeScroll(): void {
  // Ignore empty scrolls before the tree (or its loading state) has rendered,
  // and browser clamps while folders are still loading during a restore.
  if (restoring || pluginLoading.value || state.tree[""] === undefined) return;
  treeScrollTop = treeEl.value?.scrollTop ?? 0;
  scheduleScrollPatch();
}

function onResultsScroll(): void {
  // Results scroll travels only in the in-memory snapshot; no patch field.
  if (restoring || pluginLoading.value || state.query.trim().length === 0) return;
  resultsScrollTop = resultsEl.value?.scrollTop ?? 0;
}

function flushScrollPatch(): void {
  if (!scrollPatchTimer) return;
  clearTimeout(scrollPatchTimer);
  scrollPatchTimer = undefined;
  emitPatch();
}

function resetForContext(): void {
  gitStatusRequest += 1;
  gitStatuses.value = {};
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = undefined;
  if (scrollPatchTimer) {
    clearTimeout(scrollPatchTimer);
    scrollPatchTimer = undefined;
  }
  files.reset();
  tab.value = "files";
  searchInput.value = "";
  selectedFolder.value = "";
  visibleCount.value = 20;
  state.mode = "filename";
  state.regex = false;
  state.caseSensitive = false;
  treeScrollTop = 0;
  resultsScrollTop = 0;
  restoring = false;
  lastPatchSignal = "";
  activeContext = null;
  activeReady = false;
  rootMenuOpen.value = false;
  cancelRootCreate();
}

async function activate(epoch: number, instanceId: string, threadId: string): Promise<void> {
  const target = props.scope ? workspaceTargetFor(props.store, props.scope) : null;
  const context = {
    namespace: props.store.recentNamespace() ?? "",
    scopeKey: `${instanceId}:${threadId}`,
    workspaceKey: filesPanelWorkspaceKey(target),
  };
  activeContext = context;
  const stale = () => disposed || epoch !== loadEpoch
    || props.scope?.instanceId !== instanceId || props.scope?.threadId !== threadId;
  const stored = loadFilesPanelState(context.namespace, context.scopeKey);
  const memory = stored && stored.workspaceKey === context.workspaceKey ? stored : undefined;
  const persisted = memory ? null : parseFilesPanelTabState(props.tabState);
  const hint = persisted && persisted.workspaceKey === context.workspaceKey ? persisted : null;
  if (memory && memory.showHidden === showHidden.value) {
    restoreSnapshot(memory);
    void loadGitStatuses();
    // A visit cut short can leave folders open whose listing never arrived,
    // or a typed query whose debounced/in-flight search never finished.
    // Finish both here so the restored scene heals instead of staying
    // half-empty, and only then publish the patch for this scope.
    const missingFolders = [...state.expanded].some((dir) => state.tree[dir] === undefined);
    if (missingFolders) {
      await restoreExpanded([...memory.expanded], stale);
      if (stale()) return;
    }
    const pendingSearch = memory.searchPending === true || searchInput.value.trim() !== state.query.trim();
    if (pendingSearch && filesEnabled.value) {
      visibleCount.value = 20;
      await files.search(searchInput.value);
      if (stale()) return;
    }
    activeReady = true;
    emitPatch();
    await settleRestore(memory.visibleCount);
    return;
  }
  if (memory) {
    applyChrome({
      subTab: memory.subTab,
      expanded: memory.expanded,
      searchMode: memory.mode,
      regex: memory.regex,
      caseSensitive: memory.caseSensitive,
      selectedFolder: memory.selectedFolder,
      searchQuery: memory.query.trim() ? memory.query : memory.searchInput,
      treeScrollTop: memory.treeScrollTop,
    });
  } else if (hint) {
    applyChrome({
      subTab: hint.subTab,
      expanded: hint.expanded,
      searchMode: hint.searchMode,
      regex: hint.regex,
      caseSensitive: hint.caseSensitive,
      selectedFolder: hint.selectedFolder,
      searchQuery: hint.searchQuery,
      treeScrollTop: hint.treeScrollTop,
    });
  }
  void loadGitStatuses();
  await files.loadTree();
  if (stale()) return;
  if (memory || hint) {
    if (!state.error && !state.errorCode) await restoreExpanded(memory?.expanded ?? hint?.expanded ?? [], stale);
    if (stale()) return;
    if (searchInput.value.trim() && filesEnabled.value) {
      visibleCount.value = 20;
      await files.search(searchInput.value);
      if (stale()) return;
    }
  }
  activeReady = true;
  emitPatch();
  await settleRestore(memory?.visibleCount);
}

watch(showHidden, (value) => writeFlag("xacpx.files.showHidden", value));

watch(
  // DEV-022 B: filesEnabled rides along so the first-frame permissive
  // gate (catalogue not yet answered) re-checks once the real domain
  // state lands — a domain switched off must not keep firing gated RPCs
  // from a load started before the answer arrived.
  () => [props.scope?.instanceId, props.scope?.threadId, workspace.value?.id, workspace.value?.cwd, workspace.value?.name, props.store.recentNamespace(), gitEnabled, filesEnabled.value] as const,
  async ([instanceId, threadId]) => {
    const epoch = ++loadEpoch;
    // Drop a pending scroll patch: its payload belongs to the scope being
    // left and must not reach the next listener. saveActiveContext() below
    // still records the latest scroll position in the memory snapshot.
    if (scrollPatchTimer) {
      clearTimeout(scrollPatchTimer);
      scrollPatchTimer = undefined;
    }
    saveActiveContext();
    resetForContext();
    if (disposed || !instanceId || !threadId) return;
    await ensureWorkspaces(epoch);
    if (disposed || epoch !== loadEpoch || props.scope?.instanceId !== instanceId || props.scope?.threadId !== threadId) return;
    if (!workspace.value || !filesEnabled.value) return;
    await activate(epoch, instanceId, threadId);
  },
  { immediate: true },
);

watch(
  () => [state.mode, state.regex, state.caseSensitive, state.searchRoot] as const,
  () => {
    if (restoring) return;
    if (state.query.trim() && filesEnabled.value) {
      visibleCount.value = 20;
      resultsScrollTop = 0;
      void files.search(state.query);
    }
  },
);

watch(
  () => [tab.value, state.mode, state.regex, state.caseSensitive, selectedFolder.value, state.query, state.expanded] as const,
  () => emitPatch(),
  { flush: "post" },
);
watch(
  [treeEl, resultsEl, rootEntries, visibleHits, visibleMatches, showResultList, tab],
  () => {
    if (treeEl.value || resultsEl.value) restoreScroll();
  },
  { flush: "post" },
);
watch([() => state.hits, () => state.matches], () => { visibleCount.value = 20; });
watch(tab, () => {
  rootMenuOpen.value = false;
  cancelRootCreate();
  if (tab.value === "files" && hasTarget.value && filesEnabled.value) void loadGitStatuses();
});

onMounted(() => {
  void loadPlugins();
});

onBeforeUnmount(() => {
  flushScrollPatch();
  saveActiveContext();
  disposed = true;
  loadEpoch += 1;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = undefined;
  searchComposing.value = false;
  restoring = false;
  files.reset();
});
</script>

<template>
  <PluginSlot name="files.panel" replace :context="overrideContext" :context-key="overrideContextKey">
  <section class="files-panel" data-test="files-panel" :aria-busy="loading">
    <header class="files-panel-head">
      <div class="files-panel-workspace" :title="workspace?.cwd ?? ''">
        <Folder :size="13" />
        <span class="files-workspace-name">{{ workspaceName || t("files.noWorkspace") }}</span>
        <span
          v-if="dedicatedWorkspace"
          class="files-workspace-badge"
          data-test="files-private-workspace"
          :title="privateWorkspaceHint"
        ><Lock :size="10" />{{ privateWorkspaceLabel }}</span>
      </div>
      <div class="files-panel-actions">
        <PluginSlot name="files.toolbar" :context="pluginContext" />
        <button
          v-if="tab === 'files'"
          type="button"
          class="files-icon-btn"
          :class="{ active: rootMenuOpen }"
          data-test="files-root-new"
          :title="t('files.newInRoot')"
          :aria-expanded="rootMenuOpen"
          @click="rootMenuOpen = !rootMenuOpen"
        ><Plus :size="13" /></button>
        <button
          type="button"
          class="files-icon-btn"
          :class="{ active: showHidden }"
          data-test="files-hidden-toggle"
          :title="t('files.toggle.showDotfiles')"
          :aria-pressed="showHidden"
          @click="toggleHidden"
        ><span aria-hidden="true">.</span></button>
        <button
          type="button"
          class="files-icon-btn"
          data-test="files-refresh"
          :disabled="loading || !filesEnabled"
          :title="t('files.refresh')"
          @click="refresh"
        ><RefreshCw :size="13" :class="{ spin: loading }" /></button>
        <button
          type="button"
          class="files-icon-btn"
          data-test="files-close"
          :aria-label="t('common.close')"
          :title="t('common.close')"
          @click="emit('close')"
        ><X :size="13" /></button>
      </div>
    </header>
    <div v-if="rootMenuOpen" class="files-root-menu" data-test="files-root-menu" @click.stop>
      <button type="button" data-test="files-root-new-file" @click="beginRootCreate('file')">
        <FilePlus2 :size="13" />{{ t("files.menu.newFile") }}
      </button>
      <button type="button" data-test="files-root-new-folder" @click="beginRootCreate('dir')">
        <FolderPlus :size="13" />{{ t("files.menu.newFolder") }}
      </button>
    </div>

    <div class="files-panel-tabs" role="tablist">
      <button
        type="button"
        role="tab"
        data-test="files-tab"
        :aria-selected="tab === 'files'"
        :class="{ active: tab === 'files' }"
        @click="tab = 'files'"
      ><FileText :size="12" />{{ t("files.title") }}</button>
      <button
        type="button"
        role="tab"
        data-test="changes-tab"
        :aria-selected="tab === 'changes'"
        :class="{ active: tab === 'changes' }"
        @click="tab = 'changes'"
      ><List :size="12" />{{ t("files.changes") }}</button>
      <span v-if="workspaceLoading" class="files-panel-loading"><Loader2 :size="11" class="spin" /></span>
    </div>

    <template v-if="tab === 'files'">
      <div v-if="pluginLoading" class="files-panel-empty">{{ t("files.loading") }}</div>
      <div v-else-if="!filesEnabled" class="files-panel-empty" data-test="files-disabled">
        <FileText :size="22" />
        <strong>{{ t("files.pluginDisabled") }}</strong>
        <span>{{ t("files.pluginDisabledBody") }}</span>
        <button type="button" class="files-primary" data-test="files-enable" @click="enableFiles">{{ t("files.enable") }}</button>
      </div>
      <div v-else-if="!scope" class="files-panel-empty" data-test="files-no-scope">
        <Folder :size="24" />
        <strong>{{ t("files.selectToBrowse") }}</strong>
      </div>
      <div v-else-if="!workspace" class="files-panel-empty" data-test="files-no-workspace">
        <Folder :size="24" />
        <strong>{{ t("files.noWorkspace") }}</strong>
        <span>{{ t("files.noWorkspaceBody") }}</span>
      </div>
      <template v-else>
        <div class="files-search">
          <div class="files-search-box" :class="{ focused: showResultList }">
            <Search :size="12" />
            <input
              v-model="searchInput"
              data-test="files-search"
              data-ring="container"
              :placeholder="searchPlaceholder"
              @compositionstart="searchComposing = true"
              @compositionend="searchComposing = false"
              @input="queueSearch"
              @keydown.esc="onSearchEscape"
            />
            <button
              v-if="searchInput"
              type="button"
              class="files-search-clear"
              data-test="files-search-clear"
              :aria-label="t('files.clearSearch')"
              @click="clearSearch"
            >
              <X :size="11" />
            </button>
            <button
              type="button"
              class="files-search-toggle"
              :class="{ active: state.mode === 'content' }"
              data-test="files-search-mode"
              :title="state.mode === 'content' ? t('files.search.byContent') : t('files.search.byName')"
              @click="state.mode = state.mode === 'content' ? 'filename' : 'content'"
            >{{ state.mode === "content" ? "Aa" : "ab" }}</button>
            <button
              type="button"
              class="files-search-toggle code"
              :class="{ active: state.regex }"
              data-test="files-search-regex"
              :aria-pressed="state.regex"
              :title="t('files.search.regex')"
              @click="state.regex = !state.regex"
            >.*</button>
            <button
              type="button"
              class="files-search-toggle"
              :class="{ active: state.caseSensitive }"
              data-test="files-search-case"
              :aria-pressed="state.caseSensitive"
              :title="t('files.search.matchCase')"
              @click="state.caseSensitive = !state.caseSensitive"
            >Aa</button>
          </div>
          <div v-if="folderScope" class="files-search-scope" data-test="files-search-scope">
            <span>{{ t("files.searchScope", { path: folderScope }) }}</span>
            <button type="button" :aria-label="t('files.clearSearch')" @click="clearFolderScope"><X :size="10" /></button>
          </div>
        </div>

        <div v-if="panelError" class="files-panel-error" data-test="files-error" role="alert">
          <span>{{ panelError }}</span>
          <button
            v-if="retryKind"
            type="button"
            class="files-error-retry"
            data-test="files-retry"
            @click="retryPanel"
          >{{ retryLabel }}</button>
          <button type="button" class="files-error-close" :aria-label="t('common.close')" @click="dismissError"><X :size="12" /></button>
        </div>

        <div v-if="showResultList" ref="resultsEl" class="files-results" data-test="files-results" @scroll.passive="onResultsScroll">
          <div v-if="searchingNow" class="files-panel-empty compact"><Loader2 :size="15" class="spin" />{{ t("files.loading") }}</div>
          <div v-else-if="searchEmpty" class="files-search-empty" data-test="files-search-empty">
            <SearchX :size="22" />
            <strong>{{ state.mode === "content" ? t("files.search.noContentMatches") : t("files.noMatches") }}</strong>
            <button type="button" class="files-empty-action" data-test="files-search-reset" @click="clearSearch">
              {{ t("files.clearSearch") }}
            </button>
          </div>
          <template v-else-if="state.mode === 'content'">
            <button
              v-for="hit in visibleHits"
              :key="`${hit.path}:${hit.line}:${hit.text}`"
              type="button"
              class="files-hit"
              data-test="files-hit"
              @click="openResult(hit.path, hit.line)"
            >
              <span class="files-hit-path">{{ hitLine(hit) }}</span>
              <span class="files-hit-text">
                <span
                  v-for="(segment, index) in highlightSegments(hit.text)"
                  :key="index"
                  :class="{ 'files-hit-mark': segment.hit }"
                >{{ segment.text }}</span>
              </span>
            </button>
          </template>
          <template v-else>
            <button
              v-for="match in visibleMatches"
              :key="match"
              type="button"
              class="files-result"
              data-test="files-result"
              @click="openResult(match)"
            >
              <FileText :size="12" />
              <span>{{ match }}</span>
            </button>
          </template>
          <button v-if="moreCount" type="button" class="files-more" data-test="files-more" @click="showMore">
            {{ t("files.showMore", { n: Math.min(20, moreCount) }) }}
          </button>
          <p v-if="state.searchTruncated" class="files-note">{{ t("files.showingFirstMatches") }}</p>
        </div>

        <div v-else ref="treeEl" class="files-tree" data-test="files-tree" :class="{ muted: loading && rootEntries.length > 0 }" @scroll.passive="onTreeScroll">
          <div v-if="rootInline" class="files-root-inline">
            <input
              ref="rootInput"
              v-model="rootName"
              data-test="files-root-name"
              data-ring="container"
              :placeholder="rootInline === 'dir' ? t('files.menu.newFolder') : t('files.menu.newFile')"
              @keydown.enter.prevent="submitRootCreate"
              @keydown.esc.prevent="cancelRootCreate"
              @blur="cancelRootCreate"
            />
          </div>
          <div v-if="state.loadingRoot && !rootEntries.length" class="files-skeleton" aria-hidden="true">
            <span v-for="width in [64, 78, 52, 70, 44, 60]" :key="width" :style="{ width: `${width}%` }" />
          </div>
          <FileTreeNode
            v-for="entry in rootEntries"
            :key="entry.relativePath"
            :files="files"
            :entry="entry"
            :depth="0"
            :git-statuses="gitStatuses"
            @open-file="openResult"
            @search-folder="useFolderScope"
            @renamed="(from, to) => emit('renamed-path', { from, to })"
            @deleted="(path) => emit('deleted-path', path)"
          />
          <p v-if="!rootEntries.length && !state.loadingRoot" class="files-panel-empty compact" data-test="files-empty">
            {{ t("files.emptyDirectory") }}
          </p>
          <p v-if="state.truncated" class="files-note">{{ t("files.truncated") }}</p>
        </div>
        <div v-if="rootMenuOpen" class="files-root-menu-backdrop" @click="rootMenuOpen = false" />
      </template>
    </template>

    <GitChangesPanel
      v-else
      :store="store"
      :scope="scope"
      :enabled="gitEnabled"
      :locale="locale"
      @open-diff="openDiff($event.path, $event.staged)"
    />
  </section>
  </PluginSlot>
</template>

<style scoped>
.files-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--surface);
  color: var(--fg);
}
.files-panel-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  min-height: 36px;
  padding: 0 8px 0 10px;
  border-bottom: 1px solid var(--hairline);
}
.files-panel-workspace {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  color: var(--fg);
  font-size: 11px;
  font-weight: 600;
}
.files-panel-workspace svg {
  flex: none;
  color: var(--accent);
}
.files-workspace-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files-workspace-badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 17px;
  padding: 0 5px;
  flex: none;
  border: 1px solid color-mix(in srgb, var(--accent) 24%, var(--border));
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
}
.files-workspace-badge svg {
  color: currentColor;
}
.files-panel-workspace span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files-panel-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.files-icon-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg-muted);
  font: 600 13px var(--font-mono);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.files-icon-btn:hover,
.files-icon-btn.active {
  background: var(--fill-hover);
  color: var(--fg);
}
.files-icon-btn:disabled {
  opacity: .45;
  cursor: default;
}
.files-panel-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
  min-height: 34px;
  padding: 3px 8px;
  border-bottom: 1px solid var(--hairline);
}
.files-panel-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.files-panel-tabs button:hover {
  color: var(--fg);
}
.files-panel-tabs button.active {
  border-color: var(--border);
  background: var(--raised);
  color: var(--fg);
  box-shadow: var(--shadow-select);
}
.files-panel-loading {
  display: grid;
  place-items: center;
  margin-left: auto;
  color: var(--fg-muted);
}
.files-root-menu {
  position: absolute;
  top: 32px;
  right: 44px;
  z-index: 36;
  display: grid;
  min-width: 148px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: var(--shadow-pop);
  animation: files-menu-in var(--dur-overlay-in) var(--ease);
}
.files-root-menu button {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg);
  font: 11px inherit;
  text-align: left;
  cursor: pointer;
}
.files-root-menu button:hover {
  background: var(--fill-hover);
}
.files-root-menu-backdrop {
  position: fixed;
  inset: 0;
  z-index: 35;
}
.files-root-inline {
  padding: 3px 4px 4px 7px;
}
.files-root-inline input {
  width: 100%;
  height: 26px;
  padding: 0 7px;
  border: 1px solid var(--hairline-strong);
  border-radius: 5px;
  outline: none;
  background: var(--raised);
  color: var(--fg);
  font: 11px var(--font-mono);
}
.files-root-inline input:focus,
.files-root-inline input:focus-visible {
  border-color: color-mix(in srgb, var(--fg) 32%, var(--border));
  box-shadow: none;
}
.files-search {
  flex: none;
  padding: 6px 8px 4px;
}
.files-search-box {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 30px;
  padding: 2px 3px 2px 8px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  color: var(--fg-muted);
  transition: border-color var(--dur-base) var(--ease), box-shadow var(--dur-base) var(--ease);
}
.files-search-box:focus-within {
  border-color: color-mix(in srgb, var(--fg) 30%, var(--border));
  box-shadow: none;
}
.files-search-box input {
  flex: 1;
  min-width: 0;
  height: 22px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--fg);
  font: 11px var(--font-mono);
}
.files-search-box input::placeholder {
  color: var(--fg-muted);
}
.files-search-toggle {
  height: 22px;
  min-width: 22px;
  padding: 0 4px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  font: 600 10px var(--font-mono);
  cursor: pointer;
}
.files-search-toggle.code {
  font-size: 11px;
}
.files-search-toggle:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.files-search-toggle.active {
  background: var(--accent-soft);
  color: var(--accent);
}
.files-search-clear {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.files-search-clear:hover {
  background: var(--fill-hover);
  color: var(--fg);
}
.files-search-scope {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin-top: 4px;
  color: var(--fg-muted);
  font-size: 10px;
}
.files-search-scope span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files-search-scope button {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  flex: none;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.files-tree,
.files-results {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 4px 5px 10px;
  scrollbar-width: thin;
  transition: opacity var(--dur-base) var(--ease);
}
.files-tree.muted {
  opacity: .55;
}
.files-skeleton {
  display: grid;
  gap: 8px;
  padding: 8px 7px;
}
.files-skeleton span {
  height: 9px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--fg-muted) 12%, transparent);
  animation: files-pulse 1.2s var(--ease) infinite alternate;
}
.files-panel-empty {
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
.files-panel-empty.compact {
  flex: none;
  padding: 14px 10px;
}
.files-panel-empty strong {
  color: var(--fg);
  font-size: 12px;
}
.files-panel-empty svg {
  color: var(--fg-muted);
  opacity: .7;
}
.files-primary {
  height: 28px;
  margin-top: 4px;
  padding: 0 10px;
  border: 0;
  border-radius: 7px;
  background: var(--accent);
  color: var(--on-accent);
  font: 600 11px inherit;
  cursor: pointer;
}
.files-panel-error {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  margin: 2px 8px 4px;
  padding: 5px 7px;
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border));
  border-radius: 6px;
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  color: var(--danger);
  font-size: 10.5px;
  line-height: 1.4;
}
.files-panel-error span {
  flex: 1;
  min-width: 0;
}
.files-panel-error button {
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  flex: none;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--danger);
  cursor: pointer;
}
.files-error-retry {
  width: auto !important;
  height: 20px !important;
  padding: 0 7px;
  border: 1px solid color-mix(in srgb, var(--danger) 34%, var(--border)) !important;
  background: var(--surface) !important;
  font: 600 10px inherit;
}
.files-error-close:hover,
.files-error-retry:hover {
  background: color-mix(in srgb, var(--danger) 12%, var(--surface)) !important;
}
.files-search-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 170px;
  padding: 24px 16px;
  color: var(--fg-muted);
  text-align: center;
}
.files-search-empty svg {
  opacity: .65;
}
.files-search-empty strong {
  color: var(--fg);
  font-size: 12px;
  font-weight: 600;
}
.files-empty-action {
  min-height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--accent);
  font: 600 10.5px inherit;
  cursor: pointer;
}
.files-empty-action:hover {
  background: var(--fill-hover);
}
.files-result,
.files-hit {
  display: flex;
  width: 100%;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
}
.files-result {
  align-items: center;
  gap: 6px;
  min-height: 27px;
  padding: 0 7px;
  font: 11px var(--font-mono);
  color: var(--fg-muted);
}
.files-result svg {
  flex: none;
}
.files-result:hover,
.files-hit:hover {
  background: var(--fill-hover);
}
.files-hit {
  flex-direction: column;
  gap: 1px;
  padding: 5px 7px;
}
.files-hit + .files-hit {
  margin-top: 1px;
}
.files-hit-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font: 10px var(--font-mono);
}
.files-hit-text {
  display: block;
  overflow-wrap: anywhere;
  color: var(--fg);
  font: 11px/1.5 var(--font-mono);
  white-space: pre-wrap;
}
.files-hit-mark {
  border-radius: 2px;
  background: color-mix(in srgb, var(--warning) 28%, transparent);
  font-weight: 600;
}
.files-more {
  display: block;
  margin: 4px auto 2px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--accent);
  font: 600 10.5px inherit;
  cursor: pointer;
}
.files-note {
  margin: 5px 7px;
  color: var(--warning);
  font-size: 10px;
}
.spin {
  animation: files-spin .9s linear infinite;
}
@keyframes files-spin {
  to { transform: rotate(360deg); }
}
@keyframes files-pulse {
  from { opacity: .45; }
  to { opacity: 1; }
}
@media (max-width: 720px) {
  .files-panel-head { min-height: 40px; }
  .files-panel-tabs button { height: 30px; }
}
@media (max-width: 639px) {
  .files-panel {
    width: 100%;
    max-width: 100%;
    overflow-x: hidden;
  }
  .files-panel-head {
    flex-wrap: wrap;
    row-gap: 3px;
    min-height: 84px;
    padding: 5px 8px;
  }
  .files-panel-workspace {
    flex: 1 1 100%;
    min-height: 32px;
  }
  .files-panel-actions {
    width: 100%;
    justify-content: flex-end;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .files-icon-btn {
    width: 44px;
    height: 44px;
    flex: none;
  }
  .files-panel-tabs {
    min-height: 46px;
    padding-block: 1px;
  }
  .files-panel-tabs button {
    min-height: 44px;
    padding: 0 11px;
  }
  .files-root-menu {
    top: 88px;
    right: 8px;
    padding: 5px;
    min-width: 164px;
  }
  .files-root-menu button {
    min-height: 44px;
    padding: 0 10px;
  }
  .files-search {
    padding: 5px 8px 3px;
  }
  .files-search-box {
    min-height: 46px;
    padding: 1px 1px 1px 9px;
  }
  .files-search-box input {
    height: 42px;
    font-size: 12px;
  }
  .files-search-toggle,
  .files-search-clear {
    width: 44px;
    min-width: 44px;
    height: 44px;
  }
  .files-search-scope {
    min-height: 44px;
  }
  .files-search-scope button {
    width: 44px;
    height: 44px;
  }
  .files-result {
    min-height: 44px;
  }
  .files-hit {
    min-height: 44px;
    padding-block: 7px;
  }
  .files-more {
    min-height: 44px;
    padding-inline: 12px;
  }
  .files-panel-error button {
    width: 44px;
    height: 44px;
  }
  .files-error-retry {
    width: auto !important;
    height: 44px !important;
    padding-inline: 12px;
  }
  .files-empty-action {
    min-height: 44px;
    padding-inline: 14px;
  }
  .files-search-empty {
    min-height: 220px;
  }
  :deep(.files-tree-main),
  :deep(.files-tree-row) {
    min-height: 44px;
  }
  :deep(.files-tree-more) {
    width: 44px;
    height: 44px;
  }
  :deep(.files-tree-menu button) {
    min-height: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .files-icon-btn,
  .files-panel-tabs button,
  .files-search-box,
  .files-tree {
    transition: none;
  }
  .files-skeleton span,
  .files-root-menu,
  .spin {
    animation: none;
  }
}
</style>
