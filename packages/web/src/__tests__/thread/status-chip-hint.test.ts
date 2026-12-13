// The `/status` chip's own hint is a second place that can promise the plugin
// handler. In a conversation pinned to the official handler, with the instance
// marker and a chip whose insert really is `/status`, the hint must say what
// this session runs — and nothing else about the chip may change.
import { describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest, type WorkbenchState, type WorkbenchUI } from "../../thread/plugin-ui";
import { quickActionActivations } from "../../thread/workbench-quick-actions";
import { createThreadEngine } from "../../thread/store";
import { threadText } from "../../thread/text";
import { fakeClient } from "./helpers";

const PLUGIN = "status-chip-plugin";
const OFFICIAL_COPY = threadText("statusRunsOfficial", "en");
const PLUGIN_COPY = "By the plugin replacement";

function workbenchState(): WorkbenchState {
  return { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" };
}

function manifest(): WebPluginManifest {
  return {
    id: PLUGIN, name: PLUGIN, version: "0.1.0", enabled: true, revision: 1, webRevision: 1,
    webAssetUrl: `/api/plugins/${PLUGIN}/web/asset.js`, rpcs: [],
  };
}

function store() {
  const fake = fakeClient({ "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }) });
  return createThreadEngine(fake.client);
}

/** A plugin taking over the /status chip through the public contract. */
async function chipHost(text: string, label = "/status plugin"): Promise<PluginUIHost> {
  return hostRegistering([{ id: "core:status", label, text, description: PLUGIN_COPY, priority: 20 }]);
}

/** Any plugin chip registered through the same public contract. */
async function hostRegistering(registrations: { id: string; label: string; text: string; description: string; priority?: number }[]): Promise<PluginUIHost> {
  const host = new PluginUIHost({
    store: store(),
    safeMode: false,
    getState: () => workbenchState(),
    loadModule: async () => ({
      activate(ui: WorkbenchUI) {
        for (const registration of registrations) ui.registerQuickAction(registration);
      },
    }),
  });
  await host.syncBuiltInPlugins(quickActionActivations());
  await host.sync([manifest()]);
  await flushPromises();
  return host;
}

function replacedCatalogRow(executor: "instance" | "official" = "instance") {
  return [{
    name: "/status",
    aliases: ["health"],
    description: "Plugin status pref",
    hasInput: false,
    executor,
  }];
}

/** A catalog row from a daemon that does not publish the executor marker. */
function legacyCatalogRow() {
  return [{ name: "/status", aliases: ["health"], description: "Plugin status pref", hasInput: false }];
}

function pinned() {
  return { settings: { composer: { commandDefaults: { "/status": "default" } } } };
}

function mountComposer(host: PluginUIHost, commands: { name: string; aliases: string[]; description: string; hasInput: boolean; executor?: "instance" | "official" }[], thread?: unknown) {
  return mount(ThreadComposer, {
    props: { adapter: adapterFor("session"), store: store(), draftKey: "i1:t1", commands, ...(thread === undefined ? {} : { thread }) },
    attachTo: document.body,
    global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
  });
}

function statusChip(wrapper: ReturnType<typeof mountComposer>) {
  return wrapper.find('[data-test="composer-quick-action"][data-action-id="core:status"]');
}

describe("the /status chip hint in a conversation pinned to official", () => {
  it("says this session uses the official handler instead of the plugin's promise", async () => {
    const host = await chipHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinned());
    const chip = statusChip(wrapper);
    expect(chip.exists()).toBe(true);
    const title = chip.attributes("title");
    expect(title).toContain(OFFICIAL_COPY);
    expect(title).not.toContain(PLUGIN_COPY);
    expect(chip.attributes("aria-label")).toBe(title);
    wrapper.unmount();
    host.dispose();
  });

  it("keeps the plugin recipe label, insert and no-send selection", async () => {
    const host = await chipHost("/status plugin", "/status 插件版");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinned());
    const chip = statusChip(wrapper);
    expect(chip.text()).toBe("/status 插件版");
    expect(chip.attributes("data-action-owner")).toBe(PLUGIN);

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await chip.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status plugin");
    expect(wrapper.emitted("send")).toBeUndefined();
    // Undo/pin affordances are untouched: the chooser is still offered when a
    // rival implementation exists.
    expect(wrapper.find('[data-test="composer-quick-action-choose"][data-action-id="core:status"]').exists()).toBe(true);
    wrapper.unmount();
    host.dispose();
  });

  it("leaves an inheriting conversation on the plugin's own copy", async () => {
    const host = await chipHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow(), { settings: {} });
    const title = statusChip(wrapper).attributes("title");
    expect(title).toContain(PLUGIN_COPY);
    expect(title).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  it("leaves the hint alone on a daemon without the executor marker", async () => {
    const host = await chipHost("/status plugin");
    const wrapper = mountComposer(host, legacyCatalogRow(), pinned());
    const title = statusChip(wrapper).attributes("title");
    expect(title).toContain(PLUGIN_COPY);
    expect(title).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  it("leaves the hint alone while the instance already runs the official handler", async () => {
    const host = await chipHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow("official"), pinned());
    const title = statusChip(wrapper).attributes("title");
    expect(title).toContain(PLUGIN_COPY);
    expect(title).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  it("leaves the hint alone when the chip does not insert /status", async () => {
    const host = await chipHost("/fleet status");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinned());
    const title = statusChip(wrapper).attributes("title");
    expect(title).toContain(PLUGIN_COPY);
    expect(title).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  it("keeps every other chip's hint untouched", async () => {
    const host = await chipHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinned());
    const help = wrapper.find('[data-test="composer-quick-action"][data-action-id="core:help"]');
    expect(help.exists()).toBe(true);
    expect(help.attributes("title")).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });
});

// A plugin may name its chip anything non-empty, and `constructor` / `toString`
// are ordinary names in Object.prototype. Reading the host's hint overrides
// with a plain index would then find an inherited function instead of nothing
// and print it as the chip's promise.
describe("a non-/status chip named like a prototype member", () => {
  for (const id of ["constructor", "toString"]) {
    it(`still shows its own description under the id ${id}`, async () => {
      const host = await hostRegistering([{ id, label: "/deploy now", text: "/deploy now", description: "Ships the app" }]);
      // Both conversations: the override map is empty here, which is exactly
      // the shape that used to leak an inherited key.
      for (const thread of [pinned(), { settings: {} }]) {
        const wrapper = mountComposer(host, replacedCatalogRow(), thread);
        const chip = wrapper.find(`[data-test="composer-quick-action"][data-action-id="${id}"]`);
        expect(chip.exists()).toBe(true);
        expect(chip.attributes("title")).toBe("/deploy now — Ships the app");
        expect(chip.attributes("aria-label")).toBe("/deploy now — Ships the app");
        // The chip still works: picking it fills its own insert and sends nothing.
        // (Drafts are cached per draft key across mounts, so start from empty.)
        const textarea = wrapper.get('[data-test="thread-composer-text"]');
        await textarea.setValue("");
        await chip.trigger("click");
        await nextTick();
        expect((textarea.element as HTMLTextAreaElement).value).toBe("/deploy now");
        expect(wrapper.emitted("send")).toBeUndefined();
        wrapper.unmount();
      }
      host.dispose();
    });
  }
});
