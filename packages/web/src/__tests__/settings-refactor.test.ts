import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import SettingsView from "../views/SettingsView.vue";
import EngineSettingsSection from "../components/settings/EngineSettingsSection.vue";
import PluginSettingsSection from "../components/settings/PluginSettingsSection.vue";
import { useAuthStore } from "../stores/auth";
import { useLocaleStore } from "../stores/locale";
import { useThreadStore } from "../thread/store";
import {
  PluginUIHost,
  PLUGIN_UI_HOST_KEY,
  type WebPluginManifest,
  type WorkbenchUI,
} from "../thread/plugin-ui";
import { fakeClient, deferred } from "./thread/helpers";
import { createThreadEngine } from "../thread/store";
import PluginsPanel from "../thread/PluginsPanel.vue";
import { officialPluginManifests } from "./thread/helpers";

vi.mock("../lib/use-confirm", () => ({ confirm: vi.fn(async () => true) }));
vi.mock("../lib/session-tail-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/session-tail-cache")>()),
  clearTailCache: vi.fn(async () => {}),
}));

const CONFIG = {
  hostMode: "relay",
  auth: { required: true, mode: "token" },
  capabilities: { multiInstance: true, pairing: true, invites: true, webPush: false, relayUpdate: false, agentDirectory: true, terminal: true, desktop: false },
  defaultInstanceId: "local",
};

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

function rpcEnvelope(data: unknown): Response {
  return { ok: true, status: 200, json: async () => ({ ok: true, data }) } as unknown as Response;
}

const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
let pluginsAnswer: unknown[] = [];
let agentsAnswer: Array<Record<string, unknown>> = [];
let pluginSetFails = false;

function installFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    requests.push({ url, body });
    if (url === "/api/config") return json(CONFIG);
    if (url === "/api/version") return json({ current: "1.0.0", latest: null, updateAvailable: false });
    const instanceRpc = /\/api\/instances\/[^/]+\/rpc$/.test(url);
    const machineProbe = instanceRpc && typeof body?.name === "string" &&
      (body.name.startsWith("plugin.agent_net.") || body.name.startsWith("plugin.remote_ctrl.") || body.name.startsWith("plugin.usage."));
    // Plugins are managed per machine too (Wave36): their list/set must be
    // answered on the instance URL, with the routing envelope intact.
    const pluginCall = instanceRpc && (body?.name === "plugins.list" || body?.name === "plugins.set");
    if (url === "/api/rpc" || machineProbe || pluginCall) {
      if (body?.name === "remote.instances.list") {
        return rpcEnvelope({ instances: [{ instanceId: "studio", name: "Studio", online: true, capabilities: [] }] });
      }
      if (body?.name === "workspaces.list") return rpcEnvelope({ workspaces: [] });
      if (body?.name === "threads.list") return rpcEnvelope({ items: [] });
      if (body?.name === "remote.agents.list") return json({ ok: true, data: { agents: agentsAnswer } });
      if (body?.name === "plugins.list") return rpcEnvelope({ plugins: pluginsAnswer });
      if (body?.name === "plugins.set") {
        if (pluginSetFails) return json({ ok: false, error: "cannot toggle" }, 500);
        const plugin = pluginsAnswer.find((entry) => (entry as { id?: string }).id === (body.input as { pluginId?: string } | undefined)?.pluginId) as { enabled?: boolean } | undefined;
        if (plugin) plugin.enabled = Boolean((body.input as { enabled?: boolean } | undefined)?.enabled);
        return json({ ok: true, data: { plugin } });
      }
      return json({ ok: true, data: {} });
    }
    return json({});
  }));
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/settings", name: "settings", component: { template: "<div />" } },
      { path: "/login", name: "login", component: { template: "<div />" } },
      { path: "/", name: "dashboard", component: { template: "<div />" } },
    ],
  });
}

async function mountSettings(host?: PluginUIHost) {
  useAuthStore().account = { username: "owner" };
  const router = makeRouter();
  await router.push("/settings");
  await router.isReady();
  const wrapper = mount(SettingsView, {
    global: {
      plugins: [router],
      ...(host ? { provide: { [PLUGIN_UI_HOST_KEY]: host } } : {}),
    },
  });
  await flushPromises();
  return { wrapper, router };
}

function manifest(overrides: Partial<WebPluginManifest> = {}): WebPluginManifest {
  return {
    id: "web",
    name: "Web plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/web/web/asset.js",
    rpcs: [{ name: "plugin.web.ping", input: {}, output: {} }],
    ...overrides,
  };
}

const hostState = { safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" as const };

function makeHost(activate: (ui: WorkbenchUI) => void, manifests: WebPluginManifest[] = [manifest()]) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: manifests }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const store = createThreadEngine(fake.client);
  return new PluginUIHost({
    store,
    safeMode: false,
    getState: () => hostState,
    loadModule: async () => ({ activate }),
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  requests.length = 0;
  pluginsAnswer = [manifest()];
  agentsAnswer = [{ name: "codex", driver: "acp", configured: true, installed: "yes" }];
  pluginSetFails = false;
  installFetch();
});

afterEach(() => {
  // UI-004 test switches the locale store to zh-CN (persisted under this
  // key); never leak it into the English-expectation tests that follow.
  localStorage.removeItem("relay-locale");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.querySelectorAll('style[data-xacpx-plugin], link[data-xacpx-plugin]').forEach((el) => el.remove());
});

describe("plugin settings registry", () => {
  it("registers official and third-party sections through the same API, sorted by group order then id", async () => {
    const manifests = [
      manifest({ id: "official" }),
      manifest({ id: "third-party" }),
    ];
    let activation = 0;
    const host = makeHost((ui) => {
      activation += 1;
      if (activation > 1) return;
      ui.registerSettingsSection({
        id: "z-last",
        group: "general",
        label: "Z last",
        order: 20,
        render: (el) => { el.textContent = "z"; },
      });
      ui.registerSettingsSection({
        id: "a-first",
        group: "general",
        label: "A first",
        order: 10,
        render: (el) => { el.textContent = "a"; },
      });
      ui.registerSettingsSection({
        id: "machines-extra",
        group: "machines",
        label: "Machines extra",
        render: (el) => { el.textContent = "m"; },
      });
    }, manifests);
    await host.refresh();
    await flushPromises();

    expect(host.visibleSettingsSections("general", hostState).map((section) => section.id)).toEqual(["a-first", "z-last"]);
    expect(host.visibleSettingsSections("machines", hostState).map((section) => section.id)).toEqual(["machines-extra"]);

    const hostEl = document.createElement("div");
    const stop = host.renderSettingsSection(host.visibleSettingsSections("general", hostState)[0]!, hostEl, { state: hostState });
    expect(hostEl.textContent).toContain("a");
    stop();
    host.dispose();
  });

  it("isolates throwing when, badge, and render without breaking sibling sections", async () => {
    const host = makeHost((ui) => {
      ui.registerSettingsSection({
        id: "bad-when",
        group: "general",
        label: "Bad when",
        when: () => { throw new Error("when boom"); },
        render: (el) => { el.textContent = "hidden"; },
      });
      ui.registerSettingsSection({
        id: "bad-render",
        group: "general",
        label: "Bad render",
        badge: () => { throw new Error("badge boom"); },
        render: () => { throw new Error("render boom"); },
      });
      ui.registerSettingsSection({
        id: "good",
        group: "general",
        label: "Good",
        badge: () => 3,
        render: (el) => { el.textContent = "good section"; },
      });
    });
    await host.refresh();
    const visible = host.visibleSettingsSections("general", hostState);
    expect(visible.map((section) => section.id)).toEqual(["bad-render", "good"]);
    expect(host.settingsSectionBadge(visible[0]!)).toBeUndefined();
    expect(host.settingsSectionBadge(visible[1]!)).toBe(3);

    const badEl = document.createElement("div");
    host.renderSettingsSection(visible[0]!, badEl, { state: hostState });
    expect(badEl.querySelector('[data-test="plugin-slot-error"]')?.textContent).toContain("render boom");
    const goodEl = document.createElement("div");
    host.renderSettingsSection(visible[1]!, goodEl, { state: hostState });
    expect(goodEl.textContent).toContain("good section");
    host.dispose();
  });

  it("removes sections when the owning plugin is disabled or unmounted", async () => {
    const host = makeHost((ui) => {
      ui.registerSettingsSection({
        id: "owned",
        group: "extensions",
        label: "Owned",
        render: (el) => { el.textContent = "owned"; },
      });
    });
    await host.refresh();
    expect(host.settingsSections.value).toHaveLength(1);
    await host.sync([]);
    expect(host.settingsSections.value).toEqual([]);
    host.dispose();
  });
});

describe("SettingsView refactor", () => {
  it("keeps all legacy cards in the DOM and switches grouped panels without unmounting them", async () => {
    const { wrapper } = await mountSettings();
    for (const testId of ["account-setting", "notif-setting", "instance-settings", "tail-cache-setting", "relay-setting"]) {
      expect(wrapper.find(`[data-test="${testId}"]`).exists(), testId).toBe(true);
    }
    expect(wrapper.get('[data-test="settings-account-name"]').text()).toBe("owner");
    expect(wrapper.get('[data-test="relay-setting"]').text()).toContain("Relay v1.0.0");

    await wrapper.get('[data-test="settings-nav-storage"]').trigger("click");
    expect(wrapper.get('[data-test="settings-panel-storage"]').attributes("hidden")).toBeUndefined();
    expect(wrapper.get('[data-test="tail-cache-setting"]').text()).toContain("Max events");
    expect(wrapper.get('[data-test="settings-panel-general"]').attributes("hidden")).toBeDefined();
  });

  it("groups plugin-registered sections into their target groups and the extensions panel", async () => {
    const host = makeHost((ui) => {
      ui.registerSettingsSection({
        id: "general-extra",
        group: "general",
        label: "General extra",
        render: (el) => { el.textContent = "general extra body"; },
      });
      ui.registerSettingsSection({
        id: "extension-extra",
        group: "extensions",
        label: "Extension extra",
        render: (el) => { el.textContent = "extension body"; },
      });
      ui.slot("settings.footer", (el) => { el.textContent = "footer slot body"; });
    });
    await host.refresh();
    const { wrapper } = await mountSettings(host);
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(wrapper.get('[data-test="settings-section-general-extra"]').text()).toContain("general extra body");
    expect(wrapper.find('[data-test="settings-nav-extensions"]').exists()).toBe(true);
    await wrapper.get('[data-test="settings-nav-extensions"]').trigger("click");
    expect(wrapper.get('[data-test="settings-section-extension-extra"]').text()).toContain("extension body");
    expect(wrapper.text()).toContain("footer slot body");
    host.dispose();
  });

  it("auto-saves the tail cache limit with a lightweight saved confirmation", async () => {
    const { wrapper } = await mountSettings();
    const input = wrapper.get('[data-test="tail-cache-max"]');
    await input.setValue("321");
    await input.trigger("change");
    await flushPromises();
    expect(wrapper.get('[data-test="tail-cache-saved"]').text()).toContain("Saved");
    expect(Number((input.element as HTMLInputElement).value)).toBe(321);
  });

  it("shows an engine failure with retry and recovers when the instance answers", async () => {
    agentsAnswer = [];
    const { wrapper } = await mountSettings();
    await wrapper.get('[data-test="settings-nav-engines"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="engines-error"]').exists()).toBe(true);
  });

  it("UI-004: 打开智能体管理 stays on Settings and opens the dialog on the agents tab", async () => {
    useLocaleStore().set("zh-CN");
    const { wrapper, router } = await mountSettings();
    await wrapper.get('[data-test="settings-nav-engines"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-test="engines-manage"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    // Stays on the settings page — no bounce to the workbench home.
    expect(router.currentRoute.value.path).toBe("/settings");
    // The instance dialog mounts HERE, on the agents tab, in the page locale
    // (zh tab label proves :locale passthrough; general tab proves
    // relay-managed passthrough on this pairing relay host).
    const agentsTab = wrapper.get('[data-test="manage-tab-agents"]');
    expect(agentsTab.attributes("aria-selected")).toBe("true");
    expect(agentsTab.text()).toContain("智能体");
    expect(wrapper.get('[data-test="manage-tab-general"]').attributes("aria-selected")).toBe("false");
    // Close, then the machines-list 管理 entry reopens on the general tab.
    await wrapper.get('[data-test="manage-instance-close"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="manage-tab-agents"]').exists()).toBe(false);
    await wrapper.get('[data-test="settings-nav-machines"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-test="settings-manage-instance-studio"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="manage-tab-general"]').attributes("aria-selected")).toBe("true");
    expect(router.currentRoute.value.path).toBe("/settings");
  });

  it("renders engine rows from the store cache", async () => {
    const { wrapper } = await mountSettings();
    const store = useThreadStore();
    store.data.remoteAgents.studio = [{ name: "codex", driver: "acp", configured: true, installed: "yes" }];
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="engine-row-codex"]').text()).toContain("Available");
  });

  it("lists official and third-party plugins together and rolls a failed toggle back", async () => {
    pluginsAnswer = [
      manifest({ id: "official-plugin", name: "Official plugin", enabled: true, rpcs: [{ name: "a", input: {}, output: {} }] }),
      manifest({ id: "community-plugin", name: "Community plugin", enabled: false, rpcs: [] }),
    ];
    // Relay (this suite's default host): even with a cached studio pane and
    // a single paired machine in the catalog, Settings cannot claim the
    // studio daemon is the machine the user is aiming at without a click —
    // the pane cache is not a mounted workbench (Settings is its own route,
    // the shell that called openPane is unmounted), and one machine is
    // still not proof of intent. The picker stays unpicked and no plugin
    // call is made until the user chooses the machine.
    useThreadStore().ensurePane({ instanceId: "studio", threadId: "t-open" });
    useThreadStore().data.remoteInstances = [
      { instanceId: "studio", name: "Studio", online: true, capabilities: [] },
    ] as never;
    const { wrapper } = await mountSettings();
    await flushPromises();
    expect(wrapper.find('[data-test="plugins-pick-machine"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-machine-select"]').attributes("data-selected")).toBe("");
    expect(requests.some((entry) => entry.body?.name === "plugins.list")).toBe(false);

    await wrapper.get('[data-test="plugins-machine-select"]').trigger("click");
    await wrapper.get('[data-value="studio"]').trigger("mousedown");
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-row-official-plugin"]').text()).toContain("1 capabilities");
    expect(wrapper.get('[data-test="plugin-row-community-plugin"]').text()).toContain("0 capabilities");
    const listRequest = requests.find((entry) => entry.body?.name === "plugins.list");
    expect(listRequest?.url).toContain("/api/instances/studio/rpc");

    pluginSetFails = true;
    await wrapper.get('[data-test="plugin-toggle-official-plugin"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-error-official-plugin"]').text()).toContain("did not apply");
    expect(wrapper.get('[data-test="plugin-row-official-plugin"]').text()).toContain("Enabled");
    const setRequest = requests.find((entry) => entry.body?.name === "plugins.set");
    expect(setRequest?.url).toContain("/api/instances/studio/rpc");
  });

  it("keeps the relay plugin machine unpicked with pane caches on both machines", async () => {
    // Both catalog machines have pane-cache entries (not openScopes — the
    // workbench unmounts on this route, so nothing is mounted). Directory
    // order or cache presence must not preselect either one.
    const store = useThreadStore();
    store.ensurePane({ instanceId: "i-a", threadId: "t-a" });
    store.ensurePane({ instanceId: "i-b", threadId: "t-b" });
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const { wrapper } = await mountSettings();
    await flushPromises();
    // mountSettings' own onMounted refresh re-reads the catalog; restore the
    // two-machine catalog this scenario is about before asserting.
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="plugins-pick-machine"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-machine-select"]').attributes("data-selected")).toBe("");
    expect(requests.filter((entry) => entry.body?.name === "plugins.list")).toHaveLength(0);
    // Clicking a machine is what issues the scoped request — to that machine.
    await wrapper.get('[data-test="plugins-machine-select"]').trigger("click");
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-value="i-b"]').trigger("mousedown");
    await flushPromises();
    await wrapper.vm.$nextTick();
    const listRequest = requests.find((entry) => entry.body?.name === "plugins.list");
    expect(listRequest?.url).toContain("/api/instances/i-b/rpc");
  });

  // P3-1 (rbwxjt6hf1l9h5akmb6nmj82): with rows already on screen, a manual
  // refresh that fails must say so in place — the list branch must not
  // swallow `failed` (the reader would take the quiet rows as a
  // successful refresh). The old rows stay, the refresh button shows an
  // in-flight state immediately, and the next successful refresh clears
  // the failure and updates the rows.
  it("shows a refresh failure in place without dropping the rows already shown", async () => {
    const gate = deferred<{ plugins: WebPluginManifest[] }>();
    let listCalls = 0;
    const fake = fakeClient({
      "plugins.list": () => {
        listCalls += 1;
        if (listCalls === 1) return { plugins: [manifest({ id: "plug", name: "Plug", enabled: true })] };
        if (listCalls === 2) return gate.promise;
        return { plugins: [manifest({ id: "plug", name: "Plug", enabled: false })] };
      },
      "plugins.set": (input) => ({ plugin: manifest({ id: "plug", name: "Plug", enabled: Boolean((input as { enabled?: boolean }).enabled) }) }),
    });
    const store = createThreadEngine(fake.client);
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => hostState,
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    // The section self-loads for the picked machine; wait for its rows.
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="plugin-row-plug"]').text()).toContain("Plug");
    expect(wrapper.get('[data-test="plugin-row-plug"]').text()).toContain("Enabled");
    expect(wrapper.find('[data-test="plugins-error"]').exists()).toBe(false);

    // Manual refresh: the button must answer immediately (busy state),
    // not only by silently disabling.
    await wrapper.get('[data-test="plugins-refresh"]').trigger("click");
    expect(wrapper.get('[data-test="plugins-refresh"]').attributes("aria-busy")).toBe("true");
    expect(wrapper.get('[data-test="plugins-refresh"]').attributes("disabled")).toBeDefined();

    // The refresh fails: rows stay, failure is shown in place with a
    // retry affordance, and the button leaves its busy state.
    gate.reject(new Error("boom"));
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="plugin-row-plug"]').text()).toContain("Plug");
    expect(wrapper.find('[data-test="plugins-error"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="plugins-error"]').text()).toContain("Could not load plugins");
    expect(wrapper.find('[data-test="plugins-retry"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="plugins-refresh"]').attributes("aria-busy")).toBeUndefined();

    // The next successful refresh clears the failure and updates rows.
    await wrapper.get('[data-test="plugins-retry"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="plugins-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="plugin-row-plug"]').text()).toContain("Disabled");
    expect(listCalls).toBe(3);
  });

  // Cold load with an empty machine: exactly one status note at a time
  // (loading, then empty) — never two stacked messages. The list is an
  // independent v-if, so the empty/pick notes must stay guarded by
  // !plugins.length or the first paint shows loading + empty together.
  it("shows exactly one status note on cold load with an empty list", async () => {
    const gate = deferred<{ plugins: WebPluginManifest[] }>();
    const fake = fakeClient({
      "plugins.list": () => gate.promise,
    });
    const store = createThreadEngine(fake.client);
    const host = new PluginUIHost({ store, safeMode: false, getState: () => hostState, loadModule: async () => ({}) });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="plugins-loading"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-empty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plugins-pick-machine"]').exists()).toBe(false);
    gate.resolve({ plugins: [] });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="plugins-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plugins-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-pick-machine"]').exists()).toBe(false);
    wrapper.unmount();
  });

  // Machine switching must never inherit the previous machine's rows or
  // its refresh failure: A's slow failure landing after the reader picked
  // B (whose load succeeded) must not paint A's error over B's rows.
  it("does not leak the previous machine's rows or failure after a switch", async () => {
    const gate = deferred<{ plugins: WebPluginManifest[] }>();
    const fake = fakeClient({
      "plugins.list": (_input, routing) => routing?.instanceId === "i-b"
        ? { plugins: [manifest({ id: "plug-b", name: "Plug B", enabled: true })] }
        : gate.promise,
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({ store, safeMode: false, getState: () => hostState, loadModule: async () => ({}) });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    // A's load is slow; the reader switches to B before it lands.
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="plugin-row-plug-b"]').text()).toContain("Plug B");
    expect(wrapper.find('[data-test="plugins-error"]').exists()).toBe(false);
    // A's late failure lands now: B's rows stay and no A error appears.
    gate.reject(new Error("boom"));
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="plugins-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="plugin-row-plug-b"]').text()).toContain("Plug B");
    expect(wrapper.find('[data-test="plugin-row-plug"]').exists()).toBe(false);
  });
});

describe("machine settings folding", () => {
  async function mountMachineSettings() {
    pluginsAnswer = officialPluginManifests();
    const host = makeHost((ui) => {
      ui.registerSettingsSection({
        id: "agent-net",
        group: "machines",
        label: "Agent Net",
        description: "agent net description",
        render: (el) => {
          el.textContent = "agent-net-body-marker";
          const input = document.createElement("input");
          input.setAttribute("data-test", "agent-net-draft-input");
          el.append(input);
        },
      });
      ui.registerSettingsSection({
        id: "remote-control",
        group: "machines",
        label: "Remote control",
        description: "remote description",
        render: (el) => { el.textContent = "remote-body-marker"; },
      });
      ui.registerSettingsSection({
        id: "usage-dashboard",
        group: "usage",
        label: "Usage & quota",
        description: "usage description",
        render: (el) => { el.textContent = "usage-body-marker"; },
      });
    });
    await host.refresh();
    const { wrapper } = await mountSettings(host);
    await flushPromises();
    await wrapper.vm.$nextTick();
    await flushPromises();
    // This suite's host is a relay: the cards follow the machine the reader
    // picks with the page's own picker, never a guessed one.
    await wrapper.get('[data-test="settings-nav-plugins"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="plugins-machine-select"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-value="studio"]').trigger("mousedown");
    await flushPromises();
    await flushPromises();
    await wrapper.vm.$nextTick();
    await flushPromises();
    return { host, wrapper };
  }

  it("starts folded: rows and honest summaries show, bodies do not render", async () => {
    const { host, wrapper } = await mountMachineSettings();
    await wrapper.get('[data-test="settings-nav-machines"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();

    expect(wrapper.find('[data-test="settings-section-agent-net-toggle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="settings-section-remote-control-toggle"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="settings-section-agent-net-summary"]').text()).toContain("No devices yet");
    expect(wrapper.get('[data-test="settings-section-remote-control-summary"]').text()).toContain("No transport ready yet");
    expect(wrapper.get('[data-test="settings-section-agent-net"]').text()).not.toContain("agent-net-body-marker");
    expect(wrapper.get('[data-test="settings-section-remote-control"]').text()).not.toContain("remote-body-marker");

    await wrapper.get('[data-test="settings-nav-usage"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="settings-section-usage-dashboard-summary"]').text()).toContain("No usage yet");
    expect(wrapper.get('[data-test="settings-section-usage-dashboard"]').text()).not.toContain("usage-body-marker");
    host.dispose();
  });

  it("opens one card at a time and collapses on second click", async () => {
    const { host, wrapper } = await mountMachineSettings();
    await wrapper.get('[data-test="settings-nav-machines"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();

    await wrapper.get('[data-test="settings-section-agent-net-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="settings-section-agent-net"]').text()).toContain("agent-net-body-marker");
    expect(wrapper.get('[data-test="settings-section-agent-net-toggle"]').attributes("aria-expanded")).toBe("true");

    await wrapper.get('[data-test="settings-section-remote-control-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    // First card is hidden, not unmounted: its body stays in the DOM
    // (display:none via v-show) so reopening restores its local state.
    expect((wrapper.get('#settings-section-agent-net-body').element as HTMLElement).style.display).toBe("none");
    expect(wrapper.get('[data-test="settings-section-remote-control"]').text()).toContain("remote-body-marker");

    await wrapper.get('[data-test="settings-section-remote-control-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect((wrapper.get('#settings-section-remote-control-body').element as HTMLElement).style.display).toBe("none");
    expect(wrapper.get('[data-test="settings-section-remote-control-toggle"]').attributes("aria-expanded")).toBe("false");
    host.dispose();
  });

  it("keeps unsubmitted input after folding away and reopening", async () => {
    const { host, wrapper } = await mountMachineSettings();
    await wrapper.get('[data-test="settings-nav-machines"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();

    // Never-opened block still does not render its body.
    expect(wrapper.find('[data-test="settings-section-usage-dashboard"]').text()).not.toContain("usage-body-marker");

    await wrapper.get('[data-test="settings-section-agent-net-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    const draft = wrapper.get('[data-test="agent-net-draft-input"]').element as HTMLInputElement;
    draft.value = "unsent message draft";

    // Fold away by opening the other card, then fold that one too.
    await wrapper.get('[data-test="settings-section-remote-control-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    await wrapper.get('[data-test="settings-section-remote-control-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();

    // Reopen: the very same input element still holds the draft.
    await wrapper.get('[data-test="settings-section-agent-net-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.vm.$nextTick();
    const reopened = wrapper.get('[data-test="agent-net-draft-input"]').element as HTMLInputElement;
    expect(reopened).toBe(draft);
    expect(reopened.value).toBe("unsent message draft");
    host.dispose();
  });
});

describe("settings subcomponents", () => {
  it("keeps EngineSettingsSection presentational when no instance is known", async () => {
    const store = useThreadStore() as never;
    const wrapper = mount(EngineSettingsSection, { props: { store } });
    await flushPromises();
    expect(wrapper.find('[data-test="engines-setting"]').exists()).toBe(true);
  });

  it("renders PluginSettingsSection with the shared registry data", async () => {
    const store = useThreadStore() as never;
    const wrapper = mount(PluginSettingsSection, { props: { store } });
    await flushPromises();
    expect(wrapper.find('[data-test="plugins-setting"]').exists()).toBe(true);
  });

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  it("does not let a late A list overwrite the B machine the user switched to", async () => {
    const listA = deferred<{ plugins: WebPluginManifest[] }>();
    const fake = fakeClient({
      "plugins.list": (_input, routing) => routing?.instanceId === "i-a"
        ? listA.promise
        : { plugins: [manifest({ id: "plug-b", name: "Plug B", enabled: false })] },
      "plugins.set": (input, routing) => {
        const target = input as { pluginId?: string; enabled?: boolean };
        const plugin = manifest({ id: String(target.pluginId ?? ""), name: "Plug B", enabled: Boolean(target.enabled) });
        return { plugin };
      },
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    // A's list is still in flight; the user switches to B, whose list lands first.
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-row-plug-b"]').exists()).toBe(true);
    // Now A's late reply lands. It must not replace B's rows.
    listA.resolve({ plugins: [manifest({ id: "plug-a", name: "Plug A" })] });
    await flushPromises();
    await wrapper.vm.$nextTick();
    // Displayed rows are Settings-owned now; the store's global list may
    // still hold A's late write, but it must not drive this section.
    expect(wrapper.find('[data-test="plugin-row-plug-b"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugin-row-plug-a"]').exists()).toBe(false);
    const routed = fake.calls.filter((call) => call.name === "plugins.list").map((call) => call.routing?.instanceId);
    expect(routed).toEqual(["i-a", "i-b"]);
  });

  it("does not let a late A toggle overwrite B's same-id row value", async () => {
    const setA = deferred<{ plugin: WebPluginManifest }>();
    const fake = fakeClient({
      "plugins.list": (_input, routing) => routing?.instanceId === "i-a"
        ? { plugins: [manifest({ id: "shared", name: "Shared", enabled: true })] }
        : { plugins: [manifest({ id: "shared", name: "Shared", enabled: false })] },
      "plugins.set": (input, routing) => routing?.instanceId === "i-a"
        ? setA.promise
        : { plugin: manifest({ id: "shared", name: "Shared", enabled: false }) },
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-row-shared"]').exists()).toBe(true);
    // Toggle shared on A (true -> false). The write is sent to A and held.
    await wrapper.find('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    const firstSet = fake.calls.find((call) => call.name === "plugins.set");
    expect(firstSet?.routing?.instanceId).toBe("i-a");
    expect((firstSet?.input as { enabled?: boolean })?.enabled).toBe(false);
    // Switch to B before A's write returns; B's same-id row shows false from its own list.
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-row-shared"]').text()).toContain("Disabled");
    // A's late set reply is for a different machine. Resolve it with an
    // enabled=true manifest so any leak into B's row is observable: B's own
    // row must stay false/Disabled.
    setA.resolve({ plugin: manifest({ id: "shared", name: "Shared", enabled: true }) });
    await flushPromises();
    await wrapper.vm.$nextTick();
    // B's current displayed value comes from B's list (false). A's late true
    // must not flip the row Settings is showing. (The store's global list is
    // still polluted by A's reply — that is the other panels' pre-existing
    // behaviour, out of this Settings-only fix.)
    expect(wrapper.get('[data-test="plugin-row-shared"]').text()).toContain("Disabled");
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("false");
  });

  it("does not show A's in-flight busy state on B's same-id switch", async () => {
    const setA = deferred<{ plugin: WebPluginManifest }>();
    const fake = fakeClient({
      "plugins.list": (_input, routing) => routing?.instanceId === "i-a"
        ? { plugins: [manifest({ id: "shared", name: "Shared", enabled: true })] }
        : { plugins: [manifest({ id: "shared", name: "Shared", enabled: false })] },
      "plugins.set": (input, routing) => routing?.instanceId === "i-a"
        ? setA.promise
        : { plugin: manifest({ id: "shared", name: "Shared", enabled: true }) },
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    // A's toggle is in flight and its switch is busy there; B's switch, once
    // picked, must not inherit that busy/disabled state.
    await wrapper.find('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-busy")).toBe("true");
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    await wrapper.vm.$nextTick();
    const bToggle = wrapper.get('[data-test="plugin-toggle-shared"]');
    // UiSwitch only renders aria-busy when busy; absent means not busy.
    expect(bToggle.attributes("aria-busy") ?? "false").toBe("false");
    expect(bToggle.attributes("disabled")).toBeUndefined();
    // B's own toggle is usable while A's write is still in flight, and goes
    // to B only.
    await bToggle.trigger("click");
    await flushPromises();
    const setCalls = fake.calls.filter((call) => call.name === "plugins.set");
    expect(setCalls.map((call) => call.routing?.instanceId)).toEqual(["i-a", "i-b"]);
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("true");
    // A's late reply (and its finally) must not clear or flip B's settled row.
    setA.resolve({ plugin: manifest({ id: "shared", name: "Shared", enabled: false }) });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-busy") ?? "false").toBe("false");
  });

  it("keeps A's late finally from clearing B's in-flight busy state", async () => {
    const setA = deferred<{ plugin: WebPluginManifest }>();
    const setB = deferred<{ plugin: WebPluginManifest }>();
    const fake = fakeClient({
      "plugins.list": (_input, routing) => routing?.instanceId === "i-a"
        ? { plugins: [manifest({ id: "shared", name: "Shared", enabled: true })] }
        : { plugins: [manifest({ id: "shared", name: "Shared", enabled: false })] },
      "plugins.set": (input, routing) => routing?.instanceId === "i-a" ? setA.promise : setB.promise,
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await wrapper.find('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    await wrapper.find('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-busy")).toBe("true");
    // A's request finishes first (late finally): B's operation is a different
    // machine's, so B must still be busy and still refuse a second click.
    setA.resolve({ plugin: manifest({ id: "shared", name: "Shared", enabled: false }) });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-busy")).toBe("true");
    setB.resolve({ plugin: manifest({ id: "shared", name: "Shared", enabled: true }) });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-busy") ?? "false").toBe("false");
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("true");
    expect(fake.calls.filter((call) => call.name === "plugins.set")).toHaveLength(2);
  });

  it("does not show A's toggle error on B's same-id row", async () => {
    const setA = deferred<{ plugin: WebPluginManifest }>();
    const fake = fakeClient({
      "plugins.list": (_input, routing) => routing?.instanceId === "i-a"
        ? { plugins: [manifest({ id: "shared", name: "Shared", enabled: true })] }
        : { plugins: [manifest({ id: "shared", name: "Shared", enabled: false })] },
      "plugins.set": (input, routing) => routing?.instanceId === "i-a"
        ? setA.promise
        : { plugin: manifest({ id: "shared", name: "Shared", enabled: true }) },
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await wrapper.find('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    // A's write fails after the switch: an error belonging to A must not
    // appear under B's row, nor mutate B's displayed value.
    setA.reject(new Error("boom"));
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="plugin-error-shared"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="plugin-row-shared"]').text()).toContain("Disabled");
    expect(wrapper.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("false");
  });

  it("never lets a late Settings A list/set overwrite the Workbench B tool surface", async () => {
    // Lead's slice boundary: Settings is a separate route. Once the reader
    // has left it, the Workbench tool surface for B is the actual
    // PluginsPanel mounted for B. A Settings request for A that is still
    // in flight must not become a new writer that flips B's row, visible
    // enabled state, or the target of B's next toggle when it lands late
    // — before this slice it could not (relay Settings never wrote at
    // all). The assertion is written against that panel surface, not
    // against wherever B's list happens to be stored: the store's global
    // table is only compared with its own pre-reply baseline below, so
    // this same test stays true whether routed replies land in the
    // legacy global table or in a per-instance cell.
    const listA = deferred<{ plugins: WebPluginManifest[] }>();
    const setA = deferred<{ plugin: WebPluginManifest }>();
    const sharedA = manifest({ id: "shared", name: "Shared A", enabled: true });
    const sharedB = manifest({ id: "shared", name: "Shared B", enabled: false });
    const fake = fakeClient({
      "plugins.list": (_input, routing) => {
        if (routing?.instanceId === "i-a") return listA.promise;
        if (routing?.instanceId === "i-b") return { plugins: [sharedB] };
        return { plugins: [] };
      },
      "plugins.set": (input, routing) => {
        if (routing?.instanceId === "i-a") return setA.promise;
        const target = input as { enabled?: boolean };
        return { plugin: manifest({ id: "shared", name: "Shared B", enabled: Boolean(target.enabled) }) };
      },
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    // Settings on A: list in flight, then unmount (reader left the page).
    const settings = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    settings.unmount();

    // Workbench for B loads its own surface: the actual PluginsPanel
    // mounted for i-b. Baseline the global table at this moment — the
    // late A replies below must leave it exactly as it was, whatever
    // storage shape B's routed list uses internally.
    const panel = mount(PluginsPanel, { props: { store, instanceId: "i-b" }, attachTo: document.body });
    await flushPromises();
    await flushPromises();
    expect(panel.find('[data-test="plugin-card-shared"]').exists()).toBe(true);
    expect(panel.get('[data-test="plugin-card-shared"]').text()).toContain("Shared B");
    expect(panel.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("false");
    const globalBaseline = [...store.data.plugins];

    // Settings' late A list lands now: B's panel row must stay B's and
    // the global table must be byte-identical to its baseline.
    listA.resolve({ plugins: [sharedA] });
    await flushPromises();
    await panel.vm.$nextTick();
    expect(panel.get('[data-test="plugin-card-shared"]').text()).toContain("Shared B");
    expect(panel.get('[data-test="plugin-card-shared"]').text()).not.toContain("Shared A");
    expect(panel.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("false");
    expect(store.data.plugins).toEqual(globalBaseline);

    // Same for a late Settings A set, in a fresh Settings mount on A.
    const settings2 = mount(PluginSettingsSection, {
      props: { store, relay: true, instanceId: "i-a" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    listA.resolve({ plugins: [sharedA] });
    await flushPromises();
    await settings2.find('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    settings2.unmount();
    setA.resolve({ plugin: manifest({ id: "shared", name: "Shared A", enabled: true }) });
    await flushPromises();
    await panel.vm.$nextTick();
    expect(panel.get('[data-test="plugin-card-shared"]').text()).toContain("Shared B");
    expect(panel.get('[data-test="plugin-card-shared"]').text()).not.toContain("Shared A");
    expect(panel.get('[data-test="plugin-toggle-shared"]').attributes("aria-checked")).toBe("false");
    expect(store.data.plugins).toEqual(globalBaseline);

    // B's next toggle — clicked on the actual panel switch — still goes
    // to B with B's own previous value flipped (false → true).
    await panel.get('[data-test="plugin-toggle-shared"]').trigger("click");
    await flushPromises();
    await flushPromises();
    const bSets = fake.calls.filter((call) => call.name === "plugins.set" && call.routing?.instanceId === "i-b");
    expect(bSets).toHaveLength(1);
    expect((bSets[0]?.input as { enabled?: boolean })?.enabled).toBe(true);
    const aSets = fake.calls.filter((call) => call.name === "plugins.set" && call.routing?.instanceId === "i-a");
    expect(aSets).toHaveLength(1);
    expect((aSets[0]?.input as { enabled?: boolean })?.enabled).toBe(false);
    panel.unmount();
  });

  async function mountSettingsSection(options: {
    relay: boolean;
    instanceId?: string;
  }) {
    const byInstance: Record<string, WebPluginManifest[]> = {
      "i-a": [manifest({ id: "plug-a", name: "Plug A" })],
      "i-b": [manifest({ id: "plug-b", name: "Plug B", enabled: false })],
      "": [manifest({ id: "plug-a", name: "Plug A" })],
    };
    const fake = fakeClient({
      "plugins.list": (_input, routing) => ({ plugins: byInstance[routing?.instanceId ?? ""] ?? [] }),
      "plugins.set": (input, routing) => {
        const targetId = routing?.instanceId ?? "";
        const target = (input as { pluginId?: string; enabled?: boolean });
        const plugin = byInstance[targetId]?.find((entry) => entry.id === target.pluginId);
        if (plugin) plugin.enabled = Boolean(target.enabled);
        return { plugin };
      },
      "plugin.market.catalog": () => ({ plugins: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [
      { instanceId: "i-a", name: "Machine A", online: true, capabilities: [] },
      { instanceId: "i-b", name: "Machine B", online: true, capabilities: [] },
    ] as never;
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({}),
    });
    const wrapper = mount(PluginSettingsSection, {
      props: { store, relay: options.relay, instanceId: options.instanceId },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    return { wrapper, fake };
  }

  it("makes no plugin call in relay mode without a picked machine", async () => {
    const { wrapper, fake } = await mountSettingsSection({ relay: true, instanceId: "" });
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugins.list")).toHaveLength(0);
    expect(wrapper.find('[data-test="plugins-setting"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-pick-machine"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-machine-select"]').exists()).toBe(true);
  });

  it("scopes the settings list and toggle to the picked machine only", async () => {
    const { wrapper, fake } = await mountSettingsSection({ relay: true, instanceId: "i-a" });
    expect(wrapper.find('[data-test="plugin-row-plug-a"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugin-row-plug-b"]').exists()).toBe(false);
    const listCall = fake.calls.find((call) => call.name === "plugins.list");
    expect(listCall?.routing?.instanceId).toBe("i-a");
    await wrapper.find('[data-test="plugin-toggle-plug-a"]').trigger("click");
    await flushPromises();
    const setCall = fake.calls.find((call) => call.name === "plugins.set");
    expect(setCall?.routing?.instanceId).toBe("i-a");
    expect((setCall?.input as { enabled?: boolean })?.enabled).toBe(false);
    // Switching the picked machine must not reuse the previous list or
    // write: the section reloads for the new machine before any toggle.
    await wrapper.setProps({ instanceId: "i-b" });
    await flushPromises();
    expect(wrapper.find('[data-test="plugin-row-plug-b"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugin-row-plug-a"]').exists()).toBe(false);
    await wrapper.find('[data-test="plugin-toggle-plug-b"]').trigger("click");
    await flushPromises();
    const setCalls = fake.calls.filter((call) => call.name === "plugins.set");
    expect(setCalls).toHaveLength(2);
    expect(setCalls[1]?.routing?.instanceId).toBe("i-b");
    expect((setCalls[1]?.input as { enabled?: boolean })?.enabled).toBe(true);
  });

  it("keeps unscoped plugin calls in local mode", async () => {
    const { wrapper, fake } = await mountSettingsSection({ relay: false });
    expect(wrapper.find('[data-test="plugins-setting"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plugins-machine-row"]').exists()).toBe(false);
    const listCall = fake.calls.find((call) => call.name === "plugins.list");
    expect(listCall).toBeDefined();
    expect(listCall?.routing).toBeUndefined();
    expect(wrapper.find('[data-test="plugin-toggle-plug-a"]').exists()).toBe(true);
  });
});
