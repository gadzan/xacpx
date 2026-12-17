import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import type { Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { addRightSidebarTab, resetRightSidebarStore } from "../../thread/right-sidebar";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { modalLayers } from "../../lib/mobile-back";
import { settleConfirm, useConfirmState } from "../../lib/use-confirm";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import TeamFlowCanvas from "../../thread/right-sidebar/tabs/TeamFlowCanvas.vue";
import { flowEditorDraftStorageKey } from "../../thread/team-flow-editor-host";
import { deferred, fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const STORAGE_KEY = "xacpx.rightSidebar.v1";
const scope = { instanceId: "i1", threadId: "t1" };
const TEAM_PLUGIN = { id: "plugin-team-mode", name: "Team", version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
const FILES_PLUGIN = { id: "plugin-files-explorer", name: "Files", version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
const RPC = (code: string, message = code) => Object.assign(new Error(message), { code });

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

function clearTeamDraftStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("xacpx.teamFlowDraft.") || key.startsWith("xacpx.teamRosterDraft.")) localStorage.removeItem(key);
  }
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

interface FlowDetail extends FlowSummary {
  instanceId: string;
  executionWorkspaceId: string | null;
  roles: Array<{ key: string; title: string; responsibility: string }>;
  tasks: Array<{ id: string; title: string; roleId: string; dependsOn: string[] }>;
  createdAt: string;
  lastGoalId: string | null;
  lastBatchSeq: number | null;
}

interface SetupOptions {
  kind?: Thread["kind"];
  workspaceId?: string;
  settings?: Record<string, unknown>;
  threads?: Thread[];
  workspaces?: Workspace[];
  goals?: Array<Record<string, any>>;
  progress?: Record<string, any> | ((input: unknown) => Record<string, any> | Promise<Record<string, any>>);
  flows?: FlowSummary[];
  flowDetails?: Record<string, FlowDetail>;
  flowListError?: Error;
  flowGetError?: Error;
  flowSaveError?: Error;
  flowRunError?: Error;
  flowDeleteError?: Error;
  flowSaveDeferred?: ReturnType<typeof deferred<unknown>>;
  flowRunDeferred?: ReturnType<typeof deferred<unknown>>;
  flowDeleteDeferred?: ReturnType<typeof deferred<unknown>>;
  flowRunProgress?: Record<string, any> | ((input: unknown) => Record<string, any>);
  /** The goal a successful flow run creates, so goal.list can return it afterwards. */
  flowRunGoal?: Record<string, any>;
  skipInitialThread?: boolean;
}

function setup(options: SetupOptions = {}) {
  const threads = new Map<string, Thread>();
  const defaultT1 = makeThread({
    id: "t1",
    title: "Ship",
    kind: options.kind ?? "session",
    workspaceId: options.workspaceId ?? "w1",
    revision: 1,
    settings: options.settings ?? {},
  });
  threads.set("i1:t1", options.threads?.[0] ?? defaultT1);
  for (const thread of options.threads?.slice(1) ?? []) threads.set(`i1:${thread.id}`, thread);
  if (options.threads?.[0]) threads.set("i1:t1", options.threads[0]);

  const workspaces = options.workspaces ?? [makeWorkspace("w1", { name: "Repo", cwd: "/repo" })];
  const plugins = [FILES_PLUGIN, TEAM_PLUGIN];
  const goals = [...(options.goals ?? [])];
  let progress = options.progress;
  const flows = [...(options.flows ?? [])];
  const flowDetails = { ...(options.flowDetails ?? {}) };
  let pluginListErrors = 0;
  let saveCounter = 0;

  const updates: Array<Record<string, unknown>> = [];
  const goalListCalls: string[] = [];
  const progressCalls: unknown[] = [];
  const flowListCalls: unknown[] = [];
  const flowSaveCalls: Array<Record<string, any>> = [];
  const flowGetCalls: Array<Record<string, any>> = [];
  const flowRunCalls: Array<Record<string, any>> = [];
  const flowDeleteCalls: Array<Record<string, any>> = [];

  const handlers: Record<string, (input: unknown, routing?: any) => unknown> = {
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Workbench" })] }),
    "threads.list": () => ({ items: [...threads.values()] }),
    "threads.get": (input) => {
      const value = input as { instanceId?: string; threadId?: string };
      const thread = threads.get(`${value?.instanceId ?? "i1"}:${value?.threadId ?? "t1"}`);
      if (!thread) throw new Error("thread not found");
      return { thread };
    },
    "threads.timeline.get": (input) => {
      const value = input as { threadId?: string };
      const thread = threads.get(`i1:${value?.threadId ?? "t1"}`);
      return { events: [], hasMore: false, clearEpoch: thread?.clearEpoch ?? 0, revision: thread?.revision ?? 1 };
    },
    "interactions.list": () => ({ interactions: [] }),
    "workspaces.list": () => ({ workspaces }),
    "plugins.list": () => {
      if (pluginListErrors > 0) {
        pluginListErrors -= 1;
        throw new Error("plugins.list failed");
      }
      return { plugins };
    },
    "plugin.market.catalog": () => ({ plugins: [] }),
    "plugin.team.goal.list": (input) => {
      const leadThreadId = (input as { leadThreadId?: string } | undefined)?.leadThreadId ?? "";
      goalListCalls.push(leadThreadId);
      return { goals: goals.filter((goal) => !leadThreadId || goal.leadThreadId === leadThreadId) };
    },
    "plugin.team.goal.get": (input) => {
      const goalId = (input as { goalId?: string } | undefined)?.goalId;
      const goal = goals.find((entry) => entry.id === goalId);
      if (!goal) throw new Error(`goal not found: ${goalId}`);
      return { goal };
    },
    "plugin.team.goal.progress": async (input) => {
      progressCalls.push(input);
      if (progress === undefined) throw RPC("unknown-rpc", "unknown RPC plugin.team.goal.progress");
      const value = typeof progress === "function" ? await progress(input) : progress;
      return { progress: value };
    },
    "plugin.team.flow.list": (input) => {
      flowListCalls.push(input);
      if (options.flowListError) throw options.flowListError;
      return { flows: [...flows] };
    },
    "plugin.team.flow.get": (input) => {
      const payload = input as { instanceId: string; flowId: string };
      flowGetCalls.push(payload);
      if (options.flowGetError) throw options.flowGetError;
      const flow = flowDetails[payload.flowId];
      if (!flow) throw RPC("not-found", `team flow not found: ${payload.flowId}`);
      return { flow };
    },
    "plugin.team.flow.save": async (input) => {
      const payload = input as Record<string, any>;
      flowSaveCalls.push(payload);
      if (options.flowSaveDeferred) await options.flowSaveDeferred.promise;
      if (options.flowSaveError) throw options.flowSaveError;
      if (payload.flowId) {
        const existing = flowDetails[payload.flowId];
        if (!existing) throw RPC("not-found", `team flow not found: ${payload.flowId}`);
        if (typeof payload.expectedVersion === "number" && payload.expectedVersion !== existing.version) {
          throw RPC("flow-version-conflict", `team flow version conflict: expected ${payload.expectedVersion}, current ${existing.version}`);
        }
        const roles = Array.isArray(payload.roles)
          ? payload.roles.map((role: any) => ({
            key: role.key,
            title: role.title,
            responsibility: role.responsibility ?? "",
          }))
          : existing.roles;
        const tasks = Array.isArray(payload.tasks)
          ? payload.tasks.map((task: any) => ({
            id: task.id,
            title: task.title,
            roleId: task.roleId,
            dependsOn: [...(task.dependsOn ?? [])],
          }))
          : existing.tasks;
        const now = "2026-12-04T06:00:00.000Z";
        const updated: FlowDetail = {
          ...existing,
          name: payload.name ?? existing.name,
          description: payload.description ?? existing.description,
          executionWorkspaceId: payload.workspaceId !== undefined ? payload.workspaceId : existing.executionWorkspaceId,
          roles,
          tasks,
          version: existing.version + 1,
          updatedAt: now,
          roleCount: roles.length,
          taskCount: tasks.length,
        };
        flowDetails[payload.flowId] = updated;
        const flowIndex = flows.findIndex((flow) => flow.flowId === payload.flowId);
        if (flowIndex >= 0) flows.splice(flowIndex, 1, summaryOf(updated));
        return { flow: updated };
      }
      saveCounter += 1;
      const goal = goals.find((entry) => entry.id === payload.fromGoalId);
      const current = typeof progress === "function" ? undefined : progress;
      const batch = current?.batches?.find((entry: any) => entry.batchSeq === payload.batchSeq)
        ?? current?.batches?.[current.batches.length - 1];
      const tasks = (batch?.tasks ?? goal?.tasks ?? []).map((task: any) => ({
        id: task.id,
        title: task.title,
        roleId: task.roleId,
        dependsOn: [...(task.dependsOn ?? [])],
      }));
      const roles = (goal?.roles ?? []).map((role: any) => ({
        key: role.key ?? role.id,
        title: role.title ?? role.key ?? role.id,
        responsibility: role.responsibility ?? "",
      }));
      const now = "2026-12-04T05:00:00.000Z";
      const flowId = `tflow_saved${saveCounter}`;
      const flow: FlowDetail = {
        flowId,
        instanceId: payload.instanceId,
        name: payload.name,
        description: payload.description ?? "",
        executionWorkspaceId: goal?.executionWorkspaceId ?? "w1",
        roles,
        tasks,
        version: 1,
        createdAt: now,
        updatedAt: now,
        lastRunAt: null,
        lastGoalId: null,
        lastBatchSeq: null,
        lastRunStatus: null,
        roleCount: roles.length,
        taskCount: tasks.length,
      };
      flowDetails[flowId] = flow;
      flows.unshift(flow);
      return { flow };
    },
    "plugin.team.flow.run": async (input) => {
      const payload = input as Record<string, any>;
      flowRunCalls.push(payload);
      if (options.flowRunDeferred) await options.flowRunDeferred.promise;
      if (options.flowRunError) throw options.flowRunError;
      if (options.flowRunProgress) {
        progress = typeof options.flowRunProgress === "function" ? options.flowRunProgress(payload) : options.flowRunProgress;
      }
      if (options.flowRunGoal && !goals.some((entry) => entry.id === options.flowRunGoal!.id)) {
        goals.push({ ...options.flowRunGoal });
      }
      const batchSeq = (typeof progress === "function" ? undefined : progress)?.batches?.at(-1)?.batchSeq ?? 2;
      return { flowId: payload.flowId, goalId: goals.at(-1)?.id ?? "g1", batchSeq, started: true };
    },
    "plugin.team.flow.delete": async (input) => {
      const payload = input as Record<string, any>;
      flowDeleteCalls.push(payload);
      if (options.flowDeleteDeferred) await options.flowDeleteDeferred.promise;
      if (options.flowDeleteError) throw options.flowDeleteError;
      const index = flows.findIndex((flow) => flow.flowId === payload.flowId);
      if (index >= 0) flows.splice(index, 1);
      delete flowDetails[payload.flowId];
      return { ok: true, deleted: true };
    },
    "threads.update": (input) => {
      const payload = input as Record<string, any>;
      updates.push(payload);
      const key = `${payload.instanceId ?? "i1"}:${payload.threadId ?? "t1"}`;
      const thread = threads.get(key);
      if (!thread) throw new Error("thread not found");
      const next = {
        ...thread,
        revision: thread.revision + 1,
        settings: { ...(thread.settings as Record<string, unknown> ?? {}), ...(payload.settings ?? {}) },
      };
      threads.set(key, next);
      const pane = store.pane({ instanceId: key.split(":")[0]!, threadId: key.slice(key.indexOf(":") + 1) });
      if (pane) pane.thread = next;
      return { thread: next };
    },
  };
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  if (!options.skipInitialThread) {
    for (const [key, thread] of threads) {
      const [instanceId, ...rest] = key.split(":");
      store.ensurePane({ instanceId, threadId: rest.join(":") }).thread = thread;
    }
  } else {
    store.ensurePane(scope);
  }
  return {
    fake,
    store,
    handlers,
    updates,
    goalListCalls,
    progressCalls,
    flowListCalls,
    flowSaveCalls,
    flowGetCalls,
    flowRunCalls,
    flowDeleteCalls,
    setProgress: (next: typeof progress) => { progress = next; },
    setFlows: (next: FlowSummary[]) => { flows.splice(0, flows.length, ...next); },
    setFlowDetails: (next: Record<string, FlowDetail>) => { for (const key of Object.keys(flowDetails)) delete flowDetails[key]; Object.assign(flowDetails, next); },
    getThread: (id = "t1") => threads.get(`i1:${id}`),
    getFlowDetail: (id = "f1") => flowDetails[id],
  };
}

async function mountShell(
  fixture: ReturnType<typeof setup>,
  options: { width?: number; panes?: Array<{ instanceId: string; threadId: string }>; locale?: string } = {},
) {
  window.innerWidth = options.width ?? 1280;
  const wrapper = mount(WorkbenchShell, {
    props: {
      store: fixture.store,
      initialPanes: options.panes ?? [scope],
      autoLoad: false,
      ...(options.locale ? { locale: options.locale } : {}),
    },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  await nextTick();
  return wrapper;
}

async function openTeam(wrapper: Awaited<ReturnType<typeof mountShell>>): Promise<void> {
  await wrapper.get('[data-test="thread-team-toggle"]').trigger("click");
  await settle();
  await settle();
}

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

function makeGoal(overrides: Record<string, any> = {}) {
  return {
    id: "g1",
    instanceId: "i1",
    leadThreadId: "t1",
    goalKey: "conversation:t1",
    title: "Launch team",
    executionWorkspaceId: "w1",
    updatedAt: "2026-12-04T00:00:00.000Z",
    createdAt: "2026-12-04T00:00:00.000Z",
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "planned" },
      { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "planned" },
    ],
    plans: [
      { source: "turn:t1", status: "planned", submittedAt: "2026-12-04T00:00:00.000Z" },
      { source: "turn:t2", status: "planned", submittedAt: "2026-12-04T01:00:00.000Z" },
    ],
    plan: { source: "turn:t2", status: "planned", submittedAt: "2026-12-04T01:00:00.000Z" },
    ...overrides,
  };
}

function makeProgress(overrides: Record<string, any> = {}) {
  return {
    goalId: "g1",
    batches: [
      {
        batchSeq: 1,
        status: "completed",
        submittedAt: "2026-12-04T00:00:00.000Z",
        reportStatus: "reported",
        reportOutcome: "completed",
        tasks: [
          { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "succeeded" },
          { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "succeeded" },
        ],
      },
      {
        batchSeq: 2,
        status: "running",
        submittedAt: "2026-12-04T01:00:00.000Z",
        reportStatus: "pending",
        tasks: [
          { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "succeeded", resultSummary: "Design ready" },
          { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "running", resultSummary: "Building now" },
        ],
      },
    ],
    ...overrides,
  };
}

function makeFlow(overrides: Partial<FlowDetail> = {}): FlowDetail {
  return {
    flowId: "f1",
    instanceId: "i1",
    name: "Release flow",
    description: "Ship a release",
    executionWorkspaceId: "w1",
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "plan", title: "Plan", roleId: "lead", dependsOn: [] },
      { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["plan"] },
    ],
    version: 1,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    lastRunAt: null,
    lastGoalId: null,
    lastBatchSeq: null,
    lastRunStatus: null,
    roleCount: 2,
    taskCount: 2,
    ...overrides,
  };
}

function summaryOf(flow: FlowDetail): FlowSummary {
  return {
    flowId: flow.flowId,
    name: flow.name,
    description: flow.description,
    roleCount: flow.roles.length,
    taskCount: flow.tasks.length,
    version: flow.version,
    updatedAt: flow.updatedAt,
    lastRunAt: flow.lastRunAt,
    lastRunStatus: flow.lastRunStatus,
  };
}

async function editFlowTaskTitle(wrapper: Awaited<ReturnType<typeof mountShell>>, title: string): Promise<void> {
  const card = wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]');
  await card.trigger("click");
  await nextTick();
  await wrapper.get('[data-test="team-flow-editor-title-input"]').setValue(title);
  await wrapper.get('[data-test="team-flow-editor-title-save"]').trigger("click");
  await settle();
}

beforeEach(() => {
  clearSidebarStorage();
  clearTeamDraftStorage();
  localStorage.removeItem("relay-locale");
  document.documentElement.lang = "en";
  resetRightSidebarStore();
  clearAllCenterTabs();
  window.innerWidth = 1280;
});

afterEach(() => {
  clearSidebarStorage();
  clearTeamDraftStorage();
  localStorage.removeItem("relay-locale");
  document.documentElement.lang = "en";
  resetRightSidebarStore();
  clearAllCenterTabs();
  i18n.global.locale.value = "en";
  window.innerWidth = 1280;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("team flow DAG board", () => {
  it("lays out tasks in dependency layers, draws SVG edges, and focuses node details", async () => {
    const goal = makeGoal({
      tasks: [
        { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "planned" },
        { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "planned" },
        { id: "test", title: "Test", roleId: "dev", dependsOn: ["design"], status: "planned" },
        { id: "review", title: "Review", roleId: "lead", dependsOn: ["build", "test"], status: "planned" },
      ],
    });
    const progress = {
      goalId: "g1",
      batches: [{
        batchSeq: 1,
        status: "running",
        submittedAt: "2026-12-04T00:00:00.000Z",
        reportStatus: "pending",
        tasks: [
          { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "succeeded", resultSummary: "Design ready" },
          { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "running", resultSummary: "Building now" },
          { id: "test", title: "Test", roleId: "dev", dependsOn: ["design"], status: "failed", error: "Tests failed" },
          { id: "review", title: "Review", roleId: "lead", dependsOn: ["build", "test"], status: "blocked" },
        ],
      }],
    };
    const fixture = setup({ settings: { teamMode: true }, goals: [goal], progress });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    const board = wrapper.get('[data-test="team-flow-board"]');
    const canvas = board.get('[data-test="team-flow-canvas"]');
    const nodes = canvas.findAll('[data-test="team-flow-node"]');
    expect(nodes).toHaveLength(4);
    const layerOf = (id: string) => nodes.find((node) => node.attributes("data-task-id") === id)!.attributes("data-layer");
    expect(layerOf("design")).toBe("0");
    expect(layerOf("build")).toBe("1");
    expect(layerOf("test")).toBe("1");
    expect(layerOf("review")).toBe("2");
    expect(nodes.find((node) => node.attributes("data-task-id") === "build")!.attributes("data-status")).toBe("running");
    const edges = canvas.findAll('[data-test="team-flow-edge"]');
    expect(edges).toHaveLength(4);
    const edge = edges.find((item) => item.attributes("data-from") === "design" && item.attributes("data-to") === "build")!;
    expect(edge.attributes("d")).toMatch(/^M .* C /);
    expect(canvas.findAll("path").length).toBeGreaterThanOrEqual(4);

    await nodes.find((node) => node.attributes("data-task-id") === "build")!.trigger("click");
    const detail = canvas.get('[data-test="team-flow-node-detail"]');
    expect(detail.text()).toContain("Build");
    expect(detail.get('[data-test="team-flow-detail-responsibility"]').text()).toBe("Build the slice");
    expect(detail.get('[data-test="team-flow-detail-upstream"]').text()).toContain("Design");
    expect(detail.get('[data-test="team-flow-detail-summary"]').text()).toContain("Building now");

    await nodes.find((node) => node.attributes("data-task-id") === "test")!.trigger("click");
    expect(canvas.get('[data-test="team-flow-detail-error"]').text()).toContain("Tests failed");

    await board.get('[data-test="team-flow-board-expand"]').trigger("click");
    await nextTick();
    const modal = document.body.querySelector<HTMLElement>('[data-test="team-flow-board-modal"]');
    expect(modal).not.toBeNull();
    expect(modal!.querySelector('[data-test="team-flow-canvas"]')).not.toBeNull();
    modal!.querySelector<HTMLElement>('[data-test="team-flow-board-modal-close"]')!.click();
    await nextTick();
    expect(document.body.querySelector('[data-test="team-flow-board-modal"]')).toBeNull();
    wrapper.unmount();
  });

  it("saves the selected goal batch as a flow, refreshes the list and reports real failures", async () => {
    const goal = makeGoal();
    const progress = makeProgress();
    const fixture = setup({ settings: { teamMode: true }, goals: [goal], progress, flows: [] });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const board = wrapper.get('[data-test="team-flow-board"]');
    await board.get('[data-test="team-flow-save-open"]').trigger("click");
    const form = board.get('[data-test="team-flow-save-form"]');
    const nameInput = form.get('[data-test="team-flow-save-name"]');
    expect((nameInput.element as HTMLInputElement).value).toBe("Launch team");
    await nameInput.setValue("Release workflow");
    await form.get('[data-test="team-flow-save-description"]').setValue("Ships the release");
    const listBefore = fixture.flowListCalls.length;
    await form.get('[data-test="team-flow-save-submit"]').trigger("submit");
    await settle();
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(1);
    expect(fixture.flowSaveCalls[0]).toMatchObject({
      instanceId: "i1",
      name: "Release workflow",
      description: "Ships the release",
      fromGoalId: "g1",
      batchSeq: 2,
    });
    expect(fixture.flowSaveCalls[0]).not.toHaveProperty("workspaceId");
    expect(fixture.flowListCalls.length).toBeGreaterThan(listBefore);
    expect(board.find('[data-test="team-flow-save-form"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-flow-success"]').text()).toContain("Release workflow");
    const flows = wrapper.get('[data-test="team-flows"]');
    expect(flows.findAll('[data-test="team-flow-card"]')).toHaveLength(1);
    expect(flows.get('[data-test="team-flow-card"]').text()).toContain("Release workflow");
    wrapper.unmount();

    const failing = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress,
      flows: [],
      flowSaveError: RPC("invalid-flow", "flow name is invalid"),
    });
    const failWrapper = await mountShell(failing);
    await openTeam(failWrapper);
    const failBoard = failWrapper.get('[data-test="team-flow-board"]');
    await failBoard.get('[data-test="team-flow-save-open"]').trigger("click");
    await failBoard.get('[data-test="team-flow-save-submit"]').trigger("submit");
    await settle();
    expect(failBoard.get('[data-test="team-flow-save-error"]').text()).toContain("flow name is invalid");
    expect(failWrapper.find('[data-test="team-flow-success"]').exists()).toBe(false);
    expect(failWrapper.get('[data-test="team-flows"]').findAll('[data-test="team-flow-card"]')).toHaveLength(0);
    failWrapper.unmount();
  });

  it("previews a saved flow and runs it with a unique requestId, then refreshes progress and polls while active", async () => {
    const flow = makeFlow();
    const goal = makeGoal();
    const runningProgress = makeProgress({
      batches: [{
        batchSeq: 2,
        status: "running",
        submittedAt: "2026-12-04T02:00:00.000Z",
        reportStatus: "pending",
        tasks: [
          { id: "plan", title: "Plan", roleId: "lead", dependsOn: [], status: "succeeded", resultSummary: "Plan done" },
          { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["plan"], status: "running", resultSummary: "Shipping" },
        ],
      }],
    });
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowRunProgress: runningProgress,
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const flows = wrapper.get('[data-test="team-flows"]');
    const card = flows.get('[data-test="team-flow-card"]');
    expect(card.text()).toContain("Release flow");
    expect(card.text()).toContain("2");
    await card.get('[data-test="team-flow-preview"]').trigger("click");
    await settle();
    expect(fixture.flowGetCalls[0]).toMatchObject({ instanceId: "i1", flowId: "f1" });
    const preview = card.get('[data-test="team-flow-preview-panel"]');
    expect(preview.findAll('[data-test="team-flow-node"]')).toHaveLength(2);
    expect(preview.findAll('[data-test="team-flow-edge"]')).toHaveLength(1);

    const goalListBefore = fixture.goalListCalls.length;
    const progressBefore = fixture.progressCalls.length;
    const runButton = card.get('[data-test="team-flow-run"]');
    await runButton.trigger("click");
    await runButton.trigger("click");
    await settle();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(1);
    expect(fixture.flowRunCalls[0]).toMatchObject({
      instanceId: "i1",
      flowId: "f1",
      leadThreadId: "t1",
      workspaceId: "w1",
    });
    expect(String(fixture.flowRunCalls[0]!.requestId).length).toBeGreaterThan(0);
    expect(fixture.goalListCalls.length).toBeGreaterThan(goalListBefore);
    expect(fixture.goalListCalls.at(-1)).toBe("t1");
    expect(fixture.progressCalls.length).toBeGreaterThan(progressBefore);
    expect(wrapper.get('[data-test="team-flow-success"]').text()).toContain("Batch 2");
    const boardNodes = wrapper.get('[data-test="team-flow-board"]').findAll('[data-test="team-flow-node"]');
    expect(boardNodes.find((node) => node.attributes("data-task-id") === "ship")!.attributes("data-status")).toBe("running");

    const beforePoll = fixture.progressCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 1150));
    await settle();
    expect(fixture.progressCalls.length).toBeGreaterThan(beforePoll);
    wrapper.unmount();
    const afterUnmount = fixture.progressCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(fixture.progressCalls.length).toBe(afterUnmount);
  });

  it("runs in the locked goal project, omits workspaceId otherwise, and surfaces project conflicts", async () => {
    const flow = makeFlow();
    // Ordinary session with a goal: the goal locks the execution project.
    const goal = makeGoal();
    const lockedFixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const lockedWrapper = await mountShell(lockedFixture);
    await openTeam(lockedWrapper);
    await lockedWrapper.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    await settle();
    expect(lockedFixture.flowRunCalls).toHaveLength(1);
    expect(lockedFixture.flowRunCalls[0]).toMatchObject({
      workspaceId: goal.executionWorkspaceId,
      leadThreadId: "t1",
    });
    lockedWrapper.unmount();

    // Ordinary session with no goal: omit workspaceId so the kernel resolves the
    // flow's saved project instead of the conversation's current one.
    const openFixture = setup({
      settings: { teamMode: true },
      workspaceId: "w-other",
      workspaces: [
        makeWorkspace("w1", { name: "Repo", cwd: "/repo" }),
        makeWorkspace("w-other", { name: "Other", cwd: "/other" }),
      ],
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const openWrapper = await mountShell(openFixture);
    await openTeam(openWrapper);
    await openWrapper.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    await settle();
    expect(openFixture.flowRunCalls).toHaveLength(1);
    expect(openFixture.flowRunCalls[0]).not.toHaveProperty("workspaceId");
    openWrapper.unmount();

    // Private Bot without a valid project: Run stays clickable and the kernel
    // resolves the flow's saved project; the hint explains it, it does not block.
    const privateFixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: { botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" }, teamMode: true },
      workspaces: [
        makeWorkspace("w-private", { name: "Private root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-pub", { name: "Public", cwd: "/public" }),
      ],
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const privateWrapper = await mountShell(privateFixture);
    await openTeam(privateWrapper);
    const flowsSection = privateWrapper.get('[data-test="team-flows"]');
    const hint = flowsSection.get('[data-test="team-flow-run-hint"]');
    expect(hint.text().toLowerCase()).toContain("project");
    const runButton = flowsSection.get('[data-test="team-flow-run"]');
    expect(runButton.attributes("disabled")).toBeUndefined();
    await runButton.trigger("click");
    await settle();
    await settle();
    expect(privateFixture.flowRunCalls).toHaveLength(1);
    expect(privateFixture.flowRunCalls[0]).not.toHaveProperty("workspaceId");
    privateWrapper.unmount();

    const staleFixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: {
        botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" },
        teamMode: true,
        teamWorkspaceId: "w-gone",
      },
      workspaces: [makeWorkspace("w-private", { name: "Private root", kind: "dedicated", cwd: "/private" })],
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const staleWrapper = await mountShell(staleFixture);
    await openTeam(staleWrapper);
    expect(staleWrapper.get('[data-test="team-flow-run-hint"]').text().toLowerCase()).toContain("unavailable");
    expect(staleWrapper.get('[data-test="team-flow-run"]').attributes("disabled")).toBeUndefined();
    staleWrapper.unmount();

    // A private Bot with a valid saved project must still omit workspaceId: the
    // kernel resolves the Bot's saved project itself, and sending it here would
    // silently override the project the flow was saved with.
    const savedFixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: {
        botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" },
        teamMode: true,
        teamWorkspaceId: "w-pub",
      },
      workspaces: [
        makeWorkspace("w-private", { name: "Private root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-pub", { name: "Public", cwd: "/public" }),
      ],
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const savedWrapper = await mountShell(savedFixture);
    await openTeam(savedWrapper);
    expect(savedWrapper.find('[data-test="team-flow-run-hint"]').exists()).toBe(false);
    await savedWrapper.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    await settle();
    expect(savedFixture.flowRunCalls).toHaveLength(1);
    expect(savedFixture.flowRunCalls[0]).not.toHaveProperty("workspaceId");
    savedWrapper.unmount();

    // A project the user just picked in the dropdown is not saved yet, so it is
    // the one case where the panel must send workspaceId explicitly.
    const pickedFixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: {
        botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" },
        teamMode: true,
        teamWorkspaceId: "w-pub",
      },
      workspaces: [
        makeWorkspace("w-private", { name: "Private root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-pub", { name: "Public", cwd: "/public" }),
        makeWorkspace("w-other", { name: "Other", cwd: "/other" }),
      ],
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const pickedWrapper = await mountShell(pickedFixture);
    await openTeam(pickedWrapper);
    await pickedWrapper.get('[data-test="team-project-select"]').setValue("w-other");
    await settle();
    await pickedWrapper.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    await settle();
    expect(pickedFixture.flowRunCalls).toHaveLength(1);
    expect(pickedFixture.flowRunCalls[0]).toMatchObject({ workspaceId: "w-other" });
    pickedWrapper.unmount();

    // goal-project-conflict surfaces a clear, localized error instead of a raw code.
    for (const [locale, needle] of [["en", "different project"], ["zh-CN", "另一个项目"]] as const) {
      const conflictFixture = setup({
        settings: { teamMode: true },
        goals: [goal],
        flows: [summaryOf(flow)],
        flowDetails: { f1: flow },
        flowRunError: RPC("goal-project-conflict", "goal already uses another workspace"),
      });
      const conflictWrapper = await mountShell(conflictFixture, locale === "zh-CN" ? { locale } : {});
      await openTeam(conflictWrapper);
      await conflictWrapper.get('[data-test="team-flow-run"]').trigger("click");
      await settle();
      await settle();
      expect(conflictWrapper.get('[data-test="team-flow-error"]').text()).toContain(needle);
      conflictWrapper.unmount();
    }

    const remoteThread = makeThread({
      id: "t1",
      title: "Remote",
      workspaceId: "w1",
      revision: 1,
      settings: { teamMode: true },
      executionInstanceId: "i-remote",
    } as never);
    const remoteFixture = setup({ threads: [remoteThread], goals: [goal], flows: [summaryOf(flow)] });
    addRightSidebarTab("i1:t1", "team");
    const remoteWrapper = await mountShell(remoteFixture);
    await settle();
    expect(remoteWrapper.find('[data-test="team-remote-unavailable"]').exists()).toBe(true);
    expect(remoteWrapper.find('[data-test="team-flows"]').exists()).toBe(false);
    expect(remoteWrapper.find('[data-test="team-flow-run"]').exists()).toBe(false);
    remoteWrapper.unmount();
  });

  it("asks for confirmation before deleting a flow, guards double clicks, and never mutates goals", async () => {
    const flow = makeFlow();
    const goal = makeGoal();
    const pending = deferred<unknown>();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowDeleteDeferred: pending,
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const flowsSection = wrapper.get('[data-test="team-flows"]');
    await flowsSection.get('[data-test="team-flow-delete"]').trigger("click");
    expect(fixture.flowDeleteCalls).toHaveLength(0);
    expect(flowsSection.find('[data-test="team-flow-delete-confirm"]').exists()).toBe(true);
    await flowsSection.get('[data-test="team-flow-delete-cancel"]').trigger("click");
    expect(flowsSection.find('[data-test="team-flow-delete-confirm"]').exists()).toBe(false);
    await flowsSection.get('[data-test="team-flow-delete"]').trigger("click");
    const confirm = flowsSection.get('[data-test="team-flow-delete-confirm-button"]');
    await confirm.trigger("click");
    await confirm.trigger("click");
    expect(fixture.flowDeleteCalls).toHaveLength(1);
    expect(fixture.flowDeleteCalls[0]).toEqual({ instanceId: "i1", flowId: "f1" });
    pending.resolve(undefined);
    await settle();
    await settle();
    expect(flowsSection.findAll('[data-test="team-flow-card"]')).toHaveLength(0);
    expect(flowsSection.find('[data-test="team-flow-delete-confirm"]').exists()).toBe(false);
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.find('[data-test="team-flow-board"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("drops an in-flight flow run after switching scope and ignores double clicks", async () => {
    const flow = makeFlow();
    const pending = deferred<unknown>();
    const goal = makeGoal();
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowRunDeferred: pending,
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    const run = sheet().querySelector<HTMLElement>('[data-test="team-flow-run"]')!;
    run.click();
    run.click();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(1);
    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    const goalCallsAfterSwitch = fixture.goalListCalls.length;
    pending.resolve(undefined);
    await settle();
    await settle();
    expect(fixture.goalListCalls.length).toBe(goalCallsAfterSwitch);
    expect(fixture.flowRunCalls).toHaveLength(1);
    expect(sheet().querySelector('[data-test="team-flow-success"]')).toBeNull();
    wrapper.unmount();
  });

  it("clears a stuck flow busy flag when the same panel switches to another conversation", async () => {
    const flow = makeFlow();
    const pending = deferred<unknown>();
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      goals: [makeGoal()],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowRunDeferred: pending,
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    sheet().querySelector<HTMLElement>('[data-test="team-flow-run"]')!.click();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(1);
    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    pending.resolve(undefined);
    await settle();
    await settle();
    const nextRun = sheet().querySelector<HTMLElement>('[data-test="team-flow-run"]')!;
    expect(nextRun).not.toBeNull();
    expect(nextRun.hasAttribute("disabled")).toBe(false);
    nextRun.click();
    await settle();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(2);
    wrapper.unmount();
  });

  it("hides flow save/run/list actions on unknown-rpc without breaking the Team panel", async () => {
    const goal = makeGoal();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flowListError: RPC("unknown-rpc", "unknown RPC plugin.team.flow.list"),
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Launch team");
    expect(wrapper.find('[data-test="team-flow-board"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-flows"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-save-open"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-save-form"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-run"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-goals-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    wrapper.unmount();
  });

  it("uses bilingual flow copy and keeps reduced-motion and narrow overflow guards", async () => {
    const flow = makeFlow();
    const goal = makeGoal();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture, { locale: "zh-CN", width: 390 });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    expect(sheet.textContent).toContain("流程白板");
    expect(sheet.textContent).toContain("存为流程");
    expect(sheet.textContent).toContain("已存流程");
    expect(sheet.textContent).toContain("预览");
    expect(sheet.textContent).toContain("运行");
    expect(sheet.textContent).toContain("删除");
    wrapper.unmount();

    const canvasSource = readFileSync(`${process.cwd()}/src/thread/right-sidebar/tabs/TeamFlowCanvas.vue`, "utf8");
    const panelSource = readFileSync(`${process.cwd()}/src/thread/right-sidebar/tabs/TeamPanelBody.vue`, "utf8");
    expect(canvasSource).toContain("prefers-reduced-motion: reduce");
    expect(canvasSource).toContain("overflow-x: auto");
    expect(canvasSource).toContain("max-width: 100%");
    expect(panelSource).toContain("prefers-reduced-motion: reduce");
  });

  it("keeps saved flows visible and runnable in a blank conversation with Team mode off, then lights up the board", async () => {
    const flow = makeFlow();
    const runGoal = makeGoal({
      id: "g-flow",
      title: "Release flow",
      roles: [
        { key: "lead", title: "Lead", responsibility: "Plan and review" },
        { key: "dev", title: "Developer", responsibility: "Build the slice" },
      ],
      tasks: [
        { id: "plan", title: "Plan", roleId: "lead", dependsOn: [], status: "planned" },
        { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["plan"], status: "planned" },
      ],
      plans: [{ source: "flow:f1", status: "planned", submittedAt: "2026-12-04T02:00:00.000Z" }],
      plan: { source: "flow:f1", status: "planned", submittedAt: "2026-12-04T02:00:00.000Z" },
    });
    const runProgress = makeProgress({
      batches: [{
        batchSeq: 1,
        status: "running",
        submittedAt: "2026-12-04T02:00:00.000Z",
        reportStatus: "pending",
        tasks: [
          { id: "plan", title: "Plan", roleId: "lead", dependsOn: [], status: "succeeded", resultSummary: "Plan done" },
          { id: "ship", title: "Ship", roleId: "dev", dependsOn: ["plan"], status: "running" },
        ],
      }],
    });
    addRightSidebarTab("i1:t1", "team");
    const fixture = setup({
      settings: { teamMode: false },
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowRunGoal: runGoal,
      flowRunProgress: runProgress,
    });
    const wrapper = await mountShell(fixture);
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");

    const flows = wrapper.get('[data-test="team-flows"]');
    expect(flows.findAll('[data-test="team-flow-card"]')).toHaveLength(1);
    const runButton = flows.get('[data-test="team-flow-run"]');
    expect(runButton.attributes("disabled")).toBeUndefined();

    const goalListBefore = fixture.goalListCalls.length;
    const progressBefore = fixture.progressCalls.length;
    await runButton.trigger("click");
    await settle();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(1);
    expect(fixture.flowRunCalls[0]).toMatchObject({ instanceId: "i1", flowId: "f1", leadThreadId: "t1" });
    expect(fixture.flowRunCalls[0]).not.toHaveProperty("workspaceId");
    expect(fixture.goalListCalls.length).toBeGreaterThan(goalListBefore);
    expect(fixture.progressCalls.length).toBeGreaterThan(progressBefore);
    // Team mode stays off, yet the goal the run created is shown with its live board.
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Release flow");
    const board = wrapper.get('[data-test="team-flow-board"]');
    const ship = board.findAll('[data-test="team-flow-node"]').find((node) => node.attributes("data-task-id") === "ship");
    expect(ship?.attributes("data-status")).toBe("running");
    expect(ship?.classes()).toContain("is-running");

    const beforePoll = fixture.progressCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 1150));
    await settle();
    expect(fixture.progressCalls.length).toBeGreaterThan(beforePoll);
    wrapper.unmount();
    const afterUnmount = fixture.progressCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(fixture.progressCalls.length).toBe(afterUnmount);
  });

  it("refreshes the saved-flow list when Team is resumed inside the panel", async () => {
    const flow = makeFlow();
    addRightSidebarTab("i1:t1", "team");
    const fixture = setup({
      settings: { teamMode: false },
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");
    const listBefore = fixture.flowListCalls.length;
    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({ threadId: "t1", settings: { teamMode: true } });
    expect(fixture.flowListCalls.length).toBeGreaterThan(listBefore);
    expect(wrapper.get('[data-test="team-flows"]').findAll('[data-test="team-flow-card"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it("keeps each flow action's busy state alive when another action overlaps it", async () => {
    const flow = makeFlow();
    const goal = makeGoal();

    // Run overlaps a preview: the preview must not leave the run button stuck.
    const runPending = deferred<unknown>();
    const runFixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowRunDeferred: runPending,
    });
    const runWrapper = await mountShell(runFixture);
    await openTeam(runWrapper);
    const runFlows = runWrapper.get('[data-test="team-flows"]');
    await runFlows.get('[data-test="team-flow-run"]').trigger("click");
    await runFlows.get('[data-test="team-flow-preview"]').trigger("click");
    await settle();
    expect(runFlows.find('[data-test="team-flow-preview-panel"]').exists()).toBe(true);
    runPending.resolve(undefined);
    await settle();
    await settle();
    expect(runFixture.flowRunCalls).toHaveLength(1);
    expect(runWrapper.get('[data-test="team-flow-success"]').text()).toContain("Batch");
    expect(runFlows.get('[data-test="team-flow-run"]').attributes("disabled")).toBeUndefined();
    runWrapper.unmount();

    // Save overlaps a preview: the save must still finish and close its form.
    const savePending = deferred<unknown>();
    const saveFixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowSaveDeferred: savePending,
    });
    const saveWrapper = await mountShell(saveFixture);
    await openTeam(saveWrapper);
    const saveBoard = saveWrapper.get('[data-test="team-flow-board"]');
    await saveBoard.get('[data-test="team-flow-save-open"]').trigger("click");
    await saveBoard.get('[data-test="team-flow-save-name"]').setValue("Overlap flow");
    await saveBoard.get('[data-test="team-flow-save-form"]').trigger("submit");
    await saveWrapper.get('[data-test="team-flow-preview"]').trigger("click");
    await settle();
    expect(saveWrapper.get('[data-test="team-flow-save-open"]').attributes("disabled")).toBeDefined();
    savePending.resolve(undefined);
    await settle();
    await settle();
    expect(saveFixture.flowSaveCalls).toHaveLength(1);
    expect(saveWrapper.get('[data-test="team-flow-success"]').text()).toContain("Overlap flow");
    expect(saveWrapper.find('[data-test="team-flow-save-form"]').exists()).toBe(false);
    expect(saveWrapper.get('[data-test="team-flow-save-open"]').attributes("disabled")).toBeUndefined();
    expect(saveWrapper.get('[data-test="team-flows"]').findAll('[data-test="team-flow-card"]')).toHaveLength(2);
    saveWrapper.unmount();

    // Delete overlaps a run: the run must not block the delete from settling.
    const deletePending = deferred<unknown>();
    const deleteFixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowDeleteDeferred: deletePending,
    });
    const deleteWrapper = await mountShell(deleteFixture);
    await openTeam(deleteWrapper);
    const deleteFlows = deleteWrapper.get('[data-test="team-flows"]');
    await deleteFlows.get('[data-test="team-flow-delete"]').trigger("click");
    await deleteFlows.get('[data-test="team-flow-delete-confirm-button"]').trigger("click");
    await deleteFlows.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    deletePending.resolve(undefined);
    await settle();
    await settle();
    expect(deleteFixture.flowDeleteCalls).toHaveLength(1);
    expect(deleteFlows.findAll('[data-test="team-flow-card"]')).toHaveLength(0);
    expect(deleteFlows.find('[data-test="team-flow-delete-confirm"]').exists()).toBe(false);
    expect(deleteWrapper.get('[data-test="team-flow-success"]').text()).toContain("Flow deleted");
    deleteWrapper.unmount();
  });

  it("caps the flow name prefill at 120 characters and rejects longer names", async () => {
    const goal = makeGoal({ title: "G".repeat(180) });
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [],
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const board = wrapper.get('[data-test="team-flow-board"]');
    await board.get('[data-test="team-flow-save-open"]').trigger("click");
    const nameInput = board.get('[data-test="team-flow-save-name"]');
    expect((nameInput.element as HTMLInputElement).value).toHaveLength(120);
    await nameInput.setValue("X".repeat(150));
    await board.get('[data-test="team-flow-save-form"]').trigger("submit");
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(0);
    expect(board.get('[data-test="team-flow-save-error"]').text()).toContain("120");
    wrapper.unmount();
  });

  it("tints pending and dispatching nodes consistently with their edges", async () => {
    const goal = makeGoal();
    const progress = makeProgress({
      batches: [{
        batchSeq: 2,
        status: "running",
        submittedAt: "2026-12-04T01:00:00.000Z",
        reportStatus: "pending",
        tasks: [
          { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "pending" },
          { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "dispatching" },
        ],
      }],
    });
    const fixture = setup({ settings: { teamMode: true }, goals: [goal], progress });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const canvas = wrapper.get('[data-test="team-flow-canvas"]');
    const design = canvas.findAll('[data-test="team-flow-node"]').find((node) => node.attributes("data-task-id") === "design")!;
    const build = canvas.findAll('[data-test="team-flow-node"]').find((node) => node.attributes("data-task-id") === "build")!;
    expect(design.classes()).toContain("is-planned");
    expect(build.classes()).toContain("is-running");
    const edge = canvas.findAll('[data-test="team-flow-edge"]').find((item) => item.attributes("data-to") === "build")!;
    expect(edge.classes()).toContain("is-running");
    await build.trigger("click");
    const detail = canvas.get('[data-test="team-flow-node-detail"]');
    expect(detail.html()).toContain("is-running");
    wrapper.unmount();
  });

  it("rebinds the width observer when tasks appear later and shows node detail inside the modal", async () => {
    const observed: Element[] = [];
    const OriginalRO = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    class TrackingObserver {
      observe(element: Element): void { observed.push(element); }
      unobserve(): void {}
      disconnect(): void {}
    }
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = TrackingObserver;
    try {
      const wrapper = mount(TeamFlowCanvas, {
        props: { tasks: [], roles: [] },
        global: { plugins: [i18n] },
        attachTo: document.body,
      });
      await settle();
      expect(observed).toHaveLength(0);
      const goal = makeGoal();
      await wrapper.setProps({ tasks: goal.tasks, roles: goal.roles });
      await settle();
      expect(observed.length).toBeGreaterThan(0);
      expect(observed.at(-1)?.classList.contains("team-flow-scroll")).toBe(true);

      await wrapper.get('[data-test="team-flow-board-expand"]').trigger("click");
      await settle();
      const modal = document.body.querySelector<HTMLElement>('[data-test="team-flow-board-modal"]')!;
      expect(modal).not.toBeNull();
      const modalNodes = modal.querySelectorAll<HTMLElement>('[data-test="team-flow-node"]');
      expect(modalNodes).toHaveLength(2);
      modalNodes[1]!.click();
      await settle();
      const detail = modal.querySelector('[data-test="team-flow-node-detail"]');
      expect(detail).not.toBeNull();
      expect(detail!.textContent).toContain("Build");
      expect(detail!.textContent).toContain("Build the slice");
      expect(document.body.style.overflow).toBe("hidden");
      wrapper.unmount();
      await settle();
      expect(document.body.style.overflow).toBe("");
      expect(document.body.querySelector('[data-test="team-flow-board-modal"]')).toBeNull();
    } finally {
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = OriginalRO;
    }
  });

  it("releases the back layer whether the modal is closed or unmounted with it open", async () => {
    const goal = makeGoal();
    modalLayers.value = [];

    // Close through the button: the layer must be gone, not just hidden.
    const closed = mount(TeamFlowCanvas, {
      props: { tasks: goal.tasks, roles: goal.roles },
      global: { plugins: [i18n] },
      attachTo: document.body,
    });
    await settle();
    await closed.get('[data-test="team-flow-board-expand"]').trigger("click");
    await settle();
    expect(modalLayers.value).toHaveLength(1);
    expect(document.body.style.overflow).toBe("hidden");
    (document.body.querySelector('[data-test="team-flow-board-modal-close"]') as HTMLElement).click();
    await settle();
    expect(modalLayers.value).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    closed.unmount();
    await settle();
    expect(modalLayers.value).toHaveLength(0);

    // Unmount while it is still open: nothing may stay registered behind it.
    const torn = mount(TeamFlowCanvas, {
      props: { tasks: goal.tasks, roles: goal.roles },
      global: { plugins: [i18n] },
      attachTo: document.body,
    });
    await settle();
    await torn.get('[data-test="team-flow-board-expand"]').trigger("click");
    await settle();
    expect(modalLayers.value).toHaveLength(1);
    torn.unmount();
    await settle();
    expect(modalLayers.value).toHaveLength(0);
    expect(document.body.style.overflow).toBe("");
    expect(document.body.querySelector('[data-test="team-flow-board-modal"]')).toBeNull();
  });

  it("sits the enlarged board above the mobile sheet so its nodes stay clickable", async () => {
    const goal = makeGoal();
    addRightSidebarTab("i1:t1", "team");
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
    });
    const wrapper = await mountShell(fixture, { width: 390 });
    await settle();
    await settle();
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    expect(sheet()).not.toBeNull();

    const canvas = sheet().querySelector<HTMLElement>('[data-test="team-flow-canvas"]')!;
    const expand = canvas.querySelector<HTMLElement>('[data-test="team-flow-board-expand"]')!;
    expect(expand).not.toBeNull();
    expand.click();
    await settle();

    const backdrop = document.body.querySelector<HTMLElement>('[data-test="team-flow-board-modal"]')!;
    expect(backdrop).not.toBeNull();
    // jsdom never applies scoped CSS, so the stacking order is asserted where it
    // lives: the board's backdrop must out-rank the mobile sheet's panel.
    const canvasSource = readFileSync(`${process.cwd()}/src/thread/right-sidebar/tabs/TeamFlowCanvas.vue`, "utf8");
    const sheetSource = readFileSync(`${process.cwd()}/src/components/MobileSheet.vue`, "utf8");
    const backdropZ = Number(/\.team-flow-modal-backdrop \{[^}]*z-index:\s*(\d+)/.exec(canvasSource)?.[1] ?? "0");
    const sheetZ = Number(/\.mobile-sheet-panel \{[^}]*z-index:\s*(\d+)/.exec(sheetSource)?.[1] ?? "0");
    expect(sheetZ).toBeGreaterThan(0);
    expect(backdropZ).toBeGreaterThan(sheetZ);
    // The sheet already owns a layer; the board must sit on top of it, not replace it.
    const layersWithBoard = modalLayers.value.length;
    expect(layersWithBoard).toBeGreaterThan(1);
    expect(modalLayers.value.at(-1)?.id).toBe("team-flow-modal-1");
    const nodes = backdrop.querySelectorAll<HTMLElement>('[data-test="team-flow-node"]');
    expect(nodes.length).toBeGreaterThan(0);
    nodes[1]!.click();
    await settle();
    expect(backdrop.querySelector('[data-test="team-flow-node-detail"]')).not.toBeNull();
    (backdrop.querySelector('[data-test="team-flow-board-modal-close"]') as HTMLElement).click();
    await settle();
    expect(document.body.querySelector('[data-test="team-flow-board-modal"]')).toBeNull();
    // Only the board's own layer leaves; the enclosing sheet keeps its one.
    expect(modalLayers.value).toHaveLength(layersWithBoard - 1);
    wrapper.unmount();
  });

  it("shows a delete outcome and a run failure in a blank conversation with Team mode off", async () => {
    const flow = makeFlow();
    addRightSidebarTab("i1:t1", "team");
    const fixture = setup({
      settings: {},
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await settle();
    await settle();
    // No goal and Team off: only the saved-flow card can carry the outcome.
    expect(wrapper.find('[data-test="team-flow-board"]').exists()).toBe(false);
    const flows = wrapper.get('[data-test="team-flows"]');
    await flows.get('[data-test="team-flow-delete"]').trigger("click");
    await flows.get('[data-test="team-flow-delete-confirm-button"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowDeleteCalls).toHaveLength(1);
    expect(flows.get('[data-test="team-flow-success"]').text()).toContain("Flow deleted");
    wrapper.unmount();

    const failing = setup({
      settings: {},
      goals: [],
      flows: [summaryOf(makeFlow())],
      flowDetails: { f1: makeFlow() },
      flowRunError: RPC("dedicated-workspace-restricted", "dedicated workspace cannot run flows"),
    });
    const failWrapper = await mountShell(failing);
    await settle();
    await settle();
    await failWrapper.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    await settle();
    const error = failWrapper.get('[data-test="team-flows"]').get('[data-test="team-flow-error"]');
    expect(error.text().toLowerCase()).toContain("project");
    failWrapper.unmount();
  });

  it("lets a saved-flow preview open the enlarged board too", async () => {
    const flow = makeFlow();
    addRightSidebarTab("i1:t1", "team");
    const fixture = setup({
      settings: {},
      goals: [],
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await settle();
    await settle();
    await wrapper.get('[data-test="team-flow-preview"]').trigger("click");
    await settle();
    const preview = wrapper.get('[data-test="team-flow-preview-panel"]');
    const expand = preview.find('[data-test="team-flow-board-expand"]');
    expect(expand.exists()).toBe(true);
    await expand.trigger("click");
    await settle();
    const modal = document.body.querySelector<HTMLElement>('[data-test="team-flow-board-modal"]');
    expect(modal).not.toBeNull();
    expect(modal!.querySelectorAll('[data-test="team-flow-node"]').length).toBeGreaterThan(0);
    (modal!.querySelector('[data-test="team-flow-board-modal-close"]') as HTMLElement).click();
    await settle();
    expect(document.body.querySelector('[data-test="team-flow-board-modal"]')).toBeNull();
    wrapper.unmount();
  });

  it("edits a saved flow, saves with CAS, and runs only the saved version", async () => {
    const flow = makeFlow();
    const goal = makeGoal();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [goal],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowGetCalls).toEqual([{ instanceId: "i1", flowId: "f1" }]);
    const host = wrapper.get('[data-test="team-flow-editor-host"]');
    expect(host.find('[data-test="team-flow-editor"]').exists()).toBe(true);
    expect(host.get('[data-test="team-flow-editor-host-name"]').text()).toBe("Release flow");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);

    await editFlowTaskTitle(wrapper, "Plan saved");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-flow-editor-run-note"]').text()).toContain("saved version");
    const key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f1")!;
    expect(localStorage.getItem(key)).toContain("Plan saved");

    // A dirty draft never travels with Run: only the saved flow identity does.
    await wrapper.get('[data-test="team-flow-run"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(1);
    expect(fixture.flowRunCalls[0]).toMatchObject({ instanceId: "i1", flowId: "f1", leadThreadId: "t1" });
    expect(fixture.flowRunCalls[0]).not.toHaveProperty("tasks");
    expect(fixture.flowRunCalls[0]).not.toHaveProperty("roles");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);

    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(1);
    expect(fixture.flowSaveCalls[0]).toMatchObject({
      instanceId: "i1",
      flowId: "f1",
      expectedVersion: 1,
      name: "Release flow",
      description: "Ship a release",
      workspaceId: "w1",
    });
    const savedTasks = fixture.flowSaveCalls[0]!.tasks as Array<{ id: string; title: string }>;
    expect(savedTasks.find((task) => task.id === "plan")?.title).toBe("Plan saved");
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-save-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-flow-success"]').text()).toContain("Release flow");
    expect(localStorage.getItem(key)).toBeNull();

    // applySavedFlow adopted version 2 as the new baseline for the next save.
    await editFlowTaskTitle(wrapper, "Plan v3");
    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(2);
    expect(fixture.flowSaveCalls[1]).toMatchObject({ flowId: "f1", expectedVersion: 2 });
    expect((fixture.flowSaveCalls[1]!.tasks as Array<{ id: string; title: string }>).find((task) => task.id === "plan")?.title).toBe("Plan v3");

    await wrapper.get('[data-test="team-flow-editor-close"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-host"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Plan v3");
    wrapper.unmount();
  });

  it("focuses the editor on open, returns focus on close, flags drafts on cards, and protects discard/delete", async () => {
    const flow = makeFlow();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const edit = wrapper.get('[data-test="team-flow-edit"]');
    await edit.trigger("click");
    await settle();
    await settle();
    const host = wrapper.get('[data-test="team-flow-editor-host"]');
    expect(host.attributes("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(host.element);

    await editFlowTaskTitle(wrapper, "Draft before close");
    await wrapper.get('[data-test="team-flow-editor-close"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-host"]').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-test="team-flow-edit"]').element);
    const card = wrapper.get('[data-test="team-flow-card"][data-flow-id="f1"]');
    expect(card.find('[data-test="team-flow-draft-badge"]').exists()).toBe(true);

    await card.get('[data-test="team-flow-delete"]').trigger("click");
    expect(card.get('[data-test="team-flow-delete-confirm"]').text().toLowerCase()).toContain("unsaved draft");
    await card.get('[data-test="team-flow-delete-cancel"]').trigger("click");

    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-flow-editor-draft-restored"]').text()).toContain("Unsaved flow draft restored");
    const discard = wrapper.get('[data-test="team-flow-editor-discard"]');
    await discard.trigger("click");
    await settle();
    const confirmation = useConfirmState().value;
    expect(confirmation?.title).toContain("Discard unsaved flow edits");
    expect(confirmation?.tone).toBe("danger");
    settleConfirm(false);
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Draft before close");

    await discard.trigger("click");
    await settle();
    expect(useConfirmState().value?.title).toContain("Discard unsaved flow edits");
    settleConfirm(true);
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-flow-editor-close"]').trigger("click");
    await settle();
    expect(card.find('[data-test="team-flow-draft-badge"]').exists()).toBe(false);
    expect(fixture.flowSaveCalls).toHaveLength(0);
    wrapper.unmount();
  });

  it("keeps a conflicting draft, preserves it on reload failure, and reloads only a successful matching snapshot", async () => {
    const flow = makeFlow();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    await editFlowTaskTitle(wrapper, "Local draft");

    // Simulate another device saving the same flow while this draft is open.
    const remote = await (fixture.fake.client.rpc as unknown as Record<string, (input: unknown) => Promise<{ flow: FlowDetail }>>)["plugin.team.flow.save"]!({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 1,
      roles: flow.roles,
      tasks: flow.tasks,
    });
    expect(remote.flow.version).toBe(2);

    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(2);
    expect(fixture.flowSaveCalls[1]).toMatchObject({ flowId: "f1", expectedVersion: 1 });
    expect(wrapper.get('[data-test="team-flow-editor-conflict"]').text()).toContain("2");
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Local draft");
    expect(wrapper.get('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
    const key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f1")!;
    expect(localStorage.getItem(key)).toContain("Local draft");

    // Reload failure keeps the draft and the conflict confirmation.
    const originalGet = fixture.handlers["plugin.team.flow.get"]!;
    let failGet = true;
    fixture.handlers["plugin.team.flow.get"] = (input) => {
      if (failGet) return Promise.reject(RPC("network-error", "offline"));
      return originalGet(input);
    };
    await wrapper.get('[data-test="team-flow-editor-reload"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-flow-editor-reload-error"]').text()).toContain("offline");
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Local draft");
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(true);
    expect(localStorage.getItem(key)).toContain("Local draft");

    // A newer remote snapshot arrives; explicit reload adopts only that fetch.
    await (fixture.fake.client.rpc as unknown as Record<string, (input: unknown) => Promise<unknown>>)["plugin.team.flow.save"]!({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow v3",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 2,
      roles: flow.roles,
      tasks: flow.tasks,
    });
    failGet = false;
    await wrapper.get('[data-test="team-flow-editor-reload"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-dirty"]').exists()).toBe(false);
    expect(localStorage.getItem(key)).toBeNull();
    expect(wrapper.get('[data-test="team-flow-editor-host-name"]').text()).toBe("Release flow v3");
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Plan");

    // The reloaded version is the next save's expectedVersion.
    await editFlowTaskTitle(wrapper, "After reload");
    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.flowSaveCalls.at(-1)).toMatchObject({ flowId: "f1", expectedVersion: 3 });
    wrapper.unmount();
  });

  it("keeps mobile flow drafts isolated by scope and flow identity and restores only the matching draft", async () => {
    const flow1 = makeFlow({ flowId: "f1", name: "Release flow" });
    const flow2 = makeFlow({ flowId: "f2", name: "Second flow" });
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow1), summaryOf(flow2)],
      flowDetails: { f1: flow1, f2: flow2 },
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    const clickInSheet = async (selector: string): Promise<void> => {
      const element = sheet().querySelector<HTMLElement>(selector)!;
      expect(element, selector).not.toBeNull();
      element.click();
      await settle();
      await settle();
    };
    const editMobileTitle = async (title: string): Promise<void> => {
      const card = sheet().querySelector<HTMLElement>('[data-test="team-flow-editor-card"][data-task-id="plan"]')!;
      card.click();
      await settle();
      const input = sheet().querySelector<HTMLInputElement>('[data-test="team-flow-editor-title-input"]')!;
      input.value = title;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      sheet().querySelector<HTMLElement>('[data-test="team-flow-editor-title-save"]')!.click();
      await settle();
    };

    // Draft for f1 in conversation t1.
    await clickInSheet('[data-test="team-flow-card"][data-flow-id="f1"] [data-test="team-flow-edit"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-host-name"]')!.textContent).toContain("Release flow");
    await editMobileTitle("T1 draft");
    const t1Key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f1")!;
    expect(localStorage.getItem(t1Key)).toContain("T1 draft");
    await clickInSheet('[data-test="team-flow-editor-close"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-host"]')).toBeNull();

    // Another flow identity in the same scope has no bleed from f1.
    await clickInSheet('[data-test="team-flow-card"][data-flow-id="f2"] [data-test="team-flow-edit"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-host-name"]')!.textContent).toContain("Second flow");
    expect(sheet().querySelector('[data-test="team-flow-editor-dirty"]')).toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-editor-card"][data-task-id="plan"]')!.textContent).toContain("Plan");
    await clickInSheet('[data-test="team-flow-editor-close"]');
    expect(flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f2")).not.toBeNull();
    expect(localStorage.getItem(flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f2")!)).toBeNull();

    // Same flow in another conversation starts clean, with its own storage key.
    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    await clickInSheet('[data-test="team-flow-card"][data-flow-id="f1"] [data-test="team-flow-edit"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-dirty"]')).toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-editor-draft-restored"]')).toBeNull();
    await editMobileTitle("T2 draft");
    const t2Key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t2", "f1")!;
    expect(t2Key).not.toBe(t1Key);
    expect(localStorage.getItem(t2Key)).toContain("T2 draft");
    expect(localStorage.getItem(t1Key)).toContain("T1 draft");
    await clickInSheet('[data-test="team-flow-editor-close"]');

    // Returning restores only the matching conversation's draft.
    await wrapper.get('[data-test="mobile-pane-previous"]').trigger("click");
    await settle();
    await settle();
    await clickInSheet('[data-test="team-flow-card"][data-flow-id="f1"] [data-test="team-flow-edit"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-draft-restored"]')).not.toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-editor-card"][data-task-id="plan"]')!.textContent).toContain("T1 draft");
    await clickInSheet('[data-test="team-flow-editor-close"]');

    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    await clickInSheet('[data-test="team-flow-card"][data-flow-id="f1"] [data-test="team-flow-edit"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-draft-restored"]')).not.toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-editor-card"][data-task-id="plan"]')!.textContent).toContain("T2 draft");
    wrapper.unmount();
  });

  it("ignores late flow load and save responses after the same panel switches conversations", async () => {
    const flow = makeFlow();
    const getGate = deferred<unknown>();
    const saveGate = deferred<unknown>();
    let gatedGets = 0;
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowSaveDeferred: saveGate,
    });
    const originalGet = fixture.handlers["plugin.team.flow.get"]!;
    fixture.handlers["plugin.team.flow.get"] = async (input) => {
      gatedGets += 1;
      if (gatedGets === 1) await getGate.promise;
      return originalGet(input);
    };
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    sheet().querySelector<HTMLElement>('[data-test="team-flow-edit"]')!.click();
    await settle();
    expect(sheet().querySelector('[data-test="team-flow-editor-loading"]')).not.toBeNull();
    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    getGate.resolve(undefined);
    await settle();
    await settle();
    expect(sheet().querySelector('[data-test="team-flow-editor-host"]')).toBeNull();

    // A fresh open in the second conversation works and resolves the late response harmlessly.
    sheet().querySelector<HTMLElement>('[data-test="team-flow-edit"]')!.click();
    await settle();
    await settle();
    expect(gatedGets).toBe(2);
    expect(sheet().querySelector('[data-test="team-flow-editor-host-name"]')!.textContent).toContain("Release flow");
    expect(sheet().querySelector('[data-test="team-flow-editor-dirty"]')).toBeNull();
    sheet().querySelector<HTMLElement>('[data-test="team-flow-editor-card"][data-task-id="plan"]')!.click();
    await settle();
    const input = sheet().querySelector<HTMLInputElement>('[data-test="team-flow-editor-title-input"]')!;
    input.value = "Stale save";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    sheet().querySelector<HTMLElement>('[data-test="team-flow-editor-title-save"]')!.click();
    await settle();
    sheet().querySelector<HTMLElement>('[data-test="team-flow-editor-save"]')!.click();
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(1);

    // Switch again while the save is in flight; resolving it must not leak into t1.
    await wrapper.get('[data-test="mobile-pane-previous"]').trigger("click");
    await settle();
    await settle();
    saveGate.resolve(undefined);
    await settle();
    await settle();
    expect(sheet().querySelector('[data-test="team-flow-editor-host"]')).toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-success"]')).toBeNull();
    const editButton = sheet().querySelector<HTMLElement>('[data-test="team-flow-edit"]')!;
    expect(editButton.hasAttribute("disabled")).toBe(false);
    editButton.click();
    await settle();
    await settle();
    expect(sheet().querySelector('[data-test="team-flow-editor-host"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("drops a late reload snapshot after switching conversations and keeps the draft", async () => {
    const flow = makeFlow();
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    const click = async (selector: string): Promise<void> => {
      const element = sheet().querySelector<HTMLElement>(selector)!;
      expect(element, selector).not.toBeNull();
      element.click();
      await settle();
      await settle();
    };
    await click('[data-test="team-flow-edit"]');
    await click('[data-test="team-flow-editor-card"][data-task-id="plan"]');
    const input = sheet().querySelector<HTMLInputElement>('[data-test="team-flow-editor-title-input"]')!;
    input.value = "Stale reload draft";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    await click('[data-test="team-flow-editor-title-save"]');
    const key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f1")!;
    expect(localStorage.getItem(key)).toContain("Stale reload draft");

    await (fixture.fake.client.rpc as unknown as Record<string, (input: unknown) => Promise<unknown>>)["plugin.team.flow.save"]!({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 1,
      roles: flow.roles,
      tasks: flow.tasks,
    });
    await click('[data-test="team-flow-editor-save"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-conflict"]')!.textContent).toContain("2");

    const originalGet = fixture.handlers["plugin.team.flow.get"]!;
    const reloadGate = deferred<unknown>();
    let reloadGated = false;
    fixture.handlers["plugin.team.flow.get"] = async (request) => {
      if (!reloadGated) {
        reloadGated = true;
        await reloadGate.promise;
      }
      return originalGet(request);
    };
    sheet().querySelector<HTMLElement>('[data-test="team-flow-editor-reload"]')!.click();
    await settle();
    expect(reloadGated).toBe(true);
    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    reloadGate.resolve(undefined);
    await settle();
    await settle();
    expect(sheet().querySelector('[data-test="team-flow-editor-host"]')).toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-success"]')).toBeNull();
    expect(localStorage.getItem(key)).toContain("Stale reload draft");

    await wrapper.get('[data-test="mobile-pane-previous"]').trigger("click");
    await settle();
    await settle();
    await click('[data-test="team-flow-edit"]');
    expect(sheet().querySelector('[data-test="team-flow-editor-draft-restored"]')).not.toBeNull();
    expect(sheet().querySelector('[data-test="team-flow-editor-card"][data-task-id="plan"]')!.textContent).toContain("Stale reload draft");
    expect(sheet().querySelector('[data-test="team-flow-editor-dirty"]')).not.toBeNull();
    expect(localStorage.getItem(key)).toContain("Stale reload draft");
    wrapper.unmount();
  });

  it("shows explicit reload pending, blocks re-requests and editing, and unlocks on failure", async () => {
    const flow = makeFlow();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    await editFlowTaskTitle(wrapper, "Local draft");

    const remote = await (fixture.fake.client.rpc as unknown as Record<string, (input: unknown) => Promise<{ flow: FlowDetail }>>)["plugin.team.flow.save"]!({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 1,
      roles: flow.roles,
      tasks: flow.tasks,
    });
    expect(remote.flow.version).toBe(2);
    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-flow-editor-conflict"]').text()).toContain("2");

    const originalGet = fixture.handlers["plugin.team.flow.get"]!;
    const reloadGate = deferred<unknown>();
    let getCalls = 0;
    fixture.handlers["plugin.team.flow.get"] = async (input) => {
      getCalls += 1;
      await reloadGate.promise;
      return originalGet(input);
    };
    const reloadButton = wrapper.get('[data-test="team-flow-editor-reload"]');
    await reloadButton.trigger("click");
    await settle();
    expect(getCalls).toBe(1);
    expect(reloadButton.attributes("disabled")).toBeDefined();
    expect(reloadButton.text()).toContain("Reloading");
    expect(wrapper.get('[data-test="team-flow-editor-title-input"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="team-flow-editor-undo"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="team-flow-editor-discard"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();

    await reloadButton.trigger("click");
    await settle();
    expect(getCalls).toBe(1);

    reloadGate.reject(RPC("network-error", "offline"));
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-flow-editor-reload-error"]').text()).toContain("offline");
    expect(reloadButton.attributes("disabled")).toBeUndefined();
    expect(reloadButton.text()).not.toContain("Reloading");
    expect(wrapper.get('[data-test="team-flow-editor-title-input"]').attributes("disabled")).toBeUndefined();
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Local draft");
    const key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f1")!;
    expect(localStorage.getItem(key)).toContain("Local draft");
    wrapper.unmount();
  });

  it("disables Run for the same flow while saving and allows it only after the saved version lands", async () => {
    const flow = makeFlow();
    const saveGate = deferred<unknown>();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
      flowSaveDeferred: saveGate,
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    await editFlowTaskTitle(wrapper, "Plan saved");
    const runButton = () => wrapper.get('[data-test="team-flow-run"]');
    expect(runButton().attributes("disabled")).toBeUndefined();

    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    expect(fixture.flowSaveCalls).toHaveLength(1);
    expect(runButton().attributes("disabled")).toBeDefined();
    (runButton().element as HTMLButtonElement).disabled = false;
    await runButton().trigger("click");
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(0);

    saveGate.resolve(undefined);
    await settle();
    await settle();
    await settle();
    expect(fixture.getFlowDetail("f1")?.version).toBe(2);
    expect(fixture.getFlowDetail("f1")?.tasks.find((task) => task.id === "plan")?.title).toBe("Plan saved");
    expect(runButton().attributes("disabled")).toBeUndefined();
    await runButton().trigger("click");
    await settle();
    await settle();
    expect(fixture.flowRunCalls).toHaveLength(1);
    expect(fixture.flowRunCalls[0]).toMatchObject({ instanceId: "i1", flowId: "f1", leadThreadId: "t1" });
    wrapper.unmount();
  });

  it("refreshes saved flow summaries after conflict adopts a newer version and after reload", async () => {
    const flow = makeFlow();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    await editFlowTaskTitle(wrapper, "Local draft");
    const save = (fixture.fake.client.rpc as unknown as Record<string, (input: unknown) => Promise<{ flow: FlowDetail }>>)["plugin.team.flow.save"]!;
    await save({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow v2",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 1,
      roles: flow.roles,
      tasks: [...flow.tasks, { id: "verify", title: "Verify", roleId: "dev", dependsOn: ["ship"] }],
    });
    await wrapper.get('[data-test="team-flow-editor-save"]').trigger("click");
    await settle();
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-flow-editor-host-name"]').text()).toBe("Release flow v2");
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Local draft");
    expect(wrapper.get('[data-test="team-flow-card"]').text()).toContain("Release flow v2");
    expect(wrapper.get('[data-test="team-flow-card-nodes"]').text()).toBe("3 tasks");

    await save({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow v3",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 2,
      roles: flow.roles,
      tasks: [
        ...flow.tasks,
        { id: "verify", title: "Verify", roleId: "dev", dependsOn: ["ship"] },
        { id: "announce", title: "Announce", roleId: "lead", dependsOn: ["verify"] },
      ],
    });
    await wrapper.get('[data-test="team-flow-editor-reload"]').trigger("click");
    await settle();
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-flow-editor-host-name"]').text()).toBe("Release flow v3");
    expect(wrapper.get('[data-test="team-flow-card"]').text()).toContain("Release flow v3");
    expect(wrapper.get('[data-test="team-flow-card-nodes"]').text()).toBe("4 tasks");
    wrapper.unmount();
  });

  it("shows conflict immediately when a restored draft was saved against an older flow version", async () => {
    const flow = makeFlow();
    const fixture = setup({
      settings: { teamMode: true },
      goals: [makeGoal()],
      progress: makeProgress(),
      flows: [summaryOf(flow)],
      flowDetails: { f1: flow },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    await editFlowTaskTitle(wrapper, "Closed draft");
    const key = flowEditorDraftStorageKey(fixture.store.recentNamespace(), "i1:t1", "f1")!;
    expect(localStorage.getItem(key)).toContain("Closed draft");
    await wrapper.get('[data-test="team-flow-editor-close"]').trigger("click");
    await settle();

    const save = (fixture.fake.client.rpc as unknown as Record<string, (input: unknown) => Promise<{ flow: FlowDetail }>>)["plugin.team.flow.save"]!;
    await save({
      instanceId: "i1",
      flowId: "f1",
      name: "Release flow v2",
      description: "Ship a release",
      workspaceId: "w1",
      expectedVersion: 1,
      roles: flow.roles,
      tasks: flow.tasks,
    });
    expect(fixture.flowSaveCalls).toHaveLength(1);

    await wrapper.get('[data-test="team-flow-edit"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-draft-restored"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-flow-editor-conflict"]').text()).toContain("2");
    expect(wrapper.get('[data-test="team-flow-editor-save"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Closed draft");
    expect(fixture.flowSaveCalls).toHaveLength(1);

    await wrapper.get('[data-test="team-flow-editor-reload"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-flow-editor-conflict"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-flow-editor-draft-restored"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-flow-editor-card"][data-task-id="plan"]').text()).toContain("Plan");
    expect(localStorage.getItem(key)).toBeNull();
    wrapper.unmount();
  });
});