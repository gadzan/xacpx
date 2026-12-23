import { createRequire } from "node:module";
import { THREAD_SCHEMA } from "./schema";

export interface DbResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface DbSession {
  exec(sql: string): void;
  run(sql: string, params?: ReadonlyArray<string | number | bigint | null>): DbResult;
  get<T>(sql: string, params?: ReadonlyArray<string | number | bigint | null>): T | undefined;
  all<T>(sql: string, params?: ReadonlyArray<string | number | bigint | null>): T[];
}

export interface DbService {
  open(path: string): void;
  transaction<T>(fn: (db: DbSession) => T, mode?: "deferred" | "immediate"): T;
  close(): void;
}

type SqlParams = ReadonlyArray<string | number | bigint | null>;

interface SqliteStatement {
  run(...params: SqlParams): DbResult;
  get(...params: SqlParams): unknown;
  all(...params: SqlParams): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

const require = createRequire(import.meta.url);

function openDatabase(path: string): SqliteDatabase {
  try {
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabase };
    return new DatabaseSync(path);
  } catch (error) {
    if (typeof Bun === "undefined") throw error;
    const { Database } = require("bun:sqlite") as { Database: new (path: string) => SqliteDatabase };
    return new Database(path);
  }
}

export class SqliteDbService implements DbService {
  private database?: SqliteDatabase;
  private inTransaction = false;

  open(path: string): void {
    this.database?.close();
    this.database = openDatabase(path);
    this.database.exec("PRAGMA foreign_keys = ON");
    this.database.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") this.database.exec("PRAGMA journal_mode = WAL");
    this.database.exec(THREAD_SCHEMA);
    this.migrateWorkItemsQueueOrder();
    this.migrateThreadsQueuePaused();
    this.migrateThreadsUsage();
    this.migrateTurnsDirectedMemberId();
    this.migrateTeamMembersRemote();
    this.migrateTeamMembersRole();
    this.migrateTeamDispatchesRemote();
    this.ensureTeamMemberIndexes();
    // Created after migrations: the index references queue_order, which a
    // legacy database only gains in migrateWorkItemsQueueOrder above.
    this.database.exec("CREATE INDEX IF NOT EXISTS idx_work_items_claim ON work_items(thread_id, status, round, queue_order, created_at, id)");
  }

  /** Idempotent column add for databases created before queue_order existed. */
  private migrateWorkItemsQueueOrder(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(work_items)").all() as Array<{ name: string }>;
    if (columns.length > 0 && !columns.some((column) => column.name === "queue_order")) {
      database.exec("ALTER TABLE work_items ADD COLUMN queue_order INTEGER NOT NULL DEFAULT 0");
    }
  }

  /** Idempotent column add for databases created before host-directed turns existed. */
  private migrateTurnsDirectedMemberId(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(turns)").all() as Array<{ name: string }>;
    if (columns.length > 0 && !columns.some((column) => column.name === "directed_member_id")) {
      database.exec("ALTER TABLE turns ADD COLUMN directed_member_id TEXT");
    }
  }

  /** Idempotent column add for databases created before queue_paused existed. */
  private migrateThreadsQueuePaused(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(threads)").all() as Array<{ name: string }>;
    if (columns.length > 0 && !columns.some((column) => column.name === "queue_paused")) {
      database.exec("ALTER TABLE threads ADD COLUMN queue_paused INTEGER NOT NULL DEFAULT 0");
    }
  }

  /** Idempotent column add for databases created before thread usage existed. */
  private migrateThreadsUsage(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(threads)").all() as Array<{ name: string }>;
    if (columns.length > 0 && !columns.some((column) => column.name === "usage")) {
      database.exec("ALTER TABLE threads ADD COLUMN usage TEXT NOT NULL DEFAULT 'chat'");
    }
  }

  /** Phase 2 member-instance indexes are created after the table rebuild. */
  private ensureTeamMemberIndexes(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(team_members)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "member_instance_id")) return;
    database.exec("CREATE INDEX IF NOT EXISTS idx_team_members_lead ON team_members(lead_thread_id, created_at, id)");
    database.exec("CREATE INDEX IF NOT EXISTS idx_team_members_member ON team_members(member_instance_id, member_thread_id)");
    database.exec("CREATE INDEX IF NOT EXISTS idx_team_members_member_thread ON team_members(member_thread_id)");
  }

  /**
   * Phase 2 rebuild: team members can now live on another instance, so the
   * local member-thread FK and single-column unique key are replaced with a
   * nullable host binding plus composite uniqueness. The lead FK stays so
   * deleting a Lead still removes its (local or remote) member rows.
   */
  private migrateTeamMembersRemote(): void {
    const database = this.database;
    if (!database) return;
    const legacyColumns = new Set((database.prepare("PRAGMA table_info(team_members)").all() as Array<{ name: string }>)
      .map((column) => column.name));
    if (legacyColumns.size === 0 || legacyColumns.has("member_instance_id")) return;
    this.transaction((session) => {
      // Pre-Phase-2 rows are all local, so orphan member threads can be
      // dropped safely before removing the member FK.
      session.run(
        `DELETE FROM team_members
         WHERE lead_thread_id NOT IN (SELECT id FROM threads)
            OR member_thread_id NOT IN (SELECT id FROM threads)`,
      );
      session.exec(`
        CREATE TABLE team_members_new (
          id TEXT PRIMARY KEY,
          instance_id TEXT NOT NULL,
          member_instance_id TEXT NOT NULL DEFAULT '',
          lead_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
          member_thread_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('worker', 'partner')),
          label TEXT NOT NULL,
          role_template_id TEXT,
          role_name TEXT,
          role_prompt TEXT,
          role_read_only INTEGER NOT NULL DEFAULT 0,
          request_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(member_instance_id, member_thread_id),
          UNIQUE(lead_thread_id, member_thread_id)
        )
      `);
      const roleColumn = (name: string, fallback: string): string => legacyColumns.has(name) ? name : fallback;
      session.run(
        `INSERT INTO team_members_new(
           id, instance_id, member_instance_id, lead_thread_id, member_thread_id, kind, label,
           role_template_id, role_name, role_prompt, role_read_only, request_id,
           created_at, updated_at
         )
         SELECT id, instance_id, '', lead_thread_id, member_thread_id, kind, label,
                ${roleColumn("role_template_id", "NULL")},
                ${roleColumn("role_name", "NULL")},
                ${roleColumn("role_prompt", "NULL")},
                ${roleColumn("role_read_only", "0")},
                ${roleColumn("request_id", "NULL")},
                created_at, updated_at
         FROM team_members`,
      );
      session.exec("DROP TABLE team_members");
      session.exec("ALTER TABLE team_members_new RENAME TO team_members");
      session.exec("CREATE INDEX IF NOT EXISTS idx_team_members_lead ON team_members(lead_thread_id, created_at, id)");
      session.exec("CREATE INDEX IF NOT EXISTS idx_team_members_member ON team_members(member_instance_id, member_thread_id)");
      session.exec("CREATE INDEX IF NOT EXISTS idx_team_members_member_thread ON team_members(member_thread_id)");
    }, "immediate");
  }

  /** Idempotent Phase 2 columns for team_dispatches (remote member binding + revision). */
  private migrateTeamDispatchesRemote(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(team_dispatches)").all() as Array<{ name: string }>;
    if (columns.length === 0) return;
    const names = new Set(columns.map((column) => column.name));
    if (!names.has("member_instance_id")) {
      database.exec("ALTER TABLE team_dispatches ADD COLUMN member_instance_id TEXT NOT NULL DEFAULT ''");
    }
    if (!names.has("remote_revision")) {
      database.exec("ALTER TABLE team_dispatches ADD COLUMN remote_revision INTEGER NOT NULL DEFAULT 0");
    }
  }

  /** Idempotent role snapshot columns and request idempotency index for team_members. */
  private migrateTeamMembersRole(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(team_members)").all() as Array<{ name: string }>;
    if (columns.length === 0) return;
    const names = new Set(columns.map((column) => column.name));
    const additions: Array<[string, string]> = [
      ["role_template_id", "TEXT"],
      ["role_name", "TEXT"],
      ["role_prompt", "TEXT"],
      ["role_read_only", "INTEGER NOT NULL DEFAULT 0"],
      ["request_id", "TEXT"],
    ];
    for (const [name, declaration] of additions) {
      if (!names.has(name)) database.exec(`ALTER TABLE team_members ADD COLUMN ${name} ${declaration}`);
    }
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_lead_request_id ON team_members (lead_thread_id, request_id) WHERE request_id IS NOT NULL");
  }

  transaction<T>(fn: (db: DbSession) => T, mode: "deferred" | "immediate" = "immediate"): T {
    const database = this.database;
    if (!database) throw new Error("database is not open");
    if (this.inTransaction) throw new Error("nested SQLite transaction");
    this.inTransaction = true;
    const session: DbSession = {
      exec: (sql) => database.exec(sql),
      run: (sql, params: SqlParams = []) => database.prepare(sql).run(...params),
      get: <T>(sql: string, params: SqlParams = []) => (database.prepare(sql).get(...params) as T | null | undefined) ?? undefined,
      all: <T>(sql: string, params: SqlParams = []) => database.prepare(sql).all(...params) as unknown as T[],
    };
    try {
      database.exec(mode === "immediate" ? "BEGIN IMMEDIATE" : "BEGIN");
      const result = fn(session);
      database.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch {
        // BEGIN may have failed before a transaction existed.
      }
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
  }
}
