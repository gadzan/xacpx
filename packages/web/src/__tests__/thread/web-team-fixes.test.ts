import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { addRightSidebarTab, resetRightSidebarStore, rightSidebarSession } from "../../thread/right-sidebar";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import { deferred, fakeClient, makeEvent, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const STORAGE_KEY = "xacpx.rightSidebar.v1";
const scope = { instanceId: "i1", threadId: "t1" };
const TEAM_PLUGIN = {
  id: "plugin-team-mode",
  name: "Team",
  version: "1.0.0",
  enabled: true,
  revision: 1,
  rpcs: [],
};
const FILES_PLUGIN = {
  id: "plugin-files-explorer",
  name: "Files",
  version: "1.0.0",
  enabled: true,
  revision: 1,
  rpcs: [],
};
const RPC = (code: string, message = code) => Object.assign(new Error(message), { code });

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

interface SetupOptions {
  hostMode?: "local" | "relay";
  kind?: Thread["kind"];
  workspaceId?: string;
  settings?: Record<string, unknown>;
  threads?: Thread[];
  workspaces?: Workspace[];
  workspacesByInstance?: Record<string, Workspace[]>;
  plugins?: Array<Record<string, unknown>>;
  pluginsByInstance?: Record<string, Array<Record<string, unknown>>>;
  goals?: Array<Record<string, any>>;
  progress?: Record<string, any> | ((input: unknown) => Record<string, any> | Promise<Record<string, any>>);
  progressError?: Error;
  goalListError?: Error | ((input: unknown) => unknown);
  workspacesErrors?: number;
  threadGetErrors?: number;
  pluginListErrors?: number;
  updateDeferred?: ReturnType<typeof deferred<unknown>>;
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
  for (const thread of options.threads?.slice(1) ?? []) {
    threads.set(`${thread.executionInstanceId && thread.executionInstanceId !== "i1" ? "i1" : "i1"}:${thread.id}`, thread);
  }
  // Keep a map keyed by instanceId:threadId; extra threads default to i1.
  const extra = options.threads?.slice(1) ?? [];
  for (const thread of extra) threads.set(`i1:${thread.id}`, thread);
  if (options.threads?.[0]) threads.set("i1:t1", options.threads[0]);

  const workspacesByInstance = options.workspacesByInstance ?? {};
  const defaultWorkspaces = options.workspaces ?? [makeWorkspace("w1", { name: "Repo", cwd: "/repo" })];
  let plugins = options.plugins ?? [FILES_PLUGIN, TEAM_PLUGIN];
  const pluginsByInstance: Record<string, Array<Record<string, unknown>>> = options.pluginsByInstance ?? {};
  const goals = [...(options.goals ?? [])];
  let progress = options.progress;
  let workspacesErrorRemaining = options.workspacesErrors ?? 0;
  let threadGetErrorRemaining = options.threadGetErrors ?? 0;
  let pluginListErrorRemaining = options.pluginListErrors ?? 0;
  let goalListFailed = false;
  let getCalls = 0;
  const updates: Array<Record<string, unknown>> = [];
  const goalCalls: string[] = [];
  const progressCalls: unknown[] = [];

  function threadKey(input: unknown): { instanceId: string; threadId: string } {
    const value = input as { instanceId?: string; threadId?: string };
    return { instanceId: value?.instanceId ?? "i1", threadId: value?.threadId ?? "t1" };
  }

  const handlers: Record<string, (input: unknown, routing?: any) => unknown> = {
    "remote.instances.list": () => ({
      instances: [makeRuntimeStatus("i1", { name: "Workbench" }), makeRuntimeStatus("i2", { name: "Other" })],
    }),
    "threads.list": (input) => {
      const instanceId = (input as { instanceId?: string } | undefined)?.instanceId ?? "i1";
      return { items: [...threads.entries()].filter(([key]) => key.startsWith(`${instanceId}:`)).map(([, thread]) => thread) };
    },
    "threads.get": (input) => {
      getCalls += 1;
      const { instanceId, threadId } = threadKey(input);
      if (threadGetErrorRemaining > 0) {
        threadGetErrorRemaining -= 1;
        throw new Error("threads.get failed");
      }
      const thread = threads.get(`${instanceId}:${threadId}`);
      if (!thread) throw new Error(`thread not found ${instanceId}:${threadId}`);
      return { thread };
    },
    "threads.timeline.get": (input) => {
      const { instanceId, threadId } = threadKey(input);
      const thread = threads.get(`${instanceId}:${threadId}`);
      return { events: [], hasMore: false, clearEpoch: thread?.clearEpoch ?? 0, revision: thread?.revision ?? 1 };
    },
    "interactions.list": () => ({ interactions: [] }),
    "workspaces.list": (input) => {
      if (workspacesErrorRemaining > 0) {
        workspacesErrorRemaining -= 1;
        throw new Error("workspaces.list failed");
      }
      const instanceId = (input as { executionInstanceId?: string; instanceId?: string } | undefined)?.executionInstanceId
        ?? (input as { instanceId?: string } | undefined)?.instanceId
        ?? "i1";
      return { workspaces: workspacesByInstance[instanceId] ?? defaultWorkspaces };
    },
    "plugins.list": (_input, routing) => {
      if (pluginListErrorRemaining > 0) {
        pluginListErrorRemaining -= 1;
        throw new Error("plugins.list failed");
      }
      if (routing?.instanceId && pluginsByInstance[routing.instanceId]) return { plugins: pluginsByInstance[routing.instanceId] };
      return { plugins };
    },
    "plugin.market.catalog": () => ({ plugins: [] }),
    "plugin.team.goal.list": (input) => {
      goalCalls.push("list");
      if (options.goalListError) {
        if (typeof options.goalListError === "function") {
          const result = options.goalListError(input);
          if (result !== undefined) return result;
        } else {
          throw options.goalListError;
        }
      }
      if (goalListFailed) throw RPC("unknown-rpc", "goal.list unavailable");
      const leadThreadId = (input as { leadThreadId?: string } | undefined)?.leadThreadId;
      return { goals: goals.filter((goal) => !leadThreadId || goal.leadThreadId === leadThreadId) };
    },
    "plugin.team.goal.get": (input) => {
      goalCalls.push("get");
      const goalId = (input as { goalId?: string } | undefined)?.goalId;
      const goal = goals.find((entry) => entry.id === goalId);
      if (!goal) throw new Error(`goal not found: ${goalId}`);
      return { goal };
    },
    "plugin.team.goal.progress": async (input) => {
      progressCalls.push(input);
      if (options.progressError) throw options.progressError;
      if (progress === undefined) throw RPC("unknown-rpc", "unknown RPC plugin.team.goal.progress");
      const value = typeof progress === "function" ? await progress(input) : progress;
      return { progress: value };
    },
    "threads.update": async (input) => {
      const payload = input as {
        instanceId?: string;
        threadId?: string;
        expectedRevision?: number;
        settings?: Record<string, unknown>;
      };
      updates.push(payload as unknown as Record<string, unknown>);
      if (options.updateDeferred) await options.updateDeferred.promise;
      const key = `${payload.instanceId ?? "i1"}:${payload.threadId ?? "t1"}`;
      const currentThread = threads.get(key);
      if (!currentThread) throw new Error(`thread not found ${key}`);
      if (payload.expectedRevision !== undefined && payload.expectedRevision !== currentThread.revision) {
        throw RPC("revision-conflict", "revision conflict");
      }
      const nextThread: Thread = {
        ...currentThread,
        revision: currentThread.revision + 1,
        settings: {
          ...(currentThread.settings as Record<string, unknown> ?? {}),
          ...(payload.settings ?? {}),
        },
      };
      threads.set(key, nextThread);
      const pane = store.pane({ instanceId: payload.instanceId ?? "i1", threadId: payload.threadId ?? "t1" });
      if (pane) pane.thread = nextThread;
      return { thread: nextThread };
    },
  };
  const fake = fakeClient(handlers);
  if (options.hostMode) {
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: options.hostMode });
  }
  const store = createThreadEngine(fake.client);
  if (!options.skipInitialThread) {
    for (const [key, thread] of threads) {
      const [instanceId, ...rest] = key.split(":");
      const scopeValue = { instanceId, threadId: rest.join(":") };
      store.ensurePane(scopeValue).thread = thread;
    }
  } else {
    store.ensurePane(scope);
  }
  return {
    fake,
    store,
    updates,
    goalCalls,
    progressCalls,
    getGetCalls: () => getCalls,
    getThread: (id = "t1", instanceId = "i1") => threads.get(`${instanceId}:${id}`),
    setThread: (thread: Thread, instanceId = "i1") => {
      threads.set(`${instanceId}:${thread.id}`, thread);
      const pane = store.pane({ instanceId, threadId: thread.id });
      if (pane) pane.thread = thread;
    },
    addGoal: (goal: Record<string, any>) => { goals.push(goal); },
    setGoals: (next: Array<Record<string, any>>) => { goals.splice(0, goals.length, ...next); },
    setWorkspaces: (next: Workspace[], instanceId?: string) => {
      if (instanceId) workspacesByInstance[instanceId] = next;
      else defaultWorkspaces.splice(0, defaultWorkspaces.length, ...next);
    },
    setPlugins: (next: Array<Record<string, unknown>>) => { plugins = next; },
    setWorkspacesErrors: (count: number) => { workspacesErrorRemaining = count; },
    setProgress: (next: typeof progress) => { progress = next; },
    setGoalListFailed: (value: boolean) => { goalListFailed = value; },
    setGoalListError: (value: Error | null) => { options.goalListError = value ?? undefined; },
    setPluginListErrors: (count: number) => { pluginListErrorRemaining = count; },
  };
}

async function mountShell(
  fixture: ReturnType<typeof setup>,
  options: {
    width?: number;
    panes?: Array<{ instanceId: string; threadId: string }>;
    locale?: string;
    attachTo?: HTMLElement;
  } = {},
) {
  window.innerWidth = options.width ?? 1280;
  const wrapper = mount(WorkbenchShell, {
    props: {
      store: fixture.store,
      initialPanes: options.panes ?? [scope],
      autoLoad: false,
      ...(options.locale ? { locale: options.locale } : {}),
    },
    attachTo: options.attachTo ?? document.body,
  });
  await flushPromises();
  await flushPromises();
  await nextTick();
  return wrapper;
}

async function clickTeamEntry(wrapper: Awaited<ReturnType<typeof mountShell>>): Promise<void> {
  await wrapper.get('[data-test="thread-team-toggle"]').trigger("click");
  await flushPromises();
  await flushPromises();
  await nextTick();
}

function activeGoalFixture(overrides: Record<string, any> = {}) {
  return {
    id: "g1",
    instanceId: "i1",
    leadThreadId: "t1",
    goalKey: "conversation:t1",
    title: "Launch team",
    executionWorkspaceId: "w1",
    updatedAt: "2026-12-04T00:00:00.000Z",
    plan: { source: "turn:t1", status: "planned", submittedAt: "2026-12-04T00:00:00.000Z" },
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [{ id: "task-a", title: "Build slice", roleId: "dev", dependsOn: [], status: "planned" }],
    ...overrides,
  };
}

async function settle(wrapper?: { unmount(): void }) {
  await nextTick();
  await flushPromises();
  await nextTick();
  if (wrapper) void wrapper;
}

beforeEach(() => {
  clearSidebarStorage();
  localStorage.removeItem("relay-locale");
  document.documentElement.lang = "en";
  resetRightSidebarStore();
  clearAllCenterTabs();
  window.innerWidth = 1280;
});

afterEach(() => {
  clearSidebarStorage();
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

describe("Team mode is explicit: opening never re-enables an exit", () => {
  it("never re-enables Team after an explicit exit and switching conversations on desktop", async () => {
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: {} }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: {} }),
      ],
    });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    // A default-ready conversation opens without writing anything.
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({ threadId: "t1", settings: { teamMode: false } });
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await settle();
    await settle();

    // The explicit exit survives the round trip and no entry click overwrote it.
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.getThread("t1")?.settings).toMatchObject({ teamMode: false });
    expect(fixture.getThread("t2")?.settings ?? {}).not.toHaveProperty("teamMode");
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("data-team-mode")).toBe("off");
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("aria-pressed")).toBe("false");
    wrapper.unmount();
  });

  it("clears the mobile sheet token on scope switch so a reused sheet never writes the new conversation", async () => {
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: false } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: {} }),
      ],
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    // t1 exited Team; opening its sheet writes nothing.
    expect(fixture.updates).toHaveLength(0);
    const sheetStatus = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="team-mode-status"]');
    expect(sheetStatus()?.getAttribute("data-team-mode")).toBe("off");
    const sheetAction = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="team-mode-action"]');
    expect(sheetAction()?.textContent?.trim()).toBe("Resume Team");

    // Switch to t2 while the sheet stays mounted/reused.
    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(fixture.getThread("t2")?.settings ?? {}).not.toHaveProperty("teamMode");
    expect(sheetStatus()?.getAttribute("data-team-mode")).toBe("ready");
    wrapper.unmount();
  });
});

describe("single reactive Team plugin availability", () => {
  it("hot-disables and hot-recovers a mounted panel and every desktop entry consistently", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(wrapper.find('[data-test="team-ready"]').exists()).toBe(true);

    fixture.store.ingest({ type: "plugin.changed", pluginId: "plugin-team-mode", enabled: false, revision: 2 } as never);
    await settle();

    expect(wrapper.get('[data-test="team-unavailable"]').isVisible()).toBe(true);
    expect(wrapper.find('[data-test="team-mode-status"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-mode-bar"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="thread-team-open"]')).toBeNull();
    document.body.querySelector<HTMLElement>('[data-test="thread-more-toggle"]')?.click();
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-add-team"]').exists()).toBe(false);

    fixture.setPlugins([FILES_PLUGIN, { ...TEAM_PLUGIN, revision: 3 }]);
    fixture.store.ingest({ type: "plugin.changed", pluginId: "plugin-team-mode", enabled: true, revision: 3 } as never);
    await settle();
    await settle();

    expect(wrapper.find('[data-test="team-unavailable"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    expect(wrapper.find('[data-test="team-ready"]').exists() || wrapper.find('[data-test="team-goal"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="thread-team-open"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("recovers a plugin that first failed both plugins.list and goal.list through the unavailable retry", async () => {
    const fixture = setup({
      settings: { teamMode: true },
      pluginListErrors: 99,
      goalListError: RPC("unknown-rpc", "goal.list unavailable"),
    });
    addRightSidebarTab("i1:t1", "team");
    const wrapper = await mountShell(fixture);
    await settle();
    expect(wrapper.get('[data-test="team-unavailable"]').isVisible()).toBe(true);
    expect(wrapper.find('[data-test="team-plugin-retry"]').exists()).toBe(true);
    fixture.setPluginListErrors(0);
    fixture.setGoalListError(null);
    await wrapper.get('[data-test="team-plugin-retry"]').trigger("click");
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-unavailable"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-ready"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("writes a goal.list unknown-rpc failure back to instance availability and recovers on plugin change", async () => {
    const fixture = setup({
      settings: { teamMode: true },
      goals: [activeGoalFixture()],
      goalListError: RPC("unknown-rpc", "goal.list unavailable"),
    });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(wrapper.get('[data-test="team-unavailable"]').isVisible()).toBe(true);
    expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(false);

    fixture.setGoalListError(null);
    fixture.setPlugins([FILES_PLUGIN, { ...TEAM_PLUGIN, revision: 2 }]);
    fixture.store.ingest({ type: "plugin.changed", pluginId: "plugin-team-mode", enabled: true, revision: 2 } as never);
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-unavailable"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Launch team");
    expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("keeps split panes' Team entries scoped to each pane's own instance availability", async () => {
    const fixture = setup({
      hostMode: "relay",
      threads: [
        makeThread({ id: "t1", title: "Local", workspaceId: "w1", revision: 1, settings: {} }),
        makeThread({ id: "r1", title: "Remote", workspaceId: "w2", revision: 1, settings: {} }),
      ],
      workspacesByInstance: {
        i1: [makeWorkspace("w1", { name: "Local WS" })],
        i2: [makeWorkspace("w2", { name: "Other WS" })],
      },
      pluginsByInstance: {
        i1: [FILES_PLUGIN, TEAM_PLUGIN],
        i2: [FILES_PLUGIN, { ...TEAM_PLUGIN, enabled: false }],
      },
    });
    // Store key uses i2:r1 for the second pane's thread.
    const t2 = makeThread({ id: "r1", title: "Remote", workspaceId: "w2", revision: 1, settings: {} });
    fixture.store.ensurePane({ instanceId: "i2", threadId: "r1" }).thread = t2;
    await fixture.store.ensureHostMode();
    const wrapper = await mountShell(fixture, {
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i2", threadId: "r1" }],
    });
    const pane0 = wrapper.get('[data-test="workbench-pane-0"]');
    const pane1 = wrapper.get('[data-test="workbench-pane-1"]');
    expect(pane0.find('[data-test="thread-team-toggle"]').exists()).toBe(true);
    expect(pane1.find('[data-test="thread-team-toggle"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("goal project locking and live refreshes", () => {
  it("locks the project picker once an active goal binds the execution project, in en and zh-CN", async () => {
    const goal = activeGoalFixture({ executionWorkspaceId: "w-pub-a" });
    const fixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: {
        botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" },
        teamMode: true,
        teamWorkspaceId: "w-pub-a",
      },
      workspaces: [
        makeWorkspace("w-private", { name: "Private root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-pub-a", { name: "Public A", cwd: "/public-a" }),
        makeWorkspace("w-pub-b", { name: "Public B", cwd: "/public-b" }),
      ],
      goals: [goal],
    });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(wrapper.get('[data-test="team-project-current"]').text()).toBe("Public A");
    const locked = wrapper.get('[data-test="team-project-locked"]');
    expect(locked.text()).toContain("cannot switch");
    expect(locked.text()).toContain("new conversation");
    const select = wrapper.get('[data-test="team-project-select"]');
    const apply = wrapper.get('[data-test="team-project-apply"]');
    expect(select.attributes("disabled")).toBeDefined();
    expect(apply.attributes("disabled")).toBeDefined();
    await apply.trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.find('[data-test="team-project-saved"]').exists()).toBe(false);
    wrapper.unmount();

    i18n.global.locale.value = "zh-CN";
    const zhFixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: {
        botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" },
        teamMode: true,
        teamWorkspaceId: "w-pub-a",
      },
      workspaces: [
        makeWorkspace("w-private", { name: "私有根目录", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-pub-a", { name: "公开 A", cwd: "/public-a" }),
        makeWorkspace("w-pub-b", { name: "公开 B", cwd: "/public-b" }),
      ],
      goals: [{ ...goal, title: "发布团队" }],
    });
    const zh = await mountShell(zhFixture, { locale: "zh-CN" });
    await clickTeamEntry(zh);
    expect(zh.get('[data-test="team-project-locked"]').text()).toContain("已有团队目标不可切换执行项目");
    expect(zh.get('[data-test="team-project-locked"]').text()).toContain("新建会话");
    expect(zh.get('[data-test="team-project-select"]').attributes("disabled")).toBeDefined();
    zh.unmount();
  });

  it("refreshes workspaces and goals from the ready state and exposes retry for load failures", async () => {
    const fixture = setup({ settings: { teamMode: true }, goals: [] });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(wrapper.find('[data-test="team-ready"]').exists()).toBe(true);
    const workspacesBefore = fixture.fake.calls.filter((call) => call.name === "workspaces.list").length;
    const goalListBefore = fixture.fake.calls.filter((call) => call.name === "plugin.team.goal.list").length;
    fixture.setWorkspaces([makeWorkspace("w1", { name: "Renamed Repo" })]);
    fixture.addGoal(activeGoalFixture({ title: "Fresh plan" }));
    await wrapper.get('[data-test="team-ready"] [data-test="team-refresh"]').trigger("click");
    await settle();
    expect(fixture.fake.calls.filter((call) => call.name === "workspaces.list").length).toBeGreaterThan(workspacesBefore);
    expect(fixture.fake.calls.filter((call) => call.name === "plugin.team.goal.list").length).toBeGreaterThan(goalListBefore);
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Fresh plan");
    wrapper.unmount();

    resetRightSidebarStore();
    clearSidebarStorage();
    const failed = setup({ settings: { teamMode: true }, workspacesErrors: 99 });
    const retry = await mountShell(failed);
    await clickTeamEntry(retry);
    expect(retry.find('[data-test="team-load-error"]').exists()).toBe(true);
    expect(retry.find('[data-test="team-ready"]').exists()).toBe(false);
    const workspacesBeforeRetry = failed.fake.calls.filter((call) => call.name === "workspaces.list").length;
    failed.setWorkspacesErrors(0);
    await retry.get('[data-test="team-load-retry"]').trigger("click");
    await settle();
    expect(retry.find('[data-test="team-load-error"]').exists()).toBe(false);
    expect(retry.find('[data-test="team-ready"]').exists()).toBe(true);
    expect(failed.fake.calls.filter((call) => call.name === "workspaces.list").length).toBeGreaterThan(workspacesBeforeRetry);
    retry.unmount();

    resetRightSidebarStore();
    clearSidebarStorage();
    const threadFailed = setup({ settings: { teamMode: true }, threadGetErrors: 1, skipInitialThread: true });
    addRightSidebarTab("i1:t1", "team");
    const threadRetry = await mountShell(threadFailed);
    await settle();
    expect(threadRetry.find('[data-test="team-load-error"]').exists()).toBe(true);
    expect(threadRetry.find('[data-test="team-ready"]').exists()).toBe(false);
    await threadRetry.get('[data-test="team-load-retry"]').trigger("click");
    await settle();
    await settle();
    expect(threadRetry.find('[data-test="team-load-error"]').exists()).toBe(false);
    expect(threadRetry.find('[data-test="team-ready"]').exists()).toBe(true);
    threadRetry.unmount();
  });

  it("auto-refreshes the first goal from live turn/timeline activity and polls only while active", async () => {
    const fixture = setup({ settings: { teamMode: true }, goals: [] });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(wrapper.find('[data-test="team-ready"]').exists()).toBe(true);

    fixture.addGoal(activeGoalFixture({ title: "Live first plan" }));
    fixture.store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 2,
      event: makeEvent("t1", 2, {
        kind: "lifecycle",
        turnId: "turn-live",
        payload: { action: "turn.started", turnId: "turn-live" },
      }),
    } as never);
    await settle();
    await settle();
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Live first plan");
    wrapper.unmount();

    // Active-only interval: one lightweight poll while a running batch is active; stops on unmount.
    const runningGoal = activeGoalFixture({ id: "g-run", title: "Running team" });
    const runningProgress = {
      goalId: "g-run",
      goalKey: "conversation:t1",
      title: "Running team",
      leadThreadId: "t1",
      batches: [{
        batchSeq: 1,
        source: "turn:t1",
        status: "running",
        submittedAt: "2026-12-04T00:00:00.000Z",
        reportStatus: "pending",
        tasks: [{ id: "build", title: "Build", roleId: "dev", dependsOn: [], status: "dispatched" }],
      }],
    };
    const live = setup({ settings: { teamMode: true }, goals: [runningGoal], progress: runningProgress });
    const pollWrapper = await mountShell(live);
    await clickTeamEntry(pollWrapper);
    const before = live.progressCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 1150));
    await settle();
    expect(live.progressCalls.length).toBeGreaterThan(before);
    pollWrapper.unmount();
    const afterUnmount = live.progressCalls.length;
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(live.progressCalls.length).toBe(afterUnmount);
  });

  it("renders batch progress with unique keys per batch, summaries and report status, and degrades on unknown-rpc", async () => {
    const goal = activeGoalFixture({
      id: "g1",
      title: "Launch team",
      tasks: [
        { id: "build", title: "Build v1", roleId: "dev", dependsOn: [], status: "planned" },
        { id: "build", title: "Build v2", roleId: "dev", dependsOn: [], status: "planned" },
      ],
      plans: [
        { source: "turn:t1", status: "planned", submittedAt: "2026-12-04T00:00:00.000Z" },
        { source: "turn:t2", status: "planned", submittedAt: "2026-12-04T01:00:00.000Z" },
      ],
    });
    const progress = {
      goalId: "g1",
      batches: [
        {
          batchSeq: 1,
          status: "running",
          submittedAt: "2026-12-04T00:00:00.000Z",
          reportStatus: "pending",
          tasks: [
            { id: "build", title: "Build v1", roleId: "dev", dependsOn: [], status: "dispatched", resultSummary: "First safe summary" },
          ],
        },
        {
          batchSeq: 2,
          status: "completed",
          submittedAt: "2026-12-04T01:00:00.000Z",
          reportStatus: "reported",
          reportOutcome: "completed",
          tasks: [
            { id: "build", title: "Build v2", roleId: "dev", dependsOn: [], status: "succeeded", resultSummary: "Second safe summary" },
          ],
        },
      ],
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fixture = setup({ settings: { teamMode: true }, goals: [goal], progress });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(fixture.progressCalls[0]).toMatchObject({ instanceId: "i1", goalId: "g1" });
    const batches = wrapper.findAll('[data-test="team-progress-batch"]');
    expect(batches).toHaveLength(2);
    expect(batches[0]!.attributes("data-batch-seq")).toBe("1");
    expect(batches[1]!.attributes("data-batch-seq")).toBe("2");
    expect(batches[0]!.text()).toContain("Batch 1");
    expect(batches[0]!.text()).toContain("Build v1");
    expect(batches[0]!.text()).toContain("Running");
    expect(batches[0]!.text()).toContain("Dispatched");
    expect(batches[0]!.text()).toContain("First safe summary");
    expect(batches[0]!.text().toLowerCase()).toContain("pending");
    expect(batches[1]!.text()).toContain("Completed");
    expect(batches[1]!.text()).toContain("Succeeded");
    expect(batches[1]!.text()).toContain("Second safe summary");
    expect(batches[1]!.text()).toContain("Reported");
    expect(wrapper.findAll('[data-test="team-task"]')).toHaveLength(2);
    expect(warn.mock.calls.filter((args) => String(args[0]).includes("Duplicate keys"))).toHaveLength(0);
    wrapper.unmount();

    const fallback = setup({
      settings: { teamMode: true },
      goals: [activeGoalFixture()],
      progressError: RPC("unknown-rpc", "unknown RPC"),
    });
    const plain = await mountShell(fallback);
    await clickTeamEntry(plain);
    expect(plain.find('[data-test="team-goal"]').exists()).toBe(true);
    expect(plain.find('[data-test="team-progress"]').exists()).toBe(false);
    expect(plain.find('[data-test="team-goals-error"]').exists()).toBe(false);
    expect(plain.find('[data-test="thread-team-toggle"]').exists()).toBe(true);
    plain.unmount();
  });
});

describe("stale async results and remote execution gate", () => {
  it("drops an in-flight exit and its follow-up goal load after switching scope in a reused mobile sheet", async () => {
    const pending = deferred<unknown>();
    const t1Goal = activeGoalFixture({ id: "g-t1", title: "T1 goal" });
    const t2Goal = activeGoalFixture({ id: "g-t2", leadThreadId: "t2", title: "T2 goal" });
    const fixture = setup({
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: {} }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      goals: [t1Goal, t2Goal],
      updateDeferred: pending,
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    const sheetAction = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="team-mode-action"]');
    sheetAction()!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await settle();
    // The exit write is in flight for t1 only.
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({ threadId: "t1", settings: { teamMode: false } });
    expect(wrapper.find('[data-test="team-goal"]').exists()).toBe(false);

    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector('[data-test="mobile-team-sheet"]');
    expect(sheet()?.textContent).toContain("T2 goal");

    pending.resolve(undefined);
    await settle();
    await settle();
    expect(sheet()?.textContent).toContain("T2 goal");
    expect(sheet()?.textContent).not.toContain("T1 goal");
    expect(fixture.getThread("t2")?.settings).toMatchObject({ teamMode: true });
    wrapper.unmount();
  });

  it("keeps remote execution threads explicitly unavailable without workspaces.list errors", async () => {
    const remoteThread = makeThread({
      id: "t1",
      title: "Remote",
      workspaceId: "w1",
      revision: 1,
      settings: { teamMode: true },
      executionInstanceId: "i-remote",
    } as never);
    const fixture = setup({ threads: [remoteThread], goals: [activeGoalFixture()], workspacesErrors: 99 });
    addRightSidebarTab("i1:t1", "team");
    const wrapper = await mountShell(fixture);
    expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="thread-team-open"]')).toBeNull();
    expect(wrapper.find('[data-test="team-remote-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-mode-status"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-load-error"]').exists()).toBe(false);
    wrapper.unmount();

    const mobile = setup({ threads: [remoteThread] });
    const m = await mountShell(mobile, { width: 390 });
    expect(m.find('[data-test="mobile-team-open"]').exists()).toBe(false);
    m.unmount();
  });
});
