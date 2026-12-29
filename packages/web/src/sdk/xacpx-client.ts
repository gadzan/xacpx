/**
 * Zero-dependency browser SDK for xacpx hosts.
 *
 * This file is intentionally self-contained: the SDK build emits it as one ESM
 * module with no package imports, so custom HTML, React, Vue, Svelte and vanilla
 * pages can all load `/sdk/xacpx-client.js` directly.
 */

export type XacpxHostMode = "local" | "relay";

export interface XacpxClientOptions {
  baseUrl?: string;
  token?: string;
  instanceId?: string;
  /** Kept false by default. Call ready() only after the custom UI has mounted. */
  autoReady?: boolean;
  /** Test seams; production browsers use the native globals. */
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  location?: Pick<Location, "protocol" | "host">;
  reconnect?: { baseDelayMs?: number; maxDelayMs?: number };
}

export interface XacpxConfig {
  hostMode: XacpxHostMode;
  defaultInstanceId?: string;
  capabilities?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface XacpxInstance {
  id: string;
  name?: string;
  online?: boolean;
  [key: string]: unknown;
}

export interface XacpxSchema {
  version?: number | string;
  rpcs?: unknown;
  realtimeEvents?: unknown;
  [key: string]: unknown;
}

export interface XacpxWebShellStatus {
  mode?: string;
  activeDir?: string | null;
  previewDir?: string | null;
  webHome?: string;
  directory?: string;
  dir?: string;
  path?: string;
  sourcePath?: string;
  previewUrl?: string;
  instanceId?: string;
  [key: string]: unknown;
}

export interface XacpxClient {
  config(): Promise<XacpxConfig>;
  me(): Promise<unknown>;
  login(token: string): Promise<unknown>;
  logout(): Promise<unknown>;
  instances(): Promise<{ instances: XacpxInstance[] }>;
  rpc<T = unknown>(name: string, input?: unknown, opts?: { instanceId?: string }): Promise<T>;
  schema(instanceId?: string): Promise<XacpxSchema>;
  on(eventType: string, listener: (event: unknown) => void): () => void;
  ready(): void;
  rescueUrl(): string;
  webShell: {
    status(): Promise<XacpxWebShellStatus>;
    activate(dir: string): Promise<unknown>;
    preview(dir: string): Promise<unknown>;
    reset(): Promise<unknown>;
    scaffold(input: unknown): Promise<unknown>;
    relayStatus(): Promise<XacpxWebShellStatus>;
    setRelayMode(payload: unknown): Promise<unknown>;
    uploadRelayBundle(payload: unknown): Promise<unknown>;
    resetRelay(): Promise<unknown>;
  };
  dispose(): void;
}

export class XacpxRpcError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    public readonly detail?: string,
  ) {
    super(detail || code);
    this.name = "XacpxRpcError";
  }
}

declare global {
  interface Window {
    __xacpxWebReady?: () => void;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function errorText(value: unknown): string {
  if (value instanceof Error) return value.message;
  return String(value);
}

function instanceIn(input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  if (typeof input.instanceId === "string" && input.instanceId) return input.instanceId;
  if (typeof input.executionInstanceId === "string" && input.executionInstanceId) return input.executionInstanceId;
  return undefined;
}

export function createXacpxClient(options: XacpxClientOptions = {}): XacpxClient {
  const request = options.fetch ?? (globalThis.fetch?.bind(globalThis) as typeof fetch);
  const WebSocketCtor = options.WebSocket ?? globalThis.WebSocket;
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const location = options.location ?? (typeof globalThis.location === "undefined" ? undefined : globalThis.location);
  let token = options.token;
  let configPromise: Promise<XacpxConfig> | null = null;
  let disposed = false;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retry = 0;
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const reconnectBase = options.reconnect?.baseDelayMs ?? 250;
  const reconnectMax = options.reconnect?.maxDelayMs ?? 8_000;

  function endpoint(path: string): string {
    return `${baseUrl}${path}`;
  }

  function socketUrl(): string {
    const explicit = endpoint("/ws/rpc");
    if (/^wss?:\/\//.test(explicit)) return withToken(explicit);
    const origin = baseUrl || (location ? `${location.protocol}//${location.host}` : "");
    const ws = origin.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    return withToken(`${ws}/ws/rpc`);
  }

  function withToken(url: string): string {
    if (!token) return url;
    return `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
  }

  async function read(path: string, init: RequestInit = {}): Promise<unknown> {
    if (!request) throw new Error("fetch is unavailable in this environment");
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    if (token) headers.set("authorization", `Bearer ${token}`);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    const response = await request(endpoint(path), { ...init, headers, credentials: "include" });
    if (response.status === 204) return undefined;
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const record = isRecord(body) ? body : {};
      const code = typeof record.code === "string" ? record.code : typeof record.error === "string" ? record.error : `http-${response.status}`;
      const detail = typeof record.message === "string" ? record.message : typeof record.error === "string" ? record.error : undefined;
      throw new XacpxRpcError(code, response.status, detail);
    }
    if (isRecord(body) && body.ok === false) {
      const code = typeof body.code === "string" ? body.code : typeof body.error === "string" ? body.error : "rpc-failed";
      const detail = typeof body.message === "string" ? body.message : typeof body.error === "string" ? body.error : undefined;
      throw new XacpxRpcError(code, response.status, detail);
    }
    if (isRecord(body) && body.ok === true && "data" in body) return body.data;
    return body;
  }

  async function post(path: string, value: unknown): Promise<unknown> {
    return read(path, { method: "POST", body: JSON.stringify(value ?? {}) });
  }

  function config(): Promise<XacpxConfig> {
    if (!configPromise) {
      configPromise = read("/api/config").then((value) => {
        const raw = isRecord(value) ? value : {};
        return {
          ...raw,
          hostMode: raw.hostMode === "local" ? "local" : "relay",
          ...(typeof raw.defaultInstanceId === "string" ? { defaultInstanceId: raw.defaultInstanceId } : {}),
        } as XacpxConfig;
      });
    }
    return configPromise;
  }

  async function resolveInstanceId(explicit?: string, input?: unknown): Promise<string> {
    const fromInput = instanceIn(input);
    if (explicit || fromInput || options.instanceId) return explicit || fromInput || options.instanceId!;
    const current = await config();
    if (current.defaultInstanceId) return current.defaultInstanceId;
    const listed = await read("/api/instances") as { instances?: XacpxInstance[] };
    const first = listed.instances?.find((entry) => entry.online !== false) ?? listed.instances?.[0];
    if (!first?.id) throw new XacpxRpcError("instance-required", 400, "Relay mode requires an instance id");
    return first.id;
  }

  async function rpc<T = unknown>(name: string, input: unknown = {}, opts: { instanceId?: string } = {}): Promise<T> {
    const current = await config();
    const path = current.hostMode === "relay"
      ? `/api/instances/${encodeURIComponent(await resolveInstanceId(opts.instanceId, input))}/rpc`
      : "/api/rpc";
    return await post(path, { name, input }) as T;
  }

  async function schema(instanceId?: string): Promise<XacpxSchema> {
    const current = await config();
    const suffix = current.hostMode === "relay" && instanceId
      ? `?instanceId=${encodeURIComponent(instanceId)}`
      : "";
    return await read(`/api/rpc/schema${suffix}`) as XacpxSchema;
  }

  function eventType(value: unknown): string | undefined {
    if (!isRecord(value)) return undefined;
    if (typeof value.type === "string") return value.type;
    return eventType(value.data ?? value.event);
  }

  function accept(value: unknown): void {
    const type = eventType(value);
    if (!type) return;
    for (const [filter, callbacks] of listeners) {
      if (filter !== "*" && filter !== type) continue;
      for (const callback of [...callbacks]) callback(value);
    }
  }

  function scheduleReconnect(): void {
    if (disposed || listeners.size === 0 || retryTimer) return;
    retry = Math.min(retry + 1, 6);
    const delay = Math.min(reconnectBase * 2 ** (retry - 1), reconnectMax);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      openSocket();
    }, delay);
  }

  function openSocket(): void {
    if (disposed || socket || listeners.size === 0 || !WebSocketCtor) return;
    const ws = new WebSocketCtor(socketUrl());
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      retry = 0;
    };
    ws.onmessage = (message) => {
      if (socket !== ws) return;
      let parsed: unknown = message.data;
      if (typeof parsed === "string") {
        try { parsed = JSON.parse(parsed); } catch { return; }
      } else if (parsed instanceof Blob) {
        void parsed.text().then((text) => {
          try { accept(JSON.parse(text)); } catch { /* malformed frame */ }
        });
        return;
      } else if (parsed instanceof ArrayBuffer) {
        try { parsed = JSON.parse(new TextDecoder().decode(parsed)); } catch { return; }
      }
      accept(parsed);
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      scheduleReconnect();
    };
    ws.onerror = () => {
      // close is authoritative, matching the main workbench transport.
    };
  }

  function on(eventTypeName: string, listener: (event: unknown) => void): () => void {
    if (disposed) return () => {};
    const callbacks = listeners.get(eventTypeName) ?? new Set();
    callbacks.add(listener);
    listeners.set(eventTypeName, callbacks);
    openSocket();
    return () => {
      callbacks.delete(listener);
      if (callbacks.size === 0) listeners.delete(eventTypeName);
      if (listeners.size === 0) {
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = null;
        socket?.close();
        socket = null;
      }
    };
  }

  const client: XacpxClient = {
    config,
    me: () => read("/api/me"),
    login: async (value) => {
      const result = await post("/api/login", { token: value });
      token = value;
      configPromise = null;
      return result;
    },
    logout: async () => {
      const result = await post("/api/logout", {});
      token = undefined;
      return result;
    },
    instances: async () => await read("/api/instances") as { instances: XacpxInstance[] },
    rpc,
    schema,
    on,
    ready: () => {
      if (typeof window !== "undefined") window.__xacpxWebReady?.();
    },
    rescueUrl: () => `${baseUrl}/?safe=1`,
    webShell: {
      status: () => rpc<XacpxWebShellStatus>("plugin.web_shell.status", {}),
      activate: (dir) => rpc("plugin.web_shell.activate", { dir }),
      preview: (dir) => rpc("plugin.web_shell.preview", { dir }),
      reset: () => rpc("plugin.web_shell.reset", {}),
      scaffold: (input) => rpc("plugin.web_shell.scaffold", input),
      relayStatus: async () => await read("/api/account/web-shell") as XacpxWebShellStatus,
      setRelayMode: (payload) => read("/api/account/web-shell", { method: "PUT", body: JSON.stringify(payload) }),
      uploadRelayBundle: (payload) => read("/api/account/web-shell/bundle", { method: "PUT", body: JSON.stringify(payload) }),
      resetRelay: () => read("/api/account/web-shell", { method: "DELETE" }),
    },
    dispose: () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      socket?.close();
      socket = null;
      listeners.clear();
    },
  };

  if (options.autoReady) client.ready();
  return client;
}

/**
 * Wave 4A public assembly entry (DEV-022 A). The 11 official capability
 * domain ids, verbatim kernel vocabulary. Browser selection is a LOCAL
 * view choice only: it can hide the consumer's own surfaces and probes,
 * never enable server capability — the host instance keeps running
 * whatever its own boot selection chose, and `plugins.list` stays the
 * authority for what actually exists.
 */
export const XACPX_OFFICIAL_DOMAIN_IDS: readonly string[] = [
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

export interface XacpxWorkbenchOptions extends XacpxClientOptions {
  /**
   * Official domains this consumer wants to use. Omitted = full preset,
   * `[]` = kernel-only shell (no domain surface, no domain probes).
   * Unknown ids throw immediately at assembly.
   */
  plugins?: readonly string[];
  /** Instance the directory is sampled from; defaults to the client default. */
  instanceId?: string;
}

export interface XacpxPluginManifestRow {
  id: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface XacpxWorkbench {
  /** The one underlying connection/client (same socket, same token). */
  client: XacpxClient;
  /** The validated selection this consumer assembled with. */
  selectedPlugins: readonly string[];
  /**
   * Sample this workbench target's real `plugins.list` (strict empty
   * input — the instance is routing only) and resolve the effective
   * domain set: selected ∩ listed-and-enabled. A domain the host never
   * booted is reported in `missing`, never silently promised.
   */
  domains(): Promise<{ enabled: string[]; disabled: string[]; missing: string[]; listed: string[] }>;
  /**
   * Local capability question for THIS consumer's view: true only when
   * the domain was both selected here AND enabled on the host at the
   * last `domains()` sample (before any sample: the selection itself,
   * mirroring the workbench's first-frame rule).
   */
  isEnabled(domainId: string): boolean;
  /**
   * Probe/RPC gate for domain-owned calls: rejects WITHOUT touching the
   * wire when the domain is not effectively enabled on the call's own
   * target instance (an unsampled target is sampled first, routing
   * only — another machine's directory never authorizes this call).
   * Non-domain RPC names pass through unchanged.
   */
  rpc<T = unknown>(name: string, input?: unknown, opts?: { instanceId?: string }): Promise<T>;
  /** Release the underlying client (one connection, disposed once). */
  dispose(): void;
}

/** Domain id owning an RPC name prefix, for the gate above. Core prefixes
 * follow kernel RPC_OWNERS (terminal.*, files.*, team.*, desktop.*,
 * workspaces.*, remote.*); extension prefixes follow each domain's
 * fragment rpcPrefixes (plugin.collab.*, plugin.git.*, plugin.admin.*,
 * plugin.bot_caps.*, ...). Kernel-integrated plugins (plugin.market.*,
 * plugin.mcp.*, plugin.web_shell.*, plugin.commands.*) are NOT capability
 * domains and stay transparent. Coverage is locked by test against
 * RPC_OWNERS + the official 220-name snapshot. */
const DOMAIN_RPC_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["terminal.", "plugin-terminal"],
  ["files.", "plugin-files"],
  ["team.", "plugin-team"],
  ["desktop.", "plugin-desktop"],
  ["workspaces.", "plugin-workspaces"],
  ["remote.", "plugin-remote"],
  ["plugin.collab.", "plugin-team"],
  ["plugin.agent_net.", "plugin-agent-net"],
  ["plugin.seamless_switch.", "plugin-agent-net"],
  ["plugin.remote_ctrl.", "plugin-remote-control"],
  ["plugin.files.", "plugin-files"],
  ["plugin.git.", "plugin-files"],
  ["plugin.attachments.", "plugin-files"],
  ["plugin.terminal.", "plugin-terminal"],
  ["plugin.desktop_stream.", "plugin-desktop"],
  ["plugin.worktree.", "plugin-workspaces"],
  ["plugin.admin.", "plugin-workspaces"],
  ["plugin.bots.", "plugin-bots"],
  ["plugin.bot_caps.", "plugin-bots"],
  ["plugin.groups.", "plugin-bots"],
  ["plugin.group.", "plugin-bots"],
  ["plugin.topics.", "plugin-bots"],
  ["plugin.topic.", "plugin-bots"],
  ["plugin.memory.", "plugin-bots"],
  ["plugin.persona_bot.", "plugin-bots"],
  ["plugin.trace.", "plugin-usage"],
  ["plugin.run-receipts.", "plugin-usage"],
  ["plugin.usage.", "plugin-usage"],
  ["plugin.scheduler.", "plugin-scheduler"],
  ["plugin.agent_lifecycle.", "plugin-bots"],
  ["plugin.native_sessions.", "plugin-bots"],
  ["plugin.prompt_prediction.", "plugin-prompt-prediction"],
];

export function createWorkbench(options: XacpxWorkbenchOptions = {}): XacpxWorkbench {
  const { plugins, instanceId, ...clientOptions } = options;
  let selectedPlugins: readonly string[];
  if (plugins === undefined) {
    selectedPlugins = XACPX_OFFICIAL_DOMAIN_IDS;
  } else {
    const known = new Set(XACPX_OFFICIAL_DOMAIN_IDS);
    const unknown = plugins.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `createWorkbench: unknown official plugin domain(s): ${unknown.join(", ")} (expected one of: ${XACPX_OFFICIAL_DOMAIN_IDS.join(", ")})`,
      );
    }
    selectedPlugins = [...new Set(plugins)];
  }
  const client = createXacpxClient({ ...clientOptions, ...(instanceId ? { instanceId } : {}) });
  // One workbench, one directory per target machine. `plugins.list` is a
  // strict empty-input RPC, so the instance travels ONLY as routing
  // (opts.instanceId / the client's pinned instance), never in the input.
  // A directory sampled from machine A must never authorize a call to
  // machine B: an unsampled target is sampled first (routing only), and
  // the gate always decides against the call's own target.
  const samples = new Map<string, ReadonlySet<string>>();
  let primary: ReadonlySet<string> | null = null;
  const targetKey = (target?: string): string => target ?? "";
  async function sampleDirectory(target?: string) {
    const result = await client.rpc<{ plugins?: XacpxPluginManifestRow[] }>("plugins.list", {},
      target ? { instanceId: target } : {});
    const listed = (result.plugins ?? []).map((row) => row.id);
    const enabledRows = new Set((result.plugins ?? []).filter((row) => row.enabled === true).map((row) => row.id));
    const effective = new Set(selectedPlugins.filter((id) => enabledRows.has(id)));
    samples.set(targetKey(target), effective);
    if (targetKey(target) === targetKey(instanceId)) primary = effective;
    return { listed, enabledRows, effective };
  }
  async function domains() {
    const { listed, enabledRows, effective } = await sampleDirectory(instanceId);
    return {
      enabled: selectedPlugins.filter((id) => effective.has(id)),
      disabled: selectedPlugins.filter((id) => listed.includes(id) && !enabledRows.has(id)),
      missing: selectedPlugins.filter((id) => !listed.includes(id)),
      listed: [...listed],
    };
  }
  function isEnabled(domainId: string): boolean {
    if (primary) return primary.has(domainId);
    return selectedPlugins.includes(domainId);
  }
  async function workbenchRpc<T = unknown>(name: string, input?: unknown, opts: { instanceId?: string } = {}): Promise<T> {
    const owned = DOMAIN_RPC_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1];
    if (owned) {
      if (!selectedPlugins.includes(owned)) {
        throw new XacpxRpcError("plugin-disabled", 403, `plugin domain ${owned} is not enabled for this workbench`);
      }
      // Same target precedence the client itself uses (routing opt, then
      // input instance, then this workbench's pin): gate against THAT
      // machine's directory, sampling it first when needed.
      const target = opts.instanceId ?? instanceIn(input) ?? instanceId;
      let effective = samples.get(targetKey(target));
      if (!effective) effective = (await sampleDirectory(target)).effective;
      if (!effective.has(owned)) {
        throw new XacpxRpcError("plugin-disabled", 403, `plugin domain ${owned} is not enabled on the target instance`);
      }
    }
    return client.rpc<T>(name, input, opts);
  }
  return {
    client,
    selectedPlugins,
    domains,
    isEnabled,
    rpc: workbenchRpc,
    dispose: () => client.dispose(),
  };
}

export function describeXacpxError(error: unknown): string {
  return errorText(error);
}
