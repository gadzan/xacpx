import type { ConfigStore } from "../../../config/config-store.js";
import type { AppConfig } from "../../../config/types.js";
import type { TerminalService } from "../../ports/terminal-service.js";
import type { WorkspaceRef } from "../../ports/workspace-fs.js";
import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { filesExplorerPlugin, type FilesExplorerPluginOptions } from "./files-explorer-plugin.js";
import { gitPlugin, type GitPluginOptions } from "./git-plugin.js";
import { instanceAdminPlugin, type InstanceAdminPluginOptions } from "./instance-admin-plugin.js";
import { terminalSessionPlugin, type TerminalSessionPluginOptions } from "./terminal-session-plugin.js";
import {
  FILES_EXPLORER_PLUGIN_ID, GIT_PLUGIN_ID, INSTANCE_ADMIN_PLUGIN_ID, TERMINAL_SESSION_PLUGIN_ID,
} from "./ids.js";
import { FILES_PLUGIN_ID, TERMINAL_PLUGIN_ID } from "../official-ids.js";

export {
  FILES_EXPLORER_PLUGIN_ID, GIT_PLUGIN_ID, INSTANCE_ADMIN_PLUGIN_ID, OFFICIAL_WAVE4_PLUGIN_IDS,
  TERMINAL_SESSION_PLUGIN_ID,
} from "./ids.js";

export interface OfficialWave4PluginsOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  stateDir: string;
  workspaces: () => readonly WorkspaceRef[];
  config?: AppConfig;
  configStore?: ConfigStore;
  terminalService?: () => TerminalService | undefined;
  filesWriteEnabled?: boolean;
  desktopAvailable?: boolean;
  autoUpdateService?: import("../../../updater/auto-update-service.js").AutoUpdateService;
}

/** Wave 4 files, Git, persistent terminal sessions and instance administration. */
export function officialWave4PluginDefinitions(options: OfficialWave4PluginsOptions): KernelPluginDefinition[] {
  const common = {
    ...(options.instanceId ? { instanceId: options.instanceId } : {}),
    ...(options.getInstanceId ? { getInstanceId: options.getInstanceId } : {}),
    stateDir: options.stateDir,
    workspaces: options.workspaces,
  };
  const files = Object.assign(
    (ctx: Context) => filesExplorerPlugin(ctx, {
      ...common,
      ...(options.filesWriteEnabled !== undefined ? { writeEnabled: options.filesWriteEnabled } : {}),
    } satisfies FilesExplorerPluginOptions),
    { inject: filesExplorerPlugin.inject },
  );
  const git = Object.assign(
    (ctx: Context) => gitPlugin(ctx, common satisfies GitPluginOptions),
    { inject: gitPlugin.inject },
  );
  const terminal = Object.assign(
    (ctx: Context) => terminalSessionPlugin(ctx, {
      ...common,
      terminalService: options.terminalService ?? (() => undefined),
    } satisfies TerminalSessionPluginOptions),
    { inject: terminalSessionPlugin.inject },
  );
  const admin = Object.assign(
    (ctx: Context) => instanceAdminPlugin(ctx, {
      ...common,
      ...(options.config ? { config: options.config } : {}),
      ...(options.configStore ? { configStore: options.configStore } : {}),
      ...(options.desktopAvailable !== undefined ? { desktopAvailable: options.desktopAvailable } : {}),
      ...(options.autoUpdateService ? { autoUpdateService: options.autoUpdateService } : {}),
    } satisfies InstanceAdminPluginOptions),
    { inject: instanceAdminPlugin.inject },
  );
  return [
    {
      id: FILES_EXPLORER_PLUGIN_ID, name: "Files Explorer", version: "1.0.0", component: files,
      rpcPrefixes: ["plugin.files."],
      // Reads through the kernel WorkspaceFs port, not the files.* RPC
      // surface, so disabling plugin-files degrades parity but never blocks.
      optionalRequires: [FILES_PLUGIN_ID],
    },
    {
      id: GIT_PLUGIN_ID, name: "Git", version: "1.0.0", component: git,
      rpcPrefixes: ["plugin.git."],
      optionalRequires: [FILES_PLUGIN_ID],
    },
    {
      id: TERMINAL_SESSION_PLUGIN_ID, name: "Terminal Sessions", version: "1.0.0", component: terminal,
      rpcPrefixes: ["plugin.terminal."],
      // Drives the kernel TerminalService port directly; the base terminal
      // block (terminal.*) is its sibling surface, not a runtime dependency.
      optionalRequires: [TERMINAL_PLUGIN_ID],
    },
    {
      id: INSTANCE_ADMIN_PLUGIN_ID, name: "Instance Admin", version: "1.0.0", component: admin,
      rpcPrefixes: ["plugin.admin."],
    },
  ];
}
