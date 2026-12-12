import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadPane from "../../thread/ThreadPane.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, deferred, type FakeThreadClient } from "./helpers";
import { ThreadRpcError } from "../../thread/client";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

type Settings = Record<string, unknown>;

function settled() {
  return flushPromises().then(() => nextTick());
}

function statusCommand(executor?: string, name = "/status") {
  return {
    name,
    aliases: ["health"],
    description: "Show the bound thread, queue, and runtime health",
    hasInput: false,
    ...(executor !== undefined ? { executor: executor as "official" | "instance" } : {}),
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
          throw new ThreadRpcError("revision-conflict", 409, "expected revision 3, found 4");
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
    harness.store.data.commands["i1"] = [statusCommand("official")];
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

  it("stays hidden on an executor-less catalog even with a leftover default, and strips an invalid executor value", async () => {
    const thread = makeThread({
      id: "t1",
      revision: 3,
      settings: { composer: { commandDefaults: { "/status": "default" } } },
    });
    const harness = seededStore(thread, {
      "plugin.commands.list": () => ({ commands: [statusCommand("bogus")] }),
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand("bogus")];
    const wrapper = mountPane(harness.store);
    await settled();
    expect(wrapper.find('[data-test="status-executor-trigger"]').exists()).toBe(false);
    const loaded = await harness.store.loadCommands("i2");
    expect(loaded[0]).not.toHaveProperty("executor");
    wrapper.unmount();
  });

  it("does not show the choice when the instance is already official and there is no explicit preference", async () => {
    const thread = makeThread({ id: "t1", revision: 2, settings: {} });
    const harness = seededStore(thread);
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand("official")];
    const wrapper = mountPane(harness.store);
    await settled();
    expect(wrapper.find('[data-test="status-executor-trigger"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("matches a status row whose catalog name has surrounding whitespace and different case", async () => {
    const threadA = makeThread({ id: "t1", revision: 3, settings: {} });
    const threadB = makeThread({ id: "t2", revision: 2, settings: {} });
    const harness = seededStore(threadA);
    for (const [scope, thread] of [
      [{ instanceId: "i1", threadId: "t1" }, threadA],
      [{ instanceId: "i1", threadId: "t2" }, threadB],
    ] as const) {
      harness.store.ensurePane(scope);
      harness.store.pane(scope)!.thread = thread;
    }
    harness.store.data.commands["i1"] = [statusCommand("instance", "  /STATUS  ")];
    const a = mountPane(harness.store, "t1");
    const b = mountPane(harness.store, "t2");
    await settled();
    expect(a.find('[data-test="status-executor-trigger"]').exists()).toBe(true);
    expect(b.find('[data-test="status-executor-trigger"]').exists()).toBe(true);
    a.unmount();
    b.unmount();
  });

  it("re-reads the authoritative thread after a typed conflict and does not replay the write", async () => {
    const seed = makeThread({ id: "t1", revision: 3, settings: { composer: { commandDefaults: { "/help": "default" } } } });
    const changedElsewhere = makeThread({
      id: "t1",
      revision: 4,
      settings: { permissionMode: "plan", composer: { commandDefaults: { "/help": "default" } } },
    });
    let gets = 0;
    let updates = 0;
    const harness = seededStore(seed, {
      "threads.get": () => {
        gets += 1;
        return { thread: changedElsewhere };
      },
      "threads.update": () => {
        updates += 1;
        throw new ThreadRpcError("revision-conflict", 409, "expected revision 3, found 4");
      },
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = seed;
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const wrapper = mountPane(harness.store);
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    await wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await settled();
    expect(gets).toBeGreaterThanOrEqual(2);
    expect(updates).toBe(1);
    expect(harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread?.revision).toBe(4);
    expect(wrapper.get('[data-test="status-executor-error"]').text()).toContain("未保存");
    expect(wrapper.get('[data-test="status-executor-trigger"]').attributes("data-status-executor")).toBe("instance");
    wrapper.unmount();
  });

  it("never sends threads.update when the pane leaves scope while the first authority read is pending", async () => {
    const threadA = makeThread({ id: "t1", revision: 3, settings: {} });
    const threadB = makeThread({ id: "t2", revision: 2, settings: {} });
    const gate = deferred<{ thread: Thread }>();
    let updates = 0;
    const harness = seededStore(threadA, {
      "threads.get": (input) => {
        const threadId = (input as { threadId?: string }).threadId;
        if (threadId === "t1") return gate.promise;
        return { thread: threadB };
      },
      "threads.update": () => {
        updates += 1;
        return { thread: threadA };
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
    const wrapper = mountPane(harness.store, "t1");
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    const write = wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await flushPromises();
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await settled();
    gate.resolve({ thread: threadA });
    await write;
    await settled();
    expect(updates).toBe(0);
    expect(wrapper.find('[data-test="status-executor-error"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps the busy trigger focusable with aria-busy/aria-disabled and bars re-activation until the write settles", async () => {
    const thread = makeThread({ id: "t1", revision: 3, settings: {} });
    const gate = deferred<{ thread: Thread }>();
    let updates = 0;
    const harness = seededStore(thread, {
      "threads.update": () => {
        updates += 1;
        return gate.promise;
      },
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const wrapper = mountPane(harness.store);
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    const write = wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await flushPromises();
    const busyTrigger = wrapper.get('[data-test="status-executor-trigger"]');
    expect(busyTrigger.attributes("disabled")).toBeUndefined();
    expect(busyTrigger.attributes("aria-busy")).toBe("true");
    expect(busyTrigger.attributes("aria-disabled")).toBe("true");
    await busyTrigger.trigger("click");
    await settled();
    expect(wrapper.find('[data-test="status-executor-menu"]').exists()).toBe(false);
    expect(updates).toBe(1);
    gate.resolve({ thread: { ...thread, revision: 4, settings: { composer: { commandDefaults: { "/status": "default" } } } } });
    await write;
    await settled();
    const settledTrigger = wrapper.get('[data-test="status-executor-trigger"]');
    expect(settledTrigger.attributes("aria-busy")).toBeUndefined();
    expect(settledTrigger.attributes("aria-disabled")).toBeUndefined();
    expect(settledTrigger.attributes("data-status-executor")).toBe("official");
    wrapper.unmount();
  });

  it("does not leak one pane's busy trigger into the other pane", async () => {
    const threadA = makeThread({ id: "t1", revision: 3, settings: {} });
    const threadB = makeThread({ id: "t2", revision: 2, settings: {} });
    const gate = deferred<{ thread: Thread }>();
    const harness = seededStore(threadA, {
      "threads.get": (input) => {
        const threadId = (input as { threadId?: string }).threadId;
        return { thread: threadId === "t2" ? threadB : threadA };
      },
      "threads.update": () => gate.promise,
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
    await a.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    const write = a.get('[data-test="status-executor-option-official"]').trigger("click");
    await flushPromises();
    expect(a.get('[data-test="status-executor-trigger"]').attributes("aria-busy")).toBe("true");
    const otherTrigger = b.get('[data-test="status-executor-trigger"]');
    expect(otherTrigger.attributes("aria-busy")).toBeUndefined();
    expect(otherTrigger.attributes("aria-disabled")).toBeUndefined();
    await otherTrigger.trigger("click");
    await settled();
    expect(b.find('[data-test="status-executor-menu"]').exists()).toBe(true);
    gate.resolve({ thread: { ...threadA, revision: 4 } });
    await write;
    await settled();
    a.unmount();
    b.unmount();
  });

  it("never sends threads.update when the pane unmounts while the first authority read is pending", async () => {
    const thread = makeThread({ id: "t1", revision: 3, settings: {} });
    const gate = deferred<{ thread: Thread }>();
    let updates = 0;
    const harness = seededStore(thread, {
      "threads.get": () => gate.promise,
      "threads.update": () => {
        updates += 1;
        return { thread };
      },
    });
    harness.store.ensurePane({ instanceId: "i1", threadId: "t1" });
    harness.store.pane({ instanceId: "i1", threadId: "t1" })!.thread = thread;
    harness.store.data.commands["i1"] = [statusCommand("instance")];
    const wrapper = mountPane(harness.store, "t1");
    await settled();
    await wrapper.get('[data-test="status-executor-trigger"]').trigger("click");
    await settled();
    const write = wrapper.get('[data-test="status-executor-option-official"]').trigger("click");
    await flushPromises();
    wrapper.unmount();
    gate.resolve({ thread });
    await write;
    await settled();
    expect(updates).toBe(0);
  });

  it("adapter sanity", () => {
    expect(adapterFor("session").kind).toBe("session");
  });
});
