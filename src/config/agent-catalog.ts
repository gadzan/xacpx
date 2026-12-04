import type { AppConfig } from "./types";
import { listAgentTemplates } from "./agent-templates";
import { isExecutableOnPath } from "./local-agent-bin";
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
}
function probeTarget(command: string | string[]): string {
  if (Array.isArray(command)) {
    return command[0] ?? "";
  }
  return command.trim().split(/\s+/)[0] ?? "";
}
export function listAgentCatalog(config: AppConfig, { registry, probe = (binary) => isExecutableOnPath(binary) }: ListAgentCatalogOptions): AgentCatalogEntry[] {
  const agents = config.agents ?? {};
  const driverConfigured = (driver: string): boolean => Object.entries(agents).some(([name, a]) => name === driver || a.driver === driver);
  return listAgentTemplates().map((driver) => {
    const binary = probeTarget(registry?.resolve(driver) ?? driver);
    const installed: AgentCatalogEntry["installed"] = binary === "npx" || binary === "uvx" ? "builtin" : probe(binary) ? "yes" : "unknown";
    return { driver, configured: driverConfigured(driver), installed };
  });
}
