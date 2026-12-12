// Product-entry isolation for the per-instance plugin directory:
// - Relay (host mode relay): scoped panels read/write only their own
//   confirmed cell; a sourceless pluginStates event from another
//   instance must not decide this pane's attachments.
// - Direct local (host mode local): global table + live events keep
//   applying to the current row exactly as before.
// - Account switch (setRecentNamespace): per-instance cells are
//   account-owned; a late list/set from the previous account must not
//   repopulate the new account's directory.
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, deferred } from "./helpers";
import FilesPanel from "../../components/FilesPanel.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import { adapterFor } from "../../thread/kind-adapters";

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

const manifest = (id: string, enabled = true) => ({ id, name: id, version: "1", enabled, revision: 1, rpcs: [] });

// fakeClient handlers receive (input, routing). Mirror that here.
type Handler = (input: unknown, routing?: { instanceId?: string }) => unknown;

function makeStore(handlers: Record<string, Handler>, hostMode: "local" | "relay") {
  const fake = fakeClient({
    "plugins.list": handlers["plugins.list"] ?? (() => ({ plugins: [] })),
    "plugins.set": handlers["plugins.set"] ?? ((input: unknown) => ({ plugin: manifest((input as { pluginId: string }).pluginId, (input as { enabled: boolean }).enabled) })),
  } as never);
  // Attach a confirmed host config source (existing client.config contract).
  (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

describe("product entries: relay vs direct-local", () => {
  it("① relay: FilesPanel reads only B cell; enabling writes scoped B and UI recovers", async () => {
    const setRoutings: Array<{ instanceId?: string }> = [];
    const { fake, store } = makeStore({
      "plugins.list": (_i, r) => r?.instanceId === "B"
        ? { plugins: [manifest("plugin-files-explorer", false), manifest("plugin-git", false)] }
        : { plugins: [manifest("plugin-files-explorer", true), manifest("plugin-git", true)] },
      "plugins.set": (input, r) => { setRoutings.push(r ?? {}); return { plugin: manifest((input as { pluginId: string }).pluginId, (input as { enabled: boolean }).enabled) }; },
    }, "relay");
    await store.listPlugins({ instanceId: "A" });
    await store.listPlugins({ instanceId: "B" });
    const wrapper = mount(FilesPanel, {
      props: { store, scope: { instanceId: "B", threadId: "t1" } },
      attachTo: document.body,
    });
    await flushPromises();
    expect(store.pluginsForInstance("B").find((p) => p.id === "plugin-files-explorer")?.enabled).toBe(false);
    // Enabling from this panel's scope must route to B only.
    await store.setPlugin("plugin-files-explorer", true, undefined, { instanceId: "B" });
    expect(setRoutings.at(-1)?.instanceId).toBe("B");
    expect(store.pluginsForInstance("B").find((p) => p.id === "plugin-files-explorer")?.enabled).toBe(true);
    expect(store.pluginsForInstance("A").find((p) => p.id === "plugin-files-explorer")?.enabled).toBe(true);
    void fake;
    wrapper.unmount();
  });

  it("① direct-local: scope present but host local -> global table + live event still drive the row", async () => {
    const { store } = makeStore({
      "plugins.list": () => ({ plugins: [manifest("plugin-files-explorer", true)] }),
    }, "local");
    await store.listPlugins();
    const wrapper = mount(FilesPanel, {
      props: { store, scope: { instanceId: "local", threadId: "t1" } },
      attachTo: document.body,
    });
    await flushPromises();
    // Live sourceless event flips the global row; direct-local panel follows.
    store.ingest({ type: "plugin.changed", pluginId: "plugin-files-explorer", enabled: false, revision: 9 } as never);
    await flushPromises();
    expect(store.data.plugins.find((p) => p.id === "plugin-files-explorer")?.enabled).toBe(false);
    wrapper.unmount();
  });

  it("② relay attachments: sourceless event for another instance does not disable this pane", async () => {
    const { store } = makeStore({
      "plugins.list": (_i, r) => ({ plugins: [manifest("plugin-attachments", r?.instanceId === "B")] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    }, "relay");
    await store.listPlugins({ instanceId: "B" });
    const scopeB = { instanceId: "B", threadId: "t1" };
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), store, scope: scopeB, draftKey: "B:t1" },
      attachTo: document.body,
    });
    await flushPromises();
    const attachBtn = () => document.querySelector('[data-test="thread-composer-attach"]');
    const before = attachBtn() !== null;
    // Sourceless event (as broadcast by another instance) disables globally today.
    store.ingest({ type: "plugin.changed", pluginId: "plugin-attachments", enabled: false, revision: 5 } as never);
    await flushPromises();
    const afterEvent = attachBtn() !== null;
    console.log("ATTACH relay B cell enabled=true; beforeEvent=", before, "afterSourcelessEvent=", afterEvent);
    // Relay pane must keep its own confirmed directory answer.
    expect(afterEvent).toBe(before);
    wrapper.unmount();
  });

  it("PluginsPanel same-mount A->B loads B scope when B cell was empty", async () => {
    const { fake, store } = makeStore({
      "plugins.list": (_i, r) => r?.instanceId === "B"
        ? { plugins: [manifest("only-b", true)] }
        : { plugins: [manifest("only-a", true)] },
      "settings.get": () => { throw Object.assign(new Error("unset"), { status: 404 }); },
      "plugin.market.catalog": () => ({ plugins: [] }),
    }, "relay");
    void fake;
    const { default: PluginsPanel } = await import("../../thread/PluginsPanel.vue");
    const wrapper = mount(PluginsPanel, {
      props: { store, instanceId: "A" },
      attachTo: document.body,
    });
    await flushPromises(); await flushPromises();
    expect(store.pluginsForInstance("A").map((p) => p.id)).toEqual(["only-a"]);
    await wrapper.setProps({ instanceId: "B" });
    await flushPromises(); await flushPromises();
    console.log("PANEL-SWITCH B cell=", store.pluginsForInstance("B").map((p) => p.id).join(","));
    expect(store.pluginsForInstance("B").map((p) => p.id)).toEqual(["only-b"]);
    expect(document.querySelector('[data-test="plugin-toggle-only-b"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("③ account switch A->B clears cells and drops late list/set writes", async () => {
    const gate = deferred<unknown>();
    const { store } = makeStore({
      "plugins.list": (_i, r) => r?.instanceId === "A"
        ? gate.promise.then(() => ({ plugins: [manifest("p1", true)] }))
        : { plugins: [manifest("p1", true)] },
    }, "relay");
    // A list still in flight behind the gate when the account switches.
    const inflight = store.listPlugins({ instanceId: "A" });
    store.setRecentNamespace("ns-a");
    await flushPromises();
    gate.resolve(undefined);
    await inflight.catch(() => {});
    console.log("ACCOUNT after switch+late A: B cell=", store.pluginsForInstance("B").length, "A cell=", store.pluginsForInstance("A").length);
    expect(store.pluginsForInstance("A")).toEqual([]);
    expect(store.pluginsForInstance("B")).toEqual([]);
  });
});
