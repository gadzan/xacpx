import type { KernelPluginDefinition } from "../../plugin-host.js";
import { CLAUDE_PLUGINS_PLUGIN_ID } from "../official-ids.js";
import { claudePluginsPlugin, type ClaudePluginsPluginOptions } from "./plugin.js";

export { CLAUDE_PLUGINS_PLUGIN_ID } from "../official-ids.js";
export {
  CLAUDE_PLUGINS_RPC_PREFIX,
  claudePluginsPlugin,
  claudePluginsMarketplacesListRpc,
  claudePluginsMarketplacesAddRpc,
  claudePluginsMarketplacesSyncRpc,
  claudePluginsMarketplacesRemoveRpc,
  claudePluginsCatalogRpc,
  claudePluginsInspectRpc,
  claudePluginsInstallRpc,
  claudePluginsUpdateRpc,
  claudePluginsUninstallRpc,
  claudePluginsBindingsSetRpc,
  claudePluginsLocalClaudeScanRpc,
  type ClaudePluginsPluginOptions,
  type ClaudePluginsScanLocalFn,
} from "./plugin.js";

/** Official fragment definition for the 13th domain (single-fragment domain). */
export function officialClaudePluginsPluginDefinitions(
  options: ClaudePluginsPluginOptions,
): KernelPluginDefinition[] {
  const component = Object.assign(
    (ctx: Parameters<typeof claudePluginsPlugin>[0]) => claudePluginsPlugin(ctx, options),
    { inject: claudePluginsPlugin.inject },
  );
  return [
    {
      id: CLAUDE_PLUGINS_PLUGIN_ID,
      name: "Claude plugins",
      version: "1.0.0",
      component,
      rpcPrefixes: ["plugin.claude_plugins."],
    },
  ];
}
