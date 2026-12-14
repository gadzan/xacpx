import type { PluginSqliteDb } from "../../plugin-storage.js";
import type {
  CollabEnvelope,
  CollabGraphEdge,
  CollabGraphNode,
  CollabMode,
  CollabStatus,
  CollabThreadKind,
  CollabVerdict,
} from "./ids.js";

interface EnvelopeRow {
  id: string;
  instance_id: string;
  source_thread_id: string;
  source_title: string;
  source_kind: string;
  target_thread_id: string;
  target_title: string;
  target_kind: string;
  mode: string;
  status: string;
  correlation_id: string;
  parent_envelope_id: string | null;
  depth: number;
  auto_return: number;
  round: number | null;
  max_rounds: number | null;
  verdict: string | null;
  summary: string;
  target_turn_id: string | null;
  reply_text: string | null;
  created_at: string;
  updated_at: string;
  settled_at: string | null;
}

const COLUMNS = [
  "id", "instance_id", "source_thread_id", "source_title", "source_kind",
  "target_thread_id", "target_title", "target_kind", "mode", "status",
  "correlation_id", "parent_envelope_id", "depth", "auto_return", "round",
  "max_rounds", "verdict", "summary", "target_turn_id", "reply_text",
  "created_at", "updated_at", "settled_at",
] as const;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS collab_envelopes (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  source_thread_id TEXT NOT NULL,
  source_title TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  target_thread_id TEXT NOT NULL,
  target_title TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  parent_envelope_id TEXT,
  depth INTEGER NOT NULL,
  auto_return INTEGER NOT NULL DEFAULT 0,
  round INTEGER,
  max_rounds INTEGER,
  verdict TEXT,
  summary TEXT NOT NULL,
  target_turn_id TEXT,
  reply_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  settled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_collab_source ON collab_envelopes(instance_id, source_thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_collab_target ON collab_envelopes(instance_id, target_thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_collab_correlation ON collab_envelopes(instance_id, correlation_id);
CREATE INDEX IF NOT EXISTS idx_collab_turn ON collab_envelopes(target_turn_id);
`;

function toEnvelope(row: EnvelopeRow): CollabEnvelope {
  return {
    id: row.id,
    sourceThreadId: row.source_thread_id,
    sourceTitle: row.source_title,
    sourceKind: row.source_kind as CollabThreadKind,
    targetThreadId: row.target_thread_id,
    targetTitle: row.target_title,
    targetKind: row.target_kind as CollabThreadKind,
    mode: row.mode as CollabMode,
    status: row.status as CollabStatus,
    correlationId: row.correlation_id,
    ...(row.parent_envelope_id ? { parentEnvelopeId: row.parent_envelope_id } : {}),
    depth: row.depth,
    autoReturn: row.auto_return === 1,
    ...(row.round !== null ? { round: row.round } : {}),
    ...(row.max_rounds !== null ? { maxRounds: row.max_rounds } : {}),
    ...(row.verdict ? { verdict: row.verdict as CollabVerdict } : {}),
    summary: row.summary,
    ...(row.target_turn_id ? { targetTurnId: row.target_turn_id } : {}),
    ...(row.reply_text !== null ? { replyText: row.reply_text } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.settled_at ? { settledAt: row.settled_at } : {}),
  };
}

export interface InsertEnvelopeInput {
  id: string;
  instanceId: string;
  sourceThreadId: string;
  sourceTitle: string;
  sourceKind: CollabThreadKind;
  targetThreadId: string;
  targetTitle: string;
  targetKind: CollabThreadKind;
  mode: CollabMode;
  correlationId: string;
  parentEnvelopeId?: string;
  depth: number;
  autoReturn: boolean;
  round?: number;
  maxRounds?: number;
  verdict?: CollabVerdict;
  summary: string;
  targetTurnId?: string;
  now: string;
}

export interface ListEnvelopesFilter {
  instanceId: string;
  threadId?: string;
  direction?: "in" | "out" | "all";
  mode?: CollabMode;
  status?: CollabStatus;
  correlationId?: string;
  limit?: number;
}

export interface SettleEnvelopeInput {
  envelopeId: string;
  instanceId: string;
  status: CollabStatus;
  replyText?: string;
  verdict?: CollabVerdict;
  summary?: string;
  now: string;
}

/** Private SQLite store for the collaboration bus. One instance = one kernel. */
export class CollabStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
  }

  insert(input: InsertEnvelopeInput): CollabEnvelope {
    const row: EnvelopeRow = {
      id: input.id,
      instance_id: input.instanceId,
      source_thread_id: input.sourceThreadId,
      source_title: input.sourceTitle,
      source_kind: input.sourceKind,
      target_thread_id: input.targetThreadId,
      target_title: input.targetTitle,
      target_kind: input.targetKind,
      mode: input.mode,
      status: "sent",
      correlation_id: input.correlationId,
      parent_envelope_id: input.parentEnvelopeId ?? null,
      depth: input.depth,
      auto_return: input.autoReturn ? 1 : 0,
      round: input.round ?? null,
      max_rounds: input.maxRounds ?? null,
      verdict: input.verdict ?? null,
      summary: input.summary,
      target_turn_id: input.targetTurnId ?? null,
      reply_text: null,
      created_at: input.now,
      updated_at: input.now,
      settled_at: null,
    };
    this.db.run(
      `INSERT INTO collab_envelopes (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`,
      COLUMNS.map((column) => row[column] as string | number | null),
    );
    return toEnvelope(row);
  }

  get(instanceId: string, envelopeId: string): CollabEnvelope | undefined {
    const row = this.db.get<EnvelopeRow>(
      "SELECT * FROM collab_envelopes WHERE instance_id = ? AND id = ?",
      [instanceId, envelopeId],
    );
    return row ? toEnvelope(row) : undefined;
  }

  /** Ancestor chain, nearest parent first. Empty when the envelope is a root. */
  ancestors(instanceId: string, envelopeId: string): CollabEnvelope[] {
    const chain: CollabEnvelope[] = [];
    const seen = new Set<string>([envelopeId]);
    let current = this.get(instanceId, envelopeId);
    while (current?.parentEnvelopeId) {
      const parentId = current.parentEnvelopeId;
      if (seen.has(parentId)) break;
      seen.add(parentId);
      const parent = this.get(instanceId, parentId);
      if (!parent) break;
      chain.push(parent);
      current = parent;
    }
    return chain;
  }

  byTargetTurn(turnId: string, instanceId?: string): CollabEnvelope[] {
    if (instanceId) {
      return this.db.all<EnvelopeRow>(
        "SELECT * FROM collab_envelopes WHERE instance_id = ? AND target_turn_id = ? ORDER BY created_at, id",
        [instanceId, turnId],
      ).map(toEnvelope);
    }
    return this.db.all<EnvelopeRow>(
      "SELECT * FROM collab_envelopes WHERE target_turn_id = ? ORDER BY created_at, id",
      [turnId],
    ).map(toEnvelope);
  }

  list(filter: ListEnvelopesFilter): CollabEnvelope[] {
    const clauses = ["instance_id = ?"];
    const params: Array<string | number | null> = [filter.instanceId];
    if (filter.threadId) {
      if (filter.direction === "in") {
        clauses.push("target_thread_id = ?");
        params.push(filter.threadId);
      } else if (filter.direction === "out") {
        clauses.push("source_thread_id = ?");
        params.push(filter.threadId);
      } else {
        clauses.push("(source_thread_id = ? OR target_thread_id = ?)");
        params.push(filter.threadId, filter.threadId);
      }
    }
    if (filter.mode) { clauses.push("mode = ?"); params.push(filter.mode); }
    if (filter.status) { clauses.push("status = ?"); params.push(filter.status); }
    if (filter.correlationId) { clauses.push("correlation_id = ?"); params.push(filter.correlationId); }
    const limit = Math.min(500, Math.max(1, filter.limit ?? 100));
    params.push(limit);
    return this.db.all<EnvelopeRow>(
      `SELECT * FROM collab_envelopes WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
      params,
    ).map(toEnvelope);
  }

  setTargetTurn(instanceId: string, envelopeId: string, turnId: string, now: string): CollabEnvelope | undefined {
    this.db.run(
      "UPDATE collab_envelopes SET target_turn_id = ?, status = 'running', updated_at = ? WHERE instance_id = ? AND id = ?",
      [turnId, now, instanceId, envelopeId],
    );
    return this.get(instanceId, envelopeId);
  }

  settle(input: SettleEnvelopeInput): CollabEnvelope | undefined {
    const current = this.get(input.instanceId, input.envelopeId);
    if (!current) return undefined;
    // Terminal states are immutable: a late after-turn (or a second settle from
    // cancel) returns the original record instead of overwriting status/reply.
    if (["completed", "failed", "cancelled"].includes(current.status)) return current;
    this.db.run(
      `UPDATE collab_envelopes
       SET status = ?, reply_text = COALESCE(?, reply_text), verdict = COALESCE(?, verdict),
           summary = COALESCE(?, summary), updated_at = ?,
           settled_at = ?
       WHERE instance_id = ? AND id = ?`,
      [
        input.status,
        input.replyText ?? null,
        input.verdict ?? null,
        input.summary ?? null,
        input.now,
        ["completed", "failed", "cancelled"].includes(input.status) ? input.now : null,
        input.instanceId,
        input.envelopeId,
      ],
    );
    return this.get(input.instanceId, input.envelopeId);
  }

  graph(instanceId: string, threadId: string | undefined, limit: number): {
    nodes: CollabGraphNode[];
    edges: CollabGraphEdge[];
  } {
    const capped = Math.min(500, Math.max(1, limit));
    const rows = threadId
      ? this.db.all<EnvelopeRow>(
          `SELECT * FROM collab_envelopes WHERE instance_id = ?
           AND (source_thread_id = ? OR target_thread_id = ?)
           ORDER BY updated_at DESC, id DESC LIMIT ?`,
          [instanceId, threadId, threadId, capped],
        )
      : this.db.all<EnvelopeRow>(
          "SELECT * FROM collab_envelopes WHERE instance_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?",
          [instanceId, capped],
        );
    const nodes = new Map<string, CollabGraphNode>();
    for (const row of rows) {
      nodes.set(row.source_thread_id, {
        threadId: row.source_thread_id, title: row.source_title, kind: row.source_kind as CollabThreadKind,
      });
      nodes.set(row.target_thread_id, {
        threadId: row.target_thread_id, title: row.target_title, kind: row.target_kind as CollabThreadKind,
      });
    }
    return {
      nodes: [...nodes.values()].sort((a, b) => a.threadId.localeCompare(b.threadId)),
      edges: rows.map((row) => ({
        id: row.id,
        sourceThreadId: row.source_thread_id,
        targetThreadId: row.target_thread_id,
        mode: row.mode as CollabMode,
        status: row.status as CollabStatus,
        updatedAt: row.updated_at,
      })),
    };
  }
}
