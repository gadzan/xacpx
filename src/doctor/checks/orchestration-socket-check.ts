import { homedir } from "node:os";
import { createDaemonController } from "../../daemon/create-daemon-controller";
import { isProcessAlive, resolveDaemonPaths, resolveRuntimeDirFromConfigPath, type DaemonPaths } from "../../daemon/daemon-files";
import { canConnectToEndpoint } from "../../orchestration/endpoint-probe";
import { resolveOrchestrationEndpoint, type OrchestrationIpcEndpoint } from "../../orchestration/orchestration-ipc";
import type { DoctorCheckResult } from "../doctor-types";
export type DaemonStatusSummary = { state: "stopped"; stale?: boolean } | { state: "running" | "indeterminate" | "already-running"; pid: number };
export interface OrchestrationSocketCheckOptions {
  home?: string;
  configPath?: string;
  resolveDaemonPaths?: (options: { home: string; runtimeDir?: string }) => DaemonPaths;
  getDaemonStatus?: (paths: DaemonPaths) => Promise<DaemonStatusSummary>;
  resolveOrchestrationEndpoint?: (runtimeDir: string) => OrchestrationIpcEndpoint;
  canConnectToEndpoint?: (path: string) => Promise<boolean>;
  processExecPath?: string;
  cliEntryPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  isProcessRunning?: (pid: number) => boolean;
}
export async function checkOrchestrationSocket(options: OrchestrationSocketCheckOptions = {}): Promise<DoctorCheckResult> {
  const home = options.home ?? process.env.HOME ?? homedir();
  const runtimeDir = options.configPath ? resolveRuntimeDirFromConfigPath(options.configPath) : undefined;
  const paths = (options.resolveDaemonPaths ?? resolveDaemonPaths)({
    home,
    ...(runtimeDir ? { runtimeDir } : {}),
  });
  const getDaemonStatus = options.getDaemonStatus ?? ((p) => defaultGetDaemonStatus(p, options));
  const probe = options.canConnectToEndpoint ?? canConnectToEndpoint;
  const resolveEndpoint = options.resolveOrchestrationEndpoint ?? ((dir) => resolveOrchestrationEndpoint(dir));
  let status: DaemonStatusSummary;
  try {
    status = await getDaemonStatus(paths);
  } catch (error) {
    return {
      id: "orchestration-socket",
      label: "Orchestration IPC",
      severity: "skip",
      summary: "daemon status could not be read",
      details: [`runtime dir: ${paths.runtimeDir}`, `error: ${formatError(error)}`],
    };
  }
  if (status.state === "stopped") {
    return {
      id: "orchestration-socket",
      label: "Orchestration IPC",
      severity: "skip",
      summary: "daemon stopped",
    };
  }
  let endpoint: OrchestrationIpcEndpoint;
  let reachable: boolean;
  try {
    endpoint = resolveEndpoint(paths.runtimeDir);
    reachable = await probe(endpoint.path);
  } catch (error) {
    return {
      id: "orchestration-socket",
      label: "Orchestration IPC",
      severity: "skip",
      summary: "orchestration IPC liveness could not be probed",
      details: [`runtime dir: ${paths.runtimeDir}`, `error: ${formatError(error)}`],
    };
  }
  if (reachable) {
    return {
      id: "orchestration-socket",
      label: "Orchestration IPC",
      severity: "pass",
      summary: "orchestration IPC is accepting connections",
      details: [`endpoint: ${endpoint.path}`],
    };
  }
  return {
    id: "orchestration-socket",
    label: "Orchestration IPC",
    severity: "fail",
    summary: "daemon is running but orchestration IPC is not accepting connections",
    details: [`endpoint: ${endpoint.path}`],
    suggestions: ["run: xacpx restart"],
  };
}
async function defaultGetDaemonStatus(paths: DaemonPaths, options: OrchestrationSocketCheckOptions): Promise<DaemonStatusSummary> {
  const controller = createDaemonController(paths, {
    processExecPath: options.processExecPath ?? process.execPath,
    cliEntryPath: options.cliEntryPath ?? process.argv[1] ?? "",
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    isProcessRunning: options.isProcessRunning ?? isProcessAlive,
  });
  return await controller.getStatus();
}
function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
