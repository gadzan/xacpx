import { afterEach, describe, expect, test } from "bun:test";
import { WebSocket, WebSocketServer } from "ws";

import {
  MSG,
  RELAY_PROTOCOL_VERSION,
  decodeEnvelope,
  encodeEnvelope,
  type RelayEnvelope,
} from "../../relay-protocol/src/index";
import { InstanceGateway, type GatewaySocket } from "../src/gateway/instance-gateway";

interface InstanceIdentity { id: string; accountId: string; credential: string }

class Mailbox {
  readonly messages: RelayEnvelope[] = [];
  private readonly listeners = new Set<() => void>();

  push(envelope: RelayEnvelope): void {
    this.messages.push(envelope);
    for (const listener of this.listeners) listener();
  }

  async wait(predicate: (envelope: RelayEnvelope) => boolean, timeoutMs = 3000): Promise<RelayEnvelope> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.messages.findIndex(predicate);
      if (index >= 0) return this.messages.splice(index, 1)[0]!;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("timed out waiting for relay envelope");
      await new Promise<void>((resolve) => {
        const listener = (): void => {
          this.listeners.delete(listener);
          resolve();
        };
        this.listeners.add(listener);
        setTimeout(listener, remaining);
      });
    }
  }
}

async function makeHarness() {
  const identities: InstanceIdentity[] = [];
  const instances = {
    verifyCredential: (id: string, credential: string) => identities.find((entry) => entry.id === id && entry.credential === credential),
    redeemPairingToken: () => null,
    registerInstanceForAccount: () => { throw new Error("not used"); },
    touch: () => {},
  };
  const gateway = new InstanceGateway({
    instances: instances as never,
    accounts: { resolveLoginToken: () => null } as never,
    requestTimeoutMs: 2000,
    heartbeatIntervalMs: 60_000,
  });
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.on("listening", () => resolve()));
  wss.on("connection", (socket) => gateway.handleConnection(socket as unknown as GatewaySocket));
  const port = (wss.address() as { port: number }).port;
  const sockets: WebSocket[] = [];

  const connect = async (accountId: string): Promise<{ id: string; socket: WebSocket; mailbox: Mailbox }> => {
    const id = `instance-${identities.length + 1}`;
    const identity = { id, accountId, credential: `credential-${id}` };
    identities.push(identity);
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const mailbox = new Mailbox();
    socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (decoded.ok) mailbox.push(decoded.envelope);
    });
    socket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION,
      kind: "req",
      id: `auth-${id}`,
      type: MSG.instanceAuth,
      payload: { instanceId: id, credential: identity.credential },
    }));
    const auth = await mailbox.wait((envelope) => envelope.id === `auth-${id}`);
    expect(auth.payload).toEqual({ ok: true });
    // Consume the post-auth directory snapshot so later waits see only test frames.
    await mailbox.wait((envelope) => envelope.type === MSG.agentDirectorySnapshot);
    return { id, socket, mailbox };
  };

  const rpc = async (
    client: { socket: WebSocket; mailbox: Mailbox },
    type: string,
    payload: unknown,
  ): Promise<unknown> => {
    const id = `rpc-${Math.random()}`;
    client.socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "req", id, type, payload }));
    return (await client.mailbox.wait((envelope) => envelope.kind === "res" && envelope.id === id)).payload;
  };

  const cleanup = async (): Promise<void> => {
    for (const socket of sockets.splice(0)) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  };
  return { gateway, connect, rpc, cleanup };
}

const activeHarnesses: Array<{ cleanup(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(activeHarnesses.splice(0).map((harness) => harness.cleanup()));
});

describe("Relay same-account remote execution routing", () => {
  test("A -> Hub -> B forward lifecycle, source stamping, first-event race, and close cleanup", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const b = await harness.connect("account-a");
    const seen: Array<{ type: string; payload: any }> = [];
    b.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req") return;
      const envelope = decoded.envelope;
      seen.push({ type: envelope.type, payload: envelope.payload });
      const respond = (result: unknown): void => b.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: envelope.id, type: envelope.type, payload: result,
      }));
      if (envelope.type === MSG.remoteSessionOpen) {
        // First event deliberately precedes the open response.
        b.socket.send(encodeEnvelope({
          protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: MSG.remoteSessionEvent,
          payload: { leaseId: envelope.payload.leaseId, runId: "run-1", seq: 0, event: { type: "text", text: "first-frame" } },
        }));
        respond({ sessionId: "session-b", agent: envelope.payload.agent });
      } else if (envelope.type === MSG.remoteSessionPrompt) {
        respond({ accepted: true, runId: "run-1" });
      } else if (envelope.type === MSG.remoteModelCatalogRead) {
        respond({ models: [{ id: "gpt-5" }] });
      } else if (envelope.type === MSG.remoteSessionNativeHistory) {
        respond({ messages: [{ role: "agent", text: "prior" }] });
      } else {
        respond({ ok: true });
      }
    });

    const opened = await harness.rpc(a, MSG.remoteSessionOpen, {
      leaseId: "lease-1", targetInstanceId: b.id, sourceInstanceId: "victim", agent: "codex", model: "gpt-5",
    }) as any;
    expect(opened).toEqual({ sessionId: "session-b", agent: "codex" });
    expect(seen[0]!.payload.sourceInstanceId).toBe(a.id);
    const firstEvent = await a.mailbox.wait((envelope) => envelope.type === MSG.remoteSessionEvent);
    expect(firstEvent.payload).toMatchObject({ leaseId: "lease-1", seq: 0, event: { text: "first-frame" } });

    const common = { leaseId: "lease-1", targetInstanceId: b.id, sessionId: "session-b" };
    expect(await harness.rpc(a, MSG.remoteSessionPrompt, { ...common, text: "hello" })).toEqual({ accepted: true, runId: "run-1" });
    expect(await harness.rpc(a, MSG.remoteSessionSetModel, { ...common, model: "gpt-6" })).toEqual({ ok: true });
    expect(await harness.rpc(a, MSG.remoteSessionSetEffort, { ...common, effort: "high" })).toEqual({ ok: true });
    expect(await harness.rpc(a, MSG.remoteModelCatalogRead, { leaseId: "lease-1", targetInstanceId: b.id, agent: "codex" })).toEqual({ models: [{ id: "gpt-5" }] });
    expect(await harness.rpc(a, MSG.remoteSessionNativeHistory, common)).toEqual({ messages: [{ role: "agent", text: "prior" }] });
    expect(await harness.rpc(a, MSG.remoteSessionCancel, { ...common, runId: "run-1" })).toEqual({ ok: true });
    expect(seen.map((entry) => entry.type)).toEqual([
      MSG.remoteSessionOpen, MSG.remoteSessionPrompt, MSG.remoteSessionSetModel,
      MSG.remoteSessionSetEffort, MSG.remoteModelCatalogRead, MSG.remoteSessionNativeHistory, MSG.remoteSessionCancel,
    ]);

    // Idempotent open with the same lease and identities is forwarded again.
    expect(await harness.rpc(a, MSG.remoteSessionOpen, {
      leaseId: "lease-1", targetInstanceId: b.id, agent: "codex",
    })).toEqual({ sessionId: "session-b", agent: "codex" });
    expect(await harness.rpc(a, MSG.remoteSessionClose, common)).toEqual({ ok: true });
    const afterClose = await harness.rpc(a, MSG.remoteSessionPrompt, { ...common, text: "ghost" }) as any;
    expect(afterClose.error.code).toBe("DELIVERY_DENIED");
  });

  test("lease-free agent and catalog discovery is same-account and target-allowlisted", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const b = await harness.connect("account-a");
    const foreign = await harness.connect("account-b");
    const seen: any[] = [];
    b.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req") return;
      seen.push(decoded.envelope.payload);
      b.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id, type: decoded.envelope.type,
        payload: decoded.envelope.type === MSG.remoteAgentsList
          ? { agents: [{ name: "codex" }] }
          : { models: [{ id: "gpt-5", name: "GPT-5" }] },
      }));
    });
    expect(await harness.rpc(a, MSG.remoteAgentsList, { targetInstanceId: b.id })).toEqual({ agents: [{ name: "codex" }] });
    expect(await harness.rpc(a, MSG.remoteModelCatalogRead, {
      leaseId: "probe-1", targetInstanceId: b.id, agent: "codex", probe: true,
    })).toEqual({ models: [{ id: "gpt-5", name: "GPT-5" }] });
    expect(seen[0]).toEqual({ targetInstanceId: b.id, sourceInstanceId: a.id });
    expect((await harness.rpc(foreign, MSG.remoteAgentsList, { targetInstanceId: b.id }) as any).error.code).toBe("DELIVERY_DENIED");
  });

  test("B -> Hub -> A reverse exec call and event are lease-bound", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const b = await harness.connect("account-a");
    b.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req" || decoded.envelope.type !== MSG.remoteSessionOpen) return;
      b.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id,
        type: decoded.envelope.type, payload: { sessionId: "s", agent: "codex" },
      }));
    });
    await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "lease-r", targetInstanceId: b.id, agent: "codex" });

    const reverseCalls: unknown[] = [];
    a.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req" || decoded.envelope.type !== MSG.remoteExecCall) return;
      reverseCalls.push(decoded.envelope.payload);
      a.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id,
        type: decoded.envelope.type, payload: { ok: true, result: { content: "from-A" } },
      }));
    });
    const call = { leaseId: "lease-r", callId: "call-1", method: "fs/read_text_file", params: { path: "a.txt" } };
    expect(await harness.rpc(b, MSG.remoteExecCall, call)).toEqual({ ok: true, result: { content: "from-A" } });
    // At-least-once retry uses the same lease/callId and remains routable.
    expect(await harness.rpc(b, MSG.remoteExecCall, call)).toEqual({ ok: true, result: { content: "from-A" } });
    expect(reverseCalls).toHaveLength(2);

    const event = { leaseId: "lease-r", runId: "run-r", seq: 3, event: { type: "done", stopReason: "end_turn" } };
    b.socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: MSG.remoteSessionEvent, payload: event }));
    expect((await a.mailbox.wait((envelope) => envelope.type === MSG.remoteSessionEvent)).payload).toEqual(event);
  });

  test("cross-account, forged identity, illegal target, and offline targets fail closed", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const foreign = await harness.connect("account-b");
    const offline = "missing-instance";
    const denied = await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "l", targetInstanceId: foreign.id, agent: "codex" }) as any;
    expect(denied.error.code).toBe("DELIVERY_DENIED");
    const offlineError = await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "l", targetInstanceId: offline, agent: "codex" }) as any;
    expect(offlineError.error.code).toBe("TARGET_OFFLINE");
    const malformed = await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "l", targetInstanceId: foreign.id, agent: "codex", sourceInstanceId: 7 }) as any;
    expect(malformed.error.code).toBe("invalid-payload");
  });

  test("only the bound target may send reverse frames; wrong-side and third-instance frames are dropped", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const b = await harness.connect("account-a");
    const third = await harness.connect("account-a");
    b.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req" || decoded.envelope.type !== MSG.remoteSessionOpen) return;
      b.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id,
        type: decoded.envelope.type, payload: { sessionId: "s", agent: "codex" },
      }));
    });
    await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "lease-safe", targetInstanceId: b.id, agent: "codex" });
    const call = { leaseId: "lease-safe", callId: "c", method: "fs/read_text_file", params: { path: "secret" } };
    const wrongSide = await harness.rpc(a, MSG.remoteExecCall, call) as any;
    expect(wrongSide.error.code).toBe("DELIVERY_DENIED");
    const thirdParty = await harness.rpc(third, MSG.remoteExecCall, call) as any;
    expect(thirdParty.error.code).toBe("DELIVERY_DENIED");
    third.socket.send(encodeEnvelope({
      protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: MSG.remoteSessionEvent,
      payload: { leaseId: "lease-safe", runId: "r", seq: 0, event: { type: "text", text: "forged" } },
    }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(a.mailbox.messages.filter((envelope) => envelope.type === MSG.remoteSessionEvent)).toHaveLength(0);
  });

  test("source disconnect drops leases and denies the target's reverse calls", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const b = await harness.connect("account-a");
    b.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req" || decoded.envelope.type !== MSG.remoteSessionOpen) return;
      b.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id,
        type: decoded.envelope.type, payload: { sessionId: "s", agent: "codex" },
      }));
    });
    await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "lease-source-drop", targetInstanceId: b.id, agent: "codex" });
    a.socket.close();
    const closed = await b.mailbox.wait((envelope) => envelope.type === MSG.remoteSessionEvent);
    expect(closed.payload).toMatchObject({ leaseId: "lease-source-drop", event: { type: "closed", reason: "peer-offline" } });
    const rejected = await harness.rpc(b, MSG.remoteExecCall, {
      leaseId: "lease-source-drop", callId: "c", method: "fs/read_text_file", params: { path: "a.txt" },
    }) as any;
    expect(rejected.error.code).toBe("DELIVERY_DENIED");
  });

  test("target disconnect drops leases, notifies the peer, and rejects subsequent source requests", async () => {
    const harness = await makeHarness();
    activeHarnesses.push(harness);
    const a = await harness.connect("account-a");
    const b = await harness.connect("account-a");
    b.socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (!decoded.ok || decoded.envelope.kind !== "req" || decoded.envelope.type !== MSG.remoteSessionOpen) return;
      b.socket.send(encodeEnvelope({
        protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: decoded.envelope.id,
        type: decoded.envelope.type, payload: { sessionId: "s", agent: "codex" },
      }));
    });
    await harness.rpc(a, MSG.remoteSessionOpen, { leaseId: "lease-drop", targetInstanceId: b.id, agent: "codex" });
    b.socket.close();
    const closed = await a.mailbox.wait((envelope) => envelope.type === MSG.remoteSessionEvent);
    expect(closed.payload).toMatchObject({ leaseId: "lease-drop", event: { type: "closed", reason: "peer-offline" } });
    const rejected = await harness.rpc(a, MSG.remoteSessionCancel, {
      leaseId: "lease-drop", targetInstanceId: b.id, sessionId: "s",
    }) as any;
    expect(rejected.error.code).toBe("TARGET_OFFLINE");
  });
});
