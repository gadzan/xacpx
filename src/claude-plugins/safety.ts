import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { ClaudePluginError } from "./types.js";

export const MAX_PLUGIN_FILES = 5_000;
export const MAX_PLUGIN_BYTES = 64 * 1024 * 1024;

export interface SafeCommandOptions {
  cwd: string;
  timeoutMs?: number;
  maxBufferBytes?: number;
  env?: NodeJS.ProcessEnv;
}

export type SafeRunCommandResult = { stdout: string; stderr: string };
export type SafeRunCommand = (
  command: string,
  args: string[],
  options: SafeCommandOptions,
) => Promise<SafeRunCommandResult>;

function isWindowsPlatform(platform: string): boolean {
  return platform === "win32";
}

function isPathAbsoluteAny(value: string): boolean {
  return value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:[\\/]?/.test(value) || isAbsolute(value);
}

/**
 * Validate a plugin-relative path and return its normalized POSIX form.
 * Rejects absolute paths, `..` traversal, NUL bytes and backslashes so the same
 * path cannot escape on Windows while being treated as a filename on POSIX.
 */
export function assertSafeRelativePath(input: string): string {
  if (typeof input !== "string") {
    throw new ClaudePluginError("invalid-relative-path", "path must be a string");
  }
  if (input.includes("\u0000")) {
    throw new ClaudePluginError("invalid-relative-path", "path must not contain NUL bytes");
  }
  if (input.includes("\\")) {
    throw new ClaudePluginError("invalid-relative-path", "path must not contain backslashes");
  }
  const trimmed = input.trim();
  if (!trimmed || isPathAbsoluteAny(trimmed)) {
    throw new ClaudePluginError("invalid-relative-path", `path must be a non-empty relative path: ${input}`);
  }
  const segments = trimmed.split("/");
  const safe: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      throw new ClaudePluginError("invalid-relative-path", `path must not contain "..": ${input}`);
    }
    safe.push(segment);
  }
  if (safe.length === 0) {
    throw new ClaudePluginError("invalid-relative-path", `path must name a file or directory: ${input}`);
  }
  return safe.join("/");
}

async function realpathAllowingMissing(candidate: string): Promise<string> {
  const absolute = resolve(candidate);
  try {
    return await realpath(absolute);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
  }
  const missing: string[] = [];
  let current = absolute;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return absolute;
    missing.unshift(current.slice(parent.length).replace(/^[\\/]+/, ""));
    current = parent;
    try {
      const existing = await realpath(current);
      return resolve(existing, ...missing);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
    }
  }
}

function isWithin(root: string, candidate: string, platform: string): boolean {
  const fold = isWindowsPlatform(platform) ? (value: string) => value.toLowerCase() : (value: string) => value;
  const rootValue = fold(root);
  const candidateValue = fold(candidate);
  const rel = relative(rootValue, candidateValue);
  if (rel === "") return true;
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  return true;
}

/** Verify that `candidate` resolves (through symlinks) inside `root`. */
export async function assertWithinRoot(
  root: string,
  candidate: string,
  options: { platform?: NodeJS.Platform | string } = {},
): Promise<string> {
  const platform = options.platform ?? process.platform;
  if (root.includes("\u0000") || candidate.includes("\u0000")) {
    throw new ClaudePluginError("invalid-path", "path must not contain NUL bytes");
  }
  const [realRoot, realCandidate] = await Promise.all([
    realpathAllowingMissing(root),
    realpathAllowingMissing(candidate),
  ]);
  if (!isWithin(realRoot, realCandidate, platform)) {
    throw new ClaudePluginError("path-outside-root", `path is outside the plugin root: ${candidate}`);
  }
  return realCandidate;
}

export interface DirectoryHashResult {
  sha256: string;
  fileCount: number;
  byteCount: number;
}

export interface DirectoryHashOptions {
  maxFiles?: number;
  maxBytes?: number;
  platform?: NodeJS.Platform | string;
}

/**
 * Compute a deterministic SHA-256 over a directory tree.
 * Rejects external symlinks, symlink cycles, too many files and oversized trees.
 */
export async function computeDirectoryContentSha256(
  root: string,
  options: DirectoryHashOptions = {},
): Promise<string> {
  const result = await hashDirectory(root, options);
  return result.sha256;
}

export async function hashDirectory(
  root: string,
  options: DirectoryHashOptions = {},
): Promise<DirectoryHashResult> {
  const maxFiles = options.maxFiles ?? MAX_PLUGIN_FILES;
  const maxBytes = options.maxBytes ?? MAX_PLUGIN_BYTES;
  const platform = options.platform ?? process.platform;
  const realRoot = await realpathAllowingMissing(root);
  const hash = createHash("sha256");
  let fileCount = 0;
  let byteCount = 0;
  const stack = new Set<string>();

  const visit = async (dir: string, relDir: string): Promise<void> => {
    const realDir = await realpath(dir);
    if (!isWithin(realRoot, realDir, platform)) {
      throw new ClaudePluginError("symlink-outside-root", `directory resolves outside plugin root: ${dir}`);
    }
    if (stack.has(realDir)) {
      throw new ClaudePluginError("symlink-cycle", `symlink cycle detected at: ${dir}`);
    }
    stack.add(realDir);
    try {
      const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        const fullPath = join(dir, entry.name);
        const info = await lstat(fullPath);
        if (info.isSymbolicLink()) {
          const targetReal = await realpath(fullPath);
          if (!isWithin(realRoot, targetReal, platform)) {
            throw new ClaudePluginError("symlink-outside-root", `symlink escapes plugin root: ${rel}`);
          }
          const targetInfo = await lstat(targetReal);
          if (targetInfo.isDirectory()) {
            hash.update(`L\0${rel}\0D\0`);
            await visit(fullPath, rel);
          } else if (targetInfo.isFile()) {
            fileCount += 1;
            if (fileCount > maxFiles) {
              throw new ClaudePluginError("too-many-files", `plugin contains more than ${maxFiles} files`);
            }
            byteCount += targetInfo.size;
            if (byteCount > maxBytes) {
              throw new ClaudePluginError("plugin-too-large", `plugin exceeds ${maxBytes} bytes`);
            }
            const content = await readFile(fullPath);
            hash.update(`L\0${rel}\0F\0${content.length}\0`);
            hash.update(content);
            hash.update("\0");
          } else {
            throw new ClaudePluginError("unsupported-entry", `unsupported symlink target: ${rel}`);
          }
          continue;
        }
        if (info.isDirectory()) {
          hash.update(`D\0${rel}\0`);
          await visit(fullPath, rel);
          continue;
        }
        if (!info.isFile()) {
          throw new ClaudePluginError("unsupported-entry", `unsupported filesystem entry: ${rel}`);
        }
        fileCount += 1;
        if (fileCount > maxFiles) {
          throw new ClaudePluginError("too-many-files", `plugin contains more than ${maxFiles} files`);
        }
        byteCount += info.size;
        if (byteCount > maxBytes) {
          throw new ClaudePluginError("plugin-too-large", `plugin exceeds ${maxBytes} bytes`);
        }
        const content = await readFile(fullPath);
        hash.update(`F\0${rel}\0${content.length}\0`);
        hash.update(content);
        hash.update("\0");
      }
    } finally {
      stack.delete(realDir);
    }
  };

  const rootInfo = await lstat(realRoot);
  if (!rootInfo.isDirectory()) {
    throw new ClaudePluginError("invalid-plugin-dir", `plugin path is not a directory: ${root}`);
  }
  await visit(realRoot, "");
  return { sha256: hash.digest("hex"), fileCount, byteCount };
}

export interface GitCloneArgsInput {
  url: string;
  destination: string;
  ref?: string;
  sha?: string;
}

/** Build `git clone` argv with mandatory hardening and no shell interpolation. */
export function buildSafeGitCloneArgs(input: GitCloneArgsInput): string[] {
  if (!input.url || input.url.includes("\u0000")) {
    throw new ClaudePluginError("invalid-git-url", "git url is required");
  }
  if (!input.destination || input.destination.includes("\u0000")) {
    throw new ClaudePluginError("invalid-git-destination", "git destination is required");
  }
  const args = [
    "clone",
    "--depth", "1",
    "--no-recurse-submodules",
    "-c", "core.hooksPath=/dev/null",
    "-c", "protocol.file.allow=never",
  ];
  if (input.ref) {
    if (input.ref.includes("\u0000")) {
      throw new ClaudePluginError("invalid-git-ref", "git ref must not contain NUL bytes");
    }
    args.push("--branch", input.ref);
  }
  args.push("--", input.url, input.destination);
  return args;
}

/** Run a command through execFile with shell disabled and argument validation. */
export const runSafeExecFile: SafeRunCommand = (
  command: string,
  args: string[],
  options: SafeCommandOptions,
): Promise<SafeRunCommandResult> => {
  if (!command || command.includes("\u0000")) {
    return Promise.reject(new ClaudePluginError("invalid-command", "command is required"));
  }
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string" || arg.includes("\u0000"))) {
    return Promise.reject(new ClaudePluginError("invalid-command-args", "command arguments must be strings without NUL bytes"));
  }
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: options.maxBufferBytes ?? 8 * 1024 * 1024,
        windowsHide: true,
        ...(options.env ? { env: options.env } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = `${stderr ?? ""}`.trim() || error.message;
          rejectPromise(new ClaudePluginError("command-failed", `${command} ${args[0] ?? ""} failed: ${detail}`));
          return;
        }
        resolvePromise({ stdout: `${stdout}`, stderr: `${stderr}` });
      },
    );
  });
};
