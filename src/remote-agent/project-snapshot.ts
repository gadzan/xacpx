import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Remote-execution project snapshot (control side A).
 *
 * Only lightweight instruction files at the workspace root (plus an explicit
 * caller-supplied whitelist) are ever collected. This module never walks the
 * repository and never packages source code: every candidate is an exact
 * workspace-relative path validated against the root.
 */

export const REMOTE_AGENT_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export interface ProjectSnapshotOptions {
  /** Extra workspace-relative files to include (exact paths, e.g. `docs/REMOTE.md`). */
  extraFiles?: readonly string[];
  /** Per-file cap; larger files are skipped and mark the snapshot truncated. */
  maxFileBytes?: number;
  /** Total content cap across all files. */
  maxTotalBytes?: number;
  /** Maximum number of files collected. */
  maxFiles?: number;
}

export interface ProjectSnapshotFile {
  /** Workspace-relative POSIX path (`AGENTS.md`). */
  path: string;
  content: string;
  size: number;
}

export interface ProjectInstructionSnapshot {
  workspaceCwd: string;
  collectedAt: string;
  files: ProjectSnapshotFile[];
  truncated: boolean;
}

export interface ShadowWorkspace {
  mirrorRoot: string;
  /** Instruction-only directory the B-side agent runs in (`<mirrorRoot>/fs`). */
  fsRoot: string;
  files: ProjectSnapshotFile[];
}

const DEFAULT_MAX_FILE_BYTES = 32 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024;
const DEFAULT_MAX_FILES = 16;

function snapshotRoot(workspaceCwd: string): string {
  return path.resolve(workspaceCwd);
}

/** Keep only exact relative paths; reject absolute paths and root escapes. */
function sanitizeRelativePath(root: string, candidate: string): string | undefined {
  if (!candidate || path.isAbsolute(candidate)) return undefined;
  const target = path.resolve(root, candidate);
  const relative = path.relative(root, target);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`)) return undefined;
  return relative.split(path.sep).join("/");
}

/** Collect lightweight instruction files for the B-side shadow workspace. */
export async function collectProjectInstructionSnapshot(
  workspaceCwd: string,
  options: ProjectSnapshotOptions = {},
): Promise<ProjectInstructionSnapshot> {
  const root = snapshotRoot(workspaceCwd);
  const maxFileBytes = Math.max(1, Math.floor(options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES));
  const maxTotalBytes = Math.max(1, Math.floor(options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES));
  const maxFiles = Math.max(0, Math.floor(options.maxFiles ?? DEFAULT_MAX_FILES));

  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const name of [...REMOTE_AGENT_INSTRUCTION_FILES, ...(options.extraFiles ?? [])]) {
    const sanitized = sanitizeRelativePath(root, name);
    if (sanitized && !seen.has(sanitized)) {
      seen.add(sanitized);
      candidates.push(sanitized);
    }
  }

  const files: ProjectSnapshotFile[] = [];
  let totalBytes = 0;
  let truncated = false;
  for (const relativePath of candidates) {
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
    const absolute = path.resolve(root, relativePath);
    let info;
    try {
      info = await stat(absolute);
    } catch {
      continue; // optional instruction file absent — not an error
    }
    if (!info.isFile() || info.size > maxFileBytes) {
      truncated ||= info.isFile();
      continue;
    }
    if (totalBytes + info.size > maxTotalBytes) {
      truncated = true;
      continue;
    }
    let content: string;
    try {
      content = await readFile(absolute, "utf8");
    } catch {
      truncated = true;
      continue;
    }
    if (content.includes("\0")) {
      truncated = true;
      continue; // binary masquerading as an instruction file
    }
    files.push({ path: relativePath, content, size: info.size });
    totalBytes += info.size;
  }

  return { workspaceCwd: root, collectedAt: new Date().toISOString(), files, truncated };
}

/**
 * Materialize a snapshot into an isolated shadow directory. Only snapshot
 * files land under `<mirrorRoot>/fs`; no repository code is ever copied.
 */
export async function materializeShadowWorkspace(
  mirrorRoot: string,
  snapshot: ProjectInstructionSnapshot,
): Promise<ShadowWorkspace> {
  const resolvedMirror = path.resolve(mirrorRoot);
  const fsRoot = path.join(resolvedMirror, "fs");
  await mkdir(fsRoot, { recursive: true });
  const files: ProjectSnapshotFile[] = [];
  for (const file of snapshot.files) {
    const target = path.resolve(fsRoot, file.path);
    const relative = path.relative(fsRoot, target);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`)) continue;
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content, "utf8");
    files.push(file);
  }
  return { mirrorRoot: resolvedMirror, fsRoot, files };
}
