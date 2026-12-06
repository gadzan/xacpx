export function isSafeLocation(path: string, safe: unknown): boolean {
  return safe === "1"
    || (Array.isArray(safe) && safe.includes("1"))
    || path === "/__rescue"
    || path.startsWith("/__rescue/");
}

/**
 * Safe mode stays on for the life of the workbench view. Startup may rewrite
 * `/?safe=1` to `/` to claim browser history; that transient loss of the query
 * must not turn the banner off or reload plugins.
 */
export function advanceSafeSession(active: boolean, path: string, safe: unknown): boolean {
  return active || isSafeLocation(path, safe);
}

/** A path change or first entry into safe mode remounts the shell. */
export function workbenchShellKey(path: string, safeSession: boolean): string {
  return `${path}:${safeSession ? "safe" : "normal"}`;
}
