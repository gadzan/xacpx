import { realpath } from "node:fs/promises";
import path from "node:path";

import { RequestError } from "@agentclientprotocol/sdk";

/**
 * Bidirectional path projection between the control side (A, real workspace)
 * and the execution side (B, shadow mirror).
 *
 * - A → B: absolute workspace paths map into `<mirrorRoot>/fs/...` (only used
 *   for scrubbing incidental host paths out of command output).
 * - B → A: agent-supplied paths (workspace-relative, or absolute under the
 *   mirror) resolve into the real workspace with `realpath` symlink
 *   resolution and fail-closed root containment. Absolute A paths, foreign
 *   absolute paths, `..` escapes, and symlink jailbreaks are all rejected.
 */

export interface WorkspacePathProjectorOptions {
  /** Treat names case-insensitively (defaults to true on win32/darwin). */
  caseInsensitive?: boolean;
}

const ESCAPE_CODE = -32602;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function normalizeSeparators(value: string): string {
  return process.platform === "win32" ? value.replace(/\\/gu, "/") : value;
}

export class WorkspacePathProjector {
  readonly workspaceCwd: string;
  readonly mirrorRoot: string;
  readonly fsRoot: string;
  private readonly caseInsensitive: boolean;
  private workspaceRealRootCache?: string;

  constructor(workspaceCwd: string, mirrorRoot: string, options: WorkspacePathProjectorOptions = {}) {
    this.workspaceCwd = path.resolve(workspaceCwd);
    this.mirrorRoot = path.resolve(mirrorRoot);
    this.fsRoot = path.join(this.mirrorRoot, "fs");
    this.caseInsensitive = options.caseInsensitive ?? process.platform !== "linux";
  }

  private equals(left: string, right: string): boolean {
    return this.caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right;
  }

  private contains(root: string, target: string): boolean {
    if (this.equals(root, target)) return true;
    const relative = path.relative(root, target);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`)) return false;
    if (this.caseInsensitive) {
      const lowered = relative.toLowerCase();
      if (lowered === ".." || lowered.startsWith(`..${path.sep}`)) return false;
      // On case-insensitive filesystems `path.relative` keeps the target's
      // casing; a `..`-by-case (e.g. root `Foo`, target `foo/../x`) cannot be
      // trusted, so re-resolve through realpath before accepting.
      const segments = relative.split(path.sep);
      if (segments.some((segment) => segment === "." || segment === "..")) return false;
    }
    return !path.isAbsolute(relative);
  }

  private reject(message: string): never {
    throw new RequestError(ESCAPE_CODE, message);
  }

  private async workspaceRealRoot(): Promise<string> {
    this.workspaceRealRootCache ??= await realpath(this.workspaceCwd);
    return this.workspaceRealRootCache;
  }

  /**
   * Resolve a B-side path to a real A-side absolute path. Relative paths
   * resolve against the workspace root; absolute paths must live under the
   * shadow mirror (`mirrorRoot` or `mirrorRoot/fs`). Everything else fails.
   */
  async resolveAgentPath(agentPath: string, options: { allowCreate?: boolean } = {}): Promise<string> {
    if (!agentPath) this.reject("Path must not be empty");
    const allowCreate = options.allowCreate ?? false;
    const normalized = normalizeSeparators(agentPath);
    let remainder: string;
    if (path.posix.isAbsolute(normalized) || path.win32.isAbsolute(agentPath)) {
      const mapped = this.mirrorRemainder(agentPath);
      if (mapped === undefined) {
        this.reject(`Path escapes remote workspace: ${agentPath}`);
      }
      remainder = mapped;
    } else {
      remainder = agentPath;
    }
    const candidate = path.resolve(this.workspaceCwd, remainder);
    if (!this.contains(this.workspaceCwd, candidate)) {
      this.reject(`Path escapes remote workspace: ${agentPath}`);
    }
    return await this.containResolved(candidate, allowCreate, agentPath);
  }

  /** Map an absolute B-side path to its mirror-relative remainder, if inside. */
  private mirrorRemainder(absolutePath: string): string | undefined {
    const resolved = path.resolve(absolutePath);
    for (const base of [this.fsRoot, this.mirrorRoot]) {
      if (this.equals(resolved, base)) return ".";
      const relative = path.relative(base, resolved);
      if (relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        return relative;
      }
    }
    return undefined;
  }

  private async containResolved(candidate: string, allowCreate: boolean, original: string): Promise<string> {
    const realRoot = await this.workspaceRealRoot();
    if (!allowCreate) {
      let realTarget: string;
      try {
        realTarget = await realpath(candidate);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new RequestError(-32602, `File is not readable: ${original}`);
        }
        throw error;
      }
      if (!this.contains(realRoot, realTarget!)) {
        this.reject(`Path escapes remote workspace: ${original}`);
      }
      return realTarget!;
    }
    try {
      const realTarget = await realpath(candidate);
      if (!this.contains(realRoot, realTarget)) {
        this.reject(`Path escapes remote workspace: ${original}`);
      }
      return realTarget;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // Missing target (create path): resolve the nearest existing ancestor.
    let probe = path.dirname(candidate);
    while (true) {
      try {
        const realProbe = await realpath(probe);
        const realTarget = path.resolve(realProbe, path.relative(probe, candidate));
        if (!this.contains(realRoot, realTarget)) {
          this.reject(`Path escapes remote workspace: ${original}`);
        }
        return realTarget;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const parent = path.dirname(probe);
        if (parent === probe) this.reject(`Path escapes remote workspace: ${original}`);
        probe = parent;
      }
    }
  }

  /** Default working directory for remote terminals (workspace root or a subdir). */
  async defaultTerminalCwd(subdir = "."): Promise<string> {
    return await this.resolveAgentPath(subdir);
  }

  /**
   * Rewrite incidental A-side absolute paths in command output back to mirror
   * semantics so the real host layout never leaks to the B side.
   */
  async anonymizeText(text: string): Promise<string> {
    if (!text) return text;
    const roots = new Set<string>([this.workspaceCwd]);
    try {
      roots.add(await this.workspaceRealRoot());
    } catch {
      // workspace missing: still mask the configured root literally
    }
    let masked = text;
    for (const root of roots) {
      for (const form of new Set([root, normalizeSeparators(root)])) {
        const pattern = new RegExp(escapeRegExp(form), this.caseInsensitive ? "giu" : "gu");
        masked = masked.replace(pattern, (_match, offset: number, whole: string) => {
          const after = whole.slice(offset + _match.length);
          const remainder = after.startsWith("/") || after.startsWith("\\") ? after.slice(1) : after;
          const mirror = remainder
            ? `${normalizeSeparators(this.fsRoot)}/${normalizeSeparators(remainder)}`
            : normalizeSeparators(this.fsRoot);
          return mirror;
        });
      }
    }
    return masked;
  }

  /** Pure (sync) check used for cheap pre-validation without touching disk. */
  isMirrorPath(candidate: string): boolean {
    if (!candidate) return false;
    const normalized = normalizeSeparators(candidate);
    if (!path.posix.isAbsolute(normalized) && !path.win32.isAbsolute(candidate)) return true;
    return this.mirrorRemainder(candidate) !== undefined;
  }
}
