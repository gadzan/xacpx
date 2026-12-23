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

test("opening a legacy team_members database removes orphans, decouples the member FK, and keeps the lead cascade", () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-members-migration-"));
  const path = join(root, "legacy.sqlite");
  createLegacyTeamMembersDatabase(path);

  for (let pass = 0; pass < 2; pass += 1) {
    const db = new SqliteDbService();
    db.open(path);
    const state = db.transaction((session) => ({
      rows: session.all<{
        id: string;
        member_instance_id: string;
        role_template_id: string | null;
        role_name: string | null;
        role_prompt: string | null;
        role_read_only: number;
        request_id: string | null;
      }>("SELECT id, member_instance_id, role_template_id, role_name, role_prompt, role_read_only, request_id FROM team_members ORDER BY id"),
      columns: session.all<{ name: string }>("PRAGMA table_info(team_members)").map((column) => column.name),
      indexes: session.all<{ name: string }>("PRAGMA index_list(team_members)").map((index) => index.name),
      foreignKeys: session.all<{ table: string; from: string; to: string; on_delete: string }>(
        "PRAGMA foreign_key_list(team_members)",
      ),
    }), "deferred");
    db.close();
    expect(state.rows).toEqual([{
      id: "tm_valid",
      member_instance_id: "",
      role_template_id: null,
      role_name: null,
      role_prompt: null,
      role_read_only: 0,
      request_id: null,
    }]);
    expect(state.columns).toEqual(expect.arrayContaining([
      "member_instance_id", "role_template_id", "role_name", "role_prompt", "role_read_only", "request_id",
    ]));
    expect(state.indexes).toContain("idx_team_members_lead_request_id");
    expect(state.indexes).toContain("idx_team_members_member");
    expect(state.indexes).toContain("idx_team_members_member_thread");
    expect(state.foreignKeys).toHaveLength(1);
    expect(state.foreignKeys[0]).toMatchObject({
      table: "threads", from: "lead_thread_id", to: "id", on_delete: "CASCADE",
    });
  }

  const raw = new Database(path);
  try {
    raw.exec("PRAGMA foreign_keys = ON");
    // Member threads may live on another instance; deleting the local thread
    // is handled explicitly by TeamService cleanup, not a cross-thread FK.
    raw.run("INSERT INTO team_members(id, instance_id, member_instance_id, lead_thread_id, member_thread_id, kind, label, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      "tm_other", "local", "", "th_lead", "th_remote_missing", "worker", "Remote", "2025-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z",
    ]);
    raw.exec("DELETE FROM threads WHERE id = 'th_member'");
    const remaining = raw.query("SELECT id FROM team_members ORDER BY id").all() as Array<{ id: string }>;
    expect(remaining).toEqual([{ id: "tm_other" }, { id: "tm_valid" }]);
    raw.exec("DELETE FROM threads WHERE id = 'th_lead'");
    const afterLead = raw.query("SELECT id FROM team_members").all() as Array<{ id: string }>;
    expect(afterLead).toEqual([]);
  } finally {
    raw.close();
  }
});

test("adds the five role columns and partial request index idempotently to a cascade-enabled legacy table", () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-role-migration-"));
  const path = join(root, "legacy.sqlite");
  const raw = new Database(path);
  try {
    raw.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        usage TEXT NOT NULL DEFAULT 'chat',
        parent_thread_id TEXT,
        title TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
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
        member_thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('worker', 'partner')),
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(member_thread_id),
        UNIQUE(lead_thread_id, member_thread_id)
      );
      INSERT INTO threads(id, kind, title, workspace_id, created_at, updated_at)
        VALUES ('t1', 'group', 'Lead', 'w1', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'),
               ('t2', 'session', 'Member', 'w1', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
      INSERT INTO team_members(id, instance_id, lead_thread_id, member_thread_id, kind, label, created_at, updated_at)
        VALUES ('tm_old', 'local', 't1', 't2', 'worker', 'Old', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
    `);
  } finally {
    raw.close();
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const db = new SqliteDbService();
    db.open(path);
    const state = db.transaction((session) => ({
      columns: session.all<{ name: string }>("PRAGMA table_info(team_members)").map((column) => column.name),
      indexes: session.all<{ name: string }>("PRAGMA index_list(team_members)").map((index) => index.name),
      row: session.get<{
        role_template_id: string | null;
        role_name: string | null;
        role_prompt: string | null;
        role_read_only: number;
        request_id: string | null;
      }>("SELECT role_template_id, role_name, role_prompt, role_read_only, request_id FROM team_members WHERE id = 'tm_old'"),
    }), "deferred");
    db.close();
    expect(state.columns).toEqual(expect.arrayContaining([
      "role_template_id", "role_name", "role_prompt", "role_read_only", "request_id",
    ]));
    expect(state.indexes).toContain("idx_team_members_lead_request_id");
    expect(state.row).toEqual({
      role_template_id: null, role_name: null, role_prompt: null, role_read_only: 0, request_id: null,
    });
  }
});

test("adds remote dispatch columns and creates the remote team tables idempotently", () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-remote-migration-"));
  const path = join(root, "legacy-remote.sqlite");
  const legacy = new Database(path);
  try {
    legacy.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        usage TEXT NOT NULL DEFAULT 'chat',
        parent_thread_id TEXT REFERENCES threads(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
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
      CREATE TABLE team_dispatches (
        id TEXT PRIMARY KEY,
        instance_id TEXT NOT NULL,
        lead_thread_id TEXT NOT NULL,
        member_thread_id TEXT NOT NULL,
        source TEXT NOT NULL,
        lead_turn_id TEXT,
        member_turn_id TEXT,
        request_id TEXT NOT NULL,
        request_fingerprint TEXT NOT NULL,
        delivery_request_id TEXT NOT NULL,
        prompt_preview TEXT NOT NULL,
        status TEXT NOT NULL,
        result_summary TEXT,
        error TEXT,
        reply_delivered_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO team_dispatches(
        id, instance_id, lead_thread_id, member_thread_id, source, request_id,
        request_fingerprint, delivery_request_id, prompt_preview, status, created_at, updated_at
      ) VALUES (
        'tdp_legacy', 'local', 'th_lead', 'th_member', 'user_mention', 'req_legacy',
        'fp', 'tdr_legacy', 'legacy task', 'delivered',
        '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'
      );
    `);
  } finally {
    legacy.close();
  }
  for (let pass = 0; pass < 2; pass += 1) {
    const db = new SqliteDbService();
    db.open(path);
    const state = db.transaction((session) => ({
      columns: session.all<{ name: string }>("PRAGMA table_info(team_dispatches)").map((column) => column.name),
      row: session.get<{ member_instance_id: string; remote_revision: number }>(
        "SELECT member_instance_id, remote_revision FROM team_dispatches WHERE id = 'tdp_legacy'",
      ),
      remoteTables: session.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('team_remote_links', 'team_remote_dispatches', 'team_remote_outbox', 'team_remote_cleanup') ORDER BY name",
      ),
    }), "deferred");
    db.close();
    expect(state.columns).toEqual(expect.arrayContaining(["member_instance_id", "remote_revision"]));
    expect(state.row).toEqual({ member_instance_id: "", remote_revision: 0 });
    expect(state.remoteTables.map((table) => table.name)).toEqual([
      "team_remote_cleanup", "team_remote_dispatches", "team_remote_links", "team_remote_outbox",
    ]);
  }
});
