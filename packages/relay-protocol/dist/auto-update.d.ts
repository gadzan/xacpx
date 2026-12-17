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
export declare const AUTO_UPDATE_DEFAULT_QUIET_PERIOD_SECONDS = 300;
export declare const AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD = 3;
/**
 * Validate an unknown value into an update window. Only
 * `{ startHour: 0-23 (int), durationHours: 1-24 (int) }` is legal;
 * anything else returns `null`.
 */
export declare function parseAutoUpdateWindow(value: unknown): AutoUpdateWindow | null;
/**
 * Is `localHour` inside the window? Windows wrap past midnight: start 23
 * with duration 2 covers hours 23 and 0. A `null`/`undefined` window means
 * all day is allowed. A non-finite hour is never inside a bounded window.
 */
export declare function isHourInAutoUpdateWindow(localHour: number, window: AutoUpdateWindow | null | undefined): boolean;
/**
 * Strict semver "is latest a newer release than current?". Equal or older
 * never counts, and a `latest` carrying a prerelease tag never counts as an
 * update (auto-update only ever moves to stable releases). Build metadata
 * is ignored. Unparseable input on either side is not an update.
 */
export declare function isNewerRelease(current: string, latest: string): boolean;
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
export declare function classifyUpdateRuntime(input: ClassifyUpdateRuntimeInput): UpdateRuntimeKind;
export type AutoUpdateBlockReason = "disabled" | "dev" | "unsupported" | "not-available" | "applying" | "outside-update-window" | "busy" | "recent-busy" | "backoff";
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
export declare function getAutoUpdateBlockReason(input: AutoUpdateBlockInput): AutoUpdateBlockReason | null;
