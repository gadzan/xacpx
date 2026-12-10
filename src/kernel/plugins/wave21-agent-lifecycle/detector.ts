import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import type { AgentConfig } from "../../../config/types.js";
import { getAgentPackageSpec } from "./catalog.js";
import type { AgentDiagnosticItem, AgentLifecycleSource } from "./ids.js";

/** Minimal surface the detector needs from an agent config entry. */
export interface AgentProbeConfig {
  command?: string;
  argv?: string[];
  env?: Record<string, string>;
}

export interface DetectedBinary {
  binaryPath?: string;
  source: AgentLifecycleSource;
  executable: boolean;
  diagnostics: AgentDiagnosticItem[];
}

export interface ProbeOptions {
  /** Directory holding fake/scratch installs used by tests. */
  extraSearchDirs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Concurrency cap for sandboxed --version probes. */
  concurrency?: number;
  /** Per-probe timeout in milliseconds. */
  timeoutMs?: number;
}

const WINDOWS_EXECUTABLE_EXTENSIONS = [".exe", ".cmd", ".bat", ".ps1"];
const GIT_LFS_PREFIX = "version https://git-lfs.github.com/spec/v1";

function platformOf(options: ProbeOptions): NodeJS.Platform {
  return options.platform ?? process.platform;
}

function envOf(options: ProbeOptions): NodeJS.ProcessEnv {
  return options.env ?? process.env;
}

function isWindows(platform: NodeJS.Platform): boolean {
  return platform === "win32";
}

/** Candidate executable names for a binary on this platform. */
export function binaryCandidates(binaryName: string, platform: NodeJS.Platform): string[] {
  if (!isWindows(platform)) return [binaryName];
  if (/\.(exe|cmd|bat|ps1)$/i.test(binaryName)) return [binaryName];
  return WINDOWS_EXECUTABLE_EXTENSIONS.map((ext) => `${binaryName}${ext}`).concat(binaryName);
}

function isPathLike(value: string): boolean {
  return value.includes("/") || value.includes("\\") || /^[A-Za-z]:/.test(value);
}

/**
 * Extra well-known install directories per platform, tagged with the source
 * they imply. PATH itself is handled separately via the `path` source.
 */
export function wellKnownDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): Array<{ dir: string; source: AgentLifecycleSource }> {
  const home = env.HOME ?? env.USERPROFILE ?? "";
  const dirs: Array<{ dir: string; source: AgentLifecycleSource }> = [];
  const add = (dir: string | undefined, source: AgentLifecycleSource) => {
    if (dir) dirs.push({ dir, source });
  };
  if (platform === "darwin") {
    add("/opt/homebrew/bin", "homebrew");
    add("/usr/local/bin", "homebrew");
  } else if (platform === "win32") {
    add(env.APPDATA ? join(env.APPDATA, "npm") : undefined, "npm-global");
    add(home ? join(home, ".bun", "bin") : undefined, "bun-global");
    add(home ? join(home, ".cargo", "bin") : undefined, "cargo");
    add(env.LOCALAPPDATA ? join(env.LOCALAPPDATA, "Programs") : undefined, "managed");
  } else {
    add(home ? join(home, ".local", "bin") : undefined, "path");
    add(home ? join(home, ".bun", "bin") : undefined, "bun-global");
    add(home ? join(home, ".cargo", "bin") : undefined, "cargo");
    add("/usr/local/bin", "path");
  }
  return dirs;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function isExecutableFile(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    if (isWindows(platform)) {
      return WINDOWS_EXECUTABLE_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(ext));
    }
    await access(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function isGitLfsPointer(path: string): Promise<boolean> {
  try {
    const handle = await readFile(path);
    const head = handle.subarray(0, GIT_LFS_PREFIX.length).toString("utf8");
    return head.startsWith(GIT_LFS_PREFIX);
  } catch {
    return false;
  }
}

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  const raw = env.PATH ?? env.Path ?? "";
  return raw.split(delimiter).filter((entry) => entry.length > 0);
}

/**
 * Locate the executable for one agent. Order: configured command/argv, PATH,
 * then well-known install dirs. A configured path that is missing or unusable
 * still reports itself so diagnostics can point at it precisely.
 */
export async function detectBinary(
  driver: string,
  binaryName: string,
  config: AgentProbeConfig | undefined,
  options: ProbeOptions = {},
): Promise<DetectedBinary> {
  const platform = platformOf(options);
  const env = envOf(options);
  const diagnostics: AgentDiagnosticItem[] = [];

  const configured = config?.command?.trim() || config?.argv?.find((part) => part.trim().length > 0)?.trim();
  const candidates = binaryCandidates(binaryName, platform);

  const check = async (path: string, source: AgentLifecycleSource): Promise<DetectedBinary | null> => {
    const info = await stat(path).catch(() => null);
    if (!info) return null;
    if (info.isDirectory()) {
      diagnostics.push({
        code: "binary-is-directory",
        level: "error",
        message: `Expected a binary file at ${path} but found a directory.`,
        hint: "Point the agent command at the executable file.",
      });
      return { binaryPath: path, source, executable: false, diagnostics };
    }
    if (await isGitLfsPointer(path)) {
      diagnostics.push({
        code: "binary-is-lfs-pointer",
        level: "error",
        message: `${path} is a Git LFS pointer file, not the real binary.`,
        hint: "Run `git lfs pull` or reinstall the agent.",
      });
      return { binaryPath: path, source, executable: false, diagnostics };
    }
    const executable = await isExecutableFile(path, platform);
    if (!executable) {
      diagnostics.push({
        code: "binary-not-executable",
        level: "error",
        message: `${path} exists but is not executable.`,
        hint: isWindows(platform) ? "Use a .exe/.cmd/.bat shim." : "Run `chmod +x` on the binary.",
      });
    }
    return { binaryPath: path, source, executable, diagnostics };
  };

  if (configured) {
    const resolved = isPathLike(configured)
      ? configured
      : await firstExistingInDirs(candidates, pathDirs(env));
    if (resolved) {
      const found = await check(resolved, "configured-path");
      if (found) return found;
    }
    diagnostics.push({
      code: "configured-path-missing",
      level: "error",
      message: `Configured command "${configured}" for ${driver} was not found.`,
      hint: "Fix the agent command in config or install the agent.",
    });
    return { source: "configured-path", executable: false, diagnostics };
  }

  const fromPath = await firstExistingInDirs(candidates, pathDirs(env));
  if (fromPath) {
    const found = await check(fromPath, "path");
    if (found) return found;
  }

  for (const extra of options.extraSearchDirs ?? []) {
    const hit = await firstExistingInDirs(candidates, [extra]);
    if (hit) {
      const found = await check(hit, "managed");
      if (found) return found;
    }
  }

  for (const { dir, source } of wellKnownDirs(platform, env)) {
    const hit = await firstExistingInDirs(candidates, [dir]);
    if (hit) {
      const found = await check(hit, source);
      if (found) return found;
    }
  }

  return { source: "unknown", executable: false, diagnostics };
}

async function firstExistingInDirs(names: readonly string[], dirs: readonly string[]): Promise<string | undefined> {
  for (const dir of dirs) {
    for (const name of names) {
      const full = join(dir, name);
      if (await fileExists(full)) return full;
    }
  }
  return undefined;
}

/** Robust semver extraction from common --version outputs. */
export function parseVersionOutput(output: string): string | undefined {
  const match = output.match(/v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/);
  return match?.[1];
}

/** Compare two dotted versions numerically; missing parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string): number[] =>
    value.replace(/^v/, "").split("+")[0]!.split("-")[0]!.split(".").map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
  const left = parse(a);
  const right = parse(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function isVersionBelow(version: string, minimum: string): boolean {
  return compareVersions(version, minimum) < 0;
}

/** Tiny semaphore capping concurrent probes. */
export function createLimiter(concurrency: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  const acquire = async (): Promise<void> => {
    if (active < concurrency) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => queue.push(resolve));
    active += 1;
  };
  const release = (): void => {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  };
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

export interface VersionProbeResult {
  version?: string;
  error?: string;
}

/**
 * Sandboxed `--version` probe: isolated CODEX_HOME/XDG_CONFIG_HOME under a
 * temp dir, 5s timeout, 64KB buffer cap, hidden window, abortable.
 */
export async function probeVersion(
  binaryPath: string,
  config: AgentProbeConfig | undefined,
  options: ProbeOptions & { signal?: AbortSignal } = {},
): Promise<VersionProbeResult> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const sandbox = join(tmpdir(), `xacpx-agent-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    await mkdir(sandbox, { recursive: true });
  } catch {
    // Fall through: env vars still point at the intended sandbox.
  }
  const env: NodeJS.ProcessEnv = {
    ...envOf(options),
    CODEX_HOME: sandbox,
    XDG_CONFIG_HOME: sandbox,
    ...(config?.env ?? {}),
  };
  // argv[0] is the command itself (see resolve-agent-command); run the rest
  // plus --version through the resolved binary path.
  const args = config?.argv && config.argv.length > 1 ? [...config.argv.slice(1), "--version"] : ["--version"];
  try {
    return await new Promise<VersionProbeResult>((resolve) => {
      execFile(
      binaryPath,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 64 * 1024,
        windowsHide: true,
        shell: false,
        env,
        signal: options.signal,
      },
      (error, stdout, stderr) => {
        if (options.signal?.aborted) {
          resolve({ error: "probe aborted" });
          return;
        }
        const text = `${stdout ?? ""}\n${stderr ?? ""}`;
        const version = parseVersionOutput(text);
        if (version) {
          resolve({ version });
          return;
        }
        if (error) {
          const code = (error as NodeJS.ErrnoException).code;
          resolve({
            error: code === "ETIMEDOUT"
              ? `version probe timed out after ${timeoutMs}ms`
              : `version probe failed: ${error.message}`,
          });
          return;
        }
        resolve({ error: "could not parse a version from --version output" });
      },
      );
    });
  } catch (error) {
    // Windows refuses .cmd/.bat shims without a shell (EINVAL); report instead
    // of crashing the scan/doctor path.
    return { error: `version probe failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/**
 * Resolve the binary name a driver installs/runs: catalog binaryName wins,
 * then the configured command basename, then the driver id.
 */
export function binaryNameFor(driver: string, config: AgentConfig | AgentProbeConfig | undefined): string {
  const spec = getAgentPackageSpec(driver);
  if (spec?.binaryName) return spec.binaryName;
  const configured = config?.command?.trim() || config?.argv?.find((part) => part.trim().length > 0)?.trim();
  if (configured) {
    const base = configured.split(/[\\/]/).pop() ?? configured;
    return base.replace(/\.(exe|cmd|bat|ps1)$/i, "");
  }
  return driver;
}
