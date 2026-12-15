import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { addRightSidebarTab, resetRightSidebarStore, rightSidebarSession } from "../../thread/right-sidebar";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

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

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

interface SetupOptions {
  kind?: "session" | "direct" | "group" | "topic";
  workspaceId?: string;
  settings?: Record<string, unknown>;
  workspaces?: ReturnType<typeof makeWorkspace>[];
  plugins?: Array<Record<string, unknown>>;
  goals?: Array<Record<string, any>>;
  conflictOnce?: boolean;
  goalListError?: Error;
  updateError?: Error;
}

function setup(options: SetupOptions = {}) {
  let currentThread = makeThread({
    id: "t1",
    title: "Ship",
    kind: options.kind ?? "session",
    workspaceId: options.workspaceId ?? "w1",
    revision: 1,
    settings: options.settings ?? {},
  });
  const workspaces = options.workspaces ?? [makeWorkspace("w1", { name: "Repo", cwd: "/repo" })];
  const plugins = options.plugins ?? [FILES_PLUGIN, TEAM_PLUGIN];
  const goals = options.goals ?? [];
  let conflictOnce = options.conflictOnce === true;
  let getCalls = 0;
  const updates: Array<Record<string, unknown>> = [];
  const goalCalls: string[] = [];
  const handlers: Record<string, (input: unknown, routing?: unknown) => unknown> = {
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Workbench" })] }),
    "threads.list": () => ({ items: [currentThread] }),
    "threads.get": () => {
      getCalls += 1;
      return { thread: currentThread };
    },
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: currentThread.revision }),
    "interactions.list": () => ({ interactions: [] }),
    "workspaces.list": () => ({ workspaces }),
    "plugins.list": () => ({ plugins }),
    "plugin.market.catalog": () => ({ plugins: [] }),
    "plugin.team.goal.list": (input) => {
      goalCalls.push("list");
      if (options.goalListError) throw options.goalListError;
      const leadThreadId = (input as { leadThreadId?: string } | undefined)?.leadThreadId;
      return { goals: goals.filter((goal) => !leadThreadId || goal.leadThreadId === leadThreadId) };
    },
    "plugin.team.goal.get": (input) => {
      goalCalls.push("get");
      if (options.goalListError) throw options.goalListError;
      const goalId = (input as { goalId?: string } | undefined)?.goalId;
      const goal = goals.find((entry) => entry.id === goalId);
      if (!goal) throw new Error(`goal not found: ${goalId}`);
      return { goal };
    },
    "threads.update": (input) => {
      const payload = input as {
        expectedRevision?: number;
        settings?: Record<string, unknown>;
      };
      updates.push(payload as unknown as Record<string, unknown>);
      if (options.updateError) throw options.updateError;
      if (conflictOnce) {
        conflictOnce = false;
        currentThread = {
          ...currentThread,
          revision: currentThread.revision + 1,
          settings: { ...(currentThread.settings as Record<string, unknown> ?? {}), changedElsewhere: true },
        };
        throw Object.assign(new Error("revision conflict"), { code: "revision-conflict", status: 409 });
      }
      if (payload.expectedRevision !== undefined && payload.expectedRevision !== currentThread.revision) {
        throw Object.assign(new Error("revision conflict"), { code: "revision-conflict", status: 409 });
      }
      currentThread = {
        ...currentThread,
        revision: currentThread.revision + 1,
        settings: {
          ...(currentThread.settings as Record<string, unknown> ?? {}),
          ...(payload.settings ?? {}),
        },
      };
      return { thread: currentThread };
    },
  };
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope).thread = currentThread;
  return {
    fake,
    store,
    updates,
    goalCalls,
    getThread: () => currentThread,
    getGetCalls: () => getCalls,
    setThread: (next: typeof currentThread) => { currentThread = next; store.ensurePane(scope).thread = next; },
  };
}

async function mountShell(
  fixture: ReturnType<typeof setup>,
  options: { attachTo?: HTMLElement; width?: number; panes?: Array<{ instanceId: string; threadId: string }>; locale?: string } = {},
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
  return wrapper;
}

async function clickTeamEntry(wrapper: Awaited<ReturnType<typeof mountShell>>): Promise<void> {
  await wrapper.get('[data-test="thread-team-toggle"]').trigger("click");
  await flushPromises();
  await flushPromises();
  await nextTick();
}

async function seedComposer(wrapper: Awaited<ReturnType<typeof mountShell>>, text = "DRAFT-TEAM-1") {
  const composer = wrapper.get('[data-test="thread-composer-text"]');
  await composer.setValue(text);
  const element = composer.element as HTMLTextAreaElement;
  element.focus();
  element.setSelectionRange(4, 9);
  return { composer, element };
}

function expectSelectionPreserved(element: HTMLTextAreaElement, text: string): void {
  expect(element.value).toBe(text);
  expect(element.selectionStart).toBe(4);
  expect(element.selectionEnd).toBe(9);
}

beforeEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
  clearAllCenterTabs();
  window.innerWidth = 1280;
});

afterEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
  clearAllCenterTabs();
  i18n.global.locale.value = "en";
  window.innerWidth = 1280;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("conversation-level Team entry", () => {
  it("opens a ready conversation in one click and only exits Team when the exit button is pressed, keeping the draft and selection", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    const { element } = await seedComposer(wrapper);
    expect(document.querySelector('[data-test="thread-team-toggle"]')).not.toBeNull();
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("data-team-mode")).toBe("ready");
    await clickTeamEntry(wrapper);

    // Opening Team is not a mode change: an ordinary conversation is ready by default.
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-toggle"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    expect(wrapper.get('[data-test="team-mode-status"]').text()).toContain("Team ready");
    expect(wrapper.get('[data-test="team-mode-summary"]').text()).toContain("divides roles and tasks");
    expect(wrapper.get('[data-test="team-mode-action"]').text()).toBe("Exit Team");
    expect(wrapper.find('[data-test="team-ready"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-ready"]').text()).toContain("Repo");
    expectSelectionPreserved(element, "DRAFT-TEAM-1");

    // The conversation is still before its first turn; no implicit send happened.
    expect(fixture.fake.calls.some((call) => call.name === "turns.send")).toBe(false);

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 1,
      settings: { teamMode: false },
    });
    expect((fixture.updates[0] as { settings: Record<string, unknown> }).settings).not.toHaveProperty("teamWorkspaceId");
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");
    expect(wrapper.get('[data-test="team-mode-status"]').text()).toContain("Team off");
    expect(wrapper.get('[data-test="team-mode-action"]').text()).toBe("Resume Team");
    expect(wrapper.find('[data-test="team-ready"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("data-team-mode")).toBe("off");
    expectSelectionPreserved(element, "DRAFT-TEAM-1");

    // Opening the entry again must never silently override the explicit exit.
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    await clickTeamEntry(wrapper);
    expect(fixture.updates).toHaveLength(1);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2, settings: { teamMode: true } });
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    expectSelectionPreserved(element, "DRAFT-TEAM-1");

    // The same entry exists in the conversation ··· menu.
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="thread-team-open"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("opens Team from the ··· menu too, and keeps the Team tab active through panel collapse/reopen", async () => {
    const fixture = setup();
    const wrapper = await mountShell(fixture);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    const item = document.querySelector<HTMLElement>('[data-test="thread-team-open"]');
    expect(item).not.toBeNull();
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    await flushPromises();

    expect(fixture.updates).toHaveLength(0);
    expect(rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "team")).toHaveLength(1);
    expect(rightSidebarSession("i1:t1").activeTabId).toBeTruthy();
    await seedComposer(wrapper, "KEEP-ME");
    const element = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    element.focus();
    element.setSelectionRange(2, 6);

    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="team"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(true);
    expect(element.value).toBe("KEEP-ME");
    expect(element.selectionStart).toBe(2);
    expect(element.selectionEnd).toBe(6);
    expect(wrapper.find('[data-test="team-panel"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("gates desktop and mobile entries consistently when plugin-team-mode is unavailable, even for a restored tab", async () => {
    for (const plugins of [[FILES_PLUGIN], [{ ...TEAM_PLUGIN, enabled: false }]]) {
      resetRightSidebarStore();
      clearSidebarStorage();
      const fixture = setup({ plugins });
      const wrapper = await mountShell(fixture, { width: 1280 });
      expect(wrapper.find('[data-test="thread-team-toggle"]').exists()).toBe(false);
      await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
      await flushPromises();
      expect(document.querySelector('[data-test="thread-team-open"]')).toBeNull();
      document.body.querySelector<HTMLElement>('[data-test="thread-more-toggle"]')?.click();
      await flushPromises();
      await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
      await flushPromises();
      await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
      await flushPromises();
      expect(wrapper.find('[data-test="right-sidebar-add-team"]').exists()).toBe(false);
      wrapper.unmount();

      const mobileFixture = setup({ plugins });
      const mobile = await mountShell(mobileFixture, { width: 390 });
      expect(mobile.find('[data-test="mobile-team-open"]').exists()).toBe(false);
      mobile.unmount();
    }

    // A persisted Team tab still gives the explicit unavailable body, not a fake mode bar.
    resetRightSidebarStore();
    clearSidebarStorage();
    const fixture = setup({ plugins: [FILES_PLUGIN] });
    addRightSidebarTab("i1:t1", "team");
    const wrapper = await mountShell(fixture);
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-unavailable"]').text()).toContain("team plugin is not enabled");
    expect(wrapper.find('[data-test="team-mode-status"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-mode-bar"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it.each([390, 320])("offers a direct mobile Team entry at %i px, opens a ready sheet without writing, and preserves draft selection", async (width) => {
    const fixture = setup();
    const wrapper = await mountShell(fixture, { width });
    expect(wrapper.find('[data-test="mobile-session-details-sheet"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="mobile-team-open"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="mobile-team-open"]').attributes("data-team-mode")).toBe("ready");
    const { element } = await seedComposer(wrapper, "MOBILE-DRAFT");
    element.focus();
    element.setSelectionRange(3, 8);

    await wrapper.get('[data-test="mobile-team-open"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-sheet"]')).not.toBeNull();
    expect(fixture.updates).toHaveLength(0);
    const sheetStatus = document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="team-mode-status"]');
    expect(sheetStatus?.getAttribute("data-team-mode")).toBe("ready");
    const sheetAction = document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="team-mode-action"]');
    expect(sheetAction?.textContent?.trim()).toBe("Exit Team");
    expect(element.value).toBe("MOBILE-DRAFT");
    expect(element.selectionStart).toBe(3);
    expect(element.selectionEnd).toBe(8);

    sheetAction!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({ settings: { teamMode: false } });
    const offStatus = document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="team-mode-status"]');
    expect(offStatus?.getAttribute("data-team-mode")).toBe("off");

    document.querySelector<HTMLElement>('[data-test="mobile-team-sheet"] [data-test="sheet-close"]')?.click();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-team-sheet"]')).toBeNull();
    expect(wrapper.get('[data-test="mobile-team-open"]').attributes("data-team-mode")).toBe("off");
    expect(element.value).toBe("MOBILE-DRAFT");
    expect(element.selectionStart).toBe(3);
    expect(element.selectionEnd).toBe(8);
    wrapper.unmount();
  });
});

describe("Team project selection and CAS honesty", () => {
  it("blocks a private Bot with no public project, then writes selection + teamMode in one CAS call and can exit", async () => {
    const fixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: { botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" } },
      workspaces: [
        makeWorkspace("w-private", { name: "Private Bot root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-pub-b", { name: "Public B", cwd: "/public-b" }),
        makeWorkspace("w-pub-a", { name: "Public A", cwd: "/public-a" }),
      ],
    });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);

    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("blocked");
    expect(wrapper.get('[data-test="team-mode-status"]').text()).toContain("Choose a public project");
    expect(wrapper.find('[data-test="team-mode-action"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("data-team-mode")).toBe("off");
    expect(wrapper.get('[data-test="team-project-required"]').text()).toContain("Choose a public project");
    const select = wrapper.get('[data-test="team-project-select"]');
    const values = select.findAll("option").map((option) => option.attributes("value")).filter(Boolean);
    expect(values).toEqual(["w-pub-a", "w-pub-b"]);
    expect(wrapper.get('[data-test="team-project-apply"]').attributes("disabled")).toBeDefined();

    await select.setValue("w-pub-b");
    await wrapper.get('[data-test="team-project-apply"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({
      expectedRevision: 1,
      settings: { teamMode: true, teamWorkspaceId: "w-pub-b" },
    });
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    expect(wrapper.get('[data-test="thread-team-toggle"]').attributes("data-team-mode")).toBe("ready");
    expect(wrapper.get('[data-test="team-project-current"]').text()).toBe("Public B");

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2, settings: { teamMode: false } });
    expect((fixture.updates[1] as { settings: Record<string, unknown> }).settings).not.toHaveProperty("teamWorkspaceId");
    // The saved project survives an exit so resuming needs no second decision.
    expect(fixture.getThread().settings).toMatchObject({ teamMode: false, teamWorkspaceId: "w-pub-b" });
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(3);
    expect(fixture.updates[2]).toMatchObject({
      expectedRevision: 3,
      settings: { teamMode: true, teamWorkspaceId: "w-pub-b" },
    });
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    wrapper.unmount();
  });

  it("shows blocked for an invalid saved project, blocks with no public project, and can repair via CAS", async () => {
    const fixture = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: {
        botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" },
        teamMode: true,
        teamWorkspaceId: "w-gone",
      },
      workspaces: [
        makeWorkspace("w-private", { name: "Private Bot root", kind: "dedicated", cwd: "/private" }),
        makeWorkspace("w-public", { name: "Public", cwd: "/public" }),
      ],
    });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("blocked");
    expect(wrapper.find('[data-test="team-mode-action"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-project-unavailable"]').text()).toContain("no longer available");
    expect(wrapper.get('[data-test="team-project-state"]').text()).toContain("no longer available");
    await wrapper.get('[data-test="team-project-select"]').setValue("w-public");
    await wrapper.get('[data-test="team-project-apply"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({
      expectedRevision: 1,
      settings: { teamMode: true, teamWorkspaceId: "w-public" },
    });
    expect(wrapper.find('[data-test="team-project-unavailable"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");
    wrapper.unmount();

    const noPublic = setup({
      kind: "direct",
      workspaceId: "w-private",
      settings: { botWorkspace: { managed: true, workspaceId: "w-private", path: "/private" } },
      workspaces: [makeWorkspace("w-private", { kind: "dedicated", cwd: "/private" })],
    });
    const none = await mountShell(noPublic);
    await clickTeamEntry(none);
    expect(noPublic.updates).toHaveLength(0);
    expect(none.get('[data-test="team-no-projects"]').text()).toContain("No public project");
    expect(none.find('[data-test="team-project-select"]').exists()).toBe(false);
    expect(none.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("blocked");
    expect(none.find('[data-test="team-mode-action"]').exists()).toBe(false);
    none.unmount();
  });

  it("refreshes on revision-conflict with an explicit notice and never silently retries", async () => {
    const fixture = setup({ conflictOnce: true });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);
    expect(fixture.updates).toHaveLength(0);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(1);
    expect(fixture.updates[0]).toMatchObject({ expectedRevision: 1, settings: { teamMode: false } });
    expect(fixture.getGetCalls()).toBeGreaterThanOrEqual(1);
    const conflict = wrapper.get('[data-test="team-conflict"]');
    expect(conflict.text()).toContain("changed elsewhere");
    // Nothing was written: the conversation is still ready, and retrying is explicit.
    expect(fixture.getThread().revision).toBe(2);
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("ready");

    await wrapper.get('[data-test="team-mode-action"]').trigger("click");
    await flushPromises();
    expect(fixture.updates).toHaveLength(2);
    expect(fixture.updates[1]).toMatchObject({ expectedRevision: 2, settings: { teamMode: false } });
    expect(wrapper.get('[data-test="team-mode-status"]').attributes("data-team-mode")).toBe("off");
    expect(wrapper.find('[data-test="team-conflict"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("Team panel goals and forward-compatible progress", () => {
  const goal = {
    id: "g1",
    instanceId: "i1",
    leadThreadId: "t1",
    goalKey: "conversation:t1",
    title: "Launch team",
    executionWorkspaceId: "w1",
    updatedAt: "2026-12-04T00:00:00.000Z",
    plan: { source: "turn:t1", status: "planned", submittedAt: "2026-12-04T00:00:00.000Z" },
    plans: [
      { source: "turn:t1", status: "planned", submittedAt: "2026-12-04T00:00:00.000Z" },
      { source: "turn:t2", status: "planned", submittedAt: "2026-12-04T01:00:00.000Z" },
    ],
    roles: [
      { key: "lead", title: "Lead", responsibility: "Plan and review" },
      { key: "dev", title: "Developer", responsibility: "Build the slice" },
    ],
    tasks: [
      { id: "task-a", title: "Build slice", roleId: "dev", dependsOn: [], status: "planned" },
      { id: "task-b", title: "Review slice", roleId: "lead", dependsOn: ["task-a"], status: "planned" },
    ],
    runs: [
      { taskId: "task-a", status: "completed" },
      { taskId: "task-b", status: "running" },
    ],
    reports: [{ id: "r1", source: "turn:t1", status: "completed", summary: "Batch one merged" }],
    batches: [{ id: "b2", source: "turn:t2", status: "running", summary: "Batch two running" }],
  };

  it("renders project, roles, tasks/dependencies, plan batches and forward-compatible run/report fields", async () => {
    const fixture = setup({ settings: { teamMode: true }, goals: [goal] });
    const wrapper = await mountShell(fixture);
    await clickTeamEntry(wrapper);

    expect(fixture.goalCalls).toContain("list");
    expect(fixture.goalCalls).toContain("get");
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("Launch team");
    expect(wrapper.get('[data-test="team-goal-project"]').text()).toContain("Repo");
    expect(wrapper.findAll('[data-test="team-role"]')).toHaveLength(2);
    expect(wrapper.get('[data-test="team-roles"]').text()).toContain("Plan and review");
    expect(wrapper.get('[data-test="team-roles"]').text()).toContain("Build the slice");
    const tasks = wrapper.findAll('[data-test="team-task"]');
    expect(tasks).toHaveLength(2);
    expect(tasks[0]!.text()).toContain("Build slice");
    expect(tasks[0]!.get('[data-test="team-task-status"]').text()).toBe("Completed");
    expect(tasks[1]!.text()).toContain("Review slice");
    expect(tasks[1]!.get('[data-test="team-task-status"]').text()).toBe("Running");
    expect(tasks[1]!.get('[data-test="team-task-deps"]').text()).toContain("Depends on: Build slice");
    expect(wrapper.findAll('[data-test="team-plans"] .team-plan-chip')).toHaveLength(2);
    expect(wrapper.get('[data-test="team-plan-meta"]').text()).toContain("turn:t1");
    expect(wrapper.get('[data-test="team-plan-meta"]').text()).toContain("turn:t2");
    expect(wrapper.get('[data-test="team-plan-batches"]').text()).toContain("2 batches");
    expect(wrapper.get('[data-test="team-reports"]').text()).toContain("Batch one merged");
    expect(wrapper.get('[data-test="team-reports"]').text()).toContain("Batch two running");
    wrapper.unmount();
  });

  it("shows only the plan when optional progress fields are absent, and localizes in zh-CN", async () => {
    i18n.global.locale.value = "zh-CN";
    const single = {
      id: "g2",
      instanceId: "i1",
      leadThreadId: "t1",
      title: "单批团队",
      executionWorkspaceId: "w1",
      plan: { source: "turn:t1", status: "planned", submittedAt: "2026-12-04T00:00:00.000Z" },
      roles: [{ key: "lead", title: "负责人", responsibility: "拆解与评审" }],
      tasks: [{ id: "task-1", title: "实现入口", roleId: "lead", dependsOn: [], status: "planned" }],
    };
    const fixture = setup({ settings: { teamMode: true }, goals: [single] });
    const wrapper = await mountShell(fixture, { locale: "zh-CN" });
    await clickTeamEntry(wrapper);
    expect(wrapper.get('[data-test="team-panel"]').text()).toContain("团队");
    expect(wrapper.get('[data-test="team-goal-title"]').text()).toBe("单批团队");
    expect(wrapper.get('[data-test="team-role-responsibility"]').text()).toBe("拆解与评审");
    expect(wrapper.get('[data-test="team-task-status"]').text()).toBe("已计划");
    expect(wrapper.get('[data-test="team-plan-meta"]').text()).toContain("turn:t1");
    expect(wrapper.find('[data-test="team-reports"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-task-deps"]').text()).toContain("无依赖");
    wrapper.unmount();
  });

  it("keeps compact narrow-screen styles and reduced-motion guards for the Team surface", () => {
    const panelSource = readFileSync(`${process.cwd()}/src/thread/right-sidebar/tabs/TeamPanelBody.vue`, "utf8");
    const barSource = readFileSync(`${process.cwd()}/src/components/MobileSessionBar.vue`, "utf8");
    expect(panelSource).toContain("@media (prefers-reduced-motion: reduce)");
    expect(barSource).toContain("@media (prefers-reduced-motion: reduce)");
    expect(panelSource).toContain("overflow-x: hidden");
    expect(panelSource).toContain("max-width: 100%");
    expect(panelSource).toContain("overflow-wrap: anywhere");
    expect(barSource).toContain("minmax(0, 1fr)");
  });
});
