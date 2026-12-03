import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { WebSocketServer } from "ws";

import {
  MSG,
  RELAY_PROTOCOL_VERSION,
  decodeEnvelope,
  encodeEnvelope,
  type RelayEnvelope,
} from "@ganglion/xacpx-relay-protocol";
import { RemoteAgentBridge, type RemoteAgentHost, type RemoteAgentSender } from "../../../packages/channel-relay/src/remote-agent-bridge";
import { RelayClient } from "../../../packages/channel-relay/src/relay-client";
import { RelayChannel } from "../../../packages/channel-relay/src/channel";

const openPayload = { leaseId: "lease-1", targetInstanceId: "b", sourceInstanceId: "a", agent: "codex" };
const envelope = (type: string, payload: unknown, kind: "req" | "event" = "req"): RelayEnvelope => ({
  protocolVersion: RELAY_PROTOCOL_VERSION, kind, id: kind === "req" ? "req-1" : undefined, type, payload,
});

class MemoryCredentials {
  value = { instanceId: "a", credential: "cred", relayUrl: "ws://test" };
  load() { return this.value; }
  save(value: typeof this.value) { this.value = value; }
  clear() { this.value = null as never; }
}

describe("RemoteAgentBridge", () => {
  test("forwards inbound session RPCs to the host with Hub-stamped identity", async () => {
    const requests: unknown[] = [];
    const host: RemoteAgentHost = {
      setSender: () => {},
      handleRequest: async (request) => { requests.push(request); return { sessionId: "s", agent: "codex" }; },
    };
    const sender: RemoteAgentSender = { sendRequest: async () => ({}), sendEvent: () => {} };
    const bridge = new RemoteAgentBridge({ host, getSender: () => sender });
    let response: unknown;
    expect(bridge.handleRequest(envelope(MSG.remoteSessionOpen, openPayload), (payload) => { response = payload; })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(response).toEqual({ sessionId: "s", agent: "codex" });
    expect(requests[0]).toMatchObject({ type: MSG.remoteSessionOpen, sourceInstanceId: "a" });
  });

  test("disabled host fails closed and malformed payloads never reach it", async () => {
    let called = false;
    const host: RemoteAgentHost = { handleRequest: async () => { called = true; return {}; } };
    const bridge = new RemoteAgentBridge({ getSender: () => null });
    let response: any;
    bridge.handleRequest(envelope(MSG.remoteSessionOpen, openPayload), (payload) => { response = payload; });
    expect(response.error.code).toBe("REMOTE_AGENT_DISABLED");
    expect(called).toBe(false);

    const bridge2 = new RemoteAgentBridge({ host, getSender: () => null });
    bridge2.handleRequest(envelope(MSG.remoteSessionOpen, { ...openPayload, leaseId: "" }), (payload) => { response = payload; });
    expect(response.error.code).toBe("invalid-payload");
    expect(called).toBe(false);
  });

  test("reverse calls and events reach control listeners; disconnect closes leases and host", async () => {
    let disconnected = false;
    const host: RemoteAgentHost = { handleRequest: async () => ({}), onDisconnected: async () => { disconnected = true; } };
    const bridge = new RemoteAgentBridge({ host, getSender: () => null });
    const calls: unknown[] = [];
    const events: unknown[] = [];
    bridge.onReverseCall(async (payload) => { calls.push(payload); return { ok: true, result: { content: "A" } }; });
    bridge.onEvent((payload) => events.push(payload));
    let response: unknown;
    bridge.handleRequest(envelope(MSG.remoteExecCall, { leaseId: "lease-1", callId: "call-1", method: "fs/read_text_file", params: { path: "a.txt" } }), (payload) => { response = payload; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(response).toEqual({ ok: true, result: { content: "A" } });
    expect(calls).toHaveLength(1);
    const event = { leaseId: "lease-1", runId: "r", seq: 0, event: { type: "done" as const } };
    expect(bridge.handleEvent(envelope(MSG.remoteSessionEvent, event, "event"))).toBe(true);
    expect(events).toEqual([event]);
    await bridge.handleDisconnected();
    expect(disconnected).toBe(true);
    expect(events).toHaveLength(2);
    expect((events[1] as any).event).toEqual({ type: "closed", reason: "peer-offline" });
  });

  test("RelayChannel routes remote frames to the host and clears it on disconnect", async () => {
    const requests: any[] = [];
    let disconnected = 0;
    const host: RemoteAgentHost = {
      setSender: () => {},
      handleRequest: async (request) => { requests.push(request); return { ok: true }; },
      onDisconnected: async () => { disconnected += 1; },
    };
    let options: any;
    const fakeClient = {
      start: () => {}, stop: () => {}, sendEvent: () => {}, sendRequest: async () => ({}), isReady: () => true,
    };
    const channel = new RelayChannel({ url: "ws://h:1", pairingToken: "t" }, {
      credentialStore: new MemoryCredentials(), remoteAgentHost: host,
      createClient: (created: unknown) => { options = created; return fakeClient as never; },
    });
    const controller = new AbortController();
    const started = channel.start({
      agent: { chat: async () => ({ text: "" }) }, abortSignal: controller.signal, quota: {} as never,
      logger: { info: async () => {}, error: async () => {}, debug: async () => {} },
      control: { events: { subscribe: () => () => {} }, listSessions: () => [] }, coreVersion: "0.11.0",
    } as never);
    const deadline = Date.now() + 2_000;
    while (!options) { if (Date.now() > deadline) throw new Error("channel did not create client"); await Bun.sleep(5); }
    let response: unknown;
    options.onRequest(envelope(MSG.remoteSessionOpen, openPayload), (payload: unknown) => { response = payload; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(response).toEqual({ ok: true });
    expect(requests[0]).toMatchObject({ type: MSG.remoteSessionOpen, sourceInstanceId: "a" });
    options.onDisconnected();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(disconnected).toBe(1);
    controller.abort();
    await started;
    await channel.stop();
    expect(disconnected).toBeGreaterThanOrEqual(1);
  });

  test("RelayClient permits remote lifecycle and reverse-exec upward RPCs", async () => {
    const wss = new WebSocketServer({ port: 0 });
    await new Promise<void>((resolve) => wss.on("listening", () => resolve()));
    const seen: string[] = [];
    wss.on("connection", (socket) => socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok) return;
      seen.push(decoded.envelope.type);
      socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id, type: decoded.envelope.type, payload: { ok: true } }));
    }));
    const controller = new AbortController();
    let client: RelayClient | undefined;
    await new Promise<void>((resolve) => {
      client = new RelayClient({
        url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}`,
        credentialStore: new MemoryCredentials(), onRequest: () => {}, onReady: () => resolve(), reconnectDelaysMs: [0],
      });
      client.start(controller.signal);
    });
    try {
      expect(await client!.sendRequest(MSG.remoteSessionOpen, openPayload)).toEqual({ ok: true });
      expect(await client!.sendRequest(MSG.remoteExecCall, { leaseId: "l", callId: "c", method: "fs/read_text_file", params: {} })).toEqual({ ok: true });
      expect(seen).toContain(MSG.remoteSessionOpen);
      expect(seen).toContain(MSG.remoteExecCall);
    } finally {
      controller.abort();
      client?.stop();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
});
