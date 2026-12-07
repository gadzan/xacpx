import { onBeforeUnmount, onMounted, ref } from "vue";
import type { Interaction, JsonValue } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "../thread/store";

export interface NeedsYouEntry {
  instanceId: string;
  instanceName: string;
  interaction: Interaction;
}

export function useNeedsYou(store: ThreadEngine) {
  const entries = ref<NeedsYouEntry[]>([]);
  const loading = ref(false);
  const error = ref("");

  async function refresh(): Promise<void> {
    if (loading.value) return;
    loading.value = true;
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
      entries.value = groups
        .filter((group): group is PromiseFulfilledResult<NeedsYouEntry[]> => group.status === "fulfilled")
        .flatMap((group) => group.value)
        .sort((left, right) => left.interaction.createdAt.localeCompare(right.interaction.createdAt));
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    } finally {
      loading.value = false;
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
