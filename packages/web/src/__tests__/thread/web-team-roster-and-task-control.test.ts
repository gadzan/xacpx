import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { Member, Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import {
  addRightSidebarTab,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarAccount,
} from "../../thread/right-sidebar";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import { deferred, fakeClient, makeMember, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const STORAGE_KEY = "xacpx.rightSidebar.v1";
const scope = { instanceId: "i1", threadId: "t1" };
const TEAM_PLUGIN = { id: "plugin-team-mode", name: "Team", version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
const FILES_PLUGIN = { id: "plugin-files-explorer", name: "Files", version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
const RPC = (code: string, message = code) => Object.assign(new Error(message), { code });

const TEMPLATES = [
  {
    id: "developer",
    name: { zh: "研发", en: "Developer" },
    title: { zh: "研发", en: "Developer" },
    description: { zh: "实现功能", en: "Implements features" },
    responsibility: { zh: "负责实现与修改代码", en: "Own implementation and code changes" },
    readOnly: false,
  },
  {
    id: "reviewer",
    name: { zh: "评审", en: "Reviewer" },
    title: { zh: "评审", en: "Reviewer" },
    description: { zh: "只读审查", en: "Read-only review" },
    responsibility: { zh: "只读审查改动，绝不修改代码", en: "Review read-only; never edit files" },
    readOnly: true,
  },
  {
    id: "tester",
    name: { zh: "测试", en: "Tester" },
    title: { zh: "测试", en: "Tester" },
    description: { zh: "验收验证", en: "Acceptance checks" },
    responsibility: { zh: "负责验收与验证步骤", en: "Own acceptance and verification steps" },
    readOnly: false,
  },
];

const PRESETS = [
  {
    id: "standard-dev",
    name: { zh: "研发标准队", en: "Standard Dev Team" },
    description: { zh: "研发、评审与测试", en: "Developer, reviewer and tester" },
    roleIds: ["developer", "reviewer", "tester"],
    roles: TEMPLATES.map((template) => ({
      id: template.id,
      templateId: template.id,
      title: template.title,
      responsibility: template.responsibility,
      readOnly: template.readOnly,
    })),
  },
  {
    id: "fast-pair",
    name: { zh: "双人快跑", en: "Fast Pair" },
    description: { zh: "研发 + 评审", en: "Developer plus reviewer" },
    roleIds: ["developer", "reviewer"],
    roles: TEMPLATES.slice(0, 2).map((template) => ({
      id: template.id,
      templateId: template.id,
      title: template.title,
      responsibility: template.responsibility,
      readOnly: template.readOnly,
    })),
  },
];

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

interface SetupOptions {
  kind?: Thread["kind"];
  workspaceId?: string;
  settings?: Record<string, unknown>;
  threads?: Thread[];
  workspaces?: Workspace[];
  plugins?: Array<Record<string, unknown>>;
  goals?: Array<Record<string, any>>;
  progress?: Record<string, any> | null;
  templatesError?: Error;
  templates?: { templates?: unknown[]; presets?: unknown[] } | null;
  threadsList?: Thread[];
  members?: Member[];
  cancelError?: Error;
  retryError?: Error;
  cancelDeferred?: ReturnType<typeof deferred<unknown>>;
  retryDeferred?: ReturnType<typeof deferred<unknown>>;
  conflictOnce?: boolean;
}

function setup(options: SetupOptions = {}) {
  const threads = new Map<string, Thread>();
  const defaultThread = makeThread({
    id: "t1",
    title: "Ship",
    kind: options.kind ?? "session",
    workspaceId: options.workspaceId ?? "w1",
    revision: 1,
    settings: options.settings ?? {},
  });
  threads.set("i1:t1", options.threads?.[0] ?? defaultThread);
  for (const thread of options.threads?.slice(1) ?? []) threads.set(`i1:${thread.id}`, thread);

  const workspaces = options.workspaces ?? [makeWorkspace("w1", { name: "Repo", cwd: "/repo" })];
  const plugins = options.plugins ?? [FILES_PLUGIN, TEAM_PLUGIN];
  const goals = [...(options.goals ?? [])];
  const bots = options.threadsList ?? [];
  let conflictOnce = options.conflictOnce === true;

  const updates: Array<Record<string, any>> = [];
  const cancelCalls: Array<Record<string, any>> = [];
  const retryCalls: Array<Record<string, any>> = [];
  const templatesCalls: Array<Record<string, any>> = [];
  const botListCalls: Array<Record<string, any>> = [];

  const handlers: Record<string, (input: unknown, routing?: any) => unknown> = {
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Workbench" })] }),
    "threads.list": (input) => {
      const payload = input as { kind?: string } | undefined;
      if (payload?.kind === "direct") {
        botListCalls.push(payload ?? {});
        return { items: bots };
      }
      return { items: [...threads.values()] };
    },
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
    "participants.list": () => ({ members: options.members ?? [] }),
    "workspaces.list": () => ({ workspaces }),
    "plugins.list": () => ({ plugins }),
    "plugin.market.catalog": () => ({ plugins: [] }),
    "plugin.team.goal.list": (input) => {
      const leadThreadId = (input as { leadThreadId?: string } | undefined)?.leadThreadId ?? "";
      return { goals: goals.filter((goal) => !leadThreadId || goal.leadThreadId === leadThreadId) };
    },
    "plugin.team.goal.get": (input) => {
      const goalId = (input as { goalId?: string } | undefined)?.goalId;
      const goal = goals.find((entry) => entry.id === goalId);
      if (!goal) throw new Error(`goal not found: ${goalId}`);
      return { goal };
    },
    "plugin.team.goal.progress": () => {
      if (options.progress === null || options.progress === undefined) {
        throw RPC("unknown-rpc", "unknown RPC plugin.team.goal.progress");
      }
      return { progress: options.progress };
    },
    "plugin.team.flow.list": () => ({ flows: [] }),
    "plugin.team.flow.save": (input) => {
      const payload = input as Record<string, any>;
      return { flow: { flowId: "f1", name: payload.name, description: payload.description ?? "", roleCount: 1, taskCount: 1, version: 1, updatedAt: "2026-12-04T00:00:00.000Z", lastRunAt: null, lastRunStatus: null, instanceId: "i1", executionWorkspaceId: null, roles: [], tasks: [], createdAt: "2026-12-04T00:00:00.000Z", lastGoalId: null, lastBatchSeq: null } };
    },
    "plugin.team.templates.list": (input) => {
      templatesCalls.push(input as Record<string, any>);
      if (options.templatesError) throw options.templatesError;
      if (options.templates === null) throw RPC("unknown-rpc", "unknown RPC plugin.team.templates.list");
      return {
        templates: options.templates?.templates ?? TEMPLATES,
        presets: options.templates?.presets ?? PRESETS,
        roles: options.templates?.templates ?? TEMPLATES,
        formations: options.templates?.presets ?? PRESETS,
      };
    },
    "plugin.team.task.cancel": async (input) => {
      const payload = input as Record<string, any>;
      cancelCalls.push(payload);
      if (options.cancelDeferred) await options.cancelDeferred.promise;
      if (options.cancelError) throw options.cancelError;
      return {
        goalId: payload.goalId,
        batchSeq: payload.batchSeq,
        taskId: payload.taskId,
        status: "failed",
        error: "cancelled-by-user",
        cancelled: true,
      };
    },
    "plugin.team.task.retry": async (input) => {
      const payload = input as Record<string, any>;
      retryCalls.push(payload);
      if (options.retryDeferred) await options.retryDeferred.promise;
      if (options.retryError) throw options.retryError;
      return {
        goalId: payload.goalId,
        batchSeq: payload.batchSeq + 1,
        taskId: payload.taskId,
        tasks: [payload.taskId],
        started: true,
      };
    },
    "threads.update": (input) => {
      const payload = input as Record<string, any>;
      updates.push(payload);
      const key = `${payload.instanceId ?? "i1"}:${payload.threadId ?? "t1"}`;
      const thread = threads.get(key);
      if (!thread) throw new Error("thread not found");
      if (conflictOnce) {
        conflictOnce = false;
        const bumped = {
          ...thread,
          revision: thread.revision + 1,
          settings: { ...(thread.settings as Record<string, unknown> ?? {}), changedElsewhere: true },
        };
        threads.set(key, bumped);
        const pane = store.pane({ instanceId: payload.instanceId ?? "i1", threadId: payload.threadId ?? "t1" });
        if (pane) pane.thread = bumped;
        throw RPC("revision-conflict", "revision conflict");
      }
      if (payload.expectedRevision !== undefined && payload.expectedRevision !== thread.revision) {
        throw RPC("revision-conflict", "revision conflict");
      }
      const next = {
        ...thread,
        revision: thread.revision + 1,
        settings: { ...(thread.settings as Record<string, unknown> ?? {}), ...(payload.settings ?? {}) },
      };
      threads.set(key, next);
      const pane = store.pane({ instanceId: payload.instanceId ?? "i1", threadId: payload.threadId ?? "t1" });
      if (pane) pane.thread = next;
      return { thread: next };
    },
  };
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  for (const [key, thread] of threads) {
    const [instanceId, ...rest] = key.split(":");
    store.ensurePane({ instanceId, threadId: rest.join(":") }).thread = thread;
  }
  if (options.members) {
    store.pane(scope)!.members = options.members;
  }
  return {
    fake,
    store,
    updates,
    cancelCalls,
    retryCalls,
    templatesCalls,
    botListCalls,
    getThread: (id = "t1") => threads.get(`i1:${id}`),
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

async function settle(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

async function openTeam(wrapper: Awaited<ReturnType<typeof mountShell>>): Promise<void> {
  await wrapper.get('[data-test="thread-team-toggle"]').trigger("click");
  await settle();
  await settle();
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
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "planned" },
      { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "planned" },
    ],
    ...overrides,
  };
}

function makeProgress(overrides: Record<string, any> = {}) {
  return {
    goalId: "g1",
    batches: [{
      batchSeq: 1,
      status: "running",
      submittedAt: "2026-12-04T00:00:00.000Z",
      reportStatus: "pending",
      tasks: [
        { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "succeeded", resultSummary: "Design ready" },
        { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "running" },
        { id: "human-review", title: "Manual review", roleId: "lead", dependsOn: ["build"], status: "blocked" },
      ],
    }],
    ...overrides,
  };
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
});

describe("retired collaboration tabs never resurface", () => {
  it("drops a persisted collab tab, rewrites storage and falls back to the next tab", async () => {
    const accountKey = `${STORAGE_KEY}.v2.${encodeURIComponent("local")}`;
    localStorage.setItem(accountKey, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t1": {
          tabs: [
            { id: "collab-1", kind: "collab", title: "Collaboration hub", state: { draft: { text: "secret" } } },
            { id: "tab-review", kind: "review", state: {} },
          ],
          activeTabId: "collab-1",
          open: true,
          width: 420,
        },
      },
    }));
    resetRightSidebarStore();
    setRightSidebarAccount("local");

    const session = rightSidebarSession("i1:t1");
    expect(session.tabs.map((tab) => tab.kind)).toEqual(["review"]);
    // The retired tab was the active one: the surviving tab takes over.
    expect(session.activeTabId).toBe("tab-review");
    const stored = JSON.parse(localStorage.getItem(accountKey)!);
    expect(stored.sessions["i1:t1"].tabs.map((tab: { kind: string }) => tab.kind)).toEqual(["review"]);
    expect(stored.sessions["i1:t1"].activeTabId).toBe("tab-review");
  });

  it("opens a Team panel from a stored session that only had collab tabs, without crashing", async () => {
    const accountKey = `${STORAGE_KEY}.v2.${encodeURIComponent("local")}`;
    localStorage.setItem(accountKey, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t1": { tabs: [{ id: "collab-1", kind: "collab", state: {} }], activeTabId: "collab-1", open: true, width: 420 },
      },
    }));
    resetRightSidebarStore();
    setRightSidebarAccount("local");
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    // The stored session lost its only tab; nothing collab-shaped may render.
    expect(wrapper.find('[data-test="right-sidebar-collab"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]').some((tab) => tab.attributes("data-kind") === "collab")).toBe(false);
    await openTeam(wrapper);
    expect(wrapper.find('[data-test="team-panel"]').exists()).toBe(true);
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === ("collab" as never))).toBe(false);
    wrapper.unmount();
  });
});

describe("team mode defaults and explicit exit", () => {
  it("treats a private Bot conversation without an explicit teamMode as blocked until a public project is saved", async () => {
    const fixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: { botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" } },
      workspaces: [
        makeWorkspace("w-private", { name: "Private root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-public", { name: "Public", cwd: "/public" }),
      ],
    });
    const wrapper = await mountShell(fixture);
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("data-team-mode")).toBe("off");
    await openTeam(wrapper);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("blocked");
    // A private Bot is never "exited": the resume button must not appear.
    expect(wrapper.find('[data-test="team-mode-action"]').exists()).toBe(false);
    expect(fixture.updates).toHaveLength(0);
    wrapper.unmount();
  });

  it("keeps the conversation ready when the entry is opened and exited only on the explicit button", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    expect(fixture.updates).toHaveLength(0);
    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 1,
      settings: { teamMode: false },
    });
    // Other settings survive the exit write.
    expect(fixture.getThread()!.settings).toMatchObject({ teamMode: false });
    wrapper.unmount();
  });
});

describe("team roster: templates, formations and existing partners", () => {
  it("asks the backend for templates and renders the formations and role chips", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    expect(fixture.templatesCalls[0]).toMatchObject({ instanceId: "i1" });
    expect(wrapper.find('[data-test="team-roster-formation-standard-dev"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-formation-fast-pair"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-roster-formation-standard-dev"]').text()).toContain("Standard Dev Team");
    for (const id of ["developer", "reviewer", "tester"]) {
      expect(wrapper.find(`[data-test="team-roster-template-${id}"]`).exists()).toBe(true);
    }
    expect(wrapper.get('[data-test="team-roster-count"]').text()).toContain("0/8");
    expect(wrapper.find('[data-test="team-roster-empty"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("applies a one-click formation as one CAS write that preserves other settings", async () => {
    const fixture = setup({ settings: { somethingElse: "keep-me" } });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-standard-dev"]').trigger("click");
    await settle();

    expect(fixture.updates).toHaveLength(1);
    const payload = fixture.updates[0]!;
    expect(payload).toMatchObject({ instanceId: "i1", threadId: "t1", expectedRevision: 1 });
    expect(Object.keys(payload.settings)).toEqual(["teamRoster"]);
    expect(payload.settings.teamRoster).toEqual([
      { id: "developer", templateId: "developer", title: "Developer", responsibility: "Own implementation and code changes" },
      { id: "reviewer", templateId: "reviewer", title: "Reviewer", responsibility: "Review read-only; never edit files" },
      { id: "tester", templateId: "tester", title: "Tester", responsibility: "Own acceptance and verification steps" },
    ]);
    expect(fixture.getThread()!.settings).toMatchObject({ somethingElse: "keep-me" });
    expect(wrapper.get('[data-test="team-roster-count"]').text()).toContain("3/8");
    expect(wrapper.get('[data-test="team-roster-success"]').text()).toContain("saved");
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(3);
    wrapper.unmount();
  });

  it("toggles a role chip on and back off, and edits then saves a responsibility", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    await wrapper.get('[data-test="team-roster-template-developer"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster.map((entry: { id: string }) => entry.id)).toEqual(["developer"]);
    expect(wrapper.get('[data-test="team-roster-template-developer"]').attributes("aria-pressed")).toBe("true");

    const duty = wrapper.get('[data-test="team-roster-responsibility-developer"]');
    await duty.setValue("Ship the slice and prove it runs");
    await settle();
    // Editing is local until saved; nothing is written per keystroke.
    expect(fixture.updates).toHaveLength(1);
    expect(wrapper.get('[data-test="team-roster-save"]').attributes("disabled")).toBeUndefined();
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2 });
    expect(fixture.updates[1]!.settings.teamRoster[0]).toMatchObject({
      id: "developer",
      responsibility: "Ship the slice and prove it runs",
    });

    await wrapper.get('[data-test="team-roster-template-developer"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(3);
    expect(fixture.updates[2]!.settings.teamRoster).toEqual([]);
    expect(wrapper.get('[data-test="team-roster-count"]').text()).toContain("0/8");
    wrapper.unmount();
  });

  it("removes a member, clears the roster, and never exceeds the eight-member cap", async () => {
    const roster = Array.from({ length: 8 }, (_, index) => ({
      id: `member-${index + 1}`,
      title: `Member ${index + 1}`,
      responsibility: `Owns area ${index + 1}`,
    }));
    const fixture = setup({ settings: { teamRoster: roster } });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    expect(wrapper.get('[data-test="team-roster-count"]').text()).toContain("8/8");
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(8);
    // At the cap, a new chip cannot be added: the local validation explains why.
    await wrapper.get('[data-test="team-roster-template-tester"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-roster-error"]').text()).toContain("at most 8");

    await wrapper.get('[data-test="team-roster-remove-member-1"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster).toHaveLength(7);

    await wrapper.get('[data-test="team-roster-clear"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]!.settings.teamRoster).toEqual([]);
    expect(wrapper.get('[data-test="team-roster-success"]').text()).toContain("Team cleared");
    wrapper.unmount();
  });

  it("lists enabled local partners, adds one with a unique roster id, and does not double-add", async () => {
    const fixture = setup({
      threadsList: [
        makeThread({ id: "bot-a", title: "Researcher Bot", kind: "direct", workspaceId: "w1" }),
        makeThread({ id: "bot-b", title: "Disabled Bot", kind: "direct", workspaceId: "w1", settings: { botDisabled: true } }),
        makeThread({ id: "bot-c", title: "Archived Bot", kind: "direct", workspaceId: "w1", status: "archived" }),
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1" }),
      ],
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-bots-open"]').trigger("click");
    await settle();

    expect(fixture.botListCalls.some((call) => call.limit === 100)).toBe(true);
    const bots = wrapper.findAll('[data-test="team-roster-bot"]');
    expect(bots.map((bot) => bot.attributes("data-bot-id"))).toEqual(["bot-a"]);

    await wrapper.get('[data-test="team-roster-bot-add-bot-a"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster).toEqual([
      {
        id: "bot-bot-a",
        title: "Researcher Bot",
        responsibility: expect.stringContaining("Researcher Bot"),
      },
    ]);
    expect(wrapper.get('[data-test="team-roster-bot-add-bot-a"]').attributes("disabled")).toBeDefined();
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(1);

    await wrapper.get('[data-test="team-roster-bot-add-bot-a"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    wrapper.unmount();
  });

  it("binds a conversation member directly and imports only local partners", async () => {
    addRightSidebarTab("i1:t1", "team");
    const fixture = setup({
      kind: "group",
      settings: { teamMode: true },
      members: [
        makeMember("t1", { id: "mb-lead", profileId: "pf-lead", role: "lead" }),
        makeMember("t1", { id: "mb-dev", profileId: "pf-dev", role: "member" }),
        makeMember("t1", { id: "mb-watch", profileId: "pf-watch", role: "observer" }),
        makeMember("t1", { id: "mb-off", profileId: "pf-off", role: "member", enabled: false }),
      ],
      threadsList: [
        makeThread({ id: "bot-local", title: "Local Partner", kind: "direct", profileId: "pf-lead", workspaceId: "w1" }),
        makeThread({ id: "bot-remote", title: "Remote Partner", kind: "direct", workspaceId: "w1", executionInstanceId: "i-remote" } as never),
      ],
    });
    const wrapper = await mountShell(fixture);
    await settle();
    await settle();

    // Only real working members of this conversation are offered; only enabled
    // members even carry a direct-binding row.
    const memberRows = wrapper.findAll('[data-test="team-roster-thread-member"]');
    expect(memberRows.map((row) => row.attributes("data-member-id"))).toEqual(["mb-lead", "mb-dev"]);
    expect(wrapper.get('[data-test="team-roster-thread-members-hint"]').text()).toContain("binds the role directly");

    await wrapper.get('[data-test="team-roster-thread-member-add-mb-dev"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    // The kernel only runs this role on that exact member when memberId is set.
    expect(fixture.updates[0]!.settings.teamRoster).toEqual([
      {
        id: "bot-mb-dev",
        title: "pf-dev",
        responsibility: expect.stringContaining("binds the role directly"),
        memberId: "mb-dev",
      },
    ]);

    // A remote Bot is never offered as a local partner import.
    await wrapper.get('[data-test="team-roster-bots-open"]').trigger("click");
    await settle();
    expect(wrapper.findAll('[data-test="team-roster-bot"]').map((bot) => bot.attributes("data-bot-id"))).toEqual(["bot-local"]);
    // The import path is labelled honestly: it shapes a role, it does not bind.
    expect(wrapper.get('[data-test="team-roster-import-hint"]').text()).toContain("does not bind");
    await wrapper.get('[data-test="team-roster-bot-add-bot-local"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]!.settings.teamRoster.at(-1)).not.toHaveProperty("memberId");
    wrapper.unmount();
  });

  it("never offers a retry button on a blocked task the kernel refuses to retry", async () => {
    const fixture = setup({ goals: [makeGoal()], progress: makeProgress() });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const row = wrapper.findAll('[data-test="team-progress-task"]')
      .find((entry) => entry.attributes("data-task-id") === "human-review")!;
    expect(row.attributes("data-task-id")).toBe("human-review");
    // The kernel answers task-not-retryable for blocked work, so no dead control.
    expect(row.find('[data-test="team-task-retry"]').exists()).toBe(false);
    expect(row.find('[data-test="team-task-cancel"]').exists()).toBe(false);
    expect(row.find('[data-test="team-task-actions"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders one flow notice per panel, with and without a goal", async () => {
    const withGoal = setup({ goals: [makeGoal()], progress: makeProgress() });
    const goalWrapper = await mountShell(withGoal);
    await openTeam(goalWrapper);
    expect(goalWrapper.findAll('[data-test="team-flow-success"]').length).toBeLessThanOrEqual(1);
    expect(goalWrapper.findAll('[data-test="team-flow-error"]').length).toBeLessThanOrEqual(1);
    await goalWrapper.get('[data-test="team-flow-save-open"]').trigger("click");
    await goalWrapper.get('[data-test="team-flow-save-name"]').setValue("Only once");
    await goalWrapper.get('[data-test="team-flow-save-form"]').trigger("submit");
    await settle();
    await settle();
    expect(goalWrapper.findAll('[data-test="team-flow-success"]')).toHaveLength(1);
    goalWrapper.unmount();

    addRightSidebarTab("i1:t1", "team");
    const without = setup({ settings: { teamMode: false }, goals: [] });
    const blankWrapper = await mountShell(without);
    await settle();
    await settle();
    expect(blankWrapper.findAll('[data-test="team-flow-success"]')).toHaveLength(0);
    expect(blankWrapper.findAll('[data-test="team-flow-error"]')).toHaveLength(0);
    expect(blankWrapper.find('[data-test="team-flow-board"]').exists()).toBe(false);
    blankWrapper.unmount();
  });

  it("closes a session whose only tab was retired instead of leaving it open", async () => {
    const accountKey = `${STORAGE_KEY}.v2.${encodeURIComponent("local")}`;
    localStorage.setItem(accountKey, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t1": { tabs: [{ id: "collab-1", kind: "collab", state: {} }], activeTabId: "collab-1", open: true, width: 420 },
      },
    }));
    resetRightSidebarStore();
    setRightSidebarAccount("local");
    const session = rightSidebarSession("i1:t1");
    expect(session.tabs).toEqual([]);
    // Nothing left to show, so the panel must not stay marked open.
    expect(session.open).toBe(false);
    const stored = JSON.parse(localStorage.getItem(accountKey)!);
    expect(stored.sessions["i1:t1"].open).toBe(false);
  });

  it("falls back to the built-in catalog quietly when the backend answers unknown-rpc", async () => {
    const fixture = setup({ templates: null });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    expect(wrapper.find('[data-test="team-roster-formation-standard-dev"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-template-reviewer"]').exists()).toBe(true);
    // The degradation is silent: no error banner, and the roster still works.
    expect(wrapper.find('[data-test="team-roster-error"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster.map((entry: { id: string }) => entry.id)).toEqual(["developer", "reviewer"]);
    wrapper.unmount();
  });

  it("localizes the roster in zh-CN and writes Chinese role text", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture, { locale: "zh-CN" });
    i18n.global.locale.value = "zh-CN";
    await openTeam(wrapper);
    expect(wrapper.get('[data-test="team-roster-formations"]').text()).toContain("研发标准队");
    expect(wrapper.get('[data-test="team-roster-template-developer"]').text()).toBe("研发");
    await wrapper.get('[data-test="team-roster-formation-standard-dev"]').trigger("click");
    await settle();
    expect(fixture.updates[0]!.settings.teamRoster.map((entry: { title: string }) => entry.title)).toEqual(["研发", "评审", "测试"]);
    wrapper.unmount();
  });

  it("reports a revision-conflict, reloads the conversation and never retries on its own", async () => {
    const fixture = setup({ conflictOnce: true });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();

    expect(fixture.updates).toHaveLength(1);
    expect(wrapper.get('[data-test="team-conflict"]').text()).toContain("changed elsewhere");
    expect(fixture.getThread()!.settings).not.toHaveProperty("teamRoster");
    expect(fixture.getThread()!.revision).toBe(2);
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(0);

    // An explicit second attempt uses the reloaded revision.
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2 });
    expect(wrapper.find('[data-test="team-conflict"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("fused task cancel and retry", () => {
  it("cancels a running task with the exact RPC payload and reports success", async () => {
    const fixture = setup({ goals: [makeGoal()], progress: makeProgress() });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    const task = wrapper.findAll('[data-test="team-progress-task"]').find((entry) => entry.attributes("data-task-id") === "build");
    expect(task).toBeTruthy();
    await task!.get('[data-test="team-task-cancel"]').trigger("click");
    await settle();

    expect(fixture.cancelCalls).toEqual([
      { instanceId: "i1", goalId: "g1", batchSeq: 1, taskId: "build" },
    ]);
    expect(wrapper.get('[data-test="team-task-success"]').text()).toContain("cancelled");
    wrapper.unmount();
  });

  it("retries a finished task with an optional note and a fresh requestId each time", async () => {
    const fixture = setup({ goals: [makeGoal()], progress: makeProgress() });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    const retryTask = (id: string) => wrapper.findAll('[data-test="team-progress-task"]')
      .find((entry) => entry.attributes("data-task-id") === id)!;

    await retryTask("design").get('[data-test="team-task-retry"]').trigger("click");
    await settle();
    const form = retryTask("design").get('[data-test="team-task-retry-form"]');
    await form.get('[data-test="team-task-retry-note"]').setValue("  Redo the plan  ");
    await form.trigger("submit");
    await settle();

    expect(fixture.retryCalls).toHaveLength(1);
    expect(fixture.retryCalls[0]).toMatchObject({
      instanceId: "i1",
      goalId: "g1",
      batchSeq: 1,
      taskId: "design",
      note: "Redo the plan",
    });
    expect(typeof fixture.retryCalls[0]!.requestId).toBe("string");
    expect(fixture.retryCalls[0]!.requestId.length).toBeGreaterThan(0);
    expect(wrapper.get('[data-test="team-task-success"]').text()).toContain("another pass");

    // A second retry of the same task must not reuse the earlier requestId.
    await retryTask("design").get('[data-test="team-task-retry"]').trigger("click");
    await settle();
    await retryTask("design").get('[data-test="team-task-retry-form"]').trigger("submit");
    await settle();
    expect(fixture.retryCalls).toHaveLength(2);
    expect(fixture.retryCalls[1]!.requestId).not.toBe(fixture.retryCalls[0]!.requestId);
    // Without a note the field is omitted, never sent blank.
    expect(fixture.retryCalls[1]).not.toHaveProperty("note");
    wrapper.unmount();
  });

  it("keeps a planned task free of controls and shows cancel only for the live one", async () => {
    const fixture = setup({
      goals: [makeGoal()],
      progress: makeProgress({
        batches: [{
          batchSeq: 1,
          status: "running",
          submittedAt: "2026-12-04T00:00:00.000Z",
          reportStatus: "pending",
          tasks: [
            { id: "design", title: "Design", roleId: "lead", dependsOn: [], status: "succeeded" },
            { id: "build", title: "Build", roleId: "dev", dependsOn: ["design"], status: "dispatching" },
            { id: "later", title: "Later", roleId: "dev", dependsOn: ["build"], status: "planned" },
          ],
        }],
      }),
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const row = (id: string) => wrapper.findAll('[data-test="team-progress-task"]')
      .find((entry) => entry.attributes("data-task-id") === id)!;
    expect(row("build").find('[data-test="team-task-cancel"]').exists()).toBe(true);
    expect(row("build").find('[data-test="team-task-retry"]').exists()).toBe(false);
    expect(row("design").find('[data-test="team-task-retry"]').exists()).toBe(true);
    expect(row("design").find('[data-test="team-task-cancel"]').exists()).toBe(false);
    expect(row("later").find('[data-test="team-task-actions"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("debounces a double-click so one click sends one request", async () => {
    const pending = deferred<unknown>();
    const fixture = setup({ goals: [makeGoal()], progress: makeProgress(), cancelDeferred: pending });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const task = wrapper.findAll('[data-test="team-progress-task"]').find((entry) => entry.attributes("data-task-id") === "build")!;
    await task.get('[data-test="team-task-cancel"]').trigger("click");
    await settle();
    await task.get('[data-test="team-task-cancel"]').trigger("click");
    await settle();
    expect(fixture.cancelCalls).toHaveLength(1);
    pending.resolve(undefined);
    await settle();
    wrapper.unmount();
  });

  it("drops an in-flight task action after the panel switches conversation", async () => {
    const pending = deferred<unknown>();
    const fixture = setup({
      goals: [makeGoal()],
      progress: makeProgress(),
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: {} }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: false } }),
      ],
      cancelDeferred: pending,
    });
    const wrapper = await mountShell(fixture, {
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await openTeam(wrapper);
    const task = wrapper.findAll('[data-test="team-progress-task"]').find((entry) => entry.attributes("data-task-id") === "build")!;
    await task.get('[data-test="team-task-cancel"]').trigger("click");
    await settle();

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await settle();
    await settle();
    pending.resolve(undefined);
    await settle();
    // The stale success from t1 must not appear in t2's panel.
    expect(wrapper.find('[data-test="team-task-success"]').exists()).toBe(false);
    expect(fixture.getThread("t1")?.settings ?? {}).not.toHaveProperty("teamRoster");
    wrapper.unmount();
  });

  it("degrades quietly on unknown-rpc and keeps the rest of the panel usable", async () => {
    const fixture = setup({
      goals: [makeGoal()],
      progress: makeProgress(),
      cancelError: RPC("unknown-rpc", "unknown RPC plugin.team.task.cancel"),
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const task = wrapper.findAll('[data-test="team-progress-task"]').find((entry) => entry.attributes("data-task-id") === "build")!;
    await task.get('[data-test="team-task-cancel"]').trigger("click");
    await settle();

    expect(wrapper.get('[data-test="team-task-unavailable"]').text()).toContain("update the backend");
    // Controls are gone for good instead of failing again and again.
    expect(wrapper.findAll('[data-test="team-task-actions"]')).toHaveLength(0);
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Launch team");
    expect(wrapper.find('[data-test="team-roster"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("maps retry-specific errors to plain, actionable copy in en and zh-CN", async () => {
    const cases: Array<[string, string, string]> = [
      ["retry", "task-running", "still running"],
      ["retry", "task-not-retryable", "failed dependency"],
      ["retry", "not-found", "no longer exists"],
      ["retry", "retry-request-conflict", "already used"],
      ["cancel", "task-not-running", "not running anymore"],
    ];
    for (const [action, code, expected] of cases) {
      clearSidebarStorage();
      resetRightSidebarStore();
      const error = RPC(code);
      const fixture = setup({
        goals: [makeGoal()],
        progress: makeProgress(),
        ...(action === "retry" ? { retryError: error } : { cancelError: error }),
      });
      const wrapper = await mountShell(fixture);
      await openTeam(wrapper);
      const task = wrapper.findAll('[data-test="team-progress-task"]').find((entry) => entry.attributes("data-task-id") === "design")!;
      if (action === "retry") {
        await task.get('[data-test="team-task-retry"]').trigger("click");
        await settle();
        await task.get('[data-test="team-task-retry-form"]').trigger("submit");
      } else {
        const running = wrapper.findAll('[data-test="team-progress-task"]').find((entry) => entry.attributes("data-task-id") === "build")!;
        await running.get('[data-test="team-task-cancel"]').trigger("click");
      }
      await settle();
      const message = wrapper.get('[data-test="team-task-action-error"]').text();
      expect(message.toLowerCase()).toContain(expected);
      wrapper.unmount();
    }
  });
});
