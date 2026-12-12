// The `/status` completion row is the only surface this slice corrects: in a
// conversation pinned to the official handler while the instance runs a
// replacement, the row's own text, aliases and send path stay exactly as they
// are, and only the description changes to say who answers here.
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

const PLUGIN = "status-summary-plugin";
const OFFICIAL_COPY = threadText("statusRunsOfficial", "en");
const PLUGIN_COPY = "Show status summary";

function workbenchState(): WorkbenchState {
  return { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" };
}

function pluginManifest(): WebPluginManifest {
  return {
    id: PLUGIN,
    name: PLUGIN,
    version: "0.1.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: `/api/plugins/${PLUGIN}/web/asset.js`,
    rpcs: [],
  };
}

function store() {
  const fake = fakeClient({ "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }) });
  return createThreadEngine(fake.client);
}

/** A plugin that takes over the /status chip through the public contract. */
async function takeoverHost(text: string): Promise<PluginUIHost> {
  const host = new PluginUIHost({
    store: store(),
    safeMode: false,
    getState: () => workbenchState(),
    loadModule: async () => ({
      activate(ui: WorkbenchUI) {
        ui.registerQuickAction({
          id: "core:status",
          label: "Status summary",
          text,
          description: PLUGIN_COPY,
          priority: 20,
        });
      },
    }),
  });
  await host.syncBuiltInPlugins(quickActionActivations());
  await host.sync([pluginManifest()]);
  await flushPromises();
  return host;
}

/** The catalog row an instance with a live replacement reports. */
function replacedCatalogRow(extra: Record<string, unknown> = {}) {
  return [{
    name: "/status",
    aliases: ["health"],
    description: "Plugin status pref",
    hasInput: false,
    executor: "instance" as const,
    ...extra,
  }];
}

function pinnedToOfficial() {
  return { settings: { composer: { commandDefaults: { "/status": "default" } } } };
}

function mountComposer(host: PluginUIHost, commands: ReturnType<typeof replacedCatalogRow>, thread?: unknown) {
  return mount(ThreadComposer, {
    props: { adapter: adapterFor("session"), store: store(), draftKey: "i1:t1", commands, ...(thread === undefined ? {} : { thread }) },
    attachTo: document.body,
    global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
  });
}

async function statusRow(wrapper: ReturnType<typeof mountComposer>) {
  const textarea = wrapper.get('[data-test="thread-composer-text"]');
  await textarea.setValue("/sta");
  (textarea.element as HTMLTextAreaElement).focus();
  await nextTick();
  await flushPromises();
  const item = wrapper.findAll('[data-test="thread-command-item"]')[0];
  return { textarea, item };
}

async function fillAndRow(wrapper: ReturnType<typeof mountComposer>, text: string) {
  const textarea = wrapper.get('[data-test="thread-composer-text"]');
  await textarea.setValue(text);
  (textarea.element as HTMLTextAreaElement).focus();
  await nextTick();
  await flushPromises();
  await vi.waitFor(() => {
    expect(wrapper.findAll('[data-test="thread-command-item"]').length).toBeGreaterThan(0);
  });
  return { textarea, item: wrapper.findAll('[data-test="thread-command-item"]')[0] };
}

describe("the /status row in a conversation pinned to the official handler", () => {
  it("says this conversation runs the official handler instead of the replacement's copy", async () => {
    const host = await takeoverHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinnedToOfficial());
    const { item } = await statusRow(wrapper);

    const text = item!.text();
    // The winner's own insert text and the catalog aliases survive untouched…
    expect(text).toContain("/status plugin");
    // …and only the description was corrected: neither the winner's copy nor
    // the catalog description may be read as this conversation's answer.
    expect(text).toContain(OFFICIAL_COPY);
    expect(text).not.toContain(PLUGIN_COPY);
    expect(text).not.toContain("Plugin status pref");
    wrapper.unmount();
    host.dispose();
  });

  it("keeps the same row text and fills the same draft without sending", async () => {
    const host = await takeoverHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinnedToOfficial());
    const { textarea, item } = await statusRow(wrapper);

    await item!.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status plugin");
    expect(wrapper.emitted("send")).toBeUndefined();
    wrapper.unmount();
    host.dispose();
  });

  it("corrects the row even when the winner inserts the bare command", async () => {
    const host = await takeoverHost("/status");
    const wrapper = mountComposer(host, replacedCatalogRow(), pinnedToOfficial());
    const { item } = await statusRow(wrapper);

    const text = item!.text();
    expect(text).toContain(OFFICIAL_COPY);
    // The catalog description belongs to the replacement, so it is not reused.
    expect(text).not.toContain("Plugin status pref");
    wrapper.unmount();
    host.dispose();
  });

  it("leaves a conversation with no preference on the plugin's own copy", async () => {
    const host = await takeoverHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow(), { settings: {} });
    const { item } = await statusRow(wrapper);

    const text = item!.text();
    expect(text).toContain("/status plugin");
    expect(text).toContain(PLUGIN_COPY);
    expect(text).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  it("says nothing extra when the catalog has no lawful executor marker", async () => {
    // A daemon that predates the marker: the preference alone is not evidence
    // that this instance is running a replacement, so the row is left as is.
    const host = await takeoverHost("/status plugin");
    const legacyRow = replacedCatalogRow();
    delete (legacyRow[0] as Record<string, unknown>).executor;
    const wrapper = mountComposer(host, legacyRow, pinnedToOfficial());
    const { item } = await statusRow(wrapper);

    const text = item!.text();
    expect(text).toContain("/status plugin");
    expect(text).toContain(PLUGIN_COPY);
    expect(text).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  it("leaves an instance already running the official handler alone", async () => {
    const host = await takeoverHost("/status plugin");
    const wrapper = mountComposer(host, replacedCatalogRow({ executor: "official" }), pinnedToOfficial());
    const { item } = await statusRow(wrapper);

    const text = item!.text();
    expect(text).toContain(PLUGIN_COPY);
    expect(text).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });

  // A replacement may be registered under a spelling with surrounding
  // whitespace (e.g. " /status "): the kernel canonicalizes it, so the row
  // is still the one canonical /status row. The claim must follow the same
  // canonical name, and exactly one row must survive.
  it("corrects a whitespace-spelled catalog /status row and keeps one row", async () => {
    const host = await takeoverHost("/status plugin");
    const catalog = [{ name: "  /STATUS  ", aliases: ["health"], description: "Plugin status pref", hasInput: false, executor: "instance" as const }];
    const wrapper = mountComposer(host, catalog, pinnedToOfficial());
    const { textarea } = await statusRow(wrapper);

    const items = wrapper.findAll('[data-test="thread-command-item"]');
    const statusRows = items.filter((item) => item.text().toLowerCase().includes("status"));
    expect(statusRows).toHaveLength(1);
    const text = statusRows[0]!.text();
    expect(text).toContain("/status plugin");
    expect(text).toContain(OFFICIAL_COPY);
    expect(text).not.toContain(PLUGIN_COPY);
    expect(text).not.toContain("Plugin status pref");

    // The insert text and the catalog aliases stay exactly as they were.
    await statusRows[0]!.trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/status plugin");
    expect(wrapper.emitted("send")).toBeUndefined();
    wrapper.unmount();
    host.dispose();
  });

  it("leaves a non-/status catalog row byte-for-byte as it arrived", async () => {
    const host = await takeoverHost("/status plugin");
    const catalog = [
      { name: "  /deploy  ", aliases: ["ship"], description: "Ship it", hasInput: false },
      { name: "  /STATUS  ", aliases: ["health"], description: "Plugin status pref", hasInput: false, executor: "instance" as const },
    ] as Parameters<typeof mountComposer>[1];
    const wrapper = mountComposer(host, catalog, pinnedToOfficial());
    // /ship reaches the ordinary row through its alias: its arrived spelling
    // (spaces included) is still what the row shows, and selecting it
    // inserts exactly that.
    const { textarea, item } = await fillAndRow(wrapper, "/ship");
    expect(item).toBeDefined();
    // The row label is `/` + the arrived name, so it starts with the two
    // leading spaces of "  /deploy  " and carries its trailing spaces.
    expect(item!.text()).toContain("Ship it");
    expect(item!.text().startsWith("/  /deploy  ")).toBe(true);
    await item!.trigger("click");
    await nextTick();
    // Insert is `/` + the arrived name — the leading-slash strip never ran
    // on this row, so the inserted text keeps its spaces verbatim.
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/  /deploy  ");
    expect(wrapper.emitted("send")).toBeUndefined();

    // The canonical /status row itself is still projected and corrected.
    await textarea.setValue("/sta");
    (textarea.element as HTMLTextAreaElement).focus();
    await nextTick();
    await flushPromises();
    const items = wrapper.findAll('[data-test="thread-command-item"]');
    const texts = items.map((entry) => entry.text());
    const statusRows = texts.filter((text) => text.toLowerCase().includes("status"));
    expect(statusRows).toHaveLength(1);
    expect(statusRows[0]).toContain(OFFICIAL_COPY);
    expect(statusRows[0]).toContain("/status plugin");
    wrapper.unmount();
    host.dispose();
  });

  it("leaves a whitespace-spelled row unchanged on a daemon without the marker", async () => {
    const host = await takeoverHost("/status plugin");
    const catalog: Array<Record<string, unknown>> = [{ name: "  /STATUS  ", aliases: ["health"], description: "Plugin status pref", hasInput: false }];
    const wrapper = mountComposer(host, catalog as never, pinnedToOfficial());
    const { item } = await statusRow(wrapper);

    expect(item!.text()).toContain(PLUGIN_COPY);
    expect(item!.text()).not.toContain(OFFICIAL_COPY);
    wrapper.unmount();
    host.dispose();
  });
});
