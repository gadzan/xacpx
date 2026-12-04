import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../threads/db";
import type { SettingsScope, SettingsStore } from "../plugins/settings-plugin";

interface StoredRow {
  value_json: string;
  revision: number;
}

const TABLE = `CREATE TABLE IF NOT EXISTS kernel_settings (
  scope TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (scope, instance_id, key)
)`;

/** SQLite-backed user/instance settings with the same optimistic revision contract. */
export function createSettingsStore(db: DbService): SettingsStore {
  db.transaction((session) => session.exec(TABLE), "immediate");

  return {
    async get(scope: SettingsScope, instanceId: string | undefined, key?: string) {
      return db.transaction((session) => {
        const instance = scope === "instance" ? instanceId ?? "" : "";
        if (key !== undefined) {
          const row = session.get<StoredRow>(
            "SELECT value_json, revision FROM kernel_settings WHERE scope = ? AND instance_id = ? AND key = ?",
            [scope, instance, key],
          );
          return row ? JSON.parse(row.value_json) : null;
        }
        return Object.fromEntries(session.all<{ key: string; value_json: string }>(
          "SELECT key, value_json FROM kernel_settings WHERE scope = ? AND instance_id = ? ORDER BY key",
          [scope, instance],
        ).map((row) => [row.key, JSON.parse(row.value_json)]));
      }, "deferred");
    },

    async update(scope, instanceId, key, value, expectedRevision) {
      return db.transaction((session) => {
        const instance = scope === "instance" ? instanceId ?? "" : "";
        const current = session.get<{ revision: number }>(
          "SELECT revision FROM kernel_settings WHERE scope = ? AND instance_id = ? AND key = ?",
          [scope, instance, key],
        );
        if (expectedRevision !== undefined && current?.revision !== expectedRevision) {
          throw new RpcError("stale-settings", "settings changed since they were read");
        }
        const revision = (current?.revision ?? 0) + 1;
        session.run(
          `INSERT INTO kernel_settings (scope, instance_id, key, value_json, revision)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(scope, instance_id, key) DO UPDATE SET value_json = excluded.value_json, revision = excluded.revision`,
          [scope, instance, key, JSON.stringify(value), revision],
        );
        return revision;
      }, "immediate");
    },
  };
}
