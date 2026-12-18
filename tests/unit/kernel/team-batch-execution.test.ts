import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";

const INSTANCE = "local-team-batch-exec";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-agent.mjs");

interface ProgressTask {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
  status: string;
  resultSummary?: string;
  error?: string;
}

interface ProgressBatch {
  batchSeq: number;
  status: string;
  submittedAt: string;
  tasks: ProgressTask[];
  reportStatus: string;
  reportOutcome?: string;
  reportReason?: string;
}

interface GoalProgress {
  goalId: string;
  batches: ProgressBatch[];
}

type TraceEvent = { event: string; text?: string; call?: { content?: Array<{ text?: string }>; error?: unknown; isError?: boolean }; error?: unknown; stage?: string };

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

function readTrace(traceFile: string): TraceEvent[] {
  if (!existsSync(traceFile)) return [];
  return readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as TraceEvent);
}

function promptTexts(traceFile: string): string[] {
  return readTrace(traceFile)
    .filter((event) => event.event === "prompt" && typeof event.text === "string")
    .map((event) => event.text!);
}

function currentBody(text: string | undefined, marker: string): string {
  if (!text) return "";
  return text.slice(text.lastIndexOf(marker));
}

function currentReportBody(text: string | undefined): string {
  if (!text) return "";
  return text.slice(text.lastIndexOf("[Team result]"));
}

async function waitTrace(traceFile: string, predicate: (events: TraceEvent[]) => boolean): Promise<TraceEvent[]> {
  for (let attempt = 0; attempt < 2000; attempt += 1) {
    const events = readTrace(traceFile);
    if (predicate(events)) return events;
    await Bun.sleep(10);
  }
  throw new Error("trace condition was not reached");
}

async function bootAt(stateDir: string, traceFile: string): Promise<BootedXacpxKernel> {
  mkdirSync(join(stateDir, "home"), { recursive: true });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir,
    dbPath: join(stateDir, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(stateDir, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, traceFile] } },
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
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  return await bootXacpxKernel(options);
}

async function rpc<T = unknown>(name: string, input: Record<string, unknown> = {}): Promise<T> {
  return await kernel!.rpc.dispatch(name, { instanceId: INSTANCE, ...input }) as T;
}

async function waitUntil<T>(read: () => Promise<T | undefined | false> | T | undefined | false, label: string, attempts = 2000): Promise<T> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const value = await read();
    if (value) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function createThread(title: string): Promise<string> {
  const created = await rpc<{ thread: { id: string } }>("threads.create", {
    kind: "group",
    agent: "mock",
    workspace: "home",
    title,
  });
  return created.thread.id;
}

async function sendTurn(threadId: string, text: string, requestId: string): Promise<{ turn: { id: string } }> {
  return await rpc<{ turn: { id: string } }>("turns.send", { threadId, text, requestId });
}

async function waitTerminal(threadId: string, runId: string): Promise<{ turn: { state: string }; attempts: Array<{ id: string }> }> {
  return await waitUntil(async () => {
    const result = await rpc<{ turn: { state: string }; attempts: Array<{ id: string }> }>("turns.runs.get", { threadId, runId });
    return result.turn.state === "terminal" ? result : undefined;
  }, `turn terminal ${threadId}/${runId}`);
}

async function setTeamMode(threadId: string, enabled: boolean): Promise<void> {
  const current = await rpc<{ thread: { revision: number } }>("threads.get", { threadId });
  await rpc("threads.update", {
    threadId,
    expectedRevision: current.thread.revision,
    settings: { teamMode: enabled },
  });
}

async function enableConversation(threadId: string): Promise<void> {
  const warmup = await sendTurn(threadId, "warm up the conversation", "batch-warm");
  await waitTerminal(threadId, warmup.turn.id);
  await setTeamMode(threadId, true);
}

async function listGoals(leadThreadId: string): Promise<TeamGoal[]> {
  const result = await rpc<{ goals: TeamGoal[] }>("plugin.team.goal.list", { leadThreadId });
  return result.goals;
}

async function progressOf(goalId: string): Promise<GoalProgress> {
  const result = await rpc<{ progress: GoalProgress }>("plugin.team.goal.progress", { goalId });
  return result.progress;
}

async function waitProgress(goalId: string, predicate: (progress: GoalProgress) => boolean, label: string): Promise<GoalProgress> {
  return await waitUntil(async () => {
    const progress = await progressOf(goalId);
    return predicate(progress) ? progress : undefined;
  }, label);
}

function plan(prefix: string, roleTitle: string, responsibility: string) {
  return {
    roles: [{ id: "dev", title: roleTitle, responsibility }],
    assignments: [
      { id: "build", title: `${prefix} build feature`, roleId: "dev", dependsOn: [] },
      { id: "review", title: `${prefix} review feature`, roleId: "dev", dependsOn: ["build"] },
    ],
  };
}

test("conversation batches auto-execute independently with reused task ids, per-batch roles, isolated results, and stable progress across restart", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batch-auto-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread("Batch auto lead");
  await enableConversation(threadId);

  const firstPlan = plan("Batch one", "Developer One", "batch one build responsibility");
  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(firstPlan)}`, "batch-1");
  await waitTerminal(threadId, first.turn.id);
  const goal = await waitUntil(async () => (await listGoals(threadId))[0], "first conversation goal");
  expect(goal.plan).toMatchObject({ source: `turn:${first.turn.id}` });

  const batchOne = await waitProgress(goal.id,
    (progress) => progress.batches.length === 1 && progress.batches[0]!.reportStatus === "reported",
    "batch one automatic report");
  expect(batchOne.batches[0]).toMatchObject({
    batchSeq: 1,
    status: "completed",
    reportStatus: "reported",
    reportOutcome: "completed",
  });
  expect(batchOne.batches[0]).not.toHaveProperty("source");
  expect(batchOne.batches[0]!.tasks.map((task) => [task.id, task.status])).toEqual([
    ["build", "succeeded"],
    ["review", "succeeded"],
  ]);

  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Plan: turn:${first.turn.id}`)
    && event.text.includes("Outcome: completed")));
  await Bun.sleep(80);
  const afterFirstTexts = promptTexts(traceFile);
  const batchOneBuild = currentBody(afterFirstTexts.find((text) => text.includes("[Team task] build: Batch one build feature")), "[Team task] build: Batch one build feature");
  const batchOneReview = currentBody(afterFirstTexts.find((text) => text.includes("[Team task] review: Batch one review feature")), "[Team task] review: Batch one review feature");
  expect(batchOneBuild).toContain("Role: dev (Developer One)");
  expect(batchOneBuild).toContain("Responsibility: batch one build responsibility");
  expect(batchOneReview).toContain("Completed direct dependency summaries");
  expect(batchOneReview).toContain("task-result:build:Batch one build feature");

  const secondPlan = plan("Batch two", "Developer Two", "batch two build responsibility");
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(secondPlan)}`, "batch-2");
  await waitTerminal(threadId, second.turn.id);
  const both = await waitProgress(goal.id,
    (progress) => progress.batches.length === 2 && progress.batches.every((batch) => batch.reportStatus === "reported"),
    "both batches automatic reports");
  expect(both.batches.map((batch) => ({
    batchSeq: batch.batchSeq,
    status: batch.status,
    reportStatus: batch.reportStatus,
    reportOutcome: batch.reportOutcome,
  }))).toEqual([
    { batchSeq: 1, status: "completed", reportStatus: "reported", reportOutcome: "completed" },
    { batchSeq: 2, status: "completed", reportStatus: "reported", reportOutcome: "completed" },
  ]);
  expect(Object.keys(both).sort()).toEqual(["batches", "goalId"]);
  for (const batch of both.batches) {
    expect(batch).not.toHaveProperty("source");
    expect(batch).not.toHaveProperty("leadThreadId");
    expect(batch).not.toHaveProperty("goalKey");
  }
  expect(both).not.toHaveProperty("leadThreadId");
  expect(both).not.toHaveProperty("goalKey");
  const serializedProgress = JSON.stringify(both);
  expect(serializedProgress).not.toContain(`"source"`);
  expect(serializedProgress).not.toContain(`"leadThreadId"`);
  expect(serializedProgress).not.toContain(`"goalKey"`);
  const db = new Database(join(root, "xacpx.sqlite"));
  const threadIds = (db.query("SELECT id FROM threads").all() as Array<{ id: string }>).map((row) => row.id);
  const turnIds = (db.query("SELECT id FROM turns").all() as Array<{ id: string }>).map((row) => row.id);
  const requestIds = (db.query("SELECT request_id FROM turns WHERE request_id LIKE 'team-task:%' OR request_id LIKE 'team-report:%' ORDER BY request_id").all() as Array<{ request_id: string }>)
    .map((row) => row.request_id);
  db.close();
  const realThreadIds = new Set([
    threadId,
    ...threadIds,
    ...goal.roles.map((role) => role.executionThreadId).filter((value): value is string => Boolean(value)),
  ]);
  const realTurnIds = new Set([first.turn.id, second.turn.id, ...turnIds]);
  for (const id of realThreadIds) expect(serializedProgress).not.toContain(id);
  for (const id of realTurnIds) expect(serializedProgress).not.toContain(id);
  expect(both.batches[0]!.tasks.map((task) => [task.id, task.status])).toEqual([
    ["build", "succeeded"],
    ["review", "succeeded"],
  ]);
  expect(both.batches[1]!.tasks.map((task) => [task.id, task.status])).toEqual([
    ["build", "succeeded"],
    ["review", "succeeded"],
  ]);
  expect(both.batches[0]).toEqual(batchOne.batches[0]);

  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Plan: turn:${second.turn.id}`)
    && event.text.includes("Outcome: completed")));
  const allTexts = promptTexts(traceFile);
  const batchTwoBuild = currentBody(allTexts.find((text) => text.includes("[Team task] build: Batch two build feature")), "[Team task] build: Batch two build feature");
  const batchTwoReview = currentBody(allTexts.find((text) => text.includes("[Team task] review: Batch two review feature")), "[Team task] review: Batch two review feature");
  expect(batchTwoBuild).toContain("Role: dev (Developer Two)");
  expect(batchTwoBuild).toContain("Responsibility: batch two build responsibility");
  expect(batchTwoBuild).not.toContain("batch one build responsibility");
  expect(batchTwoReview).toContain("Completed direct dependency summaries");
  expect(batchTwoReview).toContain("task-result:build:Batch two build feature");
  expect(batchTwoReview).not.toContain("Batch one build feature");
  expect(batchTwoReview).not.toContain("task-result:build:Batch one build feature");
  expect(batchTwoReview).not.toContain("batch one build responsibility");
  expect(batchOneBuild).not.toContain("Batch two");

  const reportTexts = allTexts.filter((text) => text.includes("[Team result]"));
  const reportOne = currentReportBody(reportTexts.find((text) => text.includes(`Plan: turn:${first.turn.id}`)));
  const reportTwo = currentReportBody(reportTexts.find((text) => text.includes(`Plan: turn:${second.turn.id}`)));
  expect(reportOne).toContain("task-result:build:Batch one build feature");
  expect(reportOne).toContain("[dev/Developer One]");
  expect(reportOne).not.toContain("Batch two build feature");
  expect(reportTwo).toContain("task-result:build:Batch two build feature");
  expect(reportTwo).toContain("[dev/Developer Two]");
  expect(reportTwo).not.toContain("Batch one build feature");
  expect(reportTwo).not.toContain("[dev/Developer One]");

  expect(requestIds).toEqual([
    `team-report:${goal.id}:turn:${first.turn.id}`,
    `team-report:${goal.id}:turn:${second.turn.id}`,
    `team-task:${goal.id}:turn:${first.turn.id}:build`,
    `team-task:${goal.id}:turn:${first.turn.id}:review`,
    `team-task:${goal.id}:turn:${second.turn.id}:build`,
    `team-task:${goal.id}:turn:${second.turn.id}:review`,
  ].sort());

  await kernel.stop();
  kernel = undefined;
  kernel = await bootAt(root, traceFile);
  const afterRestart = await progressOf(goal.id);
  expect(afterRestart).toEqual(both);
  const restartedJson = JSON.stringify(afterRestart);
  for (const id of realThreadIds) expect(restartedJson).not.toContain(id);
  for (const id of realTurnIds) expect(restartedJson).not.toContain(id);
  expect((await listGoals(threadId))[0]?.id).toBe(goal.id);
}, 30_000);

test("automatic batch execution revalidates target permission before dispatch and reports failure once with no prompt", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batch-gate-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread("Batch gate lead");
  const roles = [{ key: "dev", title: "Developer", responsibility: "implement carefully" }];
  const ensured = await rpc<{ goal: TeamGoal }>("plugin.team.goal.ensure", {
    leadThreadId: threadId,
    goalKey: `conversation:${threadId}`,
    title: "Batch gate lead",
    roles,
  });
  const internalThreadId = ensured.goal.roles[0]!.executionThreadId!;
  const internal = await rpc<{ thread: { revision: number } }>("threads.get", { threadId: internalThreadId });
  await rpc("threads.update", {
    threadId: internalThreadId,
    expectedRevision: internal.thread.revision,
    settings: { permissionMode: "plan" },
  });
  await enableConversation(threadId);
  const planInput = {
    roles: [{ id: "dev", title: "Developer", responsibility: "implement carefully" }],
    assignments: [{ id: "blocked-task", title: "Restricted execution task", roleId: "dev", dependsOn: [] }],
  };
  const turn = await sendTurn(threadId, `team-plan:${JSON.stringify(planInput)}`, "gate-batch-1");
  await waitTerminal(threadId, turn.turn.id);
  const progress = await waitProgress(ensured.goal.id,
    (value) => value.batches.length === 1 && value.batches[0]!.reportStatus === "reported",
    "restricted batch report");
  expect(progress.batches[0]).toMatchObject({
    batchSeq: 1,
    status: "failed",
    reportStatus: "reported",
    reportOutcome: "failed",
  });
  expect(progress.batches[0]).not.toHaveProperty("source");
  expect(progress.batches[0]!.tasks).toMatchObject([{
    id: "blocked-task",
    status: "failed",
  }]);
  expect(progress.batches[0]!.tasks[0]!.error).toContain("permission-not-unrestricted");
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Plan: turn:${turn.turn.id}`)));
  const texts = promptTexts(traceFile);
  expect(texts.filter((text) => text.includes("[Team task] blocked-task"))).toEqual([]);
  const reportPrompt = currentReportBody(texts.find((text) => text.includes(`Plan: turn:${turn.turn.id}`)));
  expect(reportPrompt).toContain("Outcome: failed");
  expect(reportPrompt).toContain("permission-not-unrestricted");
}, 30_000);

test("tightening project access after batch one prevents batch two from running and keeps earlier progress intact", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batch-project-gate-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread("Batch project gate lead");
  await enableConversation(threadId);

  const firstPlan = plan("Allowed batch", "Developer", "implement");
  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(firstPlan)}`, "project-gate-1");
  await waitTerminal(threadId, first.turn.id);
  const goal = await waitUntil(async () => (await listGoals(threadId))[0], "project gate goal");
  const completed = await waitProgress(goal.id,
    (value) => value.batches.length === 1 && value.batches[0]!.reportStatus === "reported",
    "first batch completed");
  await Bun.sleep(80);

  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [goal.executionWorkspaceId]);
  db.close();

  const secondPlan = plan("Blocked batch", "Developer", "implement");
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(secondPlan)}`, "project-gate-2");
  await waitTerminal(threadId, second.turn.id);
  await Bun.sleep(120);
  const after = await progressOf(goal.id);
  expect(after).toEqual(completed);
  expect(after.batches).toHaveLength(1);
  const texts = promptTexts(traceFile);
  expect(texts.filter((text) => text.includes("[Team task] build: Blocked batch build feature"))).toEqual([]);
  expect(await listGoals(threadId)).toHaveLength(1);
}, 30_000);

test("read-only progress summaries are bounded, redact credential-like text, and omit internal execution fields", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batch-progress-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread("Progress summary lead");
  await enableConversation(threadId);
  const secretPlan = {
    roles: [{ id: "dev", title: "Developer", responsibility: "handle output" }],
    assignments: [{ id: "leak", title: "Credential check [emit-credential]", roleId: "dev", dependsOn: [] }],
  };
  const turn = await sendTurn(threadId, `team-plan:${JSON.stringify(secretPlan)}`, "progress-secret-1");
  await waitTerminal(threadId, turn.turn.id);
  const goal = await waitUntil(async () => (await listGoals(threadId))[0], "progress goal");
  const progress = await waitProgress(goal.id,
    (value) => value.batches.length === 1 && value.batches[0]!.reportStatus === "reported",
    "redacted progress report");
  const task = progress.batches[0]!.tasks[0]!;
  expect(task.status).toBe("succeeded");
  expect(task.resultSummary).toContain("[redacted]");
  expect(task.resultSummary).toContain("\u2026");
  expect(task.resultSummary!.length).toBeLessThanOrEqual(400);
  expect(Object.keys(progress).sort()).toEqual(["batches", "goalId"]);
  expect(progress).not.toHaveProperty("leadThreadId");
  expect(progress).not.toHaveProperty("goalKey");
  expect(progress.batches[0]).not.toHaveProperty("source");
  const serialized = JSON.stringify(progress);
  expect(serialized).not.toContain(turn.turn.id);
  expect(serialized).not.toContain(threadId);
  const internalThreadId = goal.roles[0]?.executionThreadId;
  if (internalThreadId) expect(serialized).not.toContain(internalThreadId);
  expect(serialized).not.toContain("test-credential-abc123");
  expect(serialized).not.toContain("sk-testsecret123456");
  expect(serialized).not.toContain("targetThreadId");
  expect(serialized).not.toContain("targetMemberId");
  expect(serialized).not.toContain("turnId");
  expect(serialized).not.toContain("workItemId");
  expect(serialized).not.toContain("requestId");
  expect(await progressOf(goal.id)).toEqual(progress);
}, 30_000);

test("team task and report settlements carry batch notification metadata while normal turns stay unmarked", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-batch-notify-meta-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread("Notify metadata lead");
  await enableConversation(threadId);
  const normal = await sendTurn(threadId, "plain normal chat", "notify-normal");
  await waitTerminal(threadId, normal.turn.id);

  const submitted = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("Notify batch", "Developer", "implement"))}`, "notify-plan-1");
  await waitTerminal(threadId, submitted.turn.id);
  const goal = await waitUntil(async () => (await listGoals(threadId))[0], "notify metadata goal");
  await waitProgress(goal.id,
    (progress) => progress.batches.length === 1 && progress.batches[0]!.reportStatus === "reported",
    "notify metadata report");

  type Row = { thread_id: string; turn_id: string; usage: string; payload_json: string; request_id: string };
  const db = new Database(join(root, "xacpx.sqlite"));
  const rows = await waitUntil(() => {
    const all = db.query(`SELECT e.thread_id, e.turn_id, th.usage, e.payload_json, t.request_id
      FROM events e JOIN threads th ON th.id = e.thread_id JOIN turns t ON t.id = e.turn_id
      WHERE e.kind = 'turn.settled' ORDER BY e.id`).all() as Row[];
    const reportTurn = all.find((row) => row.request_id.startsWith("team-report:"));
    return reportTurn ? all : undefined;
  }, "report settlement event");
  db.close();

  const parsed = rows.map((row) => ({ ...row, payload: JSON.parse(row.payload_json) as Record<string, unknown> }));
  const normalSettled = parsed.find((row) => row.request_id === "notify-normal");
  expect(normalSettled).toBeDefined();
  expect((normalSettled!.payload.metadata as { team?: unknown } | undefined)?.team).toBeUndefined();
  expect(normalSettled!.payload.threadInternal).toBeUndefined();

  const taskSettled = parsed.filter((row) => row.request_id.startsWith("team-task:"));
  expect(taskSettled).toHaveLength(2);
  for (const row of taskSettled) {
    expect(row.usage).toBe("team-internal");
    expect(row.payload.threadInternal).toBe(true);
    expect(row.payload).toMatchObject({
      turnTerminal: true,
      metadata: {
        team: {
          kind: "task",
          goalId: goal.id,
          batchSeq: 1,
          leadThreadId: threadId,
        },
      },
    });
    expect((row.payload.metadata as { team: Record<string, unknown> }).team).not.toHaveProperty("title");
    expect((row.payload.metadata as { team: Record<string, unknown> }).team).not.toHaveProperty("outcome");
  }

  const reportSettled = parsed.find((row) => row.request_id.startsWith("team-report:"));
  expect(reportSettled).toBeDefined();
  expect(reportSettled!.usage).toBe("chat");
  expect(reportSettled!.payload).toMatchObject({
    turnTerminal: true,
    metadata: {
      team: {
        kind: "report",
        goalId: goal.id,
        batchSeq: 1,
        leadThreadId: threadId,
        title: "Notify metadata lead",
        outcome: "completed",
        taskCount: 2,
        succeeded: 2,
        failed: 0,
        blocked: 0,
      },
    },
  });
}, 30_000);

test("hidden team-internal threads stay out of normal lists and legacy settlements carry the host internal marker", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-internal-marker-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const threadId = await createThread("Internal marker lead");
  await enableConversation(threadId);
  const submitted = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("Hidden internal", "Developer", "implement"))}`, "internal-marker-plan");
  await waitTerminal(threadId, submitted.turn.id);
  const goal = await waitUntil(async () => (await listGoals(threadId))[0], "internal marker goal");
  await waitProgress(goal.id,
    (progress) => progress.batches.length === 1 && progress.batches[0]!.reportStatus === "reported",
    "internal marker report");
  const internalThreadId = goal.roles[0]?.executionThreadId;
  expect(internalThreadId).toBeTruthy();

  const normalList = await rpc<{ items: Array<{ id: string; usage?: string }> }>("threads.list", { limit: 100 });
  expect(normalList.items.some((thread) => thread.id === internalThreadId)).toBe(false);
  expect(normalList.items.every((thread) => thread.usage !== "team-internal")).toBe(true);

  const legacy = await rpc<{ turn: { id: string } }>("turns.send", {
    threadId: internalThreadId,
    text: "legacy plain internal turn",
    requestId: "internal-legacy-plain",
    target: { agent: "mock" },
  });
  await waitTerminal(internalThreadId!, legacy.turn.id);
  type Row = { payload_json: string; usage: string };
  const db = new Database(join(root, "xacpx.sqlite"));
  const row = await waitUntil(() => {
    const found = db.query(`SELECT e.payload_json, th.usage FROM events e JOIN threads th ON th.id = e.thread_id
      WHERE e.thread_id = ? AND e.turn_id = ? AND e.kind = 'turn.settled' ORDER BY e.seq DESC LIMIT 1`)
      .get(internalThreadId, legacy.turn.id) as Row | undefined;
    return found ? found : undefined;
  }, "legacy internal settlement");
  db.close();
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  expect(row.usage).toBe("team-internal");
  expect((payload.metadata as { team?: unknown } | undefined)?.team).toBeUndefined();
  expect(payload.threadInternal).toBe(true);
  expect(payload.turnTerminal).toBe(true);
}, 30_000);
