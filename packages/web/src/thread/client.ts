import {
  createRpcClient,
  type CoreRpcMap,
  type CoreRpcName,
  type RealtimeEvent,
  type RpcClient,
} from "@ganglion/xacpx-relay-protocol";
import {
  createWorkbenchTransport,
  toRealtimeEvent,
  type ConnectionLifecycleListener,
  type ThreadTransport,
  type ThreadHostConfig,
  type ThreadHostInstance,
  type RpcRouting,
  type WorkbenchTransportOptions,
} from "./transport";

export { ThreadRpcError, toRealtimeEvent } from "./transport";
export type { ConnectionLifecycleState, ConnectionLifecycleListener, ThreadTransport, WorkbenchTransportOptions } from "./transport";

export type ThreadRpcClient = RpcClient<CoreRpcMap>;

export interface ThreadClient {
  readonly rpc: ThreadRpcClient;
  pluginRpc<T>(name: string, input: unknown, routing?: RpcRouting): Promise<T>;
  config?(): Promise<ThreadHostConfig>;
  instances?(): Promise<{ instances: ThreadHostInstance[] }>;
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
  onReconnect(listener: () => void): () => void;
  onConnectionState(listener: ConnectionLifecycleListener): () => void;
  onUnauthorized(listener: () => void): () => void;
  setAuthToken(token: string | undefined): void;
  dispose(): void;
}

/** Bind the generated RPC client to a transport without redeclaring any DTO. */
export function createThreadClient(transport: ThreadTransport): ThreadClient {
  return {
    rpc: createRpcClient<CoreRpcMap>((name, input) => transport.rpc(name as CoreRpcName, input)),
    pluginRpc: <T>(name: string, input: unknown, routing?: RpcRouting) =>
      transport.rpc(name as CoreRpcName, input, routing) as Promise<T>,
    config: transport.config?.bind(transport),
    instances: transport.instances?.bind(transport),
    subscribe: (listener) => transport.subscribe(listener),
    onReconnect: (listener) => transport.onReconnect?.(listener) ?? (() => {}),
    onConnectionState: (listener) => transport.onConnectionState?.(listener) ?? (() => {}),
    onUnauthorized: (listener) => transport.onUnauthorized?.(listener) ?? (() => {}),
    setAuthToken: (token) => transport.setAuthToken?.(token),
    dispose: () => transport.dispose?.(),
  };
}

export interface BrowserThreadTransportOptions extends WorkbenchTransportOptions {
  /** Test seam / app-specific subscription; defaults to the gateway `/ws/rpc`. */
  subscribe?: (listener: (event: unknown) => void) => () => void;
}

/**
 * Browser transport for the Thread engine.
 *
 * RPCs use one request shape (`{ name, input }`) so the hub can hand them
 * straight to `RpcRegistry.dispatch`. Events are filtered through the unified
 * envelope; old `kind`-tagged control events are intentionally ignored.
 */
export function createBrowserThreadTransport(
  options: BrowserThreadTransportOptions = {},
): ThreadTransport {
  return createWorkbenchTransport(options);
}

export function createBrowserThreadClient(
  options: BrowserThreadTransportOptions = {},
): ThreadClient {
  return createThreadClient(createBrowserThreadTransport(options));
}
