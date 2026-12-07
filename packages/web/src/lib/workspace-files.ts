import { reactive } from "vue";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { basename, dirname, formatBytes } from "./file-icons";

export type FilesRpc = <T = unknown>(name: string, input?: unknown) => Promise<T>;

export interface FilesTreeEntry {
  name: string;
  relativePath: string;
  isDir: boolean;
  size: number;
  mtime: string;
  mtimeMs?: number;
  isBinary?: boolean;
}

export interface FilesTreeResult {
  workspaceId: string;
  root: string;
  path: string;
  depth: number;
  entries: FilesTreeEntry[];
  skipped: string[];
  truncated: boolean;
}

export interface FilesSearchHit {
  path: string;
  line: number;
  text: string;
}

export interface FilesSearchResult {
  workspaceId: string;
  query: string;
  mode: "filename" | "content";
  matches: string[];
  hits: FilesSearchHit[];
  truncated: boolean;
}

export interface FilesDownloadResult {
  path: string;
  base64: string;
  size: number;
  mimeType: string;
}

export interface WorkspaceTarget {
  instanceId: string;
  /** Workspace name, which is the id plugin.files.* expects. */
  workspace: string;
  /** Absolute workspace root, used by the Core files.read/files.write RPCs. */
  cwd: string;
}

export interface WorkspaceFilesOptions {
  rpc: FilesRpc;
  target: () => WorkspaceTarget | null;
  accountEpoch: () => number;
  includeHidden?: () => boolean;
}

export function rpcCode(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

export function rpcMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  const code = rpcCode(error);
  if (code) return code;
  return "request failed";
}

/** The installed Files plugin predates `plugin.files.create`. */
function missingCreateRpc(error: unknown): boolean {
  const code = rpcCode(error).toLowerCase().replace(/_/g, "-");
  return code === "unknown-rpc" || code === "method-not-found" || code === "invalid-rpc-name";
}

export function absoluteWorkspacePath(cwd: string, rel: string): string {
  const separator = cwd.includes("\\") ? "\\" : "/";
  const root = cwd.replace(/[\\/]+$/, "");
  return `${root}${separator}${rel.split("/").join(separator)}`;
}

export function workspaceTargetFor(store: ThreadEngine, scope: ThreadScope | null | undefined): WorkspaceTarget | null {
  if (!scope) return null;
  const workspaces = store.workspacesFor(scope);
  const threadWorkspace = store.pane(scope)?.thread?.workspaceId;
  const workspace = workspaces.find((entry) => entry.id === threadWorkspace) ?? workspaces[0];
  if (!workspace) return null;
  return {
    instanceId: store.executionInstanceIdFor(scope),
    workspace: workspace.name,
    cwd: workspace.cwd,
  };
}

export function sameTarget(left: WorkspaceTarget | null, right: WorkspaceTarget | null): boolean {
  return left?.instanceId === right?.instanceId && left?.workspace === right?.workspace;
}

/** One workspace's lazy file tree, search results and small write operations. */
export function createWorkspaceFiles(options: WorkspaceFilesOptions) {
  const state = reactive({
    root: "",
    tree: {} as Record<string, FilesTreeEntry[]>,
    expanded: new Set<string>(),
    loadingDirs: new Set<string>(),
    loadingRoot: false,
    error: "",
    errorCode: "",
    truncated: false,
    skipped: [] as string[],
    query: "",
    mode: "filename" as "filename" | "content",
    regex: false,
    caseSensitive: false,
    searchRoot: "",
    matches: [] as string[],
    hits: [] as FilesSearchHit[],
    searching: false,
    searchError: "",
    searchErrorCode: "",
    searchTruncated: false,
    operation: "",
    operationError: "",
    operationErrorCode: "",
  });

  let treeEpoch = 0;
  const treeRequests = new Map<string, number>();
  let searchEpoch = 0;
  let operationEpoch = 0;
  let lastTarget: WorkspaceTarget | null = null;

  interface Token {
    account: number;
    target: WorkspaceTarget;
    epoch: number;
  }

  function capture(epoch: number): Token | null {
    const target = options.target();
    if (!target) return null;
    lastTarget = target;
    return { target, account: options.accountEpoch(), epoch };
  }

  function isCurrent(token: Token): boolean {
    const target = options.target();
    return options.accountEpoch() === token.account
      && sameTarget(target, token.target)
      && target?.workspace === token.target.workspace;
  }

  function reset(): void {
    treeEpoch += 1;
    treeRequests.clear();
    searchEpoch += 1;
    operationEpoch += 1;
    lastTarget = options.target();
    state.root = "";
    state.tree = {};
    state.expanded = new Set();
    state.loadingDirs = new Set();
    state.loadingRoot = false;
    state.error = "";
    state.errorCode = "";
    state.truncated = false;
    state.skipped = [];
    state.matches = [];
    state.hits = [];
    state.query = "";
    state.searching = false;
    state.searchError = "";
    state.searchErrorCode = "";
    state.searchTruncated = false;
    state.operation = "";
    state.operationError = "";
    state.operationErrorCode = "";
    state.searchRoot = "";
  }

  function directoryEntries(dir: string): FilesTreeEntry[] {
    return state.tree[dir] ?? [];
  }

  function entryAt(rel: string): FilesTreeEntry | undefined {
    return directoryEntries(dirname(rel)).find((entry) => entry.relativePath === rel);
  }

  async function loadTree(dir = "", loadOptions: { quiet?: boolean; force?: boolean } = {}): Promise<void> {
    const normalized = dir.replace(/^\/+|\/+$/g, "");
    if (!loadOptions.force && state.tree[normalized] && !loadOptions.quiet) return;
    const epoch = treeEpoch;
    const request = (treeRequests.get(normalized) ?? 0) + 1;
    treeRequests.set(normalized, request);
    const token = capture(epoch);
    if (!token) return;
    if (!normalized) state.loadingRoot = true;
    else state.loadingDirs = new Set(state.loadingDirs).add(normalized);
    if (!loadOptions.quiet) {
      state.error = "";
      state.errorCode = "";
    }
    try {
      const result = await options.rpc<FilesTreeResult>("plugin.files.tree", {
        instanceId: token.target.instanceId,
        workspaceId: token.target.workspace,
        path: normalized,
        depth: 1,
        includeHidden: options.includeHidden?.() === true,
      });
      if (!isCurrent(token) || epoch !== treeEpoch || treeRequests.get(normalized) !== request) return;
      state.root = result.root;
      state.tree = { ...state.tree, [normalized]: result.entries };
      if (!normalized) {
        state.truncated = result.truncated;
        state.skipped = result.skipped;
      }
    } catch (error) {
      if (!isCurrent(token) || epoch !== treeEpoch || treeRequests.get(normalized) !== request) return;
      state.errorCode = rpcCode(error);
      state.error = rpcMessage(error);
    } finally {
      if (isCurrent(token) && epoch === treeEpoch && treeRequests.get(normalized) === request) {
        if (!normalized) state.loadingRoot = false;
        const next = new Set(state.loadingDirs);
        next.delete(normalized);
        state.loadingDirs = next;
      }
    }
  }

  async function toggleDirectory(dir: string): Promise<void> {
    const expanded = new Set(state.expanded);
    if (expanded.has(dir)) {
      expanded.delete(dir);
      state.expanded = expanded;
      return;
    }
    expanded.add(dir);
    state.expanded = expanded;
    if (!state.tree[dir]) await loadTree(dir);
  }

  async function refresh(): Promise<void> {
    const expanded = [...state.expanded];
    state.tree = {};
    await loadTree("", { force: true });
    for (const dir of expanded) await loadTree(dir, { quiet: true, force: true });
  }

  async function search(query: string): Promise<void> {
    state.query = query;
    const trimmed = query.trim();
    if (!trimmed) {
      searchEpoch += 1;
      state.matches = [];
      state.hits = [];
      state.searching = false;
      state.searchError = "";
      state.searchErrorCode = "";
      state.searchTruncated = false;
      return;
    }
    const epoch = ++searchEpoch;
    const token = capture(epoch);
    if (!token) return;
    state.searching = true;
    state.searchError = "";
    state.searchErrorCode = "";
    try {
      const result = await options.rpc<FilesSearchResult>("plugin.files.search", {
        instanceId: token.target.instanceId,
        workspaceId: token.target.workspace,
        query: trimmed,
        mode: state.mode,
        regex: state.regex,
        caseSensitive: state.caseSensitive,
        maxResults: 200,
        ...(state.searchRoot ? { path: state.searchRoot } : {}),
      });
      if (!isCurrent(token) || epoch !== searchEpoch) return;
      state.matches = result.matches;
      state.hits = result.hits;
      state.searchTruncated = result.truncated;
    } catch (error) {
      if (!isCurrent(token) || epoch !== searchEpoch) return;
      state.matches = [];
      state.hits = [];
      state.searchTruncated = false;
      state.searchErrorCode = rpcCode(error);
      state.searchError = rpcMessage(error);
    } finally {
      if (isCurrent(token) && epoch === searchEpoch) state.searching = false;
    }
  }

  async function operate<T>(name: string, run: (token: Token) => Promise<T>): Promise<T | undefined> {
    const epoch = ++operationEpoch;
    const token = capture(epoch);
    if (!token) return undefined;
    state.operation = name;
    state.operationError = "";
    state.operationErrorCode = "";
    try {
      const result = await run(token);
      return isCurrent(token) && epoch === operationEpoch ? result : undefined;
    } catch (error) {
      if (isCurrent(token) && epoch === operationEpoch) {
        state.operationErrorCode = rpcCode(error);
        state.operationError = rpcMessage(error);
      }
      return undefined;
    } finally {
      if (isCurrent(token) && epoch === operationEpoch) state.operation = "";
    }
  }

  async function mkdir(dir: string, name: string): Promise<string | undefined> {
    const path = dir ? `${dir}/${name}` : name;
    const result = await operate("mkdir", (token) => options.rpc<{ path: string }>("plugin.files.mkdir", {
      instanceId: token.target.instanceId,
      workspaceId: token.target.workspace,
      path,
    }));
    if (result) await loadTree(dir, { quiet: true, force: true });
    return result?.path;
  }

  /**
   * Create an empty file without ever overwriting an existing one. The Files
   * plugin owns an exclusive create; the Core write RPC has no create-only
   * mode, so the fallback below proves the path is absent before writing.
   */
  async function createFile(dir: string, name: string): Promise<string | undefined> {
    const path = dir ? `${dir}/${name}` : name;
    const result = await operate("create-file", async (token) => {
      try {
        return await options.rpc<{ path: string }>("plugin.files.create", {
          instanceId: token.target.instanceId,
          workspaceId: token.target.workspace,
          path,
          content: "",
        });
      } catch (error) {
        if (!missingCreateRpc(error)) throw error;
        if (!state.root) throw error;
        const absolute = absoluteWorkspacePath(state.root, path);
        try {
          await options.rpc("files.read", { instanceId: token.target.instanceId, path: absolute });
        } catch (readError) {
          if (rpcCode(readError) !== "not-found") throw readError;
          return options.rpc<{ path: string }>("files.write", {
            instanceId: token.target.instanceId,
            path: absolute,
            content: "",
          });
        }
        throw Object.assign(new Error("file already exists"), { code: "already-exists" });
      }
    });
    if (result) await loadTree(dir, { quiet: true, force: true });
    return result ? path : undefined;
  }

  async function rename(path: string, newName: string): Promise<string | undefined> {
    const result = await operate("rename", (token) => options.rpc<{ path: string }>("plugin.files.rename", {
      instanceId: token.target.instanceId,
      workspaceId: token.target.workspace,
      path,
      newName,
    }));
    if (result) {
      await loadTree(dirname(path), { quiet: true, force: true });
      if (state.tree[path]) {
        const next = new Set(state.expanded);
        next.delete(path);
        state.expanded = next;
        state.tree = { ...state.tree };
      }
    }
    return result?.path;
  }

  async function copy(path: string, targetPath: string): Promise<string | undefined> {
    const result = await operate("copy", (token) => options.rpc<{ path: string }>("plugin.files.copy", {
      instanceId: token.target.instanceId,
      workspaceId: token.target.workspace,
      path,
      targetPath,
    }));
    if (result) await loadTree(dirname(path), { quiet: true, force: true });
    return result?.path;
  }

  async function remove(path: string, recursive = false): Promise<boolean> {
    const result = await operate("delete", (token) => options.rpc<{ path: string; deleted: boolean }>("plugin.files.delete", {
      instanceId: token.target.instanceId,
      workspaceId: token.target.workspace,
      path,
      recursive,
    }));
    if (result?.deleted) {
      await loadTree(dirname(path), { quiet: true, force: true });
      const next = new Set(state.expanded);
      for (const dir of [...next]) if (dir === path || dir.startsWith(`${path}/`)) next.delete(dir);
      state.expanded = next;
      const tree = { ...state.tree };
      for (const key of Object.keys(tree)) if (key === path || key.startsWith(`${path}/`)) delete tree[key];
      state.tree = tree;
    }
    return result?.deleted === true;
  }

  async function download(path: string): Promise<FilesDownloadResult | undefined> {
    return operate("download", (token) => options.rpc<FilesDownloadResult>("plugin.files.download", {
      instanceId: token.target.instanceId,
      workspaceId: token.target.workspace,
      path,
    }));
  }

  return {
    state,
    reset,
    loadTree,
    toggleDirectory,
    refresh,
    search,
    mkdir,
    createFile,
    rename,
    copy,
    remove,
    download,
    entryAt,
    directoryEntries,
    lastTarget: () => lastTarget,
  };
}

/** New unique sibling name used by the Copy action: `foo.ts` → `foo copy.ts`. */
export function copyNameFor(name: string, siblings: FilesTreeEntry[]): string {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  const taken = new Set(siblings.map((entry) => entry.name.toLowerCase()));
  let candidate = `${base} copy${ext}`;
  let index = 2;
  while (taken.has(candidate.toLowerCase())) candidate = `${base} copy ${index++}${ext}`;
  return candidate;
}

/** Trigger a browser download from the plugin's authenticated base64 payload. */
export function downloadBase64File(result: FilesDownloadResult, name = basename(result.path)): void {
  const binary = atob(result.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const blob = new Blob([bytes], { type: result.mimeType || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name || "download";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function fileSizeLabel(size: number | undefined): string {
  return typeof size === "number" ? formatBytes(size) : "";
}
