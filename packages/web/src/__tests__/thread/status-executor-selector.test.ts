import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadPane from "../../thread/ThreadPane.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, type FakeThreadClient } from "./helpers";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

type Settings = Record<string, unknown>;

function settled() {
  return flushPromises().then(() => nextTick());
}

function statusCommand(executor?: "official" | "instance") {
  return {
    name: "/status",
    aliases: ["health"],
    description: "Show the bound thread, queue, and runtime health",
    hasInput: false,
    ...(executor ? { executor } : {}),
  };
}

function seededStore(initial: Thread, handlers: Record<string, (input: unknown) => unknown> = {}) {
  let current = initial;
  const fake = fakeClient({
    "threads.get": () => ({ thread: current }),
    "plugin.commands.list": () => ({ commands: [statusCommand()] }),
    "workspaces.list": () => ({ workspaces: [] }),
    "remote.instances.list": () => ({ instances: [] }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  return {
    fake,
    store,
    get current() { return current; },
    setCurrent(thread: Thread) { current = thread; },
  };
}

function mountPane(store: ReturnType<typeof seededStore>["store"], threadId = "t1") {
  return mount(ThreadPane, {
    attachTo: document.body,
    props: { scope: { instanceId: "i1", threadId }, store, autoLoad: false, locale: "zh" },
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("session /status executor selector", () => {
  it("stays hidden when the command row has no executor evidence and no explicit preference", async () => {
    const thread = makeThread({ id: "t1", revision: 3, settings: { composer: { commandDefaults: { "/help": "default" } } } });
    const harness = seededStore(thread);
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand()];
    const wrapper = mountPane(harness.store);
    await settled();
    expect(wrapper.find('[data-test="status-executor-trigger"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("shows an explicit official preference's undo control even after the instance returns to official", async () => {
    const thread = makeThread({
      id: "t1",
      revision: 3,
      settings: { composer: { commandDefaults: { "/status": "default" } } },
    });
    const harness = seededStore(thread);
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand("official")];
    const wrapper = mountPane(harness.store);
    await settled();
    expect(wrapper.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("official");
    wrapper.unmount();
  });

  it("writes only the /status default key from the latest server settings", async () => {
    const seedSettings: Settings = {
      permissionMode: "plan",
      composer: {
        other: "keep",
        commandDefaults: { "/help": "default" },
      },
    };
    const paneThread = makeThread({ id: "t1", revision: 3, settings: seedSettings });
    const latestSettings: Settings = {
      permissionMode: "acceptEdits",
      composer: {
        other: "latest-keep",
        commandDefaults: { "/help": "default" },
      },
      freshSibling: true,
    };
    const latestThread = makeThread({ id: "t1", revision: 4, settings: latestSettings });
    const updates: Array<Record<string, unknown>> = [];
    const harness = seededStore(paneThread, {
      "plugin.commands.list": () => ({ commands: [statusCommand("instance")] }),
      "threads.get": () => ({ thread: latestThread }),
      "threads.update": (input) => {
        updates.push(input as Record<string, unknown>);
        const body = input as { settings?: Settings };
        return { thread: { ...latestThread, revision: 5, settings: body.settings } };
      },
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = paneThread;
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const wrapper = mountPane(harness.store);
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    await wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await settled();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 4,
      settings: {
        permissionMode: "acceptEdits",
        freshSibling: true,
        composer: {
          other: "latest-keep",
          commandDefaults: { "/help": "default", "/status": "default" },
        },
      },
    });
    expect(wrapper.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("official");
    wrapper.unmount();
  });

  it("keeps the confirmed choice during the write and says a conflict was not saved, without replaying", async () => {
    const seedSettings: Settings = { composer: { commandDefaults: { "/help": "default" } } };
    const paneThread = makeThread({ id: "t1", revision: 3, settings: seedSettings });
    let failFirst = true;
    let updates = 0;
    const harness = seededStore(paneThread, {
      "threads.update": () => {
        updates += 1;
        if (failFirst) {
          failFirst = false;
          throw Object.assign(new Error("revision-conflict: expected revision 3, found 4"), { code: "revision-conflict" });
        }
        return { thread: { ...paneThread, revision: 5 } };
      },
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = paneThread;
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const wrapper = mountPane(harness.store);
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    const write = wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("instance");
    await write;
    await settled();
    expect(updates).toBe(1);
    expect(wrapper.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("instance");
    expect(wrapper.get('[data-test="status-executor-error"]').text()).toContain("未保存");
    wrapper.unmount();
  });

  it("does not carry one conversation's choice into another mounted conversation", async () => {
    const threadA = makeThread({ id: "t1", revision: 3, settings: { composer: { commandDefaults: { "/status": "default" } } } });
    const threadB = makeThread({ id: "t2", revision: 2, settings: {} });
    const harness = seededStore(threadA);
    for (const [scope, thread] of [
      [{ instanceId: "i1", threadId: "t1" }, threadA],
      [{ instanceId: "i1", threadId: "t2" }, threadB],
    ] as const) {
      harness.store.ensurePane(scope);
      harness.store.pane(scope)!.thread = thread;
    }
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const a = mountPane(harness.store, "t1");
    const b = mountPane(harness.store, "t2");
    await settled();
    expect(a.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("official");
    expect(b.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("instance");
    a.unmount();
    b.unmount();
  });

  it("stays hidden for an unrecognized explicit value, which is not a preference", async () => {
    const thread = makeThread({ id: "t1", revision: 3, settings: { composer: { commandDefaults: { "/status": "official" } } } });
    const harness = seededStore(thread);
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand()];
    const wrapper = mountPane(harness.store);
    await settled();
    expect(wrapper.find('[data-test="status-executor-trigger"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("does not mutate the other conversation when choosing in one pane", async () => {
    const threadA = makeThread({ id: "t1", revision: 3, settings: {} });
    const threadB = makeThread({ id: "t2", revision: 2, settings: {} });
    const updates: Array<Record<string, unknown>> = [];
    const harness = seededStore(threadA, {
      "threads.get": (input) => {
        const threadId = (input as { threadId?: string }).threadId;
        return { thread: threadId === "t2" ? threadB : threadA };
      },
      "threads.update": (input) => {
        updates.push(input as Record<string, unknown>);
        const body = input as { threadId?: string; settings?: Settings; expectedRevision?: number };
        const base = body.threadId === "t2" ? threadB : threadA;
        return { thread: { ...base, revision: (body.expectedRevision ?? base.revision) + 1, settings: body.settings } };
      },
    });
    for (const [scope, thread] of [
      [{ instanceId: "i1", threadId: "t1" }, threadA],
      [{ instanceId: "i1", threadId: "t2" }, threadB],
    ] as const) {
      harness.store.ensurePane(scope);
      harness.store.pane(scope)!.thread = thread;
    }
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const a = mountPane(harness.store, "t1");
    const b = mountPane(harness.store, "t2");
    await settled();
    const panes = [a, b];
    const triggerA = panes[0].findAll('[data-test="status-executor-trigger"]')[0]!;
    await triggerA.trigger("click");
    await settled();
    await a.get('[data-test="status-executor-option-official"]').trigger("click");
    await settled();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ threadId: "t1", expectedRevision: 3 });
    expect(harness.store.pane({ instanceId: "i1", threadId: "t2" })!.thread?.settings).toEqual({});
    a.unmount();
    b.unmount();
  });

  it("undoes the official pin by deleting only the /status key", async () => {
    const thread = makeThread({
      id: "t1",
      revision: 3,
      settings: {
        composer: {
          other: "keep",
          commandDefaults: { "/status": "default", "/help": "default" },
        },
        permissionMode: "plan",
      },
    });
    const updates: Array<Record<string, unknown>> = [];
    const harness = seededStore(thread, {
      "threads.get": () => ({ thread }),
      "threads.update": (input) => {
        updates.push(input as Record<string, unknown>);
        const body = input as { settings?: Settings };
        return { thread: { ...thread, revision: 4, settings: body.settings } };
      },
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand()];
    const wrapper = mountPane(harness.store);
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    await wrapper.get('[data-test="status-executor-option-instance"]').trigger("click");
    await settled();
    expect(updates).toEqual([
      expect.objectContaining({
        expectedRevision: 3,
        settings: {
          permissionMode: "plan",
          composer: { other: "keep", commandDefaults: { "/help": "default" } },
        },
      }),
    ]);
    expect(wrapper.find('[data-test="status-executor-trigger"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("clears a previous conversation's executor error when the pane scope changes", async () => {
    const threadA = makeThread({ id: "t1", revision: 3, settings: {} });
    const threadB = makeThread({ id: "t2", revision: 2, settings: {} });
    const harness = seededStore(threadA, {
      "threads.update": () => { throw new Error("revision-conflict: expected revision 3, found 4"); },
    });
    for (const [scope, thread] of [
      [{ instanceId: "i1", threadId: "t1" }, threadA],
      [{ instanceId: "i1", threadId: "t2" }, threadB],
    ] as const) {
      harness.store.ensurePane(scope);
      harness.store.pane(scope)!.thread = thread;
    }
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const wrapper = mountPane(harness.store, "t1");
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    await wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await settled();
    expect(wrapper.find('[data-test="status-executor-error"]').exists()).toBe(true);
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await settled();
    expect(wrapper.find('[data-test="status-executor-error"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("adapter sanity", () => {
    expect(adapterFor("session").kind).toBe("session");
  });
});
