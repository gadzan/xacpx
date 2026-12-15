import { reactive } from "vue";
import type { PluginManifest } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "./store";
import { TEAM_PLUGIN_ID } from "./team-model";

export type TeamPluginAvailability = "unknown" | "available" | "unavailable";

/**
 * The single instance-indexed source of Team plugin availability. Every
 * surface (header pill, ··· menu, right-sidebar +, mobile bar and the mounted
 * panel) reads this reactive map; probes and manifest updates write it.
 */
const states = reactive<Record<string, TeamPluginAvailability>>({});
const epochs = new Map<string, number>();
const inFlight = new Map<string, Promise<TeamPluginAvailability>>();
/** Rescue/safe mode never loads plugin assets or probes plugin/team RPCs. */
let probingBlocked = false;

export function setTeamAvailabilityBlocked(blocked: boolean): void {
  probingBlocked = blocked;
}

export function teamAvailabilityFor(instanceId: string | null | undefined): TeamPluginAvailability {
  if (!instanceId || probingBlocked) return "unavailable";
  return states[instanceId] ?? "unknown";
}

export function setTeamAvailability(instanceId: string | null | undefined, state: TeamPluginAvailability): void {
  if (!instanceId) return;
  epochs.set(instanceId, (epochs.get(instanceId) ?? 0) + 1);
  states[instanceId] = state;
}

export function markTeamAvailable(instanceId: string | null | undefined): void {
  setTeamAvailability(instanceId, "available");
}

export function markTeamUnavailable(instanceId: string | null | undefined): void {
  setTeamAvailability(instanceId, "unavailable");
}

/** Account/namespace switch: forget every cached instance cell and invalidate probes. */
export function resetTeamAvailability(): void {
  for (const key of new Set([...Object.keys(states), ...epochs.keys(), ...inFlight.keys()])) {
    epochs.set(key, (epochs.get(key) ?? 0) + 1);
  }
  for (const key of Object.keys(states)) delete states[key];
  inFlight.clear();
}

/** Manifest state cached in the store for this instance; undefined when no
 *  directory has been loaded yet and a probe still needs to fetch it. */
export function cachedTeamManifestSignature(store: ThreadEngine, instanceId: string): string | undefined {
  if (store.isConfirmedRelay()) {
    const cell = store.data.pluginsByInstance[instanceId];
    return cell === undefined ? undefined : teamManifestSignature(cell);
  }
  const live = store.data.pluginStates[TEAM_PLUGIN_ID];
  const manifest = store.data.plugins.find((plugin) => plugin.id === TEAM_PLUGIN_ID);
  if (live && (live.revision ?? -1) >= (manifest?.revision ?? -1)) {
    return `${live.enabled ? "on" : "off"}:${live.revision ?? ""}`;
  }
  return store.data.plugins.length > 0 ? teamManifestSignature(store.data.plugins) : undefined;
}

async function probeInstance(store: ThreadEngine, instanceId: string, threadId?: string): Promise<boolean> {
  const cached = cachedTeamManifestSignature(store, instanceId);
  if (cached !== undefined) return teamManifestAvailability(cached) === "available";
  const routing = store.isConfirmedRelay() ? { instanceId } : undefined;
  try {
    const plugins = await store.listPlugins(routing);
    const manifest = plugins.find((plugin) => plugin.id === TEAM_PLUGIN_ID) as (PluginManifest & { enabled?: boolean }) | undefined;
    return Boolean(manifest && manifest.enabled !== false);
  } catch {
    try {
      await store.rpc("plugin.team.goal.list", {
        instanceId,
        ...(threadId ? { leadThreadId: threadId } : {}),
        limit: 1,
      }, routing);
      return true;
    } catch {
      return false;
    }
  }
}

/** Probe an instance and publish the result; older probes for that instance are ignored. */
export async function refreshTeamAvailability(
  store: ThreadEngine,
  instanceId: string | null | undefined,
  options: { threadId?: string } = {},
): Promise<TeamPluginAvailability> {
  if (!instanceId || probingBlocked) return "unavailable";
  const epoch = (epochs.get(instanceId) ?? 0) + 1;
  epochs.set(instanceId, epoch);
  if (states[instanceId] === undefined) states[instanceId] = "unknown";
  const available = await probeInstance(store, instanceId, options.threadId);
  if (epochs.get(instanceId) !== epoch) return teamAvailabilityFor(instanceId);
  states[instanceId] = available ? "available" : "unavailable";
  return states[instanceId];
}

export function ensureTeamAvailability(
  store: ThreadEngine,
  instanceId: string | null | undefined,
  threadId?: string,
): Promise<TeamPluginAvailability> {
  if (!instanceId || probingBlocked) return Promise.resolve("unavailable");
  const current = teamAvailabilityFor(instanceId);
  if (current !== "unknown") return Promise.resolve(current);
  const existing = inFlight.get(instanceId);
  if (existing) return existing;
  const job = refreshTeamAvailability(store, instanceId, { threadId }).finally(() => {
    if (inFlight.get(instanceId) === job) inFlight.delete(instanceId);
  });
  inFlight.set(instanceId, job);
  return job;
}

/** Manifest state for one instance; used by the plugin.changed / manifest watcher. */
export function teamManifestSignature(plugins: readonly PluginManifest[]): string {
  const manifest = plugins.find((plugin) => plugin.id === TEAM_PLUGIN_ID) as (PluginManifest & { enabled?: boolean }) | undefined;
  if (!manifest) return "missing";
  return `${manifest.enabled === false ? "off" : "on"}:${manifest.revision ?? ""}`;
}

export function teamManifestAvailability(signature: string): TeamPluginAvailability {
  return signature.startsWith("on:") ? "available" : "unavailable";
}
