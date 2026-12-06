export type HostMode = "local" | "relay";

/** Host-specific document metadata shared by the local workbench and Relay. */
export function applyHostMetadata(hostMode: HostMode): void {
  if (typeof document === "undefined") return;
  document.title = hostMode === "relay" ? "XACPX HUB" : "XACPX Workbench";
  document.querySelector('meta[name="description"]')?.setAttribute(
    "content",
    hostMode === "relay"
      ? "Self-hosted relay dashboard for xacpx."
      : "Local-first AI coding workbench for multiple agents and machines.",
  );
}
