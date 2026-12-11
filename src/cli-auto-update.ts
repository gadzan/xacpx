// Local operator CLI for the daemon idle auto-update policy.
//
// `xacpx auto-update status|enable|disable [--window 03:00+2h]`
//
// Writes go through the ConfigStore's locked raw patch path
// (`updateAutoUpdate`, the updateTransport shape): the patch merges
// into the stored `autoUpdate` object under the same private file
// lock, so unknown/custom fields and sibling sections survive and a
// concurrent Web single-field write cannot be clobbered by a stale
// whole-section rewrite. The daemon service re-reads config every
// poll round, so a write here is hot with no restart and no second
// permission model. `disable` always succeeds; runtime support is
// never a precondition for turning the policy off.
//
// `status` is read-only and never initializes a missing config. It
// shows the saved policy from disk and daemon liveness (with PID)
// from the same controller `xacpx status` uses. This installation
// has no CLI-to-daemon RPC channel — the kernel RPC gateway is
// in-process only, and booting a temporary kernel here would
// evaluate this CLI process, not the running daemon (an older daemon
// behind a newer CLI, or a source-tree CLI against an installed
// daemon, would print confidently wrong runtime/version/block-reason
// values). So status reports the daemon's running version and block
// reason as unavailable rather than guessing them, and a controller
// query failure is reported as indeterminate, never as stopped.

import type { AppConfig } from "./config/types.js";
import { autoUpdateEnabled, autoUpdateQuietPeriodSeconds } from "./config/types.js";
import { resolveConfigPathForCurrentEnv } from "./config/config-path.js";
import {
  parseAutoUpdateWindow,
  type AutoUpdateWindow,
} from "@ganglion/xacpx-relay-protocol/auto-update";

export type AutoUpdateCliCommand = "status" | "enable" | "disable";

export type AutoUpdateDaemonProbe =
  | { state: "running"; pid: number }
  | { state: "stopped"; stale?: boolean }
  | { state: "indeterminate"; pid: number; reason: string };

export interface AutoUpdateCliDeps {
  /** Load persisted config without initializing a missing file. */
  loadConfig: () => Promise<AppConfig>;
  /** Atomically patch the autoUpdate section under the store lock. */
  saveAutoUpdate: (patch: { enabled?: boolean; window?: AutoUpdateWindow | null; quietPeriodSeconds?: number }) => Promise<void>;
  /** Daemon liveness via the same controller `xacpx status` uses. */
  getDaemonState?: () => Promise<AutoUpdateDaemonProbe>;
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

  const config = await deps.loadConfig().catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return {} as AppConfig;
    throw error;
  });
  const section = config.autoUpdate;
  const enabled = autoUpdateEnabled(config);
  const window = parseAutoUpdateWindow(section?.window ?? null);
  const quiet = autoUpdateQuietPeriodSeconds(config);
  deps.print("Idle auto-update");
  deps.print(`  enabled: ${enabled ? "yes" : "no"}`);
  deps.print(`  window: ${formatWindow(window)}`);
  deps.print(`  quiet period: ${quiet}s`);

  const daemon = deps.getDaemonState ? await deps.getDaemonState().catch((error: unknown) => ({
    state: "indeterminate" as const,
    pid: 0,
    reason: `daemon status query failed: ${error instanceof Error ? error.message : String(error)}`,
  })) : { state: "stopped" as const };
  if (daemon.state === "running") {
    deps.print(`  daemon: running (pid ${daemon.pid})`);
    // No trusted CLI->daemon channel exists in this installation, so
    // the daemon's own version/runtime/block reason cannot be read
    // from here without guessing. Say so plainly.
    deps.print("  running version: unavailable (no local daemon channel; not guessed from this CLI)");
    deps.print("  runtime: unavailable (no local daemon channel)");
    deps.print("  block reason: unavailable (evaluated by the daemon each poll)");
  } else if (daemon.state === "indeterminate") {
    deps.print(`  daemon: indeterminate (pid ${daemon.pid}, ${daemon.reason}) — runtime state unavailable`);
  } else {
    deps.print("  daemon: stopped — runtime state unavailable, showing saved config only");
  }
  return 0;
}

/** Default local deps: ConfigStore reads/writes + the daemon controller probe. */
export async function defaultAutoUpdateCliDeps(input: {
  print: (line: string) => void;
  getDaemonState?: () => Promise<AutoUpdateDaemonProbe>;
}): Promise<AutoUpdateCliDeps> {
  const { ConfigStore } = await import("./config/config-store.js");
  const configPath = resolveConfigPathForCurrentEnv();
  const store = new ConfigStore(configPath);
  return {
    // Read-only: loadConfig tolerates a missing file (defaults) and
    // must not create one — status never initializes config.
    loadConfig: () => store.load(),
    saveAutoUpdate: async (patch) => {
      await store.updateAutoUpdate(patch);
    },
    getDaemonState: input.getDaemonState,
    print: input.print,
  };
}
