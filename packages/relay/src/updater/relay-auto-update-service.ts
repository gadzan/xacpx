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
//   evaluate == null -> installUpdate(target) -> re-evaluate with the
//   LATEST config/activity -> handOffForRelaunch (SIGTERM, exit 0)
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
// Hosting gate: only an explicitly supervised process (systemd INVOCATION_ID
// or pm2 markers) may auto-update. Docker containers, source/dev runs and
// plain foreground processes classify as unsupported/dev and never apply.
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
  /**
   * @deprecated Single-call applier kept for callers that already wire
   * install+exit as one function. When present it replaces BOTH halves
   * (install then handoff in one call) — the between-install re-check
   * then cannot run, so production must use the split pair above.
   */
  applyUpdate?: (input: RelayAutoUpdateApplyInput) => Promise<void>;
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
  private readonly readCurrentVersion: () => string;
  private readonly installUpdate: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  private readonly handOffForRelaunch: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  private readonly now: () => number;
  private readonly packageName: string;
  private readonly runtime: UpdateRuntimeKind;
  private failures: RelayAutoUpdateFailureRecord | null = null;
  private failuresLoaded = false;
  private lastBusyAtMs: number | null = null;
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
    this.readCurrentVersion = deps.readCurrentVersion ?? (() => readRelayVersion());
    this.installUpdate = deps.installUpdate
      ?? (deps.applyUpdate ? async (input) => { await deps.applyUpdate!(input); } : (input) => installRelayPackage(input));
    this.handOffForRelaunch = deps.handOffForRelaunch
      ?? (deps.applyUpdate ? async () => {} : (input) => gracefulRelayExit({ exit: (code) => process.exit(code) }).then(() => undefined));
    this.now = deps.now ?? (() => Date.now());
    this.packageName = deps.packageName ?? RELAY_PACKAGE_NAME;
    // Classify once at the process boundary: entry path, container marker
    // and supervisor presence never change for this process's lifetime.
    this.runtime = classifyRelayRuntime({
      entryPath: deps.classifyInput?.entryPath ?? process.argv[1],
      supervised: deps.classifyInput?.supervised ?? isRelaySupervisedEnv(process.env),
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
   * Evaluate the current inputs. Never calls applyUpdate; drives both the
   * poll loop gate and the admin GET snapshot.
   */
  async evaluate(): Promise<RelayAutoUpdateSnapshot> {
    const nowMs = this.now();
    await this.ensureFailuresLoaded();
    const config = this.getConfig();
    const latestVersion = await this.safeFetchLatest();
    const { busy, busyProbeFailed } = this.sampleBusy(nowMs);
    const blockReason = getAutoUpdateBlockReason({
      enabled: config.enabled,
      runtime: this.runtime,
      currentVersion: this.readCurrentVersion(),
      latestVersion,
      applying: this.applying,
      autoUpdateWindow: config.window,
      nowMs,
      busy,
      busyProbeFailed,
      lastBusyAtMs: this.lastBusyAtMs,
      quietPeriodSeconds: config.quietPeriodSeconds,
      targetVersion: latestVersion,
      failureVersion: this.failures?.version ?? null,
      failureCount: this.failures?.count ?? 0,
      nextRetryAtMs: this.failures?.nextRetryAtMs ?? null,
    });
    return {
      ...config,
      runtime: this.runtime,
      blockReason,
      currentVersion: this.readCurrentVersion(),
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
      // Re-check with latest config/activity before handing off. evaluate()
      // cannot be reused verbatim while `applying` is set (it would report
      // `applying` for this very round), so clear the flag for the probe
      // and restore it — the guard only exists to stop overlapping rounds,
      // which the poll loop already serializes.
      this.applying = false;
      const recheck = await this.evaluate();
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
    this.timer = setInterval(() => {
      if (this.roundInFlight) return;
      this.roundInFlight = true;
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

/**
 * @deprecated Combined install+exit applier from the first cut. It exits
 * inside the call, so the service's between-install re-check can never
 * run — kept only as a named seam for embedders that truly need a
 * single-call applier. Production uses installRelayPackage +
 * gracefulRelayExit through the service's split pair.
 */
export async function defaultRelayApplyUpdate(
  input: RelayAutoUpdateApplyInput,
  deps: { gracefulExit?: typeof gracefulRelayExit; install?: (spec: string) => Promise<void> } = {},
): Promise<never> {
  const spec = `${input.packageName}@${input.targetVersion}`;
  const useBun = (process.env.PACKAGE_MANAGER ?? "").trim().toLowerCase() === "bun";
  const install = deps.install ?? (async (value: string) => {
    if (useBun) await runInherit("bun", ["add", "-g", value]);
    else await runInherit("npm", ["install", "-g", value]);
  });
  await install(spec);
  return await (deps.gracefulExit ?? gracefulRelayExit)({ exit: (code) => process.exit(code) });
}
