// Relay Hub idle auto-update (Wave 29 phase 3).
//
// Mirrors the daemon-side phase-2 service shape, adapted to the hub:
// ~30s poll assembling one AutoUpdateBlockInput (config from
// relay_settings, hub runtime classification, version probe, gateway /
// desktop activity counts, failure ledger), then
// `getAutoUpdateBlockReason`. Only `null` hands off to the injected
// `applyUpdate`. The production applier replaces the package in place
// and exits; the external supervisor (systemd/pm2) relaunches it. The
// hub itself never relaunches — and must never exit without a supervisor.
//
// Hosting gate: only an explicitly supervised process (systemd INVOCATION_ID
// or pm2 markers) may auto-update. Docker containers, source/dev runs and
// plain foreground processes classify as unsupported/dev and never apply.
//
// Failure ledger lives in relay_settings next to the config; after
// AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD failures for the same target the
// policy returns `backoff` and applyUpdate is not called again until the
// retry time (or a new version). Spawning/installing is a handoff, never
// success — the ledger only moves on throw (this process) or on the
// relaunched process reading its last outcome (see helper contract).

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
   * The only path that touches the system: install the target version,
   * then exit for the supervisor to relaunch. Injectable so tests never
   * install a real package or stop the running hub.
   */
  applyUpdate?: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  now?: () => number;
  classifyInput?: RelayAutoUpdateClassifyInput;
}

export interface RelayAutoUpdateRoundResult {
  blockReason: AutoUpdateBlockReason | null;
  latestVersion: string | null;
  runtime: UpdateRuntimeKind;
  applied: boolean;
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
  private readonly applyUpdate: (input: RelayAutoUpdateApplyInput) => Promise<void>;
  private readonly now: () => number;
  private readonly packageName: string;
  private readonly runtime: UpdateRuntimeKind;
  private failures: RelayAutoUpdateFailureRecord | null = null;
  private failuresLoaded = false;
  private lastBusyAtMs: number | null = null;
  private applying = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private roundInFlight = false;

  constructor(private readonly deps: RelayAutoUpdateServiceDeps) {
    this.activityCounts = deps.activityCounts;
    this.fetchLatestVersion = deps.fetchLatestVersion ?? ((name) => getLatestNpmVersion(name));
    this.readCurrentVersion = deps.readCurrentVersion ?? (() => readRelayVersion());
    this.applyUpdate = deps.applyUpdate ?? ((input) => defaultRelayApplyUpdate(input));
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

  /** One polling round: evaluate, and only on `null` hand off to applyUpdate. */
  async runRound(): Promise<RelayAutoUpdateRoundResult> {
    const snapshot = await this.evaluate();
    if (snapshot.blockReason !== null) {
      return { blockReason: snapshot.blockReason, latestVersion: snapshot.latestVersion, runtime: snapshot.runtime, applied: false };
    }
    const targetVersion = snapshot.latestVersion;
    if (!targetVersion) {
      return { blockReason: snapshot.blockReason, latestVersion: snapshot.latestVersion, runtime: snapshot.runtime, applied: false };
    }
    this.applying = true;
    try {
      await this.applyUpdate({
        packageName: this.packageName,
        currentVersion: snapshot.currentVersion,
        targetVersion,
        priorFailureCount: this.failures?.version === targetVersion ? this.failures.count : 0,
      });
      // Install finished, but work may have arrived DURING the install.
      // Exiting now (the production applier's handoff) would cut that work
      // off mid-RPC, so re-check activity — including the quiet period —
      // and refuse the exit when busy. The installed files stay on disk;
      // the exit is only taken once the hub is idle again on a later round.
      // (evaluate() cannot be reused here: it would report `applying` for
      // this very round before it ever reaches the busy check.)
      const nowMs = this.now();
      const { busy, busyProbeFailed } = this.sampleBusy(nowMs);
      const config = this.getConfig();
      const busyReason = getAutoUpdateBlockReason({
        enabled: true,
        runtime: this.runtime,
        currentVersion: snapshot.currentVersion,
        latestVersion: targetVersion,
        applying: false,
        autoUpdateWindow: null,
        nowMs,
        busy,
        busyProbeFailed,
        lastBusyAtMs: this.lastBusyAtMs,
        quietPeriodSeconds: config.quietPeriodSeconds,
      });
      if (busyReason === "busy" || busyReason === "recent-busy") {
        await this.recordFailure(targetVersion);
        return { blockReason: busyReason, latestVersion: targetVersion, runtime: snapshot.runtime, applied: false };
      }
      // Handoff only. On success the process exits and the supervisor
      // relaunches the new version, whose first evaluate() reads the
      // ledger we persisted. Nothing here infers install success.
      return { blockReason: null, latestVersion: targetVersion, runtime: snapshot.runtime, applied: true };
    } catch {
      await this.recordFailure(targetVersion);
      return { blockReason: null, latestVersion: targetVersion, runtime: snapshot.runtime, applied: false };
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
 * Production applier: install the target version in place, then hand the
 * process over to its supervisor WITHOUT a hard exit:
 *
 *   install succeeds -> SIGTERM to self -> the existing graceful shutdown
 *   path in `xacpx-relay start` (running.close(): stop polling, close the
 *   HTTP/WS servers, close the DB) -> exit code 0.
 *
 * Exit-0 relaunch is a supervisor contract, not a hub feature. Only a
 * supervisor configured to restart on success picks the new build up —
 * systemd with `Restart=on-success` (see docs; the default `on-failure`
 * example does NOT relaunch on exit 0). pm2's default autorestart only
 * fires on abnormal exits, so pm2-hosted hubs are outside the supported
 * scope for idle auto-update until configured otherwise. An unsupervised
 * process must never reach this code: the runtime gate classified it
 * unsupported/dev upstream and the policy blocked the round.
 *
 * Throws only when the install step fails; the caller ledgers it and the
 * hub keeps running the old version.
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
