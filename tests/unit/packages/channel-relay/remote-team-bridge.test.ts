import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import {
  TEAM_REMOTE_CAPABILITY,
  TEAM_TUNNEL,
  TEAM_TUNNEL_MAX_PAYLOAD_BYTES,
  type RelayEnvelope,
  type TeamRemoteHost,
  type TeamRemoteSender,
  type TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";

import { RelayChannel } from "../../../../packages/channel-relay/src/channel";
import type { RelayCredential } from "../../../../packages/channel-relay/src/credential-store";
import type { RelayClientOptions } from "../../../../packages/channel-relay/src/relay-client";
import {
  RemoteTeamBridge,
} from "../../../../packages/channel-relay/src/remote-team-bridge";

class MemoryCredentialStore {
  constructor(private value: RelayCredential | null = null) {}
  load() { return this.value; }
  save(credential: RelayCredential) { this.value = credential; }
  clear() { this.value = null; }
}

class FakeSender implements TeamRemoteSender {
  ready = true;
  requests: Array<{ type: string; payload: unknown; options?: { timeoutMs?: number } }> = [];
  events: Array<{ type: string; payload: unknown }> = [];
  handler?: (type: string, payload: unknown) => unknown | Promise<unknown>;

  async sendRequest<T = unknown>(
    type: string,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<T> {
    this.requests.push({ type, payload, options });
    const result = this.handler ? await this.handler(type, payload) : { ok: true };
    return result as T;
  }

  sendEvent(type: string, payload: unknown): void {
    this.events.push({ type, payload });
  }

  isReady(): boolean {
    return this.ready;
  }
}

function makeHost(overrides: Partial<TeamRemoteHost> = {}): TeamRemoteHost & {
  opened: unknown[];
  called: unknown[];
  events: unknown[];
  closed: unknown[];
  disconnected: number;
  disposed: number;
} {
  const host = {
    opened: [] as unknown[],
    called: [] as unknown[],
    events: [] as unknown[],
    closed: [] as unknown[],
    disconnected: 0,
    disposed: 0,
    handleOpen(request: unknown) {
      host.opened.push(request);
      return { ok: true };
    },
    handleCall(request: unknown) {
      host.called.push(request);
      return { handled: true };
    },
    handleEvent(request: unknown) {
      host.events.push(request);
    },
    onLinkClosed(event: unknown) {
      host.closed.push(event);
    },
    onDisconnected() {
      host.disconnected += 1;
    },
    dispose() {
      host.disposed += 1;
    },
    ...overrides,
  };
  return host;
}

function response(
  bridge: RemoteTeamBridge,
  envelope: RelayEnvelope,
): Promise<unknown> {
  return new Promise((resolve) => {
    const handled = bridge.handleRequest(envelope, resolve);
    if (!handled) throw new Error(`bridge did not handle ${envelope.type}`);
  });
}

function reqEnvelope(type: string, payload: unknown): RelayEnvelope {
  return { protocolVersion: 1, kind: "req", id: "req-1", type, payload };
}

function eventEnvelope(type: string, payload: unknown): RelayEnvelope {
  return { protocolVersion: 1, kind: "event", type, payload };
}

test("RemoteTeamBridge sends validated open/call/event and enforces local guardrails", async () => {
  const sender = new FakeSender();
  const bridge = new RemoteTeamBridge();
  bridge.bindSender(sender);
  expect(bridge.isConnected()).toBe(true);

  await bridge.openLink({
    linkId: "link-1", leadThreadId: "lead-1", targetInstanceId: "peer-1", sourceCoreVersion: "1.0.0",
  });
  expect(sender.requests[0]).toEqual({
    type: TEAM_TUNNEL.TEAM_OPEN,
    payload: { linkId: "link-1", leadThreadId: "lead-1", targetInstanceId: "peer-1", sourceCoreVersion: "1.0.0" },
    options: { timeoutMs: 30_000 },
  });
  expect(bridge.activeLinks()).toBe(1);

  sender.handler = async () => ({ catalog: [] });
  expect(await bridge.call({ linkId: "link-1", method: "catalog", payload: { q: 1 } })).toEqual({ catalog: [] });
  expect(sender.requests[1]).toEqual({
    type: TEAM_TUNNEL.TEAM_CALL,
    payload: { linkId: "link-1", method: "catalog", payload: { q: 1 } },
    options: { timeoutMs: 30_000 },
  });

  bridge.sendEvent({ linkId: "link-1", event: "member.updated", payload: { id: "tm_1" } });
  expect(sender.events[0]).toEqual({
    type: TEAM_TUNNEL.TEAM_EVENT,
    payload: { linkId: "link-1", event: "member.updated", payload: { id: "tm_1" } },
  });

  await expect(bridge.call({ linkId: "link-1", method: "threads.send" })).rejects.toMatchObject({
    code: "team-remote-method-denied",
  });
  await expect(bridge.call({
    linkId: "link-1", method: "dispatch", payload: { text: "x".repeat(TEAM_TUNNEL_MAX_PAYLOAD_BYTES) },
  })).rejects.toMatchObject({ code: "team-remote-payload-too-large" });
  expect(() => bridge.sendEvent({
    linkId: "link-1", event: "member.updated", payload: { text: "x".repeat(TEAM_TUNNEL_MAX_PAYLOAD_BYTES) },
  })).toThrow(/size limit/);

  sender.ready = false;
  expect(bridge.isConnected()).toBe(false);
  expect(() => bridge.sendEvent({ linkId: "link-1", event: "member.updated", payload: {} }))
    .toThrow(/relay-offline/);

  sender.handler = async () => ({ error: { code: "DELIVERY_DENIED", message: "nope" } });
  await expect(bridge.call({ linkId: "link-1", method: "catalog" })).rejects.toMatchObject({
    code: "DELIVERY_DENIED",
  });
});

test("RemoteTeamBridge inbound open/call fails closed without host and dispatches to host when enabled", async () => {
  const disabled = new RemoteTeamBridge();
  expect(await response(disabled, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1",
  }))).toEqual({
    error: { code: "team-remote-disabled", message: "Remote team host is not enabled on this instance" },
  });
  expect(await response(disabled, reqEnvelope(TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: {}, sourceInstanceId: "peer-1",
  }))).toEqual({
    error: { code: "team-remote-disabled", message: "Remote team host is not enabled on this instance" },
  });

  const host = makeHost();
  const bridge = new RemoteTeamBridge({ host });
  expect(await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1", sourceCoreVersion: "1.2.3",
  }))).toEqual({ ok: true });
  expect(host.opened).toEqual([{
    linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1", sourceCoreVersion: "1.2.3",
  }]);
  expect(bridge.activeLinks()).toBe(1);

  expect(await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "dispatch", payload: { text: "hello" }, sourceInstanceId: "peer-1",
  }))).toEqual({ handled: true });
  expect(host.called).toEqual([{
    linkId: "link-1", method: "dispatch", payload: { text: "hello" }, sourceInstanceId: "peer-1",
  }]);

  expect(await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "threads.send", payload: {}, sourceInstanceId: "peer-1",
  }))).toEqual({
    error: { code: "team-remote-method-denied", message: "team remote method is not allowed: threads.send" },
  });
  expect(await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "dispatch",
    payload: { text: "x".repeat(TEAM_TUNNEL_MAX_PAYLOAD_BYTES) }, sourceInstanceId: "peer-1",
  }))).toEqual({
    error: { code: "team-remote-payload-too-large", message: "team remote call payload exceeds the size limit" },
  });

  const rejectingHost = makeHost({
    handleOpen: () => ({ error: { code: "team-remote-disabled", message: "host refused" } }),
  });
  const rejecting = new RemoteTeamBridge({ host: rejectingHost });
  expect(await response(rejecting, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-2", leadThreadId: "lead-1", sourceInstanceId: "peer-1",
  }))).toEqual({ error: { code: "team-remote-disabled", message: "host refused" } });
  expect(rejecting.activeLinks()).toBe(0);
});

test("RemoteTeamBridge events, link.closed, disconnect, and dispose reach listeners and host", async () => {
  const host = makeHost();
  const bridge = new RemoteTeamBridge({ host });
  const sender = new FakeSender();
  bridge.bindSender(sender);
  const events: unknown[] = [];
  const closed: unknown[] = [];
  const disconnectOff = bridge.onEvent((event) => events.push(event));
  const closeOff = bridge.onLinkClosed((event) => closed.push(event));

  await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1",
  }));
  expect(bridge.activeLinks()).toBe(1);

  expect(bridge.handleEvent(eventEnvelope(TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: "peer-1",
  }))).toBe(true);
  expect(events).toEqual([{
    linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: "peer-1",
  }]);
  expect(host.events).toEqual([{
    linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: "peer-1",
  }]);

  expect(bridge.handleEvent(eventEnvelope(TEAM_TUNNEL.TEAM_EVENT, {
    linkId: "link-1", event: "member.updated",
    payload: { text: "x".repeat(TEAM_TUNNEL_MAX_PAYLOAD_BYTES) }, sourceInstanceId: "peer-1",
  }))).toBe(true);
  expect(events).toHaveLength(1);

  expect(bridge.handleEvent(eventEnvelope(TEAM_TUNNEL.TEAM_LINK_CLOSED, {
    linkId: "link-1", reason: "peer_disconnected",
  }))).toBe(true);
  expect(bridge.activeLinks()).toBe(0);
  expect(closed).toEqual([{ linkId: "link-1", reason: "peer_disconnected" }]);
  expect(host.closed).toEqual([{ linkId: "link-1", reason: "peer_disconnected" }]);

  await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-2", leadThreadId: "lead-1", sourceInstanceId: "peer-1",
  }));
  await bridge.handleDisconnected();
  expect(bridge.activeLinks()).toBe(0);
  expect(host.disconnected).toBe(1);
  expect(closed.at(-1)).toEqual({ linkId: "link-2", reason: "disconnected" });

  disconnectOff();
  closeOff();
  await bridge.dispose();
  expect(host.disposed).toBe(1);
  expect(host.disconnected).toBe(2);
});

test("RemoteTeamBridge clears local links when the hub expires a link", async () => {
  const host = makeHost();
  const bridge = new RemoteTeamBridge({ host });
  const closed: unknown[] = [];
  bridge.onLinkClosed((event) => closed.push(event));
  await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-expired", leadThreadId: "lead-1", sourceInstanceId: "peer-1",
  }));
  expect(bridge.activeLinks()).toBe(1);
  expect(bridge.handleEvent(eventEnvelope(TEAM_TUNNEL.TEAM_LINK_CLOSED, {
    linkId: "link-expired", reason: "expired",
  }))).toBe(true);
  expect(bridge.activeLinks()).toBe(0);
  expect(closed).toEqual([{ linkId: "link-expired", reason: "expired" }]);
  expect(host.closed).toEqual([{ linkId: "link-expired", reason: "expired" }]);
});

test("RemoteTeamBridge disabled mode fails closed for outbound and inbound team frames", async () => {
  const host = makeHost();
  const sender = new FakeSender();
  const bridge = new RemoteTeamBridge({ host, enabled: false });
  bridge.bindSender(sender);
  await expect(bridge.openLink({
    linkId: "link-1", leadThreadId: "lead-1", targetInstanceId: "peer-1",
  })).rejects.toMatchObject({ code: "team-remote-disabled" });
  await expect(bridge.call({ linkId: "link-1", method: "catalog" }))
    .rejects.toMatchObject({ code: "team-remote-disabled" });
  expect(() => bridge.sendEvent({ linkId: "link-1", event: "member.updated", payload: {} }))
    .toThrow(/disabled/);
  expect(await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_OPEN, {
    linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1",
  }))).toEqual({
    error: { code: "team-remote-disabled", message: "Remote team link is disabled on this instance" },
  });
  expect(await response(bridge, reqEnvelope(TEAM_TUNNEL.TEAM_CALL, {
    linkId: "link-1", method: "catalog", payload: {}, sourceInstanceId: "peer-1",
  }))).toEqual({
    error: { code: "team-remote-disabled", message: "Remote team link is disabled on this instance" },
  });
  expect(sender.requests).toEqual([]);
  expect(sender.events).toEqual([]);
  expect(host.opened).toEqual([]);
  expect(host.called).toEqual([]);
});

async function waitUntil(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`);
    await Bun.sleep(5);
  }
}

async function makeChannelHarness(
  deps: ConstructorParameters<typeof RelayChannel>[1] = {},
  options: Record<string, unknown> = { url: "ws://h:1", pairingToken: "t" },
) {
  let clientOptions: RelayClientOptions | undefined;
  const registryDir = mkdtempSync(join(tmpdir(), "xacpx-team-tunnel-channel-"));
  const channel = new RelayChannel(options, {
    credentialStore: new MemoryCredentialStore(),
    terminalRegistryDir: registryDir,
    createClient: (client) => {
      clientOptions = client;
      return {
        start: () => undefined,
        stop: () => undefined,
        sendEvent: () => undefined,
        isReady: () => true,
        sendRequest: async () => ({ ok: true }),
      };
    },
    ...deps,
  });
  const controller = new AbortController();
  const started = channel.start({
    agent: { chat: async () => ({ text: "" }) },
    abortSignal: controller.signal,
    quota: {} as never,
    logger: {
      info: async () => {},
      warn: async () => {},
      error: async () => {},
      debug: async () => {},
    },
    control: {
      events: { subscribe: () => () => undefined },
      listSessions: () => [],
    } as never,
    coreVersion: "0.24.11-beta.2",
  } as never);
  await waitUntil(() => clientOptions !== undefined, "client options");
  return {
    channel,
    controller,
    started,
    options: clientOptions!,
    async cleanup() {
      controller.abort();
      await started.catch(() => {});
      rmSync(registryDir, { recursive: true, force: true });
    },
  };
}

test("RelayChannel advertises team.remote.v1 only when enabled or host is injected", async () => {
  const off = await makeChannelHarness();
  try {
    expect(off.options.capabilities).toEqual([]);
  } finally {
    await off.cleanup();
  }

  const host = makeHost();
  const enabled = await makeChannelHarness({ teamRemoteEnabled: true });
  try {
    expect(enabled.options.capabilities).toEqual([TEAM_REMOTE_CAPABILITY]);
  } finally {
    await enabled.cleanup();
  }

  const injected = await makeChannelHarness({ teamRemoteHost: host });
  try {
    expect(injected.options.capabilities).toEqual([TEAM_REMOTE_CAPABILITY]);
  } finally {
    await injected.cleanup();
  }

  const explicitlyOff = await makeChannelHarness({ teamRemoteHost: host, teamRemoteEnabled: false });
  try {
    expect(explicitlyOff.options.capabilities).toEqual([]);
    const responsePromise = new Promise<unknown>((resolve) => {
      explicitlyOff.options.onRequest({
        protocolVersion: 1, kind: "req", id: "open-disabled", type: TEAM_TUNNEL.TEAM_OPEN,
        payload: { linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1" },
      }, resolve);
    });
    expect(await responsePromise).toEqual({
      error: { code: "team-remote-disabled", message: "Remote team link is disabled on this instance" },
    });
  } finally {
    await explicitlyOff.cleanup();
  }

  const disabledReady: unknown[] = [];
  const disabledWithReady = await makeChannelHarness({
    teamRemoteHost: host,
    teamRemoteEnabled: false,
    teamRemoteTransportReady: (input) => {
      disabledReady.push(input.transport);
    },
  });
  try {
    expect(disabledWithReady.options.capabilities).toEqual([]);
    await Bun.sleep(10);
    expect(disabledReady).toEqual([]);
  } finally {
    await disabledWithReady.cleanup();
  }
});

test("RelayChannel routes team frames to RemoteTeamBridge and announces the transport", async () => {
  const host = makeHost();
  const transports: TeamRemoteTransport[] = [];
  const harness = await makeChannelHarness({
    teamRemoteHost: host,
    teamRemoteTransportReady: (input) => {
      transports.push(input.transport);
    },
  });
  try {
    expect(transports).toHaveLength(1);
    expect(typeof transports[0]?.openLink).toBe("function");
    expect(typeof transports[0]?.call).toBe("function");
    expect(typeof transports[0]?.sendEvent).toBe("function");
    expect(typeof transports[0]?.onEvent).toBe("function");
    expect(typeof transports[0]?.onLinkClosed).toBe("function");
    expect(transports[0]?.isConnected()).toBe(true);

    const openResponse = new Promise<unknown>((resolve) => {
      harness.options.onRequest({
        protocolVersion: 1, kind: "req", id: "open-1", type: TEAM_TUNNEL.TEAM_OPEN,
        payload: { linkId: "link-1", leadThreadId: "lead-1", sourceInstanceId: "peer-1" },
      }, resolve);
    });
    expect(await openResponse).toEqual({ ok: true });
    expect(host.opened).toHaveLength(1);

    const callResponse = new Promise<unknown>((resolve) => {
      harness.options.onRequest({
        protocolVersion: 1, kind: "req", id: "call-1", type: TEAM_TUNNEL.TEAM_CALL,
        payload: { linkId: "link-1", method: "catalog", payload: { q: 1 }, sourceInstanceId: "peer-1" },
      }, resolve);
    });
    expect(await callResponse).toEqual({ handled: true });
    expect(host.called).toHaveLength(1);

    const seenEvents: unknown[] = [];
    transports[0]!.onEvent((event) => seenEvents.push(event));
    harness.options.onEvent?.({
      protocolVersion: 1, kind: "event", type: TEAM_TUNNEL.TEAM_EVENT,
      payload: { linkId: "link-1", event: "member.updated", payload: { id: "tm_1" }, sourceInstanceId: "peer-1" },
    });
    expect(seenEvents).toHaveLength(1);
    expect(host.events).toHaveLength(1);

    harness.options.onEvent?.({
      protocolVersion: 1, kind: "event", type: TEAM_TUNNEL.TEAM_LINK_CLOSED,
      payload: { linkId: "link-1", reason: "peer_disconnected" },
    });
    expect(host.closed).toEqual([{ linkId: "link-1", reason: "peer_disconnected" }]);

    harness.options.onDisconnected?.();
    expect(host.disconnected).toBe(1);
  } finally {
    await harness.cleanup();
  }
});
