import { Service } from "cordis";
import { SqliteDbService, type DbService, type DbSession } from "../db";
import type { Context } from "../../kernel/context";
export interface DbPluginConfig { /** SQLite file path, or `:memory:` for an isolated kernel. */ path?: string }
/** `ctx.db` owns the only SQLite connection and closes it after dependents unload. */
export class DbPlugin extends Service implements DbService {
  private readonly sqlite = new SqliteDbService();
  constructor(ctx: Context, config: DbPluginConfig = {}) {
    super(ctx, "db");
    this.sqlite.open(config.path ?? ":memory:");
    ctx.effect(() => () => this.close(), "threads-db");
  }
  open(path: string): void { this.sqlite.open(path); }
  transaction<T>(fn: (db: DbSession) => T, mode?: "deferred" | "immediate"): T { return this.sqlite.transaction(fn, mode); }
  close(): void { this.sqlite.close(); }
}
