export { attachmentsPlugin } from "./attachments-plugin.js";
export type { AttachmentsPluginOptions } from "./attachments-plugin.js";
export { desktopPlugin } from "./desktop-plugin.js";
export type { DesktopHost, DesktopPluginOptions, DesktopStream } from "./desktop-plugin.js";
export { filesPlugin } from "./files-plugin.js";
export type { FilesPluginOptions } from "./files-plugin.js";
export { McpPlugin } from "./mcp-plugin.js";
export type { McpToolContext, McpToolHandler, McpToolResult, McpToolSpec } from "./mcp-plugin.js";
export { pluginMarket } from "./market-plugin.js";
export { nativeSessionsPlugin } from "./native-sessions-plugin.js";
export type { NativeSessionsPluginOptions } from "./native-sessions-plugin.js";
export type {
  InstalledPluginInfo,
  InstalledPluginRecord,
  PluginInstallSource,
  PluginMarketApi,
  PluginMarketItem,
  PluginMarketPluginOptions,
  PluginRegistry,
  XacpxPluginManifest,
} from "./market-plugin.js";
export { webShellPlugin } from "./web-shell-plugin.js";
export type { WebShellPluginOptions } from "./web-shell-plugin.js";
export { remotePlugin } from "./remote-plugin.js";
export type { RemoteAgent, RemotePluginOptions } from "./remote-plugin.js";
export { runtimePlugin } from "./runtime-plugin.js";
export type { RuntimePluginOptions } from "./runtime-plugin.js";
export { schedulerPlugin } from "./scheduler-plugin.js";
export type { ScheduleTrigger, SchedulerPluginOptions } from "./scheduler-plugin.js";
export { settingsPlugin } from "./settings-plugin.js";
export type { SettingsPluginOptions, SettingsScope, SettingsStore } from "./settings-plugin.js";
export { usagePlugin } from "./usage-plugin.js";
export type { UsagePluginOptions } from "./usage-plugin.js";
export {
  BOT_LIFECYCLE_PLUGIN_ID,
  GROUP_ORCHESTRATOR_PLUGIN_ID,
  OFFICIAL_WAVE3_PLUGIN_IDS,
  TOPIC_MANAGER_PLUGIN_ID,
  TRACE_PLUGIN_ID,
  WORKTREE_PLUGIN_ID,
  officialWave3PluginDefinitions,
} from "./wave3/index.js";
export {
  FILES_EXPLORER_PLUGIN_ID,
  GIT_PLUGIN_ID,
  INSTANCE_ADMIN_PLUGIN_ID,
  OFFICIAL_WAVE4_PLUGIN_IDS,
  TERMINAL_SESSION_PLUGIN_ID,
  officialWave4PluginDefinitions,
} from "./wave4/index.js";
export type { OfficialWave4PluginsOptions } from "./wave4/index.js";
export {
  COLLAB_BUS_PLUGIN_ID,
  OFFICIAL_WAVE17_PLUGIN_IDS,
  officialWave17PluginDefinitions,
} from "./wave17/index.js";
export type { OfficialWave17PluginsOptions } from "./wave17/index.js";
export {
  OFFICIAL_TEAM_PLUGIN_IDS,
  TEAM_INTERNAL_USAGE,
  TEAM_PLUGIN_ID,
  officialTeamPluginDefinitions,
  teamPlugin,
} from "./team/index.js";
export type {
  OfficialTeamPluginsOptions,
  TeamGoal,
  TeamPluginOptions,
  TeamRole,
  TeamRoleExecution,
  TeamRoleInput,
} from "./team/index.js";
export {
  OFFICIAL_RUN_RECEIPTS_PLUGIN_IDS,
  RUN_RECEIPTS_PLUGIN_ID,
  officialRunReceiptsPluginDefinitions,
  runReceiptsPlugin,
} from "./run-receipts/index.js";
export type {
  OfficialRunReceiptsPluginsOptions,
  RunReceipt,
  RunReceiptsPluginOptions,
  RunReceiptStatus,
  RunReceiptTaskScope,
  RunReceiptTaskVerifier,
  RunReceiptTestProvider,
  RunReceiptTestProviderInput,
  RunReceiptTestProviderResult,
  RunReceiptWorkspaceSnapshot,
  RunReport,
} from "./run-receipts/index.js";
export { terminalPlugin } from "./terminal-plugin.js";
export type { TerminalPluginOptions } from "./terminal-plugin.js";
export { workspacesPlugin } from "./workspaces-plugin.js";
export type { WorkspaceRecord, WorkspacesPluginOptions } from "./workspaces-plugin.js";
export {
  BUILTIN_PLUGIN_STATE_FILE,
  GROUP_PLUGIN_ID,
  MEMORY_PLUGIN_ID,
  OFFICIAL_BOT_PLUGIN_IDS,
  PERSONA_BOT_PLUGIN_ID,
  ROUTER_PLUGIN_ID,
  TOPIC_PLUGIN_ID,
  loadBuiltinPluginState,
  officialBotPluginDefinitions,
  persistBuiltinPluginEnabled,
} from "./bot-lego/index.js";
export type { OfficialBotPluginConfig, OfficialBotPluginsOptions } from "./bot-lego/index.js";

import type { Context, Fiber } from "../context.js";
import { desktopPlugin, type DesktopPluginOptions } from "./desktop-plugin.js";
import { filesPlugin, type FilesPluginOptions } from "./files-plugin.js";
import { remotePlugin, type RemotePluginOptions } from "./remote-plugin.js";
import { runtimePlugin, type RuntimePluginOptions } from "./runtime-plugin.js";
import { settingsPlugin, type SettingsPluginOptions } from "./settings-plugin.js";
import { terminalPlugin, type TerminalPluginOptions } from "./terminal-plugin.js";
import { workspacesPlugin, type WorkspacesPluginOptions } from "./workspaces-plugin.js";

export interface BuiltinBlocksOptions {
  runtime: RuntimePluginOptions;
  remote?: RemotePluginOptions;
  workspaces?: WorkspacesPluginOptions;
  files?: FilesPluginOptions;
  terminal?: TerminalPluginOptions;
  desktop?: DesktopPluginOptions;
  settings?: SettingsPluginOptions;
}

/** Compose the built-in blocks on one kernel context; omitted blocks stay unloaded. */
export async function installBuiltinBlocks(
  ctx: Context,
  options: BuiltinBlocksOptions,
): Promise<Fiber[]> {
  const fibers: Fiber[] = [];
  fibers.push(await ctx.plugin(runtimePlugin, options.runtime));
  if (options.remote) fibers.push(await ctx.plugin(remotePlugin, options.remote));
  if (options.workspaces) fibers.push(await ctx.plugin(workspacesPlugin, options.workspaces));
  if (options.files) fibers.push(await ctx.plugin(filesPlugin, options.files));
  if (options.terminal) fibers.push(await ctx.plugin(terminalPlugin, options.terminal));
  if (options.desktop) fibers.push(await ctx.plugin(desktopPlugin, options.desktop));
  if (options.settings) fibers.push(await ctx.plugin(settingsPlugin, options.settings));
  return fibers;
}
