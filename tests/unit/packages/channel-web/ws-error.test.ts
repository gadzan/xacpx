import { EventEmitter } from "node:events";

import { expect, test } from "bun:test";
import type { RpcGatewayPort } from "xacpx/plugin-api";
import type { WebSocket } from "ws";

import { attachRpcSocket } from "../../../../packages/channel-web/src/server";

class FakeSocket extends EventEmitter {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = FakeSocket.CONNECTING;
  readonly OPEN = FakeSocket.OPEN;
  readonly CLOSING = FakeSocket.CLOSING;
  readonly CLOSED = FakeSocket.CLOSED;
  readyState = FakeSocket.OPEN;
  readonly sent: string[] = [];
  terminated = 0;

  send(data: string): void {
    this.sent.push(data);
  }

  terminate(): void {
    this.terminated += 1;
    this.readyState = FakeSocket.CLOSED;
  }
}

function fakeGateway() {
  const listeners = new Set<(event: unknown) => void>();
  const rpc = {
    subscribe: (listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  } as unknown as RpcGatewayPort;
  return {
    rpc,
    listenerCount: () => listeners.size,
    publish: (event: unknown) => {
      for (const listener of [...listeners]) listener(event);
    },
  };
}

test("an RPC socket error cleans only its subscription and session entry", () => {
  const gateway = fakeGateway();
  const socketsBySession = new Map<string, Set<WebSocket>>();
  const socketA = new FakeSocket();
  const socketB = new FakeSocket();
  attachRpcSocket(socketA as unknown as WebSocket, gateway.rpc, "session-a", socketsBySession);
  attachRpcSocket(socketB as unknown as WebSocket, gateway.rpc, "session-b", socketsBySession);

  expect(socketsBySession.get("session-a")?.size).toBe(1);
  expect(socketsBySession.get("session-b")?.size).toBe(1);
  gateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 1 });
  expect(socketA.sent).toHaveLength(1);
  expect(socketB.sent).toHaveLength(1);

  expect(() => socketA.emit("error", new Error("socket reset"))).not.toThrow();
  expect(socketA.terminated).toBe(1);
  expect(socketsBySession.has("session-a")).toBe(false);
  expect(socketsBySession.get("session-b")?.size).toBe(1);
  expect(gateway.listenerCount()).toBe(1);
  expect(socketB.readyState).toBe(FakeSocket.OPEN);

  gateway.publish({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 2 });
  expect(socketA.sent).toHaveLength(1);
  expect(socketB.sent).toHaveLength(2);

  // A late close after the error must not double-unsubscribe or remove another session.
  socketA.emit("close");
  expect(gateway.listenerCount()).toBe(1);
  expect(socketsBySession.get("session-b")?.size).toBe(1);
});
