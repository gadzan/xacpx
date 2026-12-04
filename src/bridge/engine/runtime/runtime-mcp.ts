import type { XacpxMcpServers } from "./runtime-adapter.js";

/**
 * Wave 2G owns MCP tools in the kernel registry. The retired coordinator
 * subprocess transport no longer contributes ACP MCP servers.
 */
export function buildRuntimeMcpServers(_input: {
  mcpCoordinatorSession?: string;
  mcpSourceHandle?: string;
  xacpxCommand?: string;
  baseEnv?: NodeJS.ProcessEnv;
}): XacpxMcpServers {
  return [];
}

export function normalizeMcpIdentity(input: { mcpCoordinatorSession?: string; mcpSourceHandle?: string }): { mcpCoordinatorSession?: string; mcpSourceHandle?: string } {
  return {
    ...(input.mcpCoordinatorSession ? { mcpCoordinatorSession: input.mcpCoordinatorSession } : {}),
    ...(input.mcpSourceHandle ? { mcpSourceHandle: input.mcpSourceHandle } : {}),
  };
}
