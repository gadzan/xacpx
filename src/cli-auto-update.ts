// Local operator CLI for the daemon idle auto-update policy.
//
// `xacpx auto-update status|enable|disable [--window 03:00+2h]`
//
// The daemon service re-reads config every poll round (loadConfig), so a
// write here is hot: the next round picks it up with no restart and no
// second permission model — this is the same trusted local ConfigStore
// the admin RPC writes through. `disable` always succeeds: turning the
// policy off never depends on the runtime being supported.
//
// `status` separates what is knowable locally from daemon runtime
// state. The saved config is always readable. Daemon liveness comes
// from the same controller `xacpx status` uses. Only when the daemon
// is running does status evaluate the policy gates it can decide
// faithfully from here (disabled / dev / unsupported / window /
// not-available, classified in the daemon's context); the remaining
// gates (idle/busy quiet period, failure backoff) are evaluated by the
// daemon itself each poll, and status says so instead of inventing
// them. When the daemon is stopped, status shows the saved config and
// states plainly that no runtime state is available.

import type { AppConfig } from "./config/types.js";
import { autoUpdateEnabled, autoUpdateQuietPeriodSeconds } from "./config/types.js";
import { resolveConfigPathForCurrentEnv } from "./config/config-path.js";
import {
  classifyUpdateRuntime,
  isHourInAutoUpdateWindow,
  isNewerRelease,
  parseAutoUpdateWindow,
  type AutoUpdateWindow,
} from "./updater/auto-update-policy.js";
import { isSupervisedEnv } from "./updater/auto-update-service.js";

export type AutoUpdateCliCommand = "status" | "enable" | "disable";

export interface AutoUpdateDaemonState {
  state: string;
  pid?: number;
}

export interface AutoUpdateCliDeps {
  /** Load persisted config (defaults to the local ConfigStore). */
  loadConfig: () => Promise<AppConfig>;
  /** Persist one autoUpdate patch, preserving the other stored fields. */
  saveAutoUpdate: (patch: { enabled?: boolean; window?: AutoUpdateWindow | null; quietPeriodSeconds?: number }) => Promise<void>;
  /** Daemon liveness via the same controller `xacpx status` uses. */
  getDaemonState?: () => Promise<AutoUpdateDaemonState>;
  /** Latest stable version probe; injectable so tests never touch the network. */
  fetchLatestVersion?: (packageName: string) => Promise<string | null>;
  readCurrentVersion?: () => string;
  print: (line: string) => void;
}

/** `HH:MM+Hh` with MM forced to 00 — the window's native shape. */
export function parseAutoUpdateWindowArg(value: string): AutoUpdateWindow | null {
  const match = /^(\d{1,2}):(\d{2})\+(\d{1,2})h$/.exec(value.trim());
  if (!match) return null;
  const startHour = Number(match[1]);
  const minutes = Number(match[2]);
  const durationHours = Number(match[3]);
  if (minutes !== 0) return null;
  return parseAutoUpdateWindow({ startHour, durationHours });
}

function formatWindow(window: AutoUpdateWindow | null | undefined): string {
  if (!window) return "all day";
  return `${String(window.startHour).padStart(2, "0")}:00+${window.durationHours}h`;
}

function parseArgs(args: string[]): { command: AutoUpdateCliCommand; windowRaw?: string } | null {
  const [command, ...rest] = args;
  if (command !== "status" && command !== "enable" && command !== "disable") return null;
  let windowRaw: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === "--window") {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("--")) return null;
      windowRaw = value;
      i += 1;
    } else {
      return null;
    }
  }
  if (windowRaw !== undefined && command === "status") return null;
  return { command, ...(windowRaw !== undefined ? { windowRaw } : {}) };
}

const USAGE = "Usage: xacpx auto-update status|enable|disable [--window HH:00+Hh]";

export async function runAutoUpdateCli(args: string[], deps: AutoUpdateCliDeps): Promise<number> {
  const parsed = parseArgs(args);
  if (!parsed) {
    deps.print(USAGE);
    return 1;
  }
  const { command } = parsed;

  if (command === "enable" || command === "disable") {
    let window: AutoUpdateWindow | null | undefined;
    if (parsed.windowRaw !== undefined) {
      window = parseAutoUpdateWindowArg(parsed.windowRaw);
      if (!window) {
        deps.print(USAGE);
        return 1;
      }
    }
    await deps.saveAutoUpdate({
      enabled: command === "enable",
      ...(window !== undefined ? { window } : {}),
    });
    deps.print(command === "enable" ? "Idle auto-update enabled." : "Idle auto-update disabled.");
    return 0;
  }

  const config = await deps.loadConfig();
  const section = config.autoUpdate;
  const enabled = autoUpdateEnabled(config);
  const window = parseAutoUpdateWindow(section?.window ?? null);
  const quiet = autoUpdateQuietPeriodSeconds(config);
  deps.print("Idle auto-update");
  deps.print(`  enabled: ${enabled ? "yes" : "no"}`);
  deps.print(`  window: ${formatWindow(window)}`);
  deps.print(`  quiet period: ${quiet}s`);

  const daemon = deps.getDaemonState ? await deps.getDaemonState().catch(() => ({ state: "stopped" as const })) : { state: "stopped" as const };
  if (daemon.state !== "running") {
    deps.print("  daemon: stopped — runtime state unavailable, showing saved config only");
    return 0;
  }
  deps.print(`  daemon: running (pid ${daemon.pid ?? "unknown"})`);

  // Daemon-context classification: the daemon runs this same CLI entry
  // with XACPX_DAEMON_RUN=1, which is exactly the supported shape.
  const runtime = classifyUpdateRuntime({
    entryPath: process.argv[1],
    daemonRun: true,
    supervised: isSupervisedEnv(process.env),
  });
  deps.print(`  runtime: ${runtime}`);
  const currentVersion = deps.readCurrentVersion?.() ?? "";
  let latestVersion: string | null = null;
  if (deps.fetchLatestVersion) {
    latestVersion = await deps.fetchLatestVersion("@ganglion/xacpx").catch(() => null);
  }
  deps.print(`  current version: ${currentVersion || "unknown"}`);
  deps.print(`  latest version: ${latestVersion ?? "unknown"}`);

  if (!enabled) {
    deps.print("  block reason: disabled");
  } else if (runtime === "dev") {
    deps.print("  block reason: dev");
  } else if (runtime !== "supported") {
    deps.print("  block reason: unsupported");
  } else if (window && !isHourInAutoUpdateWindow(new Date().getHours(), window)) {
    deps.print("  block reason: outside update window");
  } else if (!latestVersion || !isNewerRelease(currentVersion, latestVersion)) {
    deps.print("  block reason: not-available (no newer stable release found)");
  } else {
    deps.print("  block reason: daemon-evaluated each poll (idle quiet period and failure backoff run in the daemon)");
  }
  return 0;
}

/** Default local deps: ConfigStore reads/writes + the daemon controller. */
export async function defaultAutoUpdateCliDeps(input: {
  print: (line: string) => void;
  getDaemonState?: () => Promise<AutoUpdateDaemonState>;
  fetchLatestVersion?: (packageName: string) => Promise<string | null>;
  readCurrentVersion?: () => string;
}): Promise<AutoUpdateCliDeps> {
  const { ConfigStore } = await import("./config/config-store.js");
  const { ensureConfigExists } = await import("./config/ensure-config.js");
  const { getLatestNpmVersion } = await import("./cli-update.js");
  const { readVersion } = await import("./version.js");
  const configPath = resolveConfigPathForCurrentEnv();
  await ensureConfigExists(configPath);
  const store = new ConfigStore(configPath);
  return {
    loadConfig: () => store.load(),
    saveAutoUpdate: async (patch) => {
      const current = await store.load().catch(() => undefined);
      const section = current?.autoUpdate ?? {};
      const next = { ...section, ...patch };
      await store.setRawValue(["autoUpdate"], next);
    },
    getDaemonState: input.getDaemonState,
    fetchLatestVersion: input.fetchLatestVersion ?? ((name) => getLatestNpmVersion(name)),
    readCurrentVersion: input.readCurrentVersion ?? (() => readVersion()),
    print: input.print,
  };
}
