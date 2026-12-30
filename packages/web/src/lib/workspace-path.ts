/**
 * Workspace path helpers for the creation dialog.
 *
 * The picker accepts either a search keyword or a raw folder path pasted by the
 * reader. These helpers keep path parsing in one place: clean quotes/whitespace,
 * normalize separators and trailing slashes, and compare Windows paths without
 * case sensitivity while leaving POSIX paths case-sensitive.
 */

export interface WorkspacePathRecord {
  id: string;
  name: string;
  cwd: string;
}

export function cleanWorkspacePathInput(raw: string): string {
  let value = raw.trim();
  while (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      value = value.slice(1, -1).trim();
      continue;
    }
    break;
  }
  return value;
}

export function isAbsoluteWorkspacePath(raw: string): boolean {
  const value = cleanWorkspacePathInput(raw);
  return /^[A-Za-z]:[\\/]/.test(value)
    || /^\\\\[^\\/]+[\\/][^\\/]+/.test(value)
    || value.startsWith("/");
}

function compactPathParts(value: string): string {
  return value.split("/").filter((part) => part.length > 0).join("/");
}

/** Canonical display/request path: forward slashes, no trailing slash except a
 *  bare root, and collapsed duplicate separators. Relative input is only
 *  separator-normalized so callers can still tell it apart from an absolute path. */
export function normalizeWorkspacePath(raw: string): string {
  const value = cleanWorkspacePathInput(raw);
  if (!value) return "";
  if (/^[A-Za-z]:[\\/]/.test(value)) {
    const drive = value.slice(0, 2);
    const rest = compactPathParts(value.slice(2).replace(/\\/g, "/"));
    return rest ? `${drive}/${rest}` : `${drive}/`;
  }
  if (/^\\\\[^\\/]+[\\/][^\\/]+/.test(value)) {
    const parts = compactPathParts(value.replace(/\\/g, "/"));
    return parts ? `//${parts}` : "//";
  }
  if (value.startsWith("/")) {
    const body = compactPathParts(value);
    return body ? `/${body}` : "/";
  }
  return value.replace(/\\/g, "/");
}

/** Comparison key. Windows drive paths and UNC shares fold case; POSIX does not. */
export function workspacePathKey(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("//")) {
    return normalized.toLowerCase();
  }
  return normalized;
}

export function workspacePathsEqual(left: string, right: string): boolean {
  const a = workspacePathKey(left);
  const b = workspacePathKey(right);
  return Boolean(a) && a === b;
}

export function findWorkspaceByPath<T extends WorkspacePathRecord>(
  workspaces: readonly T[],
  path: string,
): T | undefined {
  const key = workspacePathKey(path);
  if (!key) return undefined;
  return workspaces.find((workspace) => workspacePathKey(workspace.cwd) === key);
}

export function workspaceMatchesKeyword(workspace: WorkspacePathRecord, keyword: string): boolean {
  const needle = cleanWorkspacePathInput(keyword).replace(/\\/g, "/").toLowerCase();
  if (!needle) return true;
  const name = workspace.name.replace(/\\/g, "/").toLowerCase();
  const cwd = workspace.cwd.replace(/\\/g, "/").toLowerCase();
  return name.includes(needle) || cwd.includes(needle);
}

export function filterWorkspacesByKeyword<T extends WorkspacePathRecord>(
  workspaces: readonly T[],
  keyword: string,
): T[] {
  if (!cleanWorkspacePathInput(keyword)) return [...workspaces];
  return workspaces.filter((workspace) => workspaceMatchesKeyword(workspace, keyword));
}

/** A non-empty path-like value that is not absolute: relative paths, `~`, or a
 *  drive letter without its separator. */
export function looksLikeRelativeWorkspacePath(raw: string): boolean {
  const value = cleanWorkspacePathInput(raw);
  if (!value || isAbsoluteWorkspacePath(value)) return false;
  if (/^(?:\.{1,2}[\\/]|~)/.test(value)) return true;
  if (/^[A-Za-z]:$/.test(value)) return true;
  return /[\\/]/.test(value);
}

function baseWorkspaceName(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  if (/^[A-Za-z]:\/$/.test(normalized)) {
    return `${normalized[0]!.toLowerCase()}-drive`;
  }
  if (normalized === "/") return "root";
  if (normalized === "//") return "root";
  const parts = normalized.split("/").filter((part) => part.length > 0);
  const last = parts[parts.length - 1] ?? "";
  return last || "workspace";
}

/** Derive a readable workspace name from a folder path and make it unique
 *  against the names already registered on this machine (`name-2`, `name-3`, …). */
export function deriveWorkspaceName(cwd: string, existingNames: Iterable<string>): string {
  const rawBase = baseWorkspaceName(cwd).trim() || "workspace";
  const maxBase = 180;
  const base = rawBase.length > maxBase ? rawBase.slice(0, maxBase) : rawBase;
  const used = new Set<string>();
  for (const name of existingNames) {
    const trimmed = name.trim().toLowerCase();
    if (trimmed) used.add(trimmed);
  }
  if (!used.has(base.toLowerCase())) return base;
  for (let index = 2; index < 10_000; index++) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base}-${Date.now()}`;
}
