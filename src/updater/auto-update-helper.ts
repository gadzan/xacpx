/**
 * Detached auto-update helper entry (Wave 29 phase 2).
 *
 * Spawned by AutoUpdateService's default applier with one JSON argument:
 * `{ packageName, targetVersion, daemonPid, cliEntryPath, execPath, cwd }`.
 *
 * Order is load-bearing, especially on Windows where the running daemon's
 * files cannot be overwritten in-place:
 *   1. stop the old daemon process (and wait for it to exit),
 *   2. globally install the target version with npm or bun,
 *   3. launch the new daemon (`<execPath> <cliEntryPath> run` with
 *      `XACPX_DAEMON_RUN=1`).
 *
 * Rollback: if install or launch fails, reinstall the previously installed
 * version (when known) and relaunch it, so a failed update never leaves the
 * machine without a daemon. The helper exits non-zero on unrecoverable
 * failure; the service-side ledger records the failure per target version.
 *
 * Every process-touching step is injectable through `runHelper` deps so
 * tests exercise the ordering without installing anything or stopping the
 * local daemon.
 */

import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";

import { coreEnv } from "../runtime/core-env.js";


export interface AutoUpdateHelperInput {
  packageName: string;
  targetVersion: string;
  currentVersion?: string;
  daemonPid: number;
  cliEntryPath: string;
  execPath: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

export interface AutoUpdateHelperDeps {
  /** Stop a pid and wait until it is gone. Default: SIGTERM, then SIGKILL. */
  stopProcess?: (pid: number) => Promise<void>;
  /** Run the package manager install; resolves on exit code 0. */
  installPackage?: (spec: string) => Promise<void>;
  /** Launch the new daemon detached; resolves with its pid. */
  launchDaemon?: (input: { execPath: string; cliEntryPath: string; cwd: string; env: NodeJS.ProcessEnv }) => Promise<number>;
  packageManager?: "npm" | "bun";
  log?: (message: string) => void;
}

function defaultLog(message: string): void {
  process.stderr.write(`[xacpx-auto-update] ${message}\n`);
}

function spawnUsesShell(): boolean {
  // npm/bun resolve to .cmd shims on Windows; Node refuses batch files
  // without a shell (same pattern as cli-update.ts). Specs passed here are
  // `<package>@<version>` with no spaces or shell metacharacters.
  return process.platform === "win32";
}

async function defaultStopProcess(pid: number): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const alive = (): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!alive()) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // already gone
  }
  const deadline = Date.now() + 10_000;
  while (alive() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (alive()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
    const killDeadline = Date.now() + 5_000;
    while (alive() && Date.now() < killDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (alive()) throw new Error(`daemon pid ${pid} did not stop`);
}

function packageManagerCommand(manager: "npm" | "bun", spec: string): { command: string; args: string[] } {
  return manager === "bun"
    ? { command: "bun", args: ["add", "-g", spec] }
    : { command: "npm", args: ["install", "-g", spec] };
}

async function runInstall(manager: "npm" | "bun", spec: string): Promise<void> {
  const { command, args } = packageManagerCommand(manager, spec);
  await new Promise<void>((resolve, reject) => {
    const child: ChildProcess = spawn(command, args, { stdio: "inherit", shell: spawnUsesShell() });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited with code ${code ?? 1}`));
    });
  });
}

async function defaultLaunchDaemon(input: { execPath: string; cliEntryPath: string; cwd: string; env: NodeJS.ProcessEnv }): Promise<number> {
  const child = spawn(input.execPath, [input.cliEntryPath, "run"], {
    detached: true,
    stdio: "ignore",
    cwd: input.cwd,
    env: { ...input.env, XACPX_DAEMON_RUN: "1" },
  });
  child.unref();
  return child.pid ?? 0;
}

/**
 * Execute stop → install → relaunch, with rollback to the previous version
 * on install/launch failure. Returns normally only when a daemon (new, or
 * rolled-back old) has been launched.
 */
export async function runHelper(input: AutoUpdateHelperInput, deps: AutoUpdateHelperDeps = {}): Promise<void> {
  const log = deps.log ?? defaultLog;
  const stopProcess = deps.stopProcess ?? defaultStopProcess;
  const manager = deps.packageManager ?? (coreEnv("PACKAGE_MANAGER")?.trim().toLowerCase() === "bun" ? "bun" : "npm");
  const installPackage = deps.installPackage ?? ((spec: string) => runInstall(manager, spec));
  const launchDaemon = deps.launchDaemon ?? defaultLaunchDaemon;
  const env = input.env ?? process.env;
  const spec = `${input.packageName}@${input.targetVersion}`;

  log(`stopping daemon pid ${input.daemonPid}`);
  await stopProcess(input.daemonPid);

  try {
    log(`installing ${spec} with ${manager}`);
    await installPackage(spec);
    const pid = await launchDaemon({ execPath: input.execPath, cliEntryPath: input.cliEntryPath, cwd: input.cwd, env });
    if (!pid) throw new Error("launched daemon has no pid");
    log(`launched new daemon pid ${pid}`);
    return;
  } catch (error) {
    log(`update to ${spec} failed: ${error instanceof Error ? error.message : String(error)}; rolling back`);
    if (input.currentVersion && input.currentVersion !== input.targetVersion) {
      const rollbackSpec = `${input.packageName}@${input.currentVersion}`;
      await installPackage(rollbackSpec);
    }
    const pid = await launchDaemon({ execPath: input.execPath, cliEntryPath: input.cliEntryPath, cwd: input.cwd, env });
    if (!pid) throw new Error("rollback daemon has no pid");
    throw error instanceof Error ? error : new Error(String(error));
  }
}

async function main(): Promise<void> {
  const raw = process.argv[2];
  if (!raw) {
    process.stderr.write("[xacpx-auto-update] missing helper input\n");
    process.exit(2);
  }
  const input = JSON.parse(raw) as AutoUpdateHelperInput;
  await runHelper(input);
}

const isDirectRun = process.argv[1] && import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}`;
if (isDirectRun) {
  main().catch((error) => {
    process.stderr.write(`[xacpx-auto-update] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
