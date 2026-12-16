import type { FilesSearchHit, FilesTreeEntry, WorkspaceTarget } from "./workspace-files";

export type FilesPanelSubTab = "files" | "changes";
export type FilesSearchMode = "filename" | "content";

/** Everything needed to put a file browser back the way the user left it. */
export interface FilesPanelSnapshot {
  workspaceKey: string;
  showHidden: boolean;
  subTab: FilesPanelSubTab;
  expanded: string[];
  tree: Record<string, FilesTreeEntry[]>;
  root: string;
  truncated: boolean;
  skipped: string[];
  gitStatuses: Record<string, string>;
  searchInput: string;
  query: string;
  mode: FilesSearchMode;
  regex: boolean;
  caseSensitive: boolean;
  selectedFolder: string;
  searchRoot: string;
  matches: string[];
  hits: FilesSearchHit[];
  searchTruncated: boolean;
  visibleCount: number;
  treeScrollTop: number;
  resultsScrollTop: number;
  /** True when a search was typed or still in flight as the panel was left. */
  searchPending?: boolean;
}

/** Compact, JSON-serialisable state a tab may persist across a page reload. */
export interface FilesPanelTabHint {
  workspaceKey?: string;
  subTab?: FilesPanelSubTab;
  expanded?: string[];
  searchMode?: FilesSearchMode;
  regex?: boolean;
  caseSensitive?: boolean;
  selectedFolder?: string;
  searchQuery?: string;
  treeScrollTop?: number;
}

export interface GitChangesPanelSnapshot {
  workspaceKey: string;
  query: string;
  collapsed: Record<string, boolean>;
}

export const PERSISTED_EXPANDED_LIMIT = 100;
const MAX_CACHED_SESSIONS = 24;
export const SEARCH_QUERY_LIMIT = 500;

class LruMap<T> {
  private readonly entries = new Map<string, T>();

  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= MAX_CACHED_SESSIONS) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

const filesStates = new LruMap<FilesPanelSnapshot>();
const gitStates = new LruMap<GitChangesPanelSnapshot>();

/** One account must never restore another account's tree, so the anonymous
 *  fallback is its own namespace rather than "the empty one". */
function cacheKey(namespace: string | null | undefined, scopeKey: string): string {
  return `${namespace || "__anonymous__"}\u0000${scopeKey}`;
}

export function filesPanelWorkspaceKey(target: Pick<WorkspaceTarget, "instanceId" | "workspace" | "cwd"> | null): string {
  return target ? `${target.instanceId}::${target.workspace}::${target.cwd}` : "";
}

export function loadFilesPanelState(namespace: string | null | undefined, scopeKey: string): FilesPanelSnapshot | undefined {
  return filesStates.get(cacheKey(namespace, scopeKey));
}

export function saveFilesPanelState(namespace: string | null | undefined, scopeKey: string, snapshot: FilesPanelSnapshot): void {
  filesStates.set(cacheKey(namespace, scopeKey), snapshot);
}

export function loadGitChangesPanelState(namespace: string | null | undefined, scopeKey: string): GitChangesPanelSnapshot | undefined {
  return gitStates.get(cacheKey(namespace, scopeKey));
}

export function saveGitChangesPanelState(
  namespace: string | null | undefined,
  scopeKey: string,
  snapshot: GitChangesPanelSnapshot,
): void {
  gitStates.set(cacheKey(namespace, scopeKey), snapshot);
}

/** Forget one conversation's cached file tree and Git panel, both panels. */
export function deleteFilesPanelState(namespace: string | null | undefined, scopeKey: string): void {
  const key = cacheKey(namespace, scopeKey);
  filesStates.delete(key);
  gitStates.delete(key);
}

/** Test hook: forget every cached session (both panels). */
export function resetFilesPanelState(): void {
  filesStates.clear();
  gitStates.clear();
}

/** Validate the persisted tab state at the boundary: anything unknown is
 *  dropped instead of leaking an unexpected shape into reactive state. */
export function parseFilesPanelTabState(raw: unknown): FilesPanelTabHint {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const value = raw as Record<string, unknown>;
  const hint: FilesPanelTabHint = {};
  if (typeof value.workspaceKey === "string") hint.workspaceKey = value.workspaceKey;
  if (value.subTab === "files" || value.subTab === "changes") hint.subTab = value.subTab;
  if (Array.isArray(value.expanded)) {
    const dirs = new Set<string>();
    for (const item of value.expanded) {
      if (typeof item === "string" && item.length > 0) dirs.add(item);
    }
    hint.expanded = [...dirs].slice(0, PERSISTED_EXPANDED_LIMIT);
  }
  if (value.searchMode === "filename" || value.searchMode === "content") hint.searchMode = value.searchMode;
  if (typeof value.regex === "boolean") hint.regex = value.regex;
  if (typeof value.caseSensitive === "boolean") hint.caseSensitive = value.caseSensitive;
  if (typeof value.selectedFolder === "string") hint.selectedFolder = value.selectedFolder;
  if (typeof value.searchQuery === "string") hint.searchQuery = value.searchQuery.slice(0, SEARCH_QUERY_LIMIT);
  if (typeof value.treeScrollTop === "number" && Number.isFinite(value.treeScrollTop)) {
    hint.treeScrollTop = Math.max(0, value.treeScrollTop);
  }
  return hint;
}
