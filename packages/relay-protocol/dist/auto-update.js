// packages/relay-protocol/src/auto-update.ts
var AUTO_UPDATE_DEFAULT_QUIET_PERIOD_SECONDS = 300;
var AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD = 3;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseAutoUpdateWindow(value) {
  if (!isRecord(value))
    return null;
  const { startHour, durationHours } = value;
  if (typeof startHour !== "number" || !Number.isInteger(startHour) || startHour < 0 || startHour > 23) {
    return null;
  }
  if (typeof durationHours !== "number" || !Number.isInteger(durationHours) || durationHours < 1 || durationHours > 24) {
    return null;
  }
  return { startHour, durationHours };
}
function isHourInAutoUpdateWindow(localHour, window) {
  if (!window)
    return true;
  if (!Number.isFinite(localHour))
    return false;
  if (window.durationHours >= 24)
    return true;
  const hour = (Math.floor(localHour) % 24 + 24) % 24;
  const offset = (hour - window.startHour + 24) % 24;
  return offset < window.durationHours;
}
var SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
function parseSemver(value) {
  if (typeof value !== "string")
    return null;
  const match = SEMVER_RE.exec(value.trim());
  if (!match)
    return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split(".") : null
  };
}
function isNewerRelease(current, latest) {
  const from = parseSemver(current);
  const to = parseSemver(latest);
  if (!from || !to)
    return false;
  if (to.prerelease)
    return false;
  for (let i = 0;i < 3; i += 1) {
    if (to.core[i] > from.core[i])
      return true;
    if (to.core[i] < from.core[i])
      return false;
  }
  return from.prerelease !== null;
}
function classifyUpdateRuntime(input) {
  const raw = typeof input.entryPath === "string" ? input.entryPath.trim() : "";
  const entry = raw.replace(/\\/g, "/").toLowerCase();
  if (entry) {
    const isSourceEntry = /\.(ts|tsx|mts|cts)$/.test(entry);
    const inGitTree = /(^|\/)\.git(\/|$)/.test(entry);
    const underSrc = /(^|\/)src\//.test(entry) && !entry.includes("/node_modules/");
    const isSrcScript = underSrc && /\.[cm]?js$/.test(entry);
    if (isSourceEntry || inGitTree || isSrcScript)
      return "dev";
  }
  if (input.daemonRun || input.supervised)
    return "supported";
  return "unsupported";
}
function getAutoUpdateBlockReason(input) {
  if (input.enabled !== true)
    return "disabled";
  if (input.runtime === "dev")
    return "dev";
  if (input.runtime !== "supported")
    return "unsupported";
  if (!isNewerRelease(input.currentVersion ?? "", input.latestVersion ?? ""))
    return "not-available";
  if (input.applying)
    return "applying";
  if (input.autoUpdateWindow) {
    const localHour = input.localHour ?? (input.nowMs !== undefined ? new Date(input.nowMs).getHours() : Number.NaN);
    if (!isHourInAutoUpdateWindow(localHour, input.autoUpdateWindow)) {
      return "outside-update-window";
    }
  }
  if (input.busy === true || input.busy === "unknown" || input.busy === "error" || input.busy === "failed" || input.busyProbeFailed === true) {
    return "busy";
  }
  const quietSeconds = input.quietPeriodSeconds !== undefined && Number.isFinite(input.quietPeriodSeconds) && input.quietPeriodSeconds >= 0 ? input.quietPeriodSeconds : AUTO_UPDATE_DEFAULT_QUIET_PERIOD_SECONDS;
  if (input.lastBusyAtMs !== null && input.lastBusyAtMs !== undefined && input.nowMs !== undefined && input.nowMs - input.lastBusyAtMs < quietSeconds * 1000) {
    return "recent-busy";
  }
  const targetVersion = input.targetVersion ?? input.latestVersion ?? null;
  const failureVersion = input.failureVersion ?? targetVersion;
  const failures = input.failureCount ?? 0;
  const retryNotReached = input.nextRetryAtMs === null || input.nextRetryAtMs === undefined || input.nowMs === undefined || input.nowMs < input.nextRetryAtMs;
  if (targetVersion !== null && failureVersion === targetVersion && failures >= AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD && retryNotReached) {
    return "backoff";
  }
  return null;
}
export {
  AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD,
  AUTO_UPDATE_DEFAULT_QUIET_PERIOD_SECONDS,
  classifyUpdateRuntime,
  getAutoUpdateBlockReason,
  isHourInAutoUpdateWindow,
  isNewerRelease,
  parseAutoUpdateWindow
};
