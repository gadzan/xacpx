import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import PluginSlot from "../../thread/PluginSlot.vue";
import EmptySessionState from "../../components/EmptySessionState.vue";
import ToastHost from "../../components/ToastHost.vue";
import { createThreadEngine, RECENT_THREADS_KEY } from "../../thread/store";
import { PLUGIN_UI_HOST_KEY, PluginUIHost } from "../../thread/plugin-ui";
import { modalLayers, navigateBack } from "../../lib/mobile-back";
import {
  fakeClient,
  makeEvent,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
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
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: [] }),
  });
}

async function routerAt(path: string) {
  const router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: "/", component: { template: "<div />" } },
      { path: "/__rescue", component: { template: "<div />" } },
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

  it("F3: exposes home.empty and home.cards plugin regions", async () => {
    const fake = shellFake();
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-plugin-slot="home.empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-plugin-slot="home.cards"]').exists()).toBe(true);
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
      event: makeEvent("t2", 9, { kind: "lifecycle", payload: { action: "turn.settled", status: "completed" } }),
    });
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 10,
      event: makeEvent("t1", 10, { kind: "lifecycle", payload: { action: "turn.settled", status: "failed" } }),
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

    await wrapper.get('[data-test="workbench-sidebar-toggle"]').trigger("click");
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
