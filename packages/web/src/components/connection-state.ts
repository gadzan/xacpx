import { onBeforeUnmount, onMounted, ref } from "vue";
import type { ThreadEngine } from "../thread/store";

export type ConnectionStatus = "online" | "reconnecting" | "offline";

/** Browser reachability plus the workbench's realtime recovery signals. */
export function useConnectionState(store: ThreadEngine) {
  const status = ref<ConnectionStatus>(
    typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online",
  );

  function online(): void { status.value = "online"; }
  function offline(): void { status.value = "offline"; }
  function reconnecting(): void { status.value = "reconnecting"; }

  let offReconnect: (() => void) | undefined;
  let offEvents: (() => void) | undefined;
  onMounted(() => {
    window.addEventListener("online", reconnecting);
    window.addEventListener("offline", offline);
    offReconnect = store.onReconnect(online);
    offEvents = store.subscribe(online);
  });
  onBeforeUnmount(() => {
    window.removeEventListener("online", reconnecting);
    window.removeEventListener("offline", offline);
    offReconnect?.();
    offEvents?.();
  });

  return { status };
}
