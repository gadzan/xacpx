import { expect, test } from "bun:test";

import {
  MSG,
  RELAY_PROTOCOL_VERSION,
  encodeEnvelope,
} from "@ganglion/xacpx-relay-protocol";

import {
  InstanceGateway,
  type GatewaySocket,
} from "../../../../packages/relay/src/gateway/instance-gateway";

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
}

function makeGateway(statuses: boolean[]): InstanceGateway {
  return new InstanceGateway({
    instances: {
      verifyCredential: (id: string, credential: string) => (
        id === "i1" && credential === "test-credential" ? { id, accountId: "account-a" } : undefined
      ),
      redeemPairingToken: () => null,
      registerInstanceForAccount: () => { throw new Error("not used"); },
      touch: () => {},
    } as never,
    accounts: { resolveLoginToken: () => null } as never,
    heartbeatIntervalMs: 60_000,
    onStatusChange: (_instanceId, _accountId, online) => { statuses.push(online); },
  });
}

function authenticate(socket: FakeSocket): void {
  socket.receive(encodeEnvelope({
    protocolVersion: RELAY_PROTOCOL_VERSION,
    kind: "req",
    id: "auth-i1",
    type: MSG.instanceAuth,
    payload: { instanceId: "i1", credential: "test-credential" },
  }));
}

test("disconnect closes the live socket, rejects pending work, and clears online state", async () => {
  const statuses: boolean[] = [];
  const gateway = makeGateway(statuses);
  const socket = new FakeSocket();
  gateway.handleConnection(socket);
  authenticate(socket);
  expect(gateway.isOnline("i1")).toBe(true);
  expect(statuses).toEqual([true]);

  const pending = gateway.sendRequest("i1", "plugin.test", {}).then(() => null, (error: Error) => error);
  gateway.disconnect("i1");

  expect(gateway.isOnline("i1")).toBe(false);
  expect(socket.closed).toEqual({ code: 4408, reason: "disconnected" });
  expect(statuses).toEqual([true, false]);
  expect((await pending)?.message).toBe("instance-disconnected");
});
