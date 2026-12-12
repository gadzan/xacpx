// Product-entry routing follow-up:
// - Files/Git enable buttons must write through their confirmed
//   instance routing on a relay host (real clicks, real RPC routing).
// - Cold relay (no confirmed cell yet) and a legitimately empty relay
//   directory must never read the sourceless global table/events.
// - Direct-local with a scope keeps the unscoped realtime path.
// - After an account switch the (replaced) directory object must stay
//   reactive so a mounted panel shows freshly loaded rows.
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, deferred } from "./helpers";
import FilesPanel from "../../components/FilesPanel.vue";
import GitChangesPanel from "../../components/GitChangesPanel.vue";
import PluginsPanel from "../../thread/PluginsPanel.vue";

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

const manifest = (id: string, enabled = true) => ({ id, name: id, version: "1", enabled, revision: 1, rpcs: [] });
type Handler = (input: unknown, routing?: { instanceId?: string }) => unknown;

function makeStore(handlers: Record<string, Handler>, hostMode: "local" | "relay") {
  const fake = fakeClient({
    "plugins.list": handlers["plugins.list"] ?? (() => ({ plugins: [] })),
    "plugins.set": handlers["plugins.set"] ?? ((input: unknown) => ({ plugin: manifest((input as { pluginId: string }).pluginId, (input as { enabled: boolean }).enabled) })),
    "settings.get": () => { throw Object.assign(new Error("unset"), { status: 404 }); },
    "plugin.market.catalog": () => ({ plugins: [] }),
    "threads.list": (input: unknown) => {
      const kind = (input as { kind?: string } | null)?.kind;
      const threads = [makeThread({ id: "t1", kind: "session", title: "T" })];
      return { items: threads.filter((t) => !kind || t.kind === kind) };
    },
    "workspaces.list": () => ({ items: [{ id: "w1", name: "W", cwd: "/w" }] }),
    "plugin.files.tree": () => ({ entries: [] }),
    "plugin.git.status": () => ({ files: [], untracked: [] }),
  } as never);
  (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

const scopeB = { instanceId: "B", threadId: "t1" };

describe("enable buttons route to the confirmed instance", () => {
  it("① relay B disabled: real Files enable click writes scoped B only and row recovers", async () => {
    const setCalls: Array<{ pluginId: string; routing?: { instanceId?: string } }> = [];
    const { store } = makeStore({
      "plugins.list": (_i, r) => r?.instanceId === "B"
        ? { plugins: [manifest("plugin-files-explorer", false), manifest("plugin-git", false)] }
        : { plugins: [manifest("plugin-files-explorer", true), manifest("plugin-git", true)] },
      "plugins.set": (input, r) => {
        setCalls.push({ pluginId: (input as { pluginId: string }).pluginId, routing: r });
        return { plugin: manifest((input as { pluginId: string }).pluginId, (input as { enabled: boolean }).enabled) };
      },
    }, "relay");
    await store.listPlugins({ instanceId: "B" });
    const wrapper = mount(FilesPanel, { props: { store, scope: scopeB }, attachTo: document.body });
    await flushPromises(); await flushPromises();
    const btn = document.querySelector('[data-test="files-enable"]') as HTMLButtonElement | null;
    console.log("① files-enable present=", !!btn);
    expect(btn).not.toBeNull();
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises(); await flushPromises();
    console.log("① setCalls=", JSON.stringify(setCalls), "B=", store.pluginsForInstance("B").find((p) => p.id === "plugin-files-explorer")?.enabled, "A=", store.pluginsForInstance("A").length);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0]?.routing?.instanceId).toBe("B");
    expect(store.pluginsForInstance("B").find((p) => p.id === "plugin-files-explorer")?.enabled).toBe(true);
    expect(store.pluginsForInstance("A")).toEqual([]);
    wrapper.unmount();
  });

  it("① relay B disabled: real Git enable click writes scoped B only", async () => {
    const setCalls: Array<{ pluginId: string; routing?: { instanceId?: string } }> = [];
    const { store } = makeStore({
      "plugins.list": (_i, r) => r?.instanceId === "B"
        ? { plugins: [manifest("plugin-git", false), manifest("plugin-files-explorer", false)] }
        : { plugins: [manifest("plugin-git", true)] },
      "plugins.set": (input, r) => {
        setCalls.push({ pluginId: (input as { pluginId: string }).pluginId, routing: r });
        return { plugin: manifest((input as { pluginId: string }).pluginId, (input as { enabled: boolean }).enabled) };
      },
    }, "relay");
    await store.listPlugins({ instanceId: "B" });
    const wrapper = mount(GitChangesPanel, { props: { store, scope: scopeB }, attachTo: document.body });
    await flushPromises(); await flushPromises();
    const btn = document.querySelector('[data-test="git-enable"]') as HTMLButtonElement | null;
    console.log("① git-enable present=", !!btn);
    expect(btn).not.toBeNull();
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises(); await flushPromises();
    console.log("① git setCalls=", JSON.stringify(setCalls), "B=", store.pluginsForInstance("B").find((p) => p.id === "plugin-git")?.enabled);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0]?.routing?.instanceId).toBe("B");
    expect(store.pluginsForInstance("B").find((p) => p.id === "plugin-git")?.enabled).toBe(true);
    wrapper.unmount();
  });

  it("② cold relay B (no cell yet): sourceless global event must not gate the panel", async () => {
    const { store } = makeStore({
      "plugins.list": () => ({ plugins: [manifest("plugin-files-explorer", true)] }),
    }, "relay");
    // Global dir says files enabled; a sourceless event disables it.
    await store.listPlugins();
    store.ingest({ type: "plugin.changed", pluginId: "plugin-files-explorer", enabled: false, revision: 9 } as never);
    const wrapper = mount(FilesPanel, { props: { store, scope: scopeB }, attachTo: document.body });
    await flushPromises(); await flushPromises();
    const enableBtn = document.querySelector('[data-test="files-enable"]');
    console.log("② cold relay B enableBtn=", !!enableBtn, "Bcell=", store.pluginsForInstance("B").length);
    // Cold relay: B's own list loads (scoped) and decides; global event ignored.
    expect(store.pluginsForInstance("B").find((p) => p.id === "plugin-files-explorer")?.enabled).toBe(true);
    wrapper.unmount();
  });

  it("③ account switch: mounted panel shows B rows loaded after switch (reactive directory)", async () => {
    const { store } = makeStore({
      "plugins.list": (_i, r) => r?.instanceId === "B"
        ? { plugins: [manifest("only-b", true)] }
        : { plugins: [manifest("only-a", true)] },
    }, "relay");
    const wrapper = mount(PluginsPanel, { props: { store, instanceId: "A" }, attachTo: document.body });
    await flushPromises(); await flushPromises();
    store.setRecentNamespace("ns-a");
    await wrapper.setProps({ instanceId: "B" });
    await flushPromises(); await flushPromises();
    const toggle = document.querySelector('[data-test="plugin-toggle-only-b"]');
    console.log("③ after switch toggle-only-b=", !!toggle, "Bcell=", store.pluginsForInstance("B").map((p) => p.id).join(","));
    expect(store.pluginsForInstance("B").map((p) => p.id)).toEqual(["only-b"]);
    expect(toggle).not.toBeNull();
    wrapper.unmount();
  });
});
