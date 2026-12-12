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

interface RpcWebSocketEntry {
  socket: WebSocketLike;
  /** Browser opted in (pluginAttribution=1) on this socket's upgrade. */
  pluginAttribution: boolean;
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
 *
 * One narrow exception: a socket that opted in with `pluginAttribution=1`
 * receives `plugin.changed` frames wrapped as `{ data, instanceId }`, where
 * `instanceId` is the Hub-authenticated source instance (never taken from
 * the frame payload). Every other socket — and every other event type —
 * receives the validated event byte-for-byte as before, so existing strict
 * consumers keep parsing the same raw frames.
 */
export class RpcWebGateway {
  private readonly sockets = new Map<string, Set<RpcWebSocketEntry>>();

  constructor(private readonly options: RpcWebGatewayOptions = {}) {}

  register(accountId: string, socket: WebSocketLike, options: { pluginAttribution?: boolean } = {}): void {
    let set = this.sockets.get(accountId);
    if (!set) {
      set = new Set();
      this.sockets.set(accountId, set);
    }
    const entry: RpcWebSocketEntry = { socket, pluginAttribution: options.pluginAttribution === true };
    set.add(entry);
    startHeartbeat(socket, undefined, undefined, this.options.logger);
    socket.on("close", () => {
      const current = this.sockets.get(accountId);
      if (!current) return;
      current.delete(entry);
      if (current.size === 0) this.sockets.delete(accountId);
    });
  }

  /**
   * Returns how many sockets accepted the frame (0 = nobody listening).
   * `sourceInstanceId` is the authenticated connector identity; it is only
   * surfaced to sockets that opted in, and only around `plugin.changed`.
   */
  broadcast(accountId: string, event: RealtimeEvent, sourceInstanceId?: string): number {
    const set = this.sockets.get(accountId);
    if (!set) return 0;
    const rawFrame = JSON.stringify(event);
    const attributedFrame = sourceInstanceId && event.type === "plugin.changed"
      ? JSON.stringify({ data: event, instanceId: sourceInstanceId })
      : rawFrame;
    let delivered = 0;
    for (const entry of set) {
      const { socket } = entry;
      const frame = entry.pluginAttribution ? attributedFrame : rawFrame;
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
      for (const entry of set) {
        try {
          entry.socket.close?.();
        } catch {
          // already gone
        }
      }
    }
    this.sockets.clear();
  }
}
