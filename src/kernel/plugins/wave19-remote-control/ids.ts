export const REMOTE_CONTROL_PLUGIN_ID = "plugin-remote-control";

export const OFFICIAL_WAVE19_REMOTE_CONTROL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  REMOTE_CONTROL_PLUGIN_ID,
]);

/** Cindy parity: the lease dies 12s after its last heartbeat (TTL); clients should heartbeat every ~5s, well inside that window. */
export const REMOTE_CONTROL_LEASE_MS = 12_000;
export const REMOTE_CONTROL_HEARTBEAT_INTERVAL_MS = 5_000;

/** Lease / session stop reasons shared with the Cindy's DesktopStopReason vocabulary. */
export const REMOTE_CONTROL_STOP_REASONS = [
  "user-stop",
  "remote-stop",
  "idle-timeout",
  "heartbeat-expired",
  "takeover",
  "privacy-exit",
  "host-stop",
] as const;
export type RemoteControlStopReason = (typeof REMOTE_CONTROL_STOP_REASONS)[number];

export type RemoteTransport = "webrtc" | "rfb";
export type RemoteTransportPreference = "auto" | "webrtc" | "rfb";
export type IceRouteOverride = "auto" | "direct" | "relay";

export interface RemoteDisplay {
  id: string;
  label: string;
  width?: number;
  height?: number;
  primary: boolean;
}

export interface RemoteControlPolicy {
  idleTimeoutMinutes: 0 | 1 | 5 | 10 | 15 | 30;
  clipboardSyncEnabled: boolean;
  privacyScreenEnabled: boolean;
  awayGuardEnabled: boolean;
  allowTakeover: boolean;
  preferredTransport: RemoteTransportPreference;
  iceRouteOverride: IceRouteOverride;
}

export const DEFAULT_REMOTE_CONTROL_POLICY: RemoteControlPolicy = {
  idleTimeoutMinutes: 5,
  clipboardSyncEnabled: true,
  privacyScreenEnabled: false,
  awayGuardEnabled: true,
  allowTakeover: true,
  preferredTransport: "auto",
  iceRouteOverride: "auto",
};

export interface RemoteControlLease {
  leaseId: string;
  holderId: string;
  holderName?: string;
  transport: RemoteTransport;
  displayId: string;
  acquiredAt: string;
  expiresAt: number;
  lastHeartbeatAt: number;
  lastActivityAt: number;
  inputOwner: boolean;
}

export interface RemoteControlAuditEntry {
  id: string;
  at: string;
  action: string;
  detail: string;
}
