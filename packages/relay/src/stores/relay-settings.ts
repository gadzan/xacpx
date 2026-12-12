// Hub-level settings store (Wave 29 phase 3): single-row key/value table
// `relay_settings`. Auto-update config and its per-version failure ledger
// live here with the other hub settings. Values are JSON text; reads are
// defensive (missing/malformed rows read as absent, never throw).

import type { SqlDriver } from "../db.js";

export const AUTO_UPDATE_CONFIG_KEY = "auto_update";
export const AUTO_UPDATE_FAILURES_KEY = "auto_update_failures";

export interface RelaySettingsStoreOptions {
  now?: () => Date;
}

export class RelaySettingsStore {
  private readonly now: () => Date;

  constructor(private readonly db: SqlDriver, options: RelaySettingsStoreOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  getJson<T>(key: string): T | undefined {
    const row = this.db.get<{ value: string }>("SELECT value FROM relay_settings WHERE key = ?", [key]);
    if (!row) return undefined;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return undefined;
    }
  }

  setJson(key: string, value: unknown): void {
    this.db.run(
      `INSERT INTO relay_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), this.now().toISOString()],
    );
  }

  delete(key: string): void {
    this.db.run("DELETE FROM relay_settings WHERE key = ?", [key]);
  }
}
