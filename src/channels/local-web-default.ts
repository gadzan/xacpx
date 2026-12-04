import type { AppConfig } from "../config/types.js";
import type { ChannelRuntimeConfig, PluginConfig } from "../config/types.js";

export const DEFAULT_LOCAL_WEB_PLUGIN = "@ganglion/xacpx-channel-web";
export const DEFAULT_LOCAL_WEB_CHANNEL_ID = "web";
export const DEFAULT_LOCAL_WEB_HOST = "127.0.0.1";
export const DEFAULT_LOCAL_WEB_PORT = 7138;

export interface LocalWebChannelResolution {
  channel: ChannelRuntimeConfig;
  /** True when core synthesized the channel instead of reading config. */
  isDefault: boolean;
}

export interface LocalWebDefaultConfig {
  config: AppConfig;
  web: LocalWebChannelResolution | null;
  /** True when the plugin and channel were added only for this process. */
  injected: boolean;
}

function isWebChannel(channel: ChannelRuntimeConfig): boolean {
  return channel.id === DEFAULT_LOCAL_WEB_CHANNEL_ID || channel.type === DEFAULT_LOCAL_WEB_CHANNEL_ID;
}

function defaultWebAllowed(env: NodeJS.ProcessEnv): boolean {
  return env.NODE_ENV !== "test" && env.XACPX_NO_DEFAULT_WEB !== "1";
}

/**
 * Resolve the local web workbench channel.
 *
 * An explicitly configured `web` channel always wins, including
 * `enabled: false` (which disables it). Only when no web channel exists does
 * core synthesize the default one, and never inside the test environment or
 * when `XACPX_NO_DEFAULT_WEB=1` asks for a headless runtime.
 */
export function resolveLocalWebChannel(
  config: Pick<AppConfig, "channels">,
  env: NodeJS.ProcessEnv = process.env,
): LocalWebChannelResolution | null {
  const explicit = (config.channels ?? []).find(isWebChannel);
  if (explicit) {
    return explicit.enabled === false ? null : { channel: explicit, isDefault: false };
  }
  if (!defaultWebAllowed(env)) return null;
  const requestedPort = Number(env.XACPX_DEFAULT_WEB_PORT);
  const port = Number.isInteger(requestedPort) && requestedPort >= 1 && requestedPort <= 65535
    ? requestedPort
    : DEFAULT_LOCAL_WEB_PORT;
  return {
    channel: {
      id: DEFAULT_LOCAL_WEB_CHANNEL_ID,
      type: DEFAULT_LOCAL_WEB_CHANNEL_ID,
      enabled: true,
      options: { port, terminal: { enabled: false } },
    },
    isDefault: true,
  };
}

/**
 * Add the default web channel/plugin to an in-memory config. Nothing is
 * persisted: the next explicit user edit (for example `channel add web`)
 * remains the source of truth, and `enabled: false` sticks.
 */
export function applyLocalWebDefault(
  config: AppConfig,
  env: NodeJS.ProcessEnv = process.env,
): LocalWebDefaultConfig {
  const web = resolveLocalWebChannel(config, env);
  if (!web) return { config, web: null, injected: false };

  const plugins = config.plugins ?? [];
  const hasPlugin = plugins.some((plugin) => plugin.name === DEFAULT_LOCAL_WEB_PLUGIN);
  const injectedPlugin: PluginConfig = { name: DEFAULT_LOCAL_WEB_PLUGIN, enabled: true };
  if (!web.isDefault) {
    if (hasPlugin) return { config, web, injected: false };
    return {
      config: { ...config, plugins: [...plugins, injectedPlugin] },
      web,
      injected: true,
    };
  }

  return {
    config: {
      ...config,
      channels: [...(config.channels ?? []), web.channel],
      ...(hasPlugin ? {} : { plugins: [...plugins, injectedPlugin] }),
    },
    web,
    injected: true,
  };
}

export function localWebAddress(channel: ChannelRuntimeConfig): { url: string; tokenRequired: boolean } {
  const options = channel.options ?? {};
  const rawHost = typeof options.host === "string" && options.host.trim()
    ? options.host.trim()
    : DEFAULT_LOCAL_WEB_HOST;
  const host = rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
  const portValue = options.port;
  const port = typeof portValue === "number" && Number.isInteger(portValue)
    ? portValue
    : typeof portValue === "string" && portValue.trim() && Number.isInteger(Number(portValue))
      ? Number(portValue)
      : DEFAULT_LOCAL_WEB_PORT;
  return {
    url: `http://${host}:${port}`,
    tokenRequired: typeof options.token === "string" && options.token.length > 0,
  };
}
