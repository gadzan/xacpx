import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createECDH } from "node:crypto";
import { extname } from "node:path";

import {
  coreRpcDefinitions,
  realtimeEventSchema,
  RPC_SCHEMA_REQUEST_TYPE,
  WEB_SHELL_ASSET_REQUEST_TYPE,
} from "@ganglion/xacpx-relay-protocol";

import type { AccountRow, AccountStore } from "../stores/accounts.js";
import type { InstanceStore } from "../stores/instances.js";
import type { PushSubscriptionStore } from "../stores/push-subscriptions.js";
import { readStaticAsset, type AccountWebShellStatus, type WebShellAsset, type WebShellStore } from "../stores/web-shells.js";
import { isAllowedPushEndpoint } from "../push.js";
import type { RelayLogger } from "../logging.js";
import { clientIp } from "./client-ip.js";
import { readRelayVersion, type UpdateCheck } from "../version.js";
import type { RelayAutoUpdateService } from "../updater/relay-auto-update-service.js";

export interface GatewayForApp {
  isOnline(instanceId: string): boolean;
  disconnect?(instanceId: string): void;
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
  webShells?: WebShellStore;
  sessionTtlMs?: number;
  pairingTtlMs?: number;
  checkUpdate?: () => Promise<UpdateCheck>;
  /**
   * Hub auto-update service (Wave 29 phase 3). Read-only from the web:
   * there is no admin role, so writes happen only via the trusted local
   * CLI (`xacpx-relay auto-update set ...`).
   */
  relayAutoUpdate?: RelayAutoUpdateService;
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
const RPC_MAX_BODY_BYTES = 2 * 1024 * 1024;
const ATTACHMENT_RPC_MAX_BYTES = 24 * 1024 * 1024;
const ATTACHMENT_RPC_MARKER = "plugin.attachments.upload";
const RPC_PREFIX_MAX_BYTES = 64 * 1024;
const PLUGIN_ASSET_MAX_BYTES = 16 * 1024 * 1024;
const WEB_SHELL_MAX_BODY_BYTES = 24 * 1024 * 1024;
const WEB_SHELL_MAX_ASSET_BYTES = 16 * 1024 * 1024;
const WEB_SHELL_MAX_BASE64_LENGTH = 4 * Math.ceil(WEB_SHELL_MAX_ASSET_BYTES / 3);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

class BodyTooLargeError extends Error {}

interface TopLevelNameScanner {
  feed(bytes: Uint8Array): void;
  name: string | undefined;
}

/** Strictly reads only a depth-1 string value of a top-level `name` key. */
function createTopLevelNameScanner(): TopLevelNameScanner {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let token: number[] | undefined;
  let pending: number[] | undefined;
  let currentKey: string | undefined;
  let name: string | undefined;
  const decode = (raw: number[]): unknown => {
    try { return JSON.parse(Buffer.from(raw).toString("utf8")) as unknown; } catch { return undefined; }
  };
  const consumePending = (next: number): void => {
    if (!pending) return;
    const decoded = decode(pending);
    if (next === 0x3a) {
      currentKey = depth === 1 && typeof decoded === "string" ? decoded : undefined;
    } else {
      if (depth === 1 && currentKey === "name" && typeof decoded === "string") name = decoded;
      currentKey = undefined;
    }
    pending = undefined;
  };
  return {
    get name() { return name; },
    feed(bytes) {
      for (const byte of bytes) {
        if (inString) {
          token!.push(byte);
          if (escaped) escaped = false;
          else if (byte === 0x5c) escaped = true;
          else if (byte === 0x22) {
            inString = false;
            pending = token;
            token = undefined;
          }
          continue;
        }
        if (byte === 0x22) {
          consumePending(byte);
          inString = true;
          token = [byte];
          continue;
        }
        if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
        if (byte === 0x3a) { consumePending(byte); continue; }
        if (byte === 0x2c || byte === 0x7d || byte === 0x5d) {
          consumePending(byte);
          if (depth === 1) currentKey = undefined;
          if (byte !== 0x2c) depth = Math.max(0, depth - 1);
          continue;
        }
        if (byte === 0x7b || byte === 0x5b) {
          consumePending(byte);
          if (depth === 1) currentKey = undefined;
          depth += 1;
        }
      }
    },
  };
}

function isAttachmentUpload(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && (value as { name?: unknown }).name === ATTACHMENT_RPC_MARKER;
}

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

async function readLimitedText(c: Context, maxBytes: number): Promise<string | null> {
  const body = c.req.raw.body;
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

async function readRpcRequest(c: Context): Promise<{ name: string; input?: unknown } | null> {
  const body = c.req.raw.body;
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  const prefix = new Uint8Array(RPC_PREFIX_MAX_BYTES);
  const scanner = createTopLevelNameScanner();
  let prefixLength = 0;
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      if (prefixLength < RPC_PREFIX_MAX_BYTES) {
        const slice = value.subarray(0, RPC_PREFIX_MAX_BYTES - prefixLength);
        prefix.set(slice, prefixLength);
        prefixLength += slice.byteLength;
        scanner.feed(slice);
      }
      const limit = scanner.name === ATTACHMENT_RPC_MARKER ? ATTACHMENT_RPC_MAX_BYTES : RPC_MAX_BODY_BYTES;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError();
      }
    }
  } finally {
    reader.releaseLock();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks, total).toString("utf8")) as unknown;
  } catch {
    return null;
  }
  if (total > RPC_MAX_BODY_BYTES && !isAttachmentUpload(parsed)) throw new BodyTooLargeError();
  return isUnifiedRpcRequest(parsed) ? parsed : null;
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

function coreRpcSchema(): { version: 1; rpcs: Array<{ name: string; domain: string; input: unknown; output: unknown }>; realtimeEvents: Record<string, unknown>; instanceOffline?: boolean } {
  return {
    version: 1,
    rpcs: coreRpcDefinitions.map((definition) => ({
      name: definition.name,
      domain: definition.domain,
      input: definition.input.toJsonSchema(),
      output: definition.output.toJsonSchema(),
    })),
    realtimeEvents: realtimeEventSchema.toJsonSchema() as Record<string, unknown>,
  };
}

function decodeInstanceAsset(value: string): Buffer {
  if (value.length > WEB_SHELL_MAX_BASE64_LENGTH || value.length % 4 !== 0 || !BASE64.test(value)) {
    throw Object.assign(new Error("invalid web shell asset encoding"), { code: "invalid-web-shell-asset" });
  }
  const body = Buffer.from(value, "base64");
  if (body.byteLength > WEB_SHELL_MAX_ASSET_BYTES || body.toString("base64") !== value) {
    throw Object.assign(new Error("invalid web shell asset encoding"), { code: "invalid-web-shell-asset" });
  }
  return body;
}

function injectBootGuard(asset: WebShellAsset, preview = false): WebShellAsset {
  if (!asset.contentType.includes("text/html")) return asset;
  const html = new TextDecoder().decode(asset.body);
  const guard = `<script>(()=>{if(window.__xacpxWebShellGuard)return;window.__xacpxWebShellGuard=true;const preview=${preview ? "true" : "false"};let ready=false;let sent=false;const fail=(reason)=>{if(ready||sent)return;sent=true;if(preview){const box=document.createElement('div');box.setAttribute('role','alert');box.style.cssText='position:fixed;inset:auto 16px 16px;z-index:2147483647;padding:14px 16px;background:#1f2937;color:#fff;border:1px solid #ef4444;border-radius:10px;font:14px system-ui';box.innerHTML='Web Shell failed to start: '+reason+'. <a href="/?safe=1" style="color:#93c5fd">Open safe mode</a>';document.body?.append(box)||document.documentElement.append(box);return;}if(new URLSearchParams(location.search).has('webShellRollback'))return;location.replace('/?safe=1&webShellRollback=1&reason='+encodeURIComponent(reason));};window.__xacpxWebReady=()=>{ready=true};window.__xacpxWebBoot='${preview ? "preview" : "custom"}';window.addEventListener('error',()=>fail('error'));window.addEventListener('unhandledrejection',()=>fail('error'));setTimeout(()=>fail('timeout'),6000);})();</script>`;
  const body = html.includes("</head>") ? html.replace("</head>", `${guard}</head>`) : guard + html;
  return { body: new TextEncoder().encode(body), contentType: asset.contentType };
}

function rewriteScopedUrls(asset: WebShellAsset, prefix: "/__preview/" | "/__rescue/"): WebShellAsset {
  const contentType = asset.contentType.toLowerCase();
  const isHtml = contentType.includes("text/html");
  const isCss = contentType.includes("text/css");
  const isJs = contentType.includes("javascript");
  if (!isHtml && !isCss && !isJs) return asset;
  const excluded = (path: string) => /^(?:sdk|api|ws|desktop|__preview|__rescue)\//.test(path);
  const assetPath = /^(?:assets\/|[^"']+\.(?:js|mjs|css|png|jpg|jpeg|gif|webp|svg|ico|woff2?|wasm|json|map)(?:[?#].*)?)$/i;
  let text = new TextDecoder().decode(asset.body);
  if (isHtml) {
    text = text.replace(/\b(src|href)=(["'])\/(?!\/|sdk\/|api\/|ws\/|desktop\/|__preview\/|__rescue\/)([^"']+)\2/gi, (match, attribute: string, quote: string, path: string) => {
      if (!assetPath.test(path)) return match;
      return `${attribute}=${quote}${prefix}${path}${quote}`;
    });
  }
  if (isCss) {
    text = text.replace(/(@import\s+)(["'])\/([^"']+)\2/gi, (match, lead: string, quote: string, path: string) => excluded(path) ? match : `${lead}${quote}${prefix}${path}${quote}`);
    text = text.replace(/url\(\s*(["']?)\/(?!\/|sdk\/|api\/|ws\/|desktop\/|__preview\/|__rescue\/)([^)"']+)\1\s*\)/gi, (_match, quote: string, path: string) => `url(${quote}${prefix}${path}${quote})`);
  }
  if (isJs) {
    text = text.replace(/(["'])\/([^"']+)\1/g, (match, quote: string, path: string) => excluded(path) || !assetPath.test(path) ? match : `${quote}${prefix}${path}${quote}`);
  }
  return { body: new TextEncoder().encode(text), contentType: asset.contentType };
}

function rewritePreviewUrls(asset: WebShellAsset): WebShellAsset {
  return rewriteScopedUrls(asset, "/__preview/");
}

function rewriteRescueUrls(asset: WebShellAsset): WebShellAsset {
  return rewriteScopedUrls(asset, "/__rescue/");
}

function assetResponse(c: Context, asset: WebShellAsset, cache = "private, no-store"): Response {
  c.header("Cache-Control", cache);
  c.header("Vary", "Cookie");
  c.header("X-Content-Type-Options", "nosniff");
  return c.body(asset.body as Uint8Array<ArrayBuffer>, 200, { "Content-Type": asset.contentType });
}

function assetError(c: Context, error: unknown): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Vary", "Cookie");
  const rawCode = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "";
  const message = error instanceof Error ? error.message : String(error);
  const code = rawCode || (/offline|timeout/i.test(message) ? "instance-offline" : "web-shell-asset-not-found");
  const unavailable = code === "web-shell-unavailable" || code === "web-shell-assets-unavailable" || code === "web-shell-not-configured" || code === "rpc-failed" || /offline|timeout/i.test(code);
  const status = code === "invalid-web-shell-asset" ? 403 : code === "web-shell-asset-too-large" ? 413 : unavailable ? 503 : 404;
  return c.json({ error: code }, status as 403 | 404 | 413 | 503);
}

function webShellError(c: Context, error: unknown): Response {
  c.header("Cache-Control", "private, no-store");
  c.header("Vary", "Cookie");
  const code = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "web-shell-failed";
  const message = error instanceof Error ? error.message : String(error);
  const status = code === "web-shell-bundle-too-large" ? 413
    : code === "web-shell-not-configured" || code === "bundle-required" || code === "preview-bundle-required" ? 409
      : code === "instance-not-owned" ? 404
        : code.startsWith("invalid-") || code.endsWith("-required") ? 400 : 500;
  return c.json({ error: code, message }, status as 400 | 404 | 409 | 413 | 500);
}

function isHtmlNavigation(c: Context): boolean {
  const path = c.req.path;
  return path === "/" || path.endsWith("/") || !extname(path) || [".html", ".htm"].includes(extname(path).toLowerCase());
}

function sessionAccount(c: Context, deps: AppDeps): AccountRow | null {
  const token = getCookie(c, SESSION_COOKIE);
  return token ? deps.accounts.getSessionAccount(token) : null;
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
    c.header("Clear-Site-Data", '"storage"');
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
        webShell: true,
      },
      historyRetention: { mode: "client-side", days: 30, maxPerSession: 2000 },
    });
  });

  app.get("/api/rpc/schema", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    const account = c.get("account");
    const instanceId = c.req.query("instanceId");
    if (!instanceId) return c.json(coreRpcSchema());
    if (!deps.instances.getOwned(instanceId, account.id)) return c.json({ error: "not-found" }, 404);
    if (deps.gateway.isOnline(instanceId)) {
      try {
        const result = await deps.gateway.sendRequest(instanceId, RPC_SCHEMA_REQUEST_TYPE, {}, { timeoutMs: 10_000 }) as { ok?: unknown; schema?: unknown };
        if (result && result.ok === true && typeof result.schema === "object" && result.schema !== null
          && Array.isArray((result.schema as { rpcs?: unknown }).rpcs)) {
          return c.json(result.schema);
        }
      } catch {
        // Offline or older connectors fall back to the built-in core schema.
      }
    }
    return c.json({ ...coreRpcSchema(), instanceOffline: true });
  });

  app.get("/api/account/web-shell", (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    if (!deps.webShells) return c.json({ error: "web-shell-unavailable" }, 503);
    return c.json(deps.webShells.getStatus(c.get("account").id));
  });

  app.put("/api/account/web-shell", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    if (!deps.webShells) return c.json({ error: "web-shell-unavailable" }, 503);
    const account = c.get("account");
    const body = await c.req.json().catch(() => null) as unknown;
    if (typeof body !== "object" || body === null || Array.isArray(body)) return c.json({ error: "invalid-payload" }, 400);
    try {
      return c.json(await deps.webShells.update(account.id, body as Parameters<WebShellStore["update"]>[1], (instanceId, ownerId) => Boolean(deps.instances.getOwned(instanceId, ownerId))));
    } catch (error) {
      return webShellError(c, error);
    }
  });

  app.put("/api/account/web-shell/bundle", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const webShells = deps.webShells;
    if (!webShells) return c.json({ error: "web-shell-unavailable" }, 503);
    if (Number(c.req.header("content-length") ?? 0) > WEB_SHELL_MAX_BODY_BYTES) return c.json({ error: "payload-too-large" }, 413);
    const text = await readLimitedText(c, WEB_SHELL_MAX_BODY_BYTES);
    if (text === null) return c.json({ error: "payload-too-large" }, 413);
    let body: { target?: unknown; files?: unknown };
    try {
      body = JSON.parse(text) as { target?: unknown; files?: unknown };
    } catch {
      return c.json({ error: "invalid-payload" }, 400);
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) return c.json({ error: "invalid-payload" }, 400);
    const target = body.target === undefined ? "active" : body.target;
    if (target !== "active" && target !== "preview") return c.json({ error: "invalid-target" }, 400);
    try {
      return c.json(await webShells.replaceBundle(c.get("account").id, target, body.files));
    } catch (error) {
      return webShellError(c, error);
    }
  });

  app.delete("/api/account/web-shell", async (c) => {
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    if (!deps.webShells) return c.json({ error: "web-shell-unavailable" }, 503);
    try {
      return c.json(await deps.webShells.reset(c.get("account").id));
    } catch (error) {
      return webShellError(c, error);
    }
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

  // Wave 29 phase 3: hub idle auto-update status. The hub has NO admin
  // role (every session account is equal), so there is no trusted web
  // write boundary: GET is session-gated read-only, and the config is
  // changed only from the trusted local machine via
  // `xacpx-relay auto-update ...` (same DB, same operator trust as
  // `add token`). There is deliberately no PATCH endpoint.
  app.get("/api/relay/auto-update", async (c) => {
    if (!deps.relayAutoUpdate) return c.json({ error: "auto-update-unavailable" }, 503);
    // Read-only snapshot: never probes the network or stamps activity.
    const snapshot = deps.relayAutoUpdate.getSnapshot();
    return c.json({
      autoUpdate: snapshot,
      writable: false,
      writeHint: "xacpx-relay auto-update set --enable/--disable [--window-start <0-23> --window-hours <1-24> --quiet <seconds>]",
    });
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
    const instanceId = c.req.param("id");
    const removed = deps.instances.remove(instanceId, c.get("account").id);
    if (!removed) return c.json({ error: "not-found" }, 404);
    // The DB row is gone first so a racing handshake cannot re-register the
    // removed instance; then drop its live socket and every remote lease.
    deps.gateway.disconnect?.(instanceId);
    return c.json({ ok: true });
  });

  app.post("/api/rpc", async (c) => {
    if (!requireJson(c.req.header("content-type"))) return c.json({ error: "unsupported-media-type" }, 415);
    const account = c.get("account");
    if (tooLarge(c.req.header("content-length"))) {
      return c.json({ error: "payload-too-large" }, 413);
    }
    const body = await readRpcRequest(c).catch((error) => {
      if (error instanceof BodyTooLargeError) return "too-large" as const;
      throw error;
    });
    if (body === "too-large") return c.json({ error: "payload-too-large" }, 413);
    if (!body) {
      return c.json({ ok: false, error: "invalid-request", code: "invalid-request" }, 400);
    }
    const request = body as { name: string; input?: unknown; instanceId?: unknown };
    if (request.instanceId === undefined && body.name === "remote.instances.list") {
      const input = typeof body.input === "object" && body.input !== null ? body.input as Record<string, unknown> : {};
      const includeOffline = input.includeOffline === true;
      const instances = deps.instances.listByAccount(account.id)
        .map((row) => ({
          instanceId: row.id,
          online: deps.gateway.isOnline(row.id),
          capabilities: row.capabilities,
          ...(row.name ? { name: row.name } : {}),
        }))
        .filter((instance) => includeOffline || instance.online);
      return c.json({ ok: true, data: { instances } });
    }
    const instanceId = request.instanceId;
    if (typeof instanceId !== "string") {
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
    const body = await readRpcRequest(c).catch((error) => {
      if (error instanceof BodyTooLargeError) return "too-large" as const;
      throw error;
    });
    if (body === "too-large") return c.json({ error: "payload-too-large" }, 413);
    if (!body) {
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
      if (body.byteLength > PLUGIN_ASSET_MAX_BYTES) return c.json({ error: "plugin-asset-too-large" }, 413);
      c.header("Cache-Control", "no-store");
      c.header("X-Content-Type-Options", "nosniff");
      return c.body(new Uint8Array(body) as Uint8Array<ArrayBuffer>, 200, { "Content-Type": result.contentType });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  });

  const builtin = async (c: Context, relPath: string, fallbackIndex = true, rescue = false): Promise<Response> => {
    if (!deps.webRoot) return c.json({ error: "web-root-unavailable" }, 503);
    try {
      const asset = await readStaticAsset(deps.webRoot, relPath, fallbackIndex);
      return assetResponse(c, rescue ? rewriteRescueUrls(asset) : asset);
    } catch (error) {
      return assetError(c, error);
    }
  };

  const instanceAsset = async (instanceId: string, target: "active" | "preview", path: string): Promise<WebShellAsset> => {
    const result = await deps.gateway.sendRequest(instanceId, WEB_SHELL_ASSET_REQUEST_TYPE, { target, path }, { timeoutMs: 10_000 }) as {
      ok?: unknown;
      bodyBase64?: unknown;
      contentType?: unknown;
      error?: unknown;
      code?: unknown;
    };
    if (result.ok !== true || typeof result.bodyBase64 !== "string" || typeof result.contentType !== "string") {
      const code = typeof result.code === "string" ? result.code : "web-shell-asset-not-found";
      throw Object.assign(new Error(typeof result.error === "string" ? result.error : code), { code });
    }
    const body = decodeInstanceAsset(result.bodyBase64);
    return { body: new Uint8Array(body), contentType: result.contentType };
  };

  const customAsset = async (
    accountId: string,
    status: AccountWebShellStatus,
    target: "active" | "preview",
    path: string,
  ): Promise<WebShellAsset> => {
    if (target === "preview") {
      if (status.previewMode === "bundle" && deps.webShells) return await deps.webShells.readBundleAsset(accountId, "preview", path);
      if (status.previewMode === "instance" && status.previewInstanceId
        && deps.instances.getOwned(status.previewInstanceId, accountId)) {
        return await instanceAsset(status.previewInstanceId, "preview", path);
      }
      throw Object.assign(new Error("preview web shell is not configured"), { code: "web-shell-not-configured" });
    }
    if (status.mode === "bundle" && deps.webShells) return await deps.webShells.readBundleAsset(accountId, "active", path);
    if (status.mode === "instance" && status.instanceId
      && deps.instances.getOwned(status.instanceId, accountId)) {
      return await instanceAsset(status.instanceId, "active", path);
    }
    throw Object.assign(new Error("web shell is not configured"), { code: "web-shell-not-configured" });
  };

  app.get("/sdk/*", (c) => builtin(c, c.req.path.slice(1), false));
  app.get("/__rescue", (c) => builtin(c, "index.html", false, true));
  app.get("/__rescue/*", (c) => builtin(c, c.req.path.slice("/__rescue/".length) || "index.html", true, true));
  app.get("/login", (c) => builtin(c, "index.html", false, true));
  app.get("/invite", (c) => builtin(c, "index.html", false, true));
  app.get("/invite/*", (c) => builtin(c, "index.html", false, true));

  app.get("/__preview", (c) => {
    if (!sessionAccount(c, deps)) return builtin(c, "index.html", false);
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    return c.redirect("/__preview/", 302);
  });

  app.get("/__preview/*", async (c) => {
    const account = sessionAccount(c, deps);
    if (!account) return builtin(c, "index.html", false);
    c.header("Cache-Control", "private, no-store");
    c.header("Vary", "Cookie");
    if (!deps.webShells) return c.json({ error: "web-shell-unavailable" }, 503);
    const status = deps.webShells.getStatus(account.id);
    const path = c.req.path.slice("/__preview/".length) || "index.html";
    try {
      const asset = await customAsset(account.id, status, "preview", path);
      return assetResponse(c, injectBootGuard(rewritePreviewUrls(asset), true));
    } catch (error) {
      return assetError(c, error);
    }
  });

  app.get("/assets/*", async (c) => {
    const relPath = c.req.path.slice(1);
    const referer = c.req.header("referer") ?? "";
    const rescue = c.req.query("safe") === "1" || referer.includes("safe=1") || referer.includes("/__rescue");
    const preview = referer.includes("/__preview/");
    const account = sessionAccount(c, deps);
    if (!account || !deps.webShells) return builtin(c, relPath, false);
    if (rescue) return builtin(c, relPath, false, true);
    const status = deps.webShells.getStatus(account.id);
    if (!preview && status.mode === "builtin") return builtin(c, relPath, false);
    try {
      const asset = await customAsset(account.id, status, preview ? "preview" : "active", relPath);
      return assetResponse(c, injectBootGuard(preview ? rewritePreviewUrls(asset) : asset));
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "";
      const message = error instanceof Error ? error.message : String(error);
      const notFound = code === "web-shell-asset-not-found" || code === "ENOENT";
      if (notFound || /offline|timeout/i.test(message)) {
        const fallback = await builtin(c, relPath, false);
        if (fallback.status !== 404 || notFound) return fallback;
      }
      return assetError(c, error);
    }
  });

  app.get("/*", async (c) => {
    const path = c.req.path;
    if (path === "/api" || path.startsWith("/api/") || path === "/ws" || path.startsWith("/ws/") || path === "/desktop" || path.startsWith("/desktop/")) {
      return c.json({ error: "not-found" }, 404);
    }
    const relPath = path === "/" ? "index.html" : path.slice(1);
    const account = sessionAccount(c, deps);
    const referer = c.req.header("referer") ?? "";
    const preview = referer.includes("/__preview/");
    const rescueReferer = referer.includes("safe=1") || referer.includes("/__rescue");
    if (!account) return builtin(c, relPath, true);
    if (c.req.query("safe") === "1" || rescueReferer) return builtin(c, relPath, true, true);
    if (!deps.webShells) return builtin(c, relPath, true);
    const status = deps.webShells.getStatus(account.id);
    if (!preview && status.mode === "builtin") return builtin(c, relPath, true);
    try {
      const asset = await customAsset(account.id, status, preview ? "preview" : "active", relPath);
      return assetResponse(c, injectBootGuard(preview ? rewritePreviewUrls(asset) : asset));
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "";
      const message = error instanceof Error ? error.message : String(error);
      const instanceId = preview ? status.previewInstanceId : status.instanceId;
      const instanceBacked = preview ? status.previewMode === "instance" : status.mode === "instance";
      if (!preview && instanceBacked && instanceId && isHtmlNavigation(c)) {
        const offline = !deps.gateway.isOnline(instanceId) || /offline|timeout/i.test(message);
        if (offline || code === "web-shell-assets-unavailable") {
          c.header("Cache-Control", "private, no-store");
          c.header("Vary", "Cookie");
          return c.redirect(`/?safe=1&webShellRollback=1&reason=${offline ? "instance-offline" : "instance-unavailable"}`, 302);
        }
      }
      if (instanceBacked && !isHtmlNavigation(c)) {
        const notFound = code === "web-shell-asset-not-found" || code === "ENOENT";
        if (notFound || /offline|timeout/i.test(message)) {
          const fallback = await builtin(c, relPath, true);
          if (fallback.status !== 404 || notFound) return fallback;
        }
        return assetError(c, error);
      }
      return assetError(c, error);
    }
  });

  return app;
}

function tooLarge(header: string | undefined): boolean {
  const length = Number(header);
  return Number.isFinite(length) && length > ATTACHMENT_RPC_MAX_BYTES;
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
