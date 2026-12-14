/**
 * Pure model for the right-sidebar review tab.
 *
 * Shapes mirror the kernel's `plugin.git.*` RPCs (see
 * `src/kernel/plugins/wave4/git-plugin.ts`), so the component never has to
 * invent a field: `status` returns both grouped path lists and a per-file
 * `{ index, worktree, conflicted }` table.
 */

export interface GitFileStatus {
  path: string;
  index: string;
  worktree: string;
  conflicted: boolean;
}

export interface GitStatus {
  workspaceId: string;
  branch?: string;
  detached: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  staged: string[];
  unstaged: string[];
  untracked: string[];
  conflicted: string[];
  files: GitFileStatus[];
  truncated: boolean;
}

export interface GitDiff {
  diff: string;
  path?: string;
  staged: boolean;
  truncated: boolean;
}

export type ReviewGroupKey = "conflicted" | "staged" | "unstaged" | "untracked";

export interface ReviewGroup {
  key: ReviewGroupKey;
  paths: string[];
  /** Rows in this group can be staged by the reader. */
  stageable: boolean;
  /** Rows in this group can be unstaged by the reader. */
  unstageable: boolean;
}

const GROUP_ORDER: ReviewGroupKey[] = ["conflicted", "staged", "unstaged", "untracked"];

export function reviewGroups(status: GitStatus | null): ReviewGroup[] {
  if (!status) return [];
  const byKey: Record<ReviewGroupKey, string[]> = {
    conflicted: status.conflicted,
    staged: status.staged,
    unstaged: status.unstaged,
    untracked: status.untracked,
  };
  return GROUP_ORDER
    .map((key) => ({
      key,
      paths: byKey[key],
      stageable: key === "unstaged" || key === "untracked",
      unstageable: key === "staged",
    }))
    .filter((group) => group.paths.length > 0);
}

export function changedFileCount(status: GitStatus | null): number {
  if (!status) return 0;
  return new Set([...status.staged, ...status.unstaged, ...status.untracked, ...status.conflicted]).size;
}

/** A diff read for a staged row must keep reading the index even after the
 *  file stops being staged, so the request carries the group it was opened
 *  from rather than whatever group currently lists the path. */
export function diffStagedFlag(group: ReviewGroupKey): boolean {
  return group === "staged";
}

export function filterGroups(groups: ReviewGroup[], query: string): ReviewGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups;
  return groups
    .map((group) => ({ ...group, paths: group.paths.filter((path) => path.toLowerCase().includes(needle)) }))
    .filter((group) => group.paths.length > 0);
}

/** The two-letter porcelain code git reports for a path, used for the row
 *  badge. Untracked/conflicted rows report their own letter. */
export function statusLetter(status: GitStatus | null, group: ReviewGroupKey, path: string): string {
  if (group === "untracked") return "?";
  if (group === "conflicted") return "U";
  const file = status?.files.find((entry) => entry.path === path);
  const code = (group === "staged" ? file?.index : file?.worktree)?.trim() ?? "";
  return code.slice(0, 1) || "M";
}

export interface DiffLine {
  kind: "add" | "del" | "meta" | "context";
  text: string;
}

/** Split a unified diff into renderable lines. Only the leading marker
 *  decides the tone; `+++`/`---` headers stay meta so they never read as
 *  thousands of added lines. */
export function diffLines(diff: string, limit = 4_000): DiffLine[] {
  const out: DiffLine[] = [];
  for (const raw of diff.split("\n")) {
    if (out.length >= limit) break;
    if (raw.startsWith("+++") || raw.startsWith("---")) out.push({ kind: "meta", text: raw });
    else if (raw.startsWith("@@")) out.push({ kind: "meta", text: raw });
    else if (raw.startsWith("+")) out.push({ kind: "add", text: raw });
    else if (raw.startsWith("-")) out.push({ kind: "del", text: raw });
    else out.push({ kind: "context", text: raw });
  }
  return out;
}

export function isBinaryDiff(diff: string): boolean {
  return /^Binary files .* differ$/m.test(diff) || diff.startsWith("GIT binary patch");
}

/** Directory part of a repo-relative path, using either separator. */
export function pathDirectory(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index <= 0 ? "" : path.slice(0, index);
}

export function pathBasename(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index === -1 ? path : path.slice(index + 1);
}
