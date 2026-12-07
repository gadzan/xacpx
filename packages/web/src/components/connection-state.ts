import { onBeforeUnmount, onMounted, ref } from "vue";
import type { ThreadEngine } from "../thread/store";
import type { ConnectionLifecycleState } from "../thread/transport";

export type ConnectionStatus = "online" | "connecting" | "reconnecting" | "offline";

/** Browser reachability plus the real `/ws/rpc` lifecycle. */
export function useConnectionState(store: ThreadEngine) {
  const browserOffline = (): boolean => typeof navigator !== "undefined" && navigator.onLine === false;
  let lifecycle: ConnectionLifecycleState = "connecting";
  const status = ref<ConnectionStatus>(browserOffline() ? "offline" : "connecting");

  function apply(): void {
    if (browserOffline()) {
      status.value = "offline";
    } else if (lifecycle === "open") {
      status.value = "online";
    } else if (lifecycle === "closed") {
      status.value = "offline";
    } else if (lifecycle === "connecting") {
      status.value = "connecting";
    } else {
      status.value = "reconnecting";
    }
  }

  function online(): void { apply(); }
  function offline(): void { status.value = "offline"; }
  function onLifecycle(next: ConnectionLifecycleState): void {
    lifecycle = next;
    apply();
  }

  let offConnection: (() => void) | undefined;
  let offReconnect: (() => void) | undefined;
  onMounted(() => {
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    offConnection = store.onConnectionState(onLifecycle);
    offReconnect = store.onReconnect(online);
  });
  onBeforeUnmount(() => {
    window.removeEventListener("online", online);
    window.removeEventListener("offline", offline);
    offConnection?.();
    offReconnect?.();
  });

  return { status };
}
