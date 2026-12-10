import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { agentLifecyclePlugin, type AgentLifecyclePluginOptions } from "./agent-lifecycle-plugin.js";

export {
  AGENT_LIFECYCLE_PLUGIN_ID,
  OFFICIAL_WAVE21_AGENT_LIFECYCLE_PLUGIN_IDS,
} from "./ids.js";
export type {
  AgentDiagnosticItem,
  AgentDiagnosticLevel,
  AgentLifecycleAction,
  AgentLifecycleJob,
  AgentLifecycleJobStatus,
  AgentLifecycleRecord,
  AgentLifecycleSource,
  AgentLifecycleStatus,
  AgentPackageManager,
  AgentPackageSpec,
  AgentSuggestedAction,
  NpmLatestFetcher,
} from "./ids.js";
export { agentLifecyclePlugin, type AgentLifecyclePluginOptions } from "./agent-lifecycle-plugin.js";
export { AgentLifecycleStore } from "./lifecycle-store.js";
export { getAgentPackageSpec, listManagedDrivers } from "./catalog.js";

/** Wave 21 agent lifecycle: allow-listed detection, version probes, health
 *  diagnostics, and controlled install/upgrade for agent CLIs. */
export function officialWave21AgentLifecyclePluginDefinitions(
  options: AgentLifecyclePluginOptions = {},
): KernelPluginDefinition[] {
  const component = Object.assign(
    (ctx: Context) => agentLifecyclePlugin(ctx, options),
    { inject: agentLifecyclePlugin.inject },
  );
  return [
    {
      id: "plugin-agent-lifecycle",
      name: "Agent Lifecycle",
      version: "1.0.0",
      component,
      rpcPrefixes: ["plugin.agent_lifecycle."],
    },
  ];
}
