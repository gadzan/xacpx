import type { AppConfig } from "./types";
import { listAgentTemplates } from "./agent-templates";
import { isExecutableOnPath } from "./local-agent-bin";
import { antigravityLegacyBinary } from "../acp/antigravity";
export interface AgentCatalogEntry {
  driver: string;
  configured: boolean;
  installed: "builtin" | "yes" | "unknown";
}
export interface AgentCommandRegistry {
  resolve(driver: string): string | string[];
}
export interface ListAgentCatalogOptions {
  registry: AgentCommandRegistry | null;
  probe?: (binary: string) => boolean;
  platform?: NodeJS.Platform;
}
function probeTarget(command: string | string[]): string {
  if (Array.isArray(command)) {
    return command[0] ?? "";
  }
  return command.trim().split(/\s+/)[0] ?? "";
}
function explicitAntigravityTarget(config: AppConfig): string | undefined {
  for (const agent of Object.values(config.agents ?? {})) {
    if (agent.driver !== "antigravity") continue;
    if (agent.argv?.length) return agent.argv[0]?.trim() || undefined;
    const command = agent.command?.trim();
    if (command) return probeTarget(command);
  }
  return undefined;
}

export function listAgentCatalog(
  config: AppConfig,
  {
    registry,
    probe = (binary) => isExecutableOnPath(binary),
    platform = process.platform,
  }: ListAgentCatalogOptions,
): AgentCatalogEntry[] {
  const agents = config.agents ?? {};
  const driverConfigured = (driver: string): boolean => Object.entries(agents).some(([name, a]) => name === driver || a.driver === driver);
  return listAgentTemplates().map((driver) => {
    const explicitAntigravity = driver === "antigravity" ? explicitAntigravityTarget(config) : undefined;
    const binary = explicitAntigravity
      ?? (registry ? probeTarget(registry.resolve(driver)) : driver === "antigravity" ? "agy" : driver);
    let installed: AgentCatalogEntry["installed"] = binary === "npx" || binary === "uvx" ? "builtin" : probe(binary) ? "yes" : "unknown";
    if (driver === "antigravity" && explicitAntigravity === undefined && installed === "unknown") {
      const legacy = antigravityLegacyBinary(platform);
      if (legacy !== binary && probe(legacy)) installed = "yes";
    }
    return { driver, configured: driverConfigured(driver), installed };
  });
}
