import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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
  history?: Array<{ role: string; text: string }>;
  error?: unknown;
  stage?: string;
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

async function setTeamMode(threadId: string, enabled: boolean): Promise<{ revision: number; settings?: { teamMode?: boolean } }> {
  const current = await kernel!.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId }) as {
    thread: { revision: number; settings?: { teamMode?: boolean } };
  };
  const updated = await kernel!.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId,
    expectedRevision: current.thread.revision,
    settings: { teamMode: enabled },
  }) as { thread: { revision: number; settings?: { teamMode?: boolean } } };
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

test("default boot: an original conversation opts into team via thread settings CAS; a warm session gains the tool next turn, preserves ACP history, and loses the tool after disabling", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-conv-enable-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId, revision } = await createThread();

  // First turn: ordinary warm session with no team server.
  const warmup = await sendTurn(threadId, "warmup before opt-in", "warmup-1");
  await waitTerminal(threadId, warmup.turn.id);
  let events = readTrace(traceFile);
  const initialNew = events.find((event) => event.event === "session/new");
  expect(initialNew).toBeDefined();
  expect(hasTeamServer(initialNew!)).toBe(false);
  const initialSessionId = initialNew!.sessionId;
  const initialPid = initialNew!.pid;
  expect(initialSessionId).toBeTruthy();

  // Authorized thread settings CAS is the opt-in shape; stale CAS is rejected.
  const stale = await kernel.rpc.dispatch("threads.update", {
    instanceId: INSTANCE,
    threadId,
    expectedRevision: revision - 1,
    settings: { teamMode: true },
  }).catch((error) => error);
  expect(stale).toMatchObject({ code: "revision-conflict" });
  const enabledThread = await setTeamMode(threadId, true);
  expect(enabledThread.settings?.teamMode).toBe(true);
  const readThread = await kernel.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId }) as {
    thread: { settings?: { teamMode?: boolean } };
  };
  expect(readThread.thread.settings?.teamMode).toBe(true);

  // Next turn on the same warm conversation gets the tool and a real plan is recorded.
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

  // The warm ACP session was resumed with the team server, not rebuilt per turn, and kept its ACP history.
  const attachEvents = events.filter((event) => event.event === "session/resume" || event.event === "session/load");
  expect(attachEvents).toHaveLength(1);
  expect(attachEvents[0]?.sessionId).toBe(initialSessionId);
  expect(hasTeamServer(attachEvents[0]!)).toBe(true);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const enabledPids = new Set(events.map((event) => event.pid).filter((pid) => pid !== undefined));
  expect(enabledPids.size).toBeLessThanOrEqual(2);

  // Unchanged state: another turn reuses the same agent process and does not rotate again.
  const history = await sendTurn(threadId, "history-check:", "history-1");
  await waitTerminal(threadId, history.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/resume" || event.event === "session/load")).toHaveLength(1);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const lastHistory = events.filter((event) => event.event === "history-check").at(-1);
  expect(lastHistory?.history?.some((entry) => entry.role === "user" && entry.text.includes("warmup before opt-in"))).toBe(true);
  expect(lastHistory?.history?.some((entry) => entry.role === "user" && entry.text.includes("warm-enabled"))).toBe(true);
  const stablePids = new Set(events.map((event) => event.pid).filter((pid) => pid !== undefined));
  expect(stablePids.size).toBeLessThanOrEqual(2);

  // Disable via CAS: next turn withdraws the tool on the same warm conversation, records nothing new.
  const disabledThread = await setTeamMode(threadId, false);
  expect(disabledThread.settings?.teamMode).toBe(false);
  const disabled = await sendTurn(threadId, `team-plan:${JSON.stringify(plan("after-disable"))}`, "disabled-1");
  await waitTerminal(threadId, disabled.turn.id);
  events = readTrace(traceFile);
  const detachEvents = events.filter((event) => event.event === "session/resume" || event.event === "session/load");
  expect(detachEvents).toHaveLength(2);
  expect(detachEvents[1]?.sessionId).toBe(initialSessionId);
  expect(hasTeamServer(detachEvents[1]!)).toBe(false);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  const afterDisableFlows = events.filter((event) => event.event === "team-plan-flow");
  expect(afterDisableFlows).toHaveLength(1);
  const goalsAfterDisable = await listGoals(threadId);
  expect(goalsAfterDisable).toHaveLength(1);
  expect(goalsAfterDisable[0]?.plan?.source).toBe(`turn:${enabled.turn.id}`);
  expect(goalsAfterDisable[0]?.tasks.map((task) => task.id)).toEqual(["warm-enabled-implement", "warm-enabled-review"]);

  // Unchanged disabled state does not cold start again, and prior ACP history is still intact.
  const stillDisabled = await sendTurn(threadId, "history-check:", "history-2");
  await waitTerminal(threadId, stillDisabled.turn.id);
  events = readTrace(traceFile);
  expect(events.filter((event) => event.event === "session/resume" || event.event === "session/load")).toHaveLength(2);
  const tailHistory = events.filter((event) => event.event === "history-check").at(-1);
  expect(tailHistory?.history?.some((entry) => entry.role === "user" && entry.text.includes("warmup before opt-in"))).toBe(true);
  expect(events.filter((event) => event.event === "session/new")).toHaveLength(1);
  expect(initialPid).toBeDefined();
}, 30_000);

test("enabling during an active turn does not interrupt the current answer or clear the queue, and the next turn gets the tool", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-conv-active-"));
  const traceFile = join(root, "trace.ndjson");
  kernel = await bootAt(root, traceFile);
  const { threadId } = await createThread();

  // Warm the session without team mode.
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
    const createdTurn = await kernel.rpc.dispatch("turns.send", {
      instanceId: localInstance,
      threadId,
      text: "warm main.ts",
      requestId: "main-warm",
    }) as { turn: { id: string } };
    await waitTerminal(threadId, createdTurn.turn.id, localInstance);
    const current = await kernel.rpc.dispatch("threads.get", {
      instanceId: localInstance,
      threadId,
    }) as { thread: { revision: number } };
    await kernel.rpc.dispatch("threads.update", {
      instanceId: localInstance,
      threadId,
      expectedRevision: current.thread.revision,
      settings: { teamMode: true },
    });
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
