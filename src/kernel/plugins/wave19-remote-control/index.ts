import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { REMOTE_PLUGIN_ID } from "../official-ids.js";
import { pluginRemoteControl, type RemoteControlPluginOptions } from "./remote-control-plugin.js";

export {
  OFFICIAL_WAVE19_REMOTE_CONTROL_PLUGIN_IDS,
  REMOTE_CONTROL_HEARTBEAT_INTERVAL_MS,
  REMOTE_CONTROL_LEASE_MS,
  REMOTE_CONTROL_PLUGIN_ID,
  REMOTE_CONTROL_STOP_REASONS,
  type RemoteControlLease,
  type RemoteControlPolicy,
  type RemoteControlStopReason,
  type RemoteDisplay,
  type RemoteTransport,
  type RemoteTransportPreference,
} from "./ids.js";
export { RemoteControlStore } from "./remote-control-store.js";
export { pluginRemoteControl, type RemoteControlPluginOptions, type UdpSender } from "./remote-control-plugin.js";

export interface OfficialWave19RemoteControlPluginsOptions {
  getInstanceId?: () => string;
  stateDir?: string;
  /** Whether the machine has a native RFB/VNC desktop host. */
  desktopAvailable?: boolean;
  /** Whether a WebRTC signaling host is wired and ready. */
  webrtcSignalingReady?: boolean;
}

/** Wave 19 official remote-control block: lease/policy control plane with pluggable transports. */
export function officialWave19RemoteControlPluginDefinitions(
  options: OfficialWave19RemoteControlPluginsOptions = {},
): KernelPluginDefinition[] {
  const remote = Object.assign(
    (ctx: Context) => pluginRemoteControl(ctx, {
      getInstanceId: options.getInstanceId,
      ...(options.desktopAvailable !== undefined ? { desktopAvailable: options.desktopAvailable } : {}),
      ...(options.webrtcSignalingReady !== undefined ? { webrtcSignalingReady: options.webrtcSignalingReady } : {}),
    } satisfies RemoteControlPluginOptions),
    { inject: pluginRemoteControl.inject },
  );
  return [
    {
      id: "plugin-remote-control",
      name: "Remote Control",
      version: "1.0.0",
      component: remote,
      rpcPrefixes: ["plugin.remote_ctrl."],
      // Lease/policy control plane is independent of remote.* discovery; the
      // base block is declared so an operator sees the pairing when removing it.
      optionalRequires: [REMOTE_PLUGIN_ID],
    },
  ];
}
