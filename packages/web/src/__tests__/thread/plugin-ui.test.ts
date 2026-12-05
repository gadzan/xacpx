import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import PluginSlot from "../../thread/PluginSlot.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, deferred } from "./helpers";

function manifest(overrides: Partial<WebPluginManifest> = {}): WebPluginManifest {
  return {
    id: "web",
    name: "Web plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/web/web/asset.js",
    rpcs: [],
    ...overrides,
  };
}

function setup(loadModule: (url: string) => Promise<{ activate?: (ui: WorkbenchUI) => void | Promise<void> }>, safeMode = false) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const store = createThreadEngine(fake.client);
  const host = new PluginUIHost({
    store,
    safeMode,
    getState: () => ({ safeMode, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    loadModule,
  });
  return { fake, store, host };
}

const state = { safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" as const };

afterEach(() => {
  document.querySelectorAll('style[data-xacpx-plugin], link[data-xacpx-plugin]').forEach((el) => el.remove());
});

describe("PluginUIHost", () => {
  it("activates Web assets and removes every registration on deactivate", async () => {
    let pings = 0;
    let cleanups = 0;
    const loadModule = vi.fn(async () => ({
      activate(ui: WorkbenchUI) {
        ui.slot("topbar.right", (el) => {
          el.textContent = "plugin bar";
          return () => { cleanups += 1; el.replaceChildren(); };
        });
        ui.override("pane.empty", (el) => { el.textContent = "plugin empty"; });
        ui.style(":root { --plugin-test: 1; }");
        ui.on("ping", () => { pings += 1; });
        ui.registerView("board", { title: "Board", render: (el) => { el.textContent = "board"; } });
        ui.openDrawer("Details", (el) => { el.textContent = "details"; });
      },
    }));
    const { host } = setup(loadModule);
    await host.refresh();
    expect(loadModule).toHaveBeenCalledWith("/api/plugins/web/web/asset.js?v=1");
    expect(document.querySelector('style[data-xacpx-plugin="web"]')?.textContent).toContain("--plugin-test");

    const slot = document.createElement("div");
    const stop = host.render("slot", "topbar.right", slot, { state });
    expect(slot.textContent).toContain("plugin bar");
    host.emit("ping");
    expect(pings).toBe(1);
    expect(host.views.value[0]?.title).toBe("Board");
    expect(host.drawer.value?.title).toBe("Details");

    await host.sync([]);
    stop();
    expect(cleanups).toBe(1);
    expect(slot.textContent).toBe("");
    expect(document.querySelector('style[data-xacpx-plugin="web"]')).toBeNull();
    expect(host.views.value).toEqual([]);
    expect(host.drawer.value).toBeNull();
    host.emit("ping");
    expect(pings).toBe(1);
    host.dispose();
  });

  it("isolates a broken slot renderer and offers plugin recovery actions", async () => {
    const disable = vi.fn();
    const repair = vi.fn();
    const fake = fakeClient({ "plugins.list": () => ({ plugins: [manifest()] }), "plugin.market.catalog": () => ({ plugins: [] }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => state,
      loadModule: async () => ({ activate(ui) { ui.slot("topbar.right", () => { throw new Error("slot boom"); }); } }),
      onDisable: disable,
      onRepair: repair,
    });
    await host.refresh();
    const slot = document.createElement("div");
    host.render("slot", "topbar.right", slot, { state });
    expect(slot.querySelector('[data-test="plugin-slot-error"]')?.textContent).toContain("slot boom");
    (slot.querySelector('[data-test="plugin-error-disable"]') as HTMLButtonElement).click();
    (slot.querySelector('[data-test="plugin-error-repair"]') as HTMLButtonElement).click();
    expect(disable).toHaveBeenCalledWith("web");
    expect(repair).toHaveBeenCalledWith("web", expect.any(Error));
    host.dispose();
  });

  it("queues a follow-up refresh when plugin state changes during activation", async () => {
    const pending = deferred<{ activate?: (ui: WorkbenchUI) => void }>();
    let enabled = true;
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest({ enabled })] }),
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => state,
      loadModule: () => pending.promise,
    });
    const first = host.refresh();
    enabled = false;
    const second = host.refresh();
    pending.resolve({ activate(ui) { ui.style(":root { --late: 1; }"); } });
    await Promise.all([first, second]);
    expect(document.querySelector('style[data-xacpx-plugin="web"]')).toBeNull();
    host.dispose();
  });

  it("cleans late activation after dispose and resets a removed active view", async () => {
    const pending = deferred<{ activate?: (ui: WorkbenchUI) => void }>();
    const fake = fakeClient({ "plugins.list": () => ({ plugins: [manifest()] }), "plugin.market.catalog": () => ({ plugins: [] }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => state,
      loadModule: () => pending.promise,
    });
    const refresh = host.refresh();
    host.dispose();
    pending.resolve({ activate(ui) { ui.style(":root { --late: 1; }"); ui.registerView("late", { title: "Late", render: () => {} }); } });
    await refresh;
    expect(document.querySelector('style[data-xacpx-plugin="web"]')).toBeNull();
    expect(host.views.value).toEqual([]);

    const active = setup(async () => ({ activate(ui) { ui.registerView("board", { title: "Board", render: () => {} }); } }));
    await active.host.refresh();
    active.host.setActiveView("board");
    await active.host.sync([]);
    expect(active.host.activeView.value).toBeNull();
    active.host.dispose();
  });

  it("skips all frontend assets in safe mode", async () => {
    const loadModule = vi.fn();
    const { host } = setup(loadModule, true);
    await host.refresh();
    expect(loadModule).not.toHaveBeenCalled();
    expect(host.views.value).toEqual([]);
    host.dispose();
  });

  it("renders pane.empty overrides inside a real ThreadPane", async () => {
    const { host, store } = setup(async () => ({
      activate(ui) { ui.override("pane.empty", (el) => { el.textContent = "pane plugin empty"; }); },
    }));
    const scope = { instanceId: "i1", threadId: "t2" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t2", title: "Empty" });
    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await host.refresh();
    await flushPromises();
    expect(wrapper.text()).toContain("pane plugin empty");
    host.dispose();
  });

  it("restores native slot content when an override is disabled", async () => {
    const { host } = setup(async () => ({
      activate(ui) { ui.override("pane.empty", (el) => { el.textContent = "plugin empty"; }); },
    }));
    const wrapper = mount(PluginSlot, {
      props: { name: "pane.empty" },
      slots: { default: '<div data-test="native-empty">native empty</div>' },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await host.refresh();
    await flushPromises();
    expect(wrapper.get('.plugin-slot-native').attributes('style')).toContain('display: none');
    expect(wrapper.text()).toContain("plugin empty");
    await host.sync([]);
    await flushPromises();
    expect(wrapper.get('.plugin-slot-native').attributes('style') ?? '').not.toContain('display: none');
    expect(wrapper.text()).not.toContain("plugin empty");
    host.dispose();
  });
});
