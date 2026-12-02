import { createAgentRegistry } from "../acp/agent-registry";
import type { AgentCommandRegistry } from "../config/agent-catalog";
import type { AppLogger } from "../logging/app-logger";

interface AcpxRuntime {
  createAgentRegistry(params?: { overrides?: Record<string, string> }): AgentCommandRegistry;
}

export interface AcpxAgentRegistryLoaderDeps {
  logger?: Pick<AppLogger, "error">;
  /** Test seam; production loads the native ACP base shipped in this package. */
  loadRuntime?: () => AcpxRuntime;
}

// The native ACP base replaces the upstream acpx runtime at this boundary.
const loadRuntime = (): AcpxRuntime => ({ createAgentRegistry });

/** Creates a lazy registry loader that caches both success and failure. */
export function createAcpxAgentRegistryLoader(
  deps: AcpxAgentRegistryLoaderDeps = {},
): () => AgentCommandRegistry | null {
  let cached: AgentCommandRegistry | null | undefined;
  return () => {
    if (cached !== undefined) return cached;
    try {
      cached = (deps.loadRuntime ?? loadRuntime)().createAgentRegistry();
    } catch (error) {
      cached = null;
      void deps.logger?.error(
        "transport.agent_registry.unavailable",
        "could not read acpx's agent registry; install hints fall back to probing the driver name, so an installed CLI may show as not detected",
        { error: error instanceof Error ? error.message : String(error) },
      );
    }
    return cached;
  };
}
