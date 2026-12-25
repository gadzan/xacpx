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
  loadBuiltinPluginStateSnapshot,
  officialBotPluginDefinitions,
  persistBuiltinPluginEnabled,
} from "./bot-lego/index.js";
export type { OfficialBotPluginConfig, OfficialBotPluginsOptions } from "./bot-lego/index.js";

import type { Context, Fiber } from "../context.js";
import type { KernelPluginDefinition } from "../plugin-host.js";
import { desktopPlugin, type DesktopPluginOptions } from "./desktop-plugin.js";
import { filesPlugin, type FilesPluginOptions } from "./files-plugin.js";
import {
  DESKTOP_PLUGIN_ID, FILES_PLUGIN_ID, REMOTE_PLUGIN_ID, TERMINAL_PLUGIN_ID, WORKSPACES_PLUGIN_ID,
} from "./official-ids.js";
import { remotePlugin, type RemotePluginOptions } from "./remote-plugin.js";
import { runtimePlugin, type RuntimePluginOptions } from "./runtime-plugin.js";
import { settingsPlugin, type SettingsPluginOptions } from "./settings-plugin.js";
import { terminalPlugin, type TerminalPluginOptions } from "./terminal-plugin.js";
import { workspacesPlugin, type WorkspacesPluginOptions } from "./workspaces-plugin.js";

/**
 * Kernel-primitive blocks only. Wave 2A moved files/terminal/desktop/
 * workspaces/remote out of this installer into first-class official plugins
 * (`officialCapabilityBlockDefinitions` below, assembled by the preset), so
 * the microkernel that remains here is just the runtime engine surface and
 * the settings KV. Kept exported for compatibility with direct mounts.
 */
export interface BuiltinBlocksOptions {
  runtime: RuntimePluginOptions;
  settings?: SettingsPluginOptions;
}

/** Compose the kernel-primitive blocks on one kernel context. */
export async function installBuiltinBlocks(
  ctx: Context,
  options: BuiltinBlocksOptions,
): Promise<Fiber[]> {
  const fibers: Fiber[] = [];
  fibers.push(await ctx.plugin(runtimePlugin, options.runtime));
  if (options.settings) fibers.push(await ctx.plugin(settingsPlugin, options.settings));
  return fibers;
}

/**
 * Options for the five Wave 2A capability blocks. `getInstanceId` is the
 * hot-switch seam: bootstrap passes `() => currentInstanceId` so relay
 * pairing re-targets these blocks without reinstalling their Fibers (which
 * would close every active PTY/desktop stream).
 */
export interface OfficialCapabilityBlockOptions {
  files?: FilesPluginOptions;
  terminal?: TerminalPluginOptions;
  desktop?: DesktopPluginOptions;
  workspaces?: WorkspacesPluginOptions;
  remote?: RemotePluginOptions;
}

export const OFFICIAL_CAPABILITY_BLOCK_PLUGIN_IDS = [
  FILES_PLUGIN_ID,
  TERMINAL_PLUGIN_ID,
  DESKTOP_PLUGIN_ID,
  WORKSPACES_PLUGIN_ID,
  REMOTE_PLUGIN_ID,
] as const;

/**
 * Official PluginHost definitions for the five capability blocks. Each keeps
 * its original core RPC names via `rpcPrefixes`; disabling the plugin removes
 * its RPCs and reclaims its resources through the owning Fiber.
 */
export function officialCapabilityBlockDefinitions(
  options: OfficialCapabilityBlockOptions = {},
): KernelPluginDefinition[] {
  const definitions: KernelPluginDefinition[] = [];
  if (options.files) {
    const component = Object.assign(
      (ctx: Context) => filesPlugin(ctx, options.files!),
      { inject: filesPlugin.inject },
    );
    definitions.push({
      id: FILES_PLUGIN_ID, name: "Files", version: "1.0.0", component,
      rpcPrefixes: ["files."],
      optionalRequires: [WORKSPACES_PLUGIN_ID],
    });
  }
  if (options.terminal) {
    const component = Object.assign(
      (ctx: Context) => terminalPlugin(ctx, options.terminal!),
      { inject: terminalPlugin.inject },
    );
    definitions.push({
      id: TERMINAL_PLUGIN_ID, name: "Terminal", version: "1.0.0", component,
      rpcPrefixes: ["terminal."],
    });
  }
  if (options.desktop) {
    const component = Object.assign(
      (ctx: Context) => desktopPlugin(ctx, options.desktop!),
      { inject: desktopPlugin.inject },
    );
    definitions.push({
      id: DESKTOP_PLUGIN_ID, name: "Desktop", version: "1.0.0", component,
      rpcPrefixes: ["desktop."],
    });
  }
  if (options.workspaces) {
    const component = Object.assign(
      (ctx: Context) => workspacesPlugin(ctx, options.workspaces!),
      { inject: workspacesPlugin.inject },
    );
    definitions.push({
      id: WORKSPACES_PLUGIN_ID, name: "Workspaces", version: "1.0.0", component,
      rpcPrefixes: ["workspaces."],
    });
  }
  if (options.remote) {
    const component = Object.assign(
      (ctx: Context) => remotePlugin(ctx, options.remote!),
      { inject: remotePlugin.inject },
    );
    definitions.push({
      id: REMOTE_PLUGIN_ID, name: "Remote", version: "1.0.0", component,
      rpcPrefixes: ["remote."],
    });
  }
  return definitions;
}
