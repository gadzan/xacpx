import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { agentNetPlugin, type AgentNetPluginOptions } from "./agent-net-plugin.js";

export {
  AGENT_NET_PLUGIN_ID,
  OFFICIAL_WAVE19_AGENT_NET_PLUGIN_IDS,
} from "./ids.js";
export type {
  AgentNetDispatch,
  AgentNetInvitation,
  AgentNetMessage,
  AgentNetPath,
  AgentNetPeer,
  AgentNetProbeRecord,
  AgentNetTelemetry,
  DispatchStatus,
  InvitationScope,
} from "./ids.js";
export {
  agentNetPlugin,
  type AgentNetDispatcher,
  type AgentNetPluginOptions,
  type AgentNetProber,
  type AgentNetProbeResult,
} from "./agent-net-plugin.js";
export { AgentNetStore } from "./agent-net-store.js";

export interface OfficialWave19AgentNetPluginsOptions extends AgentNetPluginOptions {
  stateDir?: string;
}

/** Wave 19 Agent Net block: peer directory, path probing, cross-device messages,
 *  remote dispatch, and sharing invitations. */
export function officialWave19AgentNetPluginDefinitions(
  options: OfficialWave19AgentNetPluginsOptions = {},
): KernelPluginDefinition[] {
  const component = Object.assign(
    (ctx: Context) => agentNetPlugin(ctx, options),
    { inject: agentNetPlugin.inject },
  );
  return [
    {
      id: "plugin-agent-net",
      name: "Agent Net",
      version: "1.0.0",
      component,
      rpcPrefixes: ["plugin.agent_net."],
    },
  ];
}
