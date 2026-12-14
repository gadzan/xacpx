import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { OFFICIAL_PLUGIN_IDS } from "../../../src/kernel/plugins/official-ids.js";
import { TEAM_PLUGIN_ID, type TeamGoal } from "../../../src/kernel/plugins/team/ids.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const INSTANCE = "local-team";

function fakeEngine(): RuntimeEngineLike {
  return {
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } as unknown as RuntimeEngineLike;
}

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

let root = "";
let kernel: Booted;

async function bootAt(stateDir: string): Promise<Booted> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir,
    dbPath: join(stateDir, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: stateDir }],
    runtime: { createEngine: () => fakeEngine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
}

async function cleanup(stateDir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(stateDir, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

async function createLead(): Promise<string> {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "codex",
    workspace: "home",
    title: "Lead session",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function addMember(threadId: string, botId: string, role?: "member" | "observer"): Promise<string> {
  const result = await kernel.rpc.dispatch("participants.mutate", {
    instanceId: INSTANCE,
    threadId,
    action: "add",
    botId,
    ...(role ? { role } : {}),
  }) as { member: { id: string } };
  return result.member.id;
}

async function ensure(input: Record<string, unknown>): Promise<{ goal: TeamGoal; created: boolean }> {
  return await kernel.rpc.dispatch("plugin.team.goal.ensure", { instanceId: INSTANCE, ...input }) as {
    goal: TeamGoal; created: boolean;
  };
}

async function listThreads(input: Record<string, unknown> = {}): Promise<Array<{ id: string; usage?: string; kind: string }>> {
  const result = await kernel.rpc.dispatch("threads.list", { instanceId: INSTANCE, limit: 200, ...input }) as {
    items: Array<{ id: string; usage?: string; kind: string }>;
  };
  return result.items;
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

function findFile(dir: string, name: string): string | undefined {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      const nested = findFile(full, name);
      if (nested) return nested;
    } else if (entry === name) {
      return full;
    }
  }
  return undefined;
}

describe("team mode kernel plugin", () => {
  afterEach(async () => {
    if (kernel) {
      await kernel.stop();
      kernel = undefined as unknown as Booted;
    }
    if (root) {
      await cleanup(root);
      root = "";
    }
  });

  test("is an official, disable-able plugin whose RPCs disappear when disabled", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-plugin-"));
    kernel = await bootAt(root);
    expect(OFFICIAL_PLUGIN_IDS.has(TEAM_PLUGIN_ID)).toBe(true);

    const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string; enabled: boolean; name?: string }> };
    const manifest = listed.plugins.find((plugin) => plugin.id === TEAM_PLUGIN_ID);
    expect(manifest).toMatchObject({ id: TEAM_PLUGIN_ID, enabled: true });

    const leadThreadId = await createLead();
    await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: false });
    await expect(ensure({ leadThreadId, goalKey: "while-disabled" })).rejects.toBeDefined();

    await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: true });
    const { goal } = await ensure({ leadThreadId, goalKey: "after-enable" });
    expect(goal.goalKey).toBe("after-enable");
  });

  test("a simple request creates one goal and no team", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-simple-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();
    const before = await listThreads();
    const participantsBefore = await kernel.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: leadThreadId,
    }) as { members: unknown[] };

    const first = await ensure({ leadThreadId, goalKey: "simple-1", title: "Rename a label" });
    expect(first.created).toBe(true);
    expect(first.goal.leadThreadId).toBe(leadThreadId);
    expect(first.goal.title).toBe("Rename a label");
    expect(first.goal.roles).toEqual([]);

    const again = await ensure({ leadThreadId, goalKey: "simple-1" });
    expect(again.created).toBe(false);
    expect(again.goal.id).toBe(first.goal.id);
    expect(again.goal.title).toBe("Rename a label");

    expect(await listThreads()).toEqual(before);
    const participantsAfter = await kernel.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: leadThreadId,
    }) as { members: unknown[] };
    expect(participantsAfter.members.length).toBe(participantsBefore.members.length);
  });

  test("auto-fills one internal execution session for an explicit single role without exposing it as a chat", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-single-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();

    const { goal } = await ensure({
      leadThreadId,
      goalKey: "single-role",
      title: "Fix one flaky test",
      roles: [{ key: "owner", title: "Owner", agent: "codex", model: "gpt-5" }],
    });
    expect(goal.roles).toHaveLength(1);
    const role = goal.roles[0]!;
    expect(role.key).toBe("owner");
    expect(role.memberId).toBeUndefined();
    expect(role.executionThreadId).toBeDefined();
    expect(role.execution).toEqual({ agent: "codex", model: "gpt-5" });
    expect(role.id).toContain("trole_");

    const internal = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: role.executionThreadId,
    }) as { thread: { id: string; usage?: string; kind: string; settings?: Record<string, unknown> } };
    expect(internal.thread.usage).toBe("team-internal");
    expect(internal.thread.kind).toBe("session");
    expect(internal.thread.settings).toMatchObject({ teamGoalId: goal.id, teamRoleKey: "owner" });

    const chat = await listThreads();
    expect(chat.some((thread) => thread.id === leadThreadId)).toBe(true);
    expect(chat.some((thread) => thread.id === role.executionThreadId)).toBe(false);

    const internalList = await listThreads({ usage: "team-internal" });
    expect(internalList.map((thread) => thread.id)).toEqual([role.executionThreadId]);
  });

  test("differentiated two-role division fills two distinct internal sessions and resubmits/restarts idempotently", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-two-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();

    const input = {
      leadThreadId,
      goalKey: "two-roles",
      title: "Ship the parser change",
      roles: [
        { key: "implement", title: "Implement", agent: "codex", model: "gpt-5" },
        { key: "review", title: "Review", agent: "claude", model: "sonnet" },
      ],
    };
    const first = await ensure(input);
    expect(first.created).toBe(true);
    expect(first.goal.roles.map((role) => role.key)).toEqual(["implement", "review"]);
    const [implement, review] = first.goal.roles;
    expect(implement!.executionThreadId).toBeDefined();
    expect(review!.executionThreadId).toBeDefined();
    expect(implement!.executionThreadId).not.toBe(review!.executionThreadId);
    expect(implement!.execution).toEqual({ agent: "codex", model: "gpt-5" });
    expect(review!.execution).toEqual({ agent: "claude", model: "sonnet" });

    const repeated = await ensure({
      ...input,
      roles: [
        { key: "implement", title: "Changed title", agent: "claude" },
        { key: "review", title: "Review", agent: "claude" },
      ],
    });
    expect(repeated.created).toBe(false);
    expect(repeated.goal).toEqual(first.goal);
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(2);

    // A real kernel restart against the same SQLite files restores the same goal without creating duplicates.
    await kernel.stop();
    kernel = await bootAt(root);
    const reopened = await ensure(input);
    expect(reopened.created).toBe(false);
    expect(reopened.goal).toEqual(first.goal);
    expect(reopened.goal.roles).toHaveLength(2);
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(2);

    const teamDb = findFile(join(root, "plugin-data"), "team.sqlite");
    expect(teamDb).toBeDefined();
    const goalDb = new Database(teamDb!);
    const columns = goalDb.query("PRAGMA table_info(team_goals)").all() as Array<{ name: string; notnull: number }>;
    expect(columns.find((column) => column.name === "execution_workspace_id")).toMatchObject({ notnull: 1 });
    goalDb.close();
  });

  test("manual binding accepts explicit qualified members and never guesses by title or @ text", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-manual-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();
    const memberA = await addMember(leadThreadId, "bot-a");
    const memberB = await addMember(leadThreadId, "bot-b");
    const observer = await addMember(leadThreadId, "bot-observer", "observer");

    const { goal } = await ensure({
      leadThreadId,
      goalKey: "manual-bind",
      title: "Two-part task",
      roles: [
        { key: "writer", title: "Writer", memberId: memberA },
        { key: "verifier", title: "Verifier", memberId: memberB },
        { key: "mention-only", title: "@bot-a" },
      ],
    });
    expect(goal.roles[0]).toMatchObject({ key: "writer", memberId: memberA });
    expect(goal.roles[0]!.executionThreadId).toBeUndefined();
    expect(goal.roles[1]).toMatchObject({ key: "verifier", memberId: memberB });
    expect(goal.roles[1]!.executionThreadId).toBeUndefined();
    expect(goal.roles[2]!.memberId).toBeUndefined();
    expect(goal.roles[2]!.executionThreadId).toBeDefined();

    // Only the auto-filled role gets an internal session; manual roles add no sessions or extra participants.
    expect((await listThreads({ usage: "team-internal" })).map((thread) => thread.id)).toEqual([
      goal.roles[2]!.executionThreadId,
    ]);
    const participants = await kernel.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: leadThreadId,
    }) as { members: Array<{ id: string }> };
    const ids = participants.members.map((member) => member.id);
    expect(ids).toHaveLength(4);
    expect(ids).toEqual(expect.arrayContaining([memberA, memberB, observer]));

    // An observer is not qualified, even when named explicitly.
    await expect(ensure({
      leadThreadId,
      goalKey: "observer-binding",
      roles: [{ key: "writer", title: "Writer", memberId: observer }],
    })).rejects.toMatchObject({ code: "member-not-qualified" });

    // A member from another thread cannot be bound into this lead scope.
    const otherLead = await createLead();
    const foreignMember = await addMember(otherLead, "bot-foreign");
    await expect(ensure({
      leadThreadId,
      goalKey: "foreign-binding",
      roles: [{ key: "writer", title: "Writer", memberId: foreignMember }],
    })).rejects.toMatchObject({ code: "member-not-qualified" });
    await expect(kernel.rpc.dispatch("plugin.team.goal.get", {
      instanceId: INSTANCE, goalId: "tgoal_does_not_exist",
    })).rejects.toMatchObject({ code: "not-found" });
  });

  test("same titles stay distinct goals and the same title/key pair never duplicates", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-names-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();

    const a = await ensure({ leadThreadId, goalKey: "goal-a", title: "Same name", roles: [{ key: "only" }] });
    const b = await ensure({ leadThreadId, goalKey: "goal-b", title: "Same name", roles: [{ key: "only" }] });
    expect(a.goal.id).not.toBe(b.goal.id);
    expect(a.goal.title).toBe("Same name");
    expect(b.goal.title).toBe("Same name");
    expect(a.goal.roles[0]!.id).not.toBe(b.goal.roles[0]!.id);
    expect(a.goal.roles[0]!.executionThreadId).not.toBe(b.goal.roles[0]!.executionThreadId);

    const aAgain = await ensure({ leadThreadId, goalKey: "goal-a", title: "Same name", roles: [{ key: "only" }] });
    expect(aAgain.created).toBe(false);
    expect(aAgain.goal).toEqual(a.goal);

    // The stable goal id is scoped by lead session: another lead reusing the key gets its own goal.
    const secondLead = await createLead();
    const c = await ensure({ leadThreadId: secondLead, goalKey: "goal-a", title: "Same name" });
    expect(c.goal.id).not.toBe(a.goal.id);

    const listed = await kernel.rpc.dispatch("plugin.team.goal.list", {
      instanceId: INSTANCE, leadThreadId,
    }) as { goals: TeamGoal[] };
    expect(listed.goals.map((goal) => goal.id).sort()).toEqual([a.goal.id, b.goal.id].sort());
    const fetched = await kernel.rpc.dispatch("plugin.team.goal.get", {
      instanceId: INSTANCE, goalId: b.goal.id,
    }) as { goal: TeamGoal };
    expect(fetched.goal).toEqual(b.goal);
  });

  test("a public Lead workspace is inherited as the goal execution project", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-inherit-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();
    const lead = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: leadThreadId,
    }) as { thread: { workspaceId: string } };

    const first = await ensure({
      leadThreadId,
      goalKey: "inherit-project",
      roles: [{ key: "owner", agent: "codex" }],
    });
    expect(first.created).toBe(true);
    expect(first.goal.executionWorkspaceId).toBe(lead.thread.workspaceId);
    const role = first.goal.roles[0]!;
    const internal = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: role.executionThreadId,
    }) as { thread: { workspaceId: string } };
    expect(internal.thread.workspaceId).toBe(lead.thread.workspaceId);

    const again = await ensure({ leadThreadId, goalKey: "inherit-project" });
    expect(again.created).toBe(false);
    expect(again.goal.executionWorkspaceId).toBe(lead.thread.workspaceId);
    expect(again.goal.roles[0]!.executionThreadId).toBe(role.executionThreadId);
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(1);

    const fetched = await kernel.rpc.dispatch("plugin.team.goal.get", {
      instanceId: INSTANCE, goalId: first.goal.id,
    }) as { goal: TeamGoal };
    expect(fetched.goal.executionWorkspaceId).toBe(lead.thread.workspaceId);
  });

  test("a private Bot Lead can explicitly choose a public project that persists across retry and restart", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-dedicated-public-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();
    makeDedicatedLead(leadThreadId);
    addPublicWorkspace("ws_public", "Public project");
    addPublicWorkspace("ws_public_b", "Other public project");

    const first = await ensure({
      leadThreadId,
      goalKey: "dedicated-public",
      workspaceId: "ws_public",
      roles: [{ key: "owner", title: "Owner", agent: "codex" }],
    });
    expect(first.created).toBe(true);
    expect(first.goal.executionWorkspaceId).toBe("ws_public");
    const role = first.goal.roles[0]!;
    const internal = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: role.executionThreadId,
    }) as { thread: { workspaceId: string; usage?: string } };
    expect(internal.thread.workspaceId).toBe("ws_public");
    expect(internal.thread.usage).toBe("team-internal");
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(1);

    // Omitting the selection later reuses the stored project instead of re-asking or drifting.
    const retried = await ensure({ leadThreadId, goalKey: "dedicated-public" });
    expect(retried.created).toBe(false);
    expect(retried.goal.executionWorkspaceId).toBe("ws_public");
    expect(retried.goal.roles.map((entry) => entry.executionThreadId)).toEqual([role.executionThreadId]);

    const sameSelection = await ensure({ leadThreadId, goalKey: "dedicated-public", workspaceId: "ws_public" });
    expect(sameSelection.created).toBe(false);
    expect(sameSelection.goal.executionWorkspaceId).toBe("ws_public");

    // An explicit conflicting project is rejected and changes nothing.
    await expect(ensure({
      leadThreadId,
      goalKey: "dedicated-public",
      workspaceId: "ws_public_b",
    })).rejects.toMatchObject({ code: "goal-project-conflict" });
    const afterConflict = await kernel.rpc.dispatch("plugin.team.goal.get", {
      instanceId: INSTANCE, goalId: first.goal.id,
    }) as { goal: TeamGoal };
    expect(afterConflict.goal.executionWorkspaceId).toBe("ws_public");
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(1);

    await kernel.stop();
    kernel = await bootAt(root);
    const reopened = await ensure({ leadThreadId, goalKey: "dedicated-public" });
    expect(reopened.created).toBe(false);
    expect(reopened.goal.id).toBe(first.goal.id);
    expect(reopened.goal.executionWorkspaceId).toBe("ws_public");
    expect(reopened.goal.roles[0]!.executionThreadId).toBe(role.executionThreadId);
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(1);
  });

  test("explicit projects must exist and be public, and never widen a hand-picked member's scope", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-project-invalid-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();
    makeDedicatedLead(leadThreadId);
    addPublicWorkspace("ws_public", "Public project");

    await expect(ensure({
      leadThreadId,
      goalKey: "missing-project",
      workspaceId: "ws_missing",
      roles: [{ key: "owner" }],
    })).rejects.toMatchObject({ code: "workspace-not-found" });
    await expect(ensure({
      leadThreadId,
      goalKey: "private-project",
      workspaceId: "ws_dedicated",
      roles: [{ key: "owner" }],
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });
    await expect(ensure({
      leadThreadId,
      goalKey: "missing-simple",
      workspaceId: "ws_missing",
    })).rejects.toMatchObject({ code: "workspace-not-found" });

    const listed = await kernel.rpc.dispatch("plugin.team.goal.list", {
      instanceId: INSTANCE, leadThreadId,
    }) as { goals: TeamGoal[] };
    expect(listed.goals).toEqual([]);
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(0);

    // Manual binding still only rebinds an existing qualified lead member; the project entry does not add it anywhere.
    const member = await addMember(leadThreadId, "bot-manual");
    const participantsBefore = await kernel.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: leadThreadId,
    }) as { members: Array<{ id: string }> };
    const mixed = await ensure({
      leadThreadId,
      goalKey: "mixed-project",
      workspaceId: "ws_public",
      roles: [
        { key: "manual", memberId: member },
        { key: "auto", agent: "codex" },
      ],
    });
    expect(mixed.goal.executionWorkspaceId).toBe("ws_public");
    expect(mixed.goal.roles[0]).toMatchObject({ key: "manual", memberId: member });
    expect(mixed.goal.roles[0]!.executionThreadId).toBeUndefined();
    const autoThread = mixed.goal.roles[1]!.executionThreadId!;
    const internal = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: autoThread,
    }) as { thread: { workspaceId: string } };
    expect(internal.thread.workspaceId).toBe("ws_public");

    const participantsAfter = await kernel.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: leadThreadId,
    }) as { members: Array<{ id: string }> };
    expect(participantsAfter.members.map((entry) => entry.id).sort())
      .toEqual(participantsBefore.members.map((entry) => entry.id).sort());
    const internalParticipants = await kernel.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: autoThread,
    }) as { members: unknown[] };
    expect(internalParticipants.members).toEqual([]);
  });

  test("a dedicated Bot workspace rejects auto roles without keeping a visible half-made division", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-dedicated-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();
    makeDedicatedLead(leadThreadId);

    await expect(ensure({
      leadThreadId,
      goalKey: "dedicated-auto",
      roles: [{ key: "owner", title: "Owner" }],
    })).rejects.toMatchObject({ code: "dedicated-workspace-restricted" });

    const listed = await kernel.rpc.dispatch("plugin.team.goal.list", {
      instanceId: INSTANCE, leadThreadId,
    }) as { goals: TeamGoal[] };
    expect(listed.goals).toEqual([]);
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(0);

    // The rejected key is not poisoned: binding an explicit qualified member works and adds no internal session.
    const member = await addMember(leadThreadId, "bot-manual");
    const manual = await ensure({
      leadThreadId,
      goalKey: "dedicated-auto",
      roles: [{ key: "owner", title: "Owner", memberId: member }],
    });
    expect(manual.created).toBe(true);
    expect(manual.goal.roles).toHaveLength(1);
    expect(manual.goal.roles[0]).toMatchObject({ key: "owner", memberId: member });
    expect(manual.goal.roles[0]!.executionThreadId).toBeUndefined();
    expect(await listThreads({ usage: "team-internal" })).toHaveLength(0);
    const afterManual = await kernel.rpc.dispatch("plugin.team.goal.list", {
      instanceId: INSTANCE, leadThreadId,
    }) as { goals: TeamGoal[] };
    expect(afterManual.goals.map((entry) => entry.id)).toEqual([manual.goal.id]);

    // No division still works: a simple goal creates no execution session and needs no workspace write.
    const simple = await ensure({ leadThreadId, goalKey: "dedicated-simple", title: "Update a label" });
    expect(simple.created).toBe(true);
    expect(simple.goal.roles).toEqual([]);
    expect(simple.goal.executionWorkspaceId).toBe("ws_dedicated");
  });

  test("rejects wrong scope, missing or unusable leads, and duplicate role keys", async () => {
    root = mkdtempSync(join(tmpdir(), "xacpx-team-scope-"));
    kernel = await bootAt(root);
    const leadThreadId = await createLead();

    await expect(ensure({ instanceId: "other-instance", leadThreadId, goalKey: "x" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(ensure({ leadThreadId: "th_missing", goalKey: "x" }))
      .rejects.toMatchObject({ code: "not-found" });
    await expect(ensure({
      leadThreadId,
      goalKey: "dup",
      roles: [{ key: "dev" }, { key: "dev" }],
    })).rejects.toMatchObject({ code: "duplicate-role-key" });
    expect((await listThreads({ usage: "team-internal" }))).toHaveLength(0);

    const { goal } = await ensure({ leadThreadId, goalKey: "valid", roles: [{ key: "owner" }] });
    await expect(kernel.rpc.dispatch("plugin.team.goal.get", {
      instanceId: "other-instance", goalId: goal.id,
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel.rpc.dispatch("plugin.team.goal.get", {
      instanceId: INSTANCE, goalId: "tgoal_missing",
    })).rejects.toMatchObject({ code: "not-found" });
    await expect(kernel.rpc.dispatch("plugin.team.goal.list", {
      instanceId: "other-instance",
    })).rejects.toMatchObject({ code: "instance-mismatch" });

    await kernel.rpc.dispatch("threads.archive", {
      instanceId: INSTANCE, threadId: leadThreadId, archived: true,
    });
    await expect(ensure({ leadThreadId, goalKey: "archived" }))
      .rejects.toMatchObject({ code: "thread-unavailable" });
  });
});
