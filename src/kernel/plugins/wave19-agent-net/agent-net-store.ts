import type { JsonValue } from "@ganglion/xacpx-relay-protocol";
import type { PluginSqliteDb } from "../../plugin-storage.js";
import type {
  AgentNetDispatch,
  AgentNetInvitation,
  AgentNetMessage,
  AgentNetPath,
  AgentNetPeer,
  AgentNetProbeRecord,
  AgentNetTelemetry,
  DispatchStatus,
  InvitationScope,
} from "./ids.js";
import { AGENT_NET_DEFAULT_PATH_PREFERENCE } from "./ids.js";

interface PeerRow {
  instance_id: string;
  name: string;
  online: number;
  platform: string;
  capabilities_json: string;
  preferred_path: string;
  active_path: string | null;
  latency_ms: number | null;
  last_seen_at: string | null;
  endpoint: string | null;
  tags_json: string;
  telemetry_json: string | null;
  updated_at: string;
}

interface ProbeRow {
  instance_id: string;
  path: string;
  ok: number;
  latency_ms: number | null;
  detail: string | null;
  probed_at: string;
}

interface MessageRow {
  id: string;
  from_instance_id: string;
  to_instance_id: string;
  channel: string;
  payload_json: string;
  correlation_id: string | null;
  ttl_ms: number | null;
  created_at: string;
  expires_at: string | null;
}

interface DispatchRow {
  id: string;
  target_instance_id: string;
  action: string;
  params_json: string | null;
  status: string;
  correlation_id: string;
  timeout_ms: number;
  result_json: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface InvitationRow {
  id: string;
  code: string;
  scope: string;
  label: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_net_peers (
  instance_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  online INTEGER NOT NULL DEFAULT 0,
  platform TEXT NOT NULL DEFAULT 'unknown',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  preferred_path TEXT NOT NULL DEFAULT 'auto',
  active_path TEXT,
  latency_ms INTEGER,
  last_seen_at TEXT,
  endpoint TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  telemetry_json TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_net_probes (
  instance_id TEXT NOT NULL,
  path TEXT NOT NULL,
  ok INTEGER NOT NULL,
  latency_ms INTEGER,
  detail TEXT,
  probed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_net_probes_instance ON agent_net_probes(instance_id, probed_at);
CREATE TABLE IF NOT EXISTS agent_net_messages (
  id TEXT PRIMARY KEY,
  from_instance_id TEXT NOT NULL,
  to_instance_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  correlation_id TEXT,
  ttl_ms INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_net_messages_peer ON agent_net_messages(to_instance_id, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_net_messages_channel ON agent_net_messages(channel, created_at);
CREATE TABLE IF NOT EXISTS agent_net_dispatches (
  id TEXT PRIMARY KEY,
  target_instance_id TEXT NOT NULL,
  action TEXT NOT NULL,
  params_json TEXT,
  status TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  timeout_ms INTEGER NOT NULL,
  result_json TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_net_dispatches_target ON agent_net_dispatches(target_instance_id, created_at);
CREATE TABLE IF NOT EXISTS agent_net_invitations (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  label TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_net_invitations_code ON agent_net_invitations(code);
`;

function parseJson<T>(raw: string | null, fallback: T): T {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function toPeer(row: PeerRow): AgentNetPeer {
  const telemetry = parseJson<AgentNetTelemetry | null>(row.telemetry_json, null);
  return {
    instanceId: row.instance_id,
    name: row.name,
    online: row.online === 1,
    platform: row.platform,
    capabilities: parseJson<string[]>(row.capabilities_json, []),
    preferredPath: row.preferred_path as AgentNetPeer["preferredPath"],
    ...(row.active_path ? { activePath: row.active_path as NonNullable<AgentNetPeer["activePath"]> } : {}),
    ...(row.latency_ms !== null && row.latency_ms !== undefined ? { latencyMs: row.latency_ms } : {}),
    ...(row.last_seen_at ? { lastSeenAt: row.last_seen_at } : {}),
    ...(row.endpoint ? { endpoint: row.endpoint } : {}),
    tags: parseJson<string[]>(row.tags_json, []),
    ...(telemetry ? { telemetry } : {}),
  };
}

function toProbe(row: ProbeRow): AgentNetProbeRecord {
  return {
    instanceId: row.instance_id,
    path: row.path as AgentNetProbeRecord["path"],
    ok: row.ok === 1,
    ...(row.latency_ms !== null && row.latency_ms !== undefined ? { latencyMs: row.latency_ms } : {}),
    ...(row.detail ? { detail: row.detail } : {}),
    probedAt: row.probed_at,
  };
}

function toMessage(row: MessageRow): AgentNetMessage {
  return {
    id: row.id,
    fromInstanceId: row.from_instance_id,
    toInstanceId: row.to_instance_id,
    channel: row.channel,
    payload: parseJson<JsonValue>(row.payload_json, null),
    ...(row.correlation_id ? { correlationId: row.correlation_id } : {}),
    ...(row.ttl_ms !== null && row.ttl_ms !== undefined ? { ttlMs: row.ttl_ms } : {}),
    createdAt: row.created_at,
    ...(row.expires_at ? { expiresAt: row.expires_at } : {}),
  };
}

function toDispatch(row: DispatchRow): AgentNetDispatch {
  return {
    id: row.id,
    targetInstanceId: row.target_instance_id,
    action: row.action,
    ...(row.params_json !== null ? { params: parseJson<JsonValue>(row.params_json, null) } : {}),
    status: row.status as DispatchStatus,
    correlationId: row.correlation_id,
    timeoutMs: row.timeout_ms,
    ...(row.result_json !== null ? { result: parseJson<JsonValue>(row.result_json, null) } : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toInvitation(row: InvitationRow): AgentNetInvitation {
  return {
    id: row.id,
    code: row.code,
    scope: row.scope as InvitationScope,
    ...(row.label ? { label: row.label } : {}),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
  };
}

export interface UpsertPeerInput {
  instanceId: string;
  name?: string;
  online?: boolean;
  platform?: string;
  capabilities?: string[];
  preferredPath?: AgentNetPath;
  endpoint?: string;
  tags?: string[];
  telemetry?: AgentNetTelemetry;
  now: string;
}

export interface RecordProbeInput {
  instanceId: string;
  path: Exclude<AgentNetPath, "auto">;
  ok: boolean;
  latencyMs?: number;
  detail?: string;
  now: string;
}

export interface InsertMessageInput {
  id: string;
  fromInstanceId: string;
  toInstanceId: string;
  channel: string;
  payload: JsonValue;
  correlationId?: string;
  ttlMs?: number;
  now: string;
  expiresAt?: string;
}

export interface InsertDispatchInput {
  id: string;
  targetInstanceId: string;
  action: string;
  params?: JsonValue;
  correlationId: string;
  timeoutMs: number;
  now: string;
}

export interface InsertInvitationInput {
  id: string;
  code: string;
  scope: InvitationScope;
  label?: string;
  createdAt: string;
  expiresAt: string;
}

/** Private SQLite store for the Agent Net plugin. One instance = one kernel. */
export class AgentNetStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
  }

  upsertPeer(input: UpsertPeerInput): AgentNetPeer {
    const existing = this.getPeer(input.instanceId);
    this.db.run(
      `INSERT INTO agent_net_peers (
         instance_id, name, online, platform, capabilities_json, preferred_path,
         active_path, latency_ms, last_seen_at, endpoint, tags_json, telemetry_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(instance_id) DO UPDATE SET
         name = excluded.name,
         online = excluded.online,
         platform = excluded.platform,
         capabilities_json = excluded.capabilities_json,
         preferred_path = excluded.preferred_path,
         endpoint = excluded.endpoint,
         tags_json = excluded.tags_json,
         telemetry_json = excluded.telemetry_json,
         updated_at = excluded.updated_at`,
      [
        input.instanceId,
        input.name ?? existing?.name ?? input.instanceId,
        input.online === undefined ? (existing?.online ? 1 : 0) : input.online ? 1 : 0,
        input.platform ?? existing?.platform ?? "unknown",
        JSON.stringify(input.capabilities ?? existing?.capabilities ?? []),
        input.preferredPath ?? existing?.preferredPath ?? AGENT_NET_DEFAULT_PATH_PREFERENCE,
        existing?.activePath ?? null,
        existing?.latencyMs ?? null,
        existing?.lastSeenAt ?? null,
        input.endpoint ?? existing?.endpoint ?? null,
        JSON.stringify(input.tags ?? existing?.tags ?? []),
        JSON.stringify(input.telemetry ?? existing?.telemetry ?? null),
        input.now,
      ],
    );
    return this.getPeer(input.instanceId)!;
  }

  getPeer(instanceId: string): AgentNetPeer | undefined {
    const row = this.db.get<PeerRow>("SELECT * FROM agent_net_peers WHERE instance_id = ?", [instanceId]);
    return row ? toPeer(row) : undefined;
  }

  listPeers(includeOffline: boolean): AgentNetPeer[] {
    const rows = includeOffline
      ? this.db.all<PeerRow>("SELECT * FROM agent_net_peers ORDER BY name, instance_id")
      : this.db.all<PeerRow>("SELECT * FROM agent_net_peers WHERE online = 1 ORDER BY name, instance_id");
    return rows.map(toPeer);
  }

  recordProbe(input: RecordProbeInput): AgentNetProbeRecord {
    this.db.run(
      "INSERT INTO agent_net_probes (instance_id, path, ok, latency_ms, detail, probed_at) VALUES (?, ?, ?, ?, ?, ?)",
      [input.instanceId, input.path, input.ok ? 1 : 0, input.latencyMs ?? null, input.detail ?? null, input.now],
    );
    if (input.ok) {
      this.db.run(
        `UPDATE agent_net_peers
         SET online = 1, active_path = ?, latency_ms = ?, last_seen_at = ?, updated_at = ?
         WHERE instance_id = ?`,
        [input.path, input.latencyMs ?? null, input.now, input.now, input.instanceId],
      );
    } else {
      // A failed probe marks the peer offline but must not overwrite the last
      // time it was actually seen.
      this.db.run(
        `UPDATE agent_net_peers
         SET online = 0, active_path = NULL, latency_ms = NULL, updated_at = ?
         WHERE instance_id = ?`,
        [input.now, input.instanceId],
      );
    }
    return {
      instanceId: input.instanceId,
      path: input.path,
      ok: input.ok,
      ...(input.latencyMs !== undefined ? { latencyMs: input.latencyMs } : {}),
      ...(input.detail ? { detail: input.detail } : {}),
      probedAt: input.now,
    };
  }

  latestProbe(instanceId: string): AgentNetProbeRecord | undefined {
    const row = this.db.get<ProbeRow>(
      "SELECT * FROM agent_net_probes WHERE instance_id = ? ORDER BY probed_at DESC, rowid DESC LIMIT 1",
      [instanceId],
    );
    return row ? toProbe(row) : undefined;
  }

  insertMessage(input: InsertMessageInput): AgentNetMessage {
    this.db.run(
      `INSERT INTO agent_net_messages (id, from_instance_id, to_instance_id, channel, payload_json, correlation_id, ttl_ms, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id,
        input.fromInstanceId,
        input.toInstanceId,
        input.channel,
        JSON.stringify(input.payload ?? null),
        input.correlationId ?? null,
        input.ttlMs ?? null,
        input.now,
        input.expiresAt ?? null,
      ],
    );
    return {
      id: input.id,
      fromInstanceId: input.fromInstanceId,
      toInstanceId: input.toInstanceId,
      channel: input.channel,
      payload: input.payload,
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {}),
      createdAt: input.now,
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
    };
  }

  listMessages(filter: { peerId?: string; channel?: string; limit?: number; now?: string }): AgentNetMessage[] {
    const clauses: string[] = ["(expires_at IS NULL OR expires_at > ?)"];
    const params: Array<string | number | null> = [filter.now ?? new Date().toISOString()];
    if (filter.peerId) {
      clauses.push("(from_instance_id = ? OR to_instance_id = ?)");
      params.push(filter.peerId, filter.peerId);
    }
    if (filter.channel) {
      clauses.push("channel = ?");
      params.push(filter.channel);
    }
    const limit = Math.min(500, Math.max(1, filter.limit ?? 100));
    params.push(limit);
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db.all<MessageRow>(
      `SELECT * FROM agent_net_messages ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      params,
    ).map(toMessage);
  }

  insertDispatch(input: InsertDispatchInput): AgentNetDispatch {
    this.db.run(
      `INSERT INTO agent_net_dispatches (id, target_instance_id, action, params_json, status, correlation_id, timeout_ms, result_json, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, NULL, NULL, ?, ?)`,
      [
        input.id,
        input.targetInstanceId,
        input.action,
        input.params === undefined ? null : JSON.stringify(input.params),
        input.correlationId,
        input.timeoutMs,
        input.now,
        input.now,
      ],
    );
    return this.getDispatch(input.id)!;
  }

  getDispatch(id: string): AgentNetDispatch | undefined {
    const row = this.db.get<DispatchRow>("SELECT * FROM agent_net_dispatches WHERE id = ?", [id]);
    return row ? toDispatch(row) : undefined;
  }

  setDispatchStatus(input: {
    id: string;
    status: DispatchStatus;
    result?: unknown;
    error?: string;
    now: string;
  }): AgentNetDispatch | undefined {
    this.db.run(
      "UPDATE agent_net_dispatches SET status = ?, result_json = ?, error = ?, updated_at = ? WHERE id = ?",
      [
        input.status,
        input.result === undefined ? null : JSON.stringify(input.result),
        input.error ?? null,
        input.now,
        input.id,
      ],
    );
    return this.getDispatch(input.id);
  }

  insertInvitation(input: InsertInvitationInput): AgentNetInvitation {
    this.db.run(
      "INSERT INTO agent_net_invitations (id, code, scope, label, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
      [input.id, input.code, input.scope, input.label ?? null, input.createdAt, input.expiresAt],
    );
    return {
      id: input.id,
      code: input.code,
      scope: input.scope,
      ...(input.label ? { label: input.label } : {}),
      createdAt: input.createdAt,
      expiresAt: input.expiresAt,
    };
  }

  listInvitations(): AgentNetInvitation[] {
    return this.db.all<InvitationRow>(
      "SELECT * FROM agent_net_invitations ORDER BY created_at DESC, id DESC LIMIT 500",
    ).map(toInvitation);
  }

  revokeInvitation(id: string, now: string): AgentNetInvitation | undefined {
    this.db.run(
      "UPDATE agent_net_invitations SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?",
      [now, id],
    );
    const row = this.db.get<InvitationRow>("SELECT * FROM agent_net_invitations WHERE id = ?", [id]);
    return row ? toInvitation(row) : undefined;
  }
}
