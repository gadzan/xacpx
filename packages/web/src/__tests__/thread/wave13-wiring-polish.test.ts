import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import PermissionSelector from "../../components/PermissionSelector.vue";
import { createThreadEngine, scopeKey } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import {
  deferred,
  fakeClient,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

const wrappers: VueWrapper[] = [];

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

function mountTracked(component: Parameters<typeof mount>[0], options: Parameters<typeof mount>[1]) {
  const wrapper = mount(component, options);
  wrappers.push(wrapper);
  return wrapper;
}

function shellClient() {
  return fakeClient({
    "remote.instances.list": () => ({
      instances: [
        makeRuntimeStatus("i1", { name: "Gadzan-LEGION" }),
        makeRuntimeStatus("i2", { name: "Office-Runner" }),
      ],
    }),
    "threads.list": (input) => ({
      items: (input as { instanceId?: string }).instanceId === "i1"
        ? [makeThread({ id: "t1", title: "Ship" }), makeThread({ id: "t2", title: "Review" })]
        : [makeThread({ id: "r1", title: "Remote" })],
    }),
    "threads.get": (input) => {
      const threadId = (input as { threadId: string }).threadId;
      return { thread: makeThread({ id: threadId, title: threadId }) };
    },
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "turns.queue.list": () => ({ items: [] }),
    "interactions.list": () => ({ interactions: [] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
  });
}

function shellAtMobile() {
  window.innerWidth = 800;
  const fake = shellClient();
  const store = createThreadEngine(fake.client);
  const first = { instanceId: "i1", threadId: "t1" };
  const second = { instanceId: "i1", threadId: "t2" };
  store.ensurePane(first).thread = makeThread({ id: "t1", title: "Ship" });
  store.ensurePane(second).thread = makeThread({ id: "t2", title: "Review" });
  return { fake, store, first, second };
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  window.innerWidth = 1280;
  localStorage.clear();
});

describe("Wave 13 shell wiring", () => {
  it("mobile bar and pager carry the real pending/running state of each pane", async () => {
    const { store, first, second } = shellAtMobile();
    store.data.activeTurns[scopeKey(first)] = {
      scope: first,
      turnId: "turn-t1",
      state: "running",
    };
    store.data.activeTurns[scopeKey(second)] = {
      scope: second,
      turnId: "turn-t2",
      state: "running",
    };

    const wrapper = mountTracked(WorkbenchShell, {
      props: { store, initialPanes: [first, second], autoLoad: false, locale: "zh" },
    });
    await settle();

    // An interaction arrives live; the surrounding list loads must not mask it.
    store.data.interactionsByInstance["i1"] = [
      makeInteraction("t1", { id: "question-1", instanceId: "i1", status: "open" }),
    ];
    await settle();

    const bar = wrapper.get('[data-test="mobile-session-bar"]');
    expect(bar.classes()).toContain("is-pending");
    expect(bar.classes()).not.toContain("is-running");
    expect(bar.get('[data-test="mobile-session-activity"]').attributes("aria-label")).toBe("等待确认");

    const dots = wrapper.findAll('[data-test="mobile-pane-dot"]');
    expect(dots).toHaveLength(2);
    expect(dots[0]?.attributes("data-state")).toBe("pending");
    expect(dots[1]?.attributes("data-state")).toBe("running");

    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    await settle();

    expect(wrapper.get('[data-test="mobile-session-bar"]').classes()).toContain("is-running");
    expect(wrapper.get('[data-test="mobile-session-activity"]').attributes("aria-label")).toBe("正在运行");
  });

  it("the connection strip retries by resyncing the live session, never by reloading the page", async () => {
    const { fake, store, first } = shellAtMobile();
    const wrapper = mountTracked(WorkbenchShell, {
      props: { store, initialPanes: [first], autoLoad: false, locale: "zh" },
    });
    await settle();

    fake.connection("reconnecting");
    await settle();
    const strip = wrapper.get('[data-test="mobile-connection-strip"]');
    expect(strip.classes()).toContain("is-reconnecting");
    expect(strip.get('[data-test="mobile-connection-retry"]').text()).toContain("重试");

    const resync = vi.spyOn(store, "resync");
    await strip.get('[data-test="mobile-connection-retry"]').trigger("click");
    await settle();
    expect(resync).toHaveBeenCalledTimes(1);
  });

  it("the permission trigger names an inherited default honestly instead of claiming full access", async () => {
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "default", inherited: true, locale: "zh" },
    });
    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-permission-mode")).toBe("default");
    expect(trigger.attributes("data-inherited")).toBe("true");
    expect(trigger.attributes("aria-label")).toContain("跟随本机策略");
    expect(trigger.attributes("title")).toContain("跟随本机策略");

    await trigger.trigger("click");
    const options = wrapper.findAll('[data-test="permission-option"]');
    expect(options).toHaveLength(4);
    const defaultOption = options[0]!;
    expect(defaultOption.text()).toContain("默认权限（跟随本机策略）");
    expect(defaultOption.text()).not.toContain("完全访问");

    await options[1]!.trigger("click");
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["acceptEdits"]);
  });

  it("ThreadPane resolves the real default, then persists a chosen tier", async () => {
    const fake = fakeClient({
      "threads.update": (input) => {
        const settings = (input as { settings?: Record<string, unknown> }).settings ?? {};
        return { thread: makeThread({ id: "t1", settings, revision: 2 }) };
      },
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope).thread = makeThread({ id: "t1", settings: {} });
    const wrapper = mountTracked(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, locale: "zh", autoLoad: false },
    });
    await settle();

    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-permission-mode")).toBe("default");
    expect(trigger.attributes("data-inherited")).toBe("true");
    expect(trigger.attributes("aria-label")).toContain("跟随本机策略");

    await trigger.trigger("click");
    const plan = wrapper.get('[data-test="permission-option"][data-permission-mode="plan"]');
    await plan.trigger("click");
    await settle();

    const update = fake.calls.find((call) => call.name === "threads.update");
    expect((update?.input as { settings?: Record<string, unknown> }).settings?.permissionMode).toBe("plan");
    expect(wrapper.get('[data-test="composer-permission-trigger"]').attributes("data-permission-mode")).toBe("plan");
    expect(wrapper.get('[data-test="composer-permission-trigger"]').attributes("data-inherited")).toBeUndefined();
  });

  it("ThreadPane reads a permission stored on an older policy snapshot", async () => {
    const store = createThreadEngine(fakeClient({}).client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const thread = makeThread({ id: "t1", settings: {} });
    thread.policy = {
      routing: "lead",
      collaboration: "roundtable",
      memory: "on",
      isolation: "shared",
      settings: { permissionMode: "acceptEdits" },
    } as unknown as Thread["policy"];
    store.ensurePane(scope).thread = thread;

    const wrapper = mountTracked(ThreadPane, {
      props: { scope, store, locale: "en", autoLoad: false },
    });
    await settle();

    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-permission-mode")).toBe("acceptEdits");
    expect(trigger.attributes("data-inherited")).toBeUndefined();
    expect(trigger.attributes("aria-label")).toContain("Accept edits");
  });

  it.each(["submit", "decline"] as const)(
    "a late %s failure for a replaced interaction does not surface in the composer",
    async (action) => {
      const gate = deferred<{ interaction: ReturnType<typeof makeInteraction> }>();
      const fake = fakeClient({ "interactions.respond": () => gate.promise });
      const store = createThreadEngine(fake.client);
      const scope = { instanceId: "i1", threadId: "t1" };
      const pane = store.ensurePane(scope);
      pane.thread = makeThread({ id: "t1" });
      const first = makeInteraction("t1", { id: "question-old", instanceId: "i1", status: "open", prompt: "Old?" });
      const second = makeInteraction("t1", { id: "question-new", instanceId: "i1", status: "open", prompt: "New?" });
      pane.interactions = [first, second];

      const wrapper = mountTracked(ThreadPane, {
        attachTo: document.body,
        props: { scope, store, locale: "en", autoLoad: false },
      });
      await settle();
      expect(wrapper.get('[data-test="thread-interaction"]').attributes("data-kind")).toBe("question");

      if (action === "submit") {
        await wrapper.get('[data-test="thread-question-answer"]').setValue("first answer");
        await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
      } else {
        await wrapper.get('[data-test="thread-question-decline"]').trigger("click");
      }
      await nextTick();
      expect(fake.calls.some((call) => call.name === "interactions.respond")).toBe(true);

      // The old question is settled or replaced while its RPC is still in flight.
      pane.interactions = [second];
      await settle();
      gate.reject(new Error("late failure"));
      await settle();

      expect(wrapper.find('[data-test="thread-pane-error"]').exists()).toBe(false);
      expect(wrapper.get('[data-test="thread-interaction"]').attributes("data-kind")).toBe("question");
    },
  );

  it("a failure for the interaction still on screen stays visible", async () => {
    const gate = deferred<{ interaction: ReturnType<typeof makeInteraction> }>();
    const fake = fakeClient({ "interactions.respond": () => gate.promise });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1" });
    pane.interactions = [
      makeInteraction("t1", { id: "question-current", instanceId: "i1", status: "open", prompt: "Now?" }),
    ];

    const wrapper = mountTracked(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, locale: "en", autoLoad: false },
    });
    await settle();
    await wrapper.get('[data-test="thread-question-answer"]').setValue("answer");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await nextTick();

    gate.reject(new Error("respond failed"));
    await settle();

    expect(wrapper.get('[data-test="thread-pane-error"]').text()).toContain("respond failed");
    expect(wrapper.get('[data-test="thread-interaction-error"]').attributes("title")).toContain("respond failed");
  });
});
