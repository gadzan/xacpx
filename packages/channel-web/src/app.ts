import { randomBytes } from "node:crypto";

import { serveStatic } from "@hono/node-server/serve-static";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Hono } from "hono";
import type { RpcGatewayPort } from "xacpx/plugin-api";

import { LOCAL_INSTANCE_ID, localInstanceName, type WebChannelConfig } from "./config.js";
import { hostHeaderAllowed, jsonContentType, originAllowed, tokensMatch } from "./security.js";

export const SESSION_COOKIE = "xacpx_web_session";
const LOCAL_ACCOUNT = "local";
const RPC_BODY_MAX_BYTES = 16 * 1024 * 1024;

export interface LocalWebApp {
  app: Hono;
  ports: { current: number };
  rpcGateway?: RpcGatewayPort;
  allows: (session: string | undefined) => boolean;
  close: () => void;
}

export interface LocalWebAppOptions {
  config: WebChannelConfig;
  port: number;
  webRoot?: string;
  rpcGateway?: RpcGatewayPort;
  now?: () => number;
}

export function createLocalWebApp(options: LocalWebAppOptions): LocalWebApp {
  const { config } = options;
  const ports = { current: options.port };
  const sessions = new Set<string>();
  const instanceName = localInstanceName(config);
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (!hostHeaderAllowed(c.req.header("host"), config.host, ports.current)) {
      return c.json({ error: "forbidden" }, 403);
    }
    const method = c.req.method.toUpperCase();
    const changing = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    if ((changing || c.req.path === "/ws/rpc")
      && !originAllowed(c.req.header("origin"), config.host, ports.current)) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (changing && c.req.path.startsWith("/api/") && !jsonContentType(c.req.header("content-type"))) {
      return c.json({ error: "unsupported-media-type" }, 415);
    }
    return next();
  });

  const signedIn = (cookie: string | undefined): boolean => {
    if (!config.token) return true;
    return cookie !== undefined && sessions.has(cookie);
  };

  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/config" || c.req.path === "/api/login") return next();
    if (!signedIn(getCookie(c, SESSION_COOKIE))) return c.json({ error: "unauthorized" }, 401);
    return next();
  });

  app.post("/api/rpc", async (c) => {
    if (!options.rpcGateway) {
      return c.json({ ok: false, error: "rpc-unavailable", code: "rpc-unavailable" }, 503);
    }
    if (Number(c.req.header("content-length") ?? 0) > RPC_BODY_MAX_BYTES) {
      return c.json({ ok: false, error: "request-too-large", code: "request-too-large" }, 413);
    }
    const body = (await c.req.json().catch(() => undefined)) as unknown;
    return c.json(await options.rpcGateway.handle(body));
  });

  app.get("/api/config", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({
      hostMode: "local",
      auth: { required: Boolean(config.token), mode: "token" },
      capabilities: {
        multiInstance: false,
        pairing: false,
        invites: false,
        webPush: false,
        relayUpdate: false,
        terminal: true,
        desktop: true,
      },
      defaultInstanceId: LOCAL_INSTANCE_ID,
      historyRetention: { mode: "client-side", days: 30, maxPerSession: 2000 },
    });
  });

  app.post("/api/login", async (c) => {
    if (!config.token) return c.json({ username: LOCAL_ACCOUNT });
    const body = (await c.req.json().catch(() => ({}))) as { token?: unknown };
    const token = typeof body.token === "string" ? body.token : "";
    if (!tokensMatch(config.token, token)) return c.json({ error: "unauthorized" }, 401);
    const session = randomBytes(32).toString("base64url");
    sessions.add(session);
    setCookie(c, SESSION_COOKIE, session, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
    });
    return c.json({ username: LOCAL_ACCOUNT });
  });

  app.post("/api/logout", (c) => {
    const session = getCookie(c, SESSION_COOKIE);
    if (session) sessions.delete(session);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  app.get("/api/me", (c) => c.json({ username: LOCAL_ACCOUNT }));

  app.get("/api/instances", (c) => c.json({
    instances: [{ id: LOCAL_INSTANCE_ID, name: instanceName, online: true }],
  }));

  app.get("/api/plugins/:pluginId/web/*", async (c) => {
    const pluginId = c.req.param("pluginId");
    const relPath = c.req.path.slice(`/api/plugins/${pluginId}/web/`.length);
    if (!options.rpcGateway) return c.json({ error: "plugin-assets-unavailable" }, 503);
    try {
      const asset = await options.rpcGateway.resolvePluginWebAsset(pluginId, relPath);
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(asset.body as Uint8Array<ArrayBuffer>, 200, { "Content-Type": asset.contentType });
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : "plugin-asset-not-found";
      return c.json({ error: code }, code === "invalid-plugin-asset" ? 403 : 404);
    }
  });

  if (options.webRoot) {
    const root = options.webRoot;
    app.use("/*", async (c, next) => {
      await next();
      if (c.req.path.startsWith("/api") || c.req.path.startsWith("/ws") || !c.res.ok) return;
      const html = (c.res.headers.get("content-type") ?? "").includes("text/html");
      c.header(
        "Cache-Control",
        !html && c.req.path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
    });
    app.use("/*", serveStatic({ root }));
    app.get("/*", async (c, next) => {
      if (c.req.path.startsWith("/assets/")) {
        await next();
        return;
      }
      return await serveStatic({ path: "index.html", root })(c, next);
    });
  }

  return {
    app,
    ports,
    ...(options.rpcGateway ? { rpcGateway: options.rpcGateway } : {}),
    allows: (session) => !config.token || (session !== undefined && sessions.has(session)),
    close: () => sessions.clear(),
  };
}
