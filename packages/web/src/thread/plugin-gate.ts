import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";

/**
 * Backend plugin ids the Web UI gates on. Every string here is the exact id the
 * kernel registers (`src/kernel/plugins/official-ids.ts`), asserted row by row
 * in `g-s4-plugin-slot-guard.test.ts`; a rename on either side fails that test.
 */
export const PLUGIN_ID = {
  files: "plugin-files",
  terminal: "plugin-terminal",
  desktop: "plugin-desktop",
  workspaces: "plugin-workspaces",
  remote: "plugin-remote",
  scheduler: "plugin-scheduler",
  team: "plugin-team",
  agentNet: "plugin-agent-net",
  remoteControl: "plugin-remote-control",
  usage: "plugin-usage",
  bots: "plugin-bots",
  promptPrediction: "plugin-prompt-prediction",
} as const;

/**
 * The 12 official domain ids, verbatim (kernel `OFFICIAL_DOMAIN_IDS`:
 * the 11 Wave 4A domains plus `plugin-prompt-prediction`, PRED-004).
 * Front-end gating keys on DOMAIN ids only since Wave 4A: the 33 fragment
 * ids they absorbed (plugin-git, plugin-collab-bus, …) no longer register,
 * so a fragment-keyed `.find(...).enabled !== false` check silently reads a
 * missing row as "on" and keeps firing gated actions against a disabled
 * domain. RPC names keep their historical fragment prefixes
 * (`plugin.collab.list`, `plugin.git.*`) — that is transport naming,
 * unrelated to which domain id gates them.
 */
export const OFFICIAL_DOMAIN_PLUGIN_IDS: readonly string[] = [
  PLUGIN_ID.files,
  PLUGIN_ID.terminal,
  PLUGIN_ID.desktop,
  PLUGIN_ID.workspaces,
  PLUGIN_ID.remote,
  PLUGIN_ID.team,
  PLUGIN_ID.agentNet,
  PLUGIN_ID.remoteControl,
  PLUGIN_ID.usage,
  PLUGIN_ID.scheduler,
  PLUGIN_ID.bots,
  PLUGIN_ID.promptPrediction,
];

/** Backend plugin id that owns the team surface (member tabs, worker flow, presets). */
export const TEAM_PLUGIN_ID = PLUGIN_ID.team;

/** The response of one instance's `plugins.list`, reduced to what gating needs. */
export interface PluginRegistrySnapshot {
  /** True once this instance answered `plugins.list` at least once. */
  loaded: boolean;
  /** Every manifest id this instance has ever listed. */
  known: ReadonlySet<string>;
  /** The subset currently reporting `enabled === true`. */
  enabled: ReadonlySet<string>;
}

export const EMPTY_PLUGIN_REGISTRY: PluginRegistrySnapshot = {
  loaded: false,
  known: new Set<string>(),
  enabled: new Set<string>(),
};

export function registryFromManifests(
  plugins: readonly PluginManifest[] | undefined,
  loaded: boolean,
): PluginRegistrySnapshot {
  if (!plugins || !loaded) return EMPTY_PLUGIN_REGISTRY;
  const known = new Set<string>();
  const enabled = new Set<string>();
  for (const plugin of plugins) {
    if (!plugin || typeof plugin.id !== "string" || !plugin.id) continue;
    known.add(plugin.id);
    if (plugin.enabled === true) enabled.add(plugin.id);
  }
  return { loaded, known, enabled };
}

/**
 * The single gate every plugin-bound surface asks.
 *
 * `pluginId === undefined` means the surface is a kernel primitive (side chat,
 * review, the conversation itself) and is never gated.
 *
 * **First frame / offline.** Until this instance has answered `plugins.list`
 * once, everything stays visible. A network blip must never unmount built-in
 * UI; the caller keeps the previous snapshot on a failed refresh, so a failure
 * is never read as "nothing is installed".
 *
 * **Once the directory has answered, an absent row means absent.** A daemon
 * started with a subset of the official preset (`officialPlugins: [...]`) lists
 * only the blocks it actually runs. Treating every unknown id as "probably on"
 * would then mount `plugin-terminal` or `plugin-agent-net` against a kernel
 * that has no such RPC, so every bound id is read strictly from `enabled`.
 *
 * **The one exception is the pre-Wave-2B daemon.** Releases built before
 * `plugin-team` existed list their official blocks and simply have no
 * `plugin-team` row; hiding the team UI there would be a regression for every
 * deployment that has not upgraded. The forward-compatibility pass is scoped to
 * that single id, and only while the catalogue names other blocks (an E0 `[]`
 * shell still hides everything). Wave 4 removes it once every backend ships
 * `plugin-team`.
 *
 * **An empty catalogue is the E0 empty shell.** `officialPlugins: "minimal"`
 * boots a kernel with no official blocks at all, so `plugins.list` answers `[]`
 * and every plugin-bound surface disappears — that is the point of E0: only the
 * microkernel face (conversations, review, side chat) remains.
 */
export function isPluginCapabilityEnabled(
  registry: PluginRegistrySnapshot,
  pluginId: string | undefined,
): boolean {
  if (pluginId === undefined) return true;
  if (!registry.loaded) return true;
  if (registry.known.has(pluginId)) return registry.enabled.has(pluginId);
  return pluginId === TEAM_PLUGIN_ID && registry.known.size > 0;
}
