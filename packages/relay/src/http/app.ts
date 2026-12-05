import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { serveStatic } from "@hono/node-server/serve-static";
import { createECDH } from "node:crypto";

import type { AccountRow, AccountStore } from "../stores/accounts.js";
import type { InstanceStore } from "../stores/instances.js";
import type { PushSubscriptionStore } from "../stores/push-subscriptions.js";
import { isAllowedPushEndpoint } from "../push.js";
import type { RelayLogger } from "../logging.js";
import { clientIp } from "./client-ip.js";
import { readRelayVersion, type UpdateCheck } from "../version.js";

export interface GatewayForApp {
  isOnline(instanceId: string): boolean;
  sendRequest(
    instanceId: string,
    type: string,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<unknown>;
}

export interface AppDeps {
  accounts: AccountStore;
  instances: InstanceStore;
  gateway: GatewayForApp;
  webRoot?: string;
  sessionTtlMs?: number;
  pairingTtlMs?: number;
  checkUpdate?: () => Promise<UpdateCheck>;
  trustProxy?: boolean;
  now?: () => Date;
  logger?: RelayLogger;
  vapidPublicKey?: () => string | null;
  pushSubscriptions?: PushSubscriptionStore;
}

const SESSION_COOKIE = "xrelay_session";
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
export const LOGIN_MAX_FAILURES = 10;
const LOGIN_FAILURES_SWEEP_AT = 1024;
const LOGIN_FAILURES_MAX = 4096;
export const GLOBAL_MAX_FAILURES = 200;

const RELAY_RPC_REQUEST_TYPE = "rpc.unified";
const PLUGIN_ASSET_REQUEST_TYPE = "plugin.web.asset";
const RPC_MAX_BODY_BYTES = 16 * 1024 * 1024;

function rewritePluginAsset(asset: unknown, prefix: string): unknown {
  if (typeof asset !== "string" || !asset.startsWith("/api/plugins/")) return asset;
  return `${prefix}${asset.slice("/api".length)}`;
}

function rewritePluginMarketAssets(
  response: unknown,
  name: unknown,
  instanceId: string,
): unknown {
  if (name !== "plugin.market.catalog" && name !== "plugin.market.install" && name !== "plugin.market.reload") return response;
  if (typeof response !== "object" || response === null || !("ok" in response) || response.ok !== true) return response;
  const data = "data" in response ? response.data : undefined;
  if (typeof data !== "object" || data === null) return response;
  const prefix = `/api/instances/${encodeURIComponent(instanceId)}`;
  const plugins = "plugins" in data && Array.isArray(data.plugins) ? data.plugins : undefined;
  if (plugins) {
    return {
      ...response,
      data: {
        ...data,
        plugins: plugins.map((plugin: unknown) => typeof plugin === "object" && plugin !== null
          ? {
              ...plugin,
              ...("webAssetUrl" in plugin ? { webAssetUrl: rewritePluginAsset(plugin.webAssetUrl, prefix) } : {}),
              ...("styleAssetUrl" in plugin ? { styleAssetUrl: rewritePluginAsset(plugin.styleAssetUrl, prefix) } : {}),
            }
          : plugin),
      },
    };
  }
  const plugin = "plugin" in data && typeof data.plugin === "object" && data.plugin !== null ? data.plugin : undefined;
  if (!plugin) return response;
  return {
    ...response,
    data: {
      ...data,
      plugin: {
        ...plugin,
        ...("webAssetUrl" in plugin ? { webAssetUrl: rewritePluginAsset(plugin.webAssetUrl, prefix) } : {}),
        ...("styleAssetUrl" in plugin ? { styleAssetUrl: rewritePluginAsset(plugin.styleAssetUrl, prefix) } : {}),
      },
    },
  };
}

type UnifiedRpcResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: string; code: string };

type Vars = { Variables: { account: AccountRow } };

function requireJson(contentType: string | undefined): boolean {
  return (contentType ?? "").toLowerCase().includes("application/json");
}

function isUnifiedRpcRequest(body: unknown): body is { name: string; input?: unknown } {
  return typeof body === "object"
    && body !== null
    && typeof (body as { name?: unknown }).name === "string";
}

async function forwardUnifiedRpc(
  gateway: GatewayForApp,
  instanceId: string,
  request: { name: string; input?: unknown },
): Promise<UnifiedRpcResponse> {
  try {
    const result = await gateway.sendRequest(instanceId, RELAY_RPC_REQUEST_TYPE, {
      name: request.name,
      ...(request.input === undefined ? {} : { input: request.input }),
    });
    if (typeof result === "object"
      && result !== null
      && typeof (result as { ok?: unknown }).ok === "boolean") {
      return result as UnifiedRpcResponse;
    }
    return { ok: false, error: "invalid connector response", code: "rpc-failed" };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      code: typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : "rpc-failed",
    };
  }
}

export function createApp(deps: AppDeps): Hono<Vars> {
  const sessionTtlMs = deps.sessionTtlMs ?? 7 * 24 * 60 * 60 * 1000;
  const pairingTtlMs = deps.pairingTtlMs ?? 10 * 60 * 1000;
  const trustProxy = deps.trustProxy ?? false;
  const now = deps.now ?? (() => new Date());

  const loginFailures = new Map<string, { count: number; windowStart: number }>();
  let globalFailures = { count: 0, windowStart: 0 };

  function sweepPerIpLoginFailures(nowMs: number): void {
    if (loginFailures.size <= LOGIN_FAILURES_SWEEP_AT) return;
    for (const [ip, entry] of loginFailures) {
      if (nowMs - entry.windowStart >= LOGIN_WINDOW_MS) loginFailures.delete(ip);
    }
    if (loginFailures.size <= LOGIN_FAILURES_MAX) return;
    const oldest = [...loginFailures.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart);
    for (let i = 0; i < oldest.length && loginFailures.size > LOGIN_FAILURES_MAX; i++) {
      const entry = oldest[i];
      if (entry) loginFailures.delete(entry[0]);
    }
  }

  function recordFailure(ip: string, nowMs: number): void {
    const perIp = loginFailures.get(ip);
    loginFailures.set(ip, perIp && nowMs - perIp.windowStart < LOGIN_WINDOW_MS
      ? { count: perIp.count + 1, windowStart: perIp.windowStart }
      : { count: 1, windowStart: nowMs });
    globalFailures = nowMs - globalFailures.windowStart >= LOGIN_WINDOW_MS
      ? { count: 1, windowStart: nowMs }
      : { count: globalFailures.count + 1, windowStart: globalFailures.windowStart };
  }

  function isRateLimited(ip: string, nowMs: number): boolean {
    if (nowMs - globalFailures.windowStart < LOGIN_WINDOW_MS && globalFailures.count >= GLOBAL_MAX_FAILURES) {
      return true;
    }
    const perIp = loginFailures.get(ip);
    return !!perIp
      && nowMs - perIp.windowStart < LOGIN_WINDOW_MS
      && perIp.count >= LOGIN_MAX_FAILURES;
  }

  const app = new Hono<Vars>();

  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Frame-Options", "DENY");
    await next();
  });

  app.post("/api/login", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const body = (await c.req.json().catch(() => ({}))) as { token?: string };
    const nowMs = now().getTime();
    sweepPerIpLoginFailures(nowMs);
    const ip = clientIp(c, trustProxy);
    if (isRateLimited(ip, nowMs)) {
      deps.logger?.info("relay.login.rejected", "login rejected", { reason: "rate-limited", ip });
      return c.json({ error: "too-many-attempts" }, 429);
    }
    const result = deps.accounts.resolveLoginToken(body.token ?? "");
    if (!result) {
      recordFailure(ip, nowMs);
      deps.logger?.info("relay.login.rejected", "login rejected", { reason: "invalid-token", ip });
      return c.json({ error: "invalid-token" }, 401);
    }
    const session = deps.accounts.createWebSession(result.account.id, result.loginTokenId, sessionTtlMs);
    setCookie(c, SESSION_COOKIE, session, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      maxAge: Math.floor(sessionTtlMs / 1000),
    });
    return c.json({ username: result.account.username });
  });

  app.post("/api/register", (c) => c.json({ error: "not-found" }, 404));
  app.post("/api/invites", (c) => c.json({ error: "not-found" }, 404));

  app.post("/api/invites/redeem", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const body = (await c.req.json().catch(() => ({}))) as { code?: string };
    const nowMs = now().getTime();
    sweepPerIpLoginFailures(nowMs);
    const ip = clientIp(c, trustProxy);
    if (isRateLimited(ip, nowMs)) {
      deps.logger?.info("relay.invite.rejected", "invite redeem rejected", { reason: "rate-limited", ip });
      return c.json({ error: "too-many-attempts" }, 429);
    }
    const result = deps.accounts.redeemInviteCode(typeof body.code === "string" ? body.code : "");
    if (!result) {
      recordFailure(ip, nowMs);
      deps.logger?.info("relay.invite.rejected", "invite redeem rejected", { reason: "invalid-code", ip });
      return c.json({ error: "invalid-code" }, 401);
    }
    deps.logger?.info("relay.invite.redeemed", "invite redeemed", { accountId: result.accountId });
    return c.json({ token: result.token, username: result.username });
  });

  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/login"
      || c.req.path === "/api/invites/redeem"
      || (c.req.path === "/api/config" && c.req.method === "GET")) {
      return next();
    }
    const token = getCookie(c, SESSION_COOKIE);
    const account = token ? deps.accounts.getSessionAccount(token) : null;
    if (!account) return c.json({ error: "unauthorized" }, 401);
    c.set("account", account);
    return next();
  });

  app.post("/api/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) deps.accounts.deleteWebSession(token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/api/me", (c) => c.json({ username: c.get("account").username }));

  app.get("/api/config", (c) => {
    let webPush = false;
    try {
      webPush = Boolean(deps.vapidPublicKey?.());
    } catch {
      webPush = false;
    }
    c.header("Cache-Control", "no-store");
    return c.json({
      hostMode: "relay",
      auth: { required: true, mode: "token" },
      capabilities: {
        multiInstance: true,
        pairing: true,
        invites: true,
        webPush,
        relayUpdate: true,
        terminal: true,
        desktop: true,
      },
      historyRetention: { mode: "client-side", days: 30, maxPerSession: 2000 },
    });
  });

  app.get("/api/version", async (c) => {
    const check = deps.checkUpdate
      ?? (async (): Promise<UpdateCheck> => ({
        current: readRelayVersion(),
        latest: null,
        updateAvailable: false,
      }));
    return c.json(await check());
  });

  app.get("/api/web-push/vapid-public-key", (c) => {
    return c.json({ publicKey: deps.vapidPublicKey ? deps.vapidPublicKey() : null });
  });

  app.put("/api/web-push/subscriptions", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    if (!deps.pushSubscriptions) return c.json({ error: "push-disabled" }, 503);
    const account = c.get("account");
    const body = (await c.req.json().catch(() => ({}))) as {
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
    };
    const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
    const p256dh = typeof body.keys?.p256dh === "string" ? body.keys.p256dh : "";
    const auth = typeof body.keys?.auth === "string" ? body.keys.auth : "";
    if (!isAllowedPushEndpoint(endpoint) || endpoint.length > 2048 || !validPushMaterial(p256dh, auth)) {
      return c.json({ error: "invalid-payload" }, 400);
    }
    deps.pushSubscriptions.upsert({ accountId: account.id, endpoint, p256dh, auth });
    return c.json({ ok: true });
  });

  app.delete("/api/web-push/subscriptions", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    if (!deps.pushSubscriptions) return c.json({ error: "push-disabled" }, 503);
    const account = c.get("account");
    const body = (await c.req.json().catch(() => ({}))) as { endpoint?: unknown };
    const endpoint = typeof body.endpoint === "string" ? body.endpoint : "";
    if (!endpoint || endpoint.length > 2048) return c.json({ error: "invalid-payload" }, 400);
    return c.json({
      ok: true,
      deleted: deps.pushSubscriptions.deleteByEndpointAndAccount(account.id, endpoint),
    });
  });

  app.get("/api/instances", (c) => {
    const account = c.get("account");
    const rows = deps.instances.listByAccount(account.id).map((row) => ({
      ...row,
      online: deps.gateway.isOnline(row.id),
    }));
    return c.json({ instances: rows });
  });

  app.post("/api/instances/pairing-token", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const account = c.get("account");
    const body = (await c.req.json().catch(() => ({}))) as { name?: string };
    const issued = deps.instances.issuePairingToken(account.id, body.name, pairingTtlMs);
    return c.json({ token: issued.token, expiresAt: issued.expiresAt });
  });

  app.patch("/api/instances/:id", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const body = (await c.req.json().catch(() => ({}))) as { name?: string };
    const name = (body.name ?? "").trim();
    if (!name) return c.json({ error: "invalid-name" }, 400);
    const ok = deps.instances.rename(c.req.param("id"), c.get("account").id, name);
    return ok ? c.json({ ok: true }) : c.json({ error: "not-found" }, 404);
  });

  app.delete("/api/instances/:id", (c) => {
    const removed = deps.instances.remove(c.req.param("id"), c.get("account").id);
    return removed ? c.json({ ok: true }) : c.json({ error: "not-found" }, 404);
  });

  app.post("/api/rpc", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const account = c.get("account");
    if (tooLarge(c.req.header("content-length"))) {
      return c.json({ error: "payload-too-large" }, 413);
    }
    const body = (await c.req.json().catch(() => ({}))) as { instanceId?: unknown; name?: unknown; input?: unknown };
    const instanceId = body.instanceId;
    if (typeof instanceId !== "string" || !isUnifiedRpcRequest(body)) {
      return c.json({ ok: false, error: "invalid-request", code: "invalid-request" }, 400);
    }
    if (!deps.instances.getOwned(instanceId, account.id)) return c.json({ error: "not-found" }, 404);
    return c.json(rewritePluginMarketAssets(await forwardUnifiedRpc(deps.gateway, instanceId, body), body.name, instanceId));
  });

  app.post("/api/instances/:id/rpc", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const account = c.get("account");
    const instance = deps.instances.getOwned(c.req.param("id"), account.id);
    if (!instance) return c.json({ error: "not-found" }, 404);
    if (tooLarge(c.req.header("content-length"))) {
      return c.json({ error: "payload-too-large" }, 413);
    }
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; input?: unknown };
    if (!isUnifiedRpcRequest(body)) {
      return c.json({ ok: false, error: "invalid-request", code: "invalid-request" }, 400);
    }
    return c.json(rewritePluginMarketAssets(await forwardUnifiedRpc(deps.gateway, instance.id, body), body.name, instance.id));
  });

  app.get("/api/instances/:id/plugins/:pluginId/web/*", async (c) => {
    const account = c.get("account");
    const instance = deps.instances.getOwned(c.req.param("id"), account.id);
    if (!instance) return c.json({ error: "not-found" }, 404);
    const pluginId = c.req.param("pluginId");
    const relPath = c.req.path.slice(`/api/instances/${instance.id}/plugins/${pluginId}/web/`.length);
    try {
      const result = await deps.gateway.sendRequest(
        instance.id,
        PLUGIN_ASSET_REQUEST_TYPE,
        { pluginId, path: relPath },
        { timeoutMs: 10_000 },
      ) as {
        ok?: boolean;
        bodyBase64?: unknown;
        contentType?: unknown;
        error?: unknown;
        code?: unknown;
      };
      if (result.ok !== true || typeof result.bodyBase64 !== "string" || typeof result.contentType !== "string") {
        const code = typeof result.code === "string" ? result.code : "plugin-asset-not-found";
        return c.json({ error: typeof result.error === "string" ? result.error : code }, code === "invalid-plugin-asset" ? 403 : 404);
      }
      const body = Buffer.from(result.bodyBase64, "base64");
      if (body.byteLength > RPC_MAX_BODY_BYTES) return c.json({ error: "plugin-asset-too-large" }, 413);
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(new Uint8Array(body) as Uint8Array<ArrayBuffer>, 200, { "Content-Type": result.contentType });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  });

  if (deps.webRoot) {
    const root = deps.webRoot;
    app.use("/*", async (c, next) => {
      await next();
      const path = c.req.path;
      if (path.startsWith("/api") || path.startsWith("/ws")) return;
      if (!c.res.ok) return;
      const isHtml = (c.res.headers.get("content-type") ?? "").includes("text/html");
      c.header(
        "Cache-Control",
        !isHtml && path.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache",
      );
    });
    app.use("/*", serveStatic({ root }));
    app.get("/*", serveStatic({ path: "index.html", root }));
  }

  return app;
}

function tooLarge(header: string | undefined): boolean {
  const length = Number(header);
  return Number.isFinite(length) && length > RPC_MAX_BODY_BYTES;
}

function validPushMaterial(p256dh: string, auth: string): boolean {
  const STRICT_B64URL = /^[A-Za-z0-9_-]+$/;
  try {
    const p256dhBytes = Buffer.from(p256dh.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    const authBytes = Buffer.from(auth.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (!STRICT_B64URL.test(p256dh)
      || p256dh.length !== 87
      || !STRICT_B64URL.test(auth)
      || auth.length > 64
      || p256dhBytes.length !== 65
      || p256dhBytes[0] !== 0x04
      || authBytes.length < 16) {
      return false;
    }
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    ecdh.computeSecret(p256dhBytes);
    return true;
  } catch {
    return false;
  }
}
