import { mkdtempSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";

const INSTANCE = "local-team";
let root = "";
let kernel: BootedXacpxKernel | undefined;

function fakeEngine() {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  };
}

async function bootAt(stateDir: string): Promise<BootedXacpxKernel> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir,
    dbPath: join(stateDir, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: stateDir }],
    runtime: { createEngine: () => fakeEngine() as never },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  } as never);
}

async function cleanup(stateDir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(stateDir, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

afterEach(async () => {
  if (kernel) {
    await kernel.stop();
    kernel = undefined;
  }
  if (root) {
    await cleanup(root);
    root = "";
  }
});

const D0AF_TEAM_SCHEMA = `
CREATE TABLE team_goals (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  goal_key TEXT NOT NULL,
  title TEXT NOT NULL,
  execution_workspace_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(instance_id, lead_thread_id, goal_key)
);
CREATE INDEX idx_team_goals_lead ON team_goals(instance_id, lead_thread_id, updated_at);
CREATE TABLE team_roles (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  title TEXT NOT NULL,
  member_id TEXT,
  execution_thread_id TEXT,
  execution_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(goal_id, role_key)
);
CREATE INDEX idx_team_roles_goal ON team_roles(goal_id);
`;

test("a d0af-initialized team database restarts, reuses the goal, adds roles, and stores duties without altering old tables", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-d0af-upgrade-"));
  kernel = await bootAt(root);
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "codex",
    workspace: "home",
    title: "Lead session",
  }) as { thread: { id: string; workspaceId: string } };
  const leadThreadId = created.thread.id;
  const workspaceId = created.thread.workspaceId;
  await kernel.stop();
  kernel = undefined;

  // Replace the plugin team database with a database initialized by d0af4d47d (no responsibility column, no plan tables).
  const teamDbPath = join(root, "plugin-data", "plugin-team-mode", "team.sqlite");
  for (const suffix of ["", "-shm", "-wal"]) {
    try { rmSync(`${teamDbPath}${suffix}`, { force: true }); } catch {}
  }
  const oldDb = new Database(teamDbPath);
  oldDb.exec(D0AF_TEAM_SCHEMA);
  const timestamp = "2026-12-15T00:00:00.000Z";
  oldDb.run(
    `INSERT INTO team_goals(id, instance_id, lead_thread_id, goal_key, title, execution_workspace_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ["tgoal_d0af_existing", INSTANCE, leadThreadId, "d0af-goal", "D0AF existing title", workspaceId, timestamp, timestamp],
  );
  oldDb.run(
    `INSERT INTO team_roles(id, goal_id, role_key, title, member_id, execution_thread_id, execution_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    ["trole_d0af_lead", "tgoal_d0af_existing", "lead", "Lead", timestamp, timestamp],
  );
  oldDb.run(
    `INSERT INTO team_roles(id, goal_id, role_key, title, member_id, execution_thread_id, execution_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
    ["trole_d0af_dev", "tgoal_d0af_existing", "dev", "Developer", timestamp, timestamp],
  );
  oldDb.close();

  // Restart the new code on the same isolated state/plugin database.
  kernel = await bootAt(root);
  const listed = await kernel.rpc.dispatch("plugin.team.goal.list", {
    instanceId: INSTANCE,
    leadThreadId,
  }) as { goals: TeamGoal[] };
  expect(listed.goals).toHaveLength(1);
  const oldGoal = listed.goals[0]!;
  expect(oldGoal).toMatchObject({
    id: "tgoal_d0af_existing",
    title: "D0AF existing title",
    executionWorkspaceId: workspaceId,
  });
  expect(oldGoal.roles.map((role) => [role.key, role.title])).toEqual([
    ["lead", "Lead"],
    ["dev", "Developer"],
  ]);

  // Reuse the old goal (redraw creates its role execution threads without touching old tables).
  const reused = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId,
    goalKey: "d0af-goal",
  }) as { goal: TeamGoal; created: boolean };
  expect(reused.created).toBe(false);
  expect(reused.goal.id).toBe(oldGoal.id);
  expect(reused.goal.title).toBe("D0AF existing title");
  expect(reused.goal.roles.every((role) => typeof role.executionThreadId === "string")).toBe(true);

  // Add roles with responsibilities on the upgraded database.
  const added = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId,
    goalKey: "d0af-added",
    title: "Added after upgrade",
    roles: [
      { key: "lead", title: "Lead", responsibility: "lead the work" },
      { key: "reviewer", title: "Reviewer", responsibility: "check the result" },
    ],
  }) as { goal: TeamGoal; created: boolean };
  expect(added.created).toBe(true);
  expect(added.goal.roles.map((role) => [role.key, role.title, role.responsibility])).toEqual([
    ["lead", "Lead", "lead the work"],
    ["reviewer", "Reviewer", "check the result"],
  ]);
  expect(added.goal.plan).toBeUndefined();
  expect(added.goal.tasks).toEqual([]);

  // Old table shape and old data remain intact; duties live in the additive plan table.
  const inspect = new Database(teamDbPath);
  const columns = inspect.query("PRAGMA table_info(team_roles)").all() as Array<{ name: string }>;
  expect(columns.some((column) => column.name === "responsibility")).toBe(false);
  const duties = inspect.query("SELECT goal_id, role_key, responsibility FROM team_plan_roles ORDER BY role_key").all();
  expect(duties).toEqual([
    { goal_id: added.goal.id, role_key: "lead", responsibility: "lead the work" },
    { goal_id: added.goal.id, role_key: "reviewer", responsibility: "check the result" },
  ]);
  const oldRows = inspect.query("SELECT id, title FROM team_goals WHERE id = 'tgoal_d0af_existing'").all();
  expect(oldRows).toEqual([{ id: "tgoal_d0af_existing", title: "D0AF existing title" }]);
  inspect.close();
}, 30_000);
