import { access } from "node:fs/promises";

import { SqliteDbService } from "../../threads/db";
import type { DoctorCheckResult } from "../doctor-types";

export interface SqliteCheckOptions {
  dbPath: string;
}

export async function checkSqlite(options: SqliteCheckOptions): Promise<DoctorCheckResult> {
  try {
    await access(options.dbPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        id: "sqlite",
        label: "SQLite",
        severity: "skip",
        summary: "database not created yet",
        details: [`database path: ${options.dbPath}`],
      };
    }
    return sqliteFailure(options.dbPath, error);
  }

  const db = new SqliteDbService();
  try {
    db.open(options.dbPath);
    const result = db.transaction((session) =>
      session.get<{ quick_check: string }>("PRAGMA quick_check", [])?.quick_check,
    "deferred");
    if (result !== "ok") {
      return {
        id: "sqlite",
        label: "SQLite",
        severity: "fail",
        summary: "database integrity check failed",
        details: [`database path: ${options.dbPath}`, `quick_check: ${result ?? "no result"}`],
      };
    }
    return {
      id: "sqlite",
      label: "SQLite",
      severity: "pass",
      summary: "database integrity check passed",
      details: [`database path: ${options.dbPath}`],
    };
  } catch (error) {
    return sqliteFailure(options.dbPath, error);
  } finally {
    db.close();
  }
}

function sqliteFailure(dbPath: string, error: unknown): DoctorCheckResult {
  return {
    id: "sqlite",
    label: "SQLite",
    severity: "fail",
    summary: "database check failed",
    details: [`database path: ${dbPath}`, `error: ${error instanceof Error ? error.message : String(error)}`],
  };
}
