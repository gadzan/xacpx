export const AGENT_LIFECYCLE_PLUGIN_ID = "plugin-agent-lifecycle";

export const OFFICIAL_WAVE21_AGENT_LIFECYCLE_PLUGIN_IDS: ReadonlySet<string> = new Set([
  AGENT_LIFECYCLE_PLUGIN_ID,
]);

export const AGENT_LIFECYCLE_STATUSES = [
  "ready",
  "outdated",
  "not-installed",
  "unknown",
  "broken",
] as const;
export type AgentLifecycleStatus = (typeof AGENT_LIFECYCLE_STATUSES)[number];

export const AGENT_LIFECYCLE_SOURCES = [
  "path",
  "homebrew",
  "npm-global",
  "bun-global",
  "cargo",
  "managed",
  "npx-builtin",
  "uvx-builtin",
  "configured-path",
  "unknown",
] as const;
export type AgentLifecycleSource = (typeof AGENT_LIFECYCLE_SOURCES)[number];

export const AGENT_LIFECYCLE_JOB_STATUSES = [
  "running",
  "verifying",
  "succeeded",
  "failed",
] as const;
export type AgentLifecycleJobStatus = (typeof AGENT_LIFECYCLE_JOB_STATUSES)[number];

export const AGENT_LIFECYCLE_ACTIONS = ["install", "upgrade"] as const;
export type AgentLifecycleAction = (typeof AGENT_LIFECYCLE_ACTIONS)[number];

export const AGENT_DIAGNOSTIC_LEVELS = ["ok", "warn", "error"] as const;
export type AgentDiagnosticLevel = (typeof AGENT_DIAGNOSTIC_LEVELS)[number];

export const AGENT_LIFECYCLE_SUGGESTED_ACTIONS = [
  "install",
  "upgrade",
  "fix-path",
  "none",
] as const;
export type AgentSuggestedAction = (typeof AGENT_LIFECYCLE_SUGGESTED_ACTIONS)[number];

export type AgentPackageManager = "npm" | "bun" | "uv" | "brew" | "manual";

/**
 * Strict allow-list entry for one agent driver. Install/upgrade only ever run
 * these fixed argv arrays through execFile; user input can never reach a shell.
 */
export interface AgentPackageSpec {
  driver: string;
  manager: AgentPackageManager;
  packageName?: string;
  /** Binary the manager installs; defaults to the driver name. */
  binaryName?: string;
  installCmd: string[];
  upgradeCmd: string[];
  minRecommendedVersion?: string;
}

export interface AgentDiagnosticItem {
  code: string;
  level: AgentDiagnosticLevel;
  message: string;
  hint?: string;
}

export interface AgentLifecycleRecord {
  driver: string;
  name: string;
  configured: boolean;
  status: AgentLifecycleStatus;
  source: AgentLifecycleSource;
  binaryPath?: string;
  installedVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  executable: boolean;
  lastScannedAt: string;
  lastCheckedUpdateAt?: string;
  packageSpec?: AgentPackageSpec;
  diagnostics: AgentDiagnosticItem[];
  lastError?: string;
}

export interface AgentLifecycleJob {
  id: string;
  driver: string;
  action: AgentLifecycleAction;
  status: AgentLifecycleJobStatus;
  command: string[];
  fromVersion?: string;
  toVersion?: string;
  outputTail: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

/** npm registry "latest" lookup result, injectable for deterministic tests. */
export interface NpmLatestResult {
  version?: string;
  error?: string;
}

export type NpmLatestFetcher = (packageName: string, signal?: AbortSignal) => Promise<NpmLatestResult>;
