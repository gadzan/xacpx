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
