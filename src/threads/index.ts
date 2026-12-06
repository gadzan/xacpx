import { SqliteDbService, type DbService } from "./db";
import { SqliteThreadService } from "./thread-service";
import type { ThreadHooks, ThreadService, ThreadServices } from "./types";

export { SqliteDbService } from "./db";
export type { DbResult, DbService, DbSession } from "./db";
export { SqliteThreadService } from "./thread-service";
export { normalizeRouteDecision, SqliteThreadRouting } from "./routing";
export { SqliteThreadMemory } from "./memory";
export { aggregateTurnStatus, recoveryAction } from "./transitions";
export * from "./plugin";
export type * from "./types";

export function openThreadServices(path: string, hooks: ThreadHooks = {}): ThreadServices {
  const db: DbService = new SqliteDbService();
  db.open(path);
  const threads: ThreadService = new SqliteThreadService(db, hooks);
  return { db, threads };
}
