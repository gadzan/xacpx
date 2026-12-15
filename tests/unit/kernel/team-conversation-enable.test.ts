import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";

import { afterEach, expect, test } from "bun:test";

import { buildApp } from "../../../src/main";
import { MessageChannelRegistry } from "../../../src/channels/channel-registry";
import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";

const INSTANCE = "local-team-conv";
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

type TraceEvent = {
  event: string;
  pid?: number;
  sessionId?: string;
  mcpServers?: Array<{ type?: string; name?: string }>;
  text?: string;
  contextGenerated?: boolean;
  contextRoster?: string | null;
  history?: Array<{ role: string; text: string }>;
  error?: unknown;
  stage?: string;
  failed?: boolean;
  call?: { content?: Array<{ text?: string }>; error?: unknown; isError?: boolean };
  list?: unknown;
  result?: unknown;
};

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

async function bootAt(stateDir: string, traceFile: string, agentArgs: string[] = []): Promise<BootedXacpxKernel> {
  mkdirSync(join(stateDir, "home"), { recursive: true });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir,
    dbPath: join(stateDir, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(stateDir, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, traceFile, "--persist-sessions", ...agentArgs] } },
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

async function createThread(): Promise<{ threadId: string; revision: number }> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "mock",
    workspace: "home",
    title: "Conversation lead",
  }) as { thread: { id: string; revision: number } };
  return { threadId: created.thread.id, revision: created.thread.revision };
}

function makePrivateBotThread(threadId: string, workspaceId = "ws_private"): void {
  const path = join(root, "private", "bot-a");
  mkdirSync(path, { recursive: true });
  const db = new Database(join(root, "xacpx.sqlite"));
  const timestamp = new Date().toISOString();
  db.run(
    "INSERT INTO workspaces(id, name, path, kind, created_at, updated_at) VALUES (?, ?, ?, 'dedicated', ?, ?)",
    [workspaceId, "Private Bot project", path, timestamp, timestamp],
  );
  const row = db.query("SELECT policy_json FROM threads WHERE id = ?").get(threadId) as { policy_json: string };
  const policy = JSON.parse(row.policy_json) as Record<string, unknown>;
  const settings = policy.settings && typeof policy.settings === "object" && !Array.isArray(policy.settings)
    ? policy.settings as Record<string, unknown>
    : {};
  policy.settings = { ...settings, botWorkspace: { managed: true, workspaceId, path } };
  db.run(
    "UPDATE threads SET kind = 'direct', workspace_id = ?, policy_json = ? WHERE id = ?",
    [workspaceId, JSON.stringify(policy), threadId],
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

async function sendTurn(threadId: string, text: string, requestId: string): Promise<{ turn: { id: string; state?: string } }> {
  return await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text,
    requestId,
  }) as { turn: { id: string; state?: string } };
}

async function waitTerminal(threadId: string, runId: string, instanceId = INSTANCE): Promise<{ turn: { state: string; status?: string }; attempts: Array<{ id: string }> }> {
  for (let attempt = 0; attempt < 4000; attempt += 1) {
    const result = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId,
      threadId,
      runId,
    }) as { turn: { state: string; status?: string }; attempts: Array<{ id: string }> };
    if (result.turn.state === "terminal") return result;
    await Bun.sleep(5);
  }
  throw new Error(`turn did not become terminal: ${threadId}/${runId}`);
}

async function setTeamMode(
  threadId: string,
  enabled: boolean,
  extra: Record<string, unknown> = {},
): Promise<{ revision: number; settings?: { teamMode?: boolean; teamWorkspaceId?: unknown } }> {
  const current = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId }) as {
    thread: { revision: number; settings?: { teamMode?: boolean } };
  };
  const updated = await kernel!.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId,
    expectedRevision: current.thread.revision,
    settings: { teamMode: enabled, ...extra },
  }) as { thread: { revision: number; settings?: { teamMode?: boolean; teamWorkspaceId?: unknown } } };
  return updated.thread;
}

async function listGoals(leadThreadId: string): Promise<TeamGoal[]> {
  const result = await kernel!.rpc.dispatch("plugin.team.goal.list", {
    instanceId: INSTANCE,
    leadThreadId,
  }) as { goals: TeamGoal[] };
  return result.goals;
}

function hasTeamServer(event: TraceEvent): boolean {
  return Array.isArray(event.mcpServers) && event.mcpServers.some((server) => server.name === "team");
}

function flowAccepted(flow: TraceEvent | undefined): boolean {
  if (!flow || flow.error || flow.stage === "initialize" || flow.call?.error || flow.call?.isError === true) return false;
  return true;
}

function readTextTree(dir: string): string {
  let text = "";
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) text += readTextTree(path);
    else text += readFileSync(path, "utf8");
  }
  return text;
}

test("default boot: an original conversation is team-ready with zero switches; normal Q&A stays untouched, ACP history is preserved, and explicit teamMode:false withdraws the tool", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-conv-enable-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId, revision } = await createThread();

  // First turn: default-ready conversation gets the team server without any settings write.
  const warmup = await sendTurn(threadId, "ordinary question before any team switch", "warmup-1");
  await waitTerminal(threadId, warmup.turn.id);
  let events = readTrace(traceFile);
  const initialNew = events.find((event) => event.event === "session/new");
  expect(initialNew).toBeDefined();
  expect(hasTeamServer(initialNew!)).toBe(true);
  const initialSessionId = initialNew!.sessionId;
  const initialPid = initialNew!.pid;
  expect(initialSessionId).toBeTruthy();
  // Normal Q&A does not call the plan tool and writes no goal.
  expect(events.filter((event) => event.event === "team-plan-flow")).toHaveLength(0);
  expect(await listGoals(threadId)).toHaveLength(0);
  const firstPrompt = events.filter((event) => event.event === "prompt").at(-1);
  expect(firstPrompt?.text).toBe("ordinary question before any team switch");
  expect(firstPrompt?.text).not.toContain("Turn marker:");
  expect(firstPrompt?.contextGenerated).toBe(true);

  // The team tool is already usable on the same warm conversation with no opt-in CAS.
  const enabled = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("warm-enabled"))}`, "enabled-1");
  await waitTerminal(threadId, enabled.turn.id);
  events = readTrace(traceFile);
  const enabledFlows = events.filter((event) => event.event === "team-plan-flow");
  expect(enabledFlows).toHaveLength(1);
  expect(flowAccepted(enabledFlows[0])).toBe(true);
  const goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  expect(goals[0]?.plan).toMatchObject({ source: `turn:${enabled.turn.id}`, turnId: enabled.turn.id });
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(["warm-enabled-implement", "warm-enabled-review"]);

  // Same warm ACP session is reused (no new process or attach) and keeps history.
  expect(events.filter((event) => event.event === "session/resume" || event.event === "session/load")).toHaveLength(0);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const enabledPids = new Set(events.map((event) => event.pid).filter((pid) => pid !== undefined));
  expect(enabledPids.size).toBeLessThanOrEqual(2);

  // Unchanged state: another turn reuses the same agent process and does not rotate again.
  const history = await sendTurn(threadId, "history-check:", "history-1");
  await waitTerminal(threadId, history.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/resume" || event.event === "session/load")).toHaveLength(0);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const lastHistory = events.filter((event) => event.event === "history-check").at(-1);
  expect(lastHistory?.history?.some((entry) => entry.role === "user" && entry.text.includes("ordinary question before any team switch"))).toBe(true);
  expect(lastHistory?.history?.some((entry) => entry.role === "user" && entry.text.includes("warm-enabled"))).toBe(true);
  const stablePids = new Set(events.map((event) => event.pid).filter((pid) => pid !== undefined));
  expect(stablePids.size).toBeLessThanOrEqual(2);

  // Stale CAS is still rejected when the user explicitly opts out.
  const stale = await kernel.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId,
    expectedRevision: revision - 1,
    settings: { teamMode: false },
  }).catch((error) => error);
  expect(stale).toMatchObject({ code: "revision-conflict" });

  // Explicit opt-out via CAS: next turn withdraws the tool on the same warm session and records nothing new.
  const disabledThread = await setTeamMode(threadId, false);
  expect(disabledThread.settings?.teamMode).toBe(false);
  const disabled = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("after-disable"))}`, "disabled-1");
  await waitTerminal(threadId, disabled.turn.id);
  events = readTrace(traceFile);
  const detachEvents = events.filter((event) => event.event === "session/resume" || event.event === "session/load");
  expect(detachEvents).toHaveLength(1);
  expect(detachEvents[0]?.sessionId).toBe(initialSessionId);
  expect(hasTeamServer(detachEvents[0]!)).toBe(false);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const afterDisableFlows = events.filter((event) => event.event === "team-plan-flow");
  expect(afterDisableFlows).toHaveLength(1);
  const disabledResult = events.filter((event) => event.event === "prompt").at(-1);
  expect(disabledResult?.text).toContain("after-disable");
  const goalsAfterDisable = await listGoals(threadId);
  expect(goalsAfterDisable).toHaveLength(1);
  expect(goalsAfterDisable[0]?.plan?.source).toBe(`turn:${enabled.turn.id}`);
  expect(goalsAfterDisable[0]?.tasks.map((task) => task.id)).toEqual(["warm-enabled-implement", "warm-enabled-review"]);

  // Unchanged disabled state does not cold start again, and prior ACP history is still intact.
  const stillDisabled = await sendTurn(threadId, "history-check:", "history-2");
  await waitTerminal(threadId, stillDisabled.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/resume" || event.event === "session/load")).toHaveLength(1);
  const tailHistory = events.filter((event) => event.event === "history-check").at(-1);
  expect(tailHistory?.history?.some((entry) => entry.role === "user" && entry.text.includes("ordinary question before any team switch"))).toBe(true);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  expect(initialPid).toBeDefined();
  const readThread = await kernel.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId }) as {
    thread: { settings?: { teamMode?: boolean } };
  };
  expect(readThread.thread.settings?.teamMode).toBe(false);
}, 30_000);

test("enabling during an active turn does not interrupt the current answer or clear the queue, and the next turn gets the tool", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-conv-active-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();

  // Explicitly opt out so the warm session starts without the team server.
  await setTeamMode(threadId, false);
  const warmup = await sendTurn(threadId, "warmup active", "active-warmup");
  await waitTerminal(threadId, warmup.turn.id);

  // Start an active turn that stays open long enough to toggle settings and queue another turn.
  const active = await sendTurn(
    threadId,
    `team-plan-hold:${JSON.stringify({ delayMs: 260, arguments: plan("during-active") })}`,
    "active-1",
  );
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "team-plan-hold-scheduled"));
  const queued = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("queued-next"))}`, "active-2");
  await setTeamMode(threadId, true);

  // The current answer completes normally without the newly enabled tool mid-answer.
  const activeRun = await waitTerminal(threadId, active.turn.id);
  expect(activeRun.turn.state).toBe("terminal");
  const afterActive = readTrace(traceFile);
  expect(afterActive.filter((event) => event.event === "team-plan-hold-result").some((event) => {
    const result = event.result as { ok?: boolean; error?: string } | undefined;
    return result?.ok === false && result.error === "NO_TEAM_SERVER";
  })).toBe(true);

  // The queued turn was not cleared and runs next with the tool enabled.
  const queuedRun = await waitTerminal(threadId, queued.turn.id);
  expect(queuedRun.turn.state).toBe("terminal");
  const events = readTrace(traceFile);
  const flows = events.filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(1);
  expect(flowAccepted(flows[0])).toBe(true);
  const goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  expect(goals[0]?.plan).toMatchObject({ source: `turn:${queued.turn.id}`, turnId: queued.turn.id });
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(["queued-next-implement", "queued-next-review"]);
  const prompts = events.filter((event) => event.event === "prompt");
  expect(prompts.some((event) => event.text?.includes("queued-next"))).toBe(true);
}, 30_000);

test("a failed team attach leaves normal chat usable, and disabling never writes through the old tool", async () => {
  for (const mode of ["resume", "load"] as const) {
    root = mkdtempSync(join(tmpdir(), `xacpx-team-toggle-fail-${mode}-`));
    const traceFile = join(root, "trace.ndjson");
    kernel = await bootAt(root, traceFile, ["--fail-attach-at=1", ...(mode === "load" ? ["--load-only"] : [])]);
    const { threadId } = await createThread();
    await setTeamMode(threadId, false);
    const warm = await sendTurn(threadId, `warm before failed ${mode}`, `toggle-warm-${mode}`);
    await waitTerminal(threadId, warm.turn.id);
    const warmEvents = readTrace(traceFile);
    const warmSession = warmEvents.find((event) => event.event === "session/new");
    expect(warmSession?.sessionId).toBeTruthy();
    const warmPid = warmSession?.pid;

    await setTeamMode(threadId, true);
    const failedEnable = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("failed-enable"))}`, `toggle-enable-${mode}`);
    await waitTerminal(threadId, failedEnable.turn.id);
    let events = readTrace(traceFile);
    expect(events.some((event) => event.event === `session/${mode}` && event.failed === true)).toBe(true);
    expect(await listGoals(threadId)).toHaveLength(0);
    expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
    expect(events.filter((event) => event.event === "prompt" && event.text?.includes("failed-enable"))).toHaveLength(1);

    const disabled = await setTeamMode(threadId, false);
    expect(disabled.settings?.teamMode).toBe(false);
    const normal = await sendTurn(threadId, "normal message after a failed team toggle", `toggle-normal-${mode}`);
    await waitTerminal(threadId, normal.turn.id);
    events = readTrace(traceFile);
    expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
    const lastPrompt = events.filter((event) => event.event === "prompt").at(-1);
    expect(lastPrompt?.text).toContain("normal message after a failed team toggle");
    expect(lastPrompt?.pid).toBe(warmPid);
    expect(await listGoals(threadId)).toHaveLength(0);

    await kernel.stop();
    kernel = undefined;
    await cleanupState(root);
    root = "";
  }
}, 30_000);

test("disabling after a failed detach keeps chat on the same session and rejects stale tool writes", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-toggle-detach-"));
  const traceFile = join(root, "trace.ndjson");
  // The first attach enables team; the second attach attempts to detach it and fails.
  kernel = await bootAt(root, traceFile, ["--fail-attach-at=2"]);
  const { threadId } = await createThread();
  await setTeamMode(threadId, false);
  const warm = await sendTurn(threadId, "warm before enabling team", "detach-warm");
  await waitTerminal(threadId, warm.turn.id);
  await setTeamMode(threadId, true);
  const enabled = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("before-detach"))}`, "detach-enable");
  await waitTerminal(threadId, enabled.turn.id);
  const before = await listGoals(threadId);
  expect(before).toHaveLength(1);
  expect(before[0]?.tasks.map((task) => task.id)).toEqual(["before-detach-implement", "before-detach-review"]);
  const beforeDisable = readTrace(traceFile);
  const attach = beforeDisable.filter((event) => event.event === "session/resume" || event.event === "session/load").at(-1);
  expect(attach).toBeDefined();
  const currentPid = attach?.pid;

  await setTeamMode(threadId, false);
  const hold = await sendTurn(threadId, `team-plan-hold:${JSON.stringify({ delayMs: 160, arguments: plan("after-detach") })}`, "detach-hold");
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "team-plan-hold-scheduled"));
  await waitTerminal(threadId, hold.turn.id);
  const events = readTrace(traceFile);
  expect(events.some((event) => (event.event === "session/resume" || event.event === "session/load") && event.failed === true)).toBe(true);
  const holdResult = events.filter((event) => event.event === "team-plan-hold-result").at(-1);
  expect(JSON.stringify(holdResult ?? {})).toContain("team_plan_denied");
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const prompts = events.filter((event) => event.event === "prompt");
  expect(prompts.filter((event) => event.text?.includes("after-detach"))).toHaveLength(1);
  const goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  expect(goals[0]?.plan).toMatchObject({ source: `turn:${enabled.turn.id}` });
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(["before-detach-implement", "before-detach-review"]);
  expect(prompts.at(-1)?.pid).toBe(currentPid);
}, 30_000);

test("a private Bot uses exactly one saved public project and closes on invalid selections", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-private-project-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();
  makePrivateBotThread(threadId);
  addPublicWorkspace("ws_public", "Public project");

  const warm = await sendTurn(threadId, "warm private Bot", "private-warm");
  await waitTerminal(threadId, warm.turn.id);
  await setTeamMode(threadId, true);
  const unselected = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("needs-project"))}`, "private-unselected");
  await waitTerminal(threadId, unselected.turn.id);
  expect(await listGoals(threadId)).toHaveLength(0);
  let events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  expect(hasTeamServer(events.find((event) => event.event === "session/new")!)).toBe(false);

  await setTeamMode(threadId, true, { teamWorkspaceId: "ws_public" });
  const selected = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("private-selected"))}`, "private-selected");
  await waitTerminal(threadId, selected.turn.id);
  let goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  expect(goals[0]?.executionWorkspaceId).toBe("ws_public");
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(["private-selected-implement", "private-selected-review"]);
  const internalThreads = goals[0]?.roles.flatMap((role) => role.executionThreadId ? [role.executionThreadId] : []) ?? [];
  expect(internalThreads.length).toBeGreaterThan(0);
  for (const roleThreadId of internalThreads) {
    const roleThread = await kernel.rpc.dispatch("threads.get", {
      instanceId: INSTANCE,
      threadId: roleThreadId,
    }) as { thread: { workspaceId: string } };
    expect(roleThread.thread.workspaceId).toBe("ws_public");
  }

  // Same saved target across the next round; prior batch is untouched.
  const continuation = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("private-continuation"))}`, "private-continuation");
  await waitTerminal(threadId, continuation.turn.id);
  goals = await listGoals(threadId);
  expect(goals[0]?.executionWorkspaceId).toBe("ws_public");
  expect(goals[0]?.plan).toMatchObject({ source: `turn:${continuation.turn.id}` });
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual([
    "private-selected-implement",
    "private-selected-review",
    "private-continuation-implement",
    "private-continuation-review",
  ]);
  const retainedTaskIds = goals[0]?.tasks.map((task) => task.id) ?? [];
  const retainedPlans = goals[0]?.plans?.map((batch) => batch.source) ?? [];

  // A missing selected project is unavailable, not a fallback; no new writes.
  await setTeamMode(threadId, true, { teamWorkspaceId: "ws_missing" });
  const missing = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("missing-project"))}`, "private-missing");
  await waitTerminal(threadId, missing.turn.id);
  goals = await listGoals(threadId);
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(retainedTaskIds);
  expect(goals[0]?.plans?.map((batch) => batch.source) ?? []).toEqual(retainedPlans);

  // The private root and any non-public workspace are equally unusable as a selection.
  await setTeamMode(threadId, true, { teamWorkspaceId: "ws_private" });
  const privateSelection = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("private-root"))}`, "private-root");
  await waitTerminal(threadId, privateSelection.turn.id);
  goals = await listGoals(threadId);
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(retainedTaskIds);
  expect(goals[0]?.plans?.map((batch) => batch.source) ?? []).toEqual(retainedPlans);
}, 30_000);

test("a per-attempt turn marker rejects an old late plan call during a newer active round with zero writes", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-marker-late-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();
  await setTeamMode(threadId, true);
  const barrierFile = join(root, "release-old-call");
  const firstText = `team-plan-after:${JSON.stringify({ delayMs: 20, barrierFile, arguments: plan("old-round") })}`;
  const first = await sendTurn(threadId, firstText, "marker-1");
  await waitTerminal(threadId, first.turn.id);
  expect(await listGoals(threadId)).toHaveLength(0);

  const secondText = `team-plan-hold:${JSON.stringify({ delayMs: 600, arguments: plan("new-round") })}`;
  const second = await sendTurn(threadId, secondText, "marker-2");
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "team-plan-hold-scheduled"));
  // Deterministic barrier: the old turn's delayed request is released while the
  // newer turn is active, carrying the marker from its own prompt only.
  writeFileSync(barrierFile, "go");
  const eventsAfterLate = await waitTrace(traceFile, (events) => events.some((event) => event.event === "team-plan-late"));
  const late = eventsAfterLate.filter((event) => event.event === "team-plan-late").at(-1);
  expect(JSON.stringify(late?.result ?? {})).toContain("turn-marker");
  expect(await listGoals(threadId)).toHaveLength(0);

  await waitTerminal(threadId, second.turn.id);
  const goals = await listGoals(threadId);
  expect(goals).toHaveLength(1);
  expect(goals[0]?.plan).toMatchObject({ source: `turn:${second.turn.id}` });
  expect(goals[0]?.tasks.map((task) => task.id)).toEqual(["new-round-implement", "new-round-review"]);

  const events = readTrace(traceFile);
  const flows = events.filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(2);
  expect(flows.filter(flowAccepted)).toHaveLength(1);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const prompts = events.filter((event) => event.event === "prompt");
  expect(prompts).toHaveLength(2);
  expect(prompts[0]?.text).toBe(firstText);
  expect(prompts[1]?.text).toContain(secondText);
  expect(prompts.every((event) => !event.text?.includes("Turn marker:"))).toBe(true);
  const pids = new Set(events.map((event) => event.pid).filter((pid) => pid !== undefined));
  expect(pids.size).toBe(1);
  const persisted = readTextTree(root);
  expect(persisted).not.toContain("Turn marker:");
  expect(JSON.stringify(goals)).not.toContain("Turn marker:");
}, 30_000);

test("a late plan call arriving after its turn ended writes nothing", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-marker-ended-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();
  await setTeamMode(threadId, true);
  const turn = await sendTurn(threadId, `team-plan-after:${JSON.stringify({ delayMs: 80, arguments: plan("after-ended") })}`, "ended-1");
  await waitTerminal(threadId, turn.turn.id);
  const events = await waitTrace(traceFile, (seen) => seen.some((event) => event.event === "team-plan-late"));
  const late = events.filter((event) => event.event === "team-plan-late").at(-1);
  expect(JSON.stringify(late?.result ?? {})).toContain("team_plan_denied");
  expect(await listGoals(threadId)).toHaveLength(0);
}, 30_000);

test("demoting the Lead during an active turn denies its plan call with zero writes", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-marker-demote-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();
  await setTeamMode(threadId, true);
  const hold = await sendTurn(threadId, `team-plan-hold:${JSON.stringify({ delayMs: 160, arguments: plan("demoted") })}`, "demote-1");
  await waitTrace(traceFile, (events) => events.some((event) => event.event === "team-plan-hold-scheduled"));
  const participants = await kernel.rpc.dispatch("participants.list", {
    instanceId: INSTANCE,
    threadId,
  }) as { members: Array<{ id: string; role?: string }> };
  const lead = participants.members.find((member) => member.role === "lead");
  expect(lead).toBeDefined();
  await kernel.rpc.dispatch("participants.mutate", {
    instanceId: INSTANCE,
    threadId,
    action: "update",
    participantId: lead!.id,
    role: "member",
  });
  await waitTerminal(threadId, hold.turn.id);
  const events = readTrace(traceFile);
  const result = events.filter((event) => event.event === "team-plan-hold-result").at(-1);
  expect(JSON.stringify(result ?? {})).toContain("team_plan_denied");
  expect(await listGoals(threadId)).toHaveLength(0);
}, 30_000);

test("restart control keeps earlier batches and requires a fresh marker for the new round", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-marker-restart-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();
  await setTeamMode(threadId, true);
  const first = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("before-restart"))}`, "restart-1");
  await waitTerminal(threadId, first.turn.id);
  const before = await listGoals(threadId);
  expect(before).toHaveLength(1);
  expect(before[0]?.plan).toMatchObject({ source: `turn:${first.turn.id}` });
  expect(before[0]?.tasks.map((task) => task.id)).toEqual(["before-restart-implement", "before-restart-review"]);

  await kernel.stop();
  kernel = await bootAt(root, traceFile);
  const second = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("after-restart"))}`, "restart-2");
  await waitTerminal(threadId, second.turn.id);
  const after = await listGoals(threadId);
  expect(after).toHaveLength(1);
  expect(after[0]?.plan).toMatchObject({ source: `turn:${second.turn.id}` });
  expect(after[0]?.tasks.map((task) => task.id)).toEqual([
    "before-restart-implement",
    "before-restart-review",
    "after-restart-implement",
    "after-restart-review",
  ]);
}, 30_000);

test("main.ts buildApp default boot reaches conversation opt-in with no extra teamPlan option", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-conv-main-"));
  const traceFile = join(root, "trace.ndjson");
  const configPath = join(root, "config.json");
  const statePath = join(root, "state.json");
  const homeDir = join(root, "home");
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(configPath, JSON.stringify({
    transport: { type: "acpx-bridge", permissionMode: "approve-all" },
    agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, traceFile, "--persist-sessions"] } },
    workspaces: { home: { cwd: homeDir } },
    channels: [],
  }));
  const app = await buildApp({ configPath, statePath } as never, {
    channel: new MessageChannelRegistry([]) as never,
  });
  try {
    expect(app.kernel).toBeDefined();
    kernel = app.kernel!;
    const localInstance = "local";
    const created = await kernel.rpc.dispatch("threads.create", {
      instanceId: localInstance,
      kind: "group",
      agent: "mock",
      workspace: "home",
      title: "Production conversation",
    }) as { thread: { id: string; revision: number } };
    const threadId = created.thread.id;
    // First turn already has the team tool by default; no settings CAS needed.
    const enabledTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: localInstance,
      threadId,
      text: `team-plan:${JSON.stringify(plan("main-enabled"))}`,
      requestId: "main-enabled",
    }) as { turn: { id: string } };
    await waitTerminal(threadId, enabledTurn.turn.id, localInstance);
    const events = readTrace(traceFile);
    const flows = events.filter((event) => event.event === "team-plan-flow");
    expect(flows).toHaveLength(1);
    expect(flowAccepted(flows[0])).toBe(true);
    const listed = await kernel.rpc.dispatch("plugin.team.goal.list", {
      instanceId: localInstance,
      leadThreadId: threadId,
    }) as { goals: TeamGoal[] };
    expect(listed.goals).toHaveLength(1);
    expect(listed.goals[0]?.plan).toMatchObject({ turnId: enabledTurn.turn.id });
    expect(listed.goals[0]?.tasks.map((task) => task.id)).toEqual(["main-enabled-implement", "main-enabled-review"]);
  } finally {
    await app.dispose();
    kernel = undefined;
  }
}, 30_000);
