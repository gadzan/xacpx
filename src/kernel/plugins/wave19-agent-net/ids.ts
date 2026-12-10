import type { JsonValue } from "@ganglion/xacpx-relay-protocol";

export const AGENT_NET_PLUGIN_ID = "plugin-agent-net";

export const OFFICIAL_WAVE19_AGENT_NET_PLUGIN_IDS: ReadonlySet<string> = new Set([
  AGENT_NET_PLUGIN_ID,
]);

export const AGENT_NET_PATHS = ["auto", "direct-lan", "webrtc-p2p", "relay"] as const;
export type AgentNetPath = (typeof AGENT_NET_PATHS)[number];

export const AGENT_NET_DEFAULT_PATH_PREFERENCE: AgentNetPath = "auto";

export const INVITATION_SCOPES = ["read", "message", "dispatch", "control"] as const;
export type InvitationScope = (typeof INVITATION_SCOPES)[number];

export const DISPATCH_STATUSES = ["queued", "dispatched", "completed", "failed", "timeout"] as const;
export type DispatchStatus = (typeof DISPATCH_STATUSES)[number];

export const MAX_AGENT_NET_PAYLOAD_BYTES = 64 * 1024;
export const DEFAULT_INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_DISPATCH_TIMEOUT_MS = 30_000;

export interface AgentNetTelemetry {
  platform: string;
  hostname: string;
  cpuLoad: number;
  memoryUsedPct: number;
  uptimeSec: number;
}

export interface AgentNetPeer {
  instanceId: string;
  name: string;
  online: boolean;
  platform: string;
  capabilities: string[];
  preferredPath: Exclude<AgentNetPath, "auto"> | "auto";
  activePath?: Exclude<AgentNetPath, "auto">;
  latencyMs?: number;
  lastSeenAt?: string;
  endpoint?: string;
  tags?: string[];
  telemetry?: AgentNetTelemetry;
}

export interface AgentNetProbeRecord {
  instanceId: string;
  path: Exclude<AgentNetPath, "auto">;
  ok: boolean;
  latencyMs?: number;
  detail?: string;
  probedAt: string;
}

export interface AgentNetMessage {
  id: string;
  fromInstanceId: string;
  toInstanceId: string;
  channel: string;
  payload: JsonValue;
  correlationId?: string;
  ttlMs?: number;
  createdAt: string;
  expiresAt?: string;
}

export interface AgentNetDispatch {
  id: string;
  targetInstanceId: string;
  action: string;
  params?: JsonValue;
  status: DispatchStatus;
  correlationId: string;
  timeoutMs: number;
  result?: JsonValue;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentNetInvitation {
  id: string;
  code: string;
  scope: InvitationScope;
  label?: string;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}
