import { compareVersions, isVersionBelow } from "./detector.js";
import type {
  AgentDiagnosticItem,
  AgentLifecycleRecord,
  AgentSuggestedAction,
  NpmLatestFetcher,
} from "./ids.js";

export const RELEASE_CACHE_TTL_MS = 30 * 60 * 1000;
export const RELEASE_FETCH_TIMEOUT_MS = 8000;

/** Default npm registry "latest" lookup. Offline failures resolve, never throw. */
export const defaultNpmLatestFetcher: NpmLatestFetcher = async (packageName, signal) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RELEASE_FETCH_TIMEOUT_MS);
  const combined = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/latest`, {
      signal: combined,
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { error: `npm registry returned ${response.status}` };
    const body = (await response.json()) as { version?: unknown };
    if (typeof body.version !== "string" || body.version.length === 0) {
      return { error: "npm registry response had no version" };
    }
    return { version: body.version };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
};

export interface DoctorReport {
  healthy: boolean;
  checks: AgentDiagnosticItem[];
  suggestedAction: AgentSuggestedAction;
}

/**
 * Pure diagnosis over a scan record. Checks cover binary presence, permission,
 * version readability, minimum recommended version, upgrade availability, and
 * custom command/env configuration. `healthy` means no error-level checks.
 */
export function diagnoseRecord(record: AgentLifecycleRecord): DoctorReport {
  const checks: AgentDiagnosticItem[] = [];
  const spec = record.packageSpec;

  if (record.binaryPath) {
    checks.push({
      code: "binary-found",
      level: record.executable ? "ok" : "error",
      message: record.executable
        ? `Executable found at ${record.binaryPath}.`
        : `Found ${record.binaryPath} but it is not executable.`,
      ...(record.executable ? {} : { hint: "Fix the file permissions or reinstall the agent." }),
    });
  } else {
    checks.push({
      code: "binary-missing",
      level: "error",
      message: `No executable found for ${record.driver}.`,
      hint: spec && spec.manager !== "manual"
        ? `Install it with: ${spec.installCmd.join(" ")}`
        : "Install the agent or set a custom command path.",
    });
  }

  if (record.binaryPath && record.executable) {
    if (record.installedVersion) {
      checks.push({
        code: "version-readable",
        level: "ok",
        message: `Version ${record.installedVersion} reports cleanly.`,
      });
    } else {
      checks.push({
        code: "version-unreadable",
        level: "warn",
        message: "The binary runs but --version output has no recognizable semver.",
        hint: "Version-gated features and update checks are unavailable for this agent.",
      });
    }
  }

  if (record.installedVersion && spec?.minRecommendedVersion) {
    if (isVersionBelow(record.installedVersion, spec.minRecommendedVersion)) {
      checks.push({
        code: "below-recommended-version",
        level: "warn",
        message: `Installed ${record.installedVersion} is below the recommended ${spec.minRecommendedVersion}.`,
        hint: "Upgrade to the recommended version or newer.",
      });
    } else {
      checks.push({
        code: "meets-recommended-version",
        level: "ok",
        message: `Installed ${record.installedVersion} meets the recommended ${spec.minRecommendedVersion}.`,
      });
    }
  }

  if (record.updateAvailable && record.latestVersion) {
    checks.push({
      code: "update-available",
      level: "warn",
      message: `Version ${record.latestVersion} is available (installed ${record.installedVersion ?? "unknown"}).`,
      hint: spec && spec.manager !== "manual" ? `Upgrade with: ${spec.upgradeCmd.join(" ")}` : undefined,
    });
  }

  if (record.source === "configured-path") {
    checks.push({
      code: "custom-command",
      level: record.binaryPath ? "ok" : "error",
      message: record.binaryPath
        ? `Using configured command path ${record.binaryPath}.`
        : "Configured command path could not be resolved.",
      hint: record.binaryPath ? undefined : "Check the agent command/argv in config.",
    });
  }

  if (record.lastError) {
    checks.push({
      code: "probe-error",
      level: "error",
      message: record.lastError,
    });
  }

  const healthy = !checks.some((check) => check.level === "error");
  let suggestedAction: AgentSuggestedAction = "none";
  if (!record.binaryPath) {
    suggestedAction = record.source === "configured-path" ? "fix-path" : "install";
  } else if (!record.executable) {
    suggestedAction = "fix-path";
  } else if (record.lastError) {
    // Binary exists and is executable but the version probe failed: the path
    // resolves, yet the tool is unusable — point at the path, not "none".
    suggestedAction = "fix-path";
  } else if (record.updateAvailable) {
    suggestedAction = "upgrade";
  } else if (
    record.installedVersion
    && spec?.minRecommendedVersion
    && isVersionBelow(record.installedVersion, spec.minRecommendedVersion)
  ) {
    suggestedAction = "upgrade";
  }

  return { healthy, checks, suggestedAction };
}

/** True when an upgrade should be offered for this record. */
export function hasUpdate(record: AgentLifecycleRecord): boolean {
  if (!record.latestVersion || !record.installedVersion) return false;
  return compareVersions(record.latestVersion, record.installedVersion) > 0;
}
