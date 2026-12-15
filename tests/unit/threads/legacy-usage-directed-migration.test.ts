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

function createLegacyDatabase(path: string): void {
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
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        request_id TEXT NOT NULL,
        clear_epoch INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        budget_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO workspaces(id, name, path, kind, created_at, updated_at)
        VALUES ('ws_legacy', 'Legacy', '/legacy', 'registered', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
      INSERT INTO threads(id, kind, title, workspace_id, policy_json, created_at, updated_at)
        VALUES ('th_legacy', 'direct', 'Legacy session', 'ws_legacy', '{"instanceId":"local"}', '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
      INSERT INTO turns(id, thread_id, kind, status, request_id, clear_epoch, revision, created_at, updated_at)
        VALUES ('tu_legacy', 'th_legacy', 'prompt', 'completed', 'legacy-request', 0, 2, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z');
    `);
  } finally {
    db.close();
  }
}

function inspect(path: string): {
  threadColumns: string[];
  turnColumns: string[];
  thread: Record<string, unknown>;
  turn: Record<string, unknown>;
} {
  const db = new Database(path);
  try {
    const threadColumns = (db.query("PRAGMA table_info(threads)").all() as Array<{ name: string }>).map((row) => row.name);
    const turnColumns = (db.query("PRAGMA table_info(turns)").all() as Array<{ name: string }>).map((row) => row.name);
    const thread = db.query("SELECT * FROM threads WHERE id = 'th_legacy'").get() as Record<string, unknown>;
    const turn = db.query("SELECT * FROM turns WHERE id = 'tu_legacy'").get() as Record<string, unknown>;
    return { threadColumns, turnColumns, thread, turn };
  } finally {
    db.close();
  }
}

test("an isolated legacy database gains usage and directed_member_id on two consecutive opens without losing existing session/turn data", () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-legacy-migration-"));
  const path = join(root, "legacy.sqlite");
  createLegacyDatabase(path);
  const before = inspect(path);
  expect(before.threadColumns).not.toContain("usage");
  expect(before.turnColumns).not.toContain("directed_member_id");

  for (let pass = 0; pass < 2; pass += 1) {
    const db = new SqliteDbService();
    db.open(path);
    const state = db.transaction((session) => ({
      thread: session.get<Record<string, unknown>>("SELECT * FROM threads WHERE id = 'th_legacy'"),
      turn: session.get<Record<string, unknown>>("SELECT * FROM turns WHERE id = 'tu_legacy'"),
    }), "deferred");
    db.close();

    const after = inspect(path);
    expect(after.threadColumns.filter((name) => name === "usage")).toHaveLength(1);
    expect(after.turnColumns.filter((name) => name === "directed_member_id")).toHaveLength(1);
    expect(after.thread).toMatchObject({
      id: "th_legacy",
      title: "Legacy session",
      workspace_id: "ws_legacy",
      policy_json: '{"instanceId":"local"}',
      archived: 0,
      queue_paused: 0,
      clear_epoch: 0,
      next_seq: 0,
      revision: 1,
    });
    expect(after.thread.usage).toBe("chat");
    expect(after.turn).toMatchObject({
      id: "tu_legacy",
      thread_id: "th_legacy",
      kind: "prompt",
      status: "completed",
      request_id: "legacy-request",
      clear_epoch: 0,
      revision: 2,
    });
    expect(after.turn.directed_member_id).toBeNull();
    expect(state.thread?.usage).toBe("chat");
    expect(state.turn?.directed_member_id).toBeNull();
  }

  const final = inspect(path);
  expect(final.threadColumns.filter((name) => name === "usage")).toHaveLength(1);
  expect(final.turnColumns.filter((name) => name === "directed_member_id")).toHaveLength(1);
  expect(final.thread.title).toBe("Legacy session");
  expect(final.turn.request_id).toBe("legacy-request");
});
