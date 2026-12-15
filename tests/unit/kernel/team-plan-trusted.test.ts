import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import { TEAM_PLUGIN_ID, type TeamGoal } from "../../../src/kernel/plugins/team/ids";
import type { TeamPlanLeadInput, TeamPlanLeadSelection } from "../../../src/kernel/team-plan-host";

const INSTANCE = "local-team-plan-trusted";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-team-agent.mjs");

function plan(prefix = "plan") {
  return {
    roles: [
      { id: "lead", title: "Lead", responsibility: `${prefix}: plan, integrate and review` },
      { id: "dev", title: "Developer", responsibility: `${prefix}: implement the slice` },
    ],
    assignments: [
      { id: `${prefix}-implement`, title: "Implement slice", roleId: "dev", dependsOn: [] },
      { id: `${prefix}-review`, title: "Review slice", roleId: "lead", dependsOn: [`${prefix}-implement`] },
    ],
  };
}

function leadOnlyPlan(prefix: string) {
  return {
    roles: [
      { id: "lead", title: "Lead", responsibility: `${prefix}: lead the work` },
    ],
    assignments: [
      { id: `${prefix}-lead`, title: "Lead the task", roleId: "lead", dependsOn: [] },
    ],
  };
}

let root = "";
let kernel: BootedXacpxKernel | undefined;

async function cleanupState(stateDir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(stateDir, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(25);
    }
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

type SelectLead = (input: TeamPlanLeadInput) => TeamPlanLeadSelection | undefined;

async function bootAt(stateDir: string, traceFile: string, selectLead: SelectLead): Promise<BootedXacpxKernel> {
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
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
    // Storage/plan-tool tests opt out of the host execution trigger explicitly.
    teamExecution: { autoExecute: false },
    teamPlan: { selectLead },
  };
  return await bootXacpxKernel(options);
}

async function createThread(kind: "group" | "session", title: string): Promise<{
  threadId: string;
  memberId: string;
  workspaceId: string;
  revision: number;
}> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind,
    agent: "mock",
    workspace: "home",
    title,
  }) as { thread: { id: string; workspaceId: string; revision: number } };
  const participants = await kernel!.rpc.dispatch("participants.list", {
    instanceId: INSTANCE,
    threadId: created.thread.id,
  }) as { members: Array<{ id: string; role: string }> };
  return {
    threadId: created.thread.id,
    memberId: participants.members.find((member) => member.role === "lead")!.id,
    workspaceId: created.thread.workspaceId,
    revision: created.thread.revision,
  };
}

async function createProjectWorkspace(name: string): Promise<string> {
  const cwd = join(root, name);
  mkdirSync(cwd, { recursive: true });
  const created = await kernel!.rpc.dispatch("workspaces.mutate", {
    instanceId: INSTANCE,
    action: "create",
    name,
    cwd,
  }) as { workspace: { id: string } };
  return created.workspace.id;
}

async function sendTurn(threadId: string, text: string, requestId: string, extra: Record<string, unknown> = {}): Promise<{
  turn: { id: string };
}> {
  return await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text,
    requestId,
    ...extra,
  }) as { turn: { id: string } };
}

async function waitTerminal(threadId: string, runId: string): Promise<{
  turn: { state: string };
  attempts: Array<{ id: string }>;
}> {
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

async function listGoals(leadThreadId?: string): Promise<TeamGoal[]> {
  const result = await kernel!.rpc.dispatch("plugin.team.goal.list", {
    instanceId: INSTANCE,
    ...(leadThreadId ? { leadThreadId } : {}),
  }) as { goals: TeamGoal[] };
  return result.goals;
}

async function getGoal(goalId: string): Promise<TeamGoal> {
  const result = await kernel!.rpc.dispatch("plugin.team.goal.get", {
    instanceId: INSTANCE,
    goalId,
  }) as { goal: TeamGoal };
  return result.goal;
}

async function expectRejected(promise: Promise<unknown>): Promise<unknown> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeDefined();
  return error;
}

type TraceEvent = Record<string, unknown> & { event: string; pid?: number };

function readTrace(traceFile: string): TraceEvent[] {
  if (!existsSync(traceFile)) return [];
  return readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as TraceEvent);
}

async function waitTrace(traceFile: string, predicate: (events: TraceEvent[]) => boolean): Promise<TraceEvent[]> {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const events = readTrace(traceFile);
    if (predicate(events)) return events;
    await Bun.sleep(10);
  }
  throw new Error("trace condition was not reached");
}

function receiptOf(flow: TraceEvent): { accepted?: boolean; goalId?: string; status?: string } | undefined {
  const call = flow.call as { content?: Array<{ text?: string }> } | undefined;
  const text = call?.content?.[0]?.text;
  if (!text) return undefined;
  try {
    return JSON.parse(text) as { accepted?: boolean; goalId?: string; status?: string };
  } catch {
    return undefined;
  }
}

function flowErrored(flow: TraceEvent): boolean {
  const call = flow.call as { error?: unknown; isError?: boolean } | undefined;
  return Boolean(flow.connectError) || Boolean(flow.error) || Boolean(flow.stage === "initialize")
    || Boolean(call?.error) || call?.isError === true;
}

test("public goal.ensure keeps the shared structured role contract but cannot write, forge, or replace trusted plan provenance", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-public-"));
  const traceFile = join(root, "trace.ndjson");
  const selected = new Set<string>();
  let projectWorkspaceId = "";
  const selectLead: SelectLead = (input) => {
    if (!selected.has(input.threadId)) return undefined;
    return { goalKey: "fixed-goal", title: "Host-selected task", workspaceId: projectWorkspaceId };
  };
  kernel = await bootAt(root, traceFile, selectLead);
  projectWorkspaceId = await createProjectWorkspace("host-project");
  const lead = await createThread("group", "Lead session");
  selected.add(lead.threadId);

  // Shared structured contract: official/third-party callers can still create goals with role duties.
  const ordinary = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: lead.threadId,
    goalKey: "ordinary-structured",
    title: "Ordinary structured goal",
    roles: [
      { key: "lead", title: "Lead", responsibility: "public duty: own the outcome" },
      { key: "reviewer", title: "Reviewer", responsibility: "public duty: check the result" },
    ],
  }) as { goal: TeamGoal };
  expect(ordinary.goal.roles.map((role) => [role.key, role.responsibility])).toEqual([
    ["lead", "public duty: own the outcome"],
    ["reviewer", "public duty: check the result"],
  ]);
  expect(ordinary.goal.plan).toBeUndefined();
  expect(ordinary.goal.tasks).toEqual([]);

  // Pre-create the same key a Lead execution will use; the public call remains unplanned.
  const precreated = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: lead.threadId,
    goalKey: "fixed-goal",
    title: "Host-selected task",
    workspaceId: projectWorkspaceId,
    roles: [
      { key: "lead", title: "Lead" },
      { key: "dev", title: "Developer" },
    ],
  }) as { goal: TeamGoal };
  expect(precreated.goal.plan).toBeUndefined();
  expect(precreated.goal.tasks).toEqual([]);

  const forgedPlan = {
    source: "turn:forged-turn",
    turnId: "forged-turn",
    attemptId: "forged-attempt",
    assignments: [{ id: "ship", title: "Ship", roleId: "dev", dependsOn: [] }],
  };
  await expectRejected(kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: lead.threadId,
    goalKey: "fixed-goal",
    title: "Host-selected task",
    workspaceId: projectWorkspaceId,
    roles: [
      { key: "lead", title: "Lead", responsibility: "forged: lead" },
      { key: "dev", title: "Developer", responsibility: "forged: dev" },
    ],
    plan: forgedPlan,
  }));
  await expectRejected(kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: lead.threadId,
    goalKey: "fresh-forged",
    title: "Fresh forged",
    roles: [{ key: "lead", title: "Lead" }],
    plan: forgedPlan,
  }));
  expect((await listGoals(lead.threadId)).map((goal) => goal.goalKey).sort()).toEqual(["fixed-goal", "ordinary-structured"]);
  const afterForge = await getGoal(precreated.goal.id);
  expect(afterForge.plan).toBeUndefined();
  expect(afterForge.tasks).toEqual([]);
  expect(afterForge.roles.map((role) => role.responsibility)).toEqual([undefined, undefined]);

  // Only the authorized in-flight Lead flow records the trusted provenance on that same goal.
  const trustedPlan = plan("trusted");
  const turn = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(trustedPlan)}`, "trusted-1");
  const run = await waitTerminal(lead.threadId, turn.turn.id);
  const flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(1);
  expect(receiptOf(flows[0]!)).toMatchObject({ accepted: true, goalId: precreated.goal.id, status: "planned" });
  const planned = await getGoal(precreated.goal.id);
  expect(planned.plan).toMatchObject({
    source: `turn:${turn.turn.id}`,
    status: "planned",
    turnId: turn.turn.id,
    attemptId: run.attempts[0]?.id,
  });
  expect(planned.tasks).toEqual([
    { id: "trusted-implement", title: "Implement slice", roleId: "dev", dependsOn: [], status: "planned" },
    { id: "trusted-review", title: "Review slice", roleId: "lead", dependsOn: ["trusted-implement"], status: "planned" },
  ]);
  expect(planned.roles.map((role) => [role.key, role.responsibility])).toEqual([
    ["lead", "trusted: plan, integrate and review"],
    ["dev", "trusted: implement the slice"],
  ]);

  // Ordinary goal creation cannot replace the real plan or rewrite its source.
  const reused = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: lead.threadId,
    goalKey: "fixed-goal",
    title: "Host-selected task",
    roles: [{ key: "replacement", title: "Replacement" }],
  }) as { goal: TeamGoal; created: boolean };
  expect(reused.created).toBe(false);
  expect(reused.goal.id).toBe(precreated.goal.id);
  expect(reused.goal.plan?.source).toBe(`turn:${turn.turn.id}`);
  expect(reused.goal.tasks).toEqual(planned.tasks);
  expect(reused.goal.roles).toEqual(planned.roles);
  await expectRejected(kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: lead.threadId,
    goalKey: "fixed-goal",
    title: "Host-selected task",
    roles: [{ key: "replacement", title: "Replacement" }],
    plan: { ...forgedPlan, source: `turn:${turn.turn.id}` },
  }));
  const afterPublic = await getGoal(precreated.goal.id);
  expect(afterPublic.plan?.source).toBe(`turn:${turn.turn.id}`);
  expect(afterPublic.tasks).toEqual(planned.tasks);
  expect(afterPublic.roles).toEqual(planned.roles);
  expect(await listGoals(lead.threadId)).toHaveLength(2);
}, 30_000);

test("one Lead turn records its structured plan through the trusted writer, retries once, attributes cross-turn work, rejects spoof/late calls, and survives restart", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-kernel-"));
  const traceFile = join(root, "trace.ndjson");
  const selected = new Set<string>();
  let projectWorkspaceId = "";
  const selectLead: SelectLead = (input) => {
    if (!selected.has(input.threadId)) return undefined;
    return { title: "Host-selected task", workspaceId: projectWorkspaceId };
  };
  kernel = await bootAt(root, traceFile, selectLead);
  projectWorkspaceId = await createProjectWorkspace("host-project");
  const lead = await createThread("group", "Lead session");
  selected.add(lead.threadId);

  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET execution_instance_id = ? WHERE id = ?", ["remote-workspace", lead.workspaceId]);
  db.close();

  const firstPlan = plan("first");
  const first = await sendTurn(lead.threadId, `team-plan-twice:${JSON.stringify(firstPlan)}`, "team-1");
  const firstRun = await waitTerminal(lead.threadId, first.turn.id);
  const afterFirst = readTrace(traceFile);

  const firstNew = afterFirst.filter((event) => event.event === "session/new");
  expect(firstNew).toHaveLength(1);
  expect(firstNew[0]?.mcpServers).toEqual([
    expect.objectContaining({ type: "http", name: "team", headerNames: ["X-Xacpx-Team-Plan"] }),
  ]);
  const firstFlows = afterFirst.filter((event) => event.event === "team-plan-flow");
  expect(firstFlows).toHaveLength(2);
  expect(receiptOf(firstFlows[0]!)).toMatchObject({ accepted: true, status: "planned" });
  const firstReceipt = receiptOf(firstFlows[0]!);
  expect(receiptOf(firstFlows[1]!)?.goalId).toBe(firstReceipt?.goalId);

  const goalsAfterFirst = await listGoals(lead.threadId);
  expect(goalsAfterFirst).toHaveLength(1);
  const firstGoal = goalsAfterFirst[0]!;
  expect(firstGoal.id).toBe(firstReceipt?.goalId);
  expect(firstGoal.title).toBe("Host-selected task");
  expect(firstGoal.executionWorkspaceId).toBe(projectWorkspaceId);
  expect(firstGoal.plan).toMatchObject({
    source: `turn:${first.turn.id}`,
    status: "planned",
    turnId: first.turn.id,
    attemptId: firstRun.attempts[0]?.id,
  });
  expect(firstGoal.roles.map((role) => [role.key, role.responsibility])).toEqual([
    ["lead", "first: plan, integrate and review"],
    ["dev", "first: implement the slice"],
  ]);
  expect(firstGoal.tasks).toEqual([
    { id: "first-implement", title: "Implement slice", roleId: "dev", dependsOn: [], status: "planned" },
    { id: "first-review", title: "Review slice", roleId: "lead", dependsOn: ["first-implement"], status: "planned" },
  ]);
  for (const role of firstGoal.roles) {
    expect(role.executionThreadId).toBeDefined();
    const internal = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE,
      threadId: role.executionThreadId,
    }) as { thread: { usage?: string; workspaceId: string } };
    expect(internal.thread.usage).toBe("team-internal");
    expect(internal.thread.workspaceId).toBe(projectWorkspaceId);
    const runs = await kernel.rpc.dispatch("turns.runs.list", {
      instanceId: INSTANCE,
      threadId: role.executionThreadId,
    }) as { items: unknown[] };
    expect(runs.items).toEqual([]);
  }

  const secondPlan = plan("second");
  const second = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(secondPlan)}`, "team-2");
  await waitTerminal(lead.threadId, second.turn.id);
  const afterSecond = readTrace(traceFile);
  expect(afterSecond.filter((event) => event.event === "session/new")).toHaveLength(1);
  expect(afterSecond.filter((event) => event.event === "prompt")).toHaveLength(2);
  expect(new Set(afterSecond.map((event) => event.pid)).size).toBe(1);
  const secondFlows = afterSecond.filter((event) => event.event === "team-plan-flow");
  expect(secondFlows).toHaveLength(3);
  expect(receiptOf(secondFlows[2]!)).toMatchObject({ accepted: true, status: "planned" });
  const goalsAfterSecond = await listGoals(lead.threadId);
  expect(goalsAfterSecond).toHaveLength(2);
  const secondGoal = goalsAfterSecond.find((goal) => goal.plan?.turnId === second.turn.id);
  expect(secondGoal?.plan).toMatchObject({ source: `turn:${second.turn.id}`, status: "planned" });
  expect(secondGoal?.tasks.map((task) => [task.id, task.dependsOn, task.status])).toEqual([
    ["second-implement", [], "planned"],
    ["second-review", ["second-implement"], "planned"],
  ]);
  expect(secondGoal?.id).not.toBe(firstGoal.id);

  const spoofed = { ...plan("spoof"), workspaceId: projectWorkspaceId, caller: { role: "lead" }, goalKey: "chosen" };
  const spoofTurn = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(spoofed)}`, "team-spoof");
  await waitTerminal(lead.threadId, spoofTurn.turn.id);
  const afterSpoof = readTrace(traceFile);
  const spoofFlows = afterSpoof.filter((event) => event.event === "team-plan-flow");
  expect(spoofFlows).toHaveLength(4);
  expect(flowErrored(spoofFlows[3]!)).toBe(true);
  expect(await listGoals(lead.threadId)).toHaveLength(2);

  const late = await sendTurn(lead.threadId, `team-plan-after:${JSON.stringify({ delayMs: 150, arguments: plan("late") })}`, "team-late");
  await waitTerminal(lead.threadId, late.turn.id);
  const traced = await waitTrace(traceFile, (events) => events.some((event) => event.event === "team-plan-late"));
  const lateEvent = traced.find((event) => event.event === "team-plan-late")!;
  const lateResult = lateEvent.result as { ok?: boolean; stage?: string; error?: unknown; call?: Record<string, unknown> };
  expect(lateResult.ok).toBe(false);
  expect(lateResult.stage).toBe("initialize");
  expect(flowErrored({ event: "team-plan-late", ...lateResult })).toBe(true);
  expect(await listGoals(lead.threadId)).toHaveLength(2);

  const goalsBeforeRestart = await listGoals(lead.threadId);
  await kernel.stop();
  kernel = undefined;
  kernel = await bootAt(root, traceFile, selectLead);
  const goalsAfterRestart = await listGoals(lead.threadId);
  expect(goalsAfterRestart).toEqual(goalsBeforeRestart);
  for (const goal of goalsAfterRestart) {
    expect(await getGoal(goal.id)).toEqual(goal);
  }
}, 30_000);

test("ordinary sessions, simple requests, wrong-role, restricted/warm-downgraded sessions, disabled plugin, and unauthorized projects never record a plan", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-denials-"));
  const traceFile = join(root, "trace.ndjson");
  const selected = new Set<string>();
  let badProjectThread = "";
  const selectLead: SelectLead = (input) => {
    if (!selected.has(input.threadId)) return undefined;
    if (input.threadId === badProjectThread) return { workspaceId: "ws_missing" };
    return {};
  };
  kernel = await bootAt(root, traceFile, selectLead);
  const ordinary = await createThread("session", "Ordinary chat");
  const simpleLead = await createThread("group", "Simple team lead");
  selected.add(simpleLead.threadId);
  const restrictedLead = await createThread("group", "Restricted team lead");
  selected.add(restrictedLead.threadId);
  const wrongRoleLead = await createThread("group", "Wrong role lead");
  selected.add(wrongRoleLead.threadId);
  const wrongRoleDb = new Database(join(root, "xacpx.sqlite"));
  wrongRoleDb.run("UPDATE members SET role = ? WHERE id = ?", ["developer", wrongRoleLead.memberId]);
  wrongRoleDb.close();
  const warmLead = await createThread("group", "Warm team lead");
  selected.add(warmLead.threadId);
  const badLead = await createThread("group", "Bad project lead");
  selected.add(badLead.threadId);
  badProjectThread = badLead.threadId;

  const ordinaryTurn = await sendTurn(ordinary.threadId, `team-plan:${JSON.stringify(plan("ordinary"))}`, "ordinary-1");
  await waitTerminal(ordinary.threadId, ordinaryTurn.turn.id);
  let events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/new").at(-1)?.mcpServers).toEqual([]);
  expect(events.some((event) => event.event === "team-plan-flow")).toBe(false);
  expect(await listGoals(ordinary.threadId)).toEqual([]);

  const simpleTurn = await sendTurn(simpleLead.threadId, "just answer this simple request", "simple-1");
  await waitTerminal(simpleLead.threadId, simpleTurn.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/new").at(-1)?.mcpServers).toEqual([
    expect.objectContaining({ type: "http", name: "team" }),
  ]);
  expect(events.some((event) => event.event === "team-plan-flow")).toBe(false);
  expect(await listGoals(simpleLead.threadId)).toEqual([]);
  expect((await kernel.rpc.dispatch("threads.list", { instanceId: INSTANCE, usage: "team-internal" }) as { items: unknown[] }).items).toEqual([]);

  await kernel.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId: restrictedLead.threadId,
    expectedRevision: restrictedLead.revision,
    settings: { permissionMode: "plan" },
  });
  const restrictedTurn = await sendTurn(restrictedLead.threadId, `team-plan:${JSON.stringify(plan("restricted"))}`, "restricted-1");
  await waitTerminal(restrictedLead.threadId, restrictedTurn.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/new").at(-1)?.mcpServers).toEqual([]);
  expect(events.some((event) => event.event === "team-plan-flow")).toBe(false);
  expect(await listGoals(restrictedLead.threadId)).toEqual([]);

  const wrongRoleTurn = await sendTurn(wrongRoleLead.threadId, `team-plan:${JSON.stringify(plan("wrong-role"))}`, "wrong-role-1");
  await waitTerminal(wrongRoleLead.threadId, wrongRoleTurn.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/new").at(-1)?.mcpServers).toEqual([]);
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(0);
  expect(await listGoals(wrongRoleLead.threadId)).toEqual([]);

  const warmFirst = await sendTurn(warmLead.threadId, `team-plan:${JSON.stringify(plan("warm-one"))}`, "warm-1");
  await waitTerminal(warmLead.threadId, warmFirst.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(1);
  expect(await listGoals(warmLead.threadId)).toHaveLength(1);
  await kernel.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId: warmLead.threadId,
    expectedRevision: warmLead.revision,
    settings: { permissionMode: "plan" },
  });
  const warmDenied = await sendTurn(warmLead.threadId, `team-plan:${JSON.stringify(plan("warm-two"))}`, "warm-2");
  await waitTerminal(warmLead.threadId, warmDenied.turn.id);
  events = readTrace(traceFile);
  const warmFlows = events.filter((event) => event.event === "team-plan-flow");
  expect(warmFlows).toHaveLength(2);
  expect(flowErrored(warmFlows[1]!)).toBe(true);
  expect(await listGoals(warmLead.threadId)).toHaveLength(1);

  await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: false });
  const disabledTurn = await sendTurn(warmLead.threadId, `team-plan:${JSON.stringify(plan("disabled"))}`, "warm-3");
  await waitTerminal(warmLead.threadId, disabledTurn.turn.id);
  events = readTrace(traceFile);
  const disabledFlows = events.filter((event) => event.event === "team-plan-flow");
  expect(disabledFlows).toHaveLength(3);
  expect(flowErrored(disabledFlows[2]!)).toBe(true);
  await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: true });
  expect(await listGoals(warmLead.threadId)).toHaveLength(1);

  const badTurn = await sendTurn(badLead.threadId, `team-plan:${JSON.stringify(plan("bad-project"))}`, "bad-project-1");
  await waitTerminal(badLead.threadId, badTurn.turn.id);
  events = readTrace(traceFile);
  const badFlows = events.filter((event) => event.event === "team-plan-flow");
  expect(badFlows).toHaveLength(4);
  expect(flowErrored(badFlows[3]!)).toBe(true);
  expect(await listGoals(badLead.threadId)).toEqual([]);
}, 30_000);

test("a permission downgrade or plugin disable during the active turn denies the plan and writes nothing", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-midturn-"));
  const traceFile = join(root, "trace.ndjson");
  const selected = new Set<string>();
  const selectLead: SelectLead = (input) => selected.has(input.threadId) ? {} : undefined;
  kernel = await bootAt(root, traceFile, selectLead);
  const downgraded = await createThread("group", "Mid-turn downgrade lead");
  const disabled = await createThread("group", "Mid-turn disabled lead");
  selected.add(downgraded.threadId);
  selected.add(disabled.threadId);

  const waitScheduled = async (before: number) => {
    await waitTrace(traceFile, (events) => events.filter((event) => event.event === "team-plan-hold-scheduled").length > before);
  };

  // Effective permission is re-read on the call, not only when the session was first bound.
  const scheduledBeforeDown = readTrace(traceFile).filter((event) => event.event === "team-plan-hold-scheduled").length;
  const downTurn = await sendTurn(
    downgraded.threadId,
    `team-plan-hold:${JSON.stringify({ delayMs: 180, arguments: plan("mid-down") })}`,
    "mid-down-1",
  );
  await waitScheduled(scheduledBeforeDown);
  await kernel.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId: downgraded.threadId,
    expectedRevision: downgraded.revision,
    settings: { permissionMode: "plan" },
  });
  await waitTerminal(downgraded.threadId, downTurn.turn.id);
  let flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(1);
  expect(flowErrored(flows[0]!)).toBe(true);
  expect(await listGoals(downgraded.threadId)).toEqual([]);

  // Disabling the team plugin during the active turn removes the trusted writer/RPCs on the next call.
  const scheduledBeforeOff = readTrace(traceFile).filter((event) => event.event === "team-plan-hold-scheduled").length;
  const offTurn = await sendTurn(
    disabled.threadId,
    `team-plan-hold:${JSON.stringify({ delayMs: 180, arguments: plan("mid-off") })}`,
    "mid-off-1",
  );
  await waitScheduled(scheduledBeforeOff);
  await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: false });
  await waitTerminal(disabled.threadId, offTurn.turn.id);
  flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(2);
  expect(flowErrored(flows[1]!)).toBe(true);

  // Re-enabling restores the same trusted writer/RPC contract, and the denied call wrote nothing.
  await kernel.rpc.dispatch("plugins.set", { pluginId: TEAM_PLUGIN_ID, enabled: true });
  expect(await listGoals(disabled.threadId)).toEqual([]);
  const retryPlan = plan("mid-retry");
  const retryTurn = await sendTurn(disabled.threadId, `team-plan:${JSON.stringify(retryPlan)}`, "mid-off-2");
  await waitTerminal(disabled.threadId, retryTurn.turn.id);
  const goals = await listGoals(disabled.threadId);
  expect(goals).toHaveLength(1);
  expect(goals[0]?.plan).toMatchObject({
    source: `turn:${retryTurn.turn.id}`,
    status: "planned",
    turnId: retryTurn.turn.id,
  });
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(["mid-retry-implement", "mid-retry-review"]);
}, 30_000);

test("cross-turn batches append without overwriting and a rejected plan can be retried under the same goal key", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-retry-"));
  const traceFile = join(root, "trace.ndjson");
  const fixedKeys = new Map<string, string>();
  const selectLead: SelectLead = (input) => {
    const goalKey = fixedKeys.get(input.threadId);
    return goalKey ? { goalKey } : undefined;
  };
  kernel = await bootAt(root, traceFile, selectLead);
  const lead = await createThread("group", "Cross-turn lead");
  fixedKeys.set(lead.threadId, "cross-goal");
  const firstPlan = plan("cross-one");
  const first = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(firstPlan)}`, "cross-1");
  await waitTerminal(lead.threadId, first.turn.id);
  const goal = (await listGoals(lead.threadId))[0]!;
  expect(goal.plan?.source).toBe(`turn:${first.turn.id}`);
  expect(goal.tasks.map((task) => task.id)).toEqual(["cross-one-implement", "cross-one-review"]);

  // A later independent batch under the same key appends tasks without replacing roles, project, or history.
  const before = readTrace(traceFile).filter((event) => event.event === "team-plan-flow").length;
  const second = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(plan("cross-two"))}`, "cross-2");
  const secondRun = await waitTerminal(lead.threadId, second.turn.id);
  let flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(before + 1);
  expect(flowErrored(flows.at(-1)!)).toBe(false);
  const appended = await getGoal(goal.id);
  expect(appended.plan).toMatchObject({
    source: `turn:${second.turn.id}`,
    turnId: second.turn.id,
    attemptId: secondRun.attempts[0]?.id,
  });
  expect(appended.roles).toEqual(goal.roles);
  expect(appended.executionWorkspaceId).toBe(goal.executionWorkspaceId);
  expect(appended.tasks.map((task) => task.id)).toEqual([
    "cross-one-implement", "cross-one-review", "cross-two-implement", "cross-two-review",
  ]);
  expect(appended.tasks.slice(0, 2)).toEqual(goal.tasks);
  expect(appended.plans?.map((plan) => plan.source)).toEqual([`turn:${first.turn.id}`, `turn:${second.turn.id}`]);
  expect(await listGoals(lead.threadId)).toHaveLength(1);

  // A later user turn reusing a local task id with different content is its own batch; earlier batches stay intact.
  const rewrite = {
    roles: [
      { id: "lead", title: "Lead", responsibility: "rewrite: lead" },
      { id: "dev", title: "Developer", responsibility: "rewrite: dev" },
    ],
    assignments: [{ id: "cross-one-implement", title: "Rewrite existing task", roleId: "dev", dependsOn: [] }],
  };
  const rewritten = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(rewrite)}`, "cross-3");
  await waitTerminal(lead.threadId, rewritten.turn.id);
  flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(before + 2);
  expect(flowErrored(flows.at(-1)!)).toBe(false);
  const afterNewBatch = await getGoal(goal.id);
  expect(afterNewBatch.plan).toMatchObject({ source: `turn:${rewritten.turn.id}`, turnId: rewritten.turn.id });
  expect(afterNewBatch.plans?.map((entry) => entry.source)).toEqual([
    `turn:${first.turn.id}`, `turn:${second.turn.id}`, `turn:${rewritten.turn.id}`,
  ]);
  expect(afterNewBatch.tasks.slice(0, 4)).toEqual(appended.tasks);
  expect(afterNewBatch.tasks.at(-1)).toEqual({
    id: "cross-one-implement", title: "Rewrite existing task", roleId: "dev", dependsOn: [], status: "planned",
  });
  expect(afterNewBatch.roles).toEqual(appended.roles);
  expect(await listGoals(lead.threadId)).toHaveLength(1);

  // A rejected plan (roles don't match the pre-created goal) can be corrected on a later turn.
  const retryLead = await createThread("group", "Retry lead");
  fixedKeys.set(retryLead.threadId, "retry-goal");
  const precreated = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId: retryLead.threadId,
    goalKey: "retry-goal",
    title: "Retry goal",
    roles: [{ key: "lead", title: "Lead" }],
  }) as { goal: TeamGoal };
  const retryBefore = readTrace(traceFile).filter((event) => event.event === "team-plan-flow").length;
  const rejected = await sendTurn(retryLead.threadId, `team-plan:${JSON.stringify(plan("retry-bad"))}`, "retry-1");
  await waitTerminal(retryLead.threadId, rejected.turn.id);
  flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(retryBefore + 1);
  expect(flowErrored(flows.at(-1)!)).toBe(true);
  expect((await getGoal(precreated.goal.id)).plan).toBeUndefined();
  expect((await getGoal(precreated.goal.id)).tasks).toEqual([]);

  const corrected = await sendTurn(retryLead.threadId, `team-plan:${JSON.stringify(leadOnlyPlan("retry-good"))}`, "retry-2");
  const correctedRun = await waitTerminal(retryLead.threadId, corrected.turn.id);
  flows = readTrace(traceFile).filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(retryBefore + 2);
  expect(flowErrored(flows.at(-1)!)).toBe(false);
  expect(receiptOf(flows.at(-1)!)).toMatchObject({ accepted: true, goalId: precreated.goal.id, status: "planned" });
  const repaired = await getGoal(precreated.goal.id);
  expect(repaired.plan).toMatchObject({
    source: `turn:${corrected.turn.id}`,
    status: "planned",
    turnId: corrected.turn.id,
    attemptId: correctedRun.attempts[0]?.id,
  });
  expect(repaired.roles).toEqual([
    expect.objectContaining({ key: "lead", title: "Lead", responsibility: "retry-good: lead the work" }),
  ]);
  expect(repaired.tasks).toEqual([
    { id: "retry-good-lead", title: "Lead the task", roleId: "lead", dependsOn: [], status: "planned" },
  ]);
  expect(await listGoals(retryLead.threadId)).toHaveLength(1);
}, 30_000);

test("effective local execution follows the scheduler (turn override, switchTarget, and local normalization), not workspace execution_instance_id", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-boundary-"));
  const traceFile = join(root, "trace.ndjson");
  const selected = new Set<string>();
  const selections: TeamPlanLeadInput[] = [];
  const selectLead: SelectLead = (input) => {
    selections.push(input);
    if (!selected.has(input.threadId)) return undefined;
    return {};
  };
  kernel = await bootAt(root, traceFile, selectLead);
  const lead = await createThread("group", "Boundary team lead");
  selected.add(lead.threadId);

  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET execution_instance_id = ? WHERE id = ?", ["remote-workspace", lead.workspaceId]);
  db.close();

  const localFirst = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(plan("boundary-local"))}`, "boundary-1");
  await waitTerminal(lead.threadId, localFirst.turn.id);
  expect(await listGoals(lead.threadId)).toHaveLength(1);
  let events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(1);
  expect(new Set(selections.map((entry) => entry.turnId))).toEqual(new Set([localFirst.turn.id]));

  const beforeRemote = {
    prompts: events.filter((event) => event.event === "prompt").length,
    flows: events.filter((event) => event.event === "team-plan-flow").length,
    sessions: events.filter((event) => event.event === "session/new").length,
    selectionTurns: new Set(selections.map((entry) => entry.turnId)),
  };
  const remoteTurn = await sendTurn(
    lead.threadId,
    `team-plan:${JSON.stringify(plan("boundary-remote-turn"))}`,
    "boundary-2",
    { target: { agent: "mock", executionInstanceId: "remote-agent-host" } },
  );
  await waitTerminal(lead.threadId, remoteTurn.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "prompt")).toHaveLength(beforeRemote.prompts);
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(beforeRemote.flows);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(beforeRemote.sessions);
  expect(new Set(selections.map((entry) => entry.turnId))).toEqual(beforeRemote.selectionTurns);
  expect(await listGoals(lead.threadId)).toHaveLength(1);

  const current = await kernel.rpc.dispatch("threads.get", {
    instanceId: INSTANCE,
    threadId: lead.threadId,
  }) as { thread: { revision: number } };
  await kernel.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE,
    threadId: lead.threadId,
    expectedRevision: current.thread.revision,
    target: { agent: "mock", executionInstanceId: "remote-agent-host" },
  });
  const remoteSwitchTurn = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(plan("boundary-remote-switch"))}`, "boundary-3");
  await waitTerminal(lead.threadId, remoteSwitchTurn.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "prompt")).toHaveLength(beforeRemote.prompts);
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(beforeRemote.flows);
  expect(new Set(selections.map((entry) => entry.turnId))).toEqual(beforeRemote.selectionTurns);
  expect(await listGoals(lead.threadId)).toHaveLength(1);

  const db2 = new Database(join(root, "xacpx.sqlite"));
  db2.run("UPDATE threads SET execution_instance_id = ?, switch_target_json = NULL WHERE id = ?", ["local", lead.threadId]);
  db2.close();
  const normalizedLocal = await sendTurn(lead.threadId, `team-plan:${JSON.stringify(plan("boundary-local-legacy"))}`, "boundary-4");
  await waitTerminal(lead.threadId, normalizedLocal.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(beforeRemote.flows + 1);
  expect(new Set(selections.map((entry) => entry.turnId))).toEqual(new Set([...beforeRemote.selectionTurns, normalizedLocal.turn.id]));
  expect(selections.find((entry) => entry.turnId === normalizedLocal.turn.id)).toMatchObject({
    threadId: lead.threadId,
    memberId: lead.memberId,
    memberRole: "lead",
    threadKind: "group",
    agent: "mock",
    turnId: normalizedLocal.turn.id,
  });
  const goals = await listGoals(lead.threadId);
  expect(goals).toHaveLength(2);
  expect(goals.some((goal) => goal.plan?.turnId === normalizedLocal.turn.id)).toBe(true);
}, 30_000);
