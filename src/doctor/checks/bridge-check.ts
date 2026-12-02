import { loadConfig } from "../../config/load-config";
import type { AppConfig } from "../../config/types";
import { resolveBridgeEntryPath, resolveRuntimePaths, type RuntimePaths } from "../../main";
import {
  spawnBridgeClient,
  type ManagedBridgeClient,
} from "../../transport/bridge/bridge-client";
import type { DoctorCheckResult } from "../doctor-types";

export interface BridgeCheckOptions {
  verbose?: boolean;
  cwd?: string;
  resolveRuntimePaths?: () => RuntimePaths;
  loadConfig?: (configPath: string) => Promise<AppConfig>;
  resolveBridgeEntryPath?: () => string;
  spawnBridgeClient?: (options: {
    bridgeEntryPath?: string;
    cwd?: string;
    permissionMode?: string;
    nonInteractivePermissions?: string;
  }) => Promise<ManagedBridgeClient>;
}

export async function checkBridge(options: BridgeCheckOptions = {}): Promise<DoctorCheckResult> {
  const runtimePaths = (options.resolveRuntimePaths ?? resolveRuntimePaths)();

  try {
    const config = await (options.loadConfig ?? loadConfig)(runtimePaths.configPath);
    const bridgeEntryPath = (options.resolveBridgeEntryPath ?? resolveBridgeEntryPath)();
    const client = await (options.spawnBridgeClient ?? spawnBridgeClient)({
      bridgeEntryPath,
      cwd: options.cwd ?? process.cwd(),
      permissionMode: config.transport.permissionMode,
      nonInteractivePermissions: config.transport.nonInteractivePermissions,
    });

    try {
      return {
        id: "bridge",
        label: "Bridge",
        severity: "pass",
        summary: "bridge responded to ping",
        details: buildDetails(bridgeEntryPath, options.verbose),
        metadata: { bridgeEntryPath },
      };
    } finally {
      await client.dispose();
    }
  } catch (error) {
    return {
      id: "bridge",
      label: "Bridge",
      severity: "fail",
      summary: "bridge startup failed",
      details: [`config path: ${runtimePaths.configPath}`, `error: ${formatError(error)}`],
    };
  }
}

function buildDetails(bridgeEntryPath: string, verbose?: boolean): string[] | undefined {
  const details = [`bridge entry: ${bridgeEntryPath}`];
  if (verbose) details.push("engine: native ACP runtime (single engine)");
  return details;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
