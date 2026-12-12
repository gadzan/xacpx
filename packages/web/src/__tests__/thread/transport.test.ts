import { afterEach, describe, expect, it, vi } from "vitest";
import type { RealtimeEvent, Thread } from "@ganglion/xacpx-relay-protocol";
import {
  ThreadRpcError,
  createWorkbenchTransport,
  realtimeEndpoint,
  rpcEndpoint,
  toRealtimeEvent,
  type WorkbenchTransportOptions,
} from "../../thread/transport";
import { createBrowserThreadClient } from "../../thread/client";
import { createThreadEngine } from "../../thread/store";
import { makeEvent, makeThread } from "./helpers";

class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close = vi.fn(() => {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  });

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  receive(value: unknown): void {
    this.onmessage?.({ data: JSON.stringify(value) } as MessageEvent);
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({} as CloseEvent);
  }

  send(): void {
    // Client → server frames are not used by the RPC socket today.
  }
}

function transportFor(
  fetchImpl: typeof fetch,
  overrides: Partial<WorkbenchTransportOptions> = {},
) {
  return createWorkbenchTransport({
    fetch: fetchImpl,
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    location: { protocol: "http:", host: "hub.test" },
    reconnect: { baseDelayMs: 1, maxDelayMs: 1 },
    ...overrides,
  });
}

function response(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function threadEvent(): RealtimeEvent {
  return {
    type: "thread.event",
    instanceId: "i1",
    threadId: "t1",
    seq: 4,
    event: makeEvent("t1", 4),
  };
}

afterEach(() => {
  FakeSocket.instances = [];
  vi.useRealTimers();
});

describe("workbench transport", () => {
  it("routes local RPCs to /api/rpc and relay RPCs to the target instance", () => {
    expect(rpcEndpoint({ mode: "local" }, { instanceId: "i1" })).toBe("/api/rpc");
    expect(rpcEndpoint(
      { mode: "relay", instanceId: "fallback" },
      { instanceId: "i 1" },
    )).toBe("/api/instances/i%201/rpc");
    expect(rpcEndpoint({ mode: "relay", instanceId: "fallback" }, {})).toBe(
      "/api/instances/fallback/rpc",
    );
    expect(rpcEndpoint({ mode: "relay" }, {})).toBe("/api/rpc");
    expect(rpcEndpoint({ mode: "relay" }, { executionInstanceId: "i2" })).toBe(
      "/api/instances/i2/rpc",
    );
  });

  it("builds the RPC websocket URL and carries an explicit token", () => {
    expect(realtimeEndpoint({
      location: { protocol: "https:", host: "hub.test" },
    })).toBe("wss://hub.test/ws/rpc");
    expect(realtimeEndpoint({
      location: { protocol: "http:", host: "hub.test" },
      token: "a b",
      wsPath: "/custom/rpc",
    })).toBe("ws://hub.test/custom/rpc?token=a%20b");
  });

  it("reads host config and the local instance list without the RPC envelope", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input) === "/api/config"
      ? response({ hostMode: "local", defaultInstanceId: "local" })
      : response({ instances: [{ id: "local", name: "This machine", online: true }] }));
    const transport = transportFor(fetchMock as unknown as typeof fetch, { token: "secret" });

    await expect(transport.config?.()).resolves.toEqual({ hostMode: "local", defaultInstanceId: "local" });
    await expect(transport.instances?.()).resolves.toEqual({
      instances: [{ id: "local", name: "This machine", online: true }],
    });
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual(["/api/config", "/api/instances"]);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/config", {
      credentials: "include",
      headers: { authorization: "Bearer secret" },
    });
  });

  it("routes a plugin Topic RPC to the parent Thread instance in relay mode", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response({ ok: true, data: { thread: { id: "topic-1" } } }));
    const transport = transportFor(fetchMock as unknown as typeof fetch, {
      mode: "relay",
      instanceId: "fallback",
    });

    await transport.rpc("plugin.topic.create" as never, {
      parentThreadId: "t1",
      title: "Plan",
    }, { instanceId: "relay-parent" });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/instances/relay-parent/rpc");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      instanceId: "relay-parent",
      name: "plugin.topic.create",
      input: { parentThreadId: "t1", title: "Plan" },
    });
  });

  it("auto-detects Relay mode for the production browser client and routes Topic load", async () => {
    const thread = makeThread({ id: "topic-1", kind: "topic", parentThreadId: "t1" });
    const rpcCalls: Array<{ url: string; body: { name: string; instanceId?: string; input: unknown } }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/config") return response({ hostMode: "relay" });
      const body = JSON.parse(String(init?.body)) as { name: string; instanceId?: string; input: unknown };
      rpcCalls.push({ url, body });
      if (body.name === "remote.instances.list") return response({ ok: true, data: { instances: [] } });
      return response({ ok: true, data: { thread } });
    });
    const store = createThreadEngine(createBrowserThreadClient({
      fetch: fetchMock as unknown as typeof fetch,
    }));

    const created = await store.rpc<{ thread: Thread }>(
      "plugin.topic.create",
      { parentThreadId: "t1", title: "Plan" },
      { instanceId: "relay-parent" },
    );
    await store.loadThread({ instanceId: "relay-parent", threadId: created.thread.id });

    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/config")).toHaveLength(1);
    expect(rpcCalls.map((call) => call.url)).toEqual([
      "/api/instances/relay-parent/rpc",
      "/api/instances/relay-parent/rpc",
    ]);
    expect(rpcCalls.map((call) => call.body.name)).toEqual(["plugin.topic.create", "threads.get"]);
    expect(rpcCalls.map((call) => call.body.instanceId)).toEqual(["relay-parent", "relay-parent"]);
    expect(rpcCalls[0]?.body.input).toEqual({ parentThreadId: "t1", title: "Plan" });
    expect(rpcCalls[1]?.body.input).toEqual({ instanceId: "relay-parent", threadId: "topic-1" });
    expect(store.pane({ instanceId: "relay-parent", threadId: "topic-1" })?.thread?.id).toBe("topic-1");

    await store.loadRemoteInstances();
    expect(rpcCalls[2]?.url).toBe("/api/rpc");
    expect(rpcCalls[2]?.body.name).toBe("remote.instances.list");
    expect(rpcCalls[2]?.body.instanceId).toBeUndefined();
  });

  it("posts name/input with the bearer token and unwraps data", async () => {
    const fetchMock = vi.fn(async () => response({ ok: true, data: { ok: true } }));
    const transport = transportFor(fetchMock as unknown as typeof fetch, {
      mode: "relay",
      instanceId: "i1",
      token: "secret",
    });
    await expect(transport.rpc("threads.get", { instanceId: "i2", threadId: "t1" })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledWith("/api/instances/i2/rpc", {
      method: "POST",
      credentials: "include",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer secret",
      },
      body: JSON.stringify({ instanceId: "i2", name: "threads.get", input: { instanceId: "i2", threadId: "t1" } }),
    });
  });

  it("rejects an HTTP ok with a non-envelope body and a failed envelope", async () => {
    const legacy = transportFor((async () => response({ result: {} })) as unknown as typeof fetch);
    try {
      await legacy.rpc("threads.get", { instanceId: "i1", threadId: "t1" });
      expect.unreachable("legacy body must be refused");
    } catch (error) {
      expect((error as ThreadRpcError).code).toBe("invalid-envelope");
    }

    const failed = transportFor((async () => response({ ok: false, error: "offline", code: "offline" }, false, 503)) as unknown as typeof fetch);
    try {
      await failed.rpc("threads.get", { instanceId: "i1", threadId: "t1" });
      expect.unreachable("failed envelope must be refused");
    } catch (error) {
      expect((error as ThreadRpcError).code).toBe("offline");
      expect((error as ThreadRpcError).status).toBe(503);
    }
  });

  it("reports unauthorized RPCs and recovers after reconnect", async () => {
    const unauthorized = vi.fn();
    const transport = transportFor(
      (async () => response({ ok: false, error: "unauthorized", code: "unauthorized" }, false, 401)) as unknown as typeof fetch,
      { onUnauthorized: unauthorized },
    );
    await transport.rpc("threads.get", { instanceId: "i1", threadId: "t1" }).catch(() => {});
    expect(unauthorized).toHaveBeenCalledTimes(1);

    const reconnected = vi.fn();
    transport.onReconnect?.(reconnected);
    const received = vi.fn();
    const off = transport.subscribe(received);
    const first = FakeSocket.instances.at(-1)!;
    first.open();
    first.receive(threadEvent());
    first.receive({ type: "legacy.control", event: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(received).toHaveBeenCalledTimes(1);
    expect(received).toHaveBeenCalledWith(threadEvent());

    first.drop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = FakeSocket.instances.at(-1)!;
    expect(second).not.toBe(first);
    second.open();
    expect(reconnected).toHaveBeenCalledTimes(1);
    off();
  });

  it("reports the real websocket lifecycle without waiting for application frames", async () => {
    const transport = transportFor((async () => response({ ok: true, data: null })) as unknown as typeof fetch);
    const states: string[] = [];
    const offState = transport.onConnectionState?.((state) => { states.push(state); });
    const off = transport.subscribe(() => {});
    const first = FakeSocket.instances.at(-1)!;
    first.open();
    first.drop();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = FakeSocket.instances.at(-1)!;
    expect(second).not.toBe(first);
    second.open();
    off();

    expect(states).toEqual(["connecting", "open", "reconnecting", "open", "closed"]);
    offState?.();
  });

  it("fans a caller-supplied realtime pipe out to every subscriber", () => {
    const pipe: { push: ((value: unknown) => void) | null } = { push: null };
    const transport = transportFor((async () => response({ ok: true, data: null })) as unknown as typeof fetch, {
      subscribe: (listener) => {
        pipe.push = listener;
        return () => { pipe.push = null; };
      },
    });
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = transport.subscribe(first);
    transport.subscribe(second);
    pipe.push?.(threadEvent());
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    offFirst();
    pipe.push?.(threadEvent());
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    transport.dispose?.();
  });

  it("keeps one realtime socket for every subscriber", () => {
    const transport = transportFor((async () => response({ ok: true, data: null })) as unknown as typeof fetch);
    transport.subscribe(() => {});
    transport.subscribe(() => {});
    expect(FakeSocket.instances).toHaveLength(1);
    transport.dispose?.();
  });

  it("does not mistake a thread.event payload for the event itself", () => {
    const event = threadEvent();
    expect(toRealtimeEvent(event)).toEqual(event);
    expect(toRealtimeEvent({ data: event })).toEqual(event);
    expect(toRealtimeEvent({ event: { type: "unknown" } })).toBeUndefined();
    expect(toRealtimeEvent({ kind: "control-event", event: {} })).toBeUndefined();
  });

  it("declares plugin attribution opt-in only for relay realtime sockets", () => {
    const relay = realtimeEndpoint({
      mode: "relay",
      location: { protocol: "http:", host: "hub.test" },
    });
    const local = realtimeEndpoint({
      mode: "local",
      location: { protocol: "http:", host: "hub.test" },
    });
    expect(relay).toContain("pluginAttribution=1");
    expect(local).not.toContain("pluginAttribution");
  });
});
