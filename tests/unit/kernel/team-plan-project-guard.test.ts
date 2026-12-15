import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import type { TeamGoal } from "../../../src/kernel/plugins/team/ids";
import type { TeamPlanLeadInput, TeamPlanLeadSelection } from "../../../src/kernel/team-plan-host";

const INSTANCE = "local-team-plan-guard";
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

type TraceEvent = { event: string; error?: unknown; stage?: string; call?: { content?: Array<{ text?: string }>; error?: unknown; isError?: boolean } };

function flowErrored(flow: TraceEvent | undefined): boolean {
  if (!flow) return false;
  return Boolean(flow.error) || flow.stage === "initialize"
    || Boolean(flow.call?.error) || flow.call?.isError === true;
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

test("existing goal project is revalidated before redraw/plan attach and can retry after restore", async () => {
  root = mkdtempSync(join(tmpdir(), "xacpx-team-plan-guard-"));
  const traceFile = join(root, "trace.ndjson");
  let projectWorkspaceId = "";
  const selectLead: (input: TeamPlanLeadInput) => TeamPlanLeadSelection | undefined = () => ({
    goalKey: "guard-goal",
    title: "Guarded goal",
    workspaceId: projectWorkspaceId,
  });
  mkdirSync(join(root, "home"), { recursive: true });
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, traceFile] } },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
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
  kernel = await bootXacpxKernel(options);

  const cwd = join(root, "host-project");
  mkdirSync(cwd, { recursive: true });
  const workspace = await kernel.rpc.dispatch("workspaces.mutate", {
    instanceId: INSTANCE,
    action: "create",
    name: "host-project",
    cwd,
  }) as { workspace: { id: string } };
  projectWorkspaceId = workspace.workspace.id;

  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "group",
    agent: "mock",
    workspace: "home",
    title: "Lead session",
  }) as { thread: { id: string } };
  const leadThreadId = created.thread.id;

  const precreated = await kernel.rpc.dispatch("plugin.team.goal.ensure", {
    instanceId: INSTANCE,
    leadThreadId,
    goalKey: "guard-goal",
    title: "Guarded goal",
    workspaceId: projectWorkspaceId,
    roles: [
      { key: "lead", title: "Lead" },
      { key: "dev", title: "Developer" },
    ],
  }) as { goal: TeamGoal };
  expect(precreated.goal.plan).toBeUndefined();
  expect(precreated.goal.tasks).toEqual([]);
  const originalRoles = precreated.goal.roles.map((role) => ({ key: role.key, executionThreadId: role.executionThreadId }));
  expect(originalRoles.every((role) => typeof role.executionThreadId === "string")).toBe(true);
  const countTeamThreads = async (): Promise<number> => {
    const listed = await kernel!.rpc.dispatch("threads.list", { instanceId: INSTANCE, usage: "team-internal", limit: 200 }) as { items: unknown[] };
    return listed.items.length;
  };
  const teamThreadsBefore = await countTeamThreads();
  expect(teamThreadsBefore).toBe(2);

  // Make the already-selected project private/dedicated; existing goal stays readable.
  const db = new Database(join(root, "xacpx.sqlite"));
  db.run("UPDATE workspaces SET kind = 'dedicated' WHERE id = ?", [projectWorkspaceId]);
  db.close();

  const blocked = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId: leadThreadId,
    text: `team-plan:${JSON.stringify(plan("blocked"))}`,
    requestId: "guard-blocked",
  }) as { turn: { id: string } };
  await waitTerminal(leadThreadId, blocked.turn.id);
  const trace = readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as TraceEvent);
  const flows = trace.filter((event) => event.event === "team-plan-flow");
  expect(flows).toHaveLength(1);
  expect(flowErrored(flows[0])).toBe(true);

  // Zero plan/task/project writes and zero new execution threads; the existing goal remains queryable.
  const afterBlocked = await kernel.rpc.dispatch("plugin.team.goal.get", {
    instanceId: INSTANCE,
    goalId: precreated.goal.id,
  }) as { goal: TeamGoal };
  expect(afterBlocked.goal.plan).toBeUndefined();
  expect(afterBlocked.goal.tasks).toEqual([]);
  expect(afterBlocked.goal.executionWorkspaceId).toBe(projectWorkspaceId);
  expect(afterBlocked.goal.roles.map((role) => ({ key: role.key, executionThreadId: role.executionThreadId }))).toEqual(originalRoles);
  expect(await countTeamThreads()).toBe(teamThreadsBefore);

  // Restore the project: the same trusted writer retry attaches the plan and reuses existing role threads.
  const restore = new Database(join(root, "xacpx.sqlite"));
  restore.run("UPDATE workspaces SET kind = 'registered' WHERE id = ?", [projectWorkspaceId]);
  restore.close();

  const restored = await kernel.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId: leadThreadId,
    text: `team-plan-twice:${JSON.stringify(plan("restored"))}`,
    requestId: "guard-restored",
  }) as { turn: { id: string } };
  const restoredRun = await waitTerminal(leadThreadId, restored.turn.id);
  const afterRestoredRunTrace = readFileSync(traceFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as TraceEvent);
  const restoredFlows = afterRestoredRunTrace.filter((event) => event.event === "team-plan-flow");
  expect(restoredFlows).toHaveLength(3);
  for (const flow of restoredFlows.slice(1)) {
    expect(flowErrored(flow)).toBe(false);
    const receipt = JSON.parse(flow.call?.content?.[0]?.text ?? "{}") as { accepted?: boolean; goalId?: string };
    expect(receipt).toMatchObject({ accepted: true, goalId: precreated.goal.id, status: "planned" });
  }
  const afterRestored = await kernel.rpc.dispatch("plugin.team.goal.get", {
    instanceId: INSTANCE,
    goalId: precreated.goal.id,
  }) as { goal: TeamGoal };
  expect(afterRestored.goal.plan).toMatchObject({
    source: `turn:${restored.turn.id}`,
    turnId: restored.turn.id,
    attemptId: restoredRun.attempts[0]?.id,
  });
  expect(afterRestored.goal.tasks.map((task) => task.id)).toEqual(["restored-implement", "restored-review"]);
  expect(afterRestored.goal.roles.map((role) => ({ key: role.key, executionThreadId: role.executionThreadId }))).toEqual(originalRoles);
  expect(await countTeamThreads()).toBe(teamThreadsBefore);
}, 30_000);
