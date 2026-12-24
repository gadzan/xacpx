import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, ensureSharedPluginUIHost, resetSharedPluginUIHostForTests, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import PluginSlot from "../../thread/PluginSlot.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import {
  deferred,
  fakeClient,
  makeThread,
  officialPluginManifests,
} from "./helpers";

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
  resetSharedPluginUIHostForTests();
  document.querySelectorAll('style[data-xacpx-plugin], link[data-xacpx-plugin]').forEach((el) => el.remove());
});

describe("PluginUIHost", () => {
  it("ensureSharedPluginUIHost returns one instance with and without a store", () => {
    const fakeA = fakeClient({});
    const appHost = ensureSharedPluginUIHost({ store: createThreadEngine(fakeA.client) });
    const later = ensureSharedPluginUIHost();
    const shellStore = createThreadEngine(fakeA.client);
    const shellState = () => ({ safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "zh", theme: "dark" as const });
    let disabled: string | null = null;
    const bound = ensureSharedPluginUIHost({ store: shellStore, getState: shellState, onDisable: async (id) => { disabled = id; } });
    expect(later).toBe(appHost);
    expect(bound).toBe(appHost);
    expect(appHost.getState().locale).toBe("zh");
    expect(appHost.getState().activeScope).toEqual({ instanceId: "i1", threadId: "t1" });
    void appHost.disable("plugin-x");
    expect(disabled).toBe("plugin-x");
    const local = ensureSharedPluginUIHost({ store: createThreadEngine(fakeA.client), local: true });
    expect(local).not.toBe(appHost);
    appHost.dispose();
    local.dispose();
  });

  it("keeps a third-party settings section visible through the shared host without double activation", async () => {
    const { host } = setup(async () => ({ activate() {} }));
    const shared = ensureSharedPluginUIHost({ store: createThreadEngine(fakeClient({}).client) });
    let activations = 0;
    const activate = (ui: WorkbenchUI) => {
      activations += 1;
      ui.registerSettingsSection({
        id: "third-party-machines",
        group: "machines",
        label: "Third party machines",
        render: (el) => { el.textContent = "third party machines"; },
      });
    };
    await shared.syncBuiltInPlugins([{ id: "third-party-ui", name: "Third party", activate }]);
    await shared.syncBuiltInPlugins([{ id: "third-party-ui", name: "Third party", activate }]);
    expect(activations).toBe(1);
    const visible = shared.visibleSettingsSections("machines", shared.getState());
    expect(visible.map((section) => section.id)).toEqual(["third-party-machines"]);
    const el = document.createElement("div");
    const stop = shared.renderSettingsSection(visible[0]!, el, { state: shared.getState() });
    expect(el.textContent).toContain("third party machines");
    stop();
    shared.dispose();
    host.dispose();
  });

  it("keeps builtin machine cards across refresh() and sync([])", async () => {
    const { host } = setup(async () => ({ activate() {} }));
    const shared = ensureSharedPluginUIHost({ store: createThreadEngine(fakeClient({
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
      "plugin.market.catalog": () => ({ plugins: [] }),
    }).client) });
    await shared.syncBuiltInPlugins([
      { id: "xacpx.agent-net-ui", name: "Agent Net", activate: (ui) => ui.registerSettingsSection({ id: "agent-net", group: "machines", label: "Agent Net", render: (el) => { el.textContent = "agent net"; } }) },
      { id: "xacpx.remote-control-ui", name: "Remote control", activate: (ui) => ui.registerSettingsSection({ id: "remote-control", group: "machines", label: "Remote control", render: (el) => { el.textContent = "remote control"; } }) },
    ]);
    const machineIds = () => shared.visibleSettingsSections("machines", shared.getState()).map((section) => section.id).sort();
    expect(machineIds()).toEqual(["agent-net", "remote-control"]);

    await shared.refresh();
    await flushPromises();
    expect(machineIds()).toEqual(["agent-net", "remote-control"]);

    await shared.sync([]);
    expect(machineIds()).toEqual(["agent-net", "remote-control"]);

    await shared.sync([manifest()]);
    await flushPromises();
    expect(shared.visibleSettingsSections("machines", shared.getState()).map((section) => section.id).sort()).toEqual(["agent-net", "remote-control"]);
    const revision = shared.revision.value;
    await shared.sync([]);
    expect(shared.revision.value).toBe(revision);
    expect(machineIds()).toEqual(["agent-net", "remote-control"]);
    const afterClear = shared.revision.value;
    await shared.sync([]);
    expect(shared.revision.value).toBe(afterClear);
    shared.dispose();
    host.dispose();
  });

  it("binds safeMode after construction so rescue-mode gates take effect", async () => {
    const loadModule = vi.fn(async () => ({ activate() {} }));
    const { store } = setup(loadModule);
    const host = ensureSharedPluginUIHost({ store });
    expect(host.safeMode).toBe(false);
    host.bindOptions({ safeMode: true });
    expect(host.safeMode).toBe(true);
    host.bindOptions({});
    expect(host.safeMode).toBe(true);
    await host.refresh();
    expect(loadModule).not.toHaveBeenCalled();
    host.dispose();
  });

  it("caps the toast queue and always clears a toast whose action throws", () => {
    const { host } = setup(async () => ({ activate() {} }));
    for (let i = 0; i < 25; i += 1) host.toast(`toast-${i}`);
    expect(host.toasts.value).toHaveLength(24);
    expect(host.toasts.value[0]?.text).toBe("toast-1");

    host.toast("explodes", { action: { label: "Explode", run: () => { throw new Error("boom"); } } });
    const exploding = host.toasts.value.find((toast) => toast.text === "explodes")!;
    expect(() => host.runToastAction(exploding.id)).toThrow("boom");
    expect(host.toasts.value.some((toast) => toast.id === exploding.id)).toBe(false);
    host.dispose();
  });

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

  it("does not remount or bump revision when loaded Web-plugin signatures are unchanged", async () => {
    const loadModule = vi.fn(async () => ({
      activate(ui: WorkbenchUI) { ui.style(":root { --stable: 1; }"); },
    }));
    const { host } = setup(loadModule);
    await host.refresh();
    const revision = host.revision.value;
    const style = document.querySelector('style[data-xacpx-plugin="web"]');

    await host.refresh();

    expect(loadModule).toHaveBeenCalledTimes(1);
    expect(host.revision.value).toBe(revision);
    expect(document.querySelector('style[data-xacpx-plugin="web"]')).toBe(style);
    host.dispose();
  });

  it("removes a Web plugin that was disabled while realtime was disconnected", async () => {
    let enabled = true;
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest({ enabled })] }),
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => state,
      loadModule: async () => ({
        activate(ui: WorkbenchUI) {
          ui.style(":root { --removed: 1; }");
          ui.replaceApp((el) => { el.textContent = "custom root"; });
        },
      }),
    });
    await host.refresh();
    const revision = host.revision.value;
    expect(host.hasRootApp).toBe(true);
    expect(document.querySelector('style[data-xacpx-plugin="web"]')).not.toBeNull();

    enabled = false;
    await host.refresh();

    expect(host.hasRootApp).toBe(false);
    expect(document.querySelector('style[data-xacpx-plugin="web"]')).toBeNull();
    expect(host.revision.value).toBeGreaterThan(revision);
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
    store.pane(scope)!.timelineLoaded = true;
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

  it("unmounts the native home fallback while home.empty is overridden", async () => {
    const { host } = setup(async () => ({
      activate(ui) { ui.override("home.empty", (el) => { el.textContent = "plugin home"; }); },
    }));
    const wrapper = mount(PluginSlot, {
      props: { name: "home.empty" },
      slots: { default: '<div data-test="native-home">native home</div>' },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await host.refresh();
    await flushPromises();
    expect(wrapper.find('[data-test="native-home"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("plugin home");
    await host.sync([]);
    await flushPromises();
    expect(wrapper.find('[data-test="native-home"]').exists()).toBe(true);
    host.dispose();
  });

  it("takes over the root app and restores the native shell on clear", async () => {
    const { host } = setup(async () => ({
      activate(ui) { ui.replaceApp((el) => { el.textContent = "custom root"; }); },
    }));
    await host.refresh();
    expect(host.hasRootApp).toBe(true);
    const root = document.createElement("div");
    const stop = host.renderRoot(root, { state });
    expect(root.textContent).toContain("custom root");
    host.clearRootApp();
    stop();
    expect(host.hasRootApp).toBe(false);
    expect(root.textContent).toBe("");
    host.dispose();
  });

  it("rolls back an async root takeover and records the failure", async () => {
    const { host } = setup(async () => ({
      activate(ui) { ui.replaceApp(async () => { throw new Error("root boom"); }); },
    }));
    await host.refresh();
    const root = document.createElement("div");
    host.renderRoot(root, { state });
    await flushPromises();
    expect(host.hasRootApp).toBe(false);
    expect(host.failures.value[0]?.message).toContain("root boom");
    host.dispose();
  });

  it("runs a late async root cleanup after unmount and ignores post-disable takeovers", async () => {
    let resolveRender: ((cleanup: () => void) => void) | undefined;
    let uiRef: WorkbenchUI | undefined;
    let cleaned = 0;
    const { host } = setup(async () => ({
      activate(ui) {
        uiRef = ui;
        ui.replaceApp(() => new Promise((resolve) => { resolveRender = resolve; }));
      },
    }));
    await host.refresh();
    const root = document.createElement("div");
    const stop = host.renderRoot(root, { state });
    stop();
    resolveRender?.(() => { cleaned += 1; });
    await flushPromises();
    expect(cleaned).toBe(1);

    host.clearRootApp();
    await host.sync([]);
    uiRef!.replaceApp(() => {});
    expect(host.hasRootApp).toBe(false);
    const stale = document.createElement("div");
    host.renderRoot(stale, { state });
    expect(stale.textContent).toBe("");
    host.dispose();
  });

  it("never exposes a root takeover in safe mode", async () => {
    const loadModule = vi.fn(async () => ({
      activate(ui: WorkbenchUI) { ui.replaceApp(() => {}); },
    }));
    const { host } = setup(loadModule, true);
    await host.refresh();
    expect(loadModule).not.toHaveBeenCalled();
    expect(host.hasRootApp).toBe(false);
    host.dispose();
  });

  it("registers plugin completion providers and removes them on deactivate", async () => {
    const { host } = setup(async () => ({
      activate(ui) {
        ui.registerCompletionProvider({
          id: "tags",
          trigger: "#",
          priority: 30,
          provide: () => [{ id: "ship", label: "#ship", insert: "#ship" }],
        });
      },
    }));
    await host.refresh();
    expect((await host.completionRegistry.complete("#", "", {})).map((item) => item.label)).toEqual(["#ship"]);

    await host.sync([]);
    expect(await host.completionRegistry.complete("#", "", {})).toEqual([]);
  });

  it("combines an explicit context key with the automatic scope key", async () => {
    const { host } = setup(async () => ({
      activate(ui) {
        ui.slot("test.scope", (el, ctx) => {
          el.textContent = (ctx.scope as { threadId?: string } | undefined)?.threadId ?? "none";
        });
      },
    }));
    await host.refresh();
    const wrapper = mount(PluginSlot, {
      props: {
        name: "test.scope",
        contextKey: "fixed",
        context: { scope: { instanceId: "i1", threadId: "t1" } },
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.get('[data-plugin-slot="test.scope"]').text()).toBe("t1");

    await wrapper.setProps({ context: { scope: { instanceId: "i1", threadId: "t2" } } });
    await flushPromises();
    expect(wrapper.get('[data-plugin-slot="test.scope"]').text()).toBe("t2");
    wrapper.unmount();
    host.dispose();
  });

  it("routes the market catalog to the same confirmed instance as plugins.list", async () => {
    const byInstance: Record<string, { plugins: WebPluginManifest[]; catalog: unknown[] }> = {
      "i-a": {
        plugins: [manifest({ id: "plug-a", name: "Plug A" })],
        catalog: [{ id: "plug-a", name: "Plug A", webAssetUrl: "/api/instances/i-a/plugins/plug-a/web/asset.js", webRevision: 1 }],
      },
      "i-b": {
        plugins: [manifest({ id: "plug-b", name: "Plug B" })],
        catalog: [{ id: "plug-b", name: "Plug B", webAssetUrl: "/api/instances/i-b/plugins/plug-b/web/asset.js", webRevision: 1 }],
      },
    };
    const scope = { current: null as { instanceId: string; threadId: string } | null };
    const loaded: string[] = [];
    const fake = fakeClient({
      "plugins.list": (input, routing) => {
        const id = routing?.instanceId;
        if (Object.keys(input as object).length > 0) throw new Error("plugins.list schema rejects extra input");
        if (!id || !byInstance[id]) throw new Error("plugins.list 400: no instance");
        return { plugins: byInstance[id].plugins };
      },
      "plugin.market.catalog": (input, routing) => {
        const id = routing?.instanceId;
        if (Object.keys(input as object).length > 0) throw new Error("catalog schema rejects extra input");
        if (!id || !byInstance[id]) throw new Error("catalog 400: no instance");
        return { plugins: byInstance[id].catalog };
      },
    }, { config: async () => ({ hostMode: "relay" as const }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope.current, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async (url) => {
        loaded.push(url);
        return { activate() {} };
      },
      confirmedInstanceId: () => scope.current?.instanceId ?? null,
    } as ConstructorParameters<typeof PluginUIHost>[0]);

    scope.current = { instanceId: "i-a", threadId: "t1" };
    await host.refresh();
    await flushPromises();
    expect(loaded).toEqual(["/api/instances/i-a/plugins/plug-a/web/asset.js?v=1"]);
    const catalogCall = fake.calls.find((c) => c.name === "plugin.market.catalog");
    expect(catalogCall?.routing?.instanceId).toBe("i-a");
    expect(catalogCall?.input).toEqual({});

    scope.current = { instanceId: "i-b", threadId: "t1" };
    await host.refresh();
    await flushPromises();
    expect(loaded).toContain("/api/instances/i-b/plugins/plug-b/web/asset.js?v=1");
    await host.sync([]);
    expect(host.views.value).toEqual([]);

    scope.current = null;
    loaded.length = 0;
    const callsBefore = fake.calls.length;
    await host.refresh();
    await flushPromises();
    expect(loaded).toEqual([]);
    expect(fake.calls.length).toBe(callsBefore);
    expect(host.views.value).toEqual([]);
    host.dispose();
  });

  it("ignores a late catalog reply from the instance the user already left", async () => {
    const pendingA = deferred<{ plugins: WebPluginManifest[] }>();
    const pendingB = deferred<{ plugins: WebPluginManifest[] }>();
    const scope = { current: { instanceId: "i-a", threadId: "t1" } as { instanceId: string; threadId: string } | null };
    const loaded: string[] = [];
    const fake = fakeClient({
      "plugins.list": (_input, routing) => ({ plugins: [manifest({ id: `plug-${routing?.instanceId}` })] }),
      "plugin.market.catalog": (_input, routing) => (
        routing?.instanceId === "i-b" ? pendingB.promise : pendingA.promise
      ),
    }, { config: async () => ({ hostMode: "relay" as const }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope.current, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async (url) => {
        loaded.push(url);
        return { activate() {} };
      },
      confirmedInstanceId: () => scope.current?.instanceId ?? null,
    });

    const round = host.refresh();
    await Promise.resolve();
    // The user switches to B while A's catalog is still on the wire.
    scope.current = { instanceId: "i-b", threadId: "t1" };
    pendingA.resolve({
      plugins: [manifest({ id: "plug-i-a", webAssetUrl: "/api/instances/i-a/plugins/plug-i-a/web/asset.js", webRevision: 1 })],
    });
    pendingB.resolve({
      plugins: [manifest({ id: "plug-i-b", webAssetUrl: "/api/instances/i-b/plugins/plug-i-b/web/asset.js", webRevision: 1 })],
    });
    await round;
    await flushPromises();

    expect(loaded.some((url) => url.includes("i-a"))).toBe(false);
    expect(loaded).toEqual(["/api/instances/i-b/plugins/plug-i-b/web/asset.js?v=1"]);
    host.dispose();
  });

  it("keeps the unscoped plugin calls on a local host", async () => {    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest()] }),
      "plugin.market.catalog": () => ({ plugins: [{ id: "web", webAssetUrl: "/api/plugins/web/web/asset.js" }] }),
    });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ ...state, activeScope: { instanceId: "local", threadId: "t1" } }),
      loadModule: async () => ({ activate() {} }),
      confirmedInstanceId: () => "local",
    });
    await host.refresh();
    await flushPromises();
    expect(fake.calls.map((call) => call.name)).toEqual(["plugins.list", "plugin.market.catalog"]);
    expect(fake.calls.every((call) => call.routing === undefined)).toBe(true);
    host.dispose();
  });

  it("clears an activated A extension when B list rejects", async () => {
    const scope = { current: { instanceId: "i-a", threadId: "t1" } as { instanceId: string; threadId: string } };
    const fake = fakeClient({
      "plugins.list": (_input, routing) => {
        if (routing?.instanceId === "i-b") throw new Error("instance offline");
        return { plugins: [manifest({ id: "ext-a" })] };
      },
      "plugin.market.catalog": () => ({ plugins: [{ id: "ext-a", webAssetUrl: "/api/instances/i-a/plugins/ext-a/web/asset.js", webRevision: 1 }] }),
    }, { config: async () => ({ hostMode: "relay" as const }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope.current, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui: WorkbenchUI) {
          ui.registerView("ext-a-view", { title: "A view", render: () => {} });
          ui.registerCommand({ id: "ext-a-cmd", label: "A command", run: () => {} });
        },
      }),
      confirmedInstanceId: () => scope.current?.instanceId ?? null,
    });
    await host.refresh();
    expect(host.views.value.map((view) => view.id)).toEqual(["ext-a-view"]);
    expect(host.commands.value.map((command) => command.id)).toEqual(["ext-a-cmd"]);

    scope.current = { instanceId: "i-b", threadId: "t1" };
    await host.refresh();
    expect(host.views.value).toEqual([]);
    expect(host.commands.value).toEqual([]);
    host.dispose();
  });

  it("drops a deferred A module when the instance switches to B", async () => {
    const moduleA = deferred<{ activate: (ui: WorkbenchUI) => void }>();
    const loaded: string[] = [];
    const scope = { current: { instanceId: "i-a", threadId: "t1" } as { instanceId: string; threadId: string } };
    const fake = fakeClient({
      "plugins.list": (_input, routing) => ({
        plugins: [manifest({
          id: routing?.instanceId === "i-b" ? "ext-b" : "ext-a",
          webAssetUrl: `/api/instances/${routing?.instanceId}/plugins/ext/web/asset.js`,
        })],
      }),
      "plugin.market.catalog": (_input, routing) => ({
        plugins: [{
          id: routing?.instanceId === "i-b" ? "ext-b" : "ext-a",
          webAssetUrl: `/api/instances/${routing?.instanceId}/plugins/ext/web/asset.js`,
          webRevision: 1,
        }],
      }),
    }, { config: async () => ({ hostMode: "relay" as const }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope.current, activeView: null, locale: "en", theme: "dark" }),
      loadModule: (url: string) => {
        loaded.push(url);
        if (url.includes("i-a")) return moduleA.promise;
        return Promise.resolve({
          activate(ui: WorkbenchUI) {
            ui.registerView("b-view", { title: "B view", render: () => {} });
          },
        });
      },
      confirmedInstanceId: () => scope.current?.instanceId ?? null,
    });

    const roundA = host.refresh();
    await flushPromises();
    expect(loaded).toContain("/api/instances/i-a/plugins/ext/web/asset.js?v=1");

    scope.current = { instanceId: "i-b", threadId: "t1" };
    const roundB = host.refresh();
    moduleA.resolve({
      activate(ui: WorkbenchUI) {
        ui.registerView("a-view", { title: "A view", render: () => {} });
      },
    });
    await roundA;
    await roundB;
    await flushPromises();

    expect(host.views.value.map((view) => view.id)).toEqual(["b-view"]);
    host.dispose();
  });

  it("drops a deferred async A activation across an instance switch", async () => {
    const activationB = deferred<void>();
    const scope = { current: { instanceId: "i-a", threadId: "t1" } as { instanceId: string; threadId: string } };
    const fake = fakeClient({
      "plugins.list": (_input, routing) => ({
        plugins: [manifest({
          id: routing?.instanceId === "i-b" ? "ext-b" : "ext-a",
          webAssetUrl: `/api/instances/${routing?.instanceId}/plugins/ext/web/asset.js`,
        })],
      }),
      "plugin.market.catalog": (_input, routing) => ({
        plugins: [{
          id: routing?.instanceId === "i-b" ? "ext-b" : "ext-a",
          webAssetUrl: `/api/instances/${routing?.instanceId}/plugins/ext/web/asset.js`,
          webRevision: 1,
        }],
      }),
    }, { config: async () => ({ hostMode: "relay" as const }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope.current, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate: async (ui: WorkbenchUI) => {
          if (scope.current?.instanceId === "i-b") await activationB.promise;
          ui.slot("topbar.right", (el) => { el.textContent = scope.current?.instanceId ?? ""; });
        },
      }),
      confirmedInstanceId: () => scope.current?.instanceId ?? null,
    });

    scope.current = { instanceId: "i-a", threadId: "t1" };
    await host.refresh();
    await flushPromises();
    const probe = document.createElement("div");
    let cleanup = host.render("slot", "topbar.right", probe, { state: host.getState() });
    expect(probe.textContent).toBe("i-a");
    cleanup();

    scope.current = { instanceId: "i-b", threadId: "t1" };
    const roundB = host.refresh();
    await Promise.resolve();
    scope.current = { instanceId: "i-a", threadId: "t1" };
    const roundA = host.refresh();
    activationB.resolve();
    await roundB;
    await roundA;
    await flushPromises();

    const after = document.createElement("div");
    cleanup = host.render("slot", "topbar.right", after, { state: host.getState() });
    expect(after.textContent).toBe("i-a");
    cleanup();
    host.dispose();
  });

  it("drops resume-time registrations from a disposed activation", async () => {
    const gate = deferred<void>();
    let cleanupRuns = 0;
    let latePings = 0;
    const scope = { current: { instanceId: "i-a", threadId: "t1" } as { instanceId: string; threadId: string } };
    const fake = fakeClient({
      "plugins.list": (_input, routing) => ({
        plugins: [manifest({
          id: routing?.instanceId === "i-b" ? "ext" : "ext-a",
          webAssetUrl: routing?.instanceId === "i-b"
            ? "/api/instances/i-b/plugins/ext/web/asset.js"
            : "/api/instances/i-a/plugins/ext-a/web/asset.js",
        })],
      }),
      "plugin.market.catalog": () => ({ plugins: [] }),
      "plugin.late.ping": () => ({ ok: true }),
      "plugin.live.ping": () => ({ pong: 1 }),
    }, { config: async () => ({ hostMode: "relay" as const }) });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope.current, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async (url: string) => url.includes("i-b")
        ? {
            activate(ui: WorkbenchUI) {
              ui.registerView("b-view", { title: "B view", render: () => {} });
              void ui.rpc("plugin.live.ping", {});
            },
          }
        : {
            activate: async (ui: WorkbenchUI) => {
              await gate.promise;
              ui.slot("topbar.right", (el) => { el.textContent = "late-a"; });
              ui.style(".late-a {}");
              ui.registerView("a-view", { title: "A view", render: () => {} });
              ui.openDrawer("Late A", () => {});
              ui.toast("late-a-toast");
              ui.on("late:ping", () => { latePings += 1; });
              ui.effect(() => { cleanupRuns += 1; });
              void ui.rpc("plugin.late.ping", {}).catch(() => {});
            },
          },
      confirmedInstanceId: () => scope.current?.instanceId ?? null,
    } as unknown as ConstructorParameters<typeof PluginUIHost>[0]);

    const roundA = host.refresh();
    await flushPromises();
    scope.current = { instanceId: "i-b", threadId: "t1" };
    const roundB = host.refresh();
    gate.resolve();
    await roundA;
    await roundB;
    await flushPromises();

    expect(host.views.value.map((view) => view.id)).toEqual(["b-view"]);
    expect(document.querySelector('style[data-xacpx-plugin="ext-a"]')).toBeNull();
    const probe = document.createElement("div");
    const stop = host.render("slot", "topbar.right", probe, { state: host.getState() });
    expect(probe.textContent).toBe("");
    stop();
    expect(host.drawer.value).toBeNull();
    expect(host.toasts.value.map((toast) => toast.text)).not.toContain("late-a-toast");
    host.emit("late:ping");
    expect(latePings).toBe(0);
    expect(cleanupRuns).toBe(1);
    expect(fake.calls.map((call) => call.name)).not.toContain("plugin.late.ping");
    expect(fake.calls.filter((call) => call.name === "plugin.live.ping")).toHaveLength(1);
    host.dispose();
  });

  it("keeps a confirmed relay scope when config() fails transiently", async () => {
    let configCalls = 0;
    const fake = fakeClient({
      "plugins.list": (_input, routing) => {
        if (!routing?.instanceId) throw new Error("plugins.list 400: unscoped");
        return { plugins: [manifest()] };
      },
      "plugin.market.catalog": (_input, routing) => {
        if (!routing?.instanceId) throw new Error("catalog 400: unscoped");
        return { plugins: [] };
      },
    }, {
      config: async () => {
        configCalls += 1;
        if (configCalls > 1) throw new Error("config blip");
        return { hostMode: "relay" as const };
      },
    });
    const host = new PluginUIHost({
      store: createThreadEngine(fake.client),
      safeMode: false,
      getState: () => ({ ...state, activeScope: { instanceId: "i-a", threadId: "t1" } }),
      loadModule: async () => ({ activate() {} }),
      confirmedInstanceId: () => "i-a",
    });
    await host.refresh();
    await host.refresh();
    expect(fake.calls.filter((call) => call.name === "plugins.list").every((call) => call.routing?.instanceId === "i-a")).toBe(true);
    expect(fake.calls.filter((call) => call.name === "plugin.market.catalog").every((call) => call.routing?.instanceId === "i-a")).toBe(true);
    host.dispose();
  });
});
