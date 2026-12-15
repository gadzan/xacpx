import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";

const INSTANCE = "local-team-private-reuse";

let root = "";
let kernel: BootedXacpxKernel | undefined;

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

async function bootAt(stateDir: string): Promise<BootedXacpxKernel> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir,
    dbPath: join(stateDir, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: stateDir }],
    runtime: { createEngine: () => ({ start: () => undefined, dispose: async () => undefined }) },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
}

async function createLead(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "codex",
    workspace: "home",
    title: "Lead session",
  }) as { thread: { id: string } };
  return created.thread.id;
}

function makeDedicatedLead(leadThreadId: string, workspaceId = "ws_dedicated"): void {
  const path = join(root, "dedicated", "bot-a");
  mkdirSync(path, { recursive: true });
  const db = new Database(join(root, "xacpx.sqlite"));
  const timestamp = new Date().toISOString();
  db.run(
    "INSERT INTO workspaces(id, name, path, kind, created_at, updated_at) VALUES (?, ?, ?, 'dedicated', ?, ?)",
    [workspaceId, "Bot A", path, timestamp, timestamp],
  );
  const row = db.query("SELECT policy_json FROM threads WHERE id = ?").get(leadThreadId) as { policy_json: string };
  const policy = JSON.parse(row.policy_json) as Record<string, unknown>;
  const settings = policy.settings && typeof policy.settings === "object" && !Array.isArray(policy.settings)
    ? policy.settings as Record<string, unknown>
    : {};
  policy.settings = { ...settings, botWorkspace: { managed: true, workspaceId, path } };
  db.run(
    "UPDATE threads SET kind = 'direct', workspace_id = ?, policy_json = ? WHERE id = ?",
    [workspaceId, JSON.stringify(policy), leadThreadId],
  );
  db.close();
}

function addPublicWorkspace(id: string, name: string): void {
  const path = join(root, "projects", id);
  mkdirSync(path, { recursive: true });
  const db = new Database(join(root, "xacpx.sqlite"));
  const timestamp = new Date().toISOString();
  db.run(
    "INSERT INTO workspaces(id, name, path, kind, created_at, updated_at) VALUES (?, ?, ?, 'registered', ?, ?)",
    [id, name, path, timestamp, timestamp],
  );
  db.close();
}

function markWorkspaceKind(id: string, kind: string): void {
  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET kind = ? WHERE id = ?", [kind, id]);
  db.close();
}

async function addMember(threadId: string, botId: string): Promise<string> {
  const result = await kernel!.rpc.dispatch("participants.mutate", {
    instanceId: INSTANCE,
    threadId,
    action: "add",
    botId,
  }) as { member: { id: string } };
  return result.member.id;
}

async function ensure(input: Record<string, unknown>): Promise<{ goal: TeamGoal; created: boolean }> {
  return await kernel!.rpc.dispatch("plugin.team.goal.ensure", { instanceId: INSTANCE, ...input }) as {
    goal: TeamGoal;
    created: boolean;
  };
}

async function listTeamThreads(): Promise<Array<{ id: string }>> {
  const result = await kernel!.rpc.dispatch("threads.list", {
    instanceId: INSTANCE,
    usage: "team-internal",
    limit: 200,
  }) as { items: Array<{ id: string }> };
  return result.items;
}

test("read-only public reuse returns dedicated Bot goals with no division and all-manual roles unchanged across restart", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-private-reuse-"));
  kernel = await bootAt(root);
  const leadThreadId = await createLead();
  makeDedicatedLead(leadThreadId);
  const member = await addMember(leadThreadId, "bot-manual");

  const simple = await ensure({ leadThreadId, goalKey: "private-simple", title: "Update a label" });
  expect(simple.created).toBe(true);
  expect(simple.goal.roles).toEqual([]);
  expect(simple.goal.executionWorkspaceId).toBe("ws_dedicated");

  const manual = await ensure({
    leadThreadId,
    goalKey: "private-manual",
    title: "Hand-picked work",
    roles: [{ key: "owner", title: "Owner", memberId: member }],
  });
  expect(manual.created).toBe(true);
  expect(manual.goal.roles).toHaveLength(1);
  expect(manual.goal.roles[0]).toMatchObject({ key: "owner", memberId: member });
  expect(manual.goal.roles[0]!.executionThreadId).toBeUndefined();
  expect(await listTeamThreads()).toHaveLength(0);

  // Same-key reuse without workspace/plan/roles is read-only: it must return the original records unchanged.
  const simpleReused = await ensure({ leadThreadId, goalKey: "private-simple" });
  expect(simpleReused.created).toBe(false);
  expect(simpleReused.goal).toEqual(simple.goal);
  const manualReused = await ensure({ leadThreadId, goalKey: "private-manual" });
  expect(manualReused.created).toBe(false);
  expect(manualReused.goal).toEqual(manual.goal);
  expect(await listTeamThreads()).toHaveLength(0);

  // Explicit project selection still requires execution permission even when reusing a private goal.
  await expect(ensure({
    leadThreadId,
    goalKey: "private-simple",
    workspaceId: "ws_dedicated",
  })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
  expect(await listTeamThreads()).toHaveLength(0);

  // Restart the same isolated database and reuse both goals with no write again.
  await kernel.stop();
  kernel = await bootAt(root);
  const afterRestart = await kernel.rpc.dispatch("plugin.team.goal.list", {
    instanceId: INSTANCE,
    leadThreadId,
  }) as { goals: TeamGoal[] };
  expect(afterRestart.goals.map((goal) => goal.id).sort()).toEqual([simple.goal.id, manual.goal.id].sort());
  expect(afterRestart.goals.find((goal) => goal.id === simple.goal.id)).toEqual(simple.goal);
  expect(afterRestart.goals.find((goal) => goal.id === manual.goal.id)).toEqual(manual.goal);
  const simpleAgain = await ensure({ leadThreadId, goalKey: "private-simple" });
  expect(simpleAgain).toEqual({ goal: simple.goal, created: false });
  const manualAgain = await ensure({ leadThreadId, goalKey: "private-manual" });
  expect(manualAgain).toEqual({ goal: manual.goal, created: false });
  expect(await listTeamThreads()).toHaveLength(0);
  await expect(ensure({
    leadThreadId,
    goalKey: "private-manual",
    workspaceId: "ws_dedicated",
  })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
  expect(await listTeamThreads()).toHaveLength(0);
});

test("rebuilding a missing internal execution thread still requires project access and writes nothing when blocked", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-private-reuse-rebuild-"));
  kernel = await bootAt(root);
  const leadThreadId = await createLead();
  addPublicWorkspace("ws_public", "Public project");
  const created = await ensure({
    leadThreadId,
    goalKey: "rebuild-goal",
    title: "Rebuild goal",
    workspaceId: "ws_public",
    roles: [{ key: "dev", title: "Developer" }],
  });
  const executionThreadId = created.goal.roles[0]!.executionThreadId!;
  expect(executionThreadId).toBeTruthy();
  expect(await listTeamThreads()).toHaveLength(1);

  // Simulate an existing goal role whose internal execution thread still has to be created/attached.
  const teamDb = new Database(join(root, "plugin-data", "plugin-team-mode", "team.sqlite"));
  teamDb.run("UPDATE team_roles SET execution_thread_id = NULL WHERE goal_id = ? AND role_key = 'dev'", [created.goal.id]);
  teamDb.close();
  const mainDb = new Database(join(root, "xacpx.sqlite"));
  mainDb.run("DELETE FROM threads WHERE id = ?", [executionThreadId]);
  mainDb.close();
  markWorkspaceKind("ws_public", "dedicated");

  await expect(ensure({ leadThreadId, goalKey: "rebuild-goal" }))
    .rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
  expect(await listTeamThreads()).toHaveLength(0);
  const blocked = await kernel.rpc.dispatch("plugin.team.goal.get", {
    instanceId: INSTANCE,
    goalId: created.goal.id,
  }) as { goal: TeamGoal };
  expect(blocked.goal.roles[0]!.executionThreadId).toBeUndefined();

  markWorkspaceKind("ws_public", "registered");
  const rebuilt = await ensure({ leadThreadId, goalKey: "rebuild-goal" });
  expect(rebuilt.created).toBe(false);
  expect(rebuilt.goal.roles[0]!.executionThreadId).toBe(executionThreadId);
  expect(await listTeamThreads()).toHaveLength(1);
});

test("read-only public reuse of an already-threaded goal succeeds after its stored project becomes private", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-private-reuse-project-"));
  kernel = await bootAt(root);
  const leadThreadId = await createLead();
  addPublicWorkspace("ws_public", "Public project");
  const original = await ensure({
    leadThreadId,
    goalKey: "threaded-goal",
    title: "Threaded goal",
    workspaceId: "ws_public",
    roles: [{ key: "dev", title: "Developer" }],
  });
  expect(original.created).toBe(true);
  const executionThreadId = original.goal.roles[0]!.executionThreadId;
  expect(executionThreadId).toBeDefined();
  expect(await listTeamThreads()).toHaveLength(1);

  // Existing threads exist; the project is no longer public. A public same-key ensure with no writes returns the goal.
  markWorkspaceKind("ws_public", "dedicated");
  const reused = await ensure({ leadThreadId, goalKey: "threaded-goal" });
  expect(reused.created).toBe(false);
  expect(reused.goal).toEqual(original.goal);
  expect(reused.goal.roles[0]!.executionThreadId).toBe(executionThreadId);
  expect(await listTeamThreads()).toHaveLength(1);

  // A write request (explicit project) must still revalidate and fail with zero writes.
  await expect(ensure({
    leadThreadId,
    goalKey: "threaded-goal",
    workspaceId: "ws_public",
  })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
  expect(await listTeamThreads()).toHaveLength(1);

  // Restart preserves the read-only reuse behavior.
  await kernel.stop();
  kernel = await bootAt(root);
  const afterRestart = await ensure({ leadThreadId, goalKey: "threaded-goal" });
  expect(afterRestart).toEqual({ goal: original.goal, created: false });
  expect(await listTeamThreads()).toHaveLength(1);
});
