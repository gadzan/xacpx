// The third-party example is a real plugin directory (`examples/composer-quick-actions`),
// loaded here through the exact same `activate(ui)` contract a remote module uses.
import { activate as exampleActivate } from "../../examples/composer-quick-actions/web.mjs";
import { describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadComposer from "../components/ThreadComposer.vue";
import { adapterFor } from "../thread/kind-adapters";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest, type WorkbenchState, type WorkbenchUI } from "../thread/plugin-ui";
import { quickActionActivations } from "../thread/workbench-quick-actions";
import { QuickActionRegistry, QUICK_ACTION_LIMIT } from "../lib/quick-actions";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

const OFFICIAL = "xacpx.quick-actions-ui";
const EXAMPLE = "composer-quick-actions-example";
const OFFICIAL_IDS = ["core:status", "core:help", "core:plugins"];

function workbenchState(threadId: string | null = "t1"): WorkbenchState {
  return {
    safeMode: false,
    activeScope: threadId ? { instanceId: "i1", threadId } : null,
    activeView: null,
    locale: "en",
    theme: "light",
  };
}

function setupStore() {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
  });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

function exampleManifest(): WebPluginManifest {
  return {
    id: EXAMPLE,
    name: "Team shortcuts",
    version: "0.1.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: `/api/plugins/${EXAMPLE}/web/asset.js`,
    rpcs: [],
  };
}

function lateManifest(id: string): WebPluginManifest {
  return {
    id,
    name: id,
    version: "0.1.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: `/api/plugins/${id}/web/asset.js`,
    rpcs: [],
  };
}

function setupHost(options: { state?: WorkbenchState; module?: { activate: (ui: WorkbenchUI) => void }; safeMode?: boolean } = {}) {
  const { store } = setupStore();
  const state = options.state ?? workbenchState();
  const host = new PluginUIHost({
    store,
    safeMode: options.safeMode ?? false,
    getState: () => state,
    loadModule: async () => options.module ?? { activate: exampleActivate },
  });
  return host;
}

async function officialHost(options: { state?: WorkbenchState } = {}): Promise<PluginUIHost> {
  const host = setupHost(options);
  await host.syncBuiltInPlugins(quickActionActivations());
  return host;
}

describe("quick action registry", () => {
  it("lets a plugin take over an official id and restores it when unregistered", () => {
    const registry = new QuickActionRegistry();
    registry.register(OFFICIAL, { id: "core:help", label: "/help", text: "/help" }, 0);
    const undo = registry.register(EXAMPLE, { id: "core:help", label: "Team handbook", text: "/help" }, 10);
    expect(registry.list(workbenchState()).map((entry) => entry.label)).toEqual(["Team handbook"]);
    undo();
    expect(registry.list(workbenchState()).map((entry) => entry.label)).toEqual(["/help"]);
    expect(registry.list(workbenchState()).map((entry) => entry.pluginId)).toEqual([OFFICIAL]);
  });

  it("keeps one chip per id and orders by priority", () => {
    const registry = new QuickActionRegistry();
    registry.register(OFFICIAL, { id: "core:status", label: "/status", text: "/status" }, 0);
    registry.register(EXAMPLE, { id: "team:review", label: "Review the diff", text: "Review", priority: 20 }, 10);
    registry.register(EXAMPLE, { id: "team:standup", label: "Daily standup", text: "Standup", priority: 20 }, 10);
    const ids = registry.list(workbenchState()).map((entry) => entry.id);
    expect(ids).toEqual(["team:review", "team:standup", "core:status"]);
  });

  it("caps the row and hides only the entry whose predicate fails", () => {
    const registry = new QuickActionRegistry();
    for (let index = 0; index < QUICK_ACTION_LIMIT + 3; index += 1) {
      registry.register(OFFICIAL, { id: `core:${index}`, label: `chip ${index}`, text: `/x${index}` }, index);
    }
    registry.register(EXAMPLE, {
      id: "broken",
      label: "broken",
      text: "/broken",
      priority: 99,
      when: () => {
        throw new Error("predicate exploded");
      },
    }, 10);
    const listed = registry.list(workbenchState());
    expect(listed).toHaveLength(QUICK_ACTION_LIMIT);
    expect(listed.some((entry) => entry.id === "broken")).toBe(false);
    expect(listed[0]?.id).toBe(`core:${QUICK_ACTION_LIMIT + 2}`);
  });

  it("ignores unusable registrations instead of rendering an empty chip", () => {
    const registry = new QuickActionRegistry();
    const undo = registry.register(OFFICIAL, { id: "", label: "", text: "" }, 0);
    expect(registry.list(workbenchState())).toHaveLength(0);
    expect(() => undo()).not.toThrow();
  });
});

describe("official and third-party chips share one contract", () => {
  it("registers the official recommended commands as built-in activations", async () => {
    const host = await officialHost();
    const actions = host.quickActionRegistry.list(host.getState());
    expect(actions.map((entry) => entry.id)).toEqual(OFFICIAL_IDS);
    expect(actions.every((entry) => entry.pluginId === OFFICIAL)).toBe(true);
    // Every chip writes a command the kernel already knows; nothing new is invented.
    expect(actions.every((entry) => entry.text.startsWith("/"))).toBe(true);
    host.dispose();
  });

  it("runs the third-party example through `activate(ui)` and reverts when it is disabled", async () => {
    const host = await officialHost();
    await host.sync([exampleManifest()]);
    await flushPromises();

    const withPlugin = host.quickActionRegistry.list(host.getState());
    expect(withPlugin.slice(0, 3).map((entry) => entry.id)).toEqual(["team:standup", "team:review", "core:help"]);
    const takeover = withPlugin.find((entry) => entry.id === "core:help");
    expect(takeover?.pluginId).toBe(EXAMPLE);
    expect(takeover?.label).toBe("Team handbook");

    // A real disable arrives as a refresh without this plugin in the catalog.
    await host.sync([]);
    const reverted = host.quickActionRegistry.list(host.getState());
    expect(reverted.map((entry) => entry.id)).toEqual(OFFICIAL_IDS);
    const restored = reverted.find((entry) => entry.id === "core:help");
    expect(restored?.pluginId).toBe(OFFICIAL);
    expect(restored?.label).toBe("/help");
    host.dispose();
  });

  it("applies the example's own predicate so another thread keeps the official chip", async () => {
    const withThread = await officialHost({ state: workbenchState("t1") });
    await withThread.sync([exampleManifest()]);
    await flushPromises();
    expect(withThread.quickActionRegistry.list(withThread.getState()).some((entry) => entry.id === "core:help" && entry.pluginId === EXAMPLE)).toBe(true);

    const withoutThread = await officialHost({ state: workbenchState(null) });
    await withoutThread.sync([exampleManifest()]);
    await flushPromises();
    const help = withoutThread.quickActionRegistry.list(withoutThread.getState()).find((entry) => entry.id === "core:help");
    expect(help?.pluginId).toBe(OFFICIAL);
    withThread.dispose();
    withoutThread.dispose();
  });

  it("registers nothing in safe mode", async () => {
    const host = setupHost({ safeMode: true });
    await host.syncBuiltInPlugins(quickActionActivations());
    expect(host.quickActionRegistry.list(host.getState())).toHaveLength(0);
    host.dispose();
  });
});

describe("slash menu discovery stays intact without recommended-command chips", () => {
  // A third-party plugin that takes over the official /status code through the
  // public quick-action contract still feeds the slash menu, even though no
  // chip row is rendered above the composer.
  async function statusTakeoverHost(text = "/status summary"): Promise<PluginUIHost> {
    const { store: hostStore } = setupStore();
    const host = new PluginUIHost({
      store: hostStore,
      safeMode: false,
      getState: () => workbenchState(),
      loadModule: async () => ({
        activate(ui: WorkbenchUI) {
          ui.registerQuickAction({
            id: "core:status",
            label: "Status summary",
            text,
            description: "Show status summary",
            priority: 20,
          });
        },
      }),
    });
    await host.syncBuiltInPlugins(quickActionActivations());
    await host.sync([lateManifest("status-summary-plugin")]);
    await flushPromises();
    return host;
  }

  async function mountSlashComposer(host: PluginUIHost, commands: Array<{ name: string; aliases: string[]; description: string; hasInput: boolean }>) {
    const { store } = setupStore();
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), store, draftKey: "i1:t1", commands },
      attachTo: document.body,
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    return wrapper;
  }

  async function commandItemTexts(wrapper: Awaited<ReturnType<typeof mountSlashComposer>>): Promise<string[]> {
    await vi.waitFor(() => {
      expect(wrapper.findAll('[data-test="thread-command-item"]').length).toBeGreaterThan(0);
    });
    return wrapper.findAll('[data-test="thread-command-item"]').map((item) => item.text());
  }

  it("shows the takeover implementation as the single /status row in the slash menu", async () => {
    const host = await statusTakeoverHost();
    const wrapper = await mountSlashComposer(host, [{ name: "/status", aliases: [], description: "Runtime status", hasInput: false }]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    const texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Show status summary")]);
    wrapper.unmount();
    host.dispose();
  });

  it("discovers the current /status implementation from the slash menu and fills the draft without sending", async () => {
    const host = await statusTakeoverHost();
    const wrapper = await mountSlashComposer(host, [{ name: "/status", aliases: [], description: "Runtime status", hasInput: false }]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    const texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Show status summary")]);
    await wrapper.findAll('[data-test="thread-command-item"]')[0]!.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status summary");
    expect(wrapper.emitted("send")).toBeUndefined();
    wrapper.unmount();
    host.dispose();
  });

  it("does not offer a second /status row for the runtime command when the quick action winner is discovered", async () => {
    const host = await statusTakeoverHost();
    const wrapper = await mountSlashComposer(host, [
      { name: "/status", aliases: [], description: "Runtime status", hasInput: false },
      { name: "/stats", aliases: [], description: "Stats", hasInput: false },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    const texts = await commandItemTexts(wrapper);
    expect(texts.filter((text) => text.includes("Show status summary"))).toHaveLength(1);
    expect(texts.filter((text) => text.includes("Runtime status"))).toHaveLength(0);
    expect(texts.some((text) => text.includes("/stats"))).toBe(true);
    wrapper.unmount();
    host.dispose();
  });

  it("keeps the runtime /status row when no quick action covers it", async () => {
    const { store: plainStore } = setupStore();
    const host = new PluginUIHost({
      store: plainStore,
      safeMode: false,
      getState: () => workbenchState(),
      loadModule: async () => ({ activate: exampleActivate }),
    });
    const wrapper = await mountSlashComposer(host, [{ name: "/status", aliases: [], description: "Runtime status", hasInput: false }]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    const texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Runtime status")]);
    wrapper.unmount();
    host.dispose();
  });

  it("never rewrites the /plugins hint, its alias, or its argument behaviour", async () => {
    const host = await officialHost();
    const wrapper = await mountSlashComposer(host, [
      { name: "/plugins", aliases: ["plugin"], description: "Manage plugins", hasInput: true },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');

    await textarea.setValue("/pl");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    let texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Manage plugins")]);
    expect(texts.join(" ")).not.toContain("/plugins list");

    await textarea.trigger("keydown", { key: "Tab" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/plugins ");
    expect(wrapper.emitted("send")).toBeUndefined();

    await textarea.setValue("/plugin");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Manage plugins")]);
    wrapper.unmount();
    host.dispose();
  });

  it("never rewrites an aliased command a plugin happens to share a first word with", async () => {
    const host = setupHost({
      module: {
        activate(ui: WorkbenchUI) {
          ui.registerQuickAction({ id: "ext:deploy", label: "Deploy now", text: "/deploy now", priority: 20 });
        },
      },
    });
    await host.sync([lateManifest("ext-deploy")]);
    await flushPromises();
    const wrapper = await mountSlashComposer(host, [
      { name: "/deploy", aliases: ["ship"], description: "Deploy the app", hasInput: true },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');

    await textarea.setValue("/de");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    let texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Deploy the app")]);

    await textarea.trigger("keydown", { key: "Tab" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/deploy ");
    expect(wrapper.emitted("send")).toBeUndefined();

    await textarea.setValue("/sh");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Deploy the app")]);
    wrapper.unmount();
    host.dispose();
  });
  it("ignores a core:status winner whose text is not the /status command", async () => {
    const host = await statusTakeoverHost("/help me");
    const wrapper = await mountSlashComposer(host, [
      { name: "/status", aliases: [], description: "Runtime status", hasInput: false },
      { name: "/help", aliases: [], description: "Runtime help", hasInput: false },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    expect(await commandItemTexts(wrapper)).toEqual([expect.stringContaining("Runtime status")]);

    await textarea.setValue("/he");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    await vi.waitFor(() => {
      expect(wrapper.findAll('[data-test="thread-command-item"]').map((item) => item.text())).toEqual([expect.stringContaining("Runtime help")]);
    });
    wrapper.unmount();
    host.dispose();
  });

  it("keeps the /status row's aliases and exact-command submit semantics", async () => {
    const host = await statusTakeoverHost();
    const wrapper = await mountSlashComposer(host, [
      { name: "/status", aliases: ["health"], description: "Runtime status", hasInput: false },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/heal");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    expect(await commandItemTexts(wrapper)).toEqual([expect.stringContaining("Show status summary")]);

    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    await commandItemTexts(wrapper);
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status summary");
    expect(wrapper.emitted("send")).toBeUndefined();
    wrapper.unmount();
    host.dispose();
  });

  it("normalizes a leading-whitespace /status text for matching and filling", async () => {
    const host = await statusTakeoverHost("  /status summary");
    const wrapper = await mountSlashComposer(host, [
      { name: "/status", aliases: [], description: "Runtime status", hasInput: false },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    expect(await commandItemTexts(wrapper)).toEqual([expect.stringContaining("Show status summary")]);
    await wrapper.findAll('[data-test="thread-command-item"]')[0]!.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status summary");
    expect(wrapper.emitted("send")).toBeUndefined();
    wrapper.unmount();
    host.dispose();
  });

  it("keeps the kernel description when the official winner inserts the bare /status", async () => {
    const host = await officialHost();
    const wrapper = await mountSlashComposer(host, [
      { name: "/status", aliases: ["health"], description: "Kernel status v2", hasInput: false },
    ]);
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/st");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    const texts = await commandItemTexts(wrapper);
    expect(texts).toEqual([expect.stringContaining("Kernel status v2")]);
    expect(texts.join(" ")).not.toContain("Show the bound thread");

    // Partial input + Enter only fills; the exact token keeps Enter-to-send.
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status");
    expect(wrapper.emitted("send")).toBeUndefined();
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(wrapper.emitted("send")?.[0]?.[0]).toMatchObject({ text: "/status" });
    wrapper.unmount();
    host.dispose();
  });
  it("never turns a plain phrase or a double-slash text into the /status command row", async () => {
    for (const text of ["status update", "//status summary"]) {
      const host = await statusTakeoverHost(text);
      const wrapper = await mountSlashComposer(host, [
        { name: "/status", aliases: [], description: "Runtime status", hasInput: false },
      ]);
      const textarea = wrapper.get('[data-test="thread-composer-text"]');
      await textarea.setValue("/st");
      (textarea.element as HTMLTextAreaElement).focus();
      await nextTick();
      const texts = await commandItemTexts(wrapper);
      expect(texts).toEqual([expect.stringContaining("Runtime status")]);
      expect(texts.join(" ")).not.toContain("Show status summary");
      wrapper.unmount();
      host.dispose();
    }
  });
});
