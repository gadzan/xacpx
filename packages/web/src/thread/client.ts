import {
  createRpcClient,
  parseRealtimeEvent,
  type CoreRpcMap,
  type CoreRpcName,
  type RealtimeEvent,
  type RpcClient,
} from "@ganglion/xacpx-relay-protocol";
import { subscribeWebEvents } from "../api/events";

export type ThreadRpcClient = RpcClient<CoreRpcMap>;

/** The one transport seam the Thread engine needs. Tests use a fake; the
 *  dashboard uses the browser adapter below. */
export interface ThreadTransport {
  rpc(name: CoreRpcName, input: unknown): Promise<unknown>;
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
}

export interface ThreadClient {
  readonly rpc: ThreadRpcClient;
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
}

export class ThreadRpcError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super(code);
    this.name = "ThreadRpcError";
  }
}

/** Bind the generated RPC client to a transport without redeclaring any DTO. */
export function createThreadClient(transport: ThreadTransport): ThreadClient {
  return {
    rpc: createRpcClient<CoreRpcMap>((name, input) => transport.rpc(name as CoreRpcName, input)),
    subscribe: (listener) => transport.subscribe(listener),
  };
}

const REALTIME_TYPES = new Set<string>([
  "thread.event",
  "interaction.updated",
  "runtime.status",
  "terminal.output",
  "plugin.changed",
]);

/** Accept only the unified envelope; legacy `kind`-tagged frames stay out. */
export function toRealtimeEvent(value: unknown): RealtimeEvent | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string" || !REALTIME_TYPES.has(type)) return undefined;
  try {
    return parseRealtimeEvent(value);
  } catch {
    return undefined;
  }
}

export interface BrowserThreadTransportOptions {
  /** New RPC gateway. Wave 4B wires the hub endpoint. */
  url?: string;
  fetch?: typeof fetch;
  /** Test seam / app-specific subscription; defaults to the dashboard /ws pipe. */
  subscribe?: (listener: (event: RealtimeEvent) => void) => () => void;
}

/**
 * Browser transport for the Thread engine.
 *
 * RPCs use one request shape (`{ name, input }`) so the hub can hand them
 * straight to `RpcRegistry.dispatch`. Events are filtered through the unified
 * envelope; the old `kind`-tagged control events are intentionally ignored.
 */
export function createBrowserThreadTransport(
  options: BrowserThreadTransportOptions = {},
): ThreadTransport {
  const request = options.fetch ?? globalThis.fetch.bind(globalThis);
  const url = options.url ?? "/api/rpc";
  return {
    async rpc(name, input) {
      const response = await request(url, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, input }),
      });
      const body = await response.json().catch(() => undefined) as
        | { result?: unknown; error?: string }
        | undefined;
      if (!response.ok) {
        throw new ThreadRpcError(body?.error ?? "rpc-failed", response.status);
      }
      return body?.result;
    },
    subscribe(listener) {
      if (options.subscribe) {
        return options.subscribe((value) => {
          const realtime = toRealtimeEvent(value);
          if (realtime) listener(realtime);
        });
      }
      return subscribeWebEvents((event) => {
        const realtime = toRealtimeEvent(event);
        if (realtime) listener(realtime);
      });
    },
  };
}

export function createBrowserThreadClient(
  options: BrowserThreadTransportOptions = {},
): ThreadClient {
  return createThreadClient(createBrowserThreadTransport(options));
}
