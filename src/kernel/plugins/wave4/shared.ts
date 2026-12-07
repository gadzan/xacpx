import { execFile } from "node:child_process";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import { expandHome } from "../../../util/path.js";
import type { WorkspaceRef } from "../../ports/workspace-fs.js";

const execFileAsync = promisify(execFile);

export interface Wave4PluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  stateDir: string;
  workspaces: () => readonly WorkspaceRef[];
}

export function instanceOf(options: Wave4PluginOptions): string {
  return options.getInstanceId?.() ?? options.instanceId ?? "local";
}

export function workspaceRef(options: Wave4PluginOptions, workspaceId: string): WorkspaceRef {
  const ref = options.workspaces().find((entry) => entry.name === workspaceId);
  if (!ref) throw new RpcError("unknown-workspace", `workspace not found: ${workspaceId}`);
  return ref;
}

export function toPosix(value: string): string {
  return value.split(sep).join("/");
}

/** Strict containment: the root itself is not a child. */
export function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export function insideOrRoot(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" || process.platform === "darwin"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

export function assertRelativePath(value: string): string {
  if (value.includes("\0")) throw new RpcError("invalid-path", "path contains a NUL byte");
  if (isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\")) {
    throw new RpcError("invalid-path", "path must be relative to the workspace");
  }
  const normalized = value.replaceAll("\\", "/").replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (normalized === "" || normalized === ".") return "";
  if (normalized.split("/").some((segment) => segment === ".." || segment === ".")) {
    throw new RpcError("path-outside-workspace", "path may not contain dot segments");
  }
  return normalized;
}

export async function canonicalRoot(ref: WorkspaceRef): Promise<string> {
  try {
    return await realpath(expandHome(ref.cwd));
  } catch {
    throw new RpcError("workspace-root-missing", "workspace root does not exist");
  }
}

export interface ResolvedWorkspacePath {
  root: string;
  abs: string;
  rel: string;
}

/** Resolve an existing path. Symlinks are followed and must stay inside the workspace. */
export async function resolveExisting(
  ref: WorkspaceRef,
  relPath: string | undefined,
  options: { allowRoot?: boolean } = {},
): Promise<ResolvedWorkspacePath> {
  const relInput = assertRelativePath(relPath ?? "");
  const root = await canonicalRoot(ref);
  const requested = resolve(root, relInput);
  let abs: string;
  try {
    abs = await realpath(requested);
  } catch {
    throw new RpcError("not-found", "path does not exist");
  }
  if (!insideOrRoot(root, abs) || (!options.allowRoot && inside(root, abs) === false)) {
    throw new RpcError("path-outside-workspace", "path escapes the workspace");
  }
  return { root, abs, rel: toPosix(relative(root, abs)) };
}

/** Resolve an existing target whose final component must not be a symlink. */
export async function resolveEntry(
  ref: WorkspaceRef,
  relPath: string,
): Promise<ResolvedWorkspacePath & { info: Awaited<ReturnType<typeof lstat>> }> {
  const relInput = assertRelativePath(relPath);
  if (!relInput) throw new RpcError("invalid-path", "workspace root is not a valid entry");
  const root = await canonicalRoot(ref);
  const requested = resolve(root, relInput);
  let parent: string;
  try {
    parent = await realpath(dirname(requested));
  } catch {
    throw new RpcError("not-found", "parent directory does not exist");
  }
  if (!insideOrRoot(root, parent)) {
    throw new RpcError("path-outside-workspace", "path escapes the workspace");
  }
  const abs = join(parent, basename(requested));
  if (!inside(root, abs)) throw new RpcError("path-outside-workspace", "path escapes the workspace");
  let info;
  try {
    info = await lstat(abs);
  } catch {
    throw new RpcError("not-found", "path does not exist");
  }
  if (info.isSymbolicLink()) {
    throw new RpcError("symlink-not-allowed", "operation refuses to follow a symbolic link");
  }
  return { root, abs, rel: toPosix(relative(root, abs)), info };
}

/** Read at most `maxBytes`; one extra byte proves the file is too large. */
export async function readFileCapped(abs: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(abs, "r");
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > maxBytes) throw new RpcError("file-too-large", `file exceeds the ${maxBytes} byte limit`);
    return buffer.subarray(0, total);
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Resolve a path that may not exist yet; its real parent must stay inside the workspace. */
export async function resolveTarget(ref: WorkspaceRef, relPath: string): Promise<ResolvedWorkspacePath> {
  const relInput = assertRelativePath(relPath);
  if (!relInput) throw new RpcError("invalid-path", "workspace root is not a valid target");
  const root = await canonicalRoot(ref);
  const requested = resolve(root, relInput);
  let parent: string;
  try {
    parent = await realpath(dirname(requested));
  } catch {
    throw new RpcError("not-found", "parent directory does not exist");
  }
  if (!insideOrRoot(root, parent)) {
    throw new RpcError("path-outside-workspace", "path escapes the workspace");
  }
  const abs = join(parent, basename(requested));
  if (!inside(root, abs)) throw new RpcError("path-outside-workspace", "path escapes the workspace");
  return { root, abs, rel: toPosix(relative(root, abs)) };
}

export async function assertExistingTarget(ref: WorkspaceRef, relPath: string): Promise<ResolvedWorkspacePath> {
  const target = await resolveTarget(ref, relPath);
  try {
    await lstat(target.abs);
  } catch {
    return target;
  }
  throw new RpcError("already-exists", "target already exists");
}

export async function isBinaryFile(abs: string): Promise<boolean> {
  const { open } = await import("node:fs/promises");
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(abs, "r");
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).includes(0);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function mimeTypeFor(path: string): string {
  const extension = path.toLowerCase().slice(path.lastIndexOf("."));
  const types: Record<string, string> = {
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".json": "application/json",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".ts": "text/typescript; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".zip": "application/zip",
  };
  return types[extension] ?? "application/octet-stream";
}

export function boundedUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let start = bytes.length - maxBytes;
  // Never split a UTF-8 continuation byte; the suffix starts on a code point.
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return { text: bytes.subarray(start).toString("utf8"), truncated: true };
}

export function assertSafeRef(value: string, label: string): string {
  if (value.length === 0 || value.length > 200
    || value.startsWith("-") || value.startsWith("/") || value.endsWith("/") || value.endsWith(".")
    || value.includes("..") || value.includes("//") || value.includes("@{") || value.includes("\\")
    || /[\u0000-\u0020\u007f~^:?*\[\]\\]/.test(value)
    || value.split("/").some((segment) => segment.length === 0 || segment === "." || segment.endsWith(".lock"))) {
    throw new RpcError("invalid-ref", `${label} is not a safe Git branch name`);
  }
  return value;
}

export function assertGitPaths(paths: readonly string[]): string[] {
  if (paths.length === 0) throw new RpcError("invalid-git-path", "at least one path is required");
  if (paths.length > 200) throw new RpcError("invalid-git-path", "too many paths");
  return [...new Set(paths.map((path) => {
    if (!path || path.includes("\0") || isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path)
      || path.split(/[\\/]/).includes("..")) {
      throw new RpcError("invalid-git-path", "Git paths must be workspace-relative");
    }
    return path.replaceAll("\\", "/");
  }))];
}

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

export async function runGit(root: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    ["--literal-pathspecs", "-C", root, "-c", "gc.auto=0", ...args],
    { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, killSignal: "SIGKILL", windowsHide: true },
  );
  return stdout;
}

export async function runGitAllowFailure(root: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "git",
      ["--literal-pathspecs", "-C", root, "-c", "gc.auto=0", ...args],
      { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, killSignal: "SIGKILL", windowsHide: true },
    );
    return { ok: true, stdout, stderr };
  } catch (error) {
    const value = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: value.stdout ?? "", stderr: value.stderr ?? value.message ?? "git failed" };
  }
}

export async function assertGitWorkspace(root: string): Promise<void> {
  const result = await runGitAllowFailure(root, ["rev-parse", "--is-inside-work-tree"]);
  if (!result.ok || result.stdout.trim() !== "true") {
    throw new RpcError("not-a-git-repo", "workspace is not a Git repository");
  }
}

export async function gitRoot(ref: WorkspaceRef): Promise<string> {
  const root = await canonicalRoot(ref);
  const top = await runGitAllowFailure(root, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.stdout.trim()) {
    throw new RpcError("not-a-git-repo", "workspace is not a Git repository");
  }
  let canonicalTop: string;
  try {
    canonicalTop = await realpath(top.stdout.trim());
  } catch {
    throw new RpcError("not-a-git-repo", "Git repository root is unavailable");
  }
  if (!samePath(canonicalTop, root)) {
    throw new RpcError("workspace-not-repo-root", "workspace must be the Git repository root");
  }
  return root;
}

export function fileError(error: unknown): never {
  if (error instanceof RpcError) throw error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT") throw new RpcError("not-found", "path does not exist");
  if (code === "EEXIST") throw new RpcError("already-exists", "target already exists");
  if (code === "EACCES" || code === "EPERM") throw new RpcError("permission-denied", "permission denied");
  throw new RpcError("files-failed", error instanceof Error ? error.message : String(error));
}
