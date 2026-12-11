// Relay Hub idle auto-update (Wave 29 phase 3).
//
// Mirrors the daemon-side phase-2 service shape, adapted to the hub:
// ~30s poll assembling one AutoUpdateBlockInput (config from
// relay_settings, hub runtime classification, version probe, gateway /
// desktop activity counts, failure ledger), then
// `getAutoUpdateBlockReason`. Only `null` starts an install, and the
// install is split from the relaunch handoff so activity arriving
// DURING the install can still cancel the exit:
//
//   evaluate == null -> installUpdate(target) -> synchronous final
//   check with the LATEST config/activity -> handOffForRelaunch (SIGTERM, exit 0)
//
// The background refresh is the only network probe and it completes
// BEFORE any decision: evaluate/install/final-check never await npm,
// so no round spans a seconds-long network wait during which new
// work or an operator disable could arrive unseen.
//
// A busy/disabled/out-of-window re-check defers the handoff to a later
// round without counting an install failure; the installed target is
// remembered in memory (`pendingInstalled`) so the next quiet round
// hands off directly instead of reinstalling. The production applier
// replaces the package in place, then exits through the existing
// graceful shutdown path; the external supervisor (systemd
// Restart=always: relaunch on crash AND on the clean exit-0 handoff)
// relaunches it. The hub itself never relaunches —
// and must never exit without a supervisor.
//
// Hosting gate: only a process that explicitly declares a relauncher
// that restarts it on a clean exit 0 (the production `start` entry under
// systemd Restart=always) may auto-update. systemd/pm2 environment
// markers alone do not prove that contract (pm2's default form only
// autorestarts on abnormal exits), so they never qualify on their own.
// Docker containers, source/dev runs and plain foreground processes
// classify as unsupported/dev and never apply.
//
// Failure ledger lives in relay_settings next to the config; after
// AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD failures for the same target the
// policy returns `backoff` and no install is attempted again until the
// retry time (or a new version). Only install throws move the ledger —
// a deferred handoff (busy/config changed) is not an install failure,
// and after a successful install the relaunched process simply boots
// the new version (its first evaluate() sees current == latest).

import { existsSync } from "node:fs";

import {
  AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD,
  classifyUpdateRuntime,
  getAutoUpdateBlockReason,
  parseAutoUpdateWindow,
  type AutoUpdateBlockReason,
  type AutoUpdateBusyState,
  type AutoUpdateWindow,
  type UpdateRuntimeKind,
} from "@ganglion/xacpx-relay-protocol/auto-update";
import { getLatestNpmVersion, RELAY_PACKAGE_NAME, readRelayVersion } from "../version.js";
import { runInherit } from "../proc.js";
import {
  AUTO_UPDATE_CONFIG_KEY,
  AUTO_UPDATE_FAILURES_KEY,
  type RelaySettingsStore,
} from "../stores/relay-settings.js";

export const AUTO_UPDATE_POLL_INTERVAL_MS = 30_000;
export const AUTO_UPDATE_BACKOFF_DELAY_MS = 60 * 60 * 1000;
/** Latest-version probe cadence: same ~1h rhythm as version.ts's update checker. The 30s poll only re-evaluates idle/policy against the cache. */
export const AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface RelayAutoUpdateConfig {
  enabled: boolean;
  window: AutoUpdateWindow | null;
  quietPeriodSeconds: number;
}

export const DEFAULT_RELAY_AUTO_UPDATE_CONFIG: RelayAutoUpdateConfig = {
  enabled: false,
  window: null,
  quietPeriodSeconds: 300,
};

export interface RelayAutoUpdateFailureRecord {
  version: string;
  count: number;
  nextRetryAtMs: number | null;
}

export interface RelayAutoUpdateApplyInput {
  packageName: string;
  currentVersion: string;
  targetVersion: string;
  /** Prior consecutive failures for this target (ledger bump inputs). */
  priorFailureCount: number;
}

export interface RelayActivityCounts {
  pending: number;
  remoteLeases: number;
  desktopStreams: number;
}

export interface RelayAutoUpdateClassifyInput {
  entryPath?: string | null;
  supervised?: boolean;
  inContainer?: boolean;
  /**
   * Explicit declaration, made by the production entry point
   * (`xacpx-relay start` under a supervisor configured with
   * Restart=always), that a clean exit 0 will be relaunched. Systemd/pm2
   * environment markers alone do NOT prove this: pm2's default form
   * autorestarts only on abnormal exits, so a hand-off exit strands the
   * hub. Only `start` may pass true; management CLI processes never do.
   */
  relaunchDeclared?: boolean;
}

export interface RelayAutoUpdateServiceDeps {
  settings: RelaySettingsStore;
  /** Public read-only counts; may throw -> unknown/busy (fail-closed). */
  activityCounts: () => RelayActivityCounts;
  fetchLatestVersion?: (packageName: string) => Promise<string | null>;
  readCurrentVersion?: () => string;
  packageName?: string;
  /**
   * The only two paths that touch the system, split so the service can
   * re-check policy BETWEEN them: `installUpdate` replaces the package
   * in place and returns; `handOffForRelaunch` raises SIGTERM and exits
   * 0 through the existing graceful shutdown. Both injectable so tests
   * never install a real package or stop the running hub.
   */
  installUpdate?: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  handOffForRelaunch?: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  now?: () => number;
  classifyInput?: RelayAutoUpdateClassifyInput;
}

export interface RelayAutoUpdateRoundResult {
  blockReason: AutoUpdateBlockReason | null;
  latestVersion: string | null;
  runtime: UpdateRuntimeKind;
  /** True only when the relaunch handoff (SIGTERM/exit) was invoked. */
  applied: boolean;
  /** True when this round installed the target (handoff may be deferred). */
  installed: boolean;
}

export interface RelayAutoUpdateSnapshot extends RelayAutoUpdateConfig {
  runtime: UpdateRuntimeKind;
  blockReason: AutoUpdateBlockReason | null;
  currentVersion: string;
  latestVersion: string | null;
  failureCount: number;
}

/**
 * Detect an explicit supervisor from the environment. Only systemd
 * (INVOCATION_ID) and pm2 (PM2_HOME / PM2_USAGE_PORT) count — matching the
 * daemon-side isSupervisedEnv markers. Plain foreground runs never pass.
 */
export function isRelaySupervisedEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.INVOCATION_ID || env.PM2_HOME || env.PM2_USAGE_PORT);
}

/** Docker detection: /.dockerenv marker or the cgroup container marker. */
export function isInContainer(env: NodeJS.ProcessEnv = process.env): boolean {
  if (existsSync("/.dockerenv")) return true;
  return env.CONTAINER === "docker" || env.KUBERNETES_SERVICE_HOST !== undefined;
}

/**
 * Classify the hub runtime. Container and dev always win over supervised:
 * a container's filesystem/process lifecycle is not the hub's to manage,
 * and source runs are never replaced in place.
 */
export function classifyRelayRuntime(input: RelayAutoUpdateClassifyInput): UpdateRuntimeKind {
  if (input.inContainer) return "unsupported";
  return classifyUpdateRuntime({
    entryPath: input.entryPath ?? null,
    daemonRun: false,
    supervised: input.supervised === true,
  });
}

/** Normalize an unknown stored/API value into a config; invalid window -> all-day. */
export function normalizeRelayAutoUpdateConfig(value: unknown): RelayAutoUpdateConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ...DEFAULT_RELAY_AUTO_UPDATE_CONFIG };
  }
  const record = value as Record<string, unknown>;
  const quiet = record.quietPeriodSeconds;
  return {
    enabled: record.enabled === true,
    window: parseAutoUpdateWindow(record.window ?? null),
    quietPeriodSeconds: typeof quiet === "number" && Number.isFinite(quiet) && quiet >= 0
      ? Math.min(86_400, Math.round(quiet))
      : DEFAULT_RELAY_AUTO_UPDATE_CONFIG.quietPeriodSeconds,
  };
}

export class RelayAutoUpdateService {
  private readonly activityCounts: () => RelayActivityCounts;
  private readonly fetchLatestVersion: (packageName: string) => Promise<string | null>;
  /**
   * Version of the RUNNING process, sampled once at construction.
   * Deliberately NOT re-read from disk: after installUpdate replaces the
   * on-disk package, a live re-read would report current==latest and
   * strand the pending handoff as not-available. The running code is
   * still the old version until the supervisor relaunches it; only the
   * relaunched process samples the new version (its constructor runs
   * again). Policy and snapshots both use this one value.
   */
  private readonly runningVersion: string;
  private readonly installUpdate: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  private readonly handOffForRelaunch: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  private readonly now: () => number;
  private readonly packageName: string;
  private readonly runtime: UpdateRuntimeKind;
  private failures: RelayAutoUpdateFailureRecord | null = null;
  private failuresLoaded = false;
  private lastBusyAtMs: number | null = null;
  /** Latest version from the last background refresh; null until one runs. Snapshots read this and never probe. */
  private latestVersionCache: string | null = null;
  /** When the cached latest version was fetched (deps.now clock); drives the ~1h probe cadence. */
  private latestVersionFetchedAtMs: number | null = null;
  private refreshInFlight: Promise<void> | null = null;
  private applying = false;
  /**
   * Target already installed on disk whose relaunch handoff was deferred
   * (busy / disabled / out-of-window after install). In-memory only: if
   * the process dies before handoff, the next boot sees current < latest
   * and simply evaluates again. Cleared when a different target appears.
   */
  private pendingInstalled: { fromVersion: string; targetVersion: string } | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private roundInFlight = false;

  constructor(private readonly deps: RelayAutoUpdateServiceDeps) {
    this.activityCounts = deps.activityCounts;
    this.fetchLatestVersion = deps.fetchLatestVersion ?? ((name) => getLatestNpmVersion(name));
    this.runningVersion = (deps.readCurrentVersion ?? (() => readRelayVersion()))();
    this.installUpdate = deps.installUpdate ?? ((input) => installRelayPackage(input));
    this.handOffForRelaunch = deps.handOffForRelaunch
      ?? ((input) => gracefulRelayExit({ exit: (code) => process.exit(code) }).then(() => undefined));
    this.now = deps.now ?? (() => Date.now());
    this.packageName = deps.packageName ?? RELAY_PACKAGE_NAME;
    // Classify once at the process boundary: entry path, container marker
    // and the relaunch declaration never change for this process's lifetime.
    // Presence of systemd/pm2 markers alone is NOT support: only an
    // explicit declaration (made by the production `start` entry) that a
    // clean exit 0 will be relaunched (systemd Restart=always) qualifies.
    this.runtime = classifyRelayRuntime({
      entryPath: deps.classifyInput?.entryPath ?? process.argv[1],
      supervised: deps.classifyInput?.supervised === true && deps.classifyInput?.relaunchDeclared === true,
      inContainer: deps.classifyInput?.inContainer ?? isInContainer(),
    });
  }

  getRuntimeKind(): UpdateRuntimeKind {
    return this.runtime;
  }

  /** Persisted consecutive-failure count for one target version (0 if none). */
  getFailuresFor(version: string): number {
    return this.failures?.version === version ? this.failures.count : 0;
  }

  getConfig(): RelayAutoUpdateConfig {
    return normalizeRelayAutoUpdateConfig(this.deps.settings.getJson<unknown>(AUTO_UPDATE_CONFIG_KEY));
  }

  /** Persist a normalized config (explicit admin/local trust boundary). */
  setConfig(config: RelayAutoUpdateConfig): RelayAutoUpdateConfig {
    const normalized = normalizeRelayAutoUpdateConfig(config);
    this.deps.settings.setJson(AUTO_UPDATE_CONFIG_KEY, normalized);
    return normalized;
  }

  /**
   * Refresh the cached latest version from the network. Only the
   * background poll (started by `start()`) may call this; read paths
   * never do. Disabled/unsupported/dev/service-not-started states
   * skip the probe entirely (zero spawn), so a default-off hub makes
   * no npm call every 30s.
   */
  async refreshLatestVersion(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = (async () => {
      const config = this.getConfig();
      if (!config.enabled || this.runtime !== "supported") return;
      const nowMs = this.now();
      if (this.latestVersionFetchedAtMs !== null
        && nowMs - this.latestVersionFetchedAtMs < AUTO_UPDATE_VERSION_CHECK_INTERVAL_MS) {
        return;
      }
      const latest = await this.safeFetchLatest();
      if (latest != null) {
        this.latestVersionCache = latest;
        this.latestVersionFetchedAtMs = this.now();
      }
    })();
    try {
      await this.refreshInFlight;
    } finally {
      this.refreshInFlight = null;
    }
  }

  /**
   * Read-only snapshot for the authenticated GET and other read
   * paths. Never probes the network, never samples activity, never
   * moves the busy clock: it returns the saved config plus the last
   * background-refreshed latest version (null until a poll refresh
   * has run). Synchronous on purpose — a GET cannot spawn work.
   */
  getSnapshot(): RelayAutoUpdateSnapshot {
    return this.evaluateSync(/* stampBusy */ false);
  }

  private sampleBusyPeek(): { busy: AutoUpdateBusyState; busyProbeFailed: boolean } {
    try {
      const counts = this.activityCounts();
      return {
        busy: counts.pending > 0 || counts.remoteLeases > 0 || counts.desktopStreams > 0,
        busyProbeFailed: false,
      };
    } catch {
      return { busy: "unknown", busyProbeFailed: true };
    }
  }

  private computeBlockReason(
    config: RelayAutoUpdateConfig,
    latestVersion: string | null,
    nowMs: number,
    sampled: { busy: AutoUpdateBusyState; busyProbeFailed: boolean },
  ): AutoUpdateBlockReason | null {
    return getAutoUpdateBlockReason({
      enabled: config.enabled,
      runtime: this.runtime,
      currentVersion: this.runningVersion,
      latestVersion,
      applying: this.applying,
      autoUpdateWindow: config.window,
      nowMs,
      busy: sampled.busy,
      busyProbeFailed: sampled.busyProbeFailed,
      lastBusyAtMs: this.lastBusyAtMs,
      quietPeriodSeconds: config.quietPeriodSeconds,
      targetVersion: latestVersion,
      failureVersion: this.failures?.version ?? null,
      failureCount: this.failures?.count ?? 0,
      nextRetryAtMs: this.failures?.nextRetryAtMs ?? null,
    });
  }

  /**
   * Evaluate the current inputs from the cached latest version.
   * The background refresh ({@link refreshLatestVersion}, kicked by
   * the poll loop) is the ONLY network probe; evaluate never awaits
   * npm, so a round cannot span seconds of network latency during
   * which new work (or an operator disable) arrives unseen. Fresh
   * activity sampling stamps the busy clock. When disabled, activity
   * is not sampled at all. The read-only GET uses
   * {@link getSnapshot} instead (no sampling, no clock stamp).
   */
  async evaluate(): Promise<RelayAutoUpdateSnapshot> {
    await this.ensureFailuresLoaded();
    return this.evaluateSync(/* stampBusy */ true);
  }

  /**
   * Synchronous final check used immediately before handoff, AFTER
   * all network I/O (refresh + install) is done: re-reads the latest
   * config and activity at this instant and stamps the busy clock
   * like a poll evaluation. No await may intervene between this
   * check and the handOffForRelaunch call that follows it.
   */
  private evaluateFinalSync(): RelayAutoUpdateSnapshot {
    return this.evaluateSync(/* stampBusy */ true);
  }

  private evaluateSync(stampBusy: boolean): RelayAutoUpdateSnapshot {
    const nowMs = this.now();
    const config = this.getConfig();
    const latestVersion = this.latestVersionCache;
    let sampled: { busy: AutoUpdateBusyState; busyProbeFailed: boolean };
    if (!config.enabled) {
      sampled = { busy: false, busyProbeFailed: false };
    } else if (stampBusy) {
      sampled = this.sampleBusy(nowMs);
    } else {
      sampled = this.sampleBusyPeek();
    }
    const blockReason = this.computeBlockReason(config, latestVersion, nowMs, sampled);
    return {
      ...config,
      runtime: this.runtime,
      blockReason,
      currentVersion: this.runningVersion,
      latestVersion,
      failureCount: this.failures?.version === latestVersion ? (this.failures?.count ?? 0) : 0,
    };
  }

  /**
   * One polling round, in two phases with a policy re-check between:
   *
   * 1. Evaluate. If a target is already installed on disk from an earlier
   *    deferred handoff, evaluate the HANDOFF (no reinstall); otherwise
   *    evaluate the INSTALL.
   * 2. Install (only when needed), remember it as pending, then
   *    re-evaluate with the LATEST config/activity — the operator may
   *    have disabled auto-update or shrunk the window via the local CLI
   *    while the install ran, and work may have arrived. Only a clean
   *    re-check hands off to the supervisor; busy/disabled/window defer
   *    to a later round and do NOT count as install failures.
   */
  async runRound(): Promise<RelayAutoUpdateRoundResult> {
    // The single network probe happens here, before any decision:
    // after this await, evaluate/install/recheck run on cached data
    // plus synchronous final checks only.
    await this.refreshLatestVersion();
    const snapshot = await this.evaluate();
    const pending = this.pendingInstalled;
    if (pending) {
      // A newer target supersedes the remembered install.
      if (snapshot.latestVersion && snapshot.latestVersion !== pending.targetVersion) {
        this.pendingInstalled = null;
      } else if (snapshot.blockReason === null) {
        this.applying = true;
        try {
          await this.handOffForRelaunch({
            packageName: this.packageName,
            currentVersion: pending.fromVersion,
            targetVersion: pending.targetVersion,
            priorFailureCount: 0,
          });
          return { blockReason: null, latestVersion: pending.targetVersion, runtime: snapshot.runtime, applied: true, installed: false };
        } finally {
          this.applying = false;
        }
      } else {
        return { blockReason: snapshot.blockReason, latestVersion: snapshot.latestVersion, runtime: snapshot.runtime, applied: false, installed: false };
      }
    }
    if (snapshot.blockReason !== null) {
      return { blockReason: snapshot.blockReason, latestVersion: snapshot.latestVersion, runtime: snapshot.runtime, applied: false, installed: false };
    }
    const targetVersion = snapshot.latestVersion;
    if (!targetVersion) {
      return { blockReason: snapshot.blockReason, latestVersion: snapshot.latestVersion, runtime: snapshot.runtime, applied: false, installed: false };
    }
    const input: RelayAutoUpdateApplyInput = {
      packageName: this.packageName,
      currentVersion: snapshot.currentVersion,
      targetVersion,
      priorFailureCount: this.failures?.version === targetVersion ? this.failures.count : 0,
    };
    this.applying = true;
    try {
      try {
        await this.installUpdate(input);
      } catch {
        await this.recordFailure(targetVersion);
        return { blockReason: null, latestVersion: targetVersion, runtime: snapshot.runtime, applied: false, installed: false };
      }
      this.pendingInstalled = { fromVersion: snapshot.currentVersion, targetVersion };
      // Final synchronous check with the latest config/activity, taken
      // after every network await is finished. The `applying` guard
      // must not report itself here, so clear it for the check and
      // restore it — no await intervenes, so no round can interleave.
      this.applying = false;
      const recheck = this.evaluateFinalSync();
      this.applying = true;
      if (recheck.blockReason !== null) {
        return { blockReason: recheck.blockReason, latestVersion: targetVersion, runtime: snapshot.runtime, applied: false, installed: true };
      }
      await this.handOffForRelaunch(input);
      return { blockReason: null, latestVersion: targetVersion, runtime: snapshot.runtime, applied: true, installed: true };
    } finally {
      this.applying = false;
    }
  }

  start(intervalMs: number = AUTO_UPDATE_POLL_INTERVAL_MS): () => void {
    if (this.timer) return () => this.dispose();
    // Kick off a refresh immediately so an enabled hub learns the
    // latest version without waiting a full interval; refreshLatest-
    // Version itself gates on enabled/supported (zero spawn otherwise).
    void this.refreshLatestVersion().catch(() => {});
    this.timer = setInterval(() => {
      if (this.roundInFlight) return;
      this.roundInFlight = true;
      // runRound refreshes (at most once per version-check window)
      // before deciding; the interval callback must not refresh
      // again or every tick would spawn npm twice.
      void this.runRound().catch(() => {}).finally(() => { this.roundInFlight = false; });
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

  private sampleBusy(nowMs: number): { busy: AutoUpdateBusyState; busyProbeFailed: boolean } {
    try {
      const counts = this.activityCounts();
      const busy = counts.pending > 0 || counts.remoteLeases > 0 || counts.desktopStreams > 0;
      if (busy) this.lastBusyAtMs = nowMs;
      return { busy, busyProbeFailed: false };
    } catch {
      // Fail closed: an unreadable snapshot blocks like busy (unknown).
      this.lastBusyAtMs = nowMs;
      return { busy: "unknown", busyProbeFailed: true };
    }
  }

  private async safeFetchLatest(): Promise<string | null> {
    try {
      return await this.fetchLatestVersion(this.packageName);
    } catch {
      return null;
    }
  }

  private async ensureFailuresLoaded(): Promise<void> {
    if (this.failuresLoaded) return;
    this.failuresLoaded = true;
    const stored = this.deps.settings.getJson<unknown>(AUTO_UPDATE_FAILURES_KEY);
    this.failures = normalizeFailureRecord(stored);
  }

  private async recordFailure(version: string): Promise<void> {
    const nowMs = this.now();
    const count = this.failures?.version === version ? this.failures.count + 1 : 1;
    const nextRetryAtMs = count >= AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD
      ? nowMs + AUTO_UPDATE_BACKOFF_DELAY_MS
      : null;
    this.failures = { version, count, nextRetryAtMs };
    this.deps.settings.setJson(AUTO_UPDATE_FAILURES_KEY, this.failures);
  }
}

function normalizeFailureRecord(value: unknown): RelayAutoUpdateFailureRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== "string" || !record.version) return null;
  const count = typeof record.count === "number" && Number.isFinite(record.count) ? Math.max(0, Math.round(record.count)) : 0;
  return {
    version: record.version,
    count,
    nextRetryAtMs: typeof record.nextRetryAtMs === "number" && Number.isFinite(record.nextRetryAtMs) ? record.nextRetryAtMs : null,
  };
}

/** Grace period for the graceful close after SIGTERM before forcing exit. */
export const AUTO_UPDATE_SHUTDOWN_GRACE_MS = 30_000;

/**
 * Graceful handoff after a successful install: raise SIGTERM so the
 * existing shutdown path in `xacpx-relay start` closes servers and the DB
 * and the process exits 0. If no SIGTERM handler ran within the grace
 * period (embedded runtime without the CLI), force `process.exit(0)` so
 * the supervisor contract still holds. Injectable for tests.
 */
export async function gracefulRelayExit(deps: {
  killSelf?: (signal: NodeJS.Signals) => void;
  exit: (code: number) => never;
  graceMs?: number;
}): Promise<never> {
  const killSelf = deps.killSelf ?? ((signal) => { process.kill(process.pid, signal); });
  killSelf("SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, deps.graceMs ?? AUTO_UPDATE_SHUTDOWN_GRACE_MS);
    timer.unref?.();
  });
  return deps.exit(0);
}

/**
 * Production installer: replace the relay package in place and RETURN.
 * Deliberately does not exit — the service re-checks policy/activity
 * after the install and only then calls the handoff, so work arriving
 * during the install (or an operator disabling auto-update mid-install)
 * can still cancel the exit. Throws only when the install step fails;
 * the caller ledgers it and the hub keeps running the old version.
 */
export async function installRelayPackage(input: RelayAutoUpdateApplyInput): Promise<void> {
  const spec = `${input.packageName}@${input.targetVersion}`;
  const useBun = (process.env.PACKAGE_MANAGER ?? "").trim().toLowerCase() === "bun";
  if (useBun) await runInherit("bun", ["add", "-g", spec]);
  else await runInherit("npm", ["install", "-g", spec]);
}
