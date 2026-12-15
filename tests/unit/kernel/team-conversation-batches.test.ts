import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { PluginStorageManager } from "../../../src/kernel/plugin-storage";
import { TeamStore } from "../../../src/kernel/plugins/team/team-store";
import type { TeamGoal, TeamGoalTask } from "../../../src/kernel/plugins/team/ids";
import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";

const INSTANCE = "local-team-conv-batches";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-agent.mjs");

const FULL_ROLES = [
  { id: "lead", title: "Lead", responsibility: "plan and review" },
  { id: "dev", title: "Developer", responsibility: "implement" },
];

function makePlan(assignments: Array<{ id: string; title: string; roleId: string; dependsOn?: string[] }>, roles = FULL_ROLES) {
  return { roles, assignments: assignments.map((task) => ({ dependsOn: [], ...task })) };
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
    // Storage/plan-tool tests opt out of the host execution trigger explicitly.
    teamExecution: { autoExecute: false },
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

async function teamThreads(): Promise<Array<{ id: string }>> {
  const listed = await kernel!.rpc.dispatch("threads.list", {
    instanceId: INSTANCE,
    usage: "team-internal",
    limit: 200,
  }) as { items: Array<{ id: string }> };
  return listed.items;
}

function planBatches(stateDir: string, goalId: string): Array<{ plan: NonNullable<TeamGoal["plan"]>; tasks: TeamGoalTask[] }> {
  const storage = new PluginStorageManager({ rootDir: join(stateDir, "plugin-data"), ephemeral: false })
    .create("plugin-team-mode");
  try {
    const store = new TeamStore(storage.openSqlite("team"));
    return store.planBatches(goalId);
  } finally {
    storage.close();
  }
}

async function enableConversation(): Promise<string> {
  const threadId = await createThread();
  const warmup = await sendTurn(threadId, "warm up the conversation", "batches-warm");
  await waitTerminal(threadId, warmup.turn.id);
  await setTeamMode(threadId, true);
  return threadId;
}

test("different turns are independent batches even with identical plan text; same-turn retry stays idempotent and changed content is rejected", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batches-repeat-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await enableConversation();

  const repeatedPlan = makePlan([
    { id: "rerun-implement", title: "Implement", roleId: "dev" },
    { id: "rerun-review", title: "Review", roleId: "lead", dependsOn: ["rerun-implement"] },
  ]);
  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(repeatedPlan)}`, "repeat-1");
  const firstRun = await waitTerminal(threadId, first.turn.id);
  const firstGoal = (await listGoals(threadId))[0]!;
  const firstRoleBindings = firstGoal.roles.map((role) => [role.key, role.executionThreadId]);

  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(repeatedPlan)}`, "repeat-2");
  const secondRun = await waitTerminal(threadId, second.turn.id);
  const afterRepeat = (await listGoals(threadId))[0]!;
  expect(afterRepeat.id).toBe(firstGoal.id);
  expect(afterRepeat.plan).toMatchObject({
    source: `turn:${second.turn.id}`,
    turnId: second.turn.id,
    attemptId: secondRun.attempts[0]?.id,
  });
  expect(afterRepeat.plans?.map((entry) => entry.source)).toEqual([
    `turn:${first.turn.id}`, `turn:${second.turn.id}`,
  ]);
  expect(afterRepeat.plans?.[0]).toMatchObject({
    turnId: first.turn.id,
    attemptId: firstRun.attempts[0]?.id,
  });
  expect(afterRepeat.roles.map((role) => [role.key, role.executionThreadId])).toEqual(firstRoleBindings);
  expect(afterRepeat.tasks.map((task) => task.id)).toEqual([
    "rerun-implement", "rerun-review", "rerun-implement", "rerun-review",
  ]);
  expect(afterRepeat.tasks.map((task) => task.dependsOn)).toEqual([
    [], ["rerun-implement"], [], ["rerun-implement"],
  ]);
  expect(planBatches(root, firstGoal.id).map((batch) => [
    batch.plan.source,
    batch.tasks.map((task) => task.id),
    batch.tasks.map((task) => task.dependsOn),
  ])).toEqual([
    [`turn:${first.turn.id}`, ["rerun-implement", "rerun-review"], [[], ["rerun-implement"]]],
    [`turn:${second.turn.id}`, ["rerun-implement", "rerun-review"], [[], ["rerun-implement"]]],
  ]);

  // Same-turn identical retry through two real tool calls stays one batch.
  const retryPlan = makePlan([{ id: "retry-once", title: "Retry once", roleId: "dev" }]);
  const retry = await sendTurn(threadId, `team-plan-twice:${JSON.stringify(retryPlan)}`, "repeat-3");
  const retryRun = await waitTerminal(threadId, retry.turn.id);
  const afterRetry = (await listGoals(threadId))[0]!;
  expect(afterRetry.id).toBe(firstGoal.id);
  expect(afterRetry.plans?.map((entry) => entry.source)).toEqual([
    `turn:${first.turn.id}`, `turn:${second.turn.id}`, `turn:${retry.turn.id}`,
  ]);
  expect(afterRetry.plan).toMatchObject({ turnId: retry.turn.id, attemptId: retryRun.attempts[0]?.id });
  const batchesBeforeChanged = planBatches(root, firstGoal.id);
  expect(batchesBeforeChanged).toHaveLength(3);

  // Same-turn changed content is rejected and does not add or modify any batch.
  const turnPlan = makePlan([{ id: "same-turn-task", title: "First draft", roleId: "dev" }]);
  const changedPlan = makePlan([{ id: "same-turn-task", title: "Changed draft", roleId: "dev" }]);
  const changed = await sendTurn(
    threadId,
    `team-plan-change:${JSON.stringify({ first: turnPlan, second: changedPlan })}`,
    "repeat-4",
  );
  await waitTerminal(threadId, changed.turn.id);
  const flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(1 + 1 + 2 + 2);
  expect(flows.slice(0, 4).every(flowAccepted)).toBe(true);
  expect(flowAccepted(flows[4])).toBe(true);
  expect(flowAccepted(flows[5])).toBe(false);
  const afterChanged = (await listGoals(threadId))[0]!;
  expect(afterChanged.id).toBe(firstGoal.id);
  expect(afterChanged.plan).toMatchObject({ source: `turn:${changed.turn.id}`, turnId: changed.turn.id });
  expect(afterChanged.plans?.slice(0, 3)).toEqual(afterRetry.plans);
  expect(afterChanged.plans).toHaveLength(4);
  expect(afterChanged.tasks.slice(0, -1)).toEqual(afterRetry.tasks);
  expect(afterChanged.tasks.at(-1)).toEqual({
    id: "same-turn-task", title: "First draft", roleId: "dev", dependsOn: [], status: "planned",
  });
  const batches = planBatches(root, firstGoal.id);
  expect(batches).toHaveLength(4);
  expect(batches.slice(0, 3)).toEqual(batchesBeforeChanged);
  expect(batches[3]?.plan).toMatchObject({ source: `turn:${changed.turn.id}`, turnId: changed.turn.id });
  expect(batches[3]?.tasks.map((task) => [task.id, task.title])).toEqual([["same-turn-task", "First draft"]]);
  expect(batches[0]).toEqual({
    plan: afterRepeat.plans?.[0],
    tasks: [
      { id: "rerun-implement", title: "Implement", roleId: "dev", dependsOn: [], status: "planned" },
      { id: "rerun-review", title: "Review", roleId: "lead", dependsOn: ["rerun-implement"], status: "planned" },
    ],
  });

  // Restart keeps per-source batches and duplicate task attribution intact.
  await kernel.stop();
  kernel = await bootAt(root, traceFile);
  const restarted = (await listGoals(threadId))[0]!;
  expect(restarted).toEqual(afterChanged);
  expect(planBatches(root, firstGoal.id)).toEqual(batches);
}, 30_000);

test("a new user turn can reuse local task ids with different tasks/dependencies while preserving every batch", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batches-taskid-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await enableConversation();

  const firstPlan = makePlan([
    { id: "shared", title: "First pass", roleId: "dev" },
    { id: "check", title: "Check first", roleId: "lead", dependsOn: ["shared"] },
  ]);
  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(firstPlan)}`, "taskid-1");
  const firstRun = await waitTerminal(threadId, first.turn.id);
  const baseline = (await listGoals(threadId))[0]!;

  const secondPlan = makePlan([
    { id: "shared", title: "Second pass", roleId: "dev" },
    { id: "check", title: "Check second", roleId: "lead", dependsOn: ["shared"] },
  ]);
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(secondPlan)}`, "taskid-2");
  const secondRun = await waitTerminal(threadId, second.turn.id);
  const updated = (await listGoals(threadId))[0]!;
  expect(updated.id).toBe(baseline.id);
  expect(updated.plan).toMatchObject({
    source: `turn:${second.turn.id}`,
    turnId: second.turn.id,
    attemptId: secondRun.attempts[0]?.id,
  });
  expect(updated.plans?.map((entry) => entry.source)).toEqual([
    `turn:${first.turn.id}`, `turn:${second.turn.id}`,
  ]);
  expect(updated.plans?.[0]).toMatchObject({
    turnId: first.turn.id,
    attemptId: firstRun.attempts[0]?.id,
  });
  expect(updated.roles).toEqual(baseline.roles);
  expect(updated.tasks.map((task) => [task.id, task.title, task.dependsOn])).toEqual([
    ["shared", "First pass", []],
    ["check", "Check first", ["shared"]],
    ["shared", "Second pass", []],
    ["check", "Check second", ["shared"]],
  ]);
  const expectedBatches = [
    {
      plan: updated.plans![0]!,
      tasks: [
        { id: "shared", title: "First pass", roleId: "dev", dependsOn: [], status: "planned" },
        { id: "check", title: "Check first", roleId: "lead", dependsOn: ["shared"], status: "planned" },
      ],
    },
    {
      plan: updated.plans![1]!,
      tasks: [
        { id: "shared", title: "Second pass", roleId: "dev", dependsOn: [], status: "planned" },
        { id: "check", title: "Check second", roleId: "lead", dependsOn: ["shared"], status: "planned" },
      ],
    },
  ];
  expect(planBatches(root, baseline.id)).toEqual(expectedBatches);

  await kernel.stop();
  kernel = await bootAt(root, traceFile);
  expect((await listGoals(threadId))[0]).toEqual(updated);
  expect(planBatches(root, baseline.id)).toEqual(expectedBatches);
}, 30_000);

test("continuation batches keep an existing manual member binding while appending a new auto role", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batches-manual-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread();
  const added = await kernel.rpc.dispatch("participants.mutate", {
    instanceId: INSTANCE,
    threadId,
    action: "add",
    botId: "bot-manual",
  }) as { member: { id: string } };
  const precreated = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: threadId,
    goalKey: `conversation:${threadId}`,
    title: "Conversation lead",
    roles: [
      { key: "lead", title: "Lead", responsibility: "plan and review" },
      { key: "dev", title: "Developer", responsibility: "implement", memberId: added.member.id },
    ],
  }) as { goal: TeamGoal };
  const preDev = precreated.goal.roles.find((role) => role.key === "dev")!;
  const preLead = precreated.goal.roles.find((role) => role.key === "lead")!;
  expect(preDev).toMatchObject({ memberId: added.member.id });
  expect(preDev.executionThreadId).toBeUndefined();
  expect(preLead.executionThreadId).toBeDefined();
  const warmup = await sendTurn(threadId, "warm up the conversation", "manual-warm");
  await waitTerminal(threadId, warmup.turn.id);
  await setTeamMode(threadId, true);

  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(makePlan([
    { id: "lead-task", title: "Lead task", roleId: "lead" },
    { id: "dev-task", title: "Dev task", roleId: "dev" },
  ]))}`, "manual-1");
  await waitTerminal(threadId, first.turn.id);
  const afterFirst = (await listGoals(threadId))[0]!;
  expect(afterFirst.roles.find((role) => role.key === "dev")).toMatchObject({ memberId: added.member.id });
  expect(afterFirst.roles.find((role) => role.key === "dev")?.executionThreadId).toBeUndefined();
  expect(afterFirst.roles.find((role) => role.key === "lead")?.executionThreadId).toBe(preLead.executionThreadId);
  expect(await teamThreads()).toHaveLength(1);

  const devOnly = {
    roles: [{ id: "dev", title: "Developer", responsibility: "implement" }],
    assignments: [{ id: "dev-continue", title: "Continue", roleId: "dev", dependsOn: [] }],
  };
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(devOnly)}`, "manual-2");
  await waitTerminal(threadId, second.turn.id);
  const afterSecond = (await listGoals(threadId))[0]!;
  expect(afterSecond.roles).toEqual(afterFirst.roles);
  expect(await teamThreads()).toHaveLength(1);

  const withQa = {
    roles: [
      { id: "dev", title: "Developer", responsibility: "implement" },
      { id: "qa", title: "QA", responsibility: "verify" },
    ],
    assignments: [{ id: "qa-verify", title: "Verify", roleId: "qa", dependsOn: [] }],
  };
  const third = await sendTurn(threadId, `team-plan:${JSON.stringify(withQa)}`, "manual-3");
  await waitTerminal(threadId, third.turn.id);
  const afterThird = (await listGoals(threadId))[0]!;
  expect(afterThird.roles.slice(0, 2)).toEqual(afterFirst.roles);
  expect(afterThird.roles.find((role) => role.key === "dev")).toMatchObject({ memberId: added.member.id });
  expect(afterThird.roles.find((role) => role.key === "dev")?.executionThreadId).toBeUndefined();
  expect(afterThird.roles.find((role) => role.key === "qa")?.executionThreadId).toBeDefined();
  expect(await teamThreads()).toHaveLength(2);
  expect(planBatches(root, precreated.goal.id).map((batch) => batch.tasks.map((task) => task.id))).toEqual([
    ["lead-task", "dev-task"], ["dev-continue"], ["qa-verify"],
  ]);

  await kernel.stop();
  kernel = await bootAt(root, traceFile);
  expect((await listGoals(threadId))[0]).toEqual(afterThird);
  expect(planBatches(root, precreated.goal.id).map((batch) => batch.tasks.map((task) => task.id))).toEqual([
    ["lead-task", "dev-task"], ["dev-continue"], ["qa-verify"],
  ]);
}, 30_000);

test("later turns can continue with one existing role and append a new auto role without rebinding old roles", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batches-roles-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await enableConversation();

  const firstPlan = makePlan([
    { id: "lead-task", title: "Lead task", roleId: "lead" },
    { id: "dev-task", title: "Dev task", roleId: "dev" },
  ]);
  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(firstPlan)}`, "roles-1");
  await waitTerminal(threadId, first.turn.id);
  const baseline = (await listGoals(threadId))[0]!;
  const initialBindings = baseline.roles.map((role) => ({
    key: role.key,
    title: role.title,
    responsibility: role.responsibility,
    executionThreadId: role.executionThreadId,
  }));
  expect(initialBindings).toHaveLength(2);
  expect(initialBindings.every((role) => typeof role.executionThreadId === "string")).toBe(true);
  expect(await teamThreads()).toHaveLength(2);

  // Continuation batch lists only the dev role; lead stays in the goal untouched.
  const devOnly = {
    roles: [{ id: "dev", title: "Developer", responsibility: "implement" }],
    assignments: [{ id: "dev-continue", title: "Continue", roleId: "dev", dependsOn: [] }],
  };
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(devOnly)}`, "roles-2");
  await waitTerminal(threadId, second.turn.id);
  const afterContinuation = (await listGoals(threadId))[0]!;
  expect(afterContinuation.plan?.turnId).toBe(second.turn.id);
  expect(afterContinuation.roles.map((role) => ({
    key: role.key, title: role.title, responsibility: role.responsibility, executionThreadId: role.executionThreadId,
  }))).toEqual(initialBindings);
  expect(afterContinuation.tasks.map((task) => task.id)).toEqual(["lead-task", "dev-task", "dev-continue"]);
  expect(await teamThreads()).toHaveLength(2);
  const afterContinuationBatches = planBatches(root, baseline.id);
  expect(afterContinuationBatches).toHaveLength(2);
  expect(afterContinuationBatches[0]?.tasks.map((task) => task.id)).toEqual(["lead-task", "dev-task"]);
  expect(afterContinuationBatches[1]?.tasks.map((task) => task.id)).toEqual(["dev-continue"]);

  // A genuinely new specialty appends a new auto role/thread while existing roles keep their bindings.
  const withQa = {
    roles: [
      { id: "dev", title: "Developer", responsibility: "implement" },
      { id: "qa", title: "QA", responsibility: "verify" },
    ],
    assignments: [{ id: "qa-verify", title: "Verify", roleId: "qa", dependsOn: [] }],
  };
  const third = await sendTurn(threadId, `team-plan:${JSON.stringify(withQa)}`, "roles-3");
  await waitTerminal(threadId, third.turn.id);
  const afterQa = (await listGoals(threadId))[0]!;
  expect(afterQa.roles.map((role) => ({
    key: role.key, title: role.title, responsibility: role.responsibility, executionThreadId: role.executionThreadId,
  })).slice(0, 2)).toEqual(initialBindings);
  expect(afterQa.roles).toHaveLength(3);
  expect(afterQa.roles[2]).toMatchObject({ key: "qa", title: "QA", responsibility: "verify" });
  expect(afterQa.roles[2]?.executionThreadId).toBeDefined();
  expect(afterQa.roles[2]?.memberId).toBeUndefined();
  expect(await teamThreads()).toHaveLength(3);
  const afterQaBatches = planBatches(root, baseline.id);
  expect(afterQaBatches).toHaveLength(3);
  expect(afterQaBatches[1]).toEqual(afterContinuationBatches[1]);
  expect(afterQaBatches[2]?.tasks.map((task) => task.id)).toEqual(["qa-verify"]);

  // A new role batch against a now-private project writes no role/thread/batch and can retry after restore.
  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [afterQa.executionWorkspaceId]);
  db.close();
  const blockedPlan = {
    roles: [{ id: "sec", title: "Security", responsibility: "audit" }],
    assignments: [{ id: "sec-audit", title: "Audit", roleId: "sec", dependsOn: [] }],
  };
  const flowsBeforeBlocked = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  const blocked = await sendTurn(threadId, `team-plan:${JSON.stringify(blockedPlan)}`, "roles-4");
  await waitTerminal(threadId, blocked.turn.id);
  const flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  // A private project removes the team tool; it does not send a call that can write.
  expect(flows).toHaveLength(flowsBeforeBlocked.length);
  expect(flowAccepted(flows.at(-1))).toBe(true);
  const afterBlocked = (await listGoals(threadId))[0]!;
  expect(afterBlocked).toEqual(afterQa);
  expect(await teamThreads()).toHaveLength(3);
  const restore = new Database(join(root, "xacpx.sqlite"));
  restore.run("UPDATE workspaces SET kind = 'registered' WHERE id = ?", [afterQa.executionWorkspaceId]);
  restore.close();
  const retried = await sendTurn(threadId, `team-plan:${JSON.stringify(blockedPlan)}`, "roles-5");
  await waitTerminal(threadId, retried.turn.id);
  const afterSec = (await listGoals(threadId))[0]!;
  expect(afterSec.roles.map((role) => ({
    key: role.key, title: role.title, responsibility: role.responsibility, executionThreadId: role.executionThreadId,
  })).slice(0, 3)).toEqual(afterQa.roles.map((role) => ({
    key: role.key, title: role.title, responsibility: role.responsibility, executionThreadId: role.executionThreadId,
  })));
  expect(afterSec.roles[3]).toMatchObject({ key: "sec", title: "Security", responsibility: "audit" });
  expect(afterSec.roles[3]?.executionThreadId).toBeDefined();
  expect(await teamThreads()).toHaveLength(4);
  const finalBatches = planBatches(root, baseline.id);
  expect(finalBatches.map((batch) => batch.tasks.map((task) => task.id))).toEqual([
    ["lead-task", "dev-task"], ["dev-continue"], ["qa-verify"], ["sec-audit"],
  ]);

  await kernel.stop();
  kernel = await bootAt(root, traceFile);
  const restarted = (await listGoals(threadId))[0]!;
  expect(restarted).toEqual(afterSec);
  expect(planBatches(root, baseline.id)).toEqual(finalBatches);
  expect(await teamThreads()).toHaveLength(4);
}, 30_000);
