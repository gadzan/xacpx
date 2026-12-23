import type { IncomingMessage } from "node:http";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { WebSocketServer } from "ws";
import {
  DESKTOP_TICKET_TTL_MS,
  DESKTOP_WS_MAX_PAYLOAD_BYTES,
  MAX_DESKTOP_TICKET_LENGTH,
  parseRealtimeEvent,
  type RealtimeEvent,
} from "@ganglion/xacpx-relay-protocol";

import { createSqlDriver, initSchema, retireMessageTables, type SqlDriver } from "./db.js";
import { AccountStore } from "./stores/accounts.js";
import { InstanceStore } from "./stores/instances.js";
import { PushSubscriptionStore } from "./stores/push-subscriptions.js";
import { RelaySettingsStore } from "./stores/relay-settings.js";
import { WebShellStore } from "./stores/web-shells.js";
import { DEFAULT_REQUEST_TIMEOUT_MS, InstanceGateway } from "./gateway/instance-gateway.js";
import { TUNNEL } from "./gateway/protocol.js";
import { RpcWebGateway } from "./gateway/rpc-web-gateway.js";
import { DesktopStreamGateway } from "./gateway/desktop-stream-gateway.js";
import { vapidFromEnv, validateVapidConfig, type VapidConfig } from "./push.js";
import { createApp } from "./http/app.js";
import { createRelayUpdateChecker, readRelayVersion } from "./version.js";
import { RelayAutoUpdateService, type RelayAutoUpdateServiceDeps } from "./updater/relay-auto-update-service.js";
import { startMaintenanceLoop } from "./maintenance.js";
import { createNoopRelayLogger, type RelayLogger } from "./logging.js";

const WEB_CLIENT_MAX_PAYLOAD_BYTES = 256 * 1024;

export interface RelayRuntime {
  db: SqlDriver;
  accounts: AccountStore;
  instances: InstanceStore;
  pushSubscriptions: PushSubscriptionStore;
  relaySettings: RelaySettingsStore;
  relayAutoUpdate: RelayAutoUpdateService;
  webShells: WebShellStore;
  gateway: InstanceGateway;
  rpcWeb: RpcWebGateway;
  desktop: DesktopStreamGateway;
  app: ReturnType<typeof createApp>;
  close(): void;
}

export interface CreateRuntimeOptions {
  webRoot?: string;
  webShellBundleRoot?: string;
  requestTimeoutMs?: number;
  trustProxy?: boolean;
  serving?: boolean;
  vapid?: VapidConfig | null;
  logger?: RelayLogger;
  now?: () => Date;
  /** Wave 29 phase 3 seams; split fake install+handoff keeps tests off the real installer. */
  relayAutoUpdate?: Pick<RelayAutoUpdateServiceDeps, "installUpdate" | "handOffForRelaunch" | "fetchLatestVersion" | "classifyInput"> | false;
  /**
   * Operator declaration, forwarded only by the production serving
   * entry from `XACPX_RELAY_AUTO_UPDATE_RESTART=systemd`: this process
   * runs under systemd Restart=always, so a clean exit 0 relaunches.
   * Must never be hardcoded true by server code — an undeclared
   * process classifies unsupported and never installs. Management CLI
   * processes never set it.
   */
  relaunchDeclared?: boolean;
  /** Real systemd presence (INVOCATION_ID), forwarded by the start entry. */
  systemdSupervised?: boolean;
}

export async function createRelayRuntime(
  dbPath: string,
  options: CreateRuntimeOptions = {},
): Promise<RelayRuntime> {
  const db = await createSqlDriver(dbPath);
  initSchema(db);
  const logger = options.logger ?? createNoopRelayLogger();
  if (options.serving) {
    retireMessageTables(db, (dropped) => {
      if (dropped > 0) {
        logger.warn(
          "relay.history.retired",
          `dropped legacy messages table and VACUUMed (${dropped} rows)`,
          {},
        );
      }
    });
  }

  const accounts = new AccountStore(db);
  const instances = new InstanceStore(db);
  const pushSubscriptions = new PushSubscriptionStore(db);
  const relaySettings = new RelaySettingsStore(db);
  const temporaryWebShellBundleRoot = !options.webShellBundleRoot && dbPath === ":memory:"
    ? join(tmpdir(), "xacpx-relay-web-shells", randomUUID())
    : undefined;
  const webShellBundleRoot = options.webShellBundleRoot ?? temporaryWebShellBundleRoot ?? join(dirname(resolve(dbPath)), "web-shells");
  const webShells = new WebShellStore(db, { bundleRoot: webShellBundleRoot });
  const rpcWeb = new RpcWebGateway({ logger });
  const desktop = new DesktopStreamGateway({ logger });
  const gateway = new InstanceGateway({
    accounts,
    instances,
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    logger,
    onEvent: (instanceId, accountId, envelope) => {
      if (envelope.type !== TUNNEL.rpcEvent) return;
      const payload = envelope.payload as { event?: unknown } | undefined;
      if (!payload || typeof payload !== "object") return;
      try {
        // instanceId here is the authenticated connector identity bound to
        // this socket, never a value taken from the event payload.
        rpcWeb.broadcast(accountId, parseRealtimeEvent(payload.event), instanceId);
      } catch (err) {
        logger.warn("relay.rpc.event_invalid", "dropped an invalid realtime event", {
          instanceId,
          error: String(err),
        });
      }
    },
    onStatusChange: (instanceId, accountId, online, capabilities) => {
      if (!online) desktop.closeForInstance(instanceId);
      const row = instances.getOwned(instanceId, accountId);
      const event: RealtimeEvent = {
        type: "runtime.status",
        status: {
          instanceId,
          ...(row?.name ? { name: row.name } : {}),
          online,
          capabilities: [...capabilities],
        },
      };
      rpcWeb.broadcast(accountId, event);
    },
  });

  const vapid = options.vapid !== undefined ? options.vapid : vapidFromEnv(process.env);
  const validatedVapid = validateVapidConfig(vapid);
  const checkUpdate = createRelayUpdateChecker({ current: readRelayVersion() });
  const relayAutoUpdateOptions = options.relayAutoUpdate === false ? undefined : (options.relayAutoUpdate ?? {});
  const relayAutoUpdate = new RelayAutoUpdateService({
    settings: relaySettings,
    activityCounts: () => {
      const gatewayCounts = gateway.activityCounts();
      return {
        pending: gatewayCounts.pending,
        remoteLeases: gatewayCounts.remoteLeases,
        desktopStreams: desktop.streamRegistry.activeCount(),
      };
    },
    readCurrentVersion: () => readRelayVersion(),
    ...(relayAutoUpdateOptions?.installUpdate ? { installUpdate: relayAutoUpdateOptions.installUpdate } : {}),
    ...(relayAutoUpdateOptions?.handOffForRelaunch ? { handOffForRelaunch: relayAutoUpdateOptions.handOffForRelaunch } : {}),
    ...(relayAutoUpdateOptions?.fetchLatestVersion ? { fetchLatestVersion: relayAutoUpdateOptions.fetchLatestVersion } : {}),
    classifyInput: {
      ...(relayAutoUpdateOptions?.classifyInput ?? {}),
      // The real systemd marker (forwarded by the start entry) is the
      // only supervised signal; pm2/other markers never qualify here.
      ...(options.systemdSupervised === true ? { supervised: true } : {}),
      ...(options.relaunchDeclared === true
        ? { relaunchDeclared: true }
        : { relaunchDeclared: false }),
    },
  });
  // Only the production serving process starts the updater poll. A
  // management CLI builds the runtime to read/write config and must
  // not start polling, probing, or impersonate the hub runtime.
  if (relayAutoUpdateOptions && options.serving === true) relayAutoUpdate.start();
  const app = createApp({
    accounts,
    instances,
    gateway,
    ...(options.webRoot ? { webRoot: options.webRoot } : {}),
    ...(options.trustProxy !== undefined ? { trustProxy: options.trustProxy } : {}),
    checkUpdate,
    ...(validatedVapid ? { vapidPublicKey: () => validatedVapid.publicKey } : {}),
    pushSubscriptions,
    webShells,
    relayAutoUpdate,
    logger,
  });

  return {
    db,
    accounts,
    instances,
    pushSubscriptions,
    relaySettings,
    relayAutoUpdate,
    webShells,
    gateway,
    rpcWeb,
    desktop,
    app,
    close: () => {
      relayAutoUpdate.dispose();
      rpcWeb.close();
      if (temporaryWebShellBundleRoot) rmSync(temporaryWebShellBundleRoot, { recursive: true, force: true });
      db.close();
    },
  };
}

export interface StartRelayOptions {
  dbPath: string;
  httpPort: number;
  wsPort?: number;
  host?: string;
  webRoot?: string;
  webShellBundleRoot?: string;
  requestTimeoutMs?: number;
  trustProxy?: boolean;
  vapid?: VapidConfig | null;
  logger?: RelayLogger;
  /** Operator opt-in forwarded from the CLI start entry; never hardcoded. */
  relaunchDeclared?: boolean;
  /** Real systemd marker forwarded from the CLI start entry. */
  systemdSupervised?: boolean;
}

export interface RunningRelay {
  runtime: RelayRuntime;
  httpPort: number;
  wsPort: number | null;
  close(): Promise<void>;
}

export async function startRelayServer(options: StartRelayOptions): Promise<RunningRelay> {
  const runtime = await createRelayRuntime(options.dbPath, {
    ...(options.webRoot ? { webRoot: options.webRoot } : {}),
    ...(options.webShellBundleRoot ? { webShellBundleRoot: options.webShellBundleRoot } : {}),
    serving: true,
    ...(options.relaunchDeclared === true ? { relaunchDeclared: true } : {}),
    ...(options.systemdSupervised === true ? { systemdSupervised: true } : {}),
    ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    ...(options.vapid !== undefined ? { vapid: options.vapid } : {}),
    ...(options.trustProxy !== undefined ? { trustProxy: options.trustProxy } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
  });
  const host = options.host ?? "0.0.0.0";
  const stopMaintenance = startMaintenanceLoop(
    { accounts: runtime.accounts, instances: runtime.instances },
    {},
    60 * 60 * 1000,
  );

  const httpServer: ServerType = await new Promise((resolve, reject) => {
    let server: ServerType;
    try {
      server = serve(
        { fetch: runtime.app.fetch, port: options.httpPort, hostname: host },
        () => resolve(server),
      );
    } catch (err) {
      reject(err);
    }
  });

  const dedicated = options.wsPort !== undefined;
  const rpcWss = new WebSocketServer({ noServer: true, maxPayload: WEB_CLIENT_MAX_PAYLOAD_BYTES });
  const desktopBrowserWss = new WebSocketServer({ noServer: true, maxPayload: DESKTOP_WS_MAX_PAYLOAD_BYTES });
  const desktopConnectorWss = new WebSocketServer({ noServer: true, maxPayload: DESKTOP_WS_MAX_PAYLOAD_BYTES });
  let gatewayWss: WebSocketServer | undefined;
  let dedicatedControlWss: WebSocketServer | undefined;
  let gatewayHttpServer: ServerType | undefined;

  if (dedicated) {
    const dedicatedHttpServer = createServer((_req, res) => {
      res.writeHead(426, { "Content-Type": "text/plain" });
      res.end("Upgrade Required");
    });
    gatewayHttpServer = dedicatedHttpServer;
    dedicatedControlWss = new WebSocketServer({ noServer: true });
    dedicatedHttpServer.on("upgrade", (req, socket, head) => {
      const path = (req.url ?? "").split("?")[0] ?? "";
      if (path === "/desktop/instance") {
        attachConnectorDesktop(req, socket, head, runtime, desktopConnectorWss);
        return;
      }
      dedicatedControlWss!.handleUpgrade(req, socket, head, (ws) => runtime.gateway.handleConnection(ws));
    });
    await new Promise<void>((resolve, reject) => {
      const onErr = (err: unknown) => reject(err instanceof Error ? err : new Error(String(err)));
      dedicatedHttpServer.once("error", onErr);
      dedicatedHttpServer.listen(options.wsPort, host, () => {
        dedicatedHttpServer.removeListener("error", onErr);
        resolve();
      });
    });
  } else {
    gatewayWss = new WebSocketServer({ noServer: true });
  }

  httpServer.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (path === "/ws/rpc") {
      const accountId = sessionAccountId(req, runtime);
      if (!accountId) {
        socket.destroy();
        return;
      }
      let pluginAttribution = false;
      try {
        pluginAttribution = new URL(req.url ?? "", "http://localhost").searchParams.get("pluginAttribution") === "1";
      } catch {
        pluginAttribution = false;
      }
      rpcWss.handleUpgrade(req, socket, head, (ws) => runtime.rpcWeb.register(accountId, ws, { pluginAttribution }));
      return;
    }
    if (path === "/desktop/observe") {
      const accountId = sessionAccountId(req, runtime);
      if (!accountId) {
        socket.destroy();
        return;
      }
      const ticket = desktopTicketFromUrl(req.url ?? "");
      if (!ticket) {
        socket.destroy();
        return;
      }
      desktopBrowserWss.handleUpgrade(req, socket, head, (ws) => {
        const attached = runtime.desktop.attachBrowser(ticket, adaptDesktopSocket(ws), accountId);
        if (!attached.ok) {
          try {
            ws.close(4403, attached.reason);
          } catch {
            // already gone
          }
        }
      });
      return;
    }
    if (!dedicated && (path === "/" || path === "/gateway" || path.startsWith("/gateway/"))) {
      if (!gatewayWss) return;
      gatewayWss.handleUpgrade(req, socket, head, (ws) => runtime.gateway.handleConnection(ws));
      return;
    }
    if (!dedicated && path === "/desktop/instance") {
      attachConnectorDesktop(req, socket, head, runtime, desktopConnectorWss);
      return;
    }
    socket.destroy();
  });

  const httpPort = (httpServer.address() as { port: number }).port;
  const wsPort = dedicated && gatewayHttpServer
    ? (gatewayHttpServer.address() as { port: number } | null)?.port ?? null
    : null;

  return {
    runtime,
    httpPort,
    wsPort,
    close: async () => {
      stopMaintenance();
      await new Promise<void>((resolve) => rpcWss.close(() => resolve()));
      await new Promise<void>((resolve) => desktopBrowserWss.close(() => resolve()));
      await new Promise<void>((resolve) => desktopConnectorWss.close(() => resolve()));
      if (gatewayWss) await new Promise<void>((resolve) => gatewayWss!.close(() => resolve()));
      if (dedicatedControlWss) await new Promise<void>((resolve) => dedicatedControlWss!.close(() => resolve()));
      if (gatewayHttpServer) {
        await new Promise<void>((resolve) => gatewayHttpServer!.close(() => resolve()));
      }
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      runtime.close();
    },
  };
}

function attachConnectorDesktop(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  runtime: RelayRuntime,
  wss: WebSocketServer,
): void {
  const ticket = desktopTicketFromUrl(req.url ?? "");
  if (!ticket) {
    try {
      socket.destroy();
    } catch {
      // gone
    }
    return;
  }
  const precheck = runtime.desktop.precheckConnectorTicket(ticket);
  if (!precheck.ok) {
    try {
      socket.destroy();
    } catch {
      // gone
    }
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const attached = runtime.desktop.attachConnector(precheck.claim, adaptDesktopSocket(ws));
    if (!attached.ok) {
      try {
        ws.close(4403, attached.reason);
      } catch {
        // gone
      }
    }
  });
}

function sessionAccountId(req: IncomingMessage, runtime: RelayRuntime): string | null {
  const token = parseCookie(req.headers.cookie ?? "")["xrelay_session"];
  return token ? runtime.accounts.getSessionAccount(token)?.id ?? null : null;
}

export function desktopTicketFromUrl(url: string): string | null {
  const query = url.split("?")[1] ?? "";
  for (const part of query.split("&")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx) !== "ticket") continue;
    let ticket: string;
    try {
      ticket = decodeURIComponent(part.slice(idx + 1));
    } catch {
      return null;
    }
    if (ticket.length === 0 || ticket.length > MAX_DESKTOP_TICKET_LENGTH) return null;
    return ticket;
  }
  return null;
}

function adaptDesktopSocket(ws: {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
  on(event: "error", listener: (err: unknown) => void): unknown;
}): {
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  readonly bufferedAmount: number;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
} {
  ws.on("error", () => {});
  return ws;
}

export function desktopDiagnosticsFromEnv(env: Record<string, string | undefined>): boolean {
  const raw = env.XACPX_RELAY_DESKTOP_DIAGNOSTICS;
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function parseCookie(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}
