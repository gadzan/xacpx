import { describe, expect, it } from "bun:test";
import { setup } from "./helpers";

describe("thread schema", () => {
  it("creates the Wave 2A tables plus transparent-team core tables with contracted columns", () => {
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
      "sqlite_sequence",
      "team_dispatches",
      "team_members",
      "team_presets",
      "team_remote_cleanup",
      "team_remote_dispatches",
      "team_remote_links",
      "team_remote_outbox",
      "team_role_templates",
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
    expect(columns("team_members")).toEqual([
      "id", "instance_id", "member_instance_id", "lead_thread_id", "member_thread_id", "kind", "label",
      "role_template_id", "role_name", "role_prompt", "role_read_only", "request_id",
      "created_at", "updated_at",
    ]);
    expect(columns("team_role_templates")).toEqual([
      "id", "name", "description", "prompt", "read_only", "default_agent", "default_model",
      "default_effort", "created_at", "updated_at",
    ]);
    expect(columns("team_presets")).toEqual([
      "id", "name", "description", "slots_json", "created_at", "updated_at",
    ]);
    expect(columns("team_dispatches")).toEqual([
      "id", "instance_id", "member_instance_id", "lead_thread_id", "member_thread_id", "source", "lead_turn_id",
      "member_turn_id", "request_id", "request_fingerprint", "delivery_request_id",
      "prompt_preview", "status", "result_summary", "error", "reply_delivered_at", "remote_revision",
      "created_at", "updated_at",
    ]);
  });
});
