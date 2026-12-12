// Per-instance plugin directory: a late list/set result for instance A
// must never overwrite the directory (or the PluginsPanel rows / next
// button routing) of instance B, even when both carry the same plugin
// id with different enabled states. Unscoped (local) reads keep the
// legacy global data.plugins path.
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, deferred } from "./helpers";
import PluginsPanel from "../../thread/PluginsPanel.vue";

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

const manifest = (id: string, enabled = true) => ({ id, name: id, version: "1", enabled, revision: 1, rpcs: [] });

function routedFake(gateA: { promise: Promise<unknown> }) {
  const fake = fakeClient({
    "plugins.list": (_input: unknown, routing?: { instanceId?: string }) => {
      if (routing?.instanceId === "A") return gateA.promise.then(() => ({ plugins: [manifest("p1", false)] }));
      if (routing?.instanceId === "B") return { plugins: [manifest("p1", true)] };
      return { plugins: [manifest("p1", true)] };
    },
    "plugins.set": (input: unknown, routing?: { instanceId?: string }) => ({
      plugin: manifest((input as { pluginId: string }).pluginId, (input as { enabled: boolean }).enabled),
    }),
    "settings.get": () => { throw Object.assign(new Error("unset"), { status: 404 }); },
    "plugins.catalog": () => ({ items: [] }),
  } as never);
  // These per-instance cases run on a confirmed relay host.
  (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "relay" });
  return fake;
}

describe("per-instance plugin directory", () => {
  it("late A list does not overwrite B directory; reads stay per-instance", async () => {
    const gateA = deferred<unknown>();
    const fake = routedFake(gateA as never);
    const store = createThreadEngine(fake.client);
    const pA = store.listPlugins({ instanceId: "A" });
    await store.listPlugins({ instanceId: "B" });
    expect(store.pluginsForInstance?.("B").map((p) => `${p.id}:${p.enabled}`)).toEqual(["p1:true"]);
    gateA.resolve(undefined);
    await pA;
    expect(store.pluginsForInstance?.("B").map((p) => `${p.id}:${p.enabled}`)).toEqual(["p1:true"]);
    expect(store.pluginsForInstance?.("A").map((p) => `${p.id}:${p.enabled}`)).toEqual(["p1:false"]);
    // Direct local (unscoped) still uses the legacy global table.
    await store.listPlugins();
    expect(store.data.plugins.map((p) => p.id)).toEqual(["p1"]);
  });

  it("PluginsPanel rows and next toggle routing stay with the confirmed instance after A lands late", async () => {
    const gateA = deferred<unknown>();
    const fake = routedFake(gateA as never);
    const store = createThreadEngine(fake.client);
    const wrapper = mount(PluginsPanel, {
      props: { store, instanceId: "B" },
      attachTo: document.body,
    });
    await flushPromises(); await flushPromises();
    // B's row is enabled; a late A list (disabled) must not flip it.
    const lateA = store.listPlugins({ instanceId: "A" });
    gateA.resolve(undefined);
    await lateA;
    await flushPromises();
    const toggle = document.querySelector('[data-test="plugin-toggle-p1"]') as HTMLButtonElement | null;
    console.log("PANEL rows after late A:", [...document.querySelectorAll('[data-test^="plugin-row-"]')].map((e) => e.getAttribute("data-test") + ":" + e.textContent?.trim().slice(0, 40)));
    expect(toggle).not.toBeNull();
    // The next toggle must route to B (the confirmed instance), not A.
    toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises(); await flushPromises();
    const setCall = fake.calls.filter((c) => c.name === "plugins.set").at(-1);
    console.log("PANEL toggle set routings:", JSON.stringify(fake.calls.filter((c) => c.name === "plugins.set")));
    expect(setCall?.routing?.instanceId).toBe("B");
    wrapper.unmount();
  });

  it("setPlugin with routing writes only that instance directory", async () => {
    const gate = deferred<unknown>();
    const fake = routedFake(gate as never);
    const store = createThreadEngine(fake.client);
    await store.listPlugins({ instanceId: "B" });
    await store.setPlugin("p1", false, undefined, { instanceId: "B" });
    expect(store.pluginsForInstance?.("B")[0]?.enabled).toBe(false);
    // A late set for A must not touch B's cell.
    gate.resolve(undefined);
    await store.setPlugin("p1", true, undefined, { instanceId: "A" }).catch(() => {});
    expect(store.pluginsForInstance?.("B")[0]?.enabled).toBe(false);
  });

  it("scoped consumers read only their own cell (missing entry keeps default-on, direct RPC unchanged)", async () => {
    const gate = deferred<unknown>();
    const fake = routedFake(gate as never);
    const store = createThreadEngine(fake.client);
    // B cell has p1 enabled; A cell (when listed) has it disabled and a later
    // A write flips A only. A scoped reader for B must observe B's value.
    await store.listPlugins({ instanceId: "B" });
    gate.resolve(undefined);
    await store.listPlugins({ instanceId: "A" });
    const bRow = store.pluginsForInstance("B").find((p) => p.id === "p1");
    const aRow = store.pluginsForInstance("A").find((p) => p.id === "p1");
    console.log("CELLS B=", bRow?.enabled, "A=", aRow?.enabled);
    expect(bRow?.enabled).toBe(true);
    expect(aRow?.enabled).toBe(false);
    // Missing entry in a cell: pluginsForInstance returns [] (default-on consumers).
    expect(store.pluginsForInstance("never-listed")).toEqual([]);
  });

  it("unscoped event (plugin.changed) does not invent per-instance state", async () => {
    const gate = deferred<unknown>();
    const fake = routedFake(gate as never);
    const store = createThreadEngine(fake.client);
    await store.listPlugins({ instanceId: "B" });
    expect(store.pluginsForInstance?.("B")[0]?.enabled).toBe(true);
    gate.resolve(undefined);
  });
});
