import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const INSTANCE = "local-team-flows";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-agent.mjs");

interface FlowRole {
  key: string;
  title: string;
  responsibility: string;
}

interface FlowTask {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
}

interface Flow {
  flowId: string;
  instanceId: string;
  name: string;
  description: string;
  executionWorkspaceId: string | null;
  roles: FlowRole[];
  tasks: FlowTask[];
  version: number;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  lastGoalId: string | null;
  lastBatchSeq: number | null;
}

interface FlowSummary {
  flowId: string;
  name: string;
  description: string;
  roleCount: number;
  taskCount: number;
  version: number;
  updatedAt: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
}

interface FlowRunResult {
  flowId: string;
  goalId: string;
  batchSeq: number;
  started: true;
}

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

type TraceEvent = { event: string; text?: string };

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

function currentBody(text: string | undefined, marker: string): string {
  if (!text) return "";
  return text.slice(text.lastIndexOf(marker));
}

function currentReportBody(text: string | undefined): string {
  if (!text) return "";
  return text.slice(text.lastIndexOf("[Team result]"));
}

async function waitTrace(traceFile: string, predicate: (events: TraceEvent[]) => boolean): Promise<TraceEvent[]> {
  for (let attempt = 0; attempt < 3000; attempt += 1) {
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

async function waitUntil<T>(read: () => Promise<T | undefined | false> | T | undefined | false, label: string, attempts = 3000): Promise<T> {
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

async function setPermission(threadId: string, permissionMode: string): Promise<void> {
  const current = await rpc<{ thread: { revision: number } }>("threads.get", { threadId });
  await rpc("threads.update", {
    threadId,
    expectedRevision: current.thread.revision,
    settings: { permissionMode },
  });
}

async function enableConversation(threadId: string, warmupId: string): Promise<void> {
  const warmup = await sendTurn(threadId, "warm up the conversation", warmupId);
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

async function saveFlow(input: Record<string, unknown>): Promise<Flow> {
  const result = await rpc<{ flow: Flow }>("plugin.team.flow.save", input);
  return result.flow;
}

async function listFlows(): Promise<FlowSummary[]> {
  return (await rpc<{ flows: FlowSummary[] }>("plugin.team.flow.list", {})).flows;
}

async function getFlow(flowId: string): Promise<Flow> {
  return (await rpc<{ flow: Flow }>("plugin.team.flow.get", { flowId })).flow;
}

async function runFlow(input: Record<string, unknown>): Promise<FlowRunResult> {
  return await rpc<FlowRunResult>("plugin.team.flow.run", input);
}

async function createPublicWorkspace(name: string): Promise<string> {
  const cwd = join(root, name);
  mkdirSync(cwd, { recursive: true });
  const created = await rpc<{ workspace: { id: string } }>("workspaces.mutate", {
    action: "create", name, cwd,
  });
  return created.workspace.id;
}

function dbRows<T>(sql: string, params: Array<string | number | null> = []): T[] {
  const db = new Database(join(root, "xacpx.sqlite"));
  try {
    return db.query(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

function execSql(sql: string, params: Array<string | number | null> = []): void {
  const db = new Database(join(root, "xacpx.sqlite"));
  try {
    db.run(sql, params);
  } finally {
    db.close();
  }
}

function findFile(dir: string, name: string): string | undefined {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const target = join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(target, name);
      if (found) return found;
    } else if (entry.name === name) {
      return target;
    }
  }
  return undefined;
}

function writeCounts(): Record<string, number> {
  const core = new Database(join(root, "xacpx.sqlite"));
  const counts: Record<string, number> = {};
  try {
    for (const table of ["threads", "members", "turns"]) {
      const row = core.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
      counts[table] = row.count;
    }
  } finally {
    core.close();
  }
  const teamPath = findFile(root, "team.sqlite");
  if (!teamPath) throw new Error("team.sqlite was not found");
  const team = new Database(teamPath);
  try {
    for (const table of [
      "team_goals", "team_roles", "team_plans", "team_plan_tasks", "team_plan_batches",
      "team_task_runs", "team_goal_reports", "team_flows", "team_flow_runs",
    ]) {
      const row = team.query(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
      counts[table] = row.count;
    }
  } finally {
    team.close();
  }
  return counts;
}

function promptEvents(traceFile: string): TraceEvent[] {
  return readTrace(traceFile).filter((event) => event.event === "prompt" && typeof event.text === "string");
}

function latestTaskPromptBody(traceFile: string, taskId: string): string | undefined {
  const events = promptEvents(traceFile);
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const text = events[index]!.text!;
    const start = text.lastIndexOf("[Team task] ");
    if (start < 0) continue;
    const match = /^\[Team task\]\s+([A-Za-z0-9][A-Za-z0-9._-]*):/.exec(text.slice(start));
    if (match?.[1] !== taskId) continue;
    return currentBody(text, `[Team task] ${taskId}:`);
  }
  return undefined;
}

const seedPlan = {
  roles: [
    { id: "research", title: "Researcher", responsibility: "gather upstream context" },
    { id: "build", title: "Builder", responsibility: "implement the requested change" },
    { id: "review", title: "Reviewer", responsibility: "verify the implemented change" },
  ],
  assignments: [
    { id: "research", title: "Research input", roleId: "research", dependsOn: [] },
    { id: "build", title: "Build output", roleId: "build", dependsOn: ["research"] },
    { id: "review", title: "Review output", roleId: "review", dependsOn: ["build"] },
  ],
};

test("saved flow snapshots a completed DAG, survives restart, and runs in the same or a new session with dependency context and safe progress", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-dag-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const leadThread = await createThread("Flow DAG Lead");
  await enableConversation(leadThread, "flow-dag-warm");

  const seedTurn = await sendTurn(leadThread, `team-plan:${JSON.stringify(seedPlan)}`, "flow-dag-seed");
  await waitTerminal(leadThread, seedTurn.turn.id);
  const goal = await waitUntil(async () => (await listGoals(leadThread))[0], "seed conversation goal");
  await waitProgress(goal.id, (progress) => progress.batches.length === 1 && progress.batches[0]!.reportStatus === "reported", "seed plan report");
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Plan: turn:${seedTurn.turn.id}`)
    && event.text.includes("Outcome: completed")));
  await Bun.sleep(80);

  const flow = await saveFlow({ name: "Release pipeline", description: "Reusable three-step pipeline", fromGoalId: goal.id });
  expect(flow.flowId).toMatch(/^tflow_[a-z0-9]+$/);
  expect(flow.name).toBe("Release pipeline");
  expect(flow.description).toBe("Reusable three-step pipeline");
  expect(flow.executionWorkspaceId).toBe(goal.executionWorkspaceId);
  expect(flow.roles).toEqual(seedPlan.roles.map((role) => ({ key: role.id, title: role.title, responsibility: role.responsibility })));
  expect(flow.tasks).toEqual(seedPlan.assignments.map((task) => ({
    id: task.id, title: task.title, roleId: task.roleId, dependsOn: task.dependsOn,
  })));
  expect(flow.version).toBe(1);
  expect(flow.lastRunAt).toBeNull();
  expect(flow.lastGoalId).toBeNull();
  expect(flow.lastBatchSeq).toBeNull();
  const flowJson = JSON.stringify(flow);
  expect(flowJson).not.toContain(leadThread);
  expect(flowJson).not.toContain(seedTurn.turn.id);
  expect(flowJson).not.toContain(`turn:${seedTurn.turn.id}`);
  for (const role of goal.roles) {
    if (role.executionThreadId) expect(flowJson).not.toContain(role.executionThreadId);
    if (role.memberId) expect(flowJson).not.toContain(role.memberId);
  }

  const listed = await listFlows();
  expect(listed).toEqual([{
    flowId: flow.flowId,
    name: "Release pipeline",
    description: "Reusable three-step pipeline",
    roleCount: 3,
    taskCount: 3,
    version: 1,
    updatedAt: flow.updatedAt,
    lastRunAt: null,
    lastRunStatus: null,
  }]);
  const listedJson = JSON.stringify(listed);
  expect(listedJson).not.toContain(goal.id);
  expect(listedJson).not.toContain(leadThread);
  expect(listedJson).not.toContain(seedTurn.turn.id);
  for (const role of goal.roles) {
    if (role.executionThreadId) expect(listedJson).not.toContain(role.executionThreadId);
    if (role.memberId) expect(listedJson).not.toContain(role.memberId);
  }

  await kernel.stop();
  kernel = undefined;
  kernel = await bootAt(root, traceFile);
  expect(await getFlow(flow.flowId)).toEqual(flow);

  const sameBaseline = promptEvents(traceFile).length;
  const sameRun = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "flow-same-request" });
  expect(sameRun).toEqual({ flowId: flow.flowId, goalId: goal.id, batchSeq: 2, started: true });
  const sameProgress = await waitProgress(goal.id,
    (progress) => progress.batches.length === 2 && progress.batches[1]!.reportStatus === "reported",
    "same-session flow report");
  expect(sameProgress.batches[1]).toMatchObject({
    batchSeq: 2,
    status: "completed",
    reportStatus: "reported",
    reportOutcome: "completed",
  });
  expect(sameProgress.batches[1]!.tasks.map((task) => [task.id, task.status])).toEqual([
    ["research", "succeeded"],
    ["build", "succeeded"],
    ["review", "succeeded"],
  ]);
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Plan: flow:${flow.flowId}:`)
    && event.text.includes("Outcome: completed")));

  const samePrompts = promptEvents(traceFile).slice(sameBaseline);
  const sameTaskEvents = samePrompts.filter((event) => {
    const text = event.text!;
    const start = text.lastIndexOf("[Team task] ");
    return start >= 0 && /^\[Team task\]\s+(research|build|review):/.test(text.slice(start));
  });
  const sameOrder = sameTaskEvents.map((event) => /^\[Team task\]\s+([A-Za-z0-9][A-Za-z0-9._-]*):/.exec(event.text!.slice(event.text!.lastIndexOf("[Team task] ")))?.[1]);
  expect(sameOrder).toEqual(["research", "build", "review"]);
  const sameBuild = currentBody(sameTaskEvents.find((event) => event.text!.slice(event.text!.lastIndexOf("[Team task] ")).startsWith("[Team task] build:"))?.text, "[Team task] build:");
  const sameReview = currentBody(sameTaskEvents.find((event) => event.text!.slice(event.text!.lastIndexOf("[Team task] ")).startsWith("[Team task] review:"))?.text, "[Team task] review:");
  const sameResearch = currentBody(sameTaskEvents.find((event) => event.text!.slice(event.text!.lastIndexOf("[Team task] ")).startsWith("[Team task] research:"))?.text, "[Team task] research:");
  expect(sameBuild).toContain("Completed direct dependency summaries");
  expect(sameBuild).toContain("task-result:research:Research input");
  expect(sameReview).toContain("task-result:build:Build output");
  expect(sameResearch).not.toContain("task-result:build:Build output");
  const sameReport = currentReportBody(samePrompts.find((event) => event.text!.includes("[Team result]") && event.text!.includes(`Plan: flow:${flow.flowId}:`))?.text);
  expect(sameReport).toContain("Outcome: completed");
  expect(sameReport).toContain("task-result:research:Research input");
  expect(sameReport).toContain("task-result:build:Build output");
  expect(sameReport).toContain("task-result:review:Review output");
  expect(sameReport).toContain("[research/Researcher]");
  expect(sameReport).toContain("[build/Builder]");
  expect(sameReport).toContain("[review/Reviewer]");
  const sameReportTurn = dbRows<{ thread_id: string }>(
    "SELECT thread_id FROM turns WHERE request_id LIKE ?",
    [`team-report:${goal.id}:flow:${flow.flowId}:%`],
  );
  expect(sameReportTurn.map((row) => row.thread_id)).toEqual([leadThread]);

  const newThread = await createThread("Flow DAG New Lead");
  const newBaseline = promptEvents(traceFile).length;
  const newRun = await runFlow({ flowId: flow.flowId, leadThreadId: newThread, requestId: "flow-new-request" });
  expect(newRun).toMatchObject({ flowId: flow.flowId, batchSeq: 1, started: true });
  expect(newRun.goalId).not.toBe(goal.id);
  const newProgress = await waitProgress(newRun.goalId,
    (progress) => progress.batches.length === 1 && progress.batches[0]!.reportStatus === "reported",
    "new-session flow report");
  expect(newProgress.batches[0]).toMatchObject({
    batchSeq: 1,
    status: "completed",
    reportStatus: "reported",
    reportOutcome: "completed",
  });
  expect(newProgress.batches[0]!.tasks.map((task) => [task.id, task.status])).toEqual([
    ["research", "succeeded"],
    ["build", "succeeded"],
    ["review", "succeeded"],
  ]);
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Plan: flow:${flow.flowId}:`)
    && event.text.includes(`Goal: ${newRun.goalId}`)));
  const newPrompts = promptEvents(traceFile).slice(newBaseline);
  const newTaskEvents = newPrompts.filter((event) => {
    const start = event.text!.lastIndexOf("[Team task] ");
    return start >= 0 && /^\[Team task\]\s+(research|build|review):/.test(event.text!.slice(start));
  });
  expect(newTaskEvents.map((event) => /^\[Team task\]\s+([A-Za-z0-9][A-Za-z0-9._-]*):/.exec(event.text!.slice(event.text!.lastIndexOf("[Team task] ")))?.[1]))
    .toEqual(["research", "build", "review"]);
  const newBuild = currentBody(newTaskEvents.find((event) => event.text!.slice(event.text!.lastIndexOf("[Team task] ")).startsWith("[Team task] build:"))?.text, "[Team task] build:");
  const newReview = currentBody(newTaskEvents.find((event) => event.text!.slice(event.text!.lastIndexOf("[Team task] ")).startsWith("[Team task] review:"))?.text, "[Team task] review:");
  expect(newBuild).toContain("task-result:research:Research input");
  expect(newReview).toContain("task-result:build:Build output");
  const newReport = currentReportBody(newPrompts.find((event) => event.text!.includes("[Team result]") && event.text!.includes(`Goal: ${newRun.goalId}`))?.text);
  expect(newReport).toContain("Outcome: completed");
  expect(newReport).toContain("task-result:research:Research input");
  expect(newReport).toContain("task-result:build:Build output");
  expect(newReport).toContain("task-result:review:Review output");
  const newReportTurn = dbRows<{ thread_id: string }>(
    "SELECT thread_id FROM turns WHERE request_id LIKE ?",
    [`team-report:${newRun.goalId}:flow:${flow.flowId}:%`],
  );
  expect(newReportTurn.map((row) => row.thread_id)).toEqual([newThread]);

  const afterRuns = await getFlow(flow.flowId);
  expect(afterRuns.lastGoalId).toBe(newRun.goalId);
  expect(afterRuns.lastBatchSeq).toBe(1);
  expect(afterRuns.lastRunAt).not.toBeNull();
  expect(afterRuns.version).toBe(1);
  expect(afterRuns.roles).toEqual(flow.roles);
  expect(afterRuns.tasks).toEqual(flow.tasks);
  const nextListed = await listFlows();
  expect(nextListed).toHaveLength(1);
  expect(nextListed[0]).toMatchObject({ flowId: flow.flowId, lastRunStatus: "completed", lastRunAt: afterRuns.lastRunAt });
  const nextListedJson = JSON.stringify(nextListed);
  expect(nextListedJson).not.toContain(goal.id);
  expect(nextListedJson).not.toContain(newRun.goalId);
  expect(nextListedJson).not.toContain(leadThread);
  expect(nextListedJson).not.toContain(newThread);
  expect(nextListedJson).not.toContain(seedTurn.turn.id);

  const threadIds = new Set<string>([
    leadThread,
    newThread,
    ...goal.roles.map((role) => role.executionThreadId).filter((value): value is string => Boolean(value)),
    ...dbRows<{ id: string }>("SELECT id FROM threads").map((row) => row.id),
  ]);
  const turnIds = new Set<string>([
    seedTurn.turn.id,
    ...dbRows<{ id: string }>("SELECT id FROM turns").map((row) => row.id),
  ]);
  const memberIds = new Set<string>(dbRows<{ id: string }>("SELECT id FROM members").map((row) => row.id));
  const progressSecrets = [flow.flowId, "flow:", "team-task:", "team-report:", leadThread, newThread];
  for (const progress of [sameProgress, newProgress]) {
    expect(Object.keys(progress).sort()).toEqual(["batches", "goalId"]);
    expect(progress).not.toHaveProperty("leadThreadId");
    expect(progress).not.toHaveProperty("goalKey");
    for (const batch of progress.batches) {
      expect(batch).not.toHaveProperty("source");
      expect(batch).not.toHaveProperty("leadThreadId");
      expect(batch).not.toHaveProperty("goalKey");
    }
    const serialized = JSON.stringify(progress);
    for (const id of threadIds) expect(serialized).not.toContain(id);
    for (const id of turnIds) expect(serialized).not.toContain(id);
    for (const id of memberIds) expect(serialized).not.toContain(id);
    for (const secret of progressSecrets) expect(serialized).not.toContain(secret);
  }

  const explicitBatch = await saveFlow({
    name: "Snapshot batch one",
    description: "Explicit earlier batch snapshot",
    fromGoalId: goal.id,
    batchSeq: 1,
  });
  expect(explicitBatch.flowId).not.toBe(flow.flowId);
  expect(explicitBatch.tasks).toEqual(flow.tasks);
  expect(explicitBatch.roles).toEqual(flow.roles);
  expect(explicitBatch.version).toBe(1);
}, 60_000);

test("flow runs are idempotent per requestId and reject conflicting parameter reuse without redispatch", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-idem-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const leadThread = await createThread("Flow Idempotent Lead");
  const otherThread = await createThread("Flow Idempotent Other Lead");
  const flow = await saveFlow({
    name: "Idempotent pipeline",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Do the work", roleId: "dev", dependsOn: [] }],
  });
  const baseline = promptEvents(traceFile).length;
  const first = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "idem-request-1" });
  expect(first).toEqual({ flowId: flow.flowId, goalId: first.goalId, batchSeq: 1, started: true });
  await waitProgress(first.goalId, (progress) => progress.batches.length === 1 && progress.batches[0]!.reportStatus === "reported", "first idempotent run report");
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "prompt"
    && typeof event.text === "string"
    && event.text.includes("[Team result]")
    && event.text.includes(`Goal: ${first.goalId}`)));
  await Bun.sleep(80);
  const countsAfterFirst = writeCounts();
  const promptsAfterFirst = promptEvents(traceFile).length;

  const replay = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "idem-request-1" });
  expect(replay).toEqual(first);
  await Bun.sleep(120);
  expect(writeCounts()).toEqual(countsAfterFirst);
  expect(promptEvents(traceFile).length).toBe(promptsAfterFirst);
  const replayProgress = await progressOf(first.goalId);
  expect(replayProgress.batches).toHaveLength(1);

  await expect(runFlow({
    flowId: flow.flowId, leadThreadId: leadThread, requestId: "idem-request-1", workspaceId: "different-workspace",
  })).rejects.toMatchObject({ code: "flow-run-conflict" });
  await expect(runFlow({
    flowId: flow.flowId, leadThreadId: otherThread, requestId: "idem-request-1",
  })).rejects.toMatchObject({ code: "flow-run-conflict" });
  expect(writeCounts()).toEqual(countsAfterFirst);
  expect(promptEvents(traceFile).length).toBe(promptsAfterFirst);
  expect(await progressOf(first.goalId)).toEqual(replayProgress);
  expect(await listGoals(otherThread)).toEqual([]);
  expect(promptEvents(traceFile).length).toBeGreaterThanOrEqual(baseline);

  await kernel.stop();
  kernel = undefined;
  kernel = await bootAt(root, traceFile);
  const replayAfterRestart = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "idem-request-1" });
  expect(replayAfterRestart).toEqual(first);
  await Bun.sleep(120);
  expect(writeCounts()).toEqual(countsAfterFirst);
  expect(promptEvents(traceFile).length).toBe(promptsAfterFirst);
  expect(await progressOf(first.goalId)).toEqual(replayProgress);
}, 40_000);

test("flow save and run fail closed with zero writes for unsafe permissions, missing or duplicate leads, private projects, cross-instance calls, and cyclic DAGs", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-gates-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const flow = await saveFlow({
    name: "Guarded flow",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement safely" }],
    tasks: [{ id: "work", title: "Do guarded work", roleId: "dev", dependsOn: [] }],
  });

  const assertRejectedNoWrites = async (fn: () => Promise<unknown>, label: string, expectedCode?: string): Promise<void> => {
    const beforeCounts = writeCounts();
    const beforePrompts = promptEvents(traceFile).length;
    const beforeFlow = await getFlow(flow.flowId);
    let caught: unknown;
    try {
      await fn();
    } catch (error) {
      caught = error;
    }
    expect(caught, label).toBeDefined();
    if (expectedCode) expect((caught as { code?: string }).code, label).toBe(expectedCode);
    await Bun.sleep(100);
    expect(writeCounts(), label).toEqual(beforeCounts);
    expect(promptEvents(traceFile).length, label).toBe(beforePrompts);
    expect(await getFlow(flow.flowId), label).toEqual(beforeFlow);
  };

  const restrictedLead = await createThread("Restricted flow lead");
  await setPermission(restrictedLead, "plan");
  await assertRejectedNoWrites(
    () => runFlow({ flowId: flow.flowId, leadThreadId: restrictedLead, requestId: "gate-permission" }),
    "restricted permission gate",
    "permission-not-unrestricted",
  );
  expect(await listGoals(restrictedLead)).toEqual([]);

  const missingLeadThread = await createThread("Missing lead gate");
  const missingParticipants = await rpc<{ members: Array<{ id: string; role: string }> }>("participants.list", { threadId: missingLeadThread });
  const missingLead = missingParticipants.members.find((member) => member.role === "lead")!;
  await rpc("participants.mutate", { threadId: missingLeadThread, action: "update", participantId: missingLead.id, enabled: false });
  await assertRejectedNoWrites(
    () => runFlow({ flowId: flow.flowId, leadThreadId: missingLeadThread, requestId: "gate-missing-lead" }),
    "missing lead gate",
  );
  expect(await listGoals(missingLeadThread)).toEqual([]);

  const duplicateLeadThread = await createThread("Duplicate lead gate");
  await rpc("participants.mutate", { threadId: duplicateLeadThread, action: "add", botId: "second-lead-bot", role: "lead" });
  await assertRejectedNoWrites(
    () => runFlow({ flowId: flow.flowId, leadThreadId: duplicateLeadThread, requestId: "gate-duplicate-lead" }),
    "duplicate lead gate",
  );
  expect(await listGoals(duplicateLeadThread)).toEqual([]);

  const privateProjectId = await createPublicWorkspace("private-flow-project");
  execSql("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [privateProjectId]);
  const beforePrivateSave = writeCounts();
  await expect(saveFlow({
    name: "Private snapshot",
    workspaceId: privateProjectId,
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Do work", roleId: "dev", dependsOn: [] }],
  })).rejects.toBeDefined();
  expect(writeCounts()).toEqual(beforePrivateSave);
  expect(await listFlows()).toHaveLength(1);

  const explicitWorkspaceThread = await createThread("Explicit private workspace gate");
  await assertRejectedNoWrites(
    () => runFlow({ flowId: flow.flowId, leadThreadId: explicitWorkspaceThread, workspaceId: privateProjectId, requestId: "gate-explicit-private" }),
    "explicit private workspace gate",
  );

  const publicProjectId = await createPublicWorkspace("stale-flow-project");
  const staleFlow = await saveFlow({
    name: "Stale workspace flow",
    workspaceId: publicProjectId,
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Do work", roleId: "dev", dependsOn: [] }],
  });
  execSql("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [publicProjectId]);
  const staleLead = await createThread("Stale workspace gate");
  const beforeStaleCounts = writeCounts();
  const beforeStalePrompts = promptEvents(traceFile).length;
  await expect(runFlow({ flowId: staleFlow.flowId, leadThreadId: staleLead, requestId: "gate-stale-workspace" })).rejects.toBeDefined();
  await Bun.sleep(100);
  expect(writeCounts()).toEqual(beforeStaleCounts);
  expect(promptEvents(traceFile).length).toBe(beforeStalePrompts);
  expect(await listGoals(staleLead)).toEqual([]);
  expect((await getFlow(staleFlow.flowId)).lastRunAt).toBeNull();

  const crossThread = await createThread("Cross instance gate");
  const beforeCrossCounts = writeCounts();
  const beforeCrossPrompts = promptEvents(traceFile).length;
  await expect(kernel.rpc.dispatch("plugin.team.flow.list", { instanceId: "remote-instance" })).rejects.toMatchObject({ code: "instance-mismatch" });
  await expect(kernel.rpc.dispatch("plugin.team.flow.run", {
    instanceId: "remote-instance", flowId: flow.flowId, leadThreadId: crossThread, requestId: "gate-cross-instance",
  })).rejects.toMatchObject({ code: "instance-mismatch" });
  await expect(kernel.rpc.dispatch("plugin.team.flow.save", {
    instanceId: "remote-instance",
    name: "Remote flow",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Do work", roleId: "dev", dependsOn: [] }],
  })).rejects.toMatchObject({ code: "instance-mismatch" });
  await Bun.sleep(80);
  expect(writeCounts()).toEqual(beforeCrossCounts);
  expect(promptEvents(traceFile).length).toBe(beforeCrossPrompts);
  expect(await listGoals(crossThread)).toEqual([]);

  const conflictProjectA = await createPublicWorkspace("flow-conflict-a");
  const conflictProjectB = await createPublicWorkspace("flow-conflict-b");
  const conflictLead = await createThread("Goal project conflict gate");
  await rpc("plugin.team.goal.ensure", {
    leadThreadId: conflictLead,
    goalKey: `conversation:${conflictLead}`,
    title: "Already bound goal",
    workspaceId: conflictProjectA,
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
  });
  const beforeConflictCounts = writeCounts();
  const beforeConflictPrompts = promptEvents(traceFile).length;
  const beforeConflictFlow = await listFlows();
  await expect(runFlow({
    flowId: flow.flowId,
    leadThreadId: conflictLead,
    workspaceId: conflictProjectB,
    requestId: "gate-goal-project-conflict",
  })).rejects.toMatchObject({ code: "goal-project-conflict" });
  await Bun.sleep(100);
  expect(writeCounts()).toEqual(beforeConflictCounts);
  expect(promptEvents(traceFile).length).toBe(beforeConflictPrompts);
  expect(await listFlows()).toEqual(beforeConflictFlow);
  expect(await listGoals(conflictLead)).toHaveLength(1);
  expect(writeCounts().team_flow_runs).toBe(beforeConflictCounts.team_flow_runs);

  const beforeCycleCounts = writeCounts();
  await expect(saveFlow({
    name: "Cyclic flow",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [
      { id: "a", title: "Task a", roleId: "dev", dependsOn: ["b"] },
      { id: "b", title: "Task b", roleId: "dev", dependsOn: ["a"] },
    ],
  })).rejects.toMatchObject({ code: "invalid-plan" });
  await expect(saveFlow({
    name: "Self cyclic flow",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "a", title: "Task a", roleId: "dev", dependsOn: ["a"] }],
  })).rejects.toMatchObject({ code: "invalid-plan" });
  expect(writeCounts()).toEqual(beforeCycleCounts);
  expect(await listFlows()).toHaveLength(2);
}, 50_000);

test("structured flow save creates and updates versions, and deleting a flow keeps historical goals and reports intact", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-crud-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  await createThread("Unused lead");
  const projectId = await createPublicWorkspace("flow-crud-project");

  const created = await saveFlow({
    name: "Structured flow",
    description: "Created from structured DAG",
    roles: [
      { key: "dev", title: "Developer", responsibility: "implement" },
      { key: "check", title: "Checker", responsibility: "verify" },
    ],
    tasks: [
      { id: "work", title: "Implement work", roleId: "dev", dependsOn: [] },
      { id: "verify", title: "Verify work", roleId: "check", dependsOn: ["work"] },
    ],
  });
  expect(created.flowId).toMatch(/^tflow_[a-z0-9]+$/);
  expect(created.version).toBe(1);
  expect(created.executionWorkspaceId).toBeNull();
  expect(created.roles).toEqual([
    { key: "dev", title: "Developer", responsibility: "implement" },
    { key: "check", title: "Checker", responsibility: "verify" },
  ]);
  expect(created.tasks).toEqual([
    { id: "work", title: "Implement work", roleId: "dev", dependsOn: [] },
    { id: "verify", title: "Verify work", roleId: "check", dependsOn: ["work"] },
  ]);

  const updated = await saveFlow({
    flowId: created.flowId,
    name: "Structured flow v2",
    description: "Updated with project",
    workspaceId: projectId,
    roles: [{ key: "dev", title: "Developer", responsibility: "implement carefully" }],
    tasks: [{ id: "work", title: "Implement carefully", roleId: "dev", dependsOn: [] }],
  });
  expect(updated.flowId).toBe(created.flowId);
  expect(updated.version).toBe(2);
  expect(updated.createdAt).toBe(created.createdAt);
  expect(updated.updatedAt >= created.updatedAt).toBe(true);
  expect(updated.executionWorkspaceId).toBe(projectId);
  expect(updated.name).toBe("Structured flow v2");
  expect(updated.description).toBe("Updated with project");
  expect(updated.roles).toEqual([{ key: "dev", title: "Developer", responsibility: "implement carefully" }]);
  expect(updated.tasks).toEqual([{ id: "work", title: "Implement carefully", roleId: "dev", dependsOn: [] }]);
  expect(updated.lastRunAt).toBeNull();
  expect(updated.lastGoalId).toBeNull();
  expect(updated.lastBatchSeq).toBeNull();

  const leadThread = await createThread("Flow CRUD Lead");
  const run = await runFlow({ flowId: created.flowId, leadThreadId: leadThread, requestId: "crud-run-1" });
  const progress = await waitProgress(run.goalId,
    (value) => value.batches.length === 1 && value.batches[0]!.reportStatus === "reported",
    "crud flow report");
  expect(progress.batches[0]).toMatchObject({ batchSeq: 1, status: "completed", reportStatus: "reported", reportOutcome: "completed" });
  const afterRun = await getFlow(created.flowId);
  expect(afterRun.lastGoalId).toBe(run.goalId);
  expect(afterRun.lastBatchSeq).toBe(1);
  expect(afterRun.lastRunAt).not.toBeNull();

  const updatedAfterRun = await saveFlow({
    flowId: created.flowId,
    name: "Structured flow v3",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement carefully" }],
    tasks: [
      { id: "work", title: "Implement carefully", roleId: "dev", dependsOn: [] },
      { id: "verify", title: "Verify carefully", roleId: "dev", dependsOn: ["work"] },
    ],
  });
  expect(updatedAfterRun.version).toBe(3);
  expect(updatedAfterRun.executionWorkspaceId).toBe(projectId);
  expect(updatedAfterRun.lastGoalId).toBe(run.goalId);
  expect(updatedAfterRun.lastBatchSeq).toBe(1);
  expect(updatedAfterRun.lastRunAt).toBe(afterRun.lastRunAt);

  const deleted = await rpc<{ ok: true; deleted: boolean }>("plugin.team.flow.delete", { flowId: created.flowId });
  expect(deleted).toEqual({ ok: true, deleted: true });
  await expect(getFlow(created.flowId)).rejects.toMatchObject({ code: "not-found" });
  expect(await listFlows()).toEqual([]);
  const afterDeleteCounts = writeCounts();
  await expect(runFlow({ flowId: created.flowId, leadThreadId: leadThread, requestId: "crud-run-after-delete" })).rejects.toMatchObject({ code: "not-found" });
  expect(writeCounts()).toEqual(afterDeleteCounts);

  const clearProject = await createPublicWorkspace("flow-clear-project");
  const clearable = await saveFlow({
    name: "Clearable flow",
    workspaceId: clearProject,
    roles: [{ key: "dev", title: "Developer", responsibility: "implement carefully" }],
    tasks: [{ id: "work", title: "Implement carefully", roleId: "dev", dependsOn: [] }],
  });
  expect(clearable.executionWorkspaceId).toBe(clearProject);
  execSql("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [clearProject]);
  await expect(saveFlow({
    flowId: clearable.flowId,
    name: "Preserving invalid project is rejected",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement carefully" }],
    tasks: [{ id: "work", title: "Implement carefully", roleId: "dev", dependsOn: [] }],
  })).rejects.toBeDefined();
  expect((await getFlow(clearable.flowId)).version).toBe(1);
  expect((await getFlow(clearable.flowId)).executionWorkspaceId).toBe(clearProject);
  const cleared = await saveFlow({
    flowId: clearable.flowId,
    name: "Cleared project flow",
    workspaceId: null,
    roles: [{ key: "dev", title: "Developer", responsibility: "implement carefully" }],
    tasks: [{ id: "work", title: "Implement carefully", roleId: "dev", dependsOn: [] }],
  });
  expect(cleared.flowId).toBe(clearable.flowId);
  expect(cleared.version).toBe(2);
  expect(cleared.executionWorkspaceId).toBeNull();
  expect((await getFlow(clearable.flowId)).executionWorkspaceId).toBeNull();
  await rpc("plugin.team.flow.delete", { flowId: clearable.flowId });

  const goalAfterDelete = (await rpc<{ goal: TeamGoal }>("plugin.team.goal.get", { goalId: run.goalId })).goal;
  expect(goalAfterDelete.id).toBe(run.goalId);
  expect(goalAfterDelete.executionWorkspaceId).toBe(projectId);
  const progressAfterDelete = await progressOf(run.goalId);
  expect(progressAfterDelete).toEqual(progress);
  expect(progressAfterDelete.batches[0]!.tasks.map((task) => [task.id, task.status])).toEqual([["work", "succeeded"]]);
}, 40_000);


test("a flow result is returned to the current unique qualified Lead instead of fabricating turn attribution", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-lead-handoff-"));
  let taskStarted!: () => void;
  const started = new Promise<void>((resolve) => { taskStarted = resolve; });
  let releaseTask!: () => void;
  const gate = new Promise<void>((resolve) => { releaseTask = resolve; });
  const resultPrompts: string[] = [];
  const fakeEngine = {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      if (input.text.includes("[Team task] wait:")) {
        taskStarted();
        await gate;
        return { text: "task-result:wait:Wait for lead handoff" };
      }
      if (input.text.includes("[Team result]")) {
        resultPrompts.push(input.text);
        return { text: "lead-report-ack" };
      }
      return { text: "reply" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
    currentPermissionMode() { return "approve-all" as const; },
  } as unknown as RuntimeEngineLike;
  mkdirSync(join(root, "home"), { recursive: true });
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    runtime: { createEngine: () => fakeEngine },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  });
  const leadThread = await createThread("Flow lead handoff");
  const participants = await rpc<{ members: Array<{ id: string; role: string }> }>("participants.list", { threadId: leadThread });
  const originalLead = participants.members.find((member) => member.role === "lead")!;
  const flow = await saveFlow({
    name: "Lead handoff flow",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "wait", title: "Wait for lead handoff", roleId: "dev", dependsOn: [] }],
  });
  const run = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "handoff-request" });
  await started;
  const replacement = await rpc<{ member: { id: string } }>("participants.mutate", {
    threadId: leadThread, action: "add", botId: "replacement-flow-lead", role: "lead",
  });
  await rpc("participants.mutate", {
    threadId: leadThread, action: "update", participantId: originalLead.id, enabled: false,
  });
  releaseTask();
  const progress = await waitProgress(run.goalId,
    (value) => value.batches.length === 1 && value.batches[0]!.reportStatus === "reported",
    "handoff flow report");
  expect(progress.batches[0]).toMatchObject({ status: "completed", reportStatus: "reported", reportOutcome: "completed" });
  expect(resultPrompts).toHaveLength(1);
  expect(resultPrompts[0]).toContain("[Team result]");
  expect(resultPrompts[0]).toContain("Outcome: completed");
  expect(resultPrompts[0]).toContain(`Plan: flow:${flow.flowId}:`);
  expect(resultPrompts[0]).toContain("task-result:wait:Wait for lead handoff");
  const teamDbPath = findFile(root, "team.sqlite")!;
  const teamDb = new Database(teamDbPath);
  const reports = teamDb.query("SELECT status, outcome FROM team_goal_reports WHERE goal_id = ?").all(run.goalId) as Array<{ status: string; outcome: string }>;
  teamDb.close();
  expect(reports).toEqual([{ status: "reported", outcome: "completed" }]);
  const coreDb = new Database(join(root, "xacpx.sqlite"));
  const reportWork = coreDb.query(`SELECT wi.member_id AS member_id FROM turns t
    JOIN work_items wi ON wi.turn_id = t.id
    WHERE t.thread_id = ? AND t.request_id LIKE ?`).all(leadThread, `team-report:${run.goalId}:flow:${flow.flowId}:%`) as Array<{ member_id: string }>;
  coreDb.close();
  expect(reportWork.map((row) => row.member_id)).toEqual([replacement.member.id]);
}, 30_000);

test("flow save expectedVersion rejects stale writers atomically while legacy calls keep working", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-version-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);

  const created = await saveFlow({
    name: "Versioned flow",
    description: "v1",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Work v1", roleId: "dev", dependsOn: [] }],
  });
  expect(created.version).toBe(1);

  const v2 = await saveFlow({
    flowId: created.flowId,
    expectedVersion: 1,
    name: "Versioned flow v2",
    description: "v2",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Work v2", roleId: "dev", dependsOn: [] }],
  });
  expect(v2.version).toBe(2);
  expect(v2.name).toBe("Versioned flow v2");
  expect(v2.tasks).toEqual([{ id: "work", title: "Work v2", roleId: "dev", dependsOn: [] }]);

  const beforeConflict = await getFlow(created.flowId);
  const conflict = await rpc<{ flow: Flow }>("plugin.team.flow.save", {
    flowId: created.flowId,
    expectedVersion: 1,
    name: "Stale writer overwrite",
    description: "stale",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Stale task", roleId: "dev", dependsOn: [] }],
  }).then(
    () => null,
    (error: unknown) => error as { code?: string; message?: string },
  );
  expect(conflict?.code).toBe("flow-version-conflict");
  expect(conflict?.message).toContain("expected 1, current 2");
  expect(await getFlow(created.flowId)).toEqual(beforeConflict);
  expect(await listFlows()).toEqual([
    expect.objectContaining({
      flowId: created.flowId,
      name: "Versioned flow v2",
      version: 2,
      updatedAt: beforeConflict.updatedAt,
      taskCount: 1,
    }),
  ]);

  const v3 = await saveFlow({
    flowId: created.flowId,
    expectedVersion: 2,
    name: "Versioned flow v3",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Work v3", roleId: "dev", dependsOn: [] }],
  });
  expect(v3.version).toBe(3);
  expect(v3.tasks[0]!.title).toBe("Work v3");

  const legacy = await saveFlow({
    flowId: created.flowId,
    name: "Legacy caller update",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Legacy work", roleId: "dev", dependsOn: [] }],
  });
  expect(legacy.version).toBe(4);
  expect(legacy.name).toBe("Legacy caller update");

  const flowCountBeforeInvalid = (await listFlows()).length;
  await expect(saveFlow({
    expectedVersion: 1,
    name: "Invalid expected version on create",
    roles: [{ key: "dev", title: "Developer", responsibility: "implement" }],
    tasks: [{ id: "work", title: "Work", roleId: "dev", dependsOn: [] }],
  })).rejects.toMatchObject({ code: "invalid-flow" });
  expect(await listFlows()).toHaveLength(flowCountBeforeInvalid);
}, 30_000);

test("flow run keeps parallel branches concurrent, starts dependents only after all prerequisites succeed, and requestId replay does not redispatch", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-flows-parallel-"));
  let startAlpha!: () => void;
  let startBeta!: () => void;
  let releaseAlpha!: () => void;
  let releaseBeta!: () => void;
  const alphaStarted = new Promise<void>((resolve) => { startAlpha = resolve; });
  const betaStarted = new Promise<void>((resolve) => { startBeta = resolve; });
  const alphaGate = new Promise<void>((resolve) => { releaseAlpha = resolve; });
  const betaGate = new Promise<void>((resolve) => { releaseBeta = resolve; });
  const promptLog: string[] = [];
  let checkPromptText = "";
  const fakeEngine = {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      const text = input.text;
      if (text.includes("[Team task] alpha:")) {
        promptLog.push("alpha");
        startAlpha();
        await alphaGate;
        return { text: "task-result:alpha:Alpha done" };
      }
      if (text.includes("[Team task] beta:")) {
        promptLog.push("beta");
        startBeta();
        await betaGate;
        return { text: "task-result:beta:Beta done" };
      }
      if (text.includes("[Team task] check:")) {
        promptLog.push("check");
        checkPromptText = text;
        return { text: "task-result:check:Checked" };
      }
      if (text.includes("[Team result]")) {
        promptLog.push("report");
        return { text: "lead-report-ack" };
      }
      return { text: "reply" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
    currentPermissionMode() { return "approve-all" as const; },
  } as unknown as RuntimeEngineLike;
  mkdirSync(join(root, "home"), { recursive: true });
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    runtime: { createEngine: () => fakeEngine },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 4 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  });
  const leadThread = await createThread("Flow parallel lead");
  const flow = await saveFlow({
    name: "Parallel flow",
    roles: [
      { key: "alpha", title: "Alpha", responsibility: "alpha branch" },
      { key: "beta", title: "Beta", responsibility: "beta branch" },
      { key: "check", title: "Checker", responsibility: "verify both branches" },
    ],
    tasks: [
      { id: "alpha", title: "Alpha task", roleId: "alpha", dependsOn: [] },
      { id: "beta", title: "Beta task", roleId: "beta", dependsOn: [] },
      { id: "check", title: "Check task", roleId: "check", dependsOn: ["alpha", "beta"] },
    ],
  });

  const run = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "flow-parallel-request" });
  await Promise.all([alphaStarted, betaStarted]);
  expect(promptLog.filter((entry) => entry === "alpha")).toHaveLength(1);
  expect(promptLog.filter((entry) => entry === "beta")).toHaveLength(1);
  expect(promptLog).not.toContain("check");

  releaseAlpha();
  await Bun.sleep(120);
  expect(promptLog).not.toContain("check");
  let progress = await progressOf(run.goalId);
  const alphaState = progress.batches[0]?.tasks.find((task) => task.id === "alpha")?.status;
  const betaState = progress.batches[0]?.tasks.find((task) => task.id === "beta")?.status;
  const checkState = progress.batches[0]?.tasks.find((task) => task.id === "check")?.status;
  expect(alphaState).toBe("succeeded");
  expect(["dispatching", "dispatched", "running"]).toContain(betaState);
  expect(checkState).not.toBe("succeeded");
  expect(promptLog).not.toContain("check");

  releaseBeta();
  progress = await waitProgress(run.goalId,
    (value) => value.batches.length === 1 && value.batches[0]!.reportStatus === "reported",
    "parallel flow report");
  await waitUntil(() => promptLog.includes("report"), "parallel flow lead report");
  expect(promptLog).toEqual(["alpha", "beta", "check", "report"]);
  expect(progress.batches[0]).toMatchObject({
    batchSeq: 1,
    status: "completed",
    reportStatus: "reported",
    reportOutcome: "completed",
  });
  expect(progress.batches[0]!.tasks.map((task) => [task.id, task.status])).toEqual([
    ["alpha", "succeeded"],
    ["beta", "succeeded"],
    ["check", "succeeded"],
  ]);
  expect(checkPromptText).toContain("task-result:alpha:Alpha done");
  expect(checkPromptText).toContain("task-result:beta:Beta done");
  const replay = await runFlow({ flowId: flow.flowId, leadThreadId: leadThread, requestId: "flow-parallel-request" });
  expect(replay).toEqual(run);
  await Bun.sleep(80);
  expect(promptLog).toEqual(["alpha", "beta", "check", "report"]);
}, 30_000);
