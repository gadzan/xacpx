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
    this.migrateTeamMembersRole();
    this.migrateTeamMembersRemote();
    this.migrateTeamDispatchesRemote();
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

  /**
   * Rebuild legacy team_members tables into the remote-safe shape: keep the
   * lead FK, drop the member thread FK (a remote member thread lives on
   * another instance), add member_instance_id, and move uniqueness from the
   * bare member thread id to (member_instance_id, member_thread_id).
   */
  private migrateTeamMembersRemote(): void {
    const database = this.database;
    if (!database) return;
    const columns = database.prepare("PRAGMA table_info(team_members)").all() as Array<{ name: string }>;
    if (columns.length === 0) return;
    const names = new Set(columns.map((column) => column.name));
    const foreignKeys = database.prepare("PRAGMA foreign_key_list(team_members)").all() as Array<{ table: string; from: string }>;
    const hasMemberFk = foreignKeys.some((fk) => fk.from === "member_thread_id" && fk.table === "threads");
    const uniqueIndexes = database.prepare("PRAGMA index_list(team_members)").all() as Array<{ name: string; unique: number; origin?: string }>;
    let legacyMemberUnique = false;
    for (const index of uniqueIndexes) {
      if (index.unique !== 1) continue;
      const info = database.prepare(`PRAGMA index_info("${index.name.replace(/"/gu, "\"\"")}")`).all() as Array<{ name: string }>;
      if (info.length === 1 && info[0]?.name === "member_thread_id") legacyMemberUnique = true;
    }
    const alreadyRemoteSafe = names.has("member_instance_id") && !hasMemberFk && !legacyMemberUnique;
    if (!alreadyRemoteSafe) {
      const hasMemberInstance = names.has("member_instance_id");
      const hasRoleTemplate = names.has("role_template_id");
      const hasRoleName = names.has("role_name");
      const hasRolePrompt = names.has("role_prompt");
      const hasRoleReadOnly = names.has("role_read_only");
      const hasRequestId = names.has("request_id");
      this.transaction((session) => {
        session.run("DELETE FROM team_members WHERE lead_thread_id NOT IN (SELECT id FROM threads)");
        if (!hasMemberInstance) {
          // Legacy rows were all local; keep the old orphan cleanup for them.
          session.run("DELETE FROM team_members WHERE member_thread_id NOT IN (SELECT id FROM threads)");
        }
        session.exec(`
          CREATE TABLE team_members_new (
            id TEXT PRIMARY KEY,
            instance_id TEXT NOT NULL,
            lead_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
            member_thread_id TEXT NOT NULL,
            member_instance_id TEXT NOT NULL DEFAULT '',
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
        const select = (name: string, fallback: string, predicate: boolean): string => predicate ? name : fallback;
        session.run(
          `INSERT INTO team_members_new(
             id, instance_id, lead_thread_id, member_thread_id, member_instance_id, kind, label,
             role_template_id, role_name, role_prompt, role_read_only, request_id,
             created_at, updated_at
           )
           SELECT id, instance_id, lead_thread_id, member_thread_id,
                  ${select("member_instance_id", "instance_id", hasMemberInstance)},
                  kind, label,
                  ${select("role_template_id", "NULL", hasRoleTemplate)},
                  ${select("role_name", "NULL", hasRoleName)},
                  ${select("role_prompt", "NULL", hasRolePrompt)},
                  ${select("role_read_only", "0", hasRoleReadOnly)},
                  ${select("request_id", "NULL", hasRequestId)},
                  created_at, updated_at
           FROM team_members`,
        );
        session.exec("DROP TABLE team_members");
        session.exec("ALTER TABLE team_members_new RENAME TO team_members");
      }, "immediate");
    }
    database.exec("CREATE INDEX IF NOT EXISTS idx_team_members_lead ON team_members(lead_thread_id, created_at, id)");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_member_instance ON team_members(member_instance_id, member_thread_id)");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_lead_thread ON team_members(lead_thread_id, member_thread_id)");
    database.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_team_members_lead_request_id ON team_members (lead_thread_id, request_id) WHERE request_id IS NOT NULL");
  }

  /** Idempotent remote-instance columns for team_dispatches. */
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
    database.exec("CREATE INDEX IF NOT EXISTS idx_team_dispatches_instance ON team_dispatches(member_instance_id, lead_thread_id)");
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
