import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
 * retry time passes (or a different version appears). Spawning the helper
 * is only a handoff, never success: the helper writes its real outcome
 * (success/failure + failure count) to the runtime-dir result file, and
 * this service folds that file into the ledger — on startup and on every
 * evaluate() — so a helper that exits 1 backs off instead of looping.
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
} from "@ganglion/xacpx-relay-protocol/auto-update";

/** Poll cadence of the daemon loop. */
export const AUTO_UPDATE_POLL_INTERVAL_MS = 30_000;

/** Delay before a backed-off target may be retried (1 hour). */
export const AUTO_UPDATE_BACKOFF_DELAY_MS = 60 * 60 * 1000;

/**
 * Latest-version probe cadence (1 hour), mirroring the relay hub's
 * `AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS`. The 30s poll re-evaluates
 * policy against the cache; a background round spawns `npm view` at
 * most once per window — and never while disabled or unsupported.
 */
export const AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS = 60 * 60 * 1000;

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
  /** State file (runtime dir) the helper writes its outcome to. */
  resultFile: string;
  /** Consecutive failures already recorded for this target (ledger bump). */
  priorFailureCount: number;
}

/** Outcome state file written by the detached helper (runtime dir). */
export interface AutoUpdateResultFile {
  targetVersion: string;
  currentVersion: string;
  status: "succeeded" | "failed";
  failureCount: number;
  nextRetryAtMs: number | null;
  updatedAtMs: number;
}

/** Default runtime-dir result file name. */
export const AUTO_UPDATE_RESULT_FILE = "auto-update-result.json";

/**
 * Read and validate the helper outcome file. Returns null when missing or
 * malformed — a missing result is never treated as success.
 */
export function readAutoUpdateResultFile(path: string): AutoUpdateResultFile | null {
  try {
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<AutoUpdateResultFile>;
    if (typeof parsed.targetVersion !== "string" || !parsed.targetVersion) return null;
    if (parsed.status !== "succeeded" && parsed.status !== "failed") return null;
    return {
      targetVersion: parsed.targetVersion,
      currentVersion: typeof parsed.currentVersion === "string" ? parsed.currentVersion : "",
      status: parsed.status,
      failureCount: typeof parsed.failureCount === "number" && Number.isFinite(parsed.failureCount) ? parsed.failureCount : 0,
      nextRetryAtMs: typeof parsed.nextRetryAtMs === "number" && Number.isFinite(parsed.nextRetryAtMs) ? parsed.nextRetryAtMs : null,
      updatedAtMs: typeof parsed.updatedAtMs === "number" && Number.isFinite(parsed.updatedAtMs) ? parsed.updatedAtMs : 0,
    };
  } catch {
    return null;
  }
}

/** Resolve the default result file under `<stateDir>/runtime/`. */
export function autoUpdateResultFilePath(stateDir: string): string {
  return join(stateDir, "runtime", AUTO_UPDATE_RESULT_FILE);
}

export interface AutoUpdateServiceDeps {
  /** Load the live config each round (hot update takes effect next round). */
  loadConfig: () => Promise<AppConfig>;
  /** Public read-only runtime activity snapshot; may throw -> unknown/busy. */
  activitySnapshot: () => { busy: boolean };
  /** Version probe; injectable so tests never touch the network. */
  fetchLatestVersion?: (packageName: string) => Promise<string | null>;
  /**
   * Minimum interval between background `fetchLatestVersion` probes
   * (default {@link AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS}). Injectable
   * so tests can drive the cache window deterministically.
   */
  versionCheckIntervalMs?: number;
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
  /**
   * Helper outcome file (runtime dir). When set, the service reconciles it
   * into the failure ledger at startup and whenever loadFailures runs, and
   * passes it to the default applier. Inject `readResultFile` in tests to
   * simulate a helper that exited 1 without touching the filesystem.
   */
  resultFile?: string;
  readResultFile?: (path: string) => AutoUpdateResultFile | null;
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
  /** Stamp of the last helper result file already folded into the ledger. */
  private reconciledResultAtMs: number | null = null;
  private readonly resultFilePath: string | undefined;
  private readonly readResultFile: (path: string) => AutoUpdateResultFile | null;
  /** Last moment the runtime was observed busy (quiet-period anchor). */
  private lastBusyAtMs: number | null = null;
  private applying = false;
  /** Latest version from the last gated probe; null until one runs (or a probe failed/offline). */
  private latestVersionCache: string | null = null;
  /** When the cached latest version was probed (deps.now clock); drives the probe cadence. Set for null results too, so an offline daemon does not re-spawn `npm view` every 30s round. */
  private latestVersionFetchedAtMs: number | null = null;
  private latestFetchInFlight: Promise<string | null> | null = null;
  private readonly versionCheckIntervalMs: number;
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
    this.versionCheckIntervalMs = typeof deps.versionCheckIntervalMs === "number" && Number.isFinite(deps.versionCheckIntervalMs) && deps.versionCheckIntervalMs >= 0
      ? deps.versionCheckIntervalMs
      : AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS;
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
    this.resultFilePath = deps.resultFile;
    this.readResultFile = deps.readResultFile
      ?? ((path: string) => readAutoUpdateResultFile(path));
  }

  private readonly loadFailures?: AutoUpdateServiceDeps["loadFailures"];
  private readonly saveFailures?: AutoUpdateServiceDeps["saveFailures"];

  getRuntimeKind(): UpdateRuntimeKind {
    return this.runtime;
  }

  /**
   * Pure evaluation of the current inputs (also drives the RPC `get`).
   * Never calls applyUpdate; `evaluate()` is the only gate that may.
   * The version probe is gated and cached (see
   * {@link fetchLatestVersionGated}): disabled or non-`supported`
   * rounds never spawn `npm view`, and enabled rounds probe at most
   * once per {@link AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS} window —
   * the RPC read path therefore does not spawn a process per read
   * either, and may serve the last cached latest version.
   */
  async evaluate(): Promise<AutoUpdateRoundResult> {
    const nowMs = this.deps.now();
    await this.ensureFailuresLoaded();
    await this.reconcileResultFile();
    const config = await this.deps.loadConfig();
    const autoUpdate = config.autoUpdate;
    const latestVersion = await this.fetchLatestVersionGated(config);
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
        resultFile: this.resultFilePath ?? autoUpdateResultFilePath(this.cwd),
        priorFailureCount: this.failures?.version === targetVersion ? this.failures.count : 0,
      });
      // Spawn/handoff only — NOT success. The helper writes its real outcome
      // to the result file; the next evaluate() (usually in the relaunched
      // daemon) folds it into the ledger via reconcileResultFile(). A
      // throwing injected applier is a local failure and is ledgered here.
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

  /**
   * Refresh the cached latest version from the network, gated exactly
   * like a poll round: disabled or non-`supported` states skip the
   * probe entirely (zero spawn) and return the cached value. Public
   * for parity with the relay hub service; the poll loop reaches the
   * same gate through {@link evaluate}.
   */
  async refreshLatestVersion(): Promise<string | null> {
    return await this.fetchLatestVersionGated(await this.deps.loadConfig());
  }

  /**
   * The only network probe in this service. Mirrors the relay hub:
   * when auto-update is disabled or the runtime is not `"supported"`
   * (dev/unsupported), return the cache without spawning anything;
   * otherwise probe at most once per `versionCheckIntervalMs` window
   * (a `null` offline/failed result is throttled the same way, so a
   * 30s poll never blindly re-runs `npm view` every round), with
   * concurrent callers sharing one in-flight probe.
   */
  private async fetchLatestVersionGated(config: AppConfig): Promise<string | null> {
    if (!autoUpdateEnabled(config) || this.runtime !== "supported") {
      return this.latestVersionCache;
    }
    const nowMs = this.deps.now();
    if (this.latestVersionFetchedAtMs !== null
      && nowMs - this.latestVersionFetchedAtMs < this.versionCheckIntervalMs) {
      return this.latestVersionCache;
    }
    if (this.latestFetchInFlight) return this.latestFetchInFlight;
    this.latestFetchInFlight = (async () => {
      const latest = await this.safeFetchLatest();
      this.latestVersionCache = latest;
      this.latestVersionFetchedAtMs = this.deps.now();
      return latest;
    })();
    try {
      return await this.latestFetchInFlight;
    } finally {
      this.latestFetchInFlight = null;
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

  /**
   * Fold the helper outcome file into the failure ledger. Runs on startup
   * (first evaluate) and whenever a newer result appears. A `failed`
   * result bumps the per-version count (honouring the helper's own count
   * when it already includes this attempt) and arms backoff at the
   * threshold; a `succeeded` result clears the ledger for that version.
   * Each distinct result file write is applied exactly once.
   */
  private async reconcileResultFile(): Promise<void> {
    if (!this.resultFilePath) return;
    let result: AutoUpdateResultFile | null;
    try {
      result = this.readResultFile(this.resultFilePath);
    } catch {
      return;
    }
    if (!result) return;
    if (this.reconciledResultAtMs !== null && result.updatedAtMs <= this.reconciledResultAtMs) return;
    this.reconciledResultAtMs = result.updatedAtMs;
    if (result.status === "succeeded") {
      if (this.failures?.version === result.targetVersion) {
        this.failures = null;
        await this.persistFailures();
      }
      return;
    }
    const existing = this.failures?.version === result.targetVersion ? this.failures.count : 0;
    const count = Math.max(existing, result.failureCount);
    const nextRetryAtMs = count >= AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD
      ? (result.nextRetryAtMs ?? this.deps.now() + AUTO_UPDATE_BACKOFF_DELAY_MS)
      : (result.nextRetryAtMs ?? null);
    this.failures = { version: result.targetVersion, count, nextRetryAtMs };
    await this.persistFailures();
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

  // recordSuccess is retained for the local-throw path symmetry; the
  // helper-outcome path clears the ledger via reconcileResultFile().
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
 * relaunch. Spawn success is only a handoff — it is NOT install success.
 * The helper writes its real outcome to `input.resultFile`; the (possibly
 * relaunched) daemon folds that file into its failure ledger. Throws only
 * when the helper itself cannot be started.
 */
/**
 * The exact JSON payload handed to the detached helper. Exported so tests
 * run the helper against the real production payload (including
 * `currentVersion` for rollback) instead of a hand-built imitation.
 */
export function buildHelperPayload(input: AutoUpdateApplyInput): {
  packageName: string;
  targetVersion: string;
  currentVersion: string;
  daemonPid: number;
  cliEntryPath: string;
  execPath: string;
  cwd: string;
  resultFile: string;
  priorFailureCount: number;
} {
  return {
    packageName: input.packageName,
    targetVersion: input.targetVersion,
    currentVersion: input.currentVersion,
    daemonPid: input.daemonPid,
    cliEntryPath: input.cliEntryPath,
    execPath: input.execPath,
    cwd: input.cwd,
    resultFile: input.resultFile,
    priorFailureCount: input.priorFailureCount,
  };
}

export async function defaultApplyUpdate(input: AutoUpdateApplyInput): Promise<void> {
  const helperEntry = cliEntrySiblingHelperPath(input.cliEntryPath);
  const child = spawn(input.execPath, [helperEntry, JSON.stringify(buildHelperPayload(input))], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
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
