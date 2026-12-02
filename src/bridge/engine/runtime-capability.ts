import { statSync } from "node:fs";
import { XACPX_CORE_VERSION } from "../../version";
import { RuntimeEngine, defaultWorkerEntryCandidates } from "./runtime-engine";
import type { BridgeEngineCapabilities } from "../../transport/acpx-bridge/acpx-bridge-protocol";

export interface ProbeEngineCapabilitiesOptions {
  workerEntryPath?: string;
  loadRuntime?: () => Promise<unknown> | unknown;
  loadAcpxVersion?: () => Promise<string | undefined> | string | undefined;
  createRuntimeEngine?: (options: unknown) => unknown;
}

function fileExists(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export async function probeEngineCapabilities(
  options: ProbeEngineCapabilitiesOptions = {},
): Promise<BridgeEngineCapabilities> {
  let acpxVersion: string | undefined;
  if (options.loadAcpxVersion) {
    try {
      acpxVersion = await options.loadAcpxVersion();
    } catch {
      acpxVersion = undefined;
    }
  } else {
    acpxVersion = XACPX_CORE_VERSION;
  }

  let runtimeMod: Record<string, unknown> | null = null;
  try {
    if (options.loadRuntime) {
      runtimeMod = (await options.loadRuntime()) as Record<string, unknown>;
    } else {
      const [runtime, sessionStore, agentRegistry, modelInspector] = await Promise.all([
        import("../../acp/native-acp-runtime"),
        import("../../acp/acp-session-store"),
        import("../../acp/agent-registry"),
        import("../../acp/acp-model-inspector"),
      ]);
      runtimeMod = {
        createNativeAcpRuntime: runtime.createNativeAcpRuntime,
        AcpSessionStore: sessionStore.AcpSessionStore,
        createAgentRegistry: agentRegistry.createAgentRegistry,
        inspectNativeAcpModels: modelInspector.inspectNativeAcpModels,
      };
    }
  } catch (error) {
    return {
      runtimeAvailable: false,
      runtimeImportOk: false,
      contractProbeOk: false,
      acpxVersion,
      reason: `native ACP base import failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (!runtimeMod || typeof runtimeMod !== "object") {
    return {
      runtimeAvailable: false,
      runtimeImportOk: false,
      contractProbeOk: false,
      acpxVersion,
      reason: "native ACP base export is not an object",
    };
  }

  const missingExports: string[] = [];
  if (typeof runtimeMod.createNativeAcpRuntime !== "function") missingExports.push("createNativeAcpRuntime");
  if (typeof runtimeMod.AcpSessionStore !== "function") missingExports.push("AcpSessionStore");
  if (typeof runtimeMod.createAgentRegistry !== "function") missingExports.push("createAgentRegistry");
  if (typeof runtimeMod.inspectNativeAcpModels !== "function") missingExports.push("inspectNativeAcpModels");

  if (missingExports.length > 0) {
    return {
      runtimeAvailable: false,
      runtimeImportOk: true,
      contractProbeOk: false,
      acpxVersion,
      reason: `native ACP base contract check failed: missing required exports [${missingExports.join(", ")}]`,
    };
  }

  try {
    const workerExists = options.workerEntryPath
      ? fileExists(options.workerEntryPath)
      : defaultWorkerEntryCandidates().some((p) => fileExists(p));

    if (!workerExists) {
      return {
        runtimeAvailable: false,
        runtimeImportOk: true,
        contractProbeOk: true,
        acpxVersion,
        reason: "runtime worker entry not found or not built",
      };
    }

    if (options.createRuntimeEngine) {
      options.createRuntimeEngine({
        permissionMode: "approve-all",
        ...(options.workerEntryPath ? { workerEntryPath: options.workerEntryPath } : {}),
      });
    } else {
      new RuntimeEngine({
        permissionMode: "approve-all",
        ...(options.workerEntryPath ? { workerEntryPath: options.workerEntryPath } : {}),
      });
    }
  } catch (error) {
    return {
      runtimeAvailable: false,
      runtimeImportOk: true,
      contractProbeOk: false,
      acpxVersion,
      reason: `RuntimeEngine construction failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return {
    runtimeAvailable: true,
    runtimeImportOk: true,
    contractProbeOk: true,
    acpxVersion,
  };
}
