import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";

import type { RelayLogger } from "../logging.js";
import { startHeartbeat } from "./heartbeat.js";

interface WebSocketLike {
  readyState: number;
  bufferedAmount?: number;
  send(data: string): void;
  close?(): void;
  terminate?(): void;
  on(event: "close", listener: () => void): unknown;
  on(event: "pong", listener: () => void): unknown;
  ping?(): void;
}

/** ws readyState OPEN (avoid importing the ws package for one constant). */
const WS_OPEN = 1;
/** Same stalled-client ceiling as the dashboard `/ws` plane. */
const BACKPRESSURE_MAX = 4 * 1024 * 1024;

export interface RpcWebGatewayOptions {
  logger?: RelayLogger;
}

/**
 * Account-scoped fan-out for `/ws/rpc`.
 *
 * The dashboard's existing `/ws` carries `WebServerEvent` wrappers for history
 * and control rendering. The unified RPC stream is deliberately separate: a
 * connector publishes one validated `RealtimeEvent`, and every browser socket
 * belonging to that connector's account receives it verbatim. No cross-account
 * socket is ever iterated, so instance isolation is a property of the map key,
 * not of a filter that a later change could forget.
 */
export class RpcWebGateway {
  private readonly sockets = new Map<string, Set<WebSocketLike>>();

  constructor(private readonly options: RpcWebGatewayOptions = {}) {}

  register(accountId: string, socket: WebSocketLike): void {
    let set = this.sockets.get(accountId);
    if (!set) {
      set = new Set();
      this.sockets.set(accountId, set);
    }
    set.add(socket);
    startHeartbeat(socket, undefined, undefined, this.options.logger);
    socket.on("close", () => {
      const current = this.sockets.get(accountId);
      if (!current) return;
      current.delete(socket);
      if (current.size === 0) this.sockets.delete(accountId);
    });
  }

  /** Returns how many sockets accepted the frame (0 = nobody listening). */
  broadcast(accountId: string, event: RealtimeEvent): number {
    const set = this.sockets.get(accountId);
    if (!set) return 0;
    const frame = JSON.stringify(event);
    let delivered = 0;
    for (const socket of set) {
      if (typeof socket.readyState === "number" && socket.readyState !== WS_OPEN) continue;
      if (typeof socket.bufferedAmount === "number" && socket.bufferedAmount > BACKPRESSURE_MAX) {
        // Evict only the stalled socket; its close listener removes it from the set.
        try {
          socket.terminate?.();
        } catch {
          // already gone
        }
        continue;
      }
      try {
        socket.send(frame);
        delivered++;
      } catch {
        // A throw from one peer must not starve the rest of the account.
      }
    }
    return delivered;
  }

  close(): void {
    for (const set of this.sockets.values()) {
      for (const socket of set) {
        try {
          socket.close?.();
        } catch {
          // already gone
        }
      }
    }
    this.sockets.clear();
  }
}
