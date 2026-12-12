import { onBeforeUnmount, onMounted, ref } from "vue";
import type { Interaction, JsonValue } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, InteractionOfferState } from "../thread/store";

export interface NeedsYouEntry {
  instanceId: string;
  instanceName: string;
  interaction: Interaction;
  /** Confirmation state of the offered set for permission entries. Rows
   *  from a successful list carry it implicitly (array = confirmed);
   *  rows kept after a failed list carry the store's checking/failed state. */
  offerState?: InteractionOfferState;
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
          const groups = await Promise.allSettled(store.data.remoteInstances.map(async (instance): Promise<NeedsYouEntry[]> => {
            const result = await store.client.rpc["interactions.list"]({ instanceId: instance.instanceId, limit: 200 });
            return result.interactions
              .filter((interaction) => interaction.status === "open")
              .map((interaction) => ({
                instanceId: instance.instanceId,
                instanceName: store.instanceNameFor(instance.instanceId),
                offerState: (interaction.availableOutcomes !== undefined ? "confirmed" : "legacy-unavailable") as InteractionOfferState,
                interaction,
              }));
          }));
          if (batchEpoch !== refreshEpoch) continue;
          const fulfilled = groups
            .filter((group): group is PromiseFulfilledResult<NeedsYouEntry[]> => group.status === "fulfilled")
            .flatMap((group) => group.value);
          // A failed instance list must not present an unconfirmed choice
          // or silently vanish: keep its open permissions from realtime
          // state as retryable, never as a confirmed legacy answer.
          const kept = groups.flatMap((group, index): NeedsYouEntry[] => {
            if (group.status === "fulfilled") return [];
            const instance = store.data.remoteInstances[index];
            if (!instance) return [];
            return (store.data.interactionsByInstance[instance.instanceId] ?? [])
              .filter((interaction) => interaction.status === "open" && interaction.kind !== "question")
              .map((interaction) => ({
                instanceId: instance.instanceId,
                instanceName: store.instanceNameFor(instance.instanceId),
                // This instance's list just failed, so an offer nobody has
                // confirmed stays retryable; the store's own check may still
                // be in flight and is read live here.
                get offerState(): InteractionOfferState {
                  const current = store.interactionOfferState(instance.instanceId, interaction.id);
                  return current === "legacy-unavailable" ? "check-failed" : current;
                },
                interaction,
              }));
          });
          entries.value = [...fulfilled, ...kept]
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

  async function retryOffer(entry: NeedsYouEntry): Promise<void> {
    await store.retryInteractionOffer(entry.instanceId, entry.interaction.id).catch(() => undefined);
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

  return { entries, loading, error, refresh, respond, retryOffer };
}
