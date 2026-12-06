import { createServer, type Server } from "node:http";

import { getRequestListener } from "@hono/node-server";
import type { RpcGatewayPort } from "xacpx/plugin-api";
import { WebSocketServer, type WebSocket } from "ws";

import { createLocalWebApp, SESSION_COOKIE, type LocalWebApp, type LocalWebAppOptions } from "./app.js";
import { hostHeaderAllowed, originAllowed } from "./security.js";

export interface LocalWebServer {
  port: number;
  local: LocalWebApp;
  close: () => Promise<void>;
}

/** Own one authenticated RPC socket; every failure path releases its subscription and session entry. */
export function attachRpcSocket(
  ws: WebSocket,
  rpc: RpcGatewayPort,
  session: string | undefined,
  socketsBySession: Map<string, Set<WebSocket>>,
): void {
  if (session) {
    let sockets = socketsBySession.get(session);
    if (!sockets) {
      sockets = new Set();
      socketsBySession.set(session, sockets);
    }
    sockets.add(ws);
  }
  let cleaned = false;
  let unsubscribe = (): void => {};
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    unsubscribe();
    if (!session) return;
    const sockets = socketsBySession.get(session);
    sockets?.delete(ws);
    if (sockets?.size === 0) socketsBySession.delete(session);
  };
  unsubscribe = rpc.subscribe((event) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
  });
  ws.on("close", cleanup);
  ws.on("error", () => {
    cleanup();
    if (ws.readyState !== ws.CLOSED) ws.terminate();
  });
}

export async function startLocalWebServer(options: LocalWebAppOptions): Promise<LocalWebServer> {
  const socketsBySession = new Map<string, Set<WebSocket>>();
  const local = createLocalWebApp({
    ...options,
    onSessionClosed: (session) => {
      options.onSessionClosed?.(session);
      const sockets = socketsBySession.get(session);
      if (!sockets) return;
      socketsBySession.delete(session);
      for (const ws of sockets) {
        if (ws.readyState === ws.OPEN) ws.close(1000, "logged-out");
      }
    },
  });
  const server = createServer(getRequestListener(local.app.fetch));
  const rpcSockets = new WebSocketServer({ noServer: true });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const host = request.headers.host;
    const origin = typeof request.headers.origin === "string" ? request.headers.origin : undefined;
    const session = cookieValue(request.headers.cookie, SESSION_COOKIE);
    if (url.pathname !== "/ws/rpc"
      || !hostHeaderAllowed(host, options.config.host, local.ports.current)
      || !originAllowed(origin, options.config.host, local.ports.current)
      || !local.allows(session)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const rpc = local.rpcGateway;
    if (!rpc) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    rpcSockets.handleUpgrade(request, socket, head, (ws) => {
      attachRpcSocket(ws, rpc, session, socketsBySession);
    });
  });

  await listen(server, options.config.host, options.config.port);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.config.port;
  local.ports.current = port;
  return {
    port,
    local,
    close: () => new Promise((resolve) => {
      local.close();
      for (const client of rpcSockets.clients) client.terminate();
      rpcSockets.close();
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function listen(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}
