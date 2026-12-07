import { ref } from "vue";
import type { ThreadEngine } from "./store";

type InstanceNameSource = { instanceId: string; name?: string };
type InstanceLabelStore = ThreadEngine & {
  instanceNameFor?: (instanceId: string) => string | undefined;
  data: ThreadEngine["data"] & {
    instanceNames?: Record<string, string>;
  };
};

const revision = ref(0);
const names = new WeakMap<ThreadEngine, Map<string, string>>();
const loaded = new WeakSet<ThreadEngine>();

function nameCache(store: ThreadEngine): Map<string, string> {
  let cache = names.get(store);
  if (!cache) {
    cache = new Map();
    names.set(store, cache);
  }
  return cache;
}

function cleanName(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function shortId(instanceId: string): string {
  return /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(instanceId) ? instanceId.slice(0, 8) : instanceId;
}

/** Resolve a display label without making every caller know which host or
 *  protocol shape supplied it. The full id stays available for tooltips. */
export function displayInstanceName(store: ThreadEngine, instanceId: string): string {
  void revision.value;
  const source = store as InstanceLabelStore;
  const fromCallback = cleanName(source.instanceNameFor?.(instanceId));
  if (fromCallback && fromCallback !== instanceId) return fromCallback;
  const fromMap = cleanName(source.data.instanceNames?.[instanceId]);
  if (fromMap) return fromMap;
  const fromCache = cleanName(nameCache(store).get(instanceId));
  if (fromCache) return fromCache;
  const remoteInstances = source.data.remoteInstances as InstanceNameSource[] | undefined;
  const fromRemote = cleanName(remoteInstances?.find((entry) => entry.instanceId === instanceId)?.name);
  return fromRemote ?? shortId(instanceId);
}

/** Local and Relay hosts both expose friendly names through `/api/instances`.
 *  Load them once per store; RPC discovery remains the fallback when the host
 *  does not implement that endpoint. */
export async function ensureInstanceNames(store: ThreadEngine): Promise<void> {
  if (loaded.has(store)) return;
  loaded.add(store);
  try {
    const result = await store.client.instances?.();
    const cache = nameCache(store);
    for (const instance of result?.instances ?? []) {
      const name = cleanName(instance.name);
      if (name) cache.set(instance.id, name);
    }
    revision.value++;
  } catch {
    loaded.delete(store);
  }
}
