// Relay plugin.changed attribution: a Hub-authenticated instance source is
// carried only in an outer envelope for opt-in relay browsers. Raw browser
// frames stay byte-for-byte identical for everyone else. A sourceless event
// in confirmed-relay mode is not an instance fact; direct-local keeps live
// global-table semantics.
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createThreadEngine } from "../../thread/store";
import { fakeClient } from "./helpers";

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => vi.restoreAllMocks());

const manifest = (id: string, enabled = true, revision = 1) => ({
  id,
  name: id,
  version: "1",
  enabled,
  revision,
  rpcs: [],
});

type Handler = (input: unknown, routing?: { instanceId?: string }) => unknown;

function makeStore(hostMode: "local" | "relay") {
  const fake = fakeClient({
    "plugins.list": (_input: unknown, routing?: { instanceId?: string }) => {
      const instanceId = routing?.instanceId;
      if (instanceId === "A") return { plugins: [manifest("p1", true)] };
      if (instanceId === "B") return { plugins: [manifest("p1", true)] };
      return { plugins: [manifest("p1", true)] };
    },
  } as Record<string, Handler>);
  (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config =
    async () => ({ hostMode });
  return { fake, store: createThreadEngine(fake.client) };
}

describe("relay plugin.changed attribution", () => {
  it("applies a trusted sourced event only to that instance cell", async () => {
    const { store } = makeStore("relay");
    await store.listPlugins({ instanceId: "A" });
    await store.listPlugins({ instanceId: "B" });

    store.ingest({
      type: "plugin.changed",
      pluginId: "p1",
      enabled: false,
      revision: 7,
    }, "A");

    expect(store.pluginsForInstance("A")[0]?.enabled).toBe(false);
    expect(store.pluginsForInstance("A")[0]?.revision).toBe(7);
    expect(store.pluginsForInstance("B")[0]?.enabled).toBe(true);
    expect(store.pluginsForInstance("B")[0]?.revision).toBe(1);
    expect(store.data.pluginStates.p1).toBeUndefined();
  });

  it("does not treat a sourceless relay event as any instance's fact", async () => {
    const { store } = makeStore("relay");
    await store.listPlugins({ instanceId: "A" });
    await store.listPlugins({ instanceId: "B" });
    await store.ensureHostMode();

    store.ingest({ type: "plugin.changed", pluginId: "p1", enabled: false, revision: 5 });

    expect(store.pluginsForInstance("A")[0]?.enabled).toBe(true);
    expect(store.pluginsForInstance("B")[0]?.enabled).toBe(true);
    expect(store.data.plugins).toEqual([]);
    expect(store.data.pluginStates.p1).toBeUndefined();
  });

  it("keeps direct-local sourceless events live on the global table", async () => {
    const { store } = makeStore("local");
    await store.listPlugins();
    await store.ensureHostMode();

    store.ingest({ type: "plugin.changed", pluginId: "p1", enabled: false, revision: 9 });

    expect(store.data.plugins[0]?.enabled).toBe(false);
    expect(store.data.plugins[0]?.revision).toBe(9);
    expect(store.data.pluginStates.p1).toEqual({ pluginId: "p1", enabled: false, revision: 9 });
    expect(store.pluginsForInstance("A")).toEqual([]);
  });

  it("routes a relay transport envelope to only the sourced instance", async () => {
    const { createThreadClient } = await import("../../thread/client");
    const { createWorkbenchTransport } = await import("../../thread/transport");
    const pipe: { push: ((value: unknown) => void) | null } = { push: null };
    const transport = createWorkbenchTransport({
      mode: "relay",
      fetch: (async () => ({ ok: true, status: 200, json: async () => ({ hostMode: "relay" }) })) as unknown as typeof fetch,
      location: { protocol: "http:", host: "hub.test" },
      subscribe: (listener) => {
        pipe.push = listener;
        return () => { pipe.push = null; };
      },
    });
    const client = createThreadClient(transport);
    (client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "relay" });
    const store = createThreadEngine(client);
    store.data.pluginsByInstance.A = [manifest("p1", true)];
    store.data.pluginsByInstance.B = [manifest("p1", true)];
    await store.ensureHostMode();

    store.subscribe(() => {});
    pipe.push?.({
      data: { type: "plugin.changed", pluginId: "p1", enabled: false, revision: 11 },
      instanceId: "B",
    });
    await Promise.resolve();

    expect(store.pluginsForInstance("B")[0]?.enabled).toBe(false);
    expect(store.pluginsForInstance("B")[0]?.revision).toBe(11);
    expect(store.pluginsForInstance("A")[0]?.enabled).toBe(true);
    transport.dispose?.();
  });
});
