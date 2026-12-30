import { stat as fsStat } from "node:fs/promises";
import { posix, win32 } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

export type WorkspacePathPlatform = NodeJS.Platform | "posix" | string;

export type WorkspaceDirectoryStat = { isDirectory(): boolean };
export type WorkspaceDirectoryStatFn = (cwd: string) => Promise<WorkspaceDirectoryStat> | WorkspaceDirectoryStat;
export type WorkspaceDirectoryValidator = (cwd: string) => Promise<void> | void;

function pathApiFor(platform: WorkspacePathPlatform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

function canonicalWorkspacePath(raw: string, platform: WorkspacePathPlatform): string {
  const pathApi = pathApiFor(platform);
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0) return "";
  if (pathApi.isAbsolute(trimmed)) return pathApi.resolve(trimmed);
  if (platform === "win32") {
    let normalized = trimmed.replace(/\//g, "\\");
    if (normalized.length > 1 && normalized.endsWith("\\") && !/^[A-Za-z]:\\$/.test(normalized)) {
      normalized = normalized.replace(/\\+$/, "");
    }
    return normalized;
  }
  const stripped = trimmed.replace(/\/+$/, "");
  return stripped.length === 0 ? "/" : stripped;
}

/**
 * Validate and normalize a workspace cwd for `platform`.
 *
 * Rejects empty and non-absolute paths with `invalid-workspace-path`; stores
 * the platform-resolved form (separators normalized, trailing separators
 * removed except for roots such as `/` or `D:\`).
 */
export function normalizeWorkspaceCwd(
  raw: string,
  platform: WorkspacePathPlatform = process.platform,
): string {
  const pathApi = pathApiFor(platform);
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0) {
    throw new RpcError("invalid-workspace-path", "workspace path is required and must be an absolute path");
  }
  if (!pathApi.isAbsolute(trimmed)) {
    throw new RpcError("invalid-workspace-path", `workspace path must be an absolute path: ${trimmed}`);
  }
  return pathApi.resolve(trimmed);
}

/** True when two cwds denote the same directory under `platform` semantics. */
export function sameWorkspaceCwd(
  left: string,
  right: string,
  platform: WorkspacePathPlatform = process.platform,
): boolean {
  const normalizedLeft = canonicalWorkspacePath(left, platform);
  const normalizedRight = canonicalWorkspacePath(right, platform);
  if (normalizedLeft.length === 0 || normalizedRight.length === 0) {
    return normalizedLeft === normalizedRight;
  }
  if (platform === "win32") return normalizedLeft.toLowerCase() === normalizedRight.toLowerCase();
  return normalizedLeft === normalizedRight;
}

/** Path containment using the same normalized comparison semantics as create. */
export function insideWorkspaceRoot(
  root: string,
  candidate: string,
  platform: WorkspacePathPlatform = process.platform,
): boolean {
  const normalizedRoot = canonicalWorkspacePath(root, platform);
  const normalizedCandidate = canonicalWorkspacePath(candidate, platform);
  if (normalizedRoot.length === 0 || normalizedCandidate.length === 0) return false;
  const fold = platform === "win32" ? (value: string) => value.toLowerCase() : (value: string) => value;
  const rootValue = fold(normalizedRoot);
  const candidateValue = fold(normalizedCandidate);
  if (rootValue === candidateValue) return true;
  const separator = platform === "win32" ? "\\" : "/";
  if (rootValue.endsWith(separator)) return candidateValue.startsWith(rootValue);
  return candidateValue.startsWith(`${rootValue}${separator}`);
}

/** Whether a public create targets the Bot-private dedicated workspace root (or legacy path). */
export function isDedicatedWorkspaceTarget(
  dedicatedRoot: string,
  cwd: string,
  name: string,
  platform: WorkspacePathPlatform = process.platform,
): boolean {
  if (insideWorkspaceRoot(dedicatedRoot, cwd, platform)) return true;
  const pathApi = pathApiFor(platform);
  const legacyRoot = pathApi.resolve(dedicatedRoot, "../../../plugins/plugin-bot-lifecycle/workspaces");
  return (name.startsWith("bot-") || pathApi.basename(cwd).startsWith("bot-"))
    && insideWorkspaceRoot(legacyRoot, cwd, platform);
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return ` (${error.message})`;
  return "";
}

/** Validate that the normalized cwd exists on disk and is a directory. */
export async function validateWorkspaceDirectory(
  cwd: string,
  options: {
    stat?: WorkspaceDirectoryStatFn;
    validateDirectory?: WorkspaceDirectoryValidator;
  } = {},
): Promise<void> {
  if (options.validateDirectory) {
    try {
      await options.validateDirectory(cwd);
      return;
    } catch (error) {
      if (error instanceof RpcError) throw error;
      throw new RpcError("invalid-workspace-path", `workspace directory is not accessible: ${cwd}${errorDetail(error)}`);
    }
  }
  let info: WorkspaceDirectoryStat | undefined;
  try {
    info = await (options.stat ?? fsStat)(cwd);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new RpcError("invalid-workspace-path", `workspace directory does not exist: ${cwd}`);
    }
    throw new RpcError("invalid-workspace-path", `workspace directory is not accessible: ${cwd}${errorDetail(error)}`);
  }
  if (!info || typeof info.isDirectory !== "function" || !info.isDirectory()) {
    throw new RpcError("invalid-workspace-path", `workspace path is not a directory: ${cwd}`);
  }
}
