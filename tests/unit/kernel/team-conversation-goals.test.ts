import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";

const INSTANCE = "local-team-conv-goals";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-agent.mjs");

function plan(prefix: string) {
  return {
    roles: [
      { id: "lead", title: "Lead", responsibility: `${prefix}: lead` },
      { id: "dev", title: "Developer", responsibility: `${prefix}: implement` },
    ],
    assignments: [
      { id: `${prefix}-implement`, title: "Implement", roleId: "dev", dependsOn: [] },
      { id: `${prefix}-review`, title: "Review", roleId: "lead", dependsOn: [`${prefix}-implement`] },
    ],
  };
}

let root = "";
let kernel: BootedXacpxKernel | undefined;

async function cleanupState(stateDir: string): Promise<void> {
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
    await cleanupState(root);
    root = "";
  }
});

type TraceEvent = { event: string; call?: { content?: Array<{ text?: string }>; error?: unknown; isError?: boolean }; error?: unknown; stage?: string };

function readTrace(traceFile: string): TraceEvent[] {
  if (!existsSync(traceFile)) return [];
  return readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as TraceEvent);
}

function flowAccepted(flow: TraceEvent | undefined): boolean {
  if (!flow || flow.error || flow.stage === "initialize" || flow.call?.error || flow.call?.isError === true) return false;
  return true;
}

async function bootAt(stateDir: string, traceFile: string): Promise<BootedXacpxKernel> {
  mkdirSync(join(stateDir, "home"), { recursive: true });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir,
    dbPath: join(stateDir, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(stateDir, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, traceFile, "--persist-sessions"] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    runtime: {
      stateDir: join(stateDir, "acp-sessions"),
      durableRootDir: stateDir,
      queueDir: join(stateDir, "runtime-queue"),
      permissionMode: "approve-all",
      sessionInitTimeoutMs: 15_000,
      idleTtlMs: 60_000,
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  return await bootXacpxKernel(options);
}

async function createThread(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "mock",
    workspace: "home",
    title: "Conversation lead",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function sendTurn(threadId: string, text: string, requestId: string): Promise<{ turn: { id: string } }> {
  return await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text,
    requestId,
  }) as { turn: { id: string } };
}

async function waitTerminal(threadId: string, runId: string): Promise<{ turn: { state: string }; attempts: Array<{ id: string }> }> {
  for (let attempt = 0; attempt < 4000; attempt += 1) {
    const result = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE,
      threadId,
      runId,
    }) as { turn: { state: string }; attempts: Array<{ id: string }> };
    if (result.turn.state === "terminal") return result;
    await Bun.sleep(5);
  }
  throw new Error(`turn did not become terminal: ${threadId}/${runId}`);
}

async function setTeamMode(threadId: string, enabled: boolean): Promise<void> {
  const current = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId }) as {
    thread: { revision: number };
  };
  await kernel!.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId,
    expectedRevision: current.thread.revision,
    settings: { teamMode: enabled },
  });
}

async function listGoals(leadThreadId: string): Promise<TeamGoal[]> {
  const result = await kernel!.rpc.dispatch("plugin.team.goal.list", {
    instanceId: INSTANCE,
    leadThreadId,
  }) as { goals: TeamGoal[] };
  return result.goals;
}

test("one conversation appends independent plan batches, reuses roles/project, stays idempotent, rejects rewrites, and survives restart", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-conv-goals-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread();
  const warmup = await sendTurn(threadId, "warm up the conversation", "goals-warm");
  await waitTerminal(threadId, warmup.turn.id);
  await setTeamMode(threadId, true);

  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("batch-one"))}`, "goals-1");
  await waitTerminal(threadId, first.turn.id);
  let goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  const initial = goals[0]!;
  expect(initial.plan).toMatchObject({ source: `turn:${first.turn.id}`, turnId: first.turn.id });
  expect(initial.tasks.map((task) => task.id)).toEqual(["batch-one-implement", "batch-one-review"]);
  expect(initial.plans).toBeUndefined();
  const roleThreadIds = initial.roles.map((role) => role.executionThreadId);
  expect(roleThreadIds.every((id) => typeof id === "string")).toBe(true);
  const countTeamThreads = async (): Promise<Array<{ id: string }>> => {
    const listed = await kernel!.rpc.dispatch("threads.list", {
      instanceId: INSTANCE,
      usage: "team-internal",
      limit: 200,
    }) as { items: Array<{ id: string }> };
    return listed.items;
  };
  expect(await countTeamThreads()).toHaveLength(2);

  // A later turn submits an independent batch: same active goal, roles and project are reused; tasks append.
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("batch-two"))}`, "goals-2");
  await waitTerminal(threadId, second.turn.id);
  goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  const appended = goals[0]!;
  expect(appended.id).toBe(initial.id);
  expect(appended.plan).toMatchObject({ source: `turn:${second.turn.id}`, turnId: second.turn.id });
  expect(appended.roles).toEqual(initial.roles);
  expect(appended.executionWorkspaceId).toBe(initial.executionWorkspaceId);
  expect(appended.tasks.map((task) => task.id)).toEqual([
    "batch-one-implement", "batch-one-review", "batch-two-implement", "batch-two-review",
  ]);
  expect(appended.tasks.slice(0, 2)).toEqual(initial.tasks);
  expect(appended.plans?.map((entry) => entry.source)).toEqual([
    `turn:${first.turn.id}`, `turn:${second.turn.id}`,
  ]);
  expect(appended.tasks.every((task) => task.status === "planned")).toBe(true);
  expect((await countTeamThreads()).map((thread) => thread.id).sort()).toEqual(
    roleThreadIds.filter((id): id is string => typeof id === "string").sort(),
  );
  const flowsAfterFirstTwo = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flowsAfterFirstTwo).toHaveLength(2);
  expect(flowsAfterFirstTwo.every(flowAccepted)).toBe(true);

  // Idempotent resubmission of an already recorded batch appends nothing and keeps the recorded attribution.
  const repeated = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("batch-two"))}`, "goals-3");
  await waitTerminal(threadId, repeated.turn.id);
  const flowsAfterRepeat = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flowsAfterRepeat).toHaveLength(3);
  expect(flowAccepted(flowsAfterRepeat[2])).toBe(true);
  expect((await listGoals(threadId))[0]).toEqual(appended);

  // Rewriting an existing task id with different content must be rejected with zero overwrites.
  const rewritePlan = {
    roles: [
      { id: "lead", title: "Lead", responsibility: "rewrite: lead" },
      { id: "dev", title: "Developer", responsibility: "rewrite: dev" },
    ],
    assignments: [{ id: "batch-one-implement", title: "Rewritten task", roleId: "dev", dependsOn: [] }],
  };
  const rewrite = await sendTurn(threadId, `team-plan:${JSON.stringify(rewritePlan)}`, "goals-4");
  await waitTerminal(threadId, rewrite.turn.id);
  const flowsAfterRewrite = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flowsAfterRewrite).toHaveLength(4);
  expect(flowAccepted(flowsAfterRewrite[3])).toBe(false);
  expect((await listGoals(threadId))[0]).toEqual(appended);

  // A later batch may not introduce a new role or task that no existing role owns.
  const newRolePlan = {
    roles: [{ id: "qa", title: "QA", responsibility: "check everything" }],
    assignments: [{ id: "qa-task", title: "QA task", roleId: "qa", dependsOn: [] }],
  };
  const badRole = await sendTurn(threadId, `team-plan:${JSON.stringify(newRolePlan)}`, "goals-5");
  await waitTerminal(threadId, badRole.turn.id);
  const flowsAfterBadRole = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flowsAfterBadRole).toHaveLength(5);
  expect(flowAccepted(flowsAfterBadRole[4])).toBe(false);
  expect((await listGoals(threadId))[0]).toEqual(appended);

  // Another valid batch after failures still appends cleanly.
  const third = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("batch-three"))}`, "goals-6");
  await waitTerminal(threadId, third.turn.id);
  const threeBatches = (await listGoals(threadId))[0]!;
  expect(threeBatches.id).toBe(initial.id);
  expect(threeBatches.tasks.map((task) => task.id)).toEqual([
    "batch-one-implement", "batch-one-review", "batch-two-implement", "batch-two-review",
    "batch-three-implement", "batch-three-review",
  ]);
  expect(threeBatches.plans?.map((entry) => entry.source)).toEqual([
    `turn:${first.turn.id}`, `turn:${second.turn.id}`, `turn:${third.turn.id}`,
  ]);

  // Turning the selected project private blocks a new batch with zero writes; restoring it allows a later batch.
  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [initial.executionWorkspaceId]);
  db.close();
  const blocked = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("batch-blocked"))}`, "goals-7");
  await waitTerminal(threadId, blocked.turn.id);
  const flowsAfterBlocked = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flowsAfterBlocked).toHaveLength(7);
  expect(flowAccepted(flowsAfterBlocked[6])).toBe(false);
  expect((await listGoals(threadId))[0]).toEqual(threeBatches);
  const restore = new Database(join(root, "xacpx.sqlite"));
  restore.run("UPDATE workspaces SET kind = 'registered' WHERE id = ?", [initial.executionWorkspaceId]);
  restore.close();
  const restored = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("batch-four"))}`, "goals-8");
  await waitTerminal(threadId, restored.turn.id);
  const finalGoal = (await listGoals(threadId))[0]!;
  expect(finalGoal.tasks.map((task) => task.id)).toEqual([
    "batch-one-implement", "batch-one-review", "batch-two-implement", "batch-two-review",
    "batch-three-implement", "batch-three-review", "batch-four-implement", "batch-four-review",
  ]);
  expect(finalGoal.plans).toHaveLength(4);
  expect(finalGoal.roles).toEqual(initial.roles);

  // Restart keeps the whole goal history, roles, project and batches identical.
  await kernel.stop();
  kernel = await bootAt(root, traceFile);
  const afterRestart = (await listGoals(threadId))[0]!;
  expect(afterRestart).toEqual(finalGoal);
}, 30_000);
