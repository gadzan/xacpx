import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import PluginSlot from "../../thread/PluginSlot.vue";
import EmptySessionState from "../../components/EmptySessionState.vue";
import ToastHost from "../../components/ToastHost.vue";
import { createThreadEngine, RECENT_THREADS_KEY } from "../../thread/store";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest } from "../../thread/plugin-ui";
import { backInFlight, modalLayers, navigateBack } from "../../lib/mobile-back";
import {
  deferred,
  fakeClient,
  makeEvent,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

function shellFake() {
  return fakeClient({
    "remote.instances.list": () => ({
      instances: [
        makeRuntimeStatus("i1", { name: "Gadzan-LEGION" }),
        makeRuntimeStatus("i2", { name: "Office-Runner" }),
      ],
    }),
    "threads.list": (input) => ({
      items: (input as { instanceId?: string }).instanceId === "i1"
        ? [makeThread({ id: "t1", title: "Ship" }), makeThread({ id: "t2", title: "Review", kind: "group" })]
        : [makeThread({ id: "r1", title: "Remote" })],
    }),
    "threads.get": (input) => {
      const threadId = (input as { threadId?: string }).threadId ?? "thread";
      return { thread: makeThread({ id: threadId, title: threadId === "deep-9" ? "Deep dive" : threadId }) };
    },
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "plugin.terminal.sessions": () => { throw new Error("unknown-rpc"); },
  });
}

async function routerAt(path: string) {
  const router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/__rescue", component: { template: "<div />" } },
      { path: "/__rescue/:pathMatch(.*)*", component: { template: "<div />" } },
    ],
  });
  await router.push(path);
  await router.isReady();
  return router;
}

function backTag(): { layer: string; id: string; depth: number } | null {
  const tag = (window.history.state as { xacpx?: unknown } | null)?.xacpx;
  return tag && typeof tag === "object" && "layer" in tag
    ? tag as { layer: string; id: string; depth: number }
    : null;
}

async function clickMobileAction(wrapper: VueWrapper, testId: string): Promise<void> {
  await wrapper.get('[data-test="mobile-more"]').trigger("click");
  await nextTick();
  await flushPromises();
  const action = document.querySelector(`[data-test="${testId}"]`) as HTMLElement | null;
  if (!action) throw new Error(`missing mobile action ${testId}`);
  action.click();
  await nextTick();
  await flushPromises();
}

async function systemBack(): Promise<void> {
  const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
  window.history.back();
  await popped;
  await flushPromises();
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  localStorage.clear();
  modalLayers.value = [];
  window.innerWidth = 1280;
});

afterEach(() => {
  localStorage.clear();
  modalLayers.value = [];
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
});

describe("Wave 1B home, toasts and mobile navigation", () => {
  it("F3: shows live overview numbers, persisted recent threads and all create entries", async () => {
    localStorage.setItem(RECENT_THREADS_KEY, JSON.stringify([{
      instanceId: "i1", threadId: "t1", title: "Ship", kind: "session", openedAt: 1,
    }]));
    const fake = fakeClient({
      "remote.instances.list": () => ({
        instances: [
          makeRuntimeStatus("i1", { name: "Gadzan-LEGION" }),
          makeRuntimeStatus("i2", { name: "Office-Runner", online: false }),
        ],
      }),
      "threads.list": () => ({
        items: [makeThread({ id: "t1", title: "Ship" }), makeThread({ id: "t2", title: "Old", status: "archived" })],
      }),
      "workspaces.list": () => ({
        workspaces: [makeWorkspace("w1"), { ...makeWorkspace("w2"), name: "docs" }],
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(EmptySessionState, { props: { store } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="empty-stat-online"]').text()).toContain("1");
    expect(wrapper.get('[data-test="empty-stat-online"]').text()).toContain("2");
    expect(wrapper.get('[data-test="empty-stat-sessions"]').text()).toContain("1");
    expect(wrapper.get('[data-test="empty-stat-workspaces"]').text()).toContain("2");
    expect(wrapper.get('[data-test="recent-thread"]').text()).toContain("Ship");
    expect(wrapper.get('[data-test="recent-thread-instance"]').text()).toBe("Gadzan-LEGION");

    await wrapper.get('[data-test="recent-thread"]').trigger("click");
    expect(wrapper.emitted("select-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "t1" });

    await wrapper.get('[data-test="empty-create-session"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)).toEqual(["session", "i1"]);
    await wrapper.get('[data-test="empty-create-bot"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)).toEqual(["direct", "i1"]);
    await wrapper.get('[data-test="empty-create-group"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)).toEqual(["group", "i1"]);
  });

  it("F3: remembers recently opened threads across store instances", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.rememberRecentThread(
      { instanceId: "i1", threadId: "t1" },
      makeThread({ id: "t1", title: "Ship", executionDriver: "codex" }),
    );
    const revived = createThreadEngine(fakeClient({}).client);
    expect(revived.data.recentThreads[0]).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      title: "Ship",
      kind: "session",
      driver: "codex",
    });
  });

  it("F3: drops a slow deep-link response after the account switched", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/?instance=i1&thread=a1#trace");
    const slow = deferred<{ thread: ReturnType<typeof makeThread> }>();
    const fake = fakeClient({
      "remote.instances.list": () => ({
        instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })],
      }),
      "threads.list": () => ({ items: [] }),
      "threads.get": () => slow.promise,
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    localStorage.setItem(RECENT_THREADS_KEY, JSON.stringify([{
      instanceId: "i1", threadId: "a1", title: "A local account", kind: "session", openedAt: 1,
    }]));
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();

    // B signs in while A's deep-link fetch is still in flight.
    store.setRecentNamespace("relay:B");
    store.rememberRecentThread(
      { instanceId: "i1", threadId: "a1" },
      makeThread({ id: "a1", title: "B keeps this", kind: "group" }),
    );
    slow.resolve({ thread: makeThread({ id: "a1", title: "A secret", kind: "session" }) });
    await flushPromises();
    await nextTick();
    await flushPromises();

    expect(store.data.recentThreads[0]).toMatchObject({ threadId: "a1", title: "B keeps this", kind: "group" });
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(window.location.hash).toBe("#trace");
  });

  it("F3: refreshes the stored recent title when the thread loads", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Real title", executionDriver: "codex" }) }),
    });
    const store = createThreadEngine(fake.client);
    store.rememberRecentThread({ instanceId: "i1", threadId: "t1" });
    expect(store.data.recentThreads[0]?.title).toBe("t1");

    await store.loadThread({ instanceId: "i1", threadId: "t1" });
    expect(store.data.recentThreads[0]).toMatchObject({ title: "Real title", driver: "codex" });
  });

  it("F1A: the mobile home is the conversation list itself, not an empty landing", async () => {
    window.innerWidth = 800;
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();
    await flushPromises();

    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="thread-row-t1"]').exists()).toBe(true);
    });
    const host = wrapper.get('[data-test="workbench-sidebar-host"]');
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).toContain("is-mobile-home");
    expect(host.classes()).toContain("is-home");
    expect(host.classes()).toContain("is-open");
    expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(false);
    expect(wrapper.find('[data-plugin-slot="home.empty"]').exists()).toBe(false);
    // The floating home bar keeps brand, connection and the `+` button.
    expect(wrapper.get('[data-test="mobile-home-brand"]').text()).toContain("xacpx");
    expect(wrapper.find('[data-test="mobile-back"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="workbench-new"]').classes()).toContain("mobile-new-fab");
    expect(wrapper.find('[data-test="workbench-sidebar-backdrop"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).not.toContain("is-mobile-home");
    expect(wrapper.find('[data-test="mobile-back"]').exists()).toBe(true);
  });

  it("F1A: slow first pages keep the list shell without flashing an empty home", async () => {
    window.innerWidth = 800;
    let releaseKinds!: () => void;
    const kindsGate = new Promise<void>((resolve) => { releaseKinds = resolve; });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": async () => {
        await kindsGate;
        return { items: [] };
      },
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();

    // Discovery already answered; kind pages are still in flight. The real list
    // shell stays up and no empty surface claims the account has no chats.
    expect(wrapper.find('[data-test="thread-sidebar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).toContain("is-mobile-home");

    releaseKinds();
    await flushPromises();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(true);
    });
  });

  it("F1A: rejected first pages keep list + retry, not a false empty home", async () => {
    window.innerWidth = 800;
    let rejectKinds = true;
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": () => rejectKinds
        ? Promise.reject(new Error("threads unavailable"))
        : Promise.resolve({ items: [] }),
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });

    await vi.waitFor(() => {
      expect(wrapper.find('.thread-sidebar-error').exists()).toBe(true);
    }, { timeout: 5000 });
    expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-sidebar"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).toContain("is-mobile-home");

    // Retry remains reachable; on success an actually empty list shows home.empty.
    rejectKinds = false;
    const sidebar = wrapper.findComponent({ ref: "sidebarRef" });
    await (sidebar.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(true);
    });
  });

  it("F1A: a confirmed empty home stays put while a refresh is pending", async () => {
    window.innerWidth = 800;
    let releaseKinds!: () => void;
    const kindsGate = new Promise<void>((resolve) => { releaseKinds = resolve; });
    let kindCalls = 0;
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": async () => {
        kindCalls += 1;
        if (kindCalls > 4) await kindsGate;
        return { items: [] };
      },
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(true);
    });

    const sidebar = wrapper.findComponent({ ref: "sidebarRef" });
    const refreshing = (sidebar.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await vi.waitFor(() => {
      expect(kindCalls).toBeGreaterThan(4);
    });

    // The second first-page fetch is in flight, but the already confirmed empty
    // account keeps home.empty instead of flashing the list shell.
    expect(store.threadListStatus("i1", "session")).toBe("success");
    expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).not.toContain("is-mobile-home");

    releaseKinds();
    await refreshing;
    await flushPromises();
    expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(true);
  });

  it("F1A: a plugin home.empty override still owns the mobile home", async () => {
    window.innerWidth = 800;
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();
    await flushPromises();
    await vi.waitFor(() => {
      expect(fake.calls.filter((call) => call.name === "plugins.list").length).toBeGreaterThan(0);
    });
    await flushPromises();

    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    (host as unknown as {
      loadModule: (url: string) => Promise<{ activate?: (ui: import("../../thread/plugin-ui").WorkbenchUI) => void | Promise<void> }>;
    }).loadModule = async () => ({
      activate(ui) {
        ui.override("home.empty", (element) => {
          element.dataset.test = "plugin-home";
          element.textContent = "Plugin home";
        });
      },
    });
    const manifest: WebPluginManifest = {
      id: "plugin-home",
      name: "Plugin home",
      version: "1.0.0",
      enabled: true,
      revision: 1,
      webRevision: 1,
      webAssetUrl: "/api/plugins/plugin-home/web/asset.js",
      rpcs: [],
    };
    await host.sync([manifest]);
    await flushPromises();

    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="plugin-home"]').exists()).toBe(true);
    });
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).not.toContain("is-mobile-home");
    expect(wrapper.get('[data-test="workbench-sidebar-host"]').classes()).not.toContain("is-home");
  });

  it("F1A: an account with no conversations still gets the home.empty surface", async () => {
    window.innerWidth = 800;
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": () => ({ items: [] }),
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();
    await flushPromises();

    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="empty-session-state"]').exists()).toBe(true);
    });
    expect(wrapper.get('[data-test="workbench-shell"]').classes()).not.toContain("is-mobile-home");
    expect(wrapper.find('[data-test="workbench-new"]').exists()).toBe(true);
  });

  it("F1A: the floating conversation bar carries the real agent glyph and glass controls", async () => {
    window.innerWidth = 800;
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": () => ({
        items: [makeThread({ id: "t1", title: "Ship", executionDriver: "codex" })],
      }),
      "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Ship", executionDriver: "codex" }) }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
      "interactions.list": () => ({ interactions: [] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", title: "Ship", executionDriver: "codex" });
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [scope], autoLoad: false },
    });
    await flushPromises();
    await flushPromises();

    const bar = wrapper.get('[data-test="mobile-session-bar"]');
    expect(bar.classes()).not.toContain("is-home");
    expect(bar.find('[data-test="mobile-back"]').classes()).toContain("glass-control");
    expect(bar.find('[data-test="mobile-session-title"]').classes()).toContain("glass-control");
    expect(bar.find('[data-test="mobile-more"]').classes()).toContain("glass-control");
    expect(bar.find('[data-test="agent-icon"]').attributes("data-driver")).toBe("codex");
    expect(bar.get('[data-test="mobile-session-title"]').text()).toContain("Ship");
    expect(bar.get('[data-test="mobile-session-title"]').text()).toContain("Gadzan-LEGION");
    wrapper.unmount();
  });

  it("F3: exposes home.empty and home.cards plugin regions", async () => {
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-plugin-slot="home.empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-plugin-slot="home.cards"]').exists()).toBe(true);
  });

  it("F3: isolates recent threads by account namespace", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    store.rememberRecentThread({ instanceId: "i1", threadId: "a1" }, makeThread({ id: "a1", title: "Alice only" }));

    store.setRecentNamespace("relay:bob");
    expect(store.data.recentThreads).toEqual([]);
    store.rememberRecentThread({ instanceId: "i1", threadId: "b1" }, makeThread({ id: "b1", title: "Bob only" }));

    store.setRecentNamespace("relay:alice");
    expect(store.data.recentThreads.map((entry) => entry.threadId)).toEqual(["a1"]);
    store.setRecentNamespace(null);
    expect(store.data.recentThreads).toEqual([]);
    store.rememberRecentThread({ instanceId: "i1", threadId: "a2" });
    expect(store.data.recentThreads).toEqual([]);
  });

  it("F41: merges business, interaction and plugin toasts with direct jumps", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.rememberRecentThread({ instanceId: "i2", threadId: "t2" }, makeThread({ id: "t2", title: "Review" }));
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    });
    onTestFinished(() => host.dispose());
    const runPlugin = vi.fn();
    host.toast("Plugin ready", { action: { label: "Details", run: runPlugin } });
    const wrapper = mount(ToastHost, {
      props: {
        store,
        host,
        activeScope: { instanceId: "i1", threadId: "t1" },
      },
      attachTo: document.body,
    });
    await flushPromises();
    expect(document.body.textContent).toContain("Plugin ready");

    fake.emit({
      type: "thread.event",
      instanceId: "i2",
      threadId: "t2",
      seq: 9,
      event: makeEvent("t2", 9, { kind: "lifecycle", payload: { action: "turn.settled", status: "completed", turnStatus: "completed", turnTerminal: true } }),
    });
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 10,
      event: makeEvent("t1", 10, { kind: "lifecycle", payload: { action: "turn.settled", status: "failed", turnStatus: "failed", turnTerminal: true } }),
    });
    fake.emit({
      type: "interaction.updated",
      interaction: makeInteraction("t3", { id: "int-3", instanceId: "i3", status: "open", prompt: "Approve?" }),
    });
    await nextTick();
    await nextTick();

    expect(document.body.textContent).toContain("Review · Run completed");
    expect(document.body.textContent).toContain("Needs approval");
    expect(document.body.textContent).not.toContain("t1 · Run failed");
    expect(document.querySelectorAll('[data-test="global-toast-open"]')).toHaveLength(2);
    expect(host.toasts.value.find((toast) => toast.text.includes("Run completed"))).toMatchObject({
      tone: "success",
      scope: { instanceId: "i2", threadId: "t2" },
      action: { label: "Open" },
    });

    (document.querySelector('[data-test="global-toast-open"]') as HTMLButtonElement).click();
    await nextTick();
    expect(wrapper.emitted("open-scope")?.[0]?.[0]).toEqual({ instanceId: "i2", threadId: "t2" });

    (document.querySelector('[data-test="global-toast-action"]') as HTMLButtonElement).click();
    expect(runPlugin).toHaveBeenCalledOnce();
    expect(host.toasts.value.some((toast) => toast.text === "Plugin ready")).toBe(false);

    host.toast("Dismiss me");
    await nextTick();
    const dismissButtons = document.querySelectorAll<HTMLButtonElement>('[data-test="global-toast-dismiss"]');
    dismissButtons[dismissButtons.length - 1]?.click();
    expect(host.toasts.value.some((toast) => toast.text === "Dismiss me")).toBe(false);
  });

  it("F41: waits for the aggregate group terminal state", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.rememberRecentThread({ instanceId: "i2", threadId: "t4" }, makeThread({ id: "t4", title: "Roundtable" }));
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    });
    onTestFinished(() => host.dispose());
    mount(ToastHost, {
      props: { store, host, activeScope: { instanceId: "i1", threadId: "t1" } },
      attachTo: document.body,
    });
    await flushPromises();

    fake.emit({
      type: "thread.event",
      instanceId: "i2",
      threadId: "t4",
      seq: 21,
      event: makeEvent("t4", 21, { kind: "lifecycle", payload: { action: "turn.settled", status: "completed", turnStatus: "running", turnTerminal: false } }),
    });
    await nextTick();
    expect(document.body.textContent).not.toContain("Roundtable · Run completed");
    expect(host.toasts.value).toHaveLength(0);

    fake.emit({
      type: "thread.event",
      instanceId: "i2",
      threadId: "t4",
      seq: 22,
      event: makeEvent("t4", 22, { kind: "lifecycle", payload: { action: "turn.settled", status: "failed", turnStatus: "failed", turnTerminal: true } }),
    });
    await nextTick();
    expect(document.body.textContent).toContain("Roundtable · Run failed");
    expect(document.body.textContent).not.toContain("Roundtable · Run completed");
    expect(host.toasts.value).toHaveLength(1);
  });

  it("F41: opens the thread from URL after startup and strips the query", async () => {
    const router = await routerAt("/?instance=i1&thread=deep-9");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false }, global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "deep-9" });
    expect(store.data.recentThreads[0]?.threadId).toBe("deep-9");
    expect(window.location.search).toBe("");
  });

  it("F41: preserves unrelated query params and hash while consuming a deep link", async () => {
    const router = await routerAt("/?safe=1&keep=yes&instance=i1&thread=deep-9#trace");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false }, global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "deep-9" });
    const url = new URL(window.location.href);
    expect(url.searchParams.get("safe")).toBe("1");
    expect(url.searchParams.get("keep")).toBe("yes");
    expect(url.searchParams.has("instance")).toBe(false);
    expect(url.searchParams.has("thread")).toBe(false);
    expect(url.hash).toBe("#trace");
  });

  it("F41: resolves a legacy sessionAlias from the loaded thread list", async () => {
    const router = await routerAt("/?instance=i1&sessionAlias=t1");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false }, global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "t1" });
  });

  it("F41: resolves a unique explicit legacy alias without using the title", async () => {
    const router = await routerAt("/?instance=i1&sessionAlias=legacy-key");
    const aliased = Object.assign(makeThread({ id: "alias-1", title: "Human title" }), { legacySessionAlias: "legacy-key" });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": () => ({ items: [aliased, makeThread({ id: "alias-2", title: "Other" })] }),
      "threads.get": () => ({ thread: aliased }),
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false }, global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i1", threadId: "alias-1" });
  });

  it("F41: reports an unresolved legacy sessionAlias instead of silently swallowing it", async () => {
    const router = await routerAt("/?instance=i1&sessionAlias=ghost#anchor");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false }, global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();

    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(host.toasts.value.some((toast) => toast.tone === "error" && toast.text.includes("ghost"))).toBe(true);
    expect(window.location.search).toContain("sessionAlias=ghost");
    expect(window.location.hash).toBe("#anchor");
  });

  it("F41: refuses to guess a legacy sessionAlias from a duplicated title", async () => {
    const router = await routerAt("/?instance=i1&sessionAlias=Release");
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Gadzan-LEGION" })] }),
      "threads.list": () => ({
        items: [makeThread({ id: "same-1", title: "Release" }), makeThread({ id: "same-2", title: "Release" })],
      }),
      "threads.get": () => { throw new Error("must not guess by title"); },
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false }, global: { plugins: [router] } });
    await flushPromises();
    await flushPromises();

    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(host.toasts.value.some((toast) => toast.tone === "error" && toast.text.includes("Release") && toast.text.includes("sidebar"))).toBe(true);
    expect(fake.calls.filter((call) => call.name === "threads.get")).toHaveLength(0);
    expect(window.location.search).toContain("sessionAlias=Release");
  });

  it("F42: renders the mobile session bar, switches panes and closes the quick-switch sheet", async () => {
    window.innerWidth = 800;
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: {
        store,
        initialPanes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i2", threadId: "r1" }],
        autoLoad: false,
      },
    });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="mobile-session-bar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="mobile-pane-pager"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="workbench-pane-0"]').classes()).toContain("focused");

    await wrapper.get('[data-test="mobile-pane-next"]').trigger("click");
    expect(wrapper.get('[data-test="workbench-pane-1"]').classes()).toContain("focused");

    await wrapper.get('[data-test="mobile-session-title"]').trigger("click");
    expect(document.querySelector('[data-test="quick-switch-sheet"]')).not.toBeNull();
    expect(modalLayers.value.some((layer) => layer.id === "quick-switch-sheet")).toBe(true);

    (document.querySelector('[data-test="sheet-close"]') as HTMLButtonElement).click();
    await nextTick();
    expect(document.querySelector('[data-test="quick-switch-sheet"]')).toBeNull();
    expect(modalLayers.value.some((layer) => layer.id === "quick-switch-sheet")).toBe(false);

    await clickMobileAction(wrapper, "workbench-sidebar-toggle");
    expect(modalLayers.value.some((layer) => layer.id === "mobile-sidebar")).toBe(true);
    navigateBack();
    await nextTick();
    expect(wrapper.get('[data-test="workbench-sidebar-host"]').classes()).not.toContain("is-open");
    expect(modalLayers.value.some((layer) => layer.id === "mobile-sidebar")).toBe(false);
  });

  it("F42: the mobile back button pops the pane entry and returns home", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(backTag()).toMatchObject({ layer: "pane", depth: 1 });

    const popped = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 500);
      window.addEventListener("popstate", () => { clearTimeout(timer); resolve(true); }, { once: true });
    });
    await wrapper.get('[data-test="mobile-back"]').trigger("click");
    expect(await popped).toBe(true);
    await flushPromises();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(backTag()).toBeNull();
  });

  it("F42: plugin drawers open in MobileSheet and close through the back stack", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();
    await flushPromises();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    vi.spyOn(host, "render").mockImplementation((channel, _name, el) => {
      if (channel !== "drawer") return () => {};
      el.textContent = "Plugin drawer body";
      return () => { el.replaceChildren(); };
    });
    host.drawer.value = { id: 1, title: "Plugin details", pluginId: "web" };
    await nextTick();
    await flushPromises();

    const drawer = document.querySelector('[data-test="plugin-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.classList.contains("mobile-sheet-panel")).toBe(true);
    expect(drawer?.textContent).toContain("Plugin details");
    expect(drawer?.textContent).toContain("Plugin drawer body");
    expect(modalLayers.value.some((layer) => layer.id === "plugin-drawer")).toBe(true);
    expect(backTag()).toMatchObject({ layer: "modal", id: "plugin-drawer", depth: 1 });

    await systemBack();
    expect(host.drawer.value).toBeNull();
    expect(document.querySelector('[data-test="plugin-drawer"]')).toBeNull();
    expect(backTag()).toBeNull();
  });

  it("F42: browser back on the rescue route stays on the rescue route", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/__rescue");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(window.location.pathname).toBe("/__rescue");
    expect(backTag()).toMatchObject({ layer: "pane", depth: 1 });

    await systemBack();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(window.location.pathname).toBe("/__rescue");
    expect(backTag()).toBeNull();
  });

  it("F42: preserves the rescue sub-route query and hash across history writes", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/__rescue/sub?foo=bar#anchor");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(window.location.pathname).toBe("/__rescue/sub");
    expect(window.location.search).toBe("?foo=bar");
    expect(window.location.hash).toBe("#anchor");
    expect(backTag()).toMatchObject({ layer: "pane", depth: 1 });

    await systemBack();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(window.location.pathname).toBe("/__rescue/sub");
    expect(window.location.search).toBe("?foo=bar");
    expect(window.location.hash).toBe("#anchor");
  });

  it("F42: closing a lower sidebar does not close the command palette above it", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();
    await flushPromises();

    await clickMobileAction(wrapper, "workbench-sidebar-toggle");
    await nextTick();
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await nextTick();
    await flushPromises();
    await vi.waitFor(() => {
      expect(backTag()).toMatchObject({ layer: "modal", id: "command-palette", depth: 3 });
    });

    await wrapper.get('[data-test="workbench-sidebar-backdrop"]').trigger("click");
    await vi.waitFor(() => {
      expect(backTag()).toMatchObject({ layer: "modal", id: "command-palette", depth: 2 });
    });
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    expect(modalLayers.value.some((layer) => layer.id === "mobile-sidebar")).toBe(false);
    expect(modalLayers.value.some((layer) => layer.id === "command-palette")).toBe(true);
    // Let the programmatic history traversal land before the next mount adopts
    // the module-level layer stack, so its own entries are written from a clean cursor.
    await vi.waitFor(() => {
      expect(backInFlight.value).toBe(false);
    }, { timeout: 3000 });
    // Unmount before the shared modal stack resets, so a settled shell cannot
    // start a second history traversal that leaks into the next mount.
    wrapper.unmount();
  });

  it("F42: removing a lower layer leaves every layer above it alive", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: {
        store,
        initialPanes: [{ instanceId: "i1", threadId: "t1" }],
        autoLoad: false,
      },
      global: { plugins: [router] },
    });
    await flushPromises();
    await flushPromises();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    vi.spyOn(host, "render").mockImplementation((channel, _name, el) => {
      if (channel !== "drawer") return () => {};
      el.textContent = "Still editing";
      return () => { el.replaceChildren(); };
    });

    await clickMobileAction(wrapper, "workbench-sidebar-toggle");
    await nextTick();
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await nextTick();
    await flushPromises();
    host.drawer.value = { id: 4, title: "Plugin details", pluginId: "web" };
    await nextTick();
    await flushPromises();
    await vi.waitFor(() => {
      expect(backTag()).toMatchObject({ layer: "modal", id: "plugin-drawer", depth: 4 });
    });

    await wrapper.get('[data-test="workbench-sidebar-backdrop"]').trigger("click");
    await vi.waitFor(() => {
      expect(backTag()).toMatchObject({ layer: "modal", id: "plugin-drawer", depth: 3 });
    });
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    expect(host.drawer.value).not.toBeNull();
    expect(document.querySelector('[data-test="plugin-drawer"]')?.textContent).toContain("Still editing");
    expect(modalLayers.value.some((layer) => layer.id === "command-palette")).toBe(true);
    expect(modalLayers.value.some((layer) => layer.id === "plugin-drawer")).toBe(true);
    expect(modalLayers.value.some((layer) => layer.id === "mobile-sidebar")).toBe(false);
  });

  it("F42: keeps a plugin drawer open across the mobile-to-desktop breakpoint", async () => {
    let desktop = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
      get matches() { return desktop; },
      media,
      onchange: null,
      addEventListener: (_type: string, callback: (event: MediaQueryListEvent) => void) => { listeners.add(callback); },
      removeEventListener: (_type: string, callback: (event: MediaQueryListEvent) => void) => { listeners.delete(callback); },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    window.innerWidth = 800;
    const router = await routerAt("/");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: { store, autoLoad: false },
      global: { plugins: [router] },
    });
    await flushPromises();
    await flushPromises();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    vi.spyOn(host, "render").mockImplementation((channel, _name, el) => {
      if (channel !== "drawer") return () => {};
      const input = document.createElement("input");
      input.dataset.test = "drawer-draft";
      el.append(input);
      return () => { el.replaceChildren(); };
    });
    host.drawer.value = { id: 2, title: "Plugin details", pluginId: "web" };
    await nextTick();
    await flushPromises();
    const mobileDrawer = document.querySelector('[data-test="plugin-drawer"]');
    expect(mobileDrawer?.classList.contains("mobile-sheet-panel")).toBe(true);
    const draft = document.querySelector('[data-test="drawer-draft"]') as HTMLInputElement;
    draft.value = "unsaved-draft";

    desktop = true;
    window.innerWidth = 1280;
    window.dispatchEvent(new Event("resize"));
    for (const listener of [...listeners]) listener({ matches: true } as MediaQueryListEvent);
    await nextTick();
    await flushPromises();
    await nextTick();
    await flushPromises();

    expect(host.drawer.value).not.toBeNull();
    const drawer = document.querySelector('[data-test="plugin-drawer"]');
    expect(drawer?.classList.contains("workbench-extension-drawer")).toBe(true);
    expect(drawer).toBe(mobileDrawer);
    expect((document.querySelector('[data-test="drawer-draft"]') as HTMLInputElement).value).toBe("unsaved-draft");
    const drawerRenders = (host.render as unknown as { mock: { calls: [string, ...unknown[]][] } }).mock.calls
      .filter(([channel]) => channel === "drawer");
    expect(drawerRenders).toHaveLength(1);
  });

  it("F42: browser back closes one mobile layer at a time and never leaves the page", async () => {
    window.innerWidth = 800;
    const router = await routerAt("/");
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, {
      props: {
        store,
        initialPanes: [{ instanceId: "i1", threadId: "t1" }, { instanceId: "i2", threadId: "r1" }],
        autoLoad: false,
      },
      global: { plugins: [router] },
    });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(backTag()).toMatchObject({ layer: "pane", depth: 1 });

    await wrapper.get('[data-test="mobile-session-title"]').trigger("click");
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(backTag()).toMatchObject({ layer: "modal", id: "quick-switch-sheet", depth: 2 });

    await systemBack();
    expect(document.querySelector('[data-test="quick-switch-sheet"]')).toBeNull();
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);
    expect(backTag()).toMatchObject({ layer: "pane", depth: 1 });

    await systemBack();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toEqual({ instanceId: "i2", threadId: "r1" });
    expect(backTag()).toMatchObject({ layer: "pane", depth: 1 });

    await systemBack();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(wrapper.emitted("active-scope")?.at(-1)?.[0]).toBeNull();
    expect(backTag()).toBeNull();
    expect(window.location.pathname).toBe("/");
  });
});
