import {
  parseRealtimeEvent,
  type CoreRpcName,
  type RealtimeEvent,
} from "@ganglion/xacpx-relay-protocol";

export type RealtimeListener = (event: RealtimeEvent, sourceInstanceId?: string) => void;
export type ReconnectListener = () => void;
export type UnauthorizedListener = () => void;
export type ConnectionLifecycleState = "connecting" | "open" | "reconnecting" | "closed";
export type ConnectionLifecycleListener = (state: ConnectionLifecycleState) => void;

export class ThreadRpcError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    /** Server-supplied human detail, when the gateway carries one. */
    public readonly detail?: string,
  ) {
    super(detail || code);
    this.name = "ThreadRpcError";
  }
}

/** The one transport seam the Thread engine needs. */
export interface ThreadTransport {
  rpc(name: CoreRpcName, input: unknown, routing?: RpcRouting): Promise<unknown>;
  /** Host metadata used to seed the local instance before remote discovery. */
  config?(): Promise<ThreadHostConfig>;
  /** Host-local instance list (`/api/instances`), when available. */
  instances?(): Promise<{ instances: ThreadHostInstance[] }>;
  subscribe(listener: RealtimeListener): () => void;
  /** Invoked after `/ws/rpc` re-opens following a drop. */
  onReconnect?(listener: ReconnectListener): () => void;
  /** Live WebSocket lifecycle, independent of application frames. */
  onConnectionState?(listener: ConnectionLifecycleListener): () => void;
  /** Invoked when an RPC is rejected as unauthenticated. */
  onUnauthorized?(listener: UnauthorizedListener): () => void;
  setAuthToken?(token: string | undefined): void;
  dispose?(): void;
}

export type WorkbenchTransportMode = "local" | "relay";

export interface RpcRouting {
  /** Route the call to this instance without adding the field to the RPC input. */
  instanceId?: string;
}

export interface ThreadHostConfig {
  hostMode?: WorkbenchTransportMode;
  defaultInstanceId?: string;
}

export interface ThreadHostInstance {
  id: string;
  name?: string;
  online?: boolean;
}

export interface WorkbenchTransportOptions {
  /** Explicit routing mode. Defaults to local `/api/rpc`. */
  mode?: WorkbenchTransportMode;
  /** Default instance for relay routing when an RPC input carries none. */
  instanceId?: string;
  /** Origin/prefix prepended to API paths. Empty means same-origin. */
  baseUrl?: string;
  /** Explicit RPC WebSocket path; defaults to `/ws/rpc`. */
  wsPath?: string;
  /** Bearer token for HTTP and the `token` query on the RPC socket. */
  token?: string | (() => string | undefined);
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Test seam; defaults to `location` when present. */
  location?: Pick<Location, "protocol" | "host">;
  /** Test seam; replaces the browser socket entirely. */
  subscribe?: (listener: (event: unknown) => void) => () => void;
  onUnauthorized?: UnauthorizedListener;
  reconnect?: { baseDelayMs?: number; maxDelayMs?: number };
}

const REALTIME_TYPES = new Set<string>([
  "thread.event",
  "interaction.updated",
  "runtime.status",
  "terminal.output",
  "plugin.changed",
]);

function candidateEvent(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  // A direct realtime event may carry an `event` payload (thread.event), so only
  // unwrap a single `data` wrapper. An event-less JSON transport frame may be
  // `{ event: <realtime> }`, which the fallback handles without touching the
  // thread.event payload.
  if (typeof record.type === "string") return value;
  return record.data ?? record.event ?? value;
}

export function toRealtimeEvent(value: unknown): RealtimeEvent | undefined {
  const candidate = candidateEvent(value);
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const type = (candidate as { type?: unknown }).type;
  if (typeof type !== "string" || !REALTIME_TYPES.has(type)) return undefined;
  try {
    return parseRealtimeEvent(candidate);
  } catch {
    return undefined;
  }
}

/**
 * Parse one realtime frame, surfacing the Hub's authenticated source
 * instance when it wrapped a `plugin.changed` event in the
 * `{ data, instanceId }` envelope this transport opted into. The inner
 * event is parsed by the strict schema unchanged; the outer instanceId is
 * transport metadata, never part of the event itself. Raw frames (direct
 * local, old Hub, every other event type) carry no source.
 */
export function parseRealtimeFrame(
  value: unknown,
): { event: RealtimeEvent; sourceInstanceId?: string } | undefined {
  const event = toRealtimeEvent(value);
  if (!event || event.type !== "plugin.changed") return event ? { event } : undefined;
  if (typeof value !== "object" || value === null) return { event };
  const record = value as Record<string, unknown>;
  if (typeof record.type === "string") return { event };
  if (record.data === undefined) return { event };
  const source = record.instanceId;
  return typeof source === "string" && source.length > 0
    ? { event, sourceInstanceId: source }
    : { event };
}

function tokenValue(options: WorkbenchTransportOptions): string | undefined {
  return typeof options.token === "function" ? options.token() : options.token;
}

function originOf(options: WorkbenchTransportOptions): string {
  return options.baseUrl?.replace(/\/+$/, "") ?? "";
}

function realtimeOrigin(options: WorkbenchTransportOptions): string {
  const base = originOf(options);
  if (base) return base;
  const location = options.location ?? (typeof globalThis.location === "undefined" ? undefined : globalThis.location);
  if (!location) return "";
  return `${location.protocol}//${location.host}`;
}

function instanceIdIn(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const record = input as { instanceId?: unknown; executionInstanceId?: unknown };
  if (typeof record.instanceId === "string" && record.instanceId.length > 0) return record.instanceId;
  // Target-local reads (for example `remote.agents.list`) carry only the
  // execution instance. The owner instance always wins when both are present,
  // because thread mutations belong to the store that owns the thread.
  return typeof record.executionInstanceId === "string" && record.executionInstanceId.length > 0
    ? record.executionInstanceId
    : undefined;
}

function scopeInstanceIdIn(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const value = (input as { instanceId?: unknown }).instanceId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Where one RPC goes.
 *
 * Local mode talks to the daemon's `/api/rpc`. Relay mode addresses the target
 * instance explicitly; a hub-level RPC with no instance (for example
 * `remote.instances.list`) still uses `/api/rpc` on the hub.
 */
export function rpcEndpoint(
  options: Pick<WorkbenchTransportOptions, "mode" | "baseUrl" | "instanceId" | "location">,
  input: unknown,
  routingInstanceId?: string,
): string {
  const origin = originOf(options);
  const mode = options.mode ?? "local";
  if (mode === "relay") {
    const instanceId = routingInstanceId ?? instanceIdIn(input) ?? options.instanceId;
    if (instanceId) return `${origin}/api/instances/${encodeURIComponent(instanceId)}/rpc`;
  }
  return `${origin}/api/rpc`;
}

/** Absolute `/ws/rpc` URL for RPC realtime frames, including the explicit token. */
export function realtimeEndpoint(options: WorkbenchTransportOptions): string {
  const explicit = options.wsPath;
  if (explicit && /^wss?:\/\//.test(explicit)) {
    return withAttributionAndToken(explicit, options);
  }
  const origin = realtimeOrigin(options);
  const wsOrigin = origin
    ? origin.replace(/^http:/, "ws:").replace(/^https:/, "wss:")
    : (options.location?.protocol === "https:" ? "wss://" : "ws://") + (options.location?.host ?? "");
  return withAttributionAndToken(`${wsOrigin}${explicit ?? "/ws/rpc"}`, options);
}

function withAttributionAndToken(url: string, options: WorkbenchTransportOptions): string {
  // Relay browsers opt in on the existing socket: the Hub answers with the
  // authenticated source instance wrapped around plugin.changed frames.
  // Old Hubs ignore the parameter; direct-local sockets never receive a
  // wrapped frame. Local mode does not declare.
  const declared = options.mode === "relay" ? appendQuery(url, "pluginAttribution", "1") : url;
  return appendToken(declared, tokenValue(options));
}

function appendQuery(url: string, key: string, value: string): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}${key}=${encodeURIComponent(value)}`;
}

function appendToken(url: string, token: string | undefined): string {
  if (!token) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

interface RpcEnvelope {
  ok?: unknown;
  data?: unknown;
  error?: unknown;
  code?: unknown;
  message?: unknown;
}

function envelopeError(body: RpcEnvelope | undefined, status: number): ThreadRpcError {
  const code = typeof body?.code === "string" && body.code.length > 0
    ? body.code
    : typeof body?.error === "string" && body.error.length > 0
      ? body.error
      : "rpc-failed";
  const detail = typeof body?.message === "string" && body.message.length > 0
    ? body.message
    : typeof body?.error === "string" && body.error.length > 0
      ? body.error
      : undefined;
  return new ThreadRpcError(code, status, detail);
}

async function parseSocketData(data: unknown): Promise<unknown> {
  if (typeof data === "string") {
    try { return JSON.parse(data); } catch { return undefined; }
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    try { return JSON.parse(await data.text()); } catch { return undefined; }
  }
  if (data instanceof ArrayBuffer) {
    try { return JSON.parse(new TextDecoder().decode(data)); } catch { return undefined; }
  }
  if (ArrayBuffer.isView(data)) {
    try { return JSON.parse(new TextDecoder().decode(data)); } catch { return undefined; }
  }
  return undefined;
}

interface SocketLike {
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
  send(data: string): void;
}

/**
 * Production transport for the Thread workbench.
 *
 * One HTTP envelope (`{ ok, data }` / `{ ok: false, error, code }`), one realtime
 * channel, and one reconnect path. The event filter is applied HERE rather than
 * in each consumer, so a malformed or legacy frame cannot reach pane state.
 */
export function createWorkbenchTransport(
  options: WorkbenchTransportOptions = {},
): ThreadTransport {
  const request = options.fetch ?? (globalThis.fetch.bind(globalThis) as typeof fetch);
  const listeners = new Set<RealtimeListener>();
  const reconnectListeners = new Set<ReconnectListener>();
  const unauthorizedListeners = new Set<UnauthorizedListener>();
  const connectionListeners = new Set<ConnectionLifecycleListener>();
  let connectionState: ConnectionLifecycleState = "connecting";
  let socket: SocketLike | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pipeOff: (() => void) | null = null;
  let retry = 0;
  let everOpened = false;
  let closed = false;
  let authToken = tokenValue(options);
  const reconnectBase = options.reconnect?.baseDelayMs ?? 250;
  const reconnectMax = options.reconnect?.maxDelayMs ?? 8_000;
  let hostConfigPromise: Promise<ThreadHostConfig> | undefined;
  let resolvedMode: WorkbenchTransportMode | undefined;
  let modePromise: Promise<WorkbenchTransportMode> | undefined;
  let socketAttributionDeclared = false;

  async function loadHostConfig(): Promise<ThreadHostConfig> {
    const headers: Record<string, string> = {};
    if (authToken) headers.authorization = `Bearer ${authToken}`;
    const response = await request(`${originOf(options)}/api/config`, {
      credentials: "include",
      headers,
    });
    if (!response.ok) throw new ThreadRpcError("host-config-unavailable", response.status);
    return await response.json() as ThreadHostConfig;
  }

  function hostConfig(): Promise<ThreadHostConfig> {
    hostConfigPromise ??= loadHostConfig().catch((error) => {
      hostConfigPromise = undefined;
      throw error;
    });
    return hostConfigPromise;
  }

  async function effectiveMode(): Promise<WorkbenchTransportMode> {
    if (options.mode) return options.mode;
    if (resolvedMode) return resolvedMode;
    modePromise ??= hostConfig()
      .then((config) => {
        resolvedMode = config.hostMode === "relay" ? "relay" : "local";
        return resolvedMode;
      })
      .catch(() => {
        // A config blip must not latch this transport into local routing. The
        // next call retries; a successful host answer is cached above.
        modePromise = undefined;
        return "local";
      });
    return await modePromise;
  }

  function notifyUnauthorized(): void {
    options.onUnauthorized?.();
    for (const listener of [...unauthorizedListeners]) listener();
  }

  function emitConnectionState(next: ConnectionLifecycleState): void {
    if (connectionState === next) return;
    connectionState = next;
    for (const listener of [...connectionListeners]) {
      try { listener(next); } catch { /* a status renderer must not break the socket */ }
    }
  }

  function scheduleReconnect(): void {
    if (closed || listeners.size === 0 || retryTimer) return;
    retry = Math.min(retry + 1, 6);
    const delay = Math.min(reconnectBase * 2 ** (retry - 1), reconnectMax);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      openSocket();
    }, delay);
  }

  function openSocket(): void {
    if (closed || listeners.size === 0 || socket) return;
    if (options.subscribe) {
      everOpened = true;
      emitConnectionState("open");
      return;
    }
    const Ctor = options.WebSocket ?? globalThis.WebSocket;
    if (!Ctor) {
      emitConnectionState("closed");
      return;
    }
    emitConnectionState(everOpened ? "reconnecting" : "connecting");
    const socketMode = options.mode ?? resolvedMode;
    socketAttributionDeclared = socketMode === "relay";
    const ws = new Ctor(realtimeEndpoint({ ...options, mode: socketMode, token: authToken })) as unknown as SocketLike;
    socket = ws;
    if (!socketAttributionDeclared) {
      // Auto-detected mode: once the host confirms relay, reopen this one
      // socket with the attribution declaration. Explicit local never does.
      void effectiveMode().then((mode) => {
        if (mode === "relay" && socket === ws && !socketAttributionDeclared && !closed && listeners.size > 0) {
          closeSocket();
          openSocket();
        }
      }).catch(() => {});
    }
    const isCurrent = (): boolean => socket === ws;
    ws.onopen = () => {
      if (!isCurrent()) return;
      const reconnected = everOpened;
      everOpened = true;
      retry = 0;
      emitConnectionState("open");
      if (reconnected) {
        for (const listener of [...reconnectListeners]) {
          try { listener(); } catch { /* one pane must not block the others */ }
        }
      }
    };
    ws.onmessage = (event) => {
      if (!isCurrent()) return;
      void parseSocketData(event.data).then((parsed) => {
        if (!isCurrent()) return;
        const frame = parseRealtimeFrame(parsed);
        if (!frame) return;
        for (const listener of [...listeners]) {
          if (frame.sourceInstanceId) listener(frame.event, frame.sourceInstanceId);
          else listener(frame.event);
        }
      });
    };
    ws.onclose = () => {
      if (!isCurrent()) return;
      socket = null;
      if (closed || listeners.size === 0) {
        emitConnectionState("closed");
        return;
      }
      emitConnectionState("reconnecting");
      scheduleReconnect();
    };
    ws.onerror = () => {
      // Close is the authoritative signal; some runtimes fire only one of these.
      if (isCurrent()) ws.close();
    };
  }

  function closeSocket(): void {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const current = socket;
    socket = null;
    current?.close();
    if (closed || listeners.size === 0) emitConnectionState("closed");
    else if (current) emitConnectionState("reconnecting");
  }

  const transport: ThreadTransport = {
    async config() {
      return await hostConfig();
    },

    async instances() {
      const headers: Record<string, string> = {};
      if (authToken) headers.authorization = `Bearer ${authToken}`;
      const response = await request(`${originOf(options)}/api/instances`, {
        credentials: "include",
        headers,
      });
      if (!response.ok) throw new ThreadRpcError("host-instances-unavailable", response.status);
      return await response.json() as { instances: ThreadHostInstance[] };
    },

    async rpc(name, input, routing) {
      const mode = await effectiveMode();
      const scopeInstanceId = routing?.instanceId ?? scopeInstanceIdIn(input);
      const url = rpcEndpoint({ ...options, mode }, input, scopeInstanceId);
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (authToken) headers.authorization = `Bearer ${authToken}`;
      const response = await request(url, {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({
          ...(mode === "relay" && scopeInstanceId ? { instanceId: scopeInstanceId } : {}),
          name,
          ...(input === undefined ? {} : { input }),
        }),
      });
      const body = await response.json().catch(() => undefined) as RpcEnvelope | undefined;
      if (!response.ok || body?.ok === false) {
        if (response.status === 401 || body?.code === "unauthorized" || body?.error === "unauthorized") {
          notifyUnauthorized();
        }
        throw envelopeError(body, response.status);
      }
      if (body?.ok !== true) {
        throw new ThreadRpcError("invalid-envelope", response.status);
      }
      return body.data;
    },

    subscribe(listener) {
      listeners.add(listener);
      if (options.subscribe) {
        // One caller-supplied pipe broadcasts to every consumer; each consumer
        // still observes the same filtered events.
        if (!pipeOff) {
          pipeOff = options.subscribe((value) => {
            const frame = parseRealtimeFrame(value);
            if (!frame) return;
            for (const current of [...listeners]) {
              if (frame.sourceInstanceId) current(frame.event, frame.sourceInstanceId);
              else current(frame.event);
            }
          });
        }
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0 && pipeOff) {
            pipeOff();
            pipeOff = null;
            emitConnectionState("closed");
          }
        };
      }
      openSocket();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) closeSocket();
      };
    },

    onReconnect(listener) {
      reconnectListeners.add(listener);
      return () => { reconnectListeners.delete(listener); };
    },

    onConnectionState(listener) {
      connectionListeners.add(listener);
      try { listener(connectionState); } catch { /* status renderer */ }
      return () => { connectionListeners.delete(listener); };
    },

    onUnauthorized(listener) {
      unauthorizedListeners.add(listener);
      return () => { unauthorizedListeners.delete(listener); };
    },

    setAuthToken(token) {
      if (token === authToken) return;
      authToken = token;
      if (socket) {
        closeSocket();
        openSocket();
      }
    },

    dispose() {
      closed = true;
      listeners.clear();
      reconnectListeners.clear();
      unauthorizedListeners.clear();
      pipeOff?.();
      pipeOff = null;
      closeSocket();
      connectionListeners.clear();
    },
  };

  return transport;
}
