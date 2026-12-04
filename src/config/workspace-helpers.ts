import { access } from "node:fs/promises";

import { hasWorkspaceNameChars, workspaceNameFallback } from "@ganglion/xacpx-relay-protocol";
import { basenameForPath, isSamePath, normalizePath } from "../util/path.js";
import { sanitizeString } from "../util/sanitize.js";
import { quoteIfNeeded } from "../util/text.js";

const VALID_WORKSPACE_NAME_RE = /^[a-zA-Z0-9._-]+$/;

/** Derive a valid workspace name from free-form input. */
export function sanitizeWorkspaceName(input: string, fallback = "workspace"): string | null {
  if (input.trim().length === 0) return fallback;
  if (!hasWorkspaceNameChars(input)) return null;
  const sanitized = sanitizeString(input.trim(), {
    allow: /[a-zA-Z0-9._-]/,
    replacement: "-",
    trim: true,
  });
  if (sanitized.length > 0) return sanitized;
  return workspaceNameFallback(input, fallback);
}

export function allocateWorkspaceName(base: string, existing: Record<string, unknown>): string {
  if (!Object.prototype.hasOwnProperty.call(existing, base)) return base;
  let suffix = 2;
  while (Object.prototype.hasOwnProperty.call(existing, `${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function isWorkspaceNameValid(input: string): boolean {
  return VALID_WORKSPACE_NAME_RE.test(input);
}

export function quoteWorkspaceNameIfNeeded(input: string): string {
  if (isWorkspaceNameValid(input)) return input;
  return quoteIfNeeded(input);
}

export function normalizeWorkspacePath(input: string): string {
  return normalizePath(input);
}

export function basenameForWorkspacePath(input: string): string {
  return basenameForPath(input);
}

export function sameWorkspacePath(left: string, right: string): boolean {
  return isSamePath(left, right);
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}
