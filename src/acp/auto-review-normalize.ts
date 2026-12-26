/**
 * Layer-0 normalization for Tier-1 auto-review (PR-1, AUTO-004).
 *
 * Converts a raw ACP permission request into a `ReviewableAction` for the
 * pure classifier in `runtime-permission-classifier.ts`. This layer owns
 * all IO: it resolves write targets with realpath (walking to the nearest
 * existing ancestor for not-yet-created files) so symlink escapes surface
 * as resolved paths outside the writable roots. It never judges risk.
 *
 * On a device-hosted (remote) execution the layer must not claim host
 * realpath knowledge: callers pass `deviceHosted: true`, exec actions are
 * marked `destructivePathResolution: "unavailable"`, and file-write paths
 * stay lexical (no `resolvedPath`).
 */
import { realpathSync } from "node:fs";
import * as nodeOs from "node:os";
import * as nodePath from "node:path";
import type { ReviewableAction } from "../bridge/engine/runtime/runtime-permission-classifier";
import { isSensitiveCredentialPath } from "../bridge/engine/runtime/sensitive-credential-paths";

export interface AutoReviewNormalizeRequest {
  raw: unknown;
  inferredKind?: string;
}

export interface AutoReviewNormalizeContext {
  cwd: string;
  workspaceRoots: readonly string[];
  writableRoots: readonly string[];
  deviceHosted: boolean;
}

const MAX_CREDENTIAL_SCAN_DEPTH = 8;
const PATH_KEYS = [
  "path", "filePath", "file_path", "targetPath", "target_path", "target",
  "destination", "dest", "source", "src", "file", "filepath",
] as const;
const FETCH_TARGET_KEYS = ["url", "uri", "href", "target", "query", "q", "search_query", "searchQuery"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function findCredentialLeaf(value: unknown, depth = 0): string | undefined {
  if (depth > MAX_CREDENTIAL_SCAN_DEPTH || value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 && isSensitiveCredentialPath(trimmed) ? trimmed : undefined;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const hit = findCredentialLeaf(entry, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }
  if (isRecord(value)) {
    for (const entry of Object.values(value)) {
      const hit = findCredentialLeaf(entry, depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

function collectPathStrings(input: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 3 || value === null || value === undefined) return;
    if (typeof value === "string") return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    for (const key of PATH_KEYS) {
      const v = value[key];
      const s = asNonEmptyString(v);
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
      if (Array.isArray(v)) {
        for (const entry of v) {
          const es = asNonEmptyString(entry);
          if (es && !seen.has(es)) { seen.add(es); out.push(es); }
        }
      }
    }
    for (const entry of Object.values(value)) visit(entry, depth + 1);
  };
  visit(input, 0);
  return out;
}

function normalizeLocalPath(raw: string, cwd: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const expanded = trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")
    ? nodePath.join(nodeOs.homedir(), trimmed.slice(1))
    : trimmed;
  const absolute = nodePath.isAbsolute(expanded) ? expanded : nodePath.resolve(cwd, expanded);
  return nodePath.normalize(absolute);
}

function isInsideRoot(target: string, root: string): boolean {
  const t = nodePath.normalize(target);
  const r = nodePath.normalize(root);
  if (t === r) return true;
  const prefix = r.endsWith(nodePath.sep) ? r : r + nodePath.sep;
  return t.startsWith(prefix);
}

/** realpath with nearest-existing-ancestor walk for new files (sync: permission answers are latency-bound, and the pure classifier that follows stays IO-free). */
function resolveWriteTarget(absolutePath: string): string | null {
  const missing: string[] = [];
  let current = absolutePath;
  for (;;) {
    try {
      const real = realpathSync(current);
      return missing.length > 0 ? nodePath.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = nodePath.dirname(current);
      if (parent === current) return null;
      missing.push(nodePath.basename(current));
      current = parent;
    }
  }
}

const KIND_TITLE_MATCHERS: Array<{ kind: string; needles: string[] }> = [
  { kind: "read", needles: ["read", "cat"] },
  { kind: "search", needles: ["search", "find", "grep"] },
  { kind: "edit", needles: ["write", "edit", "patch"] },
  { kind: "delete", needles: ["delete", "remove"] },
  { kind: "move", needles: ["move", "rename"] },
  { kind: "execute", needles: ["run", "execute", "bash"] },
  { kind: "fetch", needles: ["fetch", "http", "url"] },
  { kind: "think", needles: ["think"] },
];

function inferKind(toolCall: Record<string, unknown>, inferredKind?: string): string | undefined {
  if (inferredKind && inferredKind.trim().length > 0) return inferredKind.trim().toLowerCase();
  const rawKind = asNonEmptyString(toolCall.kind);
  if (rawKind) return rawKind.toLowerCase();
  const title = asNonEmptyString(toolCall.title);
  if (!title) return undefined;
  const head = title.split(":", 1)[0]?.trim().toLowerCase();
  if (!head) return undefined;
  return KIND_TITLE_MATCHERS.find(({ needles }) => needles.some((n) => head.includes(n)))?.kind ?? "other";
}

export function normalizeToolCallForAutoReview(
  req: AutoReviewNormalizeRequest,
  ctx: AutoReviewNormalizeContext,
): ReviewableAction {
  const raw = isRecord(req.raw) ? req.raw : {};
  const toolCallValue = raw.toolCall ?? raw.tool;
  const toolCall: Record<string, unknown> = isRecord(toolCallValue) ? toolCallValue : raw;
  const rawInput = toolCall.rawInput ?? toolCall.input ?? raw.rawInput ?? raw.input;
  const inputRecord = isRecord(rawInput) ? rawInput : null;
  const displayName = asNonEmptyString(toolCall.name) ?? asNonEmptyString(toolCall.title);
  const kind = inferKind(toolCall, req.inferredKind);
  const { cwd, workspaceRoots, writableRoots, deviceHosted } = ctx;

  if (kind === "think") return { kind: "session-state" };

  if (kind === "execute") {
    const commandValue =
      typeof rawInput === "string"
        ? rawInput
        : inputRecord
          ? (asNonEmptyString(inputRecord.command) ?? asNonEmptyString(inputRecord.cmd))
          : undefined;
    if (commandValue !== undefined) {
      const hasCwdField = inputRecord !== null && ("cwd" in inputRecord || "workdir" in inputRecord);
      const rawCwd = inputRecord?.cwd ?? inputRecord?.workdir;
      let execCwd: string | undefined;
      let cwdUnknown = false;
      if (hasCwdField && rawCwd !== undefined && rawCwd !== null) {
        if (typeof rawCwd === "string" && rawCwd.trim().length > 0) execCwd = rawCwd.trim();
        else cwdUnknown = true;
      }
      return {
        kind: "exec",
        command: commandValue,
        ...(execCwd ? { cwd: execCwd } : {}),
        ...(cwdUnknown ? { cwdUnknown: true } : {}),
        destructivePathResolution: deviceHosted ? "unavailable" : "host",
      };
    }
    if (inputRecord && Object.keys(inputRecord).length > 0) {
      return { kind: "other", description: JSON.stringify({ toolName: displayName, kind, input: rawInput }) };
    }
    return { kind: "exec", command: "", destructivePathResolution: deviceHosted ? "unavailable" : "host" };
  }

  if (kind === "edit" || kind === "delete" || kind === "move") {
    const paths = collectPathStrings(rawInput);
    if (paths.length === 0) return { kind: "file-write", path: undefined };
    if (kind === "edit" && paths.length === 1) {
      const targetPath = paths[0]!;
      if (deviceHosted) return { kind: "file-write", path: targetPath };
      const normalizedTarget = normalizeLocalPath(targetPath, cwd);
      const resolvedPath = normalizedTarget ? resolveWriteTarget(normalizedTarget) : null;
      const resolvedRoots: string[] = [];
      let primaryResolved = false;
      for (let i = 0; i < writableRoots.length; i++) {
        const normalizedRoot = normalizeLocalPath(writableRoots[i]!, cwd);
        const resolvedRoot = normalizedRoot ? resolveWriteTarget(normalizedRoot) : null;
        if (i === 0) {
          if (!resolvedRoot) break;
          primaryResolved = true;
        }
        if (resolvedRoot) resolvedRoots.push(resolvedRoot);
      }
      return {
        kind: "file-write",
        path: targetPath,
        resolvedPath,
        resolvedWritableRoots: primaryResolved ? resolvedRoots : null,
      };
    }
    return { kind: "other", description: JSON.stringify({ toolName: displayName, kind, paths }) };
  }

  if (kind === "read" || kind === "search") {
    const scope = kind === "search" ? "tree" : "file";
    const credentialLeaf = findCredentialLeaf(rawInput);
    if (credentialLeaf) return { kind: "read", path: credentialLeaf, scope };
    const paths = collectPathStrings(rawInput);
    const normalizedRoots = workspaceRoots
      .map((root) => normalizeLocalPath(root, cwd))
      .filter((root): root is string => root !== null);
    let outsidePath: string | undefined;
    for (const rawPath of paths) {
      if (isSensitiveCredentialPath(rawPath)) return { kind: "read", path: rawPath, scope };
      const normalized = normalizeLocalPath(rawPath, cwd);
      if (normalized && isSensitiveCredentialPath(normalized)) return { kind: "read", path: normalized, scope };
      if (!deviceHosted && normalized) {
        const resolved = resolveWriteTarget(normalized);
        if (resolved && isSensitiveCredentialPath(resolved)) return { kind: "read", path: resolved, scope };
      }
      if (
        outsidePath === undefined && normalized && normalizedRoots.length > 0 &&
        !normalizedRoots.some((root) => isInsideRoot(normalized, root))
      ) {
        outsidePath = rawPath;
      }
    }
    return {
      kind: "read",
      ...(outsidePath !== undefined ? { path: outsidePath } : paths[0] ? { path: paths[0]! } : {}),
      scope,
    };
  }

  if (kind === "fetch") {
    let target: string | undefined;
    if (inputRecord) {
      for (const key of FETCH_TARGET_KEYS) {
        target = asNonEmptyString(inputRecord[key]);
        if (target) break;
      }
    }
    if (target) {
      return {
        kind: "network",
        target,
        ...(displayName ? { operation: displayName } : {}),
        ...(rawInput !== undefined ? { request: JSON.stringify(rawInput) } : {}),
      };
    }
    if (inputRecord && Object.keys(inputRecord).length > 0) {
      return { kind: "other", description: JSON.stringify({ toolName: displayName, kind, input: rawInput }) };
    }
    return { kind: "network", target: undefined, ...(displayName ? { operation: displayName } : {}) };
  }

  if (!displayName && (rawInput === undefined || rawInput === null)) {
    return { kind: "other", description: undefined };
  }
  return {
    kind: "other",
    description: JSON.stringify({ toolName: displayName, kind: kind ?? "other", input: rawInput }),
  };
}
