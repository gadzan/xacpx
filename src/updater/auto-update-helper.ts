/**
 * Detached auto-update helper entry (Wave 29 phase 2).
 *
 * Spawned by AutoUpdateService's default applier with one JSON argument:
 * `{ packageName, targetVersion, currentVersion, daemonPid, cliEntryPath,
 * execPath, cwd, resultFile }`.
 *
 * Order is load-bearing, especially on Windows where the running daemon's
 * files cannot be overwritten in-place:
 *   1. stop the old daemon process (and wait for it to exit),
 *   2. globally install the target version with npm or bun,
 *   3. launch the new daemon (`<execPath> <cliEntryPath> run` with
 *      `XACPX_DAEMON_RUN=1`).
 *
 * Rollback: if install or launch fails, reinstall `currentVersion` and
 * relaunch it, so a failed update never leaves the machine without a
 * daemon. The relaunched daemon is the old version again, so it cannot
 * observe the helper's exit code — instead the helper writes the outcome
 * to `resultFile` (runtime-dir state file) before exiting:
 * `{ targetVersion, currentVersion, status: "succeeded" | "failed",
 *   failureCount, nextRetryAtMs, updatedAtMs }`. The new daemon reads it
 * on startup and folds it into its failure ledger; the service never
 * infers success from the spawn.
 *
 * Every process-touching step is injectable through `runHelper` deps so
 * tests exercise the ordering without installing anything or stopping the
 * local daemon.
 */

import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { coreEnv } from "../runtime/core-env.js";
import { AUTO_UPDATE_BACKOFF_DELAY_MS } from "./auto-update-service.js";


export interface AutoUpdateHelperInput {
  packageName: string;
  targetVersion: string;
  /** Version installed before the update; rollback target on failure. */
  currentVersion: string;
  daemonPid: number;
  cliEntryPath: string;
  execPath: string;
  cwd: string;
  /** State file (runtime dir) the outcome is written to for the new daemon. */
  resultFile: string;
  /** Consecutive failures already recorded for this target (payload-driven). */
  priorFailureCount: number;
  env?: NodeJS.ProcessEnv;
}

/** Outcome written to `resultFile` before the helper exits. */
export interface AutoUpdateHelperResult {
  targetVersion: string;
  currentVersion: string;
  status: "succeeded" | "failed";
  /** Consecutive failures recorded for this target so far (0 on success). */
  failureCount: number;
  nextRetryAtMs: number | null;
  updatedAtMs: number;
}

export interface AutoUpdateHelperDeps {
  /** Stop a pid and wait until it is gone. Default: SIGTERM, then SIGKILL. */
  stopProcess?: (pid: number) => Promise<void>;
  /** Run the package manager install; resolves on exit code 0. */
  installPackage?: (spec: string) => Promise<void>;
  /** Launch the new daemon detached; resolves with its pid. */
  launchDaemon?: (input: { execPath: string; cliEntryPath: string; cwd: string; env: NodeJS.ProcessEnv }) => Promise<number>;
  /** Persist the outcome state file. Default writes JSON to resultFile. */
  writeResult?: (result: AutoUpdateHelperResult) => Promise<void>;
  /** Test-only override kept for direct runHelper callers; input wins. */
  priorFailureCount?: number;
  failureThreshold?: number;
  backoffDelayMs?: number;
  now?: () => number;
  packageManager?: "npm" | "bun";
  log?: (message: string) => void;
}

async function defaultWriteResult(resultFile: string, result: AutoUpdateHelperResult): Promise<void> {
  await mkdir(dirname(resultFile), { recursive: true });
  await writeFile(resultFile, `${JSON.stringify(result, null, 2)}\n`, "utf8");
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
export async function runHelper(input: AutoUpdateHelperInput, deps: AutoUpdateHelperDeps = {}): Promise<AutoUpdateHelperResult> {
  const log = deps.log ?? defaultLog;
  const stopProcess = deps.stopProcess ?? defaultStopProcess;
  const manager = deps.packageManager ?? (coreEnv("PACKAGE_MANAGER")?.trim().toLowerCase() === "bun" ? "bun" : "npm");
  const installPackage = deps.installPackage ?? ((spec: string) => runInstall(manager, spec));
  const launchDaemon = deps.launchDaemon ?? defaultLaunchDaemon;
  const writeResult = deps.writeResult ?? ((result: AutoUpdateHelperResult) => defaultWriteResult(input.resultFile, result));
  const now = deps.now ?? (() => Date.now());
  const failureThreshold = deps.failureThreshold ?? 3;
  const backoffDelayMs = deps.backoffDelayMs ?? AUTO_UPDATE_BACKOFF_DELAY_MS;
  const env = input.env ?? process.env;
  const spec = `${input.packageName}@${input.targetVersion}`;

  const writeOutcome = async (result: AutoUpdateHelperResult): Promise<AutoUpdateHelperResult> => {
    try {
      await writeResult(result);
    } catch (error) {
      log(`failed to write auto-update result file: ${error instanceof Error ? error.message : String(error)}`);
    }
    return result;
  };

  const priorFailureCount = typeof input.priorFailureCount === "number" && Number.isFinite(input.priorFailureCount)
    ? Math.max(0, input.priorFailureCount)
    : (deps.priorFailureCount ?? 0);
  const writeFailure = async (error: unknown): Promise<AutoUpdateHelperResult> => {
    const failureCount = priorFailureCount + 1;
    return writeOutcome({
      targetVersion: input.targetVersion,
      currentVersion: input.currentVersion,
      status: "failed",
      failureCount,
      nextRetryAtMs: failureCount >= failureThreshold ? now() + backoffDelayMs : null,
      updatedAtMs: now(),
    }).then((result) => {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { autoUpdateResult: result });
    });
  };

  log(`stopping daemon pid ${input.daemonPid}`);
  try {
    await stopProcess(input.daemonPid);
  } catch (error) {
    // The old daemon is still running on the old version: no install, no
    // rollback, no launch. Record the failure through the same ledger
    // write as an install failure so repeated stop failures back off
    // instead of respawning the helper every round.
    log(`stopping daemon pid ${input.daemonPid} failed: ${error instanceof Error ? error.message : String(error)}`);
    return await writeFailure(error);
  }

  try {
    log(`installing ${spec} with ${manager}`);
    await installPackage(spec);
    const pid = await launchDaemon({ execPath: input.execPath, cliEntryPath: input.cliEntryPath, cwd: input.cwd, env });
    if (!pid) throw new Error("launched daemon has no pid");
    log(`launched new daemon pid ${pid}`);
    return await writeOutcome({
      targetVersion: input.targetVersion,
      currentVersion: input.currentVersion,
      status: "succeeded",
      failureCount: 0,
      nextRetryAtMs: null,
      updatedAtMs: now(),
    });
  } catch (error) {
    log(`update to ${spec} failed: ${error instanceof Error ? error.message : String(error)}; rolling back`);
    // Rollback (reinstall currentVersion, then relaunch) is best-effort: a
    // rollback failure must never swallow the outcome write below, or the
    // failure ledger would never advance.
    let rollbackError: unknown;
    try {
      if (input.currentVersion && input.currentVersion !== input.targetVersion) {
        const rollbackSpec = `${input.packageName}@${input.currentVersion}`;
        await installPackage(rollbackSpec);
      }
      const pid = await launchDaemon({ execPath: input.execPath, cliEntryPath: input.cliEntryPath, cwd: input.cwd, env });
      if (!pid) throw new Error("rollback daemon has no pid");
    } catch (rollbackFailure) {
      rollbackError = rollbackFailure;
      log(`rollback after ${spec} failure also failed: ${rollbackFailure instanceof Error ? rollbackFailure.message : String(rollbackFailure)}`);
    }
    const result = await writeOutcome({
      targetVersion: input.targetVersion,
      currentVersion: input.currentVersion,
      status: "failed",
      failureCount: priorFailureCount + 1,
      nextRetryAtMs: priorFailureCount + 1 >= failureThreshold ? now() + backoffDelayMs : null,
      updatedAtMs: now(),
    });
    const failure = rollbackError ?? error;
    throw Object.assign(failure instanceof Error ? failure : new Error(String(failure)), { autoUpdateResult: result });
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
