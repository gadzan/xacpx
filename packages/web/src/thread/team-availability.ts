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

export function teamAvailabilityFor(instanceId: string | null | undefined): TeamPluginAvailability {
  if (!instanceId) return "unavailable";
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

async function probeInstance(store: ThreadEngine, instanceId: string, threadId?: string): Promise<boolean> {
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
  if (!instanceId) return "unavailable";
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
  if (!instanceId) return Promise.resolve("unavailable");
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
