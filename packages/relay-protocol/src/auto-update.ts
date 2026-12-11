// Shared idle auto-update policy (Wave 29). Single source of truth for
// the daemon-side updater (root package) and the Relay Hub updater
// (packages/relay, which ships as its own bundle and imports this module
// through the @ganglion/xacpx-relay-protocol ./auto-update subpath).

/**
 * Idle auto-update policy (phase 1: pure functions only).
 *
 * No disk, process, timer or network access lives here. Callers in later
 * phases gather the inputs (config, runtime classification, version probe,
 * busy snapshot, failure history) and this module only decides whether an
 * update may proceed right now, returning exactly one block reason.
 *
 * Window semantics are aligned with Cindy's peer update policy
 * (`parseAutoUpdateWindow` / `isHourInAutoUpdateWindow`): a window is a
 * start hour plus a duration, wrapping past midnight.
 */

export interface AutoUpdateWindow {
  startHour: number;
  durationHours: number;
}

export const AUTO_UPDATE_DEFAULT_QUIET_PERIOD_SECONDS = 300;
export const AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD = 3;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate an unknown value into an update window. Only
 * `{ startHour: 0-23 (int), durationHours: 1-24 (int) }` is legal;
 * anything else returns `null`.
 */
export function parseAutoUpdateWindow(value: unknown): AutoUpdateWindow | null {
  if (!isRecord(value)) return null;
  const { startHour, durationHours } = value;
  if (typeof startHour !== "number" || !Number.isInteger(startHour) || startHour < 0 || startHour > 23) {
    return null;
  }
  if (
    typeof durationHours !== "number"
    || !Number.isInteger(durationHours)
    || durationHours < 1
    || durationHours > 24
  ) {
    return null;
  }
  return { startHour, durationHours };
}

/**
 * Is `localHour` inside the window? Windows wrap past midnight: start 23
 * with duration 2 covers hours 23 and 0. A `null`/`undefined` window means
 * all day is allowed. A non-finite hour is never inside a bounded window.
 */
export function isHourInAutoUpdateWindow(
  localHour: number,
  window: AutoUpdateWindow | null | undefined,
): boolean {
  if (!window) return true;
  if (!Number.isFinite(localHour)) return false;
  if (window.durationHours >= 24) return true;
  const hour = ((Math.floor(localHour) % 24) + 24) % 24;
  const offset = (hour - window.startHour + 24) % 24;
  return offset < window.durationHours;
}

interface SemverParts {
  core: [number, number, number];
  prerelease: string[] | null;
}

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function parseSemver(value: unknown): SemverParts | null {
  if (typeof value !== "string") return null;
  const match = SEMVER_RE.exec(value.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : null,
  };
}

/**
 * Strict semver "is latest a newer release than current?". Equal or older
 * never counts, and a `latest` carrying a prerelease tag never counts as an
 * update (auto-update only ever moves to stable releases). Build metadata
 * is ignored. Unparseable input on either side is not an update.
 */
export function isNewerRelease(current: string, latest: string): boolean {
  const from = parseSemver(current);
  const to = parseSemver(latest);
  if (!from || !to) return false;
  if (to.prerelease) return false;
  for (let i = 0; i < 3; i += 1) {
    if (to.core[i]! > from.core[i]!) return true;
    if (to.core[i]! < from.core[i]!) return false;
  }
  // Same core: a stable latest supersedes a prerelease current.
  return from.prerelease !== null;
}

export type UpdateRuntimeKind = "dev" | "unsupported" | "supported";

export interface ClassifyUpdateRuntimeInput {
  /** Entry path as the caller resolved it (e.g. `process.argv[1]`). */
  entryPath?: string | null;
  /** Whether `XACPX_DAEMON_RUN=1` is present in this process's environment. */
  daemonRun?: boolean;
  /** Whether a supervisor (systemd/pm2/launchd/...) owns relaunching us. */
  supervised?: boolean;
}

/**
 * Classify how this process was launched, from caller-supplied values only
 * (never `process`): an entry inside a git source tree, or TypeScript
 * source run directly (bun/tsx), is `dev`; a daemon (`XACPX_DAEMON_RUN=1`)
 * or a supervised process is `supported`; anything else - notably a
 * foreground `xacpx run` - is `unsupported`.
 */
export function classifyUpdateRuntime(input: ClassifyUpdateRuntimeInput): UpdateRuntimeKind {
  const raw = typeof input.entryPath === "string" ? input.entryPath.trim() : "";
  const entry = raw.replace(/\\/g, "/").toLowerCase();
  if (entry) {
    const isSourceEntry = /\.(ts|tsx|mts|cts)$/.test(entry);
    const inGitTree = /(^|\/)\.git(\/|$)/.test(entry);
    const underSrc = /(^|\/)src\//.test(entry) && !entry.includes("/node_modules/");
    const isSrcScript = underSrc && /\.[cm]?js$/.test(entry);
    if (isSourceEntry || inGitTree || isSrcScript) return "dev";
  }
  if (input.daemonRun || input.supervised) return "supported";
  return "unsupported";
}

export type AutoUpdateBlockReason =
  | "disabled"
  | "dev"
  | "unsupported"
  | "not-available"
  | "applying"
  | "outside-update-window"
  | "busy"
  | "recent-busy"
  | "backoff";

/** Busy probe outcome. `"unknown"` (and probe failure) block fail-closed. */
export type AutoUpdateBusyState = boolean | "unknown" | "error" | "failed" | null | undefined;

export interface AutoUpdateBlockInput {
  /** Defaults to `false`: auto-update is opt-in. */
  enabled?: boolean;
  runtime: UpdateRuntimeKind;
  currentVersion?: string | null;
  latestVersion?: string | null;
  /** An update attempt is already running. */
  applying?: boolean;
  /** `null`/`undefined` means all day allowed. */
  autoUpdateWindow?: AutoUpdateWindow | null;
  /** Local hour 0-23; derived from `nowMs` when omitted. */
  localHour?: number;
  /** Epoch milliseconds "now" for quiet-period/backoff math. */
  nowMs?: number;
  busy?: AutoUpdateBusyState;
  /** The busy probe itself failed; blocks exactly like busy (fail-closed). */
  busyProbeFailed?: boolean;
  /** Epoch ms of the last moment the runtime was busy. */
  lastBusyAtMs?: number | null;
  /** Seconds of quiet required after `lastBusyAtMs`. Default 300. */
  quietPeriodSeconds?: number;
  /** Version we would apply; defaults to `latestVersion`. */
  targetVersion?: string | null;
  /** Version the recorded failures belong to; defaults to the target. */
  failureVersion?: string | null;
  failureCount?: number;
  /** Epoch ms before which a backed-off target must not be retried. */
  nextRetryAtMs?: number | null;
}

/**
 * The single reason an auto-update must not run right now, checked in a
 * fixed order: disabled, dev, unsupported, not-available, applying,
 * outside-update-window, busy, recent-busy, backoff. `null` means go.
 */
export function getAutoUpdateBlockReason(input: AutoUpdateBlockInput): AutoUpdateBlockReason | null {
  if (input.enabled !== true) return "disabled";
  if (input.runtime === "dev") return "dev";
  if (input.runtime !== "supported") return "unsupported";
  if (!isNewerRelease(input.currentVersion ?? "", input.latestVersion ?? "")) return "not-available";
  if (input.applying) return "applying";
  if (input.autoUpdateWindow) {
    const localHour = input.localHour
      ?? (input.nowMs !== undefined ? new Date(input.nowMs).getHours() : Number.NaN);
    if (!isHourInAutoUpdateWindow(localHour, input.autoUpdateWindow)) {
      return "outside-update-window";
    }
  }
  if (
    input.busy === true
    || input.busy === "unknown"
    || input.busy === "error"
    || input.busy === "failed"
    || input.busyProbeFailed === true
  ) {
    return "busy";
  }
  const quietSeconds = input.quietPeriodSeconds !== undefined
    && Number.isFinite(input.quietPeriodSeconds)
    && input.quietPeriodSeconds >= 0
    ? input.quietPeriodSeconds
    : AUTO_UPDATE_DEFAULT_QUIET_PERIOD_SECONDS;
  if (
    input.lastBusyAtMs !== null
    && input.lastBusyAtMs !== undefined
    && input.nowMs !== undefined
    && input.nowMs - input.lastBusyAtMs < quietSeconds * 1_000
  ) {
    return "recent-busy";
  }
  const targetVersion = input.targetVersion ?? input.latestVersion ?? null;
  const failureVersion = input.failureVersion ?? targetVersion;
  const failures = input.failureCount ?? 0;
  const retryNotReached = input.nextRetryAtMs === null
    || input.nextRetryAtMs === undefined
    || input.nowMs === undefined
    || input.nowMs < input.nextRetryAtMs;
  if (
    targetVersion !== null
    && failureVersion === targetVersion
    && failures >= AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD
    && retryNotReached
  ) {
    return "backoff";
  }
  return null;
}
