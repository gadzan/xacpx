import { describe, expect, it, vi } from "vitest";
import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import {
  ThreadRpcError,
  createBrowserThreadTransport,
  createThreadClient,
  toRealtimeEvent,
  type ThreadTransport,
} from "../../thread/client";
import { makeEvent, makeThread } from "./helpers";

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("thread client", () => {
  it("binds the generated typed client to a transport", async () => {
    const calls: Array<{ name: string; input: unknown }> = [];
    const transport: ThreadTransport = {
      async rpc(name, input) {
        calls.push({ name, input });
        return { thread: makeThread({ id: "t1" }) };
      },
      subscribe() { return () => {}; },
    };
    const client = createThreadClient(transport);
    const result = await client.rpc["threads.get"]({ instanceId: "i1", threadId: "t1" });
    expect(result.thread.id).toBe("t1");
    expect(calls).toEqual([{ name: "threads.get", input: { instanceId: "i1", threadId: "t1" } }]);
  });

  it("posts the RPC name and input to the gateway and unwraps the { ok, data } envelope", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, data: { thread: makeThread({ id: "t1" }) } }));
    const transport = createBrowserThreadTransport({ fetch: fetchMock as unknown as typeof fetch, mode: "local" });
    await expect(transport.rpc("threads.get", { instanceId: "i1", threadId: "t1" })).resolves.toEqual({
      thread: makeThread({ id: "t1" }),
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/rpc", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "threads.get", input: { instanceId: "i1", threadId: "t1" } }),
    });
  });

  it("surfaces the { ok: false, error, code } envelope as ThreadRpcError", async () => {
    const transport = createBrowserThreadTransport({
      fetch: (async () => jsonResponse({ ok: false, error: "not found", code: "thread-not-found" }, false, 404)) as unknown as typeof fetch,
    });
    try {
      await transport.rpc("threads.get", { instanceId: "i1", threadId: "t1" });
      expect.unreachable("rpc should reject");
    } catch (error) {
      expect(error).toBeInstanceOf(ThreadRpcError);
      expect((error as ThreadRpcError).code).toBe("thread-not-found");
      expect((error as ThreadRpcError).status).toBe(404);
      expect((error as ThreadRpcError).detail).toBe("not found");
    }
  });

  it("accepts only the unified realtime envelope", () => {
    const event: RealtimeEvent = {
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1),
    };
    expect(toRealtimeEvent(event)).toEqual(event);
    expect(toRealtimeEvent({ ...event, type: "thread.updated" })).toBeUndefined();
    expect(toRealtimeEvent({ kind: "control-event", instanceId: "i1", event: {} })).toBeUndefined();
    expect(toRealtimeEvent({ ...event, event: { id: "x" } })).toBeUndefined();
  });

  it("filters the legacy event pipe before notifying subscribers", () => {
    const pipe: { publish?: (event: unknown) => void } = {};
    const transport = createBrowserThreadTransport({
      subscribe(listener) {
        pipe.publish = (event) => listener(event as RealtimeEvent);
        return () => { pipe.publish = undefined; };
      },
    });
    const listener = vi.fn();
    transport.subscribe(listener);
    const event: RealtimeEvent = {
      type: "runtime.status",
      status: { instanceId: "i1", online: true, capabilities: [] },
    };
    pipe.publish?.(event);
    pipe.publish?.({ kind: "control-event", instanceId: "i1", event: {} });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(event);
  });
});
