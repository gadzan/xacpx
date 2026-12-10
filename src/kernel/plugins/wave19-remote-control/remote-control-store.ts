import { randomUUID } from "node:crypto";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { PluginSqliteDb } from "../../plugin-storage.js";
import {
  DEFAULT_REMOTE_CONTROL_POLICY,
  REMOTE_CONTROL_LEASE_MS,
  type RemoteControlAuditEntry,
  type RemoteControlLease,
  type RemoteControlPolicy,
  type RemoteControlStopReason,
  type RemoteDisplay,
  type RemoteTransport,
} from "./ids.js";

/**
 * Private SQLite store for the remote-control plugin.
 *
 * One row of policy, at most one active lease (enforced by clearing expired
 * leases before every read/write), the last clipboard payload, a bounded
 * signaling queue, and an append-only audit log — all in the plugin's own
 * `remote-control.sqlite`, never the core database.
 */

export const SIGNALING_PAYLOAD_MAX_CHARS = 64 * 1024;
export const SIGNALING_QUEUE_MAX = 200;
export const CLIPBOARD_MAX_CHARS = 16_384;
export const AUDIT_KEEP = 500;
/** Recent lease tombstones kept so evicted holders learn the real stop reason. */
export const TOMBSTONE_KEEP = 200;

interface PolicyRow {
  idle_timeout_minutes: number;
  clipboard_sync_enabled: number;
  privacy_screen_enabled: number;
  away_guard_enabled: number;
  allow_takeover: number;
  preferred_transport: string;
  ice_route_override: string;
}

interface LeaseRow {
  lease_id: string;
  holder_id: string;
  holder_name: string | null;
  transport: string;
  display_id: string;
  acquired_at: string;
  expires_at: number;
  last_heartbeat_at: number;
  last_activity_at: number;
}

interface SignalRow {
  id: number;
  lease_id: string;
  kind: string;
  payload_json: string;
  created_at: string;
}

interface AuditRow {
  id: number;
  at: string;
  action: string;
  detail: string;
}

const IDLE_TIMEOUTS = [0, 1, 5, 10, 15, 30] as const;
const TRANSPORTS = ["webrtc", "rfb"] as const;
const TRANSPORT_PREFS = ["auto", "webrtc", "rfb"] as const;
const ICE_ROUTES = ["auto", "direct", "relay"] as const;

function invalid(message: string): never {
  throw new RpcError("invalid-argument", message);
}

function toPolicy(row: PolicyRow | undefined): RemoteControlPolicy {
  if (!row) return { ...DEFAULT_REMOTE_CONTROL_POLICY };
  return {
    idleTimeoutMinutes: (IDLE_TIMEOUTS as readonly number[]).includes(row.idle_timeout_minutes)
      ? (row.idle_timeout_minutes as RemoteControlPolicy["idleTimeoutMinutes"])
      : DEFAULT_REMOTE_CONTROL_POLICY.idleTimeoutMinutes,
    clipboardSyncEnabled: row.clipboard_sync_enabled === 1,
    privacyScreenEnabled: row.privacy_screen_enabled === 1,
    awayGuardEnabled: row.away_guard_enabled === 1,
    allowTakeover: row.allow_takeover === 1,
    preferredTransport: (TRANSPORT_PREFS as readonly string[]).includes(row.preferred_transport)
      ? (row.preferred_transport as RemoteControlPolicy["preferredTransport"])
      : DEFAULT_REMOTE_CONTROL_POLICY.preferredTransport,
    iceRouteOverride: (ICE_ROUTES as readonly string[]).includes(row.ice_route_override)
      ? (row.ice_route_override as RemoteControlPolicy["iceRouteOverride"])
      : DEFAULT_REMOTE_CONTROL_POLICY.iceRouteOverride,
  };
}

function toLease(row: LeaseRow): RemoteControlLease {
  return {
    leaseId: row.lease_id,
    holderId: row.holder_id,
    ...(row.holder_name ? { holderName: row.holder_name } : {}),
    transport: row.transport === "rfb" ? "rfb" : "webrtc",
    displayId: row.display_id,
    acquiredAt: row.acquired_at,
    expiresAt: row.expires_at,
    lastHeartbeatAt: row.last_heartbeat_at,
    lastActivityAt: row.last_activity_at,
    inputOwner: true,
  };
}

export interface RemoteControlStoreOptions {
  now?: () => number;
}

export class RemoteControlStore {
  private readonly db: PluginSqliteDb;
  private readonly nowFn: () => number;

  constructor(db: PluginSqliteDb, options: RemoteControlStoreOptions = {}) {
    this.db = db;
    this.nowFn = options.now ?? Date.now;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS remote_control_policy (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        idle_timeout_minutes INTEGER NOT NULL DEFAULT 5,
        clipboard_sync_enabled INTEGER NOT NULL DEFAULT 1,
        privacy_screen_enabled INTEGER NOT NULL DEFAULT 0,
        away_guard_enabled INTEGER NOT NULL DEFAULT 1,
        allow_takeover INTEGER NOT NULL DEFAULT 1,
        preferred_transport TEXT NOT NULL DEFAULT 'auto',
        ice_route_override TEXT NOT NULL DEFAULT 'auto'
      );
      CREATE TABLE IF NOT EXISTS remote_control_lease (
        lease_id TEXT PRIMARY KEY,
        holder_id TEXT NOT NULL,
        holder_name TEXT,
        transport TEXT NOT NULL,
        display_id TEXT NOT NULL,
        acquired_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        last_heartbeat_at INTEGER NOT NULL,
        last_activity_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS remote_control_clipboard (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        text TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS remote_control_signaling (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        lease_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS remote_control_signaling_lease_idx ON remote_control_signaling(lease_id, id);
      CREATE TABLE IF NOT EXISTS remote_control_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS remote_control_lease_tombstones (
        lease_id TEXT PRIMARY KEY,
        stop_reason TEXT NOT NULL,
        stopped_at TEXT NOT NULL
      );
    `);
  }

  // ---- policy ------------------------------------------------------------

  getPolicy(): RemoteControlPolicy {
    const row = this.db.get<PolicyRow>("SELECT * FROM remote_control_policy WHERE id = 1");
    return toPolicy(row);
  }

  setPolicy(patch: Partial<RemoteControlPolicy>): RemoteControlPolicy {
    const current = this.getPolicy();
    const next: RemoteControlPolicy = { ...current };
    if (patch.idleTimeoutMinutes !== undefined) {
      if (!(IDLE_TIMEOUTS as readonly number[]).includes(patch.idleTimeoutMinutes)) {
        invalid(`idleTimeoutMinutes must be one of ${IDLE_TIMEOUTS.join(", ")}`);
      }
      next.idleTimeoutMinutes = patch.idleTimeoutMinutes;
    }
    if (patch.clipboardSyncEnabled !== undefined) next.clipboardSyncEnabled = patch.clipboardSyncEnabled === true;
    if (patch.privacyScreenEnabled !== undefined) next.privacyScreenEnabled = patch.privacyScreenEnabled === true;
    if (patch.awayGuardEnabled !== undefined) next.awayGuardEnabled = patch.awayGuardEnabled === true;
    if (patch.allowTakeover !== undefined) next.allowTakeover = patch.allowTakeover === true;
    if (patch.preferredTransport !== undefined) {
      if (!(TRANSPORT_PREFS as readonly string[]).includes(patch.preferredTransport)) invalid("preferredTransport must be auto, webrtc or rfb");
      next.preferredTransport = patch.preferredTransport;
    }
    if (patch.iceRouteOverride !== undefined) {
      if (!(ICE_ROUTES as readonly string[]).includes(patch.iceRouteOverride)) invalid("iceRouteOverride must be auto, direct or relay");
      next.iceRouteOverride = patch.iceRouteOverride;
    }
    this.db.run(
      `INSERT INTO remote_control_policy (
         id, idle_timeout_minutes, clipboard_sync_enabled, privacy_screen_enabled,
         away_guard_enabled, allow_takeover, preferred_transport, ice_route_override)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         idle_timeout_minutes = excluded.idle_timeout_minutes,
         clipboard_sync_enabled = excluded.clipboard_sync_enabled,
         privacy_screen_enabled = excluded.privacy_screen_enabled,
         away_guard_enabled = excluded.away_guard_enabled,
         allow_takeover = excluded.allow_takeover,
         preferred_transport = excluded.preferred_transport,
         ice_route_override = excluded.ice_route_override`,
      [
        next.idleTimeoutMinutes,
        next.clipboardSyncEnabled ? 1 : 0,
        next.privacyScreenEnabled ? 1 : 0,
        next.awayGuardEnabled ? 1 : 0,
        next.allowTakeover ? 1 : 0,
        next.preferredTransport,
        next.iceRouteOverride,
      ],
    );
    this.audit("policy.set", `idle=${next.idleTimeoutMinutes}m transport=${next.preferredTransport} takeover=${next.allowTakeover}`);
    return next;
  }

  // ---- leases ------------------------------------------------------------

  /**
   * Record why a lease ended so the evicted holder learns the real reason
   * (takeover/release/idle) instead of a blanket heartbeat-expired.
   * Bounded to the most recent TOMBSTONE_KEEP rows.
   */
  private tombstone(leaseId: string, reason: RemoteControlStopReason): void {
    this.db.run(
      `INSERT INTO remote_control_lease_tombstones (lease_id, stop_reason, stopped_at) VALUES (?, ?, ?)
       ON CONFLICT(lease_id) DO UPDATE SET stop_reason = excluded.stop_reason, stopped_at = excluded.stopped_at`,
      [leaseId, reason, new Date(this.nowFn()).toISOString()],
    );
    this.db.run(
      `DELETE FROM remote_control_lease_tombstones WHERE lease_id NOT IN (
         SELECT lease_id FROM remote_control_lease_tombstones ORDER BY stopped_at DESC LIMIT ?
       )`,
      [TOMBSTONE_KEEP],
    );
  }

  /** Real stop reason for a lease that is no longer active, if we recorded one. */
  stoppedReason(leaseId: string): RemoteControlStopReason | undefined {
    if (!leaseId) return undefined;
    const row = this.db.get<{ stop_reason: string }>(
      "SELECT stop_reason FROM remote_control_lease_tombstones WHERE lease_id = ?",
      [leaseId],
    );
    return row ? (row.stop_reason as RemoteControlStopReason) : undefined;
  }

  /**
   * Drop a lease whose heartbeat window has passed. Returns the stopped lease
   * (with stop reason) when one was cleared, so callers can audit it.
   */
  expireLeaseIfStale(nowMs = this.nowFn()): { lease: RemoteControlLease; stopReason: RemoteControlStopReason } | undefined {
    const row = this.db.get<LeaseRow>("SELECT * FROM remote_control_lease LIMIT 1");
    if (!row) return undefined;
    if (nowMs <= row.expires_at) return undefined;
    this.db.transaction(() => {
      this.db.run("DELETE FROM remote_control_lease WHERE lease_id = ?", [row.lease_id]);
      this.db.run("DELETE FROM remote_control_signaling WHERE lease_id = ?", [row.lease_id]);
    });
    this.tombstone(row.lease_id, "heartbeat-expired");
    this.audit("lease.expired", `lease=${row.lease_id} holder=${row.holder_id} reason=heartbeat-expired`);
    return { lease: toLease(row), stopReason: "heartbeat-expired" };
  }

  activeLease(): RemoteControlLease | undefined {
    this.expireLeaseIfStale();
    const row = this.db.get<LeaseRow>("SELECT * FROM remote_control_lease LIMIT 1");
    return row ? toLease(row) : undefined;
  }

  findLease(leaseId: string): RemoteControlLease | undefined {
    this.expireLeaseIfStale();
    if (!leaseId) return undefined;
    const row = this.db.get<LeaseRow>("SELECT * FROM remote_control_lease WHERE lease_id = ?", [leaseId]);
    return row ? toLease(row) : undefined;
  }

  private writeLease(lease: RemoteControlLease): void {
    this.db.run(
      `INSERT INTO remote_control_lease (
         lease_id, holder_id, holder_name, transport, display_id, acquired_at,
         expires_at, last_heartbeat_at, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(lease_id) DO UPDATE SET
         holder_id = excluded.holder_id,
         holder_name = excluded.holder_name,
         transport = excluded.transport,
         display_id = excluded.display_id,
         acquired_at = excluded.acquired_at,
         expires_at = excluded.expires_at,
         last_heartbeat_at = excluded.last_heartbeat_at,
         last_activity_at = excluded.last_activity_at`,
      [
        lease.leaseId,
        lease.holderId,
        lease.holderName ?? null,
        lease.transport,
        lease.displayId,
        lease.acquiredAt,
        lease.expiresAt,
        lease.lastHeartbeatAt,
        lease.lastActivityAt,
      ],
    );
  }

  acquireLease(input: {
    holderId: string;
    holderName?: string;
    transport: RemoteTransport;
    displayId: string;
    takeover?: boolean;
    allowTakeover: boolean;
  }): { lease: RemoteControlLease; replacedLeaseId?: string } {
    const nowMs = this.nowFn();
    this.expireLeaseIfStale(nowMs);
    const existing = this.db.get<LeaseRow>("SELECT * FROM remote_control_lease LIMIT 1");
    let replacedLeaseId: string | undefined;
    if (existing) {
      if (input.takeover !== true) {
        throw new RpcError("lease-occupied", `remote control is held by ${existing.holder_name ?? existing.holder_id}`);
      }
      if (!input.allowTakeover) {
        throw new RpcError("takeover-denied", "policy.allowTakeover is false");
      }
      replacedLeaseId = existing.lease_id;
      this.db.transaction(() => {
        this.db.run("DELETE FROM remote_control_lease WHERE lease_id = ?", [existing.lease_id]);
        this.db.run("DELETE FROM remote_control_signaling WHERE lease_id = ?", [existing.lease_id]);
      });
      this.tombstone(existing.lease_id, "takeover");
      this.audit("lease.takeover", `old=${existing.lease_id} holder=${existing.holder_id} newHolder=${input.holderId}`);
    }
    const lease: RemoteControlLease = {
      leaseId: `lease-${randomUUID()}`,
      holderId: input.holderId,
      ...(input.holderName ? { holderName: input.holderName } : {}),
      transport: input.transport,
      displayId: input.displayId,
      acquiredAt: new Date(nowMs).toISOString(),
      expiresAt: nowMs + REMOTE_CONTROL_LEASE_MS,
      lastHeartbeatAt: nowMs,
      lastActivityAt: nowMs,
      inputOwner: true,
    };
    this.writeLease(lease);
    this.audit(
      replacedLeaseId ? "lease.acquired.takeover" : "lease.acquired",
      `lease=${lease.leaseId} holder=${lease.holderId} transport=${lease.transport} display=${lease.displayId}`,
    );
    return { lease, ...(replacedLeaseId ? { replacedLeaseId } : {}) };
  }

  heartbeat(leaseId: string, observed: { rttMs?: number; idleMs?: number }): { lease?: RemoteControlLease; stopReason?: RemoteControlStopReason } {
    const nowMs = this.nowFn();
    const row = this.db.get<LeaseRow>("SELECT * FROM remote_control_lease WHERE lease_id = ?", [leaseId]);
    if (!row) return { stopReason: this.stoppedReason(leaseId) ?? "heartbeat-expired" };
    if (nowMs > row.expires_at) {
      this.expireLeaseIfStale(nowMs);
      return { stopReason: this.stoppedReason(leaseId) ?? "heartbeat-expired" };
    }
    const policy = this.getPolicy();
    const idleMs = typeof observed.idleMs === "number" && observed.idleMs >= 0
      ? observed.idleMs
      : nowMs - row.last_activity_at;
    if (policy.idleTimeoutMinutes > 0 && idleMs >= policy.idleTimeoutMinutes * 60_000) {
      this.db.transaction(() => {
        this.db.run("DELETE FROM remote_control_lease WHERE lease_id = ?", [leaseId]);
        this.db.run("DELETE FROM remote_control_signaling WHERE lease_id = ?", [leaseId]);
      });
      this.tombstone(leaseId, "idle-timeout");
      this.audit("lease.idle-timeout", `lease=${leaseId} idleMs=${Math.floor(idleMs)} limit=${policy.idleTimeoutMinutes}m`);
      return { stopReason: "idle-timeout" };
    }
    const refreshed: RemoteControlLease = {
      ...toLease(row),
      expiresAt: nowMs + REMOTE_CONTROL_LEASE_MS,
      lastHeartbeatAt: nowMs,
      lastActivityAt: observed.idleMs === 0 ? nowMs : row.last_activity_at,
    };
    this.writeLease(refreshed);
    return { lease: refreshed };
  }

  touchActivity(leaseId: string): void {
    const nowMs = this.nowFn();
    this.db.run("UPDATE remote_control_lease SET last_activity_at = ? WHERE lease_id = ?", [nowMs, leaseId]);
  }

  releaseLease(leaseId: string, reason: RemoteControlStopReason): boolean {
    const existing = this.db.get<LeaseRow>("SELECT * FROM remote_control_lease WHERE lease_id = ?", [leaseId]);
    if (!existing) return false;
    this.db.transaction(() => {
      this.db.run("DELETE FROM remote_control_lease WHERE lease_id = ?", [leaseId]);
      this.db.run("DELETE FROM remote_control_signaling WHERE lease_id = ?", [leaseId]);
    });
    this.tombstone(leaseId, reason);
    this.audit("lease.released", `lease=${leaseId} holder=${existing.holder_id} reason=${reason}`);
    return true;
  }

  setLeaseDisplay(leaseId: string, displayId: string): RemoteControlLease | undefined {
    const lease = this.findLease(leaseId);
    if (!lease) return undefined;
    const updated = { ...lease, displayId };
    this.writeLease(updated);
    this.audit("display.select", `lease=${leaseId} display=${displayId}`);
    return updated;
  }

  // ---- clipboard -----------------------------------------------------------

  getClipboard(): string {
    const row = this.db.get<{ text: string }>("SELECT text FROM remote_control_clipboard WHERE id = 1");
    return row?.text ?? "";
  }

  setClipboard(text: string): void {
    if (text.length > CLIPBOARD_MAX_CHARS) invalid(`clipboard text exceeds ${CLIPBOARD_MAX_CHARS} characters`);
    this.db.run(
      `INSERT INTO remote_control_clipboard (id, text, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
      [text, new Date(this.nowFn()).toISOString()],
    );
    this.audit("clipboard.push", `chars=${text.length}`);
  }

  // ---- signaling -----------------------------------------------------------

  enqueueSignal(leaseId: string, kind: "offer" | "answer" | "ice", payload: unknown): void {
    const serialized = JSON.stringify(payload ?? null);
    if (serialized.length > SIGNALING_PAYLOAD_MAX_CHARS) {
      invalid(`signaling payload exceeds ${SIGNALING_PAYLOAD_MAX_CHARS} characters`);
    }
    this.db.run(
      "INSERT INTO remote_control_signaling (lease_id, kind, payload_json, created_at) VALUES (?, ?, ?, ?)",
      [leaseId, kind, serialized, new Date(this.nowFn()).toISOString()],
    );
    this.db.run(
      `DELETE FROM remote_control_signaling WHERE lease_id = ? AND id NOT IN (
         SELECT id FROM remote_control_signaling WHERE lease_id = ? ORDER BY id DESC LIMIT ?
       )`,
      [leaseId, leaseId, SIGNALING_QUEUE_MAX],
    );
  }

  pollSignals(leaseId: string, afterId = 0, limit = 100): Array<{ id: number; kind: string; payload: unknown }> {
    const rows = this.db.all<SignalRow>(
      "SELECT id, lease_id, kind, payload_json, created_at FROM remote_control_signaling WHERE lease_id = ? AND id > ? ORDER BY id ASC LIMIT ?",
      [leaseId, afterId, Math.max(1, Math.min(500, limit))],
    );
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      payload: JSON.parse(row.payload_json) as unknown,
    }));
  }

  signalCursor(leaseId: string): number {
    const row = this.db.get<{ max_id: number | null }>(
      "SELECT MAX(id) AS max_id FROM remote_control_signaling WHERE lease_id = ?",
      [leaseId],
    );
    return row?.max_id ?? 0;
  }

  // ---- audit -----------------------------------------------------------------

  audit(action: string, detail: string): void {
    this.db.run(
      "INSERT INTO remote_control_audit (at, action, detail) VALUES (?, ?, ?)",
      [new Date(this.nowFn()).toISOString(), action, detail.slice(0, 500)],
    );
    this.db.run(
      `DELETE FROM remote_control_audit WHERE id NOT IN (
         SELECT id FROM remote_control_audit ORDER BY id DESC LIMIT ?
       )`,
      [AUDIT_KEEP],
    );
  }

  listAudit(limit = 100): RemoteControlAuditEntry[] {
    const rows = this.db.all<AuditRow>(
      "SELECT id, at, action, detail FROM remote_control_audit ORDER BY id DESC LIMIT ?",
      [Math.max(1, Math.min(AUDIT_KEEP, limit))],
    );
    return rows.map((row) => ({ id: String(row.id), at: row.at, action: row.action, detail: row.detail }));
  }

  /** Transport preference is stored server-side only; keep the constant referenced for RPC shaping. */
  static transports(): readonly RemoteTransport[] {
    return TRANSPORTS;
  }
}
