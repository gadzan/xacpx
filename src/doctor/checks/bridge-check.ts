import { loadConfig } from "../../config/load-config";
import type { AppConfig } from "../../config/types";
import { resolveRuntimePaths, type RuntimePaths } from "../../main";
import type { DoctorCheckResult } from "../doctor-types";

export interface BridgeCheckOptions {
  verbose?: boolean;
  cwd?: string;
  resolveRuntimePaths?: () => RuntimePaths;
  loadConfig?: (configPath: string) => Promise<AppConfig>;
}

/**
 * The former Bridge host process no longer exists: sessions run in the daemon
 * against the in-process RuntimeEngine. Keep the check id for stable doctor
 * output, but verify the configuration this engine will consume.
 */
export async function checkBridge(options: BridgeCheckOptions = {}): Promise<DoctorCheckResult> {
  const runtimePaths = (options.resolveRuntimePaths ?? resolveRuntimePaths)();
  try {
    const config = await (options.loadConfig ?? loadConfig)(runtimePaths.configPath);
    return {
      id: "bridge",
      label: "Runtime",
      severity: "pass",
      summary: "in-process runtime configured",
      details: [
        `config path: ${runtimePaths.configPath}`,
        `permission mode: ${config.transport.permissionMode}`,
        ...(options.verbose ? ["engine: native ACP runtime (in-process)"] : []),
      ],
    };
  } catch (error) {
    return {
      id: "bridge",
      label: "Runtime",
      severity: "fail",
      summary: "runtime configuration failed",
      details: [`config path: ${runtimePaths.configPath}`, `error: ${formatError(error)}`],
    };
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
