import type { PluginSqliteDb } from "../../plugin-storage.js";
import {
  DEFAULT_SEAMLESS_SWITCH_POLICY,
  type HandoffHistoryStatus,
  type HandoffMode,
  type HandoffReason,
  type ParkedSessionRecord,
  type SeamlessSwitchPolicy,
  type SwitchHistoryEntry,
} from "./ids.js";

interface ParkedRow {
  thread_id: string;
  member_id: string;
  agent_key: string;
  agent: string;
  driver: string;
  model: string | null;
  execution_instance_id: string | null;
  clear_epoch: number;
  logical_session_id: string;
  watermark_seq: number;
  last_turn_id: string | null;
  estimated_context_tokens: number;
  native_resume_supported: number;
  parked_at: string;
  updated_at: string;
}

interface HistoryRow {
  id: string;
  thread_id: string;
  member_id: string;
  clear_epoch: number;
  from_agent: string | null;
  to_agent: string;
  mode: string;
  reason: string;
  from_seq: number;
  to_seq: number;
  included_messages: number;
  char_count: number;
  utf8_bytes: number;
  estimated_tokens: number;
  turn_id: string | null;
  status: string;
  created_at: string;
}

interface PolicyRow {
  id: number;
  context_window_ratio: number;
  max_cross_engine_tokens: number;
  max_utf8_bytes: number;
  idle_gap_minutes: number;
  auto_delta_on_return: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS parked_sessions (
  thread_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  agent_key TEXT NOT NULL,
  agent TEXT NOT NULL,
  driver TEXT NOT NULL,
  model TEXT,
  execution_instance_id TEXT,
  clear_epoch INTEGER NOT NULL,
  logical_session_id TEXT NOT NULL,
  watermark_seq INTEGER NOT NULL DEFAULT 0,
  last_turn_id TEXT,
  estimated_context_tokens INTEGER NOT NULL DEFAULT 0,
  native_resume_supported INTEGER NOT NULL DEFAULT 1,
  parked_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, member_id, agent_key, clear_epoch)
);
CREATE INDEX IF NOT EXISTS idx_parked_thread ON parked_sessions(thread_id, member_id);
CREATE TABLE IF NOT EXISTS handoff_history (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  from_agent TEXT,
  to_agent TEXT NOT NULL,
  mode TEXT NOT NULL,
  reason TEXT NOT NULL,
  from_seq INTEGER NOT NULL,
  to_seq INTEGER NOT NULL,
  included_messages INTEGER NOT NULL,
  char_count INTEGER NOT NULL,
  utf8_bytes INTEGER NOT NULL,
  estimated_tokens INTEGER NOT NULL,
  turn_id TEXT,
  status TEXT NOT NULL,
  clear_epoch INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_handoff_thread ON handoff_history(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_handoff_turn ON handoff_history(turn_id);
CREATE TABLE IF NOT EXISTS switch_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  context_window_ratio REAL NOT NULL,
  max_cross_engine_tokens INTEGER NOT NULL,
  max_utf8_bytes INTEGER NOT NULL,
  idle_gap_minutes INTEGER NOT NULL,
  auto_delta_on_return INTEGER NOT NULL
);
`;

function toParked(row: ParkedRow): ParkedSessionRecord {
  return {
    threadId: row.thread_id,
    memberId: row.member_id,
    agentKey: row.agent_key,
    agent: row.agent,
    driver: row.driver,
    ...(row.model ? { model: row.model } : {}),
    ...(row.execution_instance_id ? { executionInstanceId: row.execution_instance_id } : {}),
    clearEpoch: row.clear_epoch,
    logicalSessionId: row.logical_session_id,
    watermarkSeq: row.watermark_seq,
    ...(row.last_turn_id ? { lastTurnId: row.last_turn_id } : {}),
    estimatedContextTokens: row.estimated_context_tokens,
    nativeResumeSupported: row.native_resume_supported === 1,
    parkedAt: row.parked_at,
    updatedAt: row.updated_at,
  };
}

function toHistory(row: HistoryRow): SwitchHistoryEntry {
  return {
    id: row.id,
    threadId: row.thread_id,
    memberId: row.member_id,
    ...(row.from_agent ? { fromAgent: row.from_agent } : {}),
    toAgent: row.to_agent,
    mode: row.mode as HandoffMode,
    reason: row.reason as HandoffReason,
    fromSeq: row.from_seq,
    toSeq: row.to_seq,
    includedMessages: row.included_messages,
    charCount: row.char_count,
    utf8Bytes: row.utf8_bytes,
    estimatedTokens: row.estimated_tokens,
    ...(row.turn_id ? { turnId: row.turn_id } : {}),
    status: row.status as HandoffHistoryStatus,
    clearEpoch: row.clear_epoch,
    createdAt: row.created_at,
  };
}

export interface UpsertParkedInput {
  threadId: string;
  memberId: string;
  agentKey: string;
  agent: string;
  driver: string;
  model?: string;
  executionInstanceId?: string;
  clearEpoch: number;
  logicalSessionId: string;
  watermarkSeq: number;
  lastTurnId?: string;
  estimatedContextTokens?: number;
  nativeResumeSupported?: boolean;
  now: string;
}

export interface InsertHistoryInput {
  id: string;
  threadId: string;
  memberId: string;
  fromAgent?: string;
  toAgent: string;
  mode: HandoffMode;
  reason: HandoffReason;
  fromSeq: number;
  toSeq: number;
  includedMessages: number;
  charCount: number;
  utf8Bytes: number;
  estimatedTokens: number;
  turnId?: string;
  status: HandoffHistoryStatus;
  clearEpoch: number;
  now: string;
}

/** Private SQLite store for seamless engine switching. One kernel = one store. */
export class SeamlessSwitchStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
    const columns = this.db.all<{ name: string }>("PRAGMA table_info(handoff_history)");
    if (!columns.some((column) => column.name === "clear_epoch")) {
      this.db.exec("ALTER TABLE handoff_history ADD COLUMN clear_epoch INTEGER NOT NULL DEFAULT 0");
    }
    const existing = this.db.get<PolicyRow>("SELECT * FROM switch_policy WHERE id = 1");
    if (!existing) {
      this.db.run(
        "INSERT INTO switch_policy (id, context_window_ratio, max_cross_engine_tokens, max_utf8_bytes, idle_gap_minutes, auto_delta_on_return) VALUES (1, ?, ?, ?, ?, ?)",
        [
          DEFAULT_SEAMLESS_SWITCH_POLICY.contextWindowRatio,
          DEFAULT_SEAMLESS_SWITCH_POLICY.maxCrossEngineTokens,
          DEFAULT_SEAMLESS_SWITCH_POLICY.maxUtf8Bytes,
          DEFAULT_SEAMLESS_SWITCH_POLICY.idleGapMinutes,
          DEFAULT_SEAMLESS_SWITCH_POLICY.autoDeltaOnReturn ? 1 : 0,
        ],
      );
    }
  }

  upsertParked(input: UpsertParkedInput): ParkedSessionRecord {
    const existing = this.getParked(input.threadId, input.memberId, input.agentKey, input.clearEpoch);
    this.db.run(
      `INSERT INTO parked_sessions (
         thread_id, member_id, agent_key, agent, driver, model, execution_instance_id,
         clear_epoch, logical_session_id, watermark_seq, last_turn_id,
         estimated_context_tokens, native_resume_supported, parked_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id, member_id, agent_key, clear_epoch) DO UPDATE SET
         agent = excluded.agent,
         driver = excluded.driver,
         model = excluded.model,
         execution_instance_id = excluded.execution_instance_id,
         logical_session_id = excluded.logical_session_id,
         watermark_seq = excluded.watermark_seq,
         last_turn_id = excluded.last_turn_id,
         estimated_context_tokens = excluded.estimated_context_tokens,
         native_resume_supported = excluded.native_resume_supported,
         updated_at = excluded.updated_at`,
      [
        input.threadId,
        input.memberId,
        input.agentKey,
        input.agent,
        input.driver,
        input.model ?? existing?.model ?? null,
        input.executionInstanceId ?? existing?.executionInstanceId ?? null,
        input.clearEpoch,
        input.logicalSessionId,
        input.watermarkSeq,
        input.lastTurnId ?? existing?.lastTurnId ?? null,
        input.estimatedContextTokens ?? existing?.estimatedContextTokens ?? 0,
        input.nativeResumeSupported === undefined
          ? (existing?.nativeResumeSupported === false ? 0 : 1)
          : input.nativeResumeSupported ? 1 : 0,
        existing?.parkedAt ?? input.now,
        input.now,
      ],
    );
    return this.getParked(input.threadId, input.memberId, input.agentKey, input.clearEpoch)!;
  }

  /** Advance a parked engine's watermark after a completed turn. Never moves backwards. */
  advanceWatermark(input: {
    threadId: string;
    memberId: string;
    agentKey: string;
    clearEpoch: number;
    watermarkSeq: number;
    lastTurnId?: string;
    estimatedContextTokens?: number;
    now: string;
  }): ParkedSessionRecord | undefined {
    const existing = this.getParked(input.threadId, input.memberId, input.agentKey, input.clearEpoch);
    if (!existing) return undefined;
    const nextWatermark = Math.max(existing.watermarkSeq, input.watermarkSeq);
    this.db.run(
      "UPDATE parked_sessions SET watermark_seq = ?, last_turn_id = ?, estimated_context_tokens = ?, updated_at = ? WHERE thread_id = ? AND member_id = ? AND agent_key = ? AND clear_epoch = ?",
      [
        nextWatermark,
        input.lastTurnId ?? existing.lastTurnId ?? null,
        input.estimatedContextTokens ?? existing.estimatedContextTokens,
        input.now,
        input.threadId,
        input.memberId,
        input.agentKey,
        input.clearEpoch,
      ],
    );
    return this.getParked(input.threadId, input.memberId, input.agentKey, input.clearEpoch);
  }

  getParked(threadId: string, memberId: string, agentKey: string, clearEpoch: number): ParkedSessionRecord | undefined {
    const row = this.db.get<ParkedRow>(
      "SELECT * FROM parked_sessions WHERE thread_id = ? AND member_id = ? AND agent_key = ? AND clear_epoch = ?",
      [threadId, memberId, agentKey, clearEpoch],
    );
    return row ? toParked(row) : undefined;
  }

  listParked(threadId: string, memberId?: string, clearEpoch?: number): ParkedSessionRecord[] {
    const clauses = ["thread_id = ?"];
    const params: Array<string | number | null> = [threadId];
    if (memberId) {
      clauses.push("member_id = ?");
      params.push(memberId);
    }
    if (clearEpoch !== undefined) {
      clauses.push("clear_epoch = ?");
      params.push(clearEpoch);
    }
    return this.db.all<ParkedRow>(
      `SELECT * FROM parked_sessions WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC, watermark_seq DESC, agent_key ASC`,
      params,
    ).map(toParked);
  }

  /** Thread-scoped parked lookup: an engine switch creates a fresh member row,
   *  so member隔离 would hide the peer engine's turns. When memberId is undefined
   *  the newest record for the agentKey wins (deterministic ordering). */
  getParkedForEngine(threadId: string, agentKey: string, clearEpoch: number, memberId?: string): ParkedSessionRecord | undefined {
    const rows = memberId
      ? [this.getParked(threadId, memberId, agentKey, clearEpoch)].filter((row): row is ParkedSessionRecord => row !== undefined)
      : this.db.all<ParkedRow>(
          "SELECT * FROM parked_sessions WHERE thread_id = ? AND agent_key = ? AND clear_epoch = ? ORDER BY updated_at DESC, watermark_seq DESC, agent_key ASC LIMIT 1",
          [threadId, agentKey, clearEpoch],
        ).map(toParked);
    return rows[0];
  }

  clearParked(input: { threadId: string; agent?: string; memberId?: string }): number {
    const clauses = ["thread_id = ?"];
    const params: Array<string | number | null> = [input.threadId];
    if (input.memberId) {
      clauses.push("member_id = ?");
      params.push(input.memberId);
    }
    if (input.agent) {
      clauses.push("(agent = ? OR agent_key = ?)");
      params.push(input.agent, input.agent);
    }
    const where = clauses.join(" AND ");
    const count = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM parked_sessions WHERE ${where}`, params)?.n ?? 0;
    this.db.run(`DELETE FROM parked_sessions WHERE ${where}`, params);
    return count;
  }

  insertHistory(input: InsertHistoryInput): SwitchHistoryEntry {
    this.db.run(
      `INSERT INTO handoff_history (
         id, thread_id, member_id, from_agent, to_agent, mode, reason,
         from_seq, to_seq, included_messages, char_count, utf8_bytes,
         estimated_tokens, turn_id, status, clear_epoch, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id,
        input.threadId,
        input.memberId,
        input.fromAgent ?? null,
        input.toAgent,
        input.mode,
        input.reason,
        input.fromSeq,
        input.toSeq,
        input.includedMessages,
        input.charCount,
        input.utf8Bytes,
        input.estimatedTokens,
        input.turnId ?? null,
        input.status,
        input.clearEpoch,
        input.now,
      ],
    );
    return this.getHistory(input.id)!;
  }

  getHistory(id: string): SwitchHistoryEntry | undefined {
    const row = this.db.get<HistoryRow>("SELECT * FROM handoff_history WHERE id = ?", [id]);
    return row ? toHistory(row) : undefined;
  }

  setHistoryStatus(id: string, status: HandoffHistoryStatus): SwitchHistoryEntry | undefined {
    this.db.run("UPDATE handoff_history SET status = ? WHERE id = ?", [status, id]);
    return this.getHistory(id);
  }

  /** Most recent non-terminal (injected) entry for a turn, used by after-turn settlement. */
  latestInjectedForTurn(turnId: string): SwitchHistoryEntry | undefined {
    const row = this.db.get<HistoryRow>(
      "SELECT * FROM handoff_history WHERE turn_id = ? AND status = 'injected' ORDER BY created_at DESC, id DESC LIMIT 1",
      [turnId],
    );
    return row ? toHistory(row) : undefined;
  }

  listHistory(threadId: string, limit = 50, clearEpoch?: number): SwitchHistoryEntry[] {
    const capped = Math.min(500, Math.max(1, limit));
    if (clearEpoch !== undefined) {
      return this.db.all<HistoryRow>(
        "SELECT * FROM handoff_history WHERE thread_id = ? AND clear_epoch = ? ORDER BY created_at DESC, id DESC LIMIT ?",
        [threadId, clearEpoch, capped],
      ).map(toHistory);
    }
    return this.db.all<HistoryRow>(
      "SELECT * FROM handoff_history WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
      [threadId, capped],
    ).map(toHistory);
  }

  getPolicy(): SeamlessSwitchPolicy {
    const row = this.db.get<PolicyRow>("SELECT * FROM switch_policy WHERE id = 1");
    if (!row) return { ...DEFAULT_SEAMLESS_SWITCH_POLICY };
    return {
      contextWindowRatio: row.context_window_ratio,
      maxCrossEngineTokens: row.max_cross_engine_tokens,
      maxUtf8Bytes: row.max_utf8_bytes,
      idleGapMinutes: row.idle_gap_minutes,
      autoDeltaOnReturn: row.auto_delta_on_return === 1,
    };
  }

  setPolicy(policy: SeamlessSwitchPolicy): SeamlessSwitchPolicy {
    this.db.run(
      "UPDATE switch_policy SET context_window_ratio = ?, max_cross_engine_tokens = ?, max_utf8_bytes = ?, idle_gap_minutes = ?, auto_delta_on_return = ? WHERE id = 1",
      [
        policy.contextWindowRatio,
        policy.maxCrossEngineTokens,
        policy.maxUtf8Bytes,
        policy.idleGapMinutes,
        policy.autoDeltaOnReturn ? 1 : 0,
      ],
    );
    return this.getPolicy();
  }
}
