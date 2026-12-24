import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick, type Component } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ReviewTabBody from "../../thread/right-sidebar/tabs/ReviewTabBody.vue";
import BackgroundTasksTabBody from "../../thread/right-sidebar/tabs/BackgroundTasksTabBody.vue";
import SideChatTabBody from "../../thread/right-sidebar/tabs/SideChatTabBody.vue";
import { createThreadEngine, type ThreadEngine, type ThreadScope } from "../../thread/store";
import { sideChatForkRequest, sideChatRows } from "../../thread/right-sidebar/tabs/side-chat-rows";
import {
  fakeClient,
  makeEvent,
  makeThread,
  makeTurn,
  makeWorkspace,
  officialPluginManifests,
  type FakeThreadClient,
} from "./helpers";

const scope: ThreadScope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

interface Harness {
  wrapper: VueWrapper;
  store: ThreadEngine;
  fake: FakeThreadClient;
  calls: (name: string) => Array<{ input: unknown; routing?: unknown }>;
}

function mountWith(
  component: Component,
  options: {
    handlers: Record<string, (input: unknown, routing?: unknown) => unknown>;
    active?: boolean;
    state?: Record<string, unknown>;
    locale?: string;
    scope?: ThreadScope | null;
    prepare?: (store: ThreadEngine) => void;
  },
): Harness {
  const fake = fakeClient(options.handlers as never);
  const store = createThreadEngine(fake.client);
  options.prepare?.(store);
  const wrapper = track(mount(component, {
    props: {
      store,
      scope: "scope" in options ? options.scope : scope,
      tabId: "tab-1",
      active: options.active ?? true,
      ...(options.state ? { state: options.state } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
    },
    attachTo: document.body,
  }));
  const calls = (name: string) => fake.calls
    .filter((call) => call.name === name)
    .map((call) => ({ input: call.input, ...(call.routing ? { routing: call.routing } : {}) }));
  return { wrapper, store, fake, calls };
}

const baseHandlers = {
  "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" }) }),
  "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "repo" })] }),
};

function gitStatus(overrides: Record<string, unknown> = {}) {
  return {
    workspaceId: "repo",
    branch: "feat/x",
    detached: false,
    ahead: 2,
    behind: 0,
    staged: ["src/a.ts"],
    unstaged: ["src/b.ts"],
    untracked: ["docs/new.md"],
    conflicted: [],
    files: [
      { path: "src/a.ts", index: "M", worktree: " ", conflicted: false },
      { path: "src/b.ts", index: " ", worktree: "M", conflicted: false },
    ],
    truncated: false,
    ...overrides,
  };
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
});

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

describe("review tab", () => {
  it("loads the real git status and groups staged, unstaged and untracked files", async () => {
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      handlers: { ...baseHandlers, "plugin.git.status": () => gitStatus() },
    });
    await settle();
    expect(calls("plugin.git.status")[0]?.input).toEqual({ instanceId: "i1", workspaceId: "repo" });
    expect(wrapper.get('[data-test="review-count"]').text()).toContain("3 changed");
    expect(wrapper.get('[data-test="review-group-staged"]').text()).toContain("已".slice(0, 0) + "Staged");
    const rows = wrapper.findAll('[data-test="review-row-unstaged"]');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toContain("b.ts");
    expect(wrapper.find('[data-test="review-row-untracked"]').text()).toContain("new.md");
  });

  it("asks for a diff for the group it was opened from and renders tone per line", async () => {
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => gitStatus(),
        "plugin.git.diff": (input) => ({
          diff: "@@ -1 +1 @@\n-old line\n+new line\n context\n",
          path: (input as { path: string }).path,
          staged: (input as { staged?: boolean }).staged === true,
          truncated: false,
        }),
      },
    });
    await settle();
    await wrapper.get('[data-test="review-row-unstaged"]').trigger("click");
    await settle();
    expect(calls("plugin.git.diff")[0]?.input).toMatchObject({ path: "src/b.ts", staged: false });
    expect(wrapper.find('[data-test="review-diff-unstaged"]').exists()).toBe(true);
    expect(wrapper.findAll(".rsb-diff-line.is-add").length).toBe(1);
    expect(wrapper.findAll(".rsb-diff-line.is-del").length).toBe(1);
    expect(wrapper.findAll(".rsb-diff-line.is-meta").length).toBe(1);

    // Collapsing drops the diff read: no second fetch happens from a stale row.
    await wrapper.get('[data-test="review-row-unstaged"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="review-diff-unstaged"]').exists()).toBe(false);
    expect(calls("plugin.git.diff")).toHaveLength(1);
  });

  it("reads a staged row against the index", async () => {
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => gitStatus(),
        "plugin.git.diff": () => ({ diff: "", staged: true, truncated: false }),
      },
    });
    await settle();
    await wrapper.get('[data-test="review-row-staged"]').trigger("click");
    await settle();
    expect(calls("plugin.git.diff")[0]?.input).toMatchObject({ path: "src/a.ts", staged: true });
    expect(wrapper.get('[data-test="review-diff-staged"]').text()).toContain("No diff against the last commit");
  });

  it("stages one file, reloads, and emits the editor / diff-view intents", async () => {
    let staged = false;
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => (staged
          ? gitStatus({ unstaged: [], staged: ["src/a.ts", "src/b.ts"] })
          : gitStatus()),
        "plugin.git.stage": () => {
          staged = true;
          return { ok: true };
        },
        "plugin.git.diff": () => ({ diff: "", staged: false, truncated: false }),
      },
    });
    await settle();
    const loadsBefore = calls("plugin.git.status").length;
    await wrapper.get('[data-test="review-stage-unstaged"]').trigger("click");
    await settle();
    expect(calls("plugin.git.stage")[0]?.input).toEqual({ instanceId: "i1", workspaceId: "repo", paths: ["src/b.ts"] });
    expect(calls("plugin.git.status")).toHaveLength(loadsBefore + 1);
    expect(wrapper.find('[data-test="review-row-unstaged"]').exists()).toBe(false);

    await wrapper.findAll('[data-test="review-open-staged"]')[0]!.trigger("click");
    expect(wrapper.emitted("openFile")).toEqual([[{ path: "src/a.ts" }]]);

    await wrapper.findAll('[data-test="review-row-staged"]')[0]!.trigger("click");
    await settle();
    await wrapper.findAll(".rsb-text-btn").at(-1)!.trigger("click");
    expect(wrapper.emitted("openDiff")).toEqual([[{ path: "src/a.ts", staged: true }]]);
  });

  it("stages and unstages everything from the header", async () => {
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => gitStatus(),
        "plugin.git.stage": () => ({ ok: true }),
        "plugin.git.unstage": () => ({ ok: true }),
      },
    });
    await settle();
    await wrapper.get('[data-test="review-stage-all"]').trigger("click");
    await settle();
    expect(calls("plugin.git.stage")[0]?.input).toMatchObject({ paths: ["src/b.ts", "docs/new.md"] });
    await wrapper.get('[data-test="review-unstage-all"]').trigger("click");
    await settle();
    expect(calls("plugin.git.unstage")[0]?.input).toMatchObject({ paths: ["src/a.ts"] });
  });

  it("filters by path and keeps the true total visible", async () => {
    const { wrapper } = mountWith(ReviewTabBody, {
      handlers: { ...baseHandlers, "plugin.git.status": () => gitStatus() },
    });
    await settle();
    await wrapper.get('[data-test="review-search"]').setValue("b.ts");
    await settle();
    expect(wrapper.get('[data-test="review-count"]').text()).toContain("3 changed");
    expect(wrapper.get('[data-test="review-count"]').text()).toContain("1 shown");
    expect(wrapper.find('[data-test="review-row-staged"]').exists()).toBe(false);
    await wrapper.get('[data-test="review-search"]').setValue("zzz");
    await settle();
    expect(wrapper.find('[data-test="review-no-match"]').exists()).toBe(true);
    await wrapper.get('[data-test="review-search-clear"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="review-no-match"]').exists()).toBe(false);
  });

  it("shows a clean, non-repo and plugin-off state instead of a bare list", async () => {
    const clean = mountWith(ReviewTabBody, {
      handlers: { ...baseHandlers, "plugin.git.status": () => gitStatus({ staged: [], unstaged: [], untracked: [], files: [] }) },
    });
    await settle();
    expect(clean.wrapper.find('[data-test="review-clean"]').exists()).toBe(true);

    const notRepo = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => {
          throw Object.assign(new Error("not a repository"), { code: "not-a-git-repo" });
        },
      },
    });
    await settle();
    expect(notRepo.wrapper.find('[data-test="review-no-repo"]').exists()).toBe(true);
    expect(notRepo.wrapper.find('[data-test="review-error"]').exists()).toBe(false);

    const off = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugins.list": () => ({ plugins: [{ id: "plugin-git", name: "Git", version: "1", enabled: false, revision: 1, rpcs: [] }] }),
        "plugin.git.status": () => gitStatus(),
      },
    });
    await off.store.listPlugins();
    await settle();
    expect(off.wrapper.find('[data-test="review-plugin-off"]').exists()).toBe(true);
    expect(off.wrapper.findAll('[data-test="review-row-staged"]')).toHaveLength(0);
  });

  it("does not read the repository while the tab is inactive", async () => {
    const { calls } = mountWith(ReviewTabBody, {
      active: false,
      handlers: { ...baseHandlers, "plugin.git.status": () => gitStatus() },
    });
    await settle();
    expect(calls("plugin.git.status")).toHaveLength(0);
  });

  it("restores the expanded file and republishes it through patchState", async () => {
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      state: { reviewSelectedPath: "src/b.ts", reviewSelectedGroup: "unstaged" },
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => gitStatus(),
        "plugin.git.diff": () => ({ diff: "+x\n", staged: false, truncated: false }),
      },
    });
    await settle();
    expect(wrapper.find('[data-test="review-diff-unstaged"]').exists()).toBe(true);
    expect(calls("plugin.git.diff")[0]?.input).toMatchObject({ path: "src/b.ts" });

    await wrapper.get('[data-test="review-row-staged"]').trigger("click");
    await settle();
    expect(wrapper.emitted("patchState")).toEqual([[{ reviewSelectedPath: "src/a.ts", reviewSelectedGroup: "staged" }]]);
  });

  it("reports a failed diff read in place without losing the row list", async () => {
    const { wrapper } = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => gitStatus(),
        "plugin.git.diff": () => {
          throw Object.assign(new Error("git diff failed"), { code: "git-failed" });
        },
      },
    });
    await settle();
    await wrapper.get('[data-test="review-row-unstaged"]').trigger("click");
    await settle();
    expect(wrapper.get('[data-test="review-diff-unstaged"]').text()).toContain("git diff failed");
    expect(wrapper.findAll('[data-test="review-row-unstaged"]')).toHaveLength(1);
  });
});

function pluginHandlers(extra: Record<string, (input: unknown, routing?: unknown) => unknown> = {}) {
  return {
    ...baseHandlers,
    "plugins.list": () => ({
      plugins: [
        { id: "plugin-collab-bus", name: "Collab", version: "1", enabled: true, revision: 1, rpcs: [] },
        { id: "plugin-scheduler", name: "Scheduler", version: "1", enabled: true, revision: 1, rpcs: [] },
      ],
    }),
    ...extra,
  };
}

describe("background tasks tab", () => {
  it("lists running and queued work from live pane state and opens the conversation", async () => {
    const { wrapper, store } = mountWith(BackgroundTasksTabBody, {
      handlers: pluginHandlers({ "plugin.collab.list": () => ({ envelopes: [] }), "plugin.scheduler.list": () => ({ jobs: [] }) }),
    });
    await store.listPlugins();
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", title: "Main thread" });
    store.data.activeTurns["i1:t1"] = { scope, turnId: "turn-1", state: "running" };
    pane.queue = [
      { id: "q-item-1", threadId: "t1", turnId: "turn-2", kind: "member-turn", state: "queued", dependsOn: [], attempt: 0, revision: 1 },
      { id: "q-item-2", threadId: "t1", turnId: "turn-3", kind: "member-turn", state: "terminal", dependsOn: [], attempt: 0, revision: 1 },
    ];
    await settle();

    const running = wrapper.findAll('[data-test="tasks-row-turn"]');
    const queued = wrapper.findAll('[data-test="tasks-row-queue"]');
    expect(running).toHaveLength(1);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.text()).toContain("Queued");

    await running[0]!.trigger("click");
    expect(wrapper.emitted("openScope")).toEqual([[{ instanceId: "i1", threadId: "t1" }]]);

    await wrapper.get('[data-test="tasks-filter-running"]').trigger("click");
    expect(wrapper.emitted("patchState")).toEqual([[{ backgroundFilter: "running" }]]);
    expect(wrapper.findAll(".rsb-task-row")).toHaveLength(2);
  });

  it("cancels a queued item and a running turn through the engine", async () => {
    const { wrapper, store, calls } = mountWith(BackgroundTasksTabBody, {
      handlers: pluginHandlers({
        "plugin.collab.list": () => ({ envelopes: [] }),
        "plugin.scheduler.list": () => ({ jobs: [] }),
        "turns.queue.cancel": () => ({ ok: true }),
        "turns.cancel": () => ({ turn: makeTurn("t1", { id: "turn-1", state: "terminal" }) }),
      }),
    });
    await store.listPlugins();
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", title: "Main thread" });
    store.data.activeTurns["i1:t1"] = { scope, turnId: "turn-1", state: "running" };
    pane.queue = [{ id: "q-item-1", threadId: "t1", turnId: "turn-2", kind: "member-turn", state: "queued", dependsOn: [], attempt: 0, revision: 1 }];
    await settle();

    await wrapper.get('[data-test="tasks-cancel-queue"]').trigger("click");
    await settle();
    expect(calls("turns.queue.cancel")[0]?.input).toEqual({ instanceId: "i1", threadId: "t1", queueItemId: "q-item-1" });
    expect(pane.queue).toHaveLength(0);

    await wrapper.get('[data-test="tasks-cancel-turn"]').trigger("click");
    await settle();
    expect(calls("turns.cancel")[0]?.input).toEqual({ instanceId: "i1", threadId: "t1", runId: "turn-1" });
  });

  it("sends exactly one cancel request when the button is double-clicked", async () => {
    let releaseCancel: ((value: unknown) => void) | undefined;
    const pendingCancel = new Promise((resolve) => { releaseCancel = resolve; });
    const { wrapper, store, calls } = mountWith(BackgroundTasksTabBody, {
      handlers: pluginHandlers({
        "plugin.collab.list": () => ({ envelopes: [] }),
        "plugin.scheduler.list": () => ({ jobs: [] }),
        "turns.queue.cancel": () => pendingCancel,
      }),
    });
    await store.listPlugins();
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", title: "Main thread" });
    pane.queue = [{ id: "q-item-1", threadId: "t1", turnId: "turn-2", kind: "member-turn", state: "queued", dependsOn: [], attempt: 0, revision: 1 }];
    await settle();

    const button = wrapper.get('[data-test="tasks-cancel-queue"]');
    await button.trigger("click");
    await button.trigger("click");
    await settle();
    expect(calls("turns.queue.cancel")).toHaveLength(1);
    releaseCancel?.({ ok: true });
    await settle();
  });

  it("collects collaboration envelopes and enabled schedules into one ordered list", async () => {
    const now = Date.now();
    const { wrapper, store } = mountWith(BackgroundTasksTabBody, {
      handlers: pluginHandlers({
        "plugin.collab.list": () => ({
          envelopes: [
            {
              id: "env-1",
              sourceThreadId: "t9",
              sourceTitle: "Lead",
              targetThreadId: "t1",
              targetTitle: "Main thread",
              mode: "delegate",
              status: "running",
              summary: "Implement the tab",
              updatedAt: new Date(now).toISOString(),
            },
            {
              id: "env-old",
              sourceThreadId: "t9",
              sourceTitle: "Lead",
              targetThreadId: "t1",
              targetTitle: "Main thread",
              mode: "message",
              status: "completed",
              summary: "Stale",
              updatedAt: new Date(now - 6 * 60 * 60_000).toISOString(),
            },
          ],
        }),
        "plugin.scheduler.list": () => ({
          jobs: [
            { id: "job-1", name: "Nightly", threadId: "t1", text: "run tests", trigger: { type: "interval", ms: 3_600_000 }, nextRunAt: now + 5 * 60_000, enabled: true, createdAt: "", updatedAt: "" },
            { id: "job-off", name: "Paused", threadId: "t1", text: "x", trigger: { type: "interval", ms: 3_600_000 }, nextRunAt: now, enabled: false, createdAt: "", updatedAt: "" },
          ],
        }),
      }),
    });
    await store.listPlugins();
    await settle();

    const kinds = wrapper.findAll(".rsb-task-row").map((row) => row.attributes("data-kind"));
    expect(kinds).toEqual(["collab", "schedule"]);
    expect(wrapper.find('[data-test="tasks-row-collab"]').text()).toContain("Delegated");
    expect(wrapper.find('[data-test="tasks-row-collab"]').text()).not.toContain("Stale");
    expect(wrapper.find('[data-test="tasks-row-schedule"]').text()).toContain("Nightly");
    expect(wrapper.find('[data-test="tasks-row-schedule"]').text()).toContain("in 5 min");

    await wrapper.get('[data-test="tasks-filter-scheduled"]').trigger("click");
    await settle();
    expect(wrapper.findAll(".rsb-task-row")).toHaveLength(1);
  });

  it("skips collaboration and scheduler silently when the plugins are off", async () => {
    const { wrapper, store } = mountWith(BackgroundTasksTabBody, {
      handlers: {
        ...baseHandlers,
        "plugins.list": () => ({ plugins: officialPluginManifests() }),
        "plugin.collab.list": () => {
          throw Object.assign(new Error("no such rpc"), { code: "unknown-rpc" });
        },
        "plugin.scheduler.list": () => {
          throw Object.assign(new Error("no such rpc"), { code: "unknown-rpc" });
        },
      },
    });
    await store.listPlugins();
    await settle();
    expect(wrapper.find('[data-test="tasks-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tasks-empty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="tasks-empty"]').text()).toContain("No background tasks");
  });

  it("localizes both languages and keeps counts in the filter chips", async () => {
    const { wrapper, store } = mountWith(BackgroundTasksTabBody, {
      locale: "zh-CN",
      handlers: pluginHandlers({ "plugin.collab.list": () => ({ envelopes: [] }), "plugin.scheduler.list": () => ({ jobs: [] }) }),
    });
    await store.listPlugins();
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", title: "主会话" });
    store.data.activeTurns["i1:t1"] = { scope, turnId: "turn-1", state: "running" };
    await settle();
    expect(wrapper.get('[data-test="tasks-filter-running"]').text()).toContain("运行中");
    expect(wrapper.get('[data-test="tasks-row-turn"]').text()).toContain("正在运行");
    expect(wrapper.emitted("titleChange")?.at(-1)?.[0]).toContain("后台");
  });

  it("does not fetch while inactive", async () => {
    const { calls, store } = mountWith(BackgroundTasksTabBody, {
      active: false,
      handlers: pluginHandlers({ "plugin.collab.list": () => ({ envelopes: [] }), "plugin.scheduler.list": () => ({ jobs: [] }) }),
    });
    await store.listPlugins();
    await settle();
    expect(calls("plugin.collab.list")).toHaveLength(0);
    expect(calls("plugin.scheduler.list")).toHaveLength(0);
  });
});

function handoffOnly(threadId = "side-1") {
  return [makeEvent(threadId, 1, {
    kind: "handoff",
    payload: { mode: "full", sourceThreadId: "t1", throughSeq: 0 },
  })];
}

function sideChatHandlers(overrides: Record<string, (input: unknown, routing?: unknown) => unknown> = {}) {
  return {
    ...baseHandlers,
    "threads.fork": () => ({ thread: makeThread({ id: "side-1", title: "Side chat · Main thread", kind: "session", workspaceId: "w1" }) }),
    "turns.send": () => ({ turn: makeTurn("side-1", { id: "turn-side" }), event: { id: "ev-1", threadId: "side-1", seq: 1, kind: "message", payload: { text: "hi" }, createdAt: "" } }),
    "threads.timeline.get": (input: unknown) => {
      const threadId = (input as { threadId: string }).threadId;
      const events = handoffOnly(threadId);
      return { events, thread: makeThread({ id: threadId }), hasMore: false, nextSeq: 1 };
    },
    "threads.archive": () => ({ thread: makeThread({ id: "side-1", status: "archived" }) }),
    "turns.cancel": () => ({ turn: makeTurn("side-1", { id: "turn-side", state: "terminal" }) }),
    ...overrides,
  };
}

describe("side chat tab", () => {
  it("forks the main history on the first send and keeps follow-ups out of the main thread", async () => {
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      handlers: sideChatHandlers(),
    });
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({
      id: "t1",
      title: "Main thread",
      workspaceId: "w1",
      executionInstanceId: "i1",
      switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
    });
    await store.loadWorkspaces(scope);
    await settle();

    const empty = wrapper.get('[data-test="sidechat-empty"]');
    expect(empty.text()).toContain("full history");
    expect(wrapper.get('[data-test="sidechat-context"]').text()).toContain("main history");
    await wrapper.get('[data-test="sidechat-input"]').setValue("why did that fail?");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(calls("threads.create")).toHaveLength(0);
    expect(calls("threads.fork")[0]?.input).toEqual({
      instanceId: "i1",
      threadId: "t1",
      handoffMode: "full",
      title: "Side chat · Main thread",
      detachParent: true,
      targetKind: "session",
    });
    expect(calls("turns.send")[0]?.input).toMatchObject({
      instanceId: "i1",
      threadId: "side-1",
      text: "why did that fail?",
      target: { agent: "codex", model: "gpt-5", effort: "high", executionInstanceId: "i1" },
    });
    expect(wrapper.emitted("patchState")).toEqual([[{ sideThreadId: "side-1", sideInstanceId: "i1" }]]);
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("");
  });

  it("sends the second follow-up without forking again", async () => {
    let sends = 0;
    const { wrapper, calls, store } = mountWith(SideChatTabBody, {
      handlers: sideChatHandlers({
        "turns.send": (input) => {
          sends += 1;
          return {
            turn: makeTurn("side-1", { id: `turn-side-${sends}`, state: "terminal" }),
            event: { id: `ev-${sends}`, threadId: "side-1", seq: sends, kind: "message", payload: { text: (input as { text: string }).text }, createdAt: "" },
          };
        },
      }),
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();
    const input = wrapper.get('[data-test="sidechat-input"]');
    await input.setValue("first follow-up");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    await input.setValue("second follow-up");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(calls("threads.fork")).toHaveLength(1);
    expect(calls("turns.send")).toHaveLength(2);
    expect(calls("turns.send")[1]?.input).toMatchObject({ threadId: "side-1", text: "second follow-up" });
  });

  it("reuses a persisted side conversation instead of forking again", async () => {
    const { wrapper, calls, store } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-9", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();
    await wrapper.get('[data-test="sidechat-input"]').setValue("again");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(calls("threads.fork")).toHaveLength(0);
    expect(calls("turns.send")[0]?.input).toMatchObject({ threadId: "side-9", text: "again" });
  });

  it("sends on Enter but not on Shift+Enter or during IME composition", async () => {
    const { wrapper, calls, store } = mountWith(SideChatTabBody, { handlers: sideChatHandlers() });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();
    const input = wrapper.get('[data-test="sidechat-input"]');
    await input.setValue("line");

    await input.trigger("keydown", { key: "Enter", shiftKey: true });
    await settle();
    expect(calls("threads.fork")).toHaveLength(0);

    const composing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(composing, "isComposing", { value: true });
    input.element.dispatchEvent(composing);
    await settle();
    expect(calls("threads.fork")).toHaveLength(0);

    await input.trigger("keydown", { key: "Enter" });
    await settle();
    expect(calls("threads.fork")).toHaveLength(1);
    expect(calls("turns.send")).toHaveLength(1);
  });

  it("keeps the draft and the half-created fork when the send fails, then retries the same fork", async () => {
    let sends = 0;
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      handlers: sideChatHandlers({
        "turns.send": () => {
          sends += 1;
          if (sends === 1) throw Object.assign(new Error("runtime offline"), { code: "runtime-unavailable" });
          return {
            turn: makeTurn("side-1", { id: "turn-side-2" }),
            event: { id: "ev-2", threadId: "side-1", seq: 2, kind: "message", payload: { text: "keep me" }, createdAt: "" },
          };
        },
      }),
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();
    await wrapper.get('[data-test="sidechat-input"]').setValue("keep me");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(wrapper.get('[data-test="sidechat-error"]').text()).toContain("runtime offline");
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("keep me");
    expect(calls("threads.fork")).toHaveLength(1);
    expect(wrapper.emitted("patchState")).toEqual([
      [{ sideThreadId: "side-1", sideInstanceId: "i1" }],
    ]);

    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(calls("threads.fork")).toHaveLength(1);
    expect(calls("turns.send")).toHaveLength(2);
    expect(calls("turns.send")[1]?.input).toMatchObject({ threadId: "side-1", text: "keep me" });
    expect(wrapper.find('[data-test="sidechat-error"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("");
  });

  it("renders the kernel's real message, stream and settled shapes", async () => {
    const { wrapper, store, fake } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers({
        "threads.timeline.get": (input: unknown) => {
          const threadId = (input as { threadId: string }).threadId;
          return {
            events: [makeEvent(threadId, 0, { kind: "handoff", payload: { mode: "full", sourceThreadId: "t1", throughSeq: 0 } })],
            thread: makeThread({ id: threadId, kind: "session" }),
            hasMore: false,
            nextSeq: 0,
          };
        },
      }),
    });
    const sideScope: ThreadScope = { instanceId: "i1", threadId: "side-1" };
    const pane = store.ensurePane(sideScope);
    pane.timelineLoaded = true;
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "side-1",
      seq: 1,
      event: { id: "e1", threadId: "side-1", seq: 1, kind: "message", payload: { text: "what changed?" }, createdAt: "" } as never,
    });
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "side-1",
      seq: 2,
      event: { id: "e2", threadId: "side-1", seq: 2, turnId: "turn-side", kind: "trace", payload: { stream: { type: "prompt.segment", text: "The " } }, createdAt: "" } as never,
    });
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "side-1",
      seq: 3,
      event: { id: "e3", threadId: "side-1", seq: 3, turnId: "turn-side", kind: "trace", payload: { stream: { type: "prompt.segment", text: "answer." } }, createdAt: "" } as never,
    });
    await settle();
    expect(wrapper.get('[data-test="sidechat-row-user"]').text()).toContain("what changed?");
    expect(wrapper.get('[data-test="sidechat-row-assistant"]').text()).toContain("The answer.");

    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "side-1",
      seq: 4,
      event: { id: "e4", threadId: "side-1", seq: 4, turnId: "turn-side", kind: "lifecycle", payload: { action: "turn.settled", status: "completed", result: { text: "Final answer." } }, createdAt: "" } as never,
    });
    await settle();
    const assistantRows = wrapper.findAll('[data-test="sidechat-row-assistant"]');
    expect(assistantRows).toHaveLength(1);
    expect(assistantRows[0]!.text()).toContain("Final answer.");
    expect(assistantRows[0]!.text()).not.toContain("The answer.");
  });

  it("shows only rows after the last handoff boundary, hiding copied main history", async () => {
    const events = [
      makeEvent("side-1", 1, { kind: "message", payload: { text: "old main user" } }),
      makeEvent("side-1", 2, {
        kind: "lifecycle",
        turnId: "turn-main",
        payload: { action: "turn.settled", status: "completed", result: { text: "old main assistant" } },
      }),
      makeEvent("side-1", 3, { kind: "handoff", payload: { mode: "full", sourceThreadId: "t1", throughSeq: 2 } }),
      makeEvent("side-1", 4, { kind: "message", turnId: "turn-side", payload: { text: "new follow-up" } }),
      makeEvent("side-1", 5, { kind: "trace", turnId: "turn-side", payload: { stream: { type: "prompt.segment", text: "new reply" } } }),
      makeEvent("side-1", 6, {
        kind: "lifecycle",
        turnId: "turn-side",
        payload: { action: "turn.settled", status: "completed", result: { text: "new reply" } },
      }),
    ];
    const { wrapper, store } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
    });
    const pane = store.ensurePane({ instanceId: "i1", threadId: "side-1" });
    pane.timelineLoaded = true;
    pane.events = events;
    await settle();
    expect(wrapper.findAll('[data-test="sidechat-row-user"]').map((row) => row.text())).toEqual(["new follow-up"]);
    expect(wrapper.findAll('[data-test="sidechat-row-assistant"]').map((row) => row.text())).toEqual(["new reply"]);
    expect(wrapper.text()).not.toContain("old main user");
    expect(wrapper.text()).not.toContain("old main assistant");
  });

  it("renders a legacy side thread with no handoff event as before", async () => {
    const legacy = [
      makeEvent("side-1", 1, { kind: "message", payload: { text: "legacy question" } }),
      makeEvent("side-1", 2, {
        kind: "lifecycle",
        turnId: "turn-legacy",
        payload: { action: "turn.settled", status: "completed", result: { text: "legacy answer" } },
      }),
    ];
    const { wrapper, store } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
    });
    const pane = store.ensurePane({ instanceId: "i1", threadId: "side-1" });
    pane.timelineLoaded = true;
    pane.events = legacy;
    await settle();
    expect(wrapper.findAll('[data-test="sidechat-row-user"]').map((row) => row.text())).toEqual(["legacy question"]);
    expect(wrapper.findAll('[data-test="sidechat-row-assistant"]').map((row) => row.text())).toEqual(["legacy answer"]);
    expect(wrapper.emitted("patchState")).toBeUndefined();
  });

  it("stops a running reply through turns.cancel", async () => {
    const sideScope: ThreadScope = { instanceId: "i1", threadId: "side-1" };
    const { wrapper, calls } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
      prepare: (store) => {
        const pane = store.ensurePane(sideScope);
        pane.timelineLoaded = true;
        pane.events = handoffOnly("side-1");
        store.data.activeTurns["i1:side-1"] = { scope: sideScope, turnId: "turn-side", state: "running" };
      },
    });
    await settle();
    await wrapper.get('[data-test="sidechat-stop"]').trigger("click");
    await settle();
    expect(calls("turns.cancel")[0]?.input).toEqual({ instanceId: "i1", threadId: "side-1", runId: "turn-side" });
  });

  it("clears to start over by archiving the old side conversation", async () => {
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
    });
    const sidePane = store.ensurePane({ instanceId: "i1", threadId: "side-1" });
    sidePane.timelineLoaded = true;
    sidePane.events = handoffOnly("side-1");
    await settle();
    await wrapper.get('[data-test="sidechat-reset"]').trigger("click");
    await settle();
    expect(calls("threads.archive")[0]?.input).toMatchObject({ instanceId: "i1", threadId: "side-1", archived: true });
    expect(wrapper.emitted("patchState")).toEqual([[{ sideThreadId: null, sideInstanceId: null }]]);
    expect(wrapper.find('[data-test="sidechat-empty"]').exists()).toBe(true);
  });

  it("re-forks from the latest main history on the next send after reset", async () => {
    let forks = 0;
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers({
        "threads.fork": () => {
          forks += 1;
          return { thread: makeThread({ id: `side-${forks + 1}`, title: `Side chat · ${forks === 1 ? "Renamed main" : "Main"}`, workspaceId: "w1" }) };
        },
      }),
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    const untouchedSide = store.ensurePane({ instanceId: "i1", threadId: "side-1" });
    untouchedSide.timelineLoaded = true;
    untouchedSide.events = handoffOnly("side-1");
    await settle();
    store.ensurePane(scope)!.thread = makeThread({ id: "t1", title: "Renamed main", workspaceId: "w1" });
    await settle();
    await wrapper.get('[data-test="sidechat-reset"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="sidechat-input"]').setValue("fresh follow-up");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(calls("threads.fork")).toHaveLength(1);
    expect(calls("threads.fork")[0]?.input).toEqual({
      instanceId: "i1",
      threadId: "t1",
      handoffMode: "full",
      title: "Side chat · Renamed main",
      detachParent: true,
      targetKind: "session",
    });
    expect(calls("turns.send")[0]?.input).toMatchObject({ threadId: "side-2", text: "fresh follow-up" });
    expect(wrapper.emitted("patchState")?.at(-1)?.[0]).toEqual({ sideThreadId: "side-2", sideInstanceId: "i1" });
  });

  it("discards a persisted legacy empty side slot and forks fresh on the next send", async () => {
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "legacy-empty", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
      prepare: (clientStore) => {
        const legacyPane = clientStore.ensurePane({ instanceId: "i1", threadId: "legacy-empty" });
        legacyPane.timelineLoaded = true;
        legacyPane.events = [makeEvent("legacy-empty", 1, { kind: "lifecycle", payload: { action: "thread.created" } })];
      },
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();
    expect(wrapper.emitted("patchState")).toContainEqual([{ sideThreadId: null, sideInstanceId: null }]);
    expect(wrapper.find('[data-test="sidechat-reset"]').exists()).toBe(false);

    await wrapper.get('[data-test="sidechat-input"]').setValue("fresh follow-up");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(calls("threads.fork")).toHaveLength(1);
    expect(calls("threads.fork")[0]?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      handoffMode: "full",
      title: "Side chat · Main thread",
      detachParent: true,
      targetKind: "session",
    });
    expect(calls("turns.send")[0]?.input).toMatchObject({ instanceId: "i1", threadId: "side-1", text: "fresh follow-up" });
  });

  it("ignores an in-flight first send that resolves after reset", async () => {
    let releaseSend: ((value: unknown) => void) | undefined;
    const pendingSend = new Promise((resolve) => { releaseSend = resolve; });
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      handlers: sideChatHandlers({ "turns.send": () => pendingSend }),
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();

    const input = wrapper.get('[data-test="sidechat-input"]');
    await input.setValue("first question");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="sidechat-reset"]').exists()).toBe(true);
    await wrapper.get('[data-test="sidechat-reset"]').trigger("click");
    await settle();
    releaseSend?.({
      turn: makeTurn("side-1", { id: "turn-side", state: "terminal" }),
      event: { id: "ev-1", threadId: "side-1", seq: 1, kind: "message", payload: { text: "first question" }, createdAt: "" },
    });
    await settle();

    expect(calls("turns.send")).toHaveLength(1);
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("");
    expect(wrapper.find('[data-test="sidechat-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidechat-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidechat-reset"]').exists()).toBe(false);
    const patches = wrapper.emitted("patchState") ?? [];
    expect(patches.at(-1)?.[0]).toEqual({ sideThreadId: null, sideInstanceId: null });
    expect(patches.filter((patch) => (patch[0] as { sideThreadId?: unknown })?.sideThreadId === "side-1")).toHaveLength(1);
  });

  it("does not write a late send failure into a reset side chat", async () => {
    let rejectSend: ((reason: unknown) => void) | undefined;
    const pendingSend = new Promise((_, reject) => { rejectSend = reject; });
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      handlers: sideChatHandlers({ "turns.send": () => pendingSend }),
    });
    store.ensurePane(scope).thread = makeThread({ id: "t1", title: "Main thread", workspaceId: "w1" });
    await settle();

    const input = wrapper.get('[data-test="sidechat-input"]');
    await input.setValue("first question");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="sidechat-reset"]').trigger("click");
    await settle();
    rejectSend?.(Object.assign(new Error("late failure"), { code: "runtime-unavailable" }));
    await settle();

    expect(calls("turns.send")).toHaveLength(1);
    expect(wrapper.find('[data-test="sidechat-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidechat-empty"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("");
    const patches = wrapper.emitted("patchState") ?? [];
    expect(patches.at(-1)?.[0]).toEqual({ sideThreadId: null, sideInstanceId: null });
  });

  it("promotes the side conversation and never touches the main scope", async () => {
    const { wrapper, store } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-1", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
    });
    const sidePane = store.ensurePane({ instanceId: "i1", threadId: "side-1" });
    sidePane.timelineLoaded = true;
    sidePane.events = handoffOnly("side-1");
    await settle();
    await wrapper.get('[data-test="sidechat-promote"]').trigger("click");
    expect(store.pane({ instanceId: "i1", threadId: "side-1" })?.timelineRounds).toBe(Number.POSITIVE_INFINITY);
    expect(wrapper.emitted("openScope")).toEqual([[{ instanceId: "i1", threadId: "side-1" }]]);
  });

  it("drops the old conversation's draft and side thread when the host switches scope", async () => {
    const aScope: ThreadScope = { instanceId: "i1", threadId: "t1" };
    const bScope: ThreadScope = { instanceId: "i1", threadId: "t2" };
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      state: { sideThreadId: "side-A", sideInstanceId: "i1" },
      handlers: sideChatHandlers(),
    });
    store.ensurePane(aScope).thread = makeThread({ id: "t1", title: "Session A", workspaceId: "w1" });
    const sideA = store.ensurePane({ instanceId: "i1", threadId: "side-A" });
    sideA.timelineLoaded = true;
    sideA.events = handoffOnly("side-A");
    await settle();

    await wrapper.get('[data-test="sidechat-input"]').setValue("draft typed in A");
    await wrapper.setProps({ scope: bScope, state: {} });
    await settle();
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("");

    await wrapper.get('[data-test="sidechat-input"]').setValue("question B");
    await wrapper.get('[data-test="sidechat-send"]').trigger("click");
    await settle();

    expect(calls("threads.fork")).toHaveLength(1);
    expect(calls("threads.fork")[0]?.input).toMatchObject({ threadId: "t2", title: "Side chat · this conversation", handoffMode: "full", targetKind: "session" });
    expect(calls("turns.send")[0]?.input).toMatchObject({ threadId: "side-1", text: "question B" });
    const patches = JSON.stringify(wrapper.emitted("patchState") ?? []);
    expect(patches).not.toContain("side-A");
    expect(wrapper.emitted("patchState")?.at(-1)?.[0]).toEqual({ sideThreadId: "side-1", sideInstanceId: "i1" });
  });

  it("never writes a side thread created under the previous scope into the new tab", async () => {
    const aScope: ThreadScope = { instanceId: "i1", threadId: "t1" };
    const bScope: ThreadScope = { instanceId: "i1", threadId: "t2" };
    let releaseFork: ((value: unknown) => void) | undefined;
    const pendingFork = new Promise((resolve) => { releaseFork = resolve; });
    const { wrapper, store, calls } = mountWith(SideChatTabBody, {
      handlers: sideChatHandlers({ "threads.fork": () => pendingFork }),
    });
    store.ensurePane(aScope).thread = makeThread({ id: "t1", title: "Session A", workspaceId: "w1" });
    await settle();

    const input = wrapper.get('[data-test="sidechat-input"]');
    await input.setValue("question sent from A");
    await input.trigger("keydown", { key: "Enter" });
    await settle();
    expect(calls("threads.fork")).toHaveLength(1);

    await wrapper.setProps({ scope: bScope, state: {} });
    await settle();
    releaseFork?.({ thread: makeThread({ id: "side-from-A", kind: "direct", title: "Side chat · Session A" }) });
    await settle();

    expect(calls("turns.send")).toHaveLength(0);
    expect(JSON.stringify(wrapper.emitted("patchState") ?? [])).not.toContain("side-from-A");
    expect(wrapper.find('[data-test="sidechat-error"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("");
  });

  it("explains what to do when no conversation is open", async () => {
    const fake = fakeClient(baseHandlers as never);
    const store = createThreadEngine(fake.client);
    const wrapper = track(mount(SideChatTabBody, {
      props: { store, scope: null, tabId: "tab-1", active: true },
      attachTo: document.body,
    }));
    await settle();
    expect(wrapper.find('[data-test="sidechat-no-scope"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="sidechat-input"]').attributes("disabled")).toBeDefined();
  });
});

describe("side chat fork helpers", () => {
  it("filters rows at the last handoff boundary and preserves legacy timelines without one", () => {
    const settled = (seq: number, turnId: string, text: string) => makeEvent("side-1", seq, {
      kind: "lifecycle",
      turnId,
      payload: { action: "turn.settled", status: "completed", result: { text } },
    });
    const forked = [
      makeEvent("side-1", 1, { kind: "message", payload: { text: "main question" } }),
      settled(2, "turn-main", "main answer"),
      makeEvent("side-1", 3, { kind: "handoff", payload: { mode: "full", sourceThreadId: "t1", throughSeq: 2 } }),
      makeEvent("side-1", 4, { kind: "message", turnId: "turn-a", payload: { text: "first follow-up" } }),
      settled(5, "turn-a", "first answer"),
      makeEvent("side-1", 6, { kind: "handoff", payload: { mode: "full", sourceThreadId: "t2", throughSeq: 5 } }),
      makeEvent("side-1", 7, { kind: "message", turnId: "turn-b", payload: { text: "second follow-up" } }),
      settled(8, "turn-b", "second answer"),
    ];
    expect(sideChatRows(forked).map((row) => [row.role, row.text])).toEqual([
      ["user", "second follow-up"],
      ["assistant", "second answer"],
    ]);

    const legacy = [
      makeEvent("side-1", 1, { kind: "message", payload: { text: "legacy question" } }),
      settled(2, "turn-legacy", "legacy answer"),
    ];
    expect(sideChatRows(legacy).map((row) => [row.role, row.text])).toEqual([
      ["user", "legacy question"],
      ["assistant", "legacy answer"],
    ]);
  });

  it("builds a full-handoff fork draft with an independent parent edge and a bounded title", () => {
    expect(sideChatForkRequest({ title: "  追问 · Main  " })).toEqual({
      handoffMode: "full",
      title: "追问 · Main",
      detachParent: true,
      targetKind: "session",
    });
    expect(sideChatForkRequest({ title: "x".repeat(700) }).title).toHaveLength(500);
  });
});

describe("review tab: empty and unavailable states", () => {
  it("explains a conversation without a workspace instead of rendering blank", async () => {
    const { wrapper, calls } = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Main thread" }) }),
        "workspaces.list": () => ({ workspaces: [] }),
        "plugin.git.status": () => gitStatus(),
      },
    });
    await settle();
    expect(wrapper.find('[data-test="review-no-workspace"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("No workspace");
    expect(wrapper.find('[data-test="review-clean"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="review-loading"]').exists()).toBe(false);
    expect(calls("plugin.git.status")).toHaveLength(0);
  });

  it("explains an unanswered git plugin in both languages instead of claiming clean", async () => {
    const en = mountWith(ReviewTabBody, {
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => {
          throw Object.assign(new Error("unknown rpc"), { code: "unknown-rpc" });
        },
      },
    });
    await settle();
    expect(en.wrapper.find('[data-test="review-unavailable"]').exists()).toBe(true);
    expect(en.wrapper.text()).toContain("isn't available");
    expect(en.wrapper.find('[data-test="review-clean"]').exists()).toBe(false);
    expect(en.wrapper.find('[data-test="review-error"]').exists()).toBe(false);

    const zh = mountWith(ReviewTabBody, {
      locale: "zh-CN",
      handlers: {
        ...baseHandlers,
        "plugin.git.status": () => {
          throw Object.assign(new Error("unknown rpc"), { code: "unknown-rpc" });
        },
      },
    });
    await settle();
    expect(zh.wrapper.find('[data-test="review-unavailable"]').exists()).toBe(true);
    expect(zh.wrapper.text()).toContain("暂不支持");
    expect(zh.wrapper.find('[data-test="review-clean"]').exists()).toBe(false);
  });
});

describe("background tasks tab: no active conversation", () => {
  it("does not mix other conversations' work and cancels nothing when scope is empty", async () => {
    const { wrapper, store, calls } = mountWith(BackgroundTasksTabBody, {
      scope: null,
      handlers: pluginHandlers({ "plugin.collab.list": () => ({ envelopes: [] }), "plugin.scheduler.list": () => ({ jobs: [] }) }),
    });
    await store.listPlugins();
    const other = { instanceId: "i1", threadId: "t-other" };
    const pane = store.ensurePane(other);
    pane.thread = makeThread({ id: "t-other", title: "Another conversation" });
    store.data.activeTurns["i1:t-other"] = { scope: other, turnId: "turn-9", state: "running" };
    await settle();

    expect(wrapper.findAll('[data-test="tasks-row-turn"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="tasks-list"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="background-tasks-unavailable"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Select a conversation");
    expect(calls("plugin.collab.list")).toHaveLength(0);
    expect(calls("plugin.scheduler.list")).toHaveLength(0);
  });
});
