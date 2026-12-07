import type { AppConfig } from "../../../config/types.js";
import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { attachmentsPlugin, type AttachmentsPluginOptions } from "../attachments-plugin.js";
import { nativeSessionsPlugin, type NativeSessionsPluginOptions } from "../native-sessions-plugin.js";
import { usagePlugin, type UsagePluginOptions } from "../usage-plugin.js";
import { ATTACHMENTS_PLUGIN_ID, NATIVE_SESSIONS_PLUGIN_ID, USAGE_PLUGIN_ID } from "./ids.js";

export { ATTACHMENTS_PLUGIN_ID, NATIVE_SESSIONS_PLUGIN_ID, OFFICIAL_CAPABILITY_PLUGIN_IDS, USAGE_PLUGIN_ID } from "./ids.js";

export interface OfficialCapabilityPluginsOptions {
  getInstanceId?: () => string;
  config?: AppConfig;
  runtimeRoot: string;
}

/** Capability blocks are ordinary PluginHost entries with stored data and replaceable seams. */
export function officialCapabilityPluginDefinitions(options: OfficialCapabilityPluginsOptions): KernelPluginDefinition[] {
  const attachments = Object.assign(
    (ctx: Context) => attachmentsPlugin(ctx, {
      getInstanceId: options.getInstanceId,
    } satisfies AttachmentsPluginOptions),
    { inject: attachmentsPlugin.inject },
  );
  const nativeSessions = Object.assign(
    (ctx: Context) => nativeSessionsPlugin(ctx, {
      getInstanceId: options.getInstanceId,
      ...(options.config ? { config: options.config } : {}),
      runtimeRoot: options.runtimeRoot,
    } satisfies NativeSessionsPluginOptions),
    { inject: nativeSessionsPlugin.inject },
  );
  const usage = Object.assign(
    (ctx: Context) => usagePlugin(ctx, {
      getInstanceId: options.getInstanceId,
    } satisfies UsagePluginOptions),
    { inject: usagePlugin.inject },
  );
  return [
    {
      id: ATTACHMENTS_PLUGIN_ID,
      name: "Attachments",
      version: "1.0.0",
      component: attachments,
      rpcPrefixes: ["plugin.attachments."],
    },
    {
      id: NATIVE_SESSIONS_PLUGIN_ID,
      name: "Native Sessions",
      version: "1.0.0",
      component: nativeSessions,
      rpcPrefixes: ["plugin.native_sessions."],
    },
    {
      id: USAGE_PLUGIN_ID,
      name: "Usage",
      version: "1.0.0",
      component: usage,
      rpcPrefixes: ["plugin.usage."],
    },
  ];
}
