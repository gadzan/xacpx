import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { seamlessSwitchPlugin, type SeamlessSwitchPluginOptions } from "./seamless-switch-plugin.js";

export {
  SEAMLESS_SWITCH_PLUGIN_ID,
  OFFICIAL_WAVE20_SEAMLESS_SWITCH_PLUGIN_IDS,
  DEFAULT_SEAMLESS_SWITCH_POLICY,
} from "./ids.js";
export type {
  HandoffHistoryStatus,
  HandoffMode,
  HandoffReason,
  ParkedSessionRecord,
  SeamlessSwitchPolicy,
  SwitchHistoryEntry,
  SwitchPreviewResult,
} from "./ids.js";
export { buildHandoff, cleanHandoffMessageText } from "./handoff-builder.js";
export type { BuiltHandoff, HandoffMessage } from "./handoff-builder.js";
export { seamlessSwitchPlugin, type SeamlessSwitchPluginOptions } from "./seamless-switch-plugin.js";
export { SeamlessSwitchStore } from "./seamless-switch-store.js";

export interface OfficialWave20SeamlessSwitchPluginsOptions extends SeamlessSwitchPluginOptions {
  stateDir?: string;
}

/** Wave 20 seamless engine switching: per-engine parked sessions with native,
 *  delta, and full handoffs on the same thread. */
export function officialWave20SeamlessSwitchPluginDefinitions(
  options: OfficialWave20SeamlessSwitchPluginsOptions = {},
): KernelPluginDefinition[] {
  const component = Object.assign(
    (ctx: Context) => seamlessSwitchPlugin(ctx, options),
    { inject: seamlessSwitchPlugin.inject },
  );
  return [
    {
      id: "plugin-seamless-switch",
      name: "Seamless Switch",
      version: "1.0.0",
      component,
      rpcPrefixes: ["plugin.seamless_switch."],
    },
  ];
}
