import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { ThreadKind } from "@ganglion/xacpx-relay-protocol";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import PluginSlot from "../../thread/PluginSlot.vue";
import { adapterFor, KIND_ADAPTERS } from "../../thread/kind-adapters";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import {
  fakeClient,
  makeEvent,
  makeRuntimeStatus,
  makeThread,
  makeTurn,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

beforeEach(() => setActivePinia(createPinia()));

const { kind: _groupKind, ...groupAdapter } = KIND_ADAPTERS.group;
const { kind: _directKind, ...directAdapter } = KIND_ADAPTERS.direct;
const { kind: _sessionKind, ...sessionAdapter } = KIND_ADAPTERS.session;

function manifest(): WebPluginManifest {
  return {
    id: "kind-plugin",
    name: "Kind plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/kind-plugin/web/asset.js",
    rpcs: [],
  };
}

function setupHost(activate: (ui: WorkbenchUI) => void) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const host = new PluginUIHost({
    store: createThreadEngine(fake.client),
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    loadModule: async () => ({ activate }),
  });
  return host;
}

describe("Thread kind component wiring", () => {
  it("renders plugin creation labels in the sidebar and restores built-ins after hot disable", async () => {
    const host = setupHost((ui) => {
      ui.registerThreadKind({
        kind: "direct",
        adapter: directAdapter,
        create: { label: "New bot" },
        priority: 5,
      });
      ui.registerThreadKind({
        kind: "session",
        adapter: sessionAdapter,
        create: false,
        priority: 5,
      });
    });
    await host.refresh();

    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "threads.list": () => ({
        items: [makeThread({ id: "unknown-thread", kind: "someday-kind" as ThreadKind, title: "Mystery" })],
      }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadSidebar, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="thread-kind-unknown-thread"]').text()).toBe("Thread");

    expect(wrapper.find('[data-test="thread-sidebar-new-i1"]').exists()).toBe(false);
    // Create lives behind the section-head `+` menu now; the plugin label
    // shows on the menu item once opened.
    expect(wrapper.find('[data-test="thread-create-direct"]').exists()).toBe(false);
    await wrapper.get('[data-test="sidebar-bots-create-trigger"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="thread-create-direct"]').text()).toContain("New bot");
    expect(wrapper.find('[data-test="thread-create-session"]').exists()).toBe(false);
    await wrapper.get('[data-test="sidebar-bots-create-trigger"]').trigger("click");
    await nextTick();

    await host.sync([]);
    await flushPromises();
    await wrapper.get('[data-test="sidebar-bots-create-trigger"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="thread-create-direct"]').text()).toContain("New Bot");
    expect(wrapper.find('[data-test="thread-sidebar-new-i1"]').exists()).toBe(true);
    host.dispose();
  });

  it("hides Bot and Group creation buttons disabled by the registry and restores them after hot disable", async () => {
    const host = setupHost((ui) => {
      ui.registerThreadKind({ kind: "direct", adapter: directAdapter, create: false, priority: 5 });
      ui.registerThreadKind({ kind: "group", adapter: groupAdapter, create: false, priority: 5 });
    });
    await host.refresh();

    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "threads.list": () => ({ items: [] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadSidebar, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();

    expect(wrapper.find('[data-test="thread-create-direct"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-create-group"]').exists()).toBe(false);

    await host.sync([]);
    await flushPromises();
    await wrapper.get('[data-test="sidebar-bots-create-trigger"]').trigger("click");
    expect(wrapper.find('[data-test="thread-create-direct"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-create-group"]').exists()).toBe(true);
    host.dispose();
  });

  it("switches an open ThreadHeader from a plugin adapter to the built-in one without remounting", async () => {
    const host = setupHost((ui) => {
      ui.registerThreadKind({
        kind: "group",
        adapter: {
          ...groupAdapter,
          capabilities: { ...groupAdapter.capabilities, participants: false },
          header: { ...groupAdapter.header, showParticipants: false },
        },
        priority: 10,
      });
    });
    const store = createThreadEngine(fakeClient({}).client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store,
        thread: makeThread({ id: "t1", kind: "group", title: "Crew" }),
        adapter: adapterFor("group"),
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);

    await host.refresh();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(false);

    await host.sync([]);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);
    host.dispose();
  });

  it("falls back inside a live ThreadPane when its provider is disabled", async () => {
    const host = setupHost((ui) => {
      ui.registerThreadKind({
        kind: "group",
        adapter: { ...groupAdapter, capabilities: { ...groupAdapter.capabilities, participants: false } },
      });
    });
    const store = createThreadEngine(fakeClient({}).client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", kind: "group", title: "Crew" });
    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);

    await host.refresh();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(false);

    await host.sync([]);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);
    host.dispose();
  });

  it("uses the first enabled creation entry for the topbar action", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "threads.list": () => ({ items: [] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(WorkbenchShell, { props: { store, autoLoad: false } });
    await flushPromises();
    const host = (wrapper.findComponent(PluginSlot).vm.$ as unknown as { provides: Record<symbol, unknown> })
      .provides[PLUGIN_UI_HOST_KEY] as PluginUIHost;
    host.kindRegistry.register({ kind: "session", adapter: sessionAdapter, create: false, priority: 20 }, "plugin.skin");
    host.kindRegistry.register({ kind: "direct", adapter: directAdapter, create: { label: "Bot" }, priority: 20 }, "plugin.bots");
    await nextTick();

    await wrapper.get('[data-test="workbench-new"]').trigger("click");
    expect(wrapper.get(".thread-dialog-title").text()).toBe("Bot");
  });

  it("keeps an unknown Thread readable with send and cancel using the generic adapter", async () => {
    const fake = fakeClient({
      "turns.send": (input) => ({
        turn: makeTurn((input as { threadId: string }).threadId),
        event: makeEvent("t1", 1),
      }),
      "turns.cancel": (input) => ({
        turn: makeTurn((input as { threadId: string }).threadId, { state: "terminal" }),
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", kind: "someday-kind" as ThreadKind, title: "Lab" });
    pane.turns = [makeTurn("t1")];

    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
    });
    expect(wrapper.get('[data-test="thread-title"]').text()).toBe("Lab");
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-composer-text"]').attributes("placeholder")).toBe("Message the thread…");

    await wrapper.get('[data-test="thread-composer-text"]').setValue("still works");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "turns.send")).toBe(true);

    await wrapper.get('[data-test="thread-composer-stop"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "turns.cancel")).toBe(true);
  });
});
