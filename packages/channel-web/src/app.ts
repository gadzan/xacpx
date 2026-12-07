import { randomBytes } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Hono, type Context } from "hono";
import type { RpcGatewayPort } from "xacpx/plugin-api";

import { LOCAL_INSTANCE_ID, localInstanceName, type WebChannelConfig } from "./config.js";
import { hostHeaderAllowed, jsonContentType, originAllowed, tokensMatch } from "./security.js";

export const SESSION_COOKIE = "xacpx_web_session";
const LOCAL_ACCOUNT = "local";
const RPC_BODY_MAX_BYTES = 2 * 1024 * 1024;
const ATTACHMENT_RPC_MAX_BYTES = 24 * 1024 * 1024;
const ATTACHMENT_RPC_MARKER = "plugin.attachments.upload";
const RPC_PREFIX_MAX_BYTES = 64 * 1024;
const WEB_ASSET_MAX_BYTES = 16 * 1024 * 1024;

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

async function readRpcBody(c: Context): Promise<unknown> {
  const body = c.req.raw.body;
  if (!body) return undefined;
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
      const limit = scanner.name === ATTACHMENT_RPC_MARKER ? ATTACHMENT_RPC_MAX_BYTES : RPC_BODY_MAX_BYTES;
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
    return undefined;
  }
  if (total > RPC_BODY_MAX_BYTES && !isAttachmentUpload(parsed)) throw new BodyTooLargeError();
  return parsed;
}

function mimeFor(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".html":
    case ".htm": return "text/html; charset=utf-8";
    case ".js":
    case ".mjs": return "text/javascript; charset=utf-8";
    case ".css": return "text/css; charset=utf-8";
    case ".json":
    case ".map": return "application/json; charset=utf-8";
    case ".svg": return "image/svg+xml";
    case ".png": return "image/png";
    case ".jpg":
    case ".jpeg": return "image/jpeg";
    case ".gif": return "image/gif";
    case ".webp": return "image/webp";
    case ".ico": return "image/x-icon";
    case ".woff": return "font/woff";
    case ".woff2": return "font/woff2";
    case ".wasm": return "application/wasm";
    default: return "application/octet-stream";
  }
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

async function readBuiltinAsset(root: string, relPath: string, fallbackIndex: boolean): Promise<{ body: Uint8Array; contentType: string }> {
  let decoded: string;
  try { decoded = decodeURIComponent(relPath); } catch { throw Object.assign(new Error("invalid path"), { code: "invalid-web-shell-asset" }); }
  if (decoded.includes("\u0000") || decoded.includes("\\") || isAbsolute(decoded) || decoded.split("/").includes("..")) {
    throw Object.assign(new Error("invalid path"), { code: "invalid-web-shell-asset" });
  }
  const safePath = !decoded || decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const realRoot = await realpath(root);
  let candidate: string;
  try {
    candidate = await realpath(resolve(realRoot, safePath));
    if ((await stat(candidate)).isDirectory()) candidate = await realpath(join(candidate, "index.html"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !fallbackIndex || extname(safePath)) throw error;
    candidate = await realpath(join(realRoot, "index.html"));
  }
  if (!inside(realRoot, candidate)) throw Object.assign(new Error("asset escapes root"), { code: "invalid-web-shell-asset" });
  const body = await readFile(candidate);
  if (body.byteLength > WEB_ASSET_MAX_BYTES) throw Object.assign(new Error("asset too large"), { code: "web-shell-asset-too-large" });
  return { body: new Uint8Array(body), contentType: mimeFor(candidate) };
}

function injectBootGuard(asset: { body: Uint8Array; contentType: string }, preview = false): { body: Uint8Array; contentType: string } {
  if (!asset.contentType.includes("text/html")) return asset;
  const html = new TextDecoder().decode(asset.body);
  const guard = `<script>(()=>{if(window.__xacpxWebShellGuard)return;window.__xacpxWebShellGuard=true;const preview=${preview ? "true" : "false"};let ready=false;let sent=false;const fail=(reason)=>{if(ready||sent)return;sent=true;if(preview){const box=document.createElement('div');box.setAttribute('role','alert');box.style.cssText='position:fixed;inset:auto 16px 16px;z-index:2147483647;padding:14px 16px;background:#1f2937;color:#fff;border:1px solid #ef4444;border-radius:10px;font:14px system-ui';box.innerHTML='Web Shell failed to start: '+reason+'. <a href="/?safe=1" style="color:#93c5fd">Open safe mode</a>';document.body?.append(box)||document.documentElement.append(box);return;}if(new URLSearchParams(location.search).has('webShellRollback'))return;location.replace('/?safe=1&webShellRollback=1&reason='+encodeURIComponent(reason));};window.__xacpxWebReady=()=>{ready=true};window.__xacpxWebBoot='${preview ? "preview" : "custom"}';window.addEventListener('error',()=>fail('error'));window.addEventListener('unhandledrejection',()=>fail('error'));setTimeout(()=>fail('timeout'),6000);})();</script>`;
  const body = html.includes("</head>") ? html.replace("</head>", `${guard}</head>`) : guard + html;
  return { body: new TextEncoder().encode(body), contentType: asset.contentType };
}

function assetResponse(c: Context, asset: { body: Uint8Array; contentType: string }, cache = "no-store") {
  c.header("Cache-Control", cache);
  c.header("X-Content-Type-Options", "nosniff");
  return c.body(asset.body as Uint8Array<ArrayBuffer>, 200, { "Content-Type": asset.contentType });
}

function assetError(c: Context, error: unknown) {
  const code = typeof (error as { code?: unknown }).code === "string" ? (error as { code: string }).code : "web-shell-asset-not-found";
  const status = code === "invalid-web-shell-asset" ? 403 : code === "web-shell-asset-too-large" ? 413 : code === "web-shell-unavailable" || code === "web-shell-not-configured" ? 503 : 404;
  return c.json({ error: code }, status as 403 | 404 | 413 | 503);
}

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
  /** Real kernel identity once this installation is paired; falls back to "local". */
  getInstanceId?: () => string;
  /** Whether the hosting kernel has PTY terminal support enabled. */
  terminalEnabled?: boolean;
  /** Called after a session is removed so its WebSocket connections can close. */
  onSessionClosed?: (session: string) => void;
  now?: () => number;
}

function alignLocalInstance(body: unknown, instanceId: string): unknown {
  if (instanceId === LOCAL_INSTANCE_ID || typeof body !== "object" || body === null || Array.isArray(body)) {
    return body;
  }
  const request = { ...(body as Record<string, unknown>) };
  const input = request.input;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return request;
  const aligned = { ...(input as Record<string, unknown>) };
  let changed = false;
  for (const key of ["instanceId", "executionInstanceId"]) {
    if (aligned[key] === LOCAL_INSTANCE_ID) {
      aligned[key] = instanceId;
      changed = true;
    }
  }
  const target = aligned.target;
  if (typeof target === "object" && target !== null && !Array.isArray(target)) {
    const nextTarget = { ...(target as Record<string, unknown>) };
    if (nextTarget.executionInstanceId === LOCAL_INSTANCE_ID) {
      nextTarget.executionInstanceId = instanceId;
      aligned.target = nextTarget;
      changed = true;
    }
  }
  if (changed) request.input = aligned;
  return request;
}

export function createLocalWebApp(options: LocalWebAppOptions): LocalWebApp {
  const { config } = options;
  const ports = { current: options.port };
  const sessions = new Set<string>();
  const instanceName = localInstanceName(config);
  const currentInstanceId = () => options.getInstanceId?.() || LOCAL_INSTANCE_ID;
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

  for (const path of ["/__preview", "/__preview/*"]) {
    app.use(path, async (c, next) => {
      if (!signedIn(getCookie(c, SESSION_COOKIE))) return c.json({ error: "unauthorized" }, 401);
      return next();
    });
  }

  app.post("/api/rpc", async (c) => {
    if (!options.rpcGateway) {
      return c.json({ ok: false, error: "rpc-unavailable", code: "rpc-unavailable" }, 503);
    }
    if (Number(c.req.header("content-length") ?? 0) > ATTACHMENT_RPC_MAX_BYTES) {
      return c.json({ ok: false, error: "request-too-large", code: "request-too-large" }, 413);
    }
    let body: unknown;
    try {
      body = await readRpcBody(c);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return c.json({ ok: false, error: "request-too-large", code: "request-too-large" }, 413);
      }
      body = undefined;
    }
    return c.json(await options.rpcGateway.handle(alignLocalInstance(body, currentInstanceId())));
  });

  app.get("/api/rpc/schema", (c) => {
    c.header("Cache-Control", "no-store");
    if (!options.rpcGateway) return c.json({ error: "rpc-unavailable", code: "rpc-unavailable" }, 503);
    return c.json(options.rpcGateway.listRpcSchema());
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
        terminal: config.terminal.enabled && (options.terminalEnabled ?? true),
        desktop: true,
        webShell: true,
      },
      defaultInstanceId: currentInstanceId(),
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
    if (session) {
      sessions.delete(session);
      options.onSessionClosed?.(session);
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  app.get("/api/me", (c) => c.json({ username: LOCAL_ACCOUNT }));

  app.get("/api/instances", (c) => c.json({
    instances: [{ id: currentInstanceId(), name: instanceName, online: true }],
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

  const builtin = async (c: Context, relPath: string, fallbackIndex = true, cache = "no-store") => {
    if (!options.webRoot) return c.json({ error: "web-root-unavailable" }, 503);
    try {
      return assetResponse(c, await readBuiltinAsset(options.webRoot, relPath, fallbackIndex), cache);
    } catch (error) {
      return assetError(c, error);
    }
  };

  app.get("/sdk/*", (c) => builtin(c, c.req.path.slice(1), false));
  app.get("/assets/*", async (c) => {
    const relPath = c.req.path.slice(1);
    const referer = c.req.header("referer") ?? "";
    const rescue = c.req.query("safe") === "1" || referer.includes("safe=1") || referer.includes("/__rescue");
    const custom = !rescue && signedIn(getCookie(c, SESSION_COOKIE));
    const previewRef = custom && referer.includes("/__preview/");
    if (previewRef && options.rpcGateway) {
      try {
        return assetResponse(c, await options.rpcGateway.resolveWebShellAsset("preview", relPath));
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code !== "web-shell-asset-not-found" && code !== "ENOENT") return assetError(c, error);
      }
    }
    if (!previewRef && custom && options.rpcGateway) {
      try {
        const status = await options.rpcGateway.getWebShellStatus();
        if (status.mode === "custom" && status.activeDir) {
          try {
            return assetResponse(c, await options.rpcGateway.resolveWebShellAsset("active", relPath));
          } catch (error) {
            const code = (error as { code?: unknown }).code;
            if (code !== "web-shell-asset-not-found" && code !== "ENOENT") return assetError(c, error);
          }
        }
      } catch (error) {
        if ((error as { code?: unknown }).code !== "web-shell-unavailable") return assetError(c, error);
      }
    }
    return await builtin(c, relPath, false, "public, max-age=31536000, immutable");
  });
  app.get("/__rescue", (c) => builtin(c, "index.html", false));
  app.get("/__rescue/*", (c) => builtin(c, c.req.path.slice("/__rescue/".length) || "index.html", true));

  app.get("/__preview", (c) => c.redirect("/__preview/"));
  app.get("/__preview/*", async (c) => {
    if (!options.rpcGateway) return c.json({ error: "web-shell-unavailable" }, 503);
    try {
      const asset = await options.rpcGateway.resolveWebShellAsset("preview", c.req.path.slice("/__preview/".length));
      return assetResponse(c, injectBootGuard(asset, true));
    } catch (error) {
      return assetError(c, error);
    }
  });

  app.get("/*", async (c) => {
    const path = c.req.path;
    const safe = c.req.query("safe") === "1";
    if (safe && (path === "/" || !extname(path) || [".html", ".htm"].includes(extname(path).toLowerCase()))) return await builtin(c, "index.html", false);
    const referer = c.req.header("referer") ?? "";
    const custom = !safe && !referer.includes("safe=1") && !referer.includes("/__rescue")
      && signedIn(getCookie(c, SESSION_COOKIE));
    const previewRef = custom && referer.includes("/__preview/");
    if (previewRef && options.rpcGateway) {
      try {
        const asset = await options.rpcGateway.resolveWebShellAsset("preview", path === "/" ? "index.html" : path.slice(1));
        return assetResponse(c, injectBootGuard(asset, true));
      } catch (error) {
        const code = (error as { code?: unknown }).code;
        if (code !== "web-shell-asset-not-found" && code !== "ENOENT") return assetError(c, error);
      }
    }
    if (!previewRef && custom && options.rpcGateway) {
      try {
        const status = await options.rpcGateway.getWebShellStatus();
        if (status.mode === "custom" && status.activeDir) {
          try {
            const asset = await options.rpcGateway.resolveWebShellAsset("active", path === "/" ? "index.html" : path.slice(1));
            return assetResponse(c, injectBootGuard(asset));
          } catch (error) {
            if (!path.startsWith("/assets/")) return assetError(c, error);
          }
        }
      } catch (error) {
        if ((error as { code?: unknown }).code === "web-shell-unavailable") return assetError(c, error);
      }
    }
    return await builtin(c, path === "/" ? "index.html" : path.slice(1), true);
  });

  return {
    app,
    ports,
    ...(options.rpcGateway ? { rpcGateway: options.rpcGateway } : {}),
    allows: (session) => !config.token || (session !== undefined && sessions.has(session)),
    close: () => {
      for (const session of sessions) options.onSessionClosed?.(session);
      sessions.clear();
    },
  };
}
