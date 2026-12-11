import { spawn } from "node:child_process";

/**
 * Idle auto-update service (Wave 29 phase 2).
 *
 * Every ~30s the daemon assembles one `AutoUpdateBlockInput` (config,
 * runtime classification captured once at the process boundary, latest
 * version probe, runtime activity snapshot, failure ledger) and asks the
 * phase-1 policy. Only a `null` block reason invokes the injected
 * `applyUpdate`. The default applier never installs anything itself: it
 * spawns a detached helper (`auto-update-helper`) that stops the old daemon,
 * installs the target version with npm/bun, then launches the new process —
 * on Windows the running daemon must never overwrite its own files.
 *
 * Failure ledger: per target version, `{ count, nextRetryAtMs }`. After
 * `AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD` failures for the same version the
 * policy returns `backoff` and `applyUpdate` is not called again until the
 * retry time passes (or a different version appears).
 */

import type { AppConfig } from "../config/types.js";
import { autoUpdateEnabled, autoUpdateQuietPeriodSeconds } from "../config/types.js";
import { getLatestNpmVersion } from "../cli-update.js";
import { readVersion } from "../version.js";
import {
  classifyUpdateRuntime,
  getAutoUpdateBlockReason,
  parseAutoUpdateWindow,
  AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD,
  type AutoUpdateBlockReason,
  type UpdateRuntimeKind,
} from "./auto-update-policy.js";

/** Poll cadence of the daemon loop. */
export const AUTO_UPDATE_POLL_INTERVAL_MS = 30_000;

/** Delay before a backed-off target may be retried (1 hour). */
export const AUTO_UPDATE_BACKOFF_DELAY_MS = 60 * 60 * 1000;

export interface AutoUpdateFailureRecord {
  version: string;
  count: number;
  nextRetryAtMs: number | null;
}

export interface AutoUpdateApplyInput {
  packageName: string;
  currentVersion: string;
  targetVersion: string;
  /** Pid of the running daemon the helper must stop first. */
  daemonPid: number;
  /** Resolved CLI entry the helper relaunches after install. */
  cliEntryPath: string;
  /** Node executable the helper uses to relaunch. */
  execPath: string;
  /** Working directory for the relaunched daemon. */
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface AutoUpdateServiceDeps {
  /** Load the live config each round (hot update takes effect next round). */
  loadConfig: () => Promise<AppConfig>;
  /** Public read-only runtime activity snapshot; may throw -> unknown/busy. */
  activitySnapshot: () => { busy: boolean };
  /** Version probe; injectable so tests never touch the network. */
  fetchLatestVersion?: (packageName: string) => Promise<string | null>;
  /** Current installed version; defaults to the package version. */
  readCurrentVersion?: () => string;
  packageName?: string;
  /**
   * The only path that touches the system. Defaults to the detached helper.
   * Tests inject a fake that records calls and never installs or stops the
   * local daemon.
   */
  applyUpdate?: (input: AutoUpdateApplyInput) => Promise<void>;
  /** Clock; injectable for deterministic quiet/backoff math in tests. */
  now?: () => number;
  /** Process boundary inputs for runtime classification, captured once. */
  classifyInput?: { entryPath?: string | null; daemonRun?: boolean; supervised?: boolean };
  /** Resolved at construction for the default applier. */
  cliEntryPath?: string;
  execPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  daemonPid?: number;
  /** Ledger persistence; defaults to in-memory for this process lifetime. */
  loadFailures?: () => Promise<AutoUpdateFailureRecord | null>;
  saveFailures?: (record: AutoUpdateFailureRecord | null) => Promise<void>;
}

export interface AutoUpdateRoundResult {
  blockReason: AutoUpdateBlockReason | null;
  latestVersion: string | null;
  runtime: UpdateRuntimeKind;
  /** True when this round handed off to applyUpdate. */
  applied: boolean;
}

export class AutoUpdateService {
  private readonly deps: Required<Pick<AutoUpdateServiceDeps, "loadConfig" | "activitySnapshot" | "fetchLatestVersion" | "readCurrentVersion" | "applyUpdate" | "now">>;
  private readonly packageName: string;
  private readonly runtime: UpdateRuntimeKind;
  private readonly cliEntryPath: string;
  private readonly execPath: string;
  private readonly cwd: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly daemonPid: number;
  private failures: AutoUpdateFailureRecord | null = null;
  private failuresLoaded = false;
  /** Last moment the runtime was observed busy (quiet-period anchor). */
  private lastBusyAtMs: number | null = null;
  private applying = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private roundInFlight = false;

  constructor(deps: AutoUpdateServiceDeps) {
    this.deps = {
      loadConfig: deps.loadConfig,
      activitySnapshot: deps.activitySnapshot,
      fetchLatestVersion: deps.fetchLatestVersion ?? ((name) => getLatestNpmVersion(name)),
      readCurrentVersion: deps.readCurrentVersion ?? (() => readVersion()),
      applyUpdate: deps.applyUpdate ?? ((input) => defaultApplyUpdate(input)),
      now: deps.now ?? (() => Date.now()),
    };
    this.packageName = deps.packageName ?? "@ganglion/xacpx";
    // Classify once at the process boundary: entry path, daemon marker and
    // supervisor presence never change for this process's lifetime.
    this.runtime = classifyUpdateRuntime({
      entryPath: deps.classifyInput?.entryPath ?? process.argv[1],
      daemonRun: deps.classifyInput?.daemonRun ?? (process.env.XACPX_DAEMON_RUN === "1"),
      supervised: deps.classifyInput?.supervised ?? isSupervisedEnv(process.env),
    });
    this.cliEntryPath = deps.cliEntryPath ?? process.argv[1] ?? "";
    this.execPath = deps.execPath ?? process.execPath;
    this.cwd = deps.cwd ?? process.cwd();
    this.env = deps.env ?? process.env;
    this.daemonPid = deps.daemonPid ?? process.pid;
    this.loadFailures = deps.loadFailures;
    this.saveFailures = deps.saveFailures;
  }

  private readonly loadFailures?: AutoUpdateServiceDeps["loadFailures"];
  private readonly saveFailures?: AutoUpdateServiceDeps["saveFailures"];

  getRuntimeKind(): UpdateRuntimeKind {
    return this.runtime;
  }

  /**
   * Pure evaluation of the current inputs (also drives the RPC `get`).
   * Never calls applyUpdate; `evaluate()` is the only gate that may.
   */
  async evaluate(): Promise<AutoUpdateRoundResult> {
    const nowMs = this.deps.now();
    await this.ensureFailuresLoaded();
    const config = await this.deps.loadConfig();
    const autoUpdate = config.autoUpdate;
    const latestVersion = await this.safeFetchLatest();
    let busy: boolean | "unknown" = false;
    let busyProbeFailed = false;
    try {
      const snapshot = this.deps.activitySnapshot();
      busy = snapshot?.busy === true;
      if (busy) this.lastBusyAtMs = nowMs;
    } catch {
      // Fail closed: an unreadable snapshot blocks exactly like busy.
      busy = "unknown";
      busyProbeFailed = true;
      this.lastBusyAtMs = nowMs;
    }
    const blockReason = getAutoUpdateBlockReason({
      enabled: autoUpdateEnabled(config),
      runtime: this.runtime,
      currentVersion: this.deps.readCurrentVersion(),
      latestVersion,
      applying: this.applying,
      autoUpdateWindow: parseAutoUpdateWindow(autoUpdate?.window ?? null),
      nowMs,
      busy,
      busyProbeFailed,
      lastBusyAtMs: this.lastBusyAtMs,
      quietPeriodSeconds: autoUpdateQuietPeriodSeconds(config),
      targetVersion: latestVersion,
      failureVersion: this.failures?.version ?? null,
      failureCount: this.failures?.count ?? 0,
      nextRetryAtMs: this.failures?.nextRetryAtMs ?? null,
    });
    return { blockReason, latestVersion, runtime: this.runtime, applied: false };
  }

  /** One polling round: evaluate, and only on `null` hand off to applyUpdate. */
  async runRound(): Promise<AutoUpdateRoundResult> {
    const evaluation = await this.evaluate();
    if (evaluation.blockReason !== null) return evaluation;
    const targetVersion = evaluation.latestVersion;
    if (!targetVersion) return evaluation;
    this.applying = true;
    try {
      await this.deps.applyUpdate({
        packageName: this.packageName,
        currentVersion: this.deps.readCurrentVersion(),
        targetVersion,
        daemonPid: this.daemonPid,
        cliEntryPath: this.cliEntryPath,
        execPath: this.execPath,
        cwd: this.cwd,
        env: this.env,
      });
      // Success: the helper relaunches a new daemon; clear the ledger so the
      // new process starts clean (it will load whatever was persisted).
      await this.recordSuccess();
      return { ...evaluation, applied: true };
    } catch {
      await this.recordFailure(targetVersion);
      return evaluation;
    } finally {
      this.applying = false;
    }
  }

  /** Start the 30s poll loop. Returns a stop function (also via dispose()). */
  start(intervalMs: number = AUTO_UPDATE_POLL_INTERVAL_MS): () => void {
    if (this.timer) return () => this.dispose();
    this.timer = setInterval(() => {
      if (this.roundInFlight) return;
      this.roundInFlight = true;
      void this.runRound()
        .catch(() => {})
        .finally(() => { this.roundInFlight = false; });
    }, intervalMs);
    this.timer.unref?.();
    return () => this.dispose();
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async safeFetchLatest(): Promise<string | null> {
    try {
      return await this.deps.fetchLatestVersion(this.packageName);
    } catch {
      return null;
    }
  }

  private async ensureFailuresLoaded(): Promise<void> {
    if (this.failuresLoaded) return;
    this.failuresLoaded = true;
    if (!this.loadFailures) return;
    try {
      this.failures = await this.loadFailures();
    } catch {
      this.failures = null;
    }
  }

  private async recordFailure(version: string): Promise<void> {
    const nowMs = this.deps.now();
    const count = this.failures?.version === version ? this.failures.count + 1 : 1;
    const nextRetryAtMs = count >= AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD
      ? nowMs + AUTO_UPDATE_BACKOFF_DELAY_MS
      : null;
    this.failures = { version, count, nextRetryAtMs };
    await this.persistFailures();
  }

  private async recordSuccess(): Promise<void> {
    this.failures = null;
    await this.persistFailures();
  }

  private async persistFailures(): Promise<void> {
    if (!this.saveFailures) return;
    try {
      await this.saveFailures(this.failures ? { ...this.failures } : null);
    } catch {
      // Persistence is best-effort; the in-memory ledger still backs off.
    }
  }
}

/** Supervisor presence from environment (systemd / pm2 / launchd markers). */
export function isSupervisedEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.INVOCATION_ID // systemd
    || env.PM2_HOME
    || env.PM2_USAGE_PORT
    || env.LAUNCHD_LABEL,
  );
}

/**
 * Default applier: spawn the detached helper and let it own stop → install →
 * relaunch. Resolves once the helper is spawned; the helper's outcome is
 * observed through the failure ledger on the next daemon (or not at all when
 * relaunch succeeds). Throws only when the helper itself cannot be started.
 */
export async function defaultApplyUpdate(input: AutoUpdateApplyInput): Promise<void> {
  const helperEntry = cliEntrySiblingHelperPath(input.cliEntryPath);
  const child = spawn(input.execPath, [helperEntry, JSON.stringify({
    packageName: input.packageName,
    targetVersion: input.targetVersion,
    daemonPid: input.daemonPid,
    cliEntryPath: input.cliEntryPath,
    execPath: input.execPath,
    cwd: input.cwd,
  })], {
    detached: true,
    stdio: "ignore",
    cwd: input.cwd,
    env: input.env,
  });
  child.unref();
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
}

function cliEntrySiblingHelperPath(cliEntryPath: string): string {
  // dist/cli.js -> dist/updater/auto-update-helper.js (the build keeps the
  // src/updater/ layout); src/cli.ts -> src/updater/auto-update-helper.ts
  // (the latter only matters in dev, where the policy already blocks).
  if (/[/\\]cli\.[cm]?js$/.test(cliEntryPath)) {
    return cliEntryPath.replace(/cli\.[cm]?js$/, "updater/auto-update-helper.js");
  }
  return cliEntryPath.replace(/cli\.ts$/, "updater/auto-update-helper.ts");
}
