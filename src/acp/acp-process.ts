import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

import { resolveSpawnCommand, type SpawnCommandSpec } from "../process/spawn-command";
import {
  probeWindowsProcessIdentity,
  terminateWindowsProcessTree,
  type TerminateProcessTreeResult,
} from "../process/windows-process-tree";

export type AcpProcessLaunchScope =
  | Readonly<{ kind: "client" }>
  | Readonly<{ kind: "runtime-session"; sessionKey: string }>
  | Readonly<{ kind: "runtime-probe"; agent: string }>;

export interface AcpProcessLaunch {
  readonly launchId: string;
  readonly scope: AcpProcessLaunchScope;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

export interface AcpProcessStarted extends AcpProcessLaunch {
  readonly pid: number;
  readonly startedAt: string;
}

export interface AcpProcessSpawnFailure extends AcpProcessLaunch {
  readonly error: unknown;
  readonly failedAt: string;
}

export interface AcpProcessExit extends AcpProcessStarted {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly exitedAt: string;
}

/** Structural mirror of acpx's processLifecycle option; this module has no acpx dependency. */
export interface AcpProcessLifecycle {
  onBeforeSpawn?: (launch: AcpProcessLaunch) => Promise<void> | void;
  onSpawned?: (process: AcpProcessStarted) => Promise<void> | void;
  onSpawnFailed?: (failure: AcpProcessSpawnFailure) => Promise<void> | void;
  onExit?: (exit: AcpProcessExit) => Promise<void> | void;
}

export interface AcpProcess {
  readonly child: ChildProcessWithoutNullStreams;
  readonly launch: AcpProcessLaunch;
  readonly started: AcpProcessStarted;
  /** Tail of stderr, bounded by maxStderrBytes. */
  getStderr(): string;
  /** Single-line diagnostic excerpt of stderr. */
  stderrSummary(): string;
  /** Resolves after the exit and its best-effort lifecycle observation finish. */
  waitForExit(): Promise<AcpProcessExit>;
  kill(signal?: NodeJS.Signals): boolean;
  /** Handle-bound Windows tree / POSIX process-group cleanup. */
  terminateTree(signal?: NodeJS.Signals): Promise<TerminateProcessTreeResult | null>;
}

export interface AcpProcessOptions {
  command: string;
  args: string[];
  cwd: string;
  /** Overlay applied after inherited allow/block filtering. */
  agentProcessEnv?: Record<string, string>;
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  processLifecycle?: AcpProcessLifecycle;
  processLaunchScope?: AcpProcessLaunchScope;
  /** Test seam; production uses randomUUID(). */
  launchId?: string;
  /** Defaults to 64 KiB. Zero disables retention. */
  maxStderrBytes?: number;
  /** Defaults to 8192 characters. */
  maxStderrSummaryChars?: number;
}

export type AgentSpawnErrorKind = "not-found" | "permission-denied" | "invalid" | "unknown";

/** Spawn failures retain the OS cause and the actual (possibly shell-wrapped) launch. */
export class AgentSpawnError extends Error {
  readonly kind: AgentSpawnErrorKind;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly code?: string;
  readonly syscall?: string;

  constructor(launch: AcpProcessLaunch, cause: unknown) {
    const details = cause as { code?: unknown; syscall?: unknown; message?: unknown } | null;
    const code = typeof details?.code === "string" ? details.code : undefined;
    const kind: AgentSpawnErrorKind = code === "ENOENT"
      ? "not-found"
      : code === "EACCES" || code === "EPERM"
        ? "permission-denied"
        : code === "EINVAL" || code === "ENOEXEC" || code === "UNKNOWN"
          ? "invalid"
          : "unknown";
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`Failed to spawn ACP agent "${launch.command}" in "${launch.cwd}" (${kind}${code ? `, ${code}` : ""}): ${reason}`, { cause });
    this.name = "AgentSpawnError";
    this.kind = kind;
    this.command = launch.command;
    this.args = [...launch.args];
    this.cwd = launch.cwd;
    this.code = code;
    this.syscall = typeof details?.syscall === "string" ? details.syscall : undefined;
  }
}

const DEFAULT_MAX_STDERR_BYTES = 64 * 1024;
const DEFAULT_STDERR_SUMMARY_CHARS = 8192;
const AUTH_GRANT_PREFIX = "ACPX_AUTH_";
const POSIX_ESSENTIAL_NAMES = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ", "TMPDIR", "TMP", "TEMP",
];
const WINDOWS_ESSENTIAL_NAMES = [
  "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE",
  "HOMEPATH", "USERNAME", "USERDOMAIN", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
  "ALLUSERSPROFILE", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES",
  "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432",
];

function envNameKey(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? name.toUpperCase() : name;
}

function assertEnvName(name: string, option: string): void {
  if (!name || name.includes("=") || name.includes("\0")) {
    throw new Error(`Invalid ${option}: expected non-empty environment names without NUL or '='`);
  }
}

function validateEnvNames(option: string, names: readonly string[] | undefined): void {
  if (names === undefined) return;
  if (!Array.isArray(names)) throw new Error(`Invalid ${option}: expected an array of environment names`);
  for (const name of names) {
    if (typeof name !== "string") throw new Error(`Invalid ${option}: expected an array of environment names`);
    assertEnvName(name, option);
  }
}

/** Build the child environment without mutating the parent or persisting secrets. */
export function buildAgentProcessEnv(options: {
  parentEnv?: NodeJS.ProcessEnv;
  agentProcessEnv?: Record<string, string>;
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  platform?: NodeJS.Platform;
} = {}): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const allow = options.agentProcessEnvAllow;
  const block = options.agentProcessEnvBlock ?? [];
  validateEnvNames("agentProcessEnvAllow", allow);
  validateEnvNames("agentProcessEnvBlock", block);
  for (const [key, value] of Object.entries(options.agentProcessEnv ?? {})) {
    assertEnvName(key, "agentProcessEnv");
    if (typeof value !== "string" || value.includes("\0")) {
      throw new Error("Invalid agentProcessEnv: environment values must be strings without NUL");
    }
  }

  const blocked = new Set(block.map((name) => envNameKey(name, platform)));
  const allowed = allow === undefined
    ? undefined
    : new Set([
      ...POSIX_ESSENTIAL_NAMES,
      ...(platform === "win32" ? WINDOWS_ESSENTIAL_NAMES : []),
      ...allow,
    ].map((name) => envNameKey(name, platform)));
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(options.parentEnv ?? process.env)) {
    if (value === undefined) continue;
    const key = envNameKey(name, platform);
    // Auth grants are upstream-protected and intentionally bypass the blocklist.
    if (key.startsWith(AUTH_GRANT_PREFIX)) {
      env[name] = value;
    } else if (!blocked.has(key) && (!allowed || allowed.has(key) || key.startsWith("LC_") || key.startsWith("XDG_"))) {
      env[name] = value;
    }
  }
  for (const [name, value] of Object.entries(options.agentProcessEnv ?? {})) {
    const key = envNameKey(name, platform);
    for (const existing of Object.keys(env)) {
      if (envNameKey(existing, platform) === key) delete env[existing];
    }
    env[name] = value;
  }
  return env;
}

export interface AgentSpawnCommand {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export interface BuildAgentSpawnCommandOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  exists?: (candidate: string) => boolean;
}

function readWindowsEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const matched = Object.keys(env).find((name) => name.toUpperCase() === key);
  return matched ? env[matched] : undefined;
}

function resolveWindowsCommand(
  command: string,
  env: NodeJS.ProcessEnv,
  cwd: string | undefined,
  exists: (candidate: string) => boolean,
): string | undefined {
  const extensions = (readWindowsEnvValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .split(";").map((value) => value.trim()).filter(Boolean);
  const candidates = path.win32.extname(command).length > 0
    ? [command]
    : extensions.map((extension) => `${command}${extension}`);
  const absolute = (value: string): string => cwd && !path.win32.isAbsolute(value)
    ? path.win32.resolve(cwd, value)
    : value;
  if (/[\\/]/u.test(command) || path.win32.isAbsolute(command)) {
    return candidates.map(absolute).find(exists);
  }
  for (const directory of (readWindowsEnvValue(env, "PATH") ?? "").split(";")) {
    const trimmed = directory.trim();
    if (!trimmed) continue;
    const found = candidates
      .map((candidate) => path.win32.join(trimmed, candidate))
      .map((candidate) => cwd && !path.win32.isAbsolute(candidate) ? path.win32.resolve(cwd, candidate) : candidate)
      .find(exists);
    if (found) return found;
  }
  return undefined;
}

const CMD_META_CHAR_RE = /([()\][%!^"`<>&|;, *?])/gu;
const CMD_SHIM_RE = /node_modules[\\/].bin[\\/][^\\/]+\.cmd$/iu;

function escapeCmdCommand(value: string): string {
  return value.replace(CMD_META_CHAR_RE, "^$1");
}

function escapeCmdArgument(value: string, doubleEscapeMeta: boolean): string {
  const escaped = `"${value.replace(/(\\*)"/gu, "$1$1\\\"").replace(/(\\+)$/u, "$1$1")}"`
    .replace(CMD_META_CHAR_RE, "^$1");
  return doubleEscapeMeta ? escaped.replace(CMD_META_CHAR_RE, "^$1") : escaped;
}

/**
 * Resolve JS entrypoints through the shared spawn helper, then adapt Windows
 * .cmd/.bat shims to an explicit cmd.exe launch with verbatim arguments.
 */
export function buildAgentSpawnCommand(
  command: string,
  args: readonly string[],
  options: BuildAgentSpawnCommandOptions = {},
): AgentSpawnCommand {
  const spec: SpawnCommandSpec = resolveSpawnCommand(command, [...args]);
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform !== "win32") return { ...spec };

  const resolved = resolveWindowsCommand(spec.command, env, options.cwd, options.exists ?? existsSync) ?? spec.command;
  const extension = path.win32.extname(resolved).toLowerCase();
  if (extension !== ".cmd" && extension !== ".bat") return { ...spec };

  const normalized = path.win32.normalize(resolved);
  const shellCommand = [
    escapeCmdCommand(normalized),
    ...spec.args.map((arg) => escapeCmdArgument(arg, CMD_SHIM_RE.test(normalized))),
  ].join(" ");
  return {
    command: readWindowsEnvValue(env, "COMSPEC") ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${shellCommand}"`],
    windowsVerbatimArguments: true,
  };
}

function notifyObservation<T>(
  handler: ((event: T) => Promise<void> | void) | undefined,
  event: T,
): Promise<void> {
  if (!handler) return Promise.resolve();
  try {
    return Promise.resolve(handler(event)).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

async function terminateChildTree(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals = "SIGTERM",
): Promise<TerminateProcessTreeResult | null> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return null;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    return null;
  }

  const identity = await probeWindowsProcessIdentity(child.pid);
  if (identity.status !== "found") {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 250);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode !== null || child.signalCode !== null) return null;
    throw new Error(`cannot verify ACP process ${child.pid} before tree cleanup`);
  }
  const result = await terminateWindowsProcessTree({
    pid: child.pid,
    creationDate: identity.identity.creationDate,
    commandLine: identity.identity.commandLine,
    executablePath: identity.identity.executablePath,
  });
  if (result.rootOutcome !== "killed" && result.rootOutcome !== "already-exited") {
    if (result.rootOutcome === "query-failed") {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      if (child.exitCode !== null || child.signalCode !== null) return result;
    }
    throw new Error(`ACP process tree cleanup was not confirmed: ${result.rootOutcome}`);
  }
  return result;
}

/** Spawn one ACP root process with lifecycle admission and bounded diagnostics. */
export async function spawnAcpProcess(options: AcpProcessOptions): Promise<AcpProcess> {
  const cwd = path.resolve(options.cwd);
  const env = buildAgentProcessEnv(options);
  const spawnCommand = buildAgentSpawnCommand(options.command, options.args, { env, cwd });
  const launch: AcpProcessLaunch = Object.freeze({
    launchId: options.launchId ?? randomUUID(),
    scope: options.processLaunchScope ?? { kind: "client" as const },
    command: spawnCommand.command,
    args: Object.freeze([...spawnCommand.args]),
    cwd,
  });
  await options.processLifecycle?.onBeforeSpawn?.(launch);

  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(launch.command, [...launch.args], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: spawnCommand.windowsVerbatimArguments,
      detached: process.platform !== "win32",
    });
  } catch (cause) {
    const error = new AgentSpawnError(launch, cause);
    await notifyObservation(options.processLifecycle?.onSpawnFailed, {
      ...launch,
      error,
      failedAt: new Date().toISOString(),
    });
    throw error;
  }

  const maxStderrBytes = Math.max(0, Math.floor(options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES));
  let stderrTail = Buffer.alloc(0);
  const collectStderr = (chunk: Buffer | string): void => {
    if (maxStderrBytes === 0) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    stderrTail = Buffer.concat([stderrTail, bytes]).subarray(-maxStderrBytes);
  };
  child.stderr.on("data", collectStderr);

  const spawned = Promise.withResolvers<void>();
  let spawnSettled = false;
  const onSpawnError = (cause: unknown): void => {
    if (spawnSettled) return;
    spawnSettled = true;
    child.off("spawn", onSpawn);
    spawned.reject(cause);
  };
  const onSpawn = (): void => {
    if (spawnSettled) return;
    spawnSettled = true;
    child.off("error", onSpawnError);
    // Later error events must still be consumed; process exit remains authoritative.
    child.on("error", () => {});
    spawned.resolve();
  };
  child.once("error", onSpawnError);
  child.once("spawn", onSpawn);
  try {
    await spawned.promise;
  } catch (cause) {
    const error = new AgentSpawnError(launch, cause);
    await notifyObservation(options.processLifecycle?.onSpawnFailed, {
      ...launch,
      error,
      failedAt: new Date().toISOString(),
    });
    throw error;
  }

  if (!child.stdin || !child.stdout || !child.stderr || child.pid === undefined) {
    const error = new AgentSpawnError(launch, new Error("ACP agent must expose piped stdio and a PID"));
    await notifyObservation(options.processLifecycle?.onSpawnFailed, {
      ...launch,
      error,
      failedAt: new Date().toISOString(),
    });
    await terminateChildTree(child, "SIGKILL");
    throw error;
  }

  const started: AcpProcessStarted = Object.freeze({
    ...launch,
    pid: child.pid,
    startedAt: new Date().toISOString(),
  });
  const exited = Promise.withResolvers<AcpProcessExit>();
  const admission = Promise.withResolvers<void>();
  let exitNotification: Promise<void> = Promise.resolve();
  let exitEvent: AcpProcessExit | undefined;
  const recordExit = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
    if (exitEvent) return;
    exitEvent = Object.freeze({
      ...started,
      exitCode,
      signal,
      exitedAt: new Date().toISOString(),
    });
    exited.resolve(exitEvent);
    exitNotification = admission.promise.then(() => notifyObservation(options.processLifecycle?.onExit, exitEvent!));
  };
  child.once("exit", recordExit);
  if (child.exitCode !== null || child.signalCode !== null) {
    recordExit(child.exitCode, child.signalCode);
  }

  try {
    await options.processLifecycle?.onSpawned?.(started);
  } catch (error) {
    await Promise.race([
      exited.promise,
      new Promise<void>((resolve) => setTimeout(resolve, 100)),
    ]);
    if (child.exitCode === null && child.signalCode === null) {
      await terminateChildTree(child, "SIGKILL");
      await exited.promise;
    }
    throw error;
  } finally {
    admission.resolve();
  }

  return {
    child,
    launch,
    started,
    getStderr(): string {
      return stderrTail.toString("utf8");
    },
    stderrSummary(): string {
      const max = Math.max(0, options.maxStderrSummaryChars ?? DEFAULT_STDERR_SUMMARY_CHARS);
      if (max === 0) return "";
      const text = stderrTail.toString("utf8").trim().replace(/\s+/gu, " ").trim();
      // The retained bytes are already the tail; keep the tail end so the
      // summary describes how the process died, not how it started.
      return text.slice(-max);
    },
    async waitForExit(): Promise<AcpProcessExit> {
      const event = await exited.promise;
      await exitNotification;
      return event;
    },
    kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
      void terminateChildTree(child, signal).catch(() => {});
      return true;
    },
    terminateTree(signal?: NodeJS.Signals): Promise<TerminateProcessTreeResult | null> {
      return terminateChildTree(child, signal);
    },
  };
}
