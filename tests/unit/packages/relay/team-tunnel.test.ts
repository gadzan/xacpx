import { expect, test } from "bun:test";

import {
  TEAM_REMOTE_CAPABILITY,
  TEAM_REMOTE_METHODS,
  TEAM_TUNNEL,
  TEAM_TUNNEL_MAX_PAYLOAD_BYTES,
  RELAY_PROTOCOL_VERSION,
  encodeEnvelope,
  isAllowedTeamRemoteMethod,
  teamTunnelPayloadBytes,
  validateTeamCallPayload,
  validateTeamEventPayload,
  validateTeamOpenPayload,
  type RelayEnvelope,
} from "@ganglion/xacpx-relay-protocol";

import {
  InstanceGateway,
  type GatewaySocket,
} from "../../../../packages/relay/src/gateway/instance-gateway";
import {
  TEAM_TUNNEL as HUB_TEAM_TUNNEL,
  TUNNEL as HUB_TUNNEL,
} from "../../../../packages/relay/src/gateway/protocol";
import {
  TEAM_TUNNEL as CONNECTOR_TEAM_TUNNEL,
  TUNNEL as CONNECTOR_TUNNEL,
} from "../../../../packages/channel-relay/src/tunnel";

class FakeSocket implements GatewaySocket {
  readonly sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  private readonly messageListeners = new Set<(data: unknown) => void>();
  private readonly closeListeners = new Set<() => void>();

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = { code, reason };
    for (const listener of this.closeListeners) listener();
  }

  on(event: "message" | "close" | "pong", listener: ((data: unknown) => void) | (() => void)): unknown {
    if (event === "message") this.messageListeners.add(listener as (data: unknown) => void);
    if (event === "close") this.closeListeners.add(listener as () => void);
    return this;
  }

  receive(data: unknown): void {
    for (const listener of this.messageListeners) listener(data);
  }

  envelopes(): RelayEnvelope[] {
    return this.sent.map((raw) => JSON.parse(raw) as RelayEnvelope);
  }
}

async function waitFor<T>(read: () => T | undefined, label: string, timeoutMs = 2_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await Bun.sleep(2);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function makeGateway() {
  const identities = new Map<string, { accountId: string; credential: string }>();
  const deliveredEvents: Array<{ instanceId: string; accountId: string; envelope: RelayEnvelope }> = [];
  const gateway = new InstanceGateway({
    instances: {
      verifyCredential: (id: string, credential: string) => {
        const entry = identities.get(id);
        return entry && entry.credential === credential ? { id, accountId: entry.accountId } : undefined;
      },
      redeemPairingToken: () => null,
      registerInstanceForAccount: () => { throw new Error("not used"); },
      touch: () => {},
    } as never,
    accounts: { resolveLoginToken: () => null } as never,
    heartbeatIntervalMs: 60_000,
    onEvent: (instanceId, accountId, envelope) => {
      deliveredEvents.push({ instanceId, accountId, envelope });
    },
  });
  return { gateway, identities, deliveredEvents };
}

function connect(
  gateway: InstanceGateway,
  identities: Map<string, { accountId: string; credential: string }>,
  instanceId: string,
  accountId: string,
  capabilities: string[] = [TEAM_REMOTE_CAPABILITY],
): FakeSocket {
  const credential = `${instanceId}-credential`;
  identities.set(instanceId, { accountId, credential });
  const socket = new FakeSocket();
  gateway.handleConnection(socket);
  socket.receive(encodeEnvelope({
    protocolVersion: RELAY_PROTOCOL_VERSION,
    kind: "req",
    id: `auth-${instanceId}`,
    type: HUB_TUNNEL.instanceAuth,
    payload: { instanceId, credential, capabilities },
  }));
  return socket;
}

function sendRequest(socket: FakeSocket, id: string, type: string, payload: unknown): void {
  socket.receive(encodeEnvelope({
    protocolVersion: RELAY_PROTOCOL_VERSION,
    kind: "req",
    id,
    type,
    payload,
  }));
}

function sendEvent(socket: FakeSocket, type: string, payload: unknown): void {
  socket.receive(encodeEnvelope({
    protocolVersion: RELAY_PROTOCOL_VERSION,
    kind: "event",
    type,
    payload,
  }));
}

function responseTo(socket: FakeSocket, id: string, payload: unknown): void {
  const request = socket.envelopes().find((envelope) => envelope.kind === "req" && envelope.id === id);
  if (!request) throw new Error(`no request ${id}`);
  socket.receive(encodeEnvelope({
    protocolVersion: RELAY_PROTOCOL_VERSION,
    kind: "res",
    id,
    type: request.type,
    payload,
  }));
}

async function waitResponse(socket: FakeSocket, id: string): Promise<unknown> {
  const envelope = await waitFor(
    () => socket.envelopes().find((entry) => entry.kind === "res" && entry.id === id),
    `response ${id}`,
  );
  return envelope.payload;
}

async function waitFrame(
  socket: FakeSocket,
  predicate: (envelope: RelayEnvelope) => boolean,
  label: string,
): Promise<RelayEnvelope> {
  return await waitFor(() => socket.envelopes().find(predicate), label);
}

test("hub and connector tunnel constants share one team narrow-link contract", () => {
  expect(HUB_TEAM_TUNNEL).toEqual(TEAM_TUNNEL);
  expect(CONNECTOR_TEAM_TUNNEL).toEqual(TEAM_TUNNEL);
  const hub = HUB_TUNNEL as Record<string, string>;
  const connector = CONNECTOR_TUNNEL as Record<string, string>;
  for (const [key, value] of Object.entries(TEAM_TUNNEL)) {
    expect(hub[key]).toBe(value);
    expect(connector[key]).toBe(value);
  }
  expect(TEAM_REMOTE_CAPABILITY).toBe("team.remote.v1");
  expect([...TEAM_REMOTE_METHODS]).toEqual([
    "catalog", "member.create", "member.attach", "member.detach",
    "dispatch", "member.read", "reconcile", "ack",
  ]);
  expect(isAllowedTeamRemoteMethod("dispatch")).toBe(true);
  expect(isAllowedTeamRemoteMethod("threads.send")).toBe(false);
  expect(TEAM_TUNNEL_MAX_PAYLOAD_BYTES).toBe(512 * 1024);
  expect(validateTeamOpenPayload({ linkId: "l", leadThreadId: "t", targetInstanceId: "i" })).not.toBeNull();
  expect(validateTeamOpenPayload({ linkId: "l", leadThreadId: "t" })).not.toBeNull();
  expect(validateTeamCallPayload({ linkId: "l", method: "catalog", payload: { q: 1 } })).not.toBeNull();
  expect(validateTeamCallPayload({ linkId: "l", method: "" })).toBeNull();
  expect(validateTeamEventPayload({ linkId: "l", event: "member.updated", payload: { id: 1 } })).not.toBeNull();
  expect(validateTeamEventPayload({ linkId: "l", event: "", payload: {} })).toBeNull();
  expect(teamTunnelPayloadBytes({ text: "abc" })).toBe(Buffer.byteLength('{"text":"abc"}'));
});

test("same-account open, bidirectional calls, and events are forwarded with hub-stamped sourceInstanceId", async () => {
  const { gateway, identities, deliveredEvents } = makeGateway();
  const a = connect(gateway, identities, "a1", "account-a");
  const b = connect(gateway, identities, "a2", "account-a");

  sendRequest(a, "open-1", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead-1", targetInstanceId: "a2",
    sourceCoreVersion: "1.2.3", sourceInstanceId: "forged-source",
  });
  const openForward = await waitFrame(
    b,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_OPEN,
    "forwarded open",
  );
  expect(openForward.payload).toEqual({
    linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "a1", sourceCoreVersion: "1.2.3",
  });
  responseTo(b, openForward.id!, { ok: true });
  expect(await waitResponse(a, "open-1")).toEqual({ ok: true });

  sendRequest(a, "call-a-to-b", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: { q: "hello" }, sourceInstanceId: "a2",
  });
  const callToB = await waitFrame(
    b,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_CALL
      && (envelope.payload as { method?: string }).method === "catalog",
    "forwarded call a->b",
  );
  expect(callToB.payload).toEqual({
    linkId: "link-1", method: "catalog", payload: { q: "hello" }, sourceInstanceId: "a1",
  });
  responseTo(b, callToB.id!, { agents: ["mock"] });
  expect(await waitResponse(a, "call-a-to-b")).toEqual({ agents: ["mock"] });

  sendRequest(b, "call-b-to-a", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "member.read", payload: { memberId: "tm_1" }, sourceInstanceId: "a2",
  });
  const callToA = await waitFrame(
    a,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_CALL
      && (envelope.payload as { method?: string }).method === "member.read",
    "forwarded call b->a",
  );
  expect(callToA.payload).toEqual({
    linkId: "link-1", method: "member.read", payload: { memberId: "tm_1" }, sourceInstanceId: "a2",
  });
  responseTo(a, callToA.id!, { member: { id: "tm_1" } });
  expect(await waitResponse(b, "call-b-to-a")).toEqual({ member: { id: "tm_1" } });

  sendEvent(a, TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: "a2",
  });
  const eventToB = await waitFrame(
    b,
    (envelope) => envelope.kind === "event" && envelope.type === TEAM_TUNNEL.TEAM_EVENT
      && (envelope.payload as { event?: string }).event === "member.updated",
    "forwarded event a->b",
  );
  expect(eventToB.payload).toEqual({
    linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: "a1",
  });

  sendEvent(b, TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "dispatch.updated", payload: { dispatchId: "d_1" }, sourceInstanceId: "a1",
  });
  const eventToA = await waitFrame(
    a,
    (envelope) => envelope.kind === "event" && envelope.type === TEAM_TUNNEL.TEAM_EVENT
      && (envelope.payload as { event?: string }).event === "dispatch.updated",
    "forwarded event b->a",
  );
  expect(eventToA.payload).toEqual({
    linkId: "link-1", event: "dispatch.updated", payload: { dispatchId: "d_1" }, sourceInstanceId: "a2",
  });
  expect(deliveredEvents).toEqual([]);
});

test("team link rejects cross-account, self, unsupported capability, and third-party frames", async () => {
  const { gateway, identities } = makeGateway();
  const a = connect(gateway, identities, "a1", "account-a");
  const b = connect(gateway, identities, "a2", "account-a");
  const third = connect(gateway, identities, "a3", "account-a");
  const other = connect(gateway, identities, "b1", "account-b");
  const noCap = connect(gateway, identities, "a4", "account-a", []);

  sendRequest(a, "open-self", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-self", leadThreadId: "lead", targetInstanceId: "a1",
  });
  expect(await waitResponse(a, "open-self")).toMatchObject({ error: { code: "DELIVERY_DENIED" } });

  sendRequest(a, "open-cross", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-cross", leadThreadId: "lead", targetInstanceId: "b1",
  });
  expect(await waitResponse(a, "open-cross")).toMatchObject({ error: { code: "DELIVERY_DENIED" } });
  expect(other.envelopes().some((envelope) => envelope.type === TEAM_TUNNEL.TEAM_OPEN)).toBe(false);

  sendRequest(a, "open-nocap", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-nocap", leadThreadId: "lead", targetInstanceId: "a4",
  });
  expect(await waitResponse(a, "open-nocap")).toMatchObject({ error: { code: "team-remote-unsupported" } });
  expect(noCap.envelopes().some((envelope) => envelope.type === TEAM_TUNNEL.TEAM_OPEN)).toBe(false);

  sendRequest(a, "open-reject", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-reject", leadThreadId: "lead", targetInstanceId: "a2",
  });
  const rejectForward = await waitFrame(
    b,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_OPEN
      && (envelope.payload as { linkId?: string }).linkId === "link-reject",
    "forwarded rejected open",
  );
  responseTo(b, rejectForward.id!, { error: { code: "team-remote-disabled", message: "no host" } });
  expect(await waitResponse(a, "open-reject")).toMatchObject({ error: { code: "team-remote-disabled" } });
  sendRequest(a, "call-reject", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-reject", method: "catalog", payload: {},
  });
  expect(await waitResponse(a, "call-reject")).toMatchObject({ error: { code: "DELIVERY_DENIED" } });

  sendRequest(a, "open-ok", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead", targetInstanceId: "a2",
  });
  const okForward = await waitFrame(
    b,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_OPEN
      && (envelope.payload as { linkId?: string }).linkId === "link-1",
    "forwarded accepted open",
  );
  responseTo(b, okForward.id!, { ok: true });
  expect(await waitResponse(a, "open-ok")).toEqual({ ok: true });

  sendRequest(other, "call-cross", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: {},
  });
  expect(await waitResponse(other, "call-cross")).toMatchObject({ error: { code: "DELIVERY_DENIED" } });

  sendRequest(third, "call-third", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: {},
  });
  expect(await waitResponse(third, "call-third")).toMatchObject({ error: { code: "DELIVERY_DENIED" } });

  sendEvent(other, TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "member.updated", payload: { forged: true },
  });
  sendEvent(third, TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "member.updated", payload: { forged: true },
  });
  await Bun.sleep(20);
  expect(b.envelopes().some((envelope) => envelope.kind === "event" && envelope.type === TEAM_TUNNEL.TEAM_EVENT)).toBe(false);
  expect(a.envelopes().some((envelope) => envelope.kind === "event" && envelope.type === TEAM_TUNNEL.TEAM_EVENT)).toBe(false);
});

test("team call enforces method allow-list and 512 KiB payload cap", async () => {
  const { gateway, identities } = makeGateway();
  const a = connect(gateway, identities, "a1", "account-a");
  const b = connect(gateway, identities, "a2", "account-a");

  sendRequest(a, "open-ok", TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead", targetInstanceId: "a2",
  });
  const openForward = await waitFrame(
    b,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_OPEN,
    "forwarded open",
  );
  responseTo(b, openForward.id!, { ok: true });
  await waitResponse(a, "open-ok");

  sendRequest(a, "call-denied-method", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "threads.send", payload: { text: "no" },
  });
  expect(await waitResponse(a, "call-denied-method")).toMatchObject({
    error: { code: "team-remote-method-denied" },
  });

  sendRequest(a, "call-too-large", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "dispatch",
    payload: { text: "x".repeat(TEAM_TUNNEL_MAX_PAYLOAD_BYTES) },
  });
  expect(await waitResponse(a, "call-too-large")).toMatchObject({
    error: { code: "team-remote-payload-too-large" },
  });

  sendEvent(a, TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "member.updated",
    payload: { text: "y".repeat(TEAM_TUNNEL_MAX_PAYLOAD_BYTES) },
  });
  await Bun.sleep(20);
  expect(b.envelopes().some((envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_CALL)).toBe(false);
  expect(b.envelopes().some((envelope) => envelope.kind === "event" && envelope.type === TEAM_TUNNEL.TEAM_EVENT)).toBe(false);
});

test("peer disconnect removes team links, notifies the online peer, and allows a fresh open", async () => {
  const { gateway, identities } = makeGateway();
  const a = connect(gateway, identities, "a1", "account-a");
  const b = connect(gateway, identities, "a2", "account-a");

  const openLink = async (socket: FakeSocket, target: FakeSocket, requestId: string) => {
    sendRequest(socket, requestId, TEAM_TUNNEL.TEAM_OPEN, {
      linkId: "link-1", leadThreadId: "lead", targetInstanceId: "a2",
    });
    const forward = await waitFrame(
      target,
      (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_OPEN
        && (envelope.payload as { linkId?: string }).linkId === "link-1"
        && !target.envelopes().some((res) => res.kind === "res" && res.id === envelope.id),
      "fresh forwarded open",
    );
    responseTo(target, forward.id!, { ok: true });
    return await waitResponse(socket, requestId);
  };

  expect(await openLink(a, b, "open-1")).toEqual({ ok: true });
  b.close();
  const closed = await waitFrame(
    a,
    (envelope) => envelope.kind === "event" && envelope.type === TEAM_TUNNEL.TEAM_LINK_CLOSED,
    "link closed notification",
  );
  expect(closed.payload).toEqual({ linkId: "link-1", reason: "peer_disconnected" });

  sendRequest(a, "call-after-close", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: {},
  });
  expect(await waitResponse(a, "call-after-close")).toMatchObject({ error: { code: "DELIVERY_DENIED" } });

  const b2 = connect(gateway, identities, "a2", "account-a");
  expect(await openLink(a, b2, "open-2")).toEqual({ ok: true });
  sendRequest(a, "call-after-reopen", TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: { reopened: true },
  });
  const callForward = await waitFrame(
    b2,
    (envelope) => envelope.kind === "req" && envelope.type === TEAM_TUNNEL.TEAM_CALL,
    "call after reopen",
  );
  responseTo(b2, callForward.id!, { agents: [] });
  expect(await waitResponse(a, "call-after-reopen")).toEqual({ agents: [] });
});
