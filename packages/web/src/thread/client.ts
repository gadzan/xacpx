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

/**
 * Wave 4A (ARCH-004 section 4.2): selection-validating workbench entry for
 * in-repo consumers. `plugins` names the official capability domains this
 * client wants to use: omitted = full preset, `[]` = kernel-only shell,
 * a list = exactly those domain ids. Unknown ids fail loudly here instead
 * of silently vanishing (CR-016 P3-2) -- check `OFFICIAL_DOMAIN_IDS` for
 * the vocabulary.
 *
 * Honest wiring (DEV-022 A): this module is NOT reachable from the
 * published package (`@ganglion/xacpx-web` exports only `.`, which points
 * at the root resolver), so it cannot be the public entry the docs show.
 * The real public assembly entry is `createWorkbench` in the browser SDK
 * (`src/sdk/xacpx-client.ts`, served at `/sdk/xacpx-client.js`): it wraps
 * the one SDK client, samples the host's real `plugins.list`, and gates
 * domain probes locally. Browser-side selection never enables server
 * capability — the host instance's boot selection (`officialPlugins`)
 * decides what runs, and the UI gates on that manifest (`plugin-gate.ts`).
 * This internal entry therefore only validates + echoes the selection
 * alongside the transport; nothing reads it to enable anything.
 */
export interface CreateWorkbenchOptions extends BrowserThreadTransportOptions {
  plugins?: readonly string[];
}

export const OFFICIAL_DOMAIN_IDS_FRONTEND: readonly string[] = [
  "plugin-files",
  "plugin-terminal",
  "plugin-desktop",
  "plugin-workspaces",
  "plugin-remote",
  "plugin-team",
  "plugin-agent-net",
  "plugin-remote-control",
  "plugin-usage",
  "plugin-scheduler",
  "plugin-bots",
  "plugin-prompt-prediction",
];

export function createWorkbench(options: CreateWorkbenchOptions = {}): ThreadClient & {
  readonly transport: ThreadTransport;
  readonly selectedPlugins: readonly string[];
} {
  const { plugins, ...transportOptions } = options;
  let selectedPlugins: readonly string[];
  if (plugins === undefined) {
    selectedPlugins = OFFICIAL_DOMAIN_IDS_FRONTEND;
  } else {
    const known = new Set(OFFICIAL_DOMAIN_IDS_FRONTEND);
    const unknown = plugins.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `createWorkbench: unknown official plugin domain(s): ${unknown.join(", ")} (expected one of: ${OFFICIAL_DOMAIN_IDS_FRONTEND.join(", ")})`,
      );
    }
    selectedPlugins = [...plugins];
  }
  const transport = createBrowserThreadTransport(transportOptions);
  return Object.assign(createThreadClient(transport), {
    transport,
    selectedPlugins,
  });
}
