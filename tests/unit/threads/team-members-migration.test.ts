import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";

import { SqliteDbService } from "../../../src/threads/db.js";

let root = "";

afterEach(() => {
  if (!root) return;
  const target = root;
  root = "";
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(target, { recursive: true, force: true }); return; } catch { /* retry on Windows */ }
  }
});

function createLegacyTeamMembersDatabase(path: string): void {
  const db = new Database(path);
  try {
    db.exec(`
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,
        parent_workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
        branch TEXT,
        execution_instance_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        usage TEXT NOT NULL DEFAULT 'chat',
        parent_thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        archived INTEGER NOT NULL DEFAULT 0,
        queue_paused INTEGER NOT NULL DEFAULT 0,
        clear_epoch INTEGER NOT NULL DEFAULT 0,
        next_seq INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        policy_json TEXT NOT NULL DEFAULT '{}',
        execution_instance_id TEXT,
        execution_driver TEXT,
        switch_target_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE team_members (
        id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL,
        lead_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        member_thread_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('worker', 'partner')),
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(member_thread_id),
        UNIQUE(lead_thread_id, member_thread_id)
      );
      CREATE INDEX idx_team_members_lead ON team_members(lead_thread_id, created_at, id);
      INSERT INTO workspaces(id, name, path, kind, created_at, updated_at)
        VALUES ('ws_legacy', 'Legacy', '/legacy', 'registered', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
      INSERT INTO threads(id, kind, title, workspace_id, policy_json, created_at, updated_at)
        VALUES
          ('th_lead', 'group', 'Lead', 'ws_legacy', '{}', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'),
          ('th_member', 'session', 'Member', 'ws_legacy', '{}', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
      INSERT INTO team_members(id, instance_id, lead_thread_id, member_thread_id, kind, label, created_at, updated_at)
        VALUES
          ('tm_valid', 'local', 'th_lead', 'th_member', 'worker', 'Valid', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'),
          ('tm_orphan', 'local', 'th_lead', 'th_missing', 'partner', 'Orphan', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
    `);
  } finally {
    db.close();
  }
}

test("opening a legacy team_members database removes orphans, adds member cascade FK, and cascades deletes", () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-members-migration-"));
  const path = join(root, "legacy.sqlite");
  createLegacyTeamMembersDatabase(path);

  for (let pass = 0; pass < 2; pass += 1) {
    const db = new SqliteDbService();
    db.open(path);
    const state = db.transaction((session) => ({
      rows: session.all<{ id: string }>("SELECT id FROM team_members ORDER BY id"),
      foreignKeys: session.all<{ table: string; from: string; to: string; on_delete: string }>(
        "PRAGMA foreign_key_list(team_members)",
      ),
    }), "deferred");
    db.close();
    expect(state.rows.map((row) => row.id)).toEqual(["tm_valid"]);
    expect(state.foreignKeys).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: "threads", from: "lead_thread_id", to: "id", on_delete: "CASCADE" }),
      expect.objectContaining({ table: "threads", from: "member_thread_id", to: "id", on_delete: "CASCADE" }),
    ]));
  }

  const raw = new Database(path);
  try {
    raw.exec("PRAGMA foreign_keys = ON");
    raw.exec("DELETE FROM threads WHERE id = 'th_member'");
    const remaining = raw.query("SELECT id FROM team_members").all() as Array<{ id: string }>;
    expect(remaining).toEqual([]);
  } finally {
    raw.close();
  }
});
