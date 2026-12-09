import { onBeforeUnmount, onMounted, ref } from "vue";
import type { Interaction, JsonValue } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "../thread/store";

export interface NeedsYouEntry {
  instanceId: string;
  instanceName: string;
  interaction: Interaction;
}

export type NeedsYouFilter = "all" | "permission" | "question";
export type NeedsYouCategory = Exclude<NeedsYouFilter, "all">;

/** Approvals are permission decisions: both sit under the permission filter. */
export function needsYouCategory(interaction: Interaction): NeedsYouCategory {
  return interaction.kind === "question" ? "question" : "permission";
}

export function needsYouCounts(entries: NeedsYouEntry[]): Record<NeedsYouFilter, number> {
  const counts = { all: entries.length, permission: 0, question: 0 };
  for (const entry of entries) counts[needsYouCategory(entry.interaction)] += 1;
  return counts;
}

export function useNeedsYou(store: ThreadEngine) {
  const entries = ref<NeedsYouEntry[]>([]);
  const loading = ref(false);
  const error = ref("");
  let refreshEpoch = 0;
  let refreshAgain = false;
  let inFlight = false;
  const waiters = new Set<() => void>();

  async function refresh(): Promise<void> {
    refreshEpoch += 1;
    if (inFlight) {
      refreshAgain = true;
      await new Promise<void>((resolve) => waiters.add(resolve));
      return;
    }
    inFlight = true;
    loading.value = true;
    try {
      let batchEpoch = 0;
      do {
        refreshAgain = false;
        batchEpoch = refreshEpoch;
        error.value = "";
        try {
          await store.loadRemoteInstances(true);
          const groups = await Promise.allSettled(store.data.remoteInstances.map(async (instance) => {
            const result = await store.client.rpc["interactions.list"]({ instanceId: instance.instanceId, limit: 200 });
            return result.interactions
              .filter((interaction) => interaction.status === "open")
              .map((interaction) => ({
                instanceId: instance.instanceId,
                instanceName: store.instanceNameFor(instance.instanceId),
                interaction,
              }));
          }));
          if (batchEpoch !== refreshEpoch) continue;
          entries.value = groups
            .filter((group): group is PromiseFulfilledResult<NeedsYouEntry[]> => group.status === "fulfilled")
            .flatMap((group) => group.value)
            .sort((left, right) => left.interaction.createdAt.localeCompare(right.interaction.createdAt));
        } catch (cause) {
          if (batchEpoch === refreshEpoch) error.value = cause instanceof Error ? cause.message : String(cause);
        }
      } while (refreshAgain || batchEpoch !== refreshEpoch);
    } finally {
      inFlight = false;
      loading.value = false;
      for (const resolve of waiters) resolve();
      waiters.clear();
    }
  }

  async function respond(entry: NeedsYouEntry, answer: string | Record<string, JsonValue>): Promise<void> {
    await store.respondInteractionOnInstance(entry.instanceId, entry.interaction.id, answer);
    await refresh();
  }

  let offEvents: (() => void) | undefined;
  let offReconnect: (() => void) | undefined;
  onMounted(() => {
    offReconnect = store.onReconnect(() => void refresh());
    offEvents = store.subscribe((event) => {
      if (event.type === "interaction.updated") void refresh();
    });
    void refresh();
  });
  onBeforeUnmount(() => {
    offReconnect?.();
    offEvents?.();
  });

  return { entries, loading, error, refresh, respond };
}
