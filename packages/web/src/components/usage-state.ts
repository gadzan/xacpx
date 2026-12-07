import { computed, ref, watch, type Ref } from "vue";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { latestUsageFromEvents, usageFromRpc, type UsageSnapshot } from "../lib/turn-parts";

export type UsageSource = "rpc" | "trace" | "none";

/** Context usage for one pane.
 *
 *  Preferred source is the official usage plugin (`plugin.usage.get`). When that
 *  plugin is disabled or fails, the latest `prompt.usage` trace in the live
 *  timeline is shown instead — a newer trace always wins over an older RPC
 *  snapshot, so realtime events stay live even with the plugin installed. */
export function useThreadUsage(
  store: ThreadEngine,
  scope: Ref<ThreadScope>,
  events: Ref<ThreadEvent[]>,
  runId?: Ref<string | undefined>,
) {
  const rpcUsage = ref<UsageSnapshot | null>(null);
  const traceUsage = computed(() => latestUsageFromEvents(events.value));
  const usage = computed<UsageSnapshot | null>(() => {
    const trace = traceUsage.value;
    const rpc = rpcUsage.value;
    if (!rpc) return trace;
    if (!trace) return rpc;
    return (trace.eventSeq ?? 0) > (rpc.eventSeq ?? 0) ? trace : rpc;
  });
  const source = computed<UsageSource>(() => {
    if (!usage.value) return "none";
    if (rpcUsage.value && usage.value === rpcUsage.value) return "rpc";
    return traceUsage.value ? "trace" : "none";
  });
  let epoch = 0;

  async function refresh(): Promise<void> {
    const current = ++epoch;
    const target = scope.value;
    rpcUsage.value = null;
    try {
      const result = await store.rpc<unknown>(
        "plugin.usage.get",
        {
          instanceId: target.instanceId,
          threadId: target.threadId,
          ...(runId?.value ? { runId: runId.value } : {}),
        },
        { instanceId: target.instanceId },
      );
      if (current !== epoch) return;
      const parsed = usageFromRpc(result);
      rpcUsage.value = parsed;
    } catch {
      // A disabled plugin answers unknown-rpc; the trace fallback is the whole
      // point, so this failure is never surfaced to the user.
      if (current !== epoch) return;
      rpcUsage.value = null;
    }
  }

  watch(
    () => `${scope.value.instanceId}:${scope.value.threadId}:${runId?.value ?? ""}`,
    () => { void refresh(); },
    { immediate: true },
  );
  return { usage, source, refresh };
}
