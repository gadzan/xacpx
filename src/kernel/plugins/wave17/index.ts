import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { collabBusPlugin, type CollabBusPluginOptions } from "./collab-bus-plugin.js";

export {
  COLLAB_BUS_PLUGIN_ID,
  OFFICIAL_WAVE17_PLUGIN_IDS,
} from "./ids.js";
export type {
  CollabEnvelope,
  CollabGraphEdge,
  CollabGraphNode,
  CollabMode,
  CollabStatus,
  CollabThreadKind,
  CollabVerdict,
} from "./ids.js";
export { collabBusPlugin, type CollabBusPluginOptions } from "./collab-bus-plugin.js";
export { CollabStore } from "./collab-store.js";

export interface OfficialWave17PluginsOptions {
  getInstanceId?: () => string;
  stateDir: string;
}

/** Wave 17 omni-directional collaboration bus block. */
export function officialWave17PluginDefinitions(options: OfficialWave17PluginsOptions): KernelPluginDefinition[] {
  const collab = Object.assign(
    (ctx: Context) => collabBusPlugin(ctx, {
      getInstanceId: options.getInstanceId,
      stateDir: options.stateDir,
    } satisfies CollabBusPluginOptions),
    { inject: collabBusPlugin.inject },
  );
  return [
    {
      id: "plugin-collab-bus",
      name: "Collaboration Bus",
      version: "1.0.0",
      component: collab,
      rpcPrefixes: ["plugin.collab."],
    },
  ];
}
