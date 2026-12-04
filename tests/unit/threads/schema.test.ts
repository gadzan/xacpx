import { describe, expect, it } from "bun:test";
import { setup } from "./helpers";

describe("thread schema", () => {
  it("creates exactly the nine Wave 2A tables with the contracted columns", () => {
    const { db } = setup();
    const tables = db.transaction((sql) => sql.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).map((row) => row.name), "deferred");
    expect(tables).toEqual([
      "attempts",
      "events",
      "members",
      "profiles",
      "receipts",
      "threads",
      "turns",
      "work_items",
      "workspaces",
    ]);

    const columns = (table: string) => db.transaction((sql) => sql.all<{ name: string }>(
      `PRAGMA table_info(${table})`,
    ).map((row) => row.name), "deferred");
    expect(columns("threads")).toEqual(expect.arrayContaining([
      "id", "kind", "parent_thread_id", "title", "workspace_id", "archived", "clear_epoch",
      "next_seq", "revision", "policy_json", "execution_instance_id", "execution_driver",
      "switch_target_json", "created_at", "updated_at",
    ]));
    expect(columns("profiles")).toEqual(expect.arrayContaining([
      "id", "name", "agent", "driver", "model", "effort", "persona", "instructions",
      "avatar", "workspace_id", "removal_phase", "created_at", "updated_at",
    ]));
    expect(columns("attempts")).toEqual(expect.arrayContaining([
      "id", "work_item_id", "status", "owner_id", "lease_expires_at", "generation",
      "side_effect_class", "result_json", "created_at", "updated_at",
    ]));
  });
});
