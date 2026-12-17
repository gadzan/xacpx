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
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`) || key.startsWith("xacpx.teamRosterDraft.v1.") || key.startsWith("xacpx.windowTabs.v1.")) {
      localStorage.removeItem(key);
    }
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
  remoteInstances?: Array<ReturnType<typeof makeRuntimeStatus>>;
  seedPaneThread?: boolean;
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
    "remote.instances.list": () => ({ instances: options.remoteInstances ?? [makeRuntimeStatus("i1", { name: "Workbench" })] }),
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
  if (options.seedPaneThread !== false) {
    for (const [key, thread] of threads) {
      const [instanceId, ...rest] = key.split(":");
      store.ensurePane({ instanceId, threadId: rest.join(":") }).thread = thread;
    }
  }
  if (options.members) {
    store.pane(scope)!.members = options.members;
  }
  return {
    fake,
    store,
    handlers,
    threads,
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
  options: { width?: number; panes?: Array<{ instanceId: string; threadId: string }>; locale?: string; autoLoad?: boolean } = {},
) {
  window.innerWidth = options.width ?? 1280;
  const wrapper = mount(WorkbenchShell, {
    props: {
      store: fixture.store,
      initialPanes: options.panes ?? [scope],
      autoLoad: options.autoLoad ?? false,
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

describe("team roster editor", () => {
  it("shows the current conversation and Lead, groups by device, and disables remote targets even when online", async () => {
    const fixture = setup({
      members: [makeMember("t1", { id: "mb-lead", profileId: "lead-agent", role: "lead" })],
      remoteInstances: [
        makeRuntimeStatus("i1", { name: "Workbench" }),
        makeRuntimeStatus("i2", { name: "Build box", online: true }),
        makeRuntimeStatus("i3", { name: "Spare", online: false }),
      ],
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Own code" }] },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    expect(wrapper.get('[data-test="team-roster-conversation"]').text()).toContain("Ship");
    expect(wrapper.get('[data-test="team-roster-conversation"]').text()).toContain("Session");
    expect(wrapper.get('[data-test="team-roster-lead"]').text()).toContain("Lead");
    expect(wrapper.get('[data-test="team-roster-lead"]').text()).toContain("@lead-agent");

    expect(wrapper.find('[data-test="team-roster-device-current"]').exists()).toBe(true);
    const disabled = wrapper.findAll('[data-test="team-roster-device-disabled"]');
    expect(disabled).toHaveLength(2);
    expect(disabled[0]!.text()).toContain("Build box");
    expect(disabled[0]!.text()).toContain("Dispatch permission not verified");
    expect(disabled[0]!.text()).toContain("Online does not grant dispatch permission");
    expect(disabled[1]!.text()).toContain("Spare");
    expect(disabled[1]!.text()).toContain("Offline");
    expect(disabled[1]!.text()).toContain("This device is offline.");
    for (const button of wrapper.findAll('[data-test="team-roster-device-disabled"] button')) {
      expect(button.attributes("disabled")).toBeDefined();
    }
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it("previews template roles without writing, applies once, and can undo the apply", async () => {
    const saved = [{ id: "developer", title: "Developer", responsibility: "Old duty" }];
    const fixture = setup({ settings: { theme: "custom", teamRoster: saved } });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="team-roster-preview"]').text()).toContain("Developer");
    expect(wrapper.get('[data-test="team-roster-preview"]').text()).toContain("Reviewer");

    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer", "reviewer"]);
    expect(wrapper.get('[data-test="team-roster-pending"]').text()).toContain("Add Reviewer");
    expect(wrapper.get('[data-test="team-roster-save"]').text()).toBe("Apply 1 change");

    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({ expectedRevision: 1 });
    expect(fixture.updates[0]!.settings.teamRoster.map((entry: { id: string }) => entry.id)).toEqual(["developer", "reviewer"]);
    expect(fixture.getThread()!.settings).toMatchObject({ theme: "custom" });
    expect(wrapper.get('[data-test="team-roster-success"]').text()).toContain("Team members saved.");
    expect(wrapper.find('[data-test="team-roster-undo-apply"]').exists()).toBe(true);
    expect(fixture.fake.calls.filter((call) => call.name === "threads.update")).toHaveLength(1);

    await wrapper.get('[data-test="team-roster-undo-apply"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2 });
    expect(fixture.updates[1]!.settings.teamRoster.map((entry: { id: string }) => entry.id)).toEqual(["developer"]);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer"]);
    expect(wrapper.get('[data-test="team-roster-success"]').text()).toContain("restored to the previous configuration");
    expect(wrapper.find('[data-test="team-roster-undo-apply"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("adds roles, partners, and conversation members only to the draft and enforces the cap", async () => {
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
        makeThread({ id: "bot-off", title: "Disabled Bot", kind: "direct", workspaceId: "w1", settings: { botDisabled: true } }),
        makeThread({ id: "bot-arch", title: "Archived Bot", kind: "direct", workspaceId: "w1", status: "archived" }),
        makeThread({ id: "bot-remote", title: "Remote Partner", kind: "direct", workspaceId: "w1", executionInstanceId: "i-remote" } as never),
      ],
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-add-open"]').trigger("click");
    await settle();

    const memberRows = wrapper.findAll('[data-test="team-roster-thread-member"]');
    expect(memberRows.map((row) => row.attributes("data-member-id"))).toEqual(["mb-lead", "mb-dev"]);
    expect(wrapper.get('[data-test="team-roster-thread-members"]').text()).toContain("binds the role directly");

    await wrapper.get('[data-test="team-roster-template-reviewer"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["reviewer"]);
    expect(wrapper.get('[data-test="team-roster-pending"]').text()).toContain("Add Reviewer");

    await wrapper.get('[data-test="team-roster-thread-member-add-mb-dev"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.find('[data-test="team-roster-responsibility-bot-mb-dev"]').exists()).toBe(true);

    await wrapper.get('[data-test="team-roster-bots-open"]').trigger("click");
    await settle();
    expect(fixture.botListCalls.some((call) => call.limit === 100)).toBe(true);
    expect(wrapper.findAll('[data-test="team-roster-bot"]').map((bot) => bot.attributes("data-bot-id"))).toEqual(["bot-local"]);
    await wrapper.get('[data-test="team-roster-bot-add-bot-local"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-roster-bot-add-bot-local"]').attributes("disabled")).toBeDefined();
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(3);
    expect(wrapper.findAll('[data-test="team-roster-member"]').at(-1)!.text()).toContain("Partner");
    wrapper.unmount();
    clearSidebarStorage();

    const seven = Array.from({ length: 7 }, (_, index) => ({
      id: `member-${index + 1}`,
      title: `Member ${index + 1}`,
      responsibility: `Owns area ${index + 1}`,
    }));
    const capped = setup({ settings: { teamRoster: seven } });
    const cappedWrapper = await mountShell(capped);
    await openTeam(cappedWrapper);
    await cappedWrapper.get('[data-test="team-roster-add-open"]').trigger("click");
    await settle();
    await cappedWrapper.get('[data-test="team-roster-template-developer"]').trigger("click");
    await settle();
    expect(capped.updates).toHaveLength(0);
    expect(cappedWrapper.get('[data-test="team-roster-count"]').text()).toContain("8/8");
    expect(cappedWrapper.get('[data-test="team-roster-add-open"]').attributes("disabled")).toBeDefined();
    await cappedWrapper.get('[data-test="team-roster-template-reviewer"]').trigger("click");
    await settle();
    expect(capped.updates).toHaveLength(0);
    expect(cappedWrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(8);
    expect(cappedWrapper.get('[data-test="team-roster-error"]').text()).toContain("at most 8");
    cappedWrapper.unmount();
  });

  it("keeps edits in the draft, validates responsibilities, and writes once on apply", async () => {
    const fixture = setup({
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    const duty = wrapper.get('[data-test="team-roster-responsibility-developer"]');
    await duty.setValue("   ");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-roster-error"]').text().toLowerCase()).toContain("responsibility");
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(1);

    await duty.setValue("Ship the slice and prove it runs");
    await settle();
    expect(wrapper.get('[data-test="team-roster-pending"]').text()).toContain("Update Developer");
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster[0]).toMatchObject({
      id: "developer",
      responsibility: "Ship the slice and prove it runs",
    });
    wrapper.unmount();
  });

  it("reorders within the device by drag handle and keyboard, with live announcements, and blocks cross-device drops", async () => {
    const saved = [
      { id: "alpha", title: "Alpha", responsibility: "Owns A" },
      { id: "beta", title: "Beta", responsibility: "Owns B" },
      { id: "gamma", title: "Gamma", responsibility: "Owns C" },
    ];
    const fixture = setup({
      settings: { teamRoster: saved },
      remoteInstances: [
        makeRuntimeStatus("i1", { name: "Workbench" }),
        makeRuntimeStatus("i2", { name: "Build box", online: true }),
      ],
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    const order = () => wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"));
    const handles = () => wrapper.findAll('[data-test="team-roster-drag-handle"]');
    expect(order()).toEqual(["alpha", "beta", "gamma"]);

    await handles()[2]!.trigger("keydown", { key: "ArrowUp" });
    await settle();
    expect(order()).toEqual(["alpha", "gamma", "beta"]);
    expect(wrapper.get('[data-test="team-roster-live"]').text()).toContain("moved to position 2 of 3");
    expect(fixture.updates).toHaveLength(0);
    await handles()[1]!.trigger("keydown", { key: "ArrowDown" });
    await settle();
    expect(order()).toEqual(["alpha", "beta", "gamma"]);

    const items = wrapper.findAll('[data-test="team-roster-member"]');
    items.forEach((item, index) => {
      const element = item.element as HTMLElement;
      element.getBoundingClientRect = () => ({
        x: 0, y: index * 40, top: index * 40, left: 0, right: 120, bottom: index * 40 + 36,
        width: 120, height: 36, toJSON: () => ({}),
      } as DOMRect);
    });
    const pointer = (type: string, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY });
      Object.defineProperty(event, "pointerId", { value: 7 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      Object.defineProperty(event, "button", { value: 0 });
      return event;
    };
    const lastHandle = handles()[2]!;
    lastHandle.element.dispatchEvent(pointer("pointerdown", 84));
    await nextTick();
    window.dispatchEvent(pointer("pointermove", 4));
    await nextTick();
    expect(wrapper.get('[data-test="team-roster-live"]').text()).toContain("will move before Alpha");
    window.dispatchEvent(pointer("pointerup", 4));
    await settle();
    expect(order()).toEqual(["gamma", "alpha", "beta"]);
    expect(wrapper.get('[data-test="team-roster-live"]').text()).toContain("moved to position 1 of 3");
    expect(fixture.updates).toHaveLength(0);

    const remoteGroup = wrapper.get('[data-test="team-roster-device-disabled"]').element;
    const previousElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => remoteGroup });
    try {
      const before = order();
      handles()[0]!.element.dispatchEvent(pointer("pointerdown", 4));
      await nextTick();
      window.dispatchEvent(pointer("pointermove", 4));
      await nextTick();
      window.dispatchEvent(pointer("pointerup", 4));
      await settle();
      expect(order()).toEqual(before);
      expect(wrapper.get('[data-test="team-roster-live"]').text()).toContain("Can't move");
      expect(wrapper.get('[data-test="team-roster-live"]').text()).toContain("Online does not grant dispatch permission");
    } finally {
      Object.defineProperty(document, "elementFromPoint", { configurable: true, value: previousElementFromPoint });
    }
    wrapper.unmount();
  });

  it("keeps template feedback inline, focuses Apply after using a template, and reports duplicates", async () => {
    const fixture = setup({
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(document.activeElement).toBe(wrapper.get('[data-test="team-roster-save"]').element);
    expect(wrapper.get('[data-test="team-roster-success"]').text()).toContain("Added 1 role");
    expect(wrapper.find('[data-test="team-roster-preview"]').exists()).toBe(false);

    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-roster-preview"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-roster-template-feedback"]').text()).toContain("already");
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it("keeps over-limit template feedback inside the preview instead of the page bottom", async () => {
    const seven = Array.from({ length: 7 }, (_, index) => ({
      id: `member-${index + 1}`,
      title: `Member ${index + 1}`,
      responsibility: `Owns area ${index + 1}`,
    }));
    const fixture = setup({ settings: { teamRoster: seven } });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-roster-preview"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-roster-template-error"]').text()).toContain("at most 8");
    expect(wrapper.find('[data-test="team-roster-error"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="team-roster-member"]')).toHaveLength(7);
    wrapper.unmount();
  });

  it("persists a local draft across close and remount, restores it, and discards on request", async () => {
    const saved = { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] };
    const first = setup({ settings: saved });
    const wrapper = await mountShell(first);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(first.updates).toHaveLength(0);
    wrapper.unmount();

    const storedKeys = Object.keys(localStorage).filter((key) => key.startsWith("xacpx.teamRosterDraft.v1."));
    expect(storedKeys).toHaveLength(1);

    const second = setup({ settings: saved });
    const reopened = await mountShell(second);
    await openTeam(reopened);
    expect(reopened.get('[data-test="team-roster-draft-restored"]').text()).toContain("Unsaved team draft restored");
    expect(reopened.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer", "reviewer"]);
    expect(second.updates).toHaveLength(0);

    await reopened.get('[data-test="team-roster-discard"]').trigger("click");
    await settle();
    expect(reopened.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer"]);
    expect(Object.keys(localStorage).filter((key) => key.startsWith("xacpx.teamRosterDraft.v1."))).toHaveLength(0);
    reopened.unmount();
  });

  it("keeps the draft when the server changes, reloads latest on request, and reapplies to the latest revision", async () => {
    const fixture = setup({
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();

    await fixture.fake.client.rpc["threads.update"]({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 1,
      settings: { teamRoster: [{ id: "tester", title: "Tester", responsibility: "Verify" }] },
    });
    await settle();
    expect(wrapper.find('[data-test="team-roster-conflict"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer", "reviewer"]);
    expect(Object.keys(localStorage).filter((key) => key.startsWith("xacpx.teamRosterDraft.v1."))).toHaveLength(1);

    await wrapper.get('[data-test="team-roster-conflict-reload"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-roster-conflict"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["tester"]);
    expect(fixture.updates).toHaveLength(1);
    wrapper.unmount();

    const reapplyFixture = setup({
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] },
    });
    const reapplying = await mountShell(reapplyFixture);
    await openTeam(reapplying);
    await reapplying.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await reapplying.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    await reapplyFixture.fake.client.rpc["threads.update"]({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 1,
      settings: { teamRoster: [{ id: "tester", title: "Tester", responsibility: "Verify" }] },
    });
    await settle();
    expect(reapplying.find('[data-test="team-roster-conflict"]').exists()).toBe(true);
    await reapplying.get('[data-test="team-roster-conflict-reapply"]').trigger("click");
    await settle();
    expect(reapplyFixture.updates).toHaveLength(2);
    expect(reapplyFixture.updates[1]).toMatchObject({ expectedRevision: 2 });
    expect(reapplyFixture.updates[1]!.settings.teamRoster.map((entry: { id: string }) => entry.id)).toEqual(["developer", "reviewer"]);
    expect(reapplying.find('[data-test="team-roster-conflict"]').exists()).toBe(false);
    reapplying.unmount();
  });

  it("reports a revision conflict on apply, keeps the draft, and applies again on the reloaded revision", async () => {
    const fixture = setup({ conflictOnce: true });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    await settle();

    expect(fixture.updates).toHaveLength(1);
    expect(wrapper.get('[data-test="team-roster-conflict"]').text()).toContain("changed elsewhere");
    expect(fixture.getThread()!.settings).not.toHaveProperty("teamRoster");
    expect(fixture.getThread()!.revision).toBe(2);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer", "reviewer"]);

    await wrapper.get('[data-test="team-roster-conflict-reapply"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2 });
    expect(wrapper.find('[data-test="team-roster-conflict"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("persists the original saved roster baseline and enters conflict when the server changed while closed", async () => {
    const saved = [{ id: "developer", title: "Developer", responsibility: "Old duty" }];
    const first = setup({ settings: { teamRoster: saved } });
    const wrapper = await mountShell(first);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    const storedKey = Object.keys(localStorage).find((key) => key.startsWith("xacpx.teamRosterDraft.v1."));
    expect(storedKey).toBeTruthy();
    const stored = JSON.parse(localStorage.getItem(storedKey!)!);
    expect(stored.baseline).toEqual(saved);
    wrapper.unmount();

    const changed = [{ id: "tester", title: "Tester", responsibility: "Verify" }];
    const second = setup({ settings: { teamRoster: changed } });
    const reopened = await mountShell(second);
    await openTeam(reopened);
    expect(reopened.get('[data-test="team-roster-draft-restored"]').text()).toContain("Unsaved team draft restored");
    expect(reopened.find('[data-test="team-roster-conflict"]').exists()).toBe(true);
    expect(reopened.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer", "reviewer"]);
    expect(second.updates).toHaveLength(0);
    await reopened.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(second.updates).toHaveLength(0);
    await reopened.get('[data-test="team-roster-conflict-reapply"]').trigger("click");
    await settle();
    expect(second.updates).toHaveLength(1);
    expect(second.updates[0]).toMatchObject({ expectedRevision: 1 });
    expect(second.updates[0]!.settings.teamRoster.map((entry: { id: string }) => entry.id)).toEqual(["developer", "reviewer"]);
    expect(reopened.find('[data-test="team-roster-conflict"]').exists()).toBe(false);
    reopened.unmount();
  });

  it("accepts a legacy v1 stored draft without a baseline and protects it behind conflict confirmation", async () => {
    const saved = [{ id: "developer", title: "Developer", responsibility: "Old duty" }];
    const fixture = setup({ settings: { teamRoster: saved } });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    const storedKey = Object.keys(localStorage).find((key) => key.startsWith("xacpx.teamRosterDraft.v1."))
      ?? "xacpx.teamRosterDraft.v1.local.i1.t1";
    wrapper.unmount();
    localStorage.setItem(storedKey, JSON.stringify({
      version: 1,
      roster: [{ id: "developer", title: "Developer", responsibility: "Legacy draft duty" }],
    }));
    const second = setup({ settings: { teamRoster: saved } });
    const reopened = await mountShell(second);
    await openTeam(reopened);
    expect(reopened.find('[data-test="team-roster-draft-restored"]').exists()).toBe(true);
    expect(reopened.get('[data-test="team-roster-responsibility-developer"]').element).toHaveProperty("value", "Legacy draft duty");
    expect(reopened.find('[data-test="team-roster-conflict"]').exists()).toBe(true);
    reopened.unmount();
  });

  it("drops Undo apply after edits or external changes so it cannot overwrite a newer server revision", async () => {
    const fixture = setup({
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-roster-undo-apply"]').exists()).toBe(true);

    await wrapper.get('[data-test="team-roster-responsibility-developer"]').setValue("Edited after apply");
    await settle();
    expect(wrapper.find('[data-test="team-roster-undo-apply"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]!.settings.teamRoster.find((entry: { id: string }) => entry.id === "developer").responsibility).toBe("Edited after apply");
    wrapper.unmount();
  });

  it("does not let a stale Undo apply overwrite another device's conflicting roster", async () => {
    const fixture = setup({
      settings: { teamRoster: [{ id: "developer", title: "Developer", responsibility: "Old duty" }] },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-roster-undo-apply"]').exists()).toBe(true);

    await fixture.fake.client.rpc["threads.update"]({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 2,
      settings: { teamRoster: [{ id: "tester", title: "Tester", responsibility: "From another device" }] },
    });
    await settle();
    expect(wrapper.find('[data-test="team-roster-undo-apply"]').exists()).toBe(false);
    expect(fixture.updates).toHaveLength(2);
    const persisted = fixture.getThread()!.settings as { teamRoster: Array<Record<string, unknown>> };
    expect(persisted.teamRoster[0]).toMatchObject({ id: "tester" });
    wrapper.unmount();
  });

  it("shows a removed member binding as unavailable, blocks applying it, and rebinds to an active member", async () => {
    const staleEntry = {
      id: "bot-mb-dev",
      title: "Dev role",
      responsibility: "Owns the slice",
      memberId: "mb-dev",
    };
    const fixture = setup({
      kind: "group",
      settings: { teamMode: true, teamRoster: [staleEntry] },
      members: [makeMember("t1", { id: "mb-lead", profileId: "pf-lead", role: "lead" })],
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-add-open"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-reviewer"]').trigger("click");
    await settle();

    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-roster-invalid-binding"]').text()).toContain("mb-dev");
    expect(wrapper.get('[data-test="team-roster-invalid-binding"]').text().toLowerCase()).toContain("unavailable");
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-roster-error"]').text().toLowerCase()).toContain("binding");

    const select = wrapper.get('[data-test="team-roster-rebind-bot-mb-dev"]');
    await select.setValue("mb-lead");
    await settle();
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-roster-member"][data-entry-id="bot-mb-dev"]').text()).toContain("Bound");
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    const saved = fixture.updates[0]!.settings.teamRoster.find((entry: { id: string }) => entry.id === "bot-mb-dev");
    expect(saved).toMatchObject({ id: "bot-mb-dev", memberId: "mb-lead" });
    const rebound = fixture.getThread()!.settings as { teamRoster: Array<Record<string, unknown>> };
    expect(rebound.teamRoster.find((entry) => entry.id === "bot-mb-dev")).toMatchObject({ memberId: "mb-lead" });
    wrapper.unmount();
  });

  it("persists a conversation-member binding when applying a new role", async () => {
    const fixture = setup({
      kind: "group",
      settings: { teamMode: true },
      members: [
        makeMember("t1", { id: "mb-lead", profileId: "pf-lead", role: "lead" }),
        makeMember("t1", { id: "mb-dev", profileId: "pf-dev", role: "member" }),
      ],
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    await wrapper.get('[data-test="team-roster-add-open"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-thread-member-add-mb-dev"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster).toEqual([
      expect.objectContaining({ id: "bot-mb-dev", memberId: "mb-dev" }),
    ]);
    const persisted = fixture.getThread()!.settings as { teamRoster: Array<Record<string, unknown>> };
    expect(persisted.teamRoster).toEqual([
      expect.objectContaining({ id: "bot-mb-dev", memberId: "mb-dev" }),
    ]);
    wrapper.unmount();
  });

  it("falls back to the built-in catalog quietly when the backend answers unknown-rpc", async () => {
    const fixture = setup({ templates: null });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);

    expect(wrapper.find('[data-test="team-roster-formation-standard-dev"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-formations"]').text()).toContain("Fast Pair");
    await wrapper.get('[data-test="team-roster-add-open"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="team-roster-template-reviewer"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-error"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.findAll('[data-test="team-roster-member"]').map((row) => row.attributes("data-entry-id"))).toEqual(["developer", "reviewer"]);
    wrapper.unmount();
  });

  it("localizes the roster editor in zh-CN and writes Chinese role text", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture, { locale: "zh-CN" });
    i18n.global.locale.value = "zh-CN";
    await openTeam(wrapper);
    expect(wrapper.get('[data-test="team-roster-formations"]').text()).toContain("双人快跑");
    expect(wrapper.get('[data-test="team-roster-formations"]').text()).toContain("研发标准队");
    await wrapper.get('[data-test="team-roster-formation-fast-pair"]').trigger("click");
    await settle();
    expect(wrapper.get('[data-test="team-roster-preview"]').text()).toContain("研发");
    expect(wrapper.get('[data-test="team-roster-preview"]').text()).toContain("评审");
    await wrapper.get('[data-test="team-roster-template-use"]').trigger("click");
    await settle();
    expect(wrapper.get('[data-test="team-roster-save"]').text()).toBe("应用 2 项更改");
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster.map((entry: { title: string }) => entry.title)).toEqual(["研发", "评审"]);
    expect(wrapper.get('[data-test="team-roster-success"]').text()).toContain("团队成员已保存");
    wrapper.unmount();
  });
});

describe("team panel flow, task and sidebar guards", () => {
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

  it("drops a stale task action when the same panel switches to another conversation with its own goal", async () => {
    const pending = deferred<unknown>();
    const fixture = setup({
      goals: [
        makeGoal(),
        makeGoal({ id: "g2", leadThreadId: "t2", goalKey: "conversation:t2", title: "Other goal" }),
      ],
      progress: makeProgress(),
      threads: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
        makeThread({ id: "t2", title: "Other", workspaceId: "w1", revision: 1, settings: { teamMode: true } }),
      ],
      cancelDeferred: pending,
    });
    const wrapper = await mountShell(fixture, {
      width: 390,
      panes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i1", threadId: "t2" }],
    });
    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await settle();
    await settle();
    const sheet = () => document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"]')!;
    const task = Array.from(sheet().querySelectorAll<HTMLElement>('[data-test="team-progress-task"]'))
      .find((entry) => entry.dataset.taskId === "build")!;
    task.querySelector<HTMLElement>('[data-test="team-task-cancel"]')!.click();
    await settle();

    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();
    await settle();
    pending.resolve(undefined);
    await settle();
    await settle();
    expect(sheet().querySelector('[data-test="team-goal-title"]')?.textContent).toBe("Other goal");
    expect(sheet().querySelector('[data-test="team-task-success"]')).toBeNull();
    expect(sheet().querySelector('[data-test="team-task-action-error"]')).toBeNull();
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

  it("keeps a group binding valid before members are authoritative and reloads them across account namespaces", async () => {
    const lead = makeMember("t1", { id: "mb-lead", profileId: "pf-lead", role: "lead" });
    const dev = makeMember("t1", { id: "mock2", profileId: "pf-dev", role: "member" });
    const oldMembers = deferred<{ members: Member[] }>();
    const newMembers = deferred<{ members: Member[] }>();
    let memberCalls = 0;
    const fixture = setup({
      kind: "group",
      settings: {
        teamMode: true,
        teamRoster: [{
          id: "dev",
          title: "Developer",
          responsibility: "Builds",
          memberId: "mock2",
        }],
      },
    });
    fixture.handlers["participants.list"] = () => {
      memberCalls += 1;
      return memberCalls === 1 ? oldMembers.promise : newMembers.promise;
    };
    const persisted = JSON.stringify({ version: 1, tabs: [scope], activeKey: "i1:t1" });
    localStorage.setItem("xacpx.windowTabs.v1.local", persisted);
    localStorage.setItem("xacpx.windowTabs.v1.relay%3Aacct", persisted);
    const wrapper = await mountShell(fixture, { autoLoad: true });
    await settle();
    await openTeam(wrapper);
    await vi.waitFor(() => expect(memberCalls).toBe(1));

    // Members are still being checked: the saved binding is neither confirmed nor rejected.
    expect(wrapper.find('[data-test="team-roster-binding-pending"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-bound"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding-badge"]').exists()).toBe(false);
    await wrapper.get('[data-test="team-roster-responsibility-dev"]').setValue("Builds carefully");
    await settle();
    await wrapper.get('[data-test="team-roster-save"]').trigger("click");
    await settle();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]!.settings.teamRoster[0].memberId).toBe("mock2");

    // Startup namespace resolution (accountEpoch changes) drops the old request;
    // the mounted group pane must issue a fresh load for the new account.
    fixture.store.setRecentNamespace("relay:acct");
    await settle();
    await settle();
    expect(memberCalls).toBeGreaterThanOrEqual(2);
    if (!wrapper.find('[data-test="team-roster"]').exists()) await openTeam(wrapper);
    expect(wrapper.find('[data-test="team-roster-binding-pending"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-bound"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    oldMembers.resolve({ members: [lead, dev] });
    await settle();
    newMembers.resolve({ members: [lead, dev] });
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-roster-bound"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);

    // Only after an authoritative load proves the member gone may we mark/rebind it.
    fixture.handlers["participants.list"] = () => ({ members: [lead] });
    await fixture.store.loadMembers(scope);
    await settle();
    await settle();
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(true);
    await wrapper.get('[data-test="team-roster-rebind-dev"]').setValue("mb-lead");
    await settle();
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("loads group members when a concurrent thread read wins the refresh race", async () => {
    const lead = makeMember("t1", { id: "mb-lead", profileId: "pf-lead", role: "lead" });
    const dev = makeMember("t1", { id: "mock2", profileId: "pf-dev", role: "member" });
    const firstThread = deferred<{ thread: Thread }>();
    const secondThread = deferred<{ thread: Thread }>();
    const members = deferred<{ members: Member[] }>();
    let threadCalls = 0;
    let memberCalls = 0;
    const fixture = setup({
      kind: "group",
      seedPaneThread: false,
      settings: {
        teamMode: true,
        teamRoster: [{
          id: "dev",
          title: "Developer",
          responsibility: "Builds",
          memberId: "mock2",
        }],
      },
    });
    const thread = fixture.threads.get("i1:t1")!;
    fixture.handlers["threads.get"] = () => {
      threadCalls += 1;
      return threadCalls === 1 ? firstThread.promise : secondThread.promise;
    };
    fixture.handlers["participants.list"] = () => {
      memberCalls += 1;
      return members.promise;
    };
    const wrapper = await mountShell(fixture, { autoLoad: true });
    await vi.waitFor(() => expect(threadCalls).toBe(1));

    // The Team panel's cold-restore path also calls loadThread when the pane has
    // no thread yet, superseding the pane refresh's in-flight epoch.
    const teamLoad = fixture.store.loadThread(scope);
    await vi.waitFor(() => expect(threadCalls).toBe(2));
    firstThread.resolve({ thread });
    await settle();
    await settle();
    expect(memberCalls).toBe(0);

    // When the winning thread read lands later, the group's members still load.
    secondThread.resolve({ thread });
    await teamLoad;
    await settle();
    await settle();
    await vi.waitFor(() => expect(memberCalls).toBe(1));
    await openTeam(wrapper);
    await settle();
    await vi.waitFor(() => expect(wrapper.find('[data-test="team-roster"]').exists()).toBe(true));
    expect(wrapper.find('[data-test="team-roster-binding-pending"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-bound"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding-badge"]').exists()).toBe(false);

    members.resolve({ members: [lead, dev] });
    await settle();
    await settle();
    await vi.waitFor(() => expect(wrapper.find('[data-test="team-roster-bound"]').exists()).toBe(true));
    expect(wrapper.find('[data-test="team-roster-binding-pending"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    expect(memberCalls).toBe(1);
    wrapper.unmount();
  });

  it("shows membership unknown instead of bound or invalid when no authoritative read is in flight", async () => {
    const fixture = setup({
      kind: "group",
      settings: {
        teamMode: true,
        teamRoster: [{
          id: "dev",
          title: "Developer",
          responsibility: "Builds",
          memberId: "mock2",
        }],
      },
    });
    const wrapper = await mountShell(fixture);
    await openTeam(wrapper);
    expect(wrapper.find('[data-test="team-roster-binding-unknown"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-roster-binding-pending"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-bound"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-roster-invalid-binding-badge"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
