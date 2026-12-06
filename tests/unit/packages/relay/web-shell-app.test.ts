import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RPC_SCHEMA_REQUEST_TYPE, WEB_SHELL_ASSET_REQUEST_TYPE } from "@ganglion/xacpx-relay-protocol";
import { expect, test } from "bun:test";

import { createSqlDriver, initSchema } from "../../../../packages/relay/src/db";
import { AccountStore } from "../../../../packages/relay/src/stores/accounts";
import { InstanceStore } from "../../../../packages/relay/src/stores/instances";
import { WebShellStore } from "../../../../packages/relay/src/stores/web-shells";
import { createApp } from "../../../../packages/relay/src/http/app";

const b64 = (value: string) => Buffer.from(value).toString("base64");
const html = (label: string) => `<!doctype html><html><head><title>${label}</title><link rel="stylesheet" href="/style.css"></head><body>${label}<script src="/app.js"></script></body></html>`;

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "xacpx-relay-web-shell-app-"));
  const webRoot = join(root, "web");
  mkdirSync(join(webRoot, "assets"), { recursive: true });
  mkdirSync(join(webRoot, "sdk"), { recursive: true });
  writeFileSync(join(webRoot, "index.html"), html("BUILTIN").replace("</body>", '<script src="/assets/builtin.js"></script></body>'));
  writeFileSync(join(webRoot, "assets", "builtin.js"), 'export const builtin = true; import("/assets/builtin-chunk.js");');
  writeFileSync(join(webRoot, "assets", "builtin-chunk.js"), 'export const chunk = "BUILTIN_CHUNK";');
  writeFileSync(join(webRoot, "assets", "only-builtin.js"), "export const onlyBuiltin = true;");
  writeFileSync(join(webRoot, "sdk", "xacpx-client.js"), "export const sdk = true;");

  const db = await createSqlDriver(":memory:");
  initSchema(db);
  const accounts = new AccountStore(db);
  const instances = new InstanceStore(db);
  const webShells = new WebShellStore(db, { bundleRoot: join(root, "bundles"), now: () => new Date("2026-01-02T03:04:05.000Z") });
  const a = accounts.createAccount("a");
  const b = accounts.createAccount("b");
  const loginA = accounts.createLoginToken(a.id);
  const loginB = accounts.createLoginToken(b.id);
  const cookieA = `xrelay_session=${accounts.createWebSession(a.id, loginA.id, 60_000)}`;
  const cookieB = `xrelay_session=${accounts.createWebSession(b.id, loginB.id, 60_000)}`;
  const instanceA = instances.registerInstanceForAccount(a.id, "a-pc").instanceId;
  const instanceB = instances.registerInstanceForAccount(b.id, "b-pc").instanceId;
  const online = new Set([instanceA, instanceB]);
  const assetFlags = { invalidBase64: false, unsupported: false };
  const calls: Array<{ instanceId: string; type: string; payload: unknown }> = [];
  const gateway = {
    isOnline: (instanceId: string) => online.has(instanceId),
    sendRequest: async (instanceId: string, type: string, payload: unknown) => {
      calls.push({ instanceId, type, payload });
      if (!online.has(instanceId)) throw new Error("instance-offline");
      if (type === RPC_SCHEMA_REQUEST_TYPE) {
        return { ok: true, schema: { version: 1, rpcs: [{ name: "plugin.acme.echo", domain: "acme", input: {}, output: {} }], realtimeEvents: { type: "union" } } };
      }
      if (type === WEB_SHELL_ASSET_REQUEST_TYPE) {
        const request = payload as { target: string; path: string };
        if (assetFlags.invalidBase64) return { ok: true, bodyBase64: "!!!!", contentType: "text/html; charset=utf-8" };
        if (assetFlags.unsupported) return { ok: false, error: "unsupported", code: "web-shell-assets-unavailable" };
        if (request.path.endsWith(".js")) return { ok: true, bodyBase64: b64("export const instanceAsset = true;"), contentType: "text/javascript; charset=utf-8" };
        return { ok: true, bodyBase64: b64(html(`INSTANCE_${request.target.toUpperCase()}`)), contentType: "text/html; charset=utf-8" };
      }
      throw new Error("unsupported");
    },
  };
  const app = createApp({ accounts, instances, gateway, webRoot, webShells });
  return { root, db, app, accounts, instances, webShells, cookieA, cookieB, instanceA, instanceB, online, calls, assetFlags };
}

async function cleanup(root: string, db: Awaited<ReturnType<typeof createSqlDriver>>) {
  db.close();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(root, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(25);
    }
  }
}

function upload(app: ReturnType<typeof createApp>, cookie: string, target: "active" | "preview", label: string) {
  return app.request("/api/account/web-shell/bundle", {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      target,
      files: [
        { path: "index.html", contentBase64: b64(html(label)) },
        { path: "app.js", contentBase64: b64(`export const rootLabel = ${JSON.stringify(label)}; import("/assets/chunk.js");`) },
        { path: "style.css", contentBase64: b64("@import \"/theme.css\"; body { background: url(/assets/bg.png); }") },
        { path: "theme.css", contentBase64: b64("body { color: red; background: url(/assets/bg.png); }") },
        { path: "assets/custom.js", contentBase64: b64(`export const label = ${JSON.stringify(label)};`) },
        { path: "assets/chunk.js", contentBase64: b64(`export const chunk = ${JSON.stringify(label)}; import("/next.js");`) },
        { path: "assets/bg.png", contentBase64: b64(label) },
        { path: "assets/builtin.js", contentBase64: b64("CUSTOM_COLLISION") },
        { path: "assets/builtin-chunk.js", contentBase64: b64("CUSTOM_CHUNK") },
        { path: "next.js", contentBase64: b64(`export const next = ${JSON.stringify(label)};`) },
      ],
    }),
  });
}

function configure(app: ReturnType<typeof createApp>, cookie: string, body: unknown) {
  return app.request("/api/account/web-shell", {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("relay web shells are strictly account-isolated and always keep builtin rescue routes", async () => {
  const { root, db, app, cookieA, cookieB, instanceA } = await setup();
  try {
    expect((await upload(app, cookieA, "active", "CUSTOM_A")).status).toBe(200);
    expect((await configure(app, cookieA, { mode: "bundle" })).status).toBe(200);
    expect((await upload(app, cookieB, "active", "CUSTOM_B")).status).toBe(200);
    expect((await configure(app, cookieB, { mode: "bundle" })).status).toBe(200);

    const a = await app.request("/", { headers: { cookie: cookieA } });
    const aText = await a.text();
    expect(a.status).toBe(200);
    expect(aText).toContain("CUSTOM_A");
    expect(aText).toContain("window.__xacpxWebReady");
    expect(a.headers.get("cache-control")).toBe("private, no-store");
    expect(a.headers.get("vary")).toBe("Cookie");

    const b = await app.request("/", { headers: { cookie: cookieB } });
    const bText = await b.text();
    expect(bText).toContain("CUSTOM_B");
    expect(bText).not.toContain("CUSTOM_A");

    const guest = await app.request("/");
    const guestText = await guest.text();
    expect(guestText).toContain("BUILTIN");
    expect(guestText).not.toContain("__xacpxWebReady");
    const login = await app.request("/login");
    expect(await login.text()).toContain("BUILTIN");
    const invite = await app.request("/invite/abc");
    expect(await invite.text()).toContain("BUILTIN");
    const guestPreview = await app.request("/__preview/");
    expect(await guestPreview.text()).toContain("BUILTIN");

    const denied = await configure(app, cookieB, { mode: "instance", instanceId: instanceA });
    expect(denied.status).toBe(404);

    const safe = await app.request("/?safe=1", { headers: { cookie: cookieA } });
    const safeText = await safe.text();
    expect(safeText).toContain("BUILTIN");
    expect(safeText).not.toContain("__xacpxWebReady");
    expect(safeText).toContain("/__rescue/assets/builtin.js");
    const rescueModule = await app.request("/__rescue/assets/builtin.js", { headers: { cookie: cookieA } });
    const rescueModuleText = await rescueModule.text();
    expect(rescueModuleText).toContain("export const builtin = true");
    expect(rescueModuleText).toContain("/__rescue/assets/builtin-chunk.js");
    expect(rescueModuleText).not.toContain("CUSTOM_COLLISION");
    expect(await (await app.request("/__rescue/assets/builtin-chunk.js", { headers: { cookie: cookieA } })).text()).toContain("BUILTIN_CHUNK");
    const rescue = await app.request("/__rescue", { headers: { cookie: cookieA } });
    expect(await rescue.text()).toContain("BUILTIN");
    const sdk = await app.request("/sdk/xacpx-client.js", { headers: { cookie: cookieA } });
    expect(await sdk.text()).toContain("export const sdk = true");
    expect(sdk.headers.get("cache-control")).toBe("private, no-store");

    const customAsset = await app.request("/assets/custom.js", { headers: { cookie: cookieA } });
    expect(await customAsset.text()).toContain("CUSTOM_A");
    const activeRootAsset = await app.request("/app.js", { headers: { cookie: cookieA } });
    const activeRootText = await activeRootAsset.text();
    expect(activeRootText).toContain("/assets/chunk.js");
    expect(activeRootText).not.toContain("/__preview/");
    const fallbackAsset = await app.request("/assets/only-builtin.js", { headers: { cookie: cookieA } });
    expect(await fallbackAsset.text()).toContain("export const onlyBuiltin = true");
    const safeAsset = await app.request("/assets/custom.js", { headers: { cookie: cookieA, referer: "http://relay/?safe=1" } });
    expect(safeAsset.status).toBe(404);
    expect(safeAsset.headers.get("cache-control")).toBe("private, no-store");
    expect(safeAsset.headers.get("vary")).toBe("Cookie");

    const reset = await app.request("/api/account/web-shell", { method: "DELETE", headers: { cookie: cookieA } });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toMatchObject({ mode: "builtin", previewMode: "none", bundleFiles: 0 });
    expect(await (await app.request("/", { headers: { cookie: cookieA } })).text()).toContain("BUILTIN");
    expect(await (await app.request("/", { headers: { cookie: cookieB } })).text()).toContain("CUSTOM_B");

    const config = await (await app.request("/api/config")).json() as { capabilities: { webShell: boolean } };
    expect(config.capabilities.webShell).toBe(true);
    const unauthorized = await app.request("/api/account/web-shell");
    expect(unauthorized.status).toBe(401);
  } finally {
    await cleanup(root, db);
  }
});

test("instance shells, preview bundles, schema introspection, and offline rollback stay account-scoped", async () => {
  const { root, db, app, accounts, instances, cookieA, cookieB, instanceA, online, calls, assetFlags } = await setup();
  try {
    expect((await configure(app, cookieA, { mode: "instance", instanceId: instanceA })).status).toBe(200);
    const active = await app.request("/", { headers: { cookie: cookieA } });
    const activeText = await active.text();
    expect(activeText).toContain("INSTANCE_ACTIVE");
    expect(activeText).toContain("window.__xacpxWebReady");
    expect(calls.at(-1)).toEqual({ instanceId: instanceA, type: WEB_SHELL_ASSET_REQUEST_TYPE, payload: { target: "active", path: "index.html" } });

    assetFlags.invalidBase64 = true;
    const invalidAsset = await app.request("/", { headers: { cookie: cookieA } });
    expect(invalidAsset.status).toBe(403);
    expect(invalidAsset.headers.get("cache-control")).toBe("private, no-store");
    assetFlags.invalidBase64 = false;
    assetFlags.unsupported = true;
    const unsupported = await app.request("/", { headers: { cookie: cookieA } });
    expect(unsupported.status).toBe(302);
    expect(unsupported.headers.get("location")).toBe("/?safe=1&webShellRollback=1&reason=instance-unavailable");
    const unsupportedRootAsset = await app.request("/app.js", { headers: { cookie: cookieA } });
    expect(unsupportedRootAsset.status).toBe(503);
    assetFlags.unsupported = false;
    assetFlags.invalidBase64 = true;
    const invalidRootAsset = await app.request("/app.js", { headers: { cookie: cookieA } });
    expect(invalidRootAsset.status).toBe(403);
    assetFlags.invalidBase64 = false;

    online.delete(instanceA);
    const offline = await app.request("/", { headers: { cookie: cookieA } });
    expect(offline.status).toBe(302);
    expect(offline.headers.get("location")).toBe("/?safe=1&webShellRollback=1&reason=instance-offline");
    const offlineAsset = await app.request("/assets/builtin.js", { headers: { cookie: cookieA } });
    expect(await offlineAsset.text()).toContain("export const builtin = true");

    expect((await upload(app, cookieA, "preview", "PREVIEW_A")).status).toBe(200);
    expect((await configure(app, cookieA, { previewMode: "bundle" })).status).toBe(200);
    expect((await configure(app, cookieA, { mode: "builtin" })).status).toBe(200);
    const previewRedirect = await app.request("/__preview", { headers: { cookie: cookieA } });
    expect(previewRedirect.status).toBe(302);
    expect(previewRedirect.headers.get("location")).toBe("/__preview/");
    const preview = await app.request("/__preview/", { headers: { cookie: cookieA } });
    const previewText = await preview.text();
    expect(previewText).toContain("PREVIEW_A");
    expect(previewText).toContain("window.__xacpxWebBoot='preview'");
    expect(previewText).toContain("/__preview/app.js");
    expect(preview.headers.get("cache-control")).toBe("private, no-store");
    expect(preview.headers.get("vary")).toBe("Cookie");
    const previewAsset = await app.request("/assets/custom.js", { headers: { cookie: cookieA, referer: "http://relay/__preview/" } });
    const previewAssetText = await previewAsset.text();
    expect(previewAssetText).toContain("PREVIEW_A");
    expect(previewAssetText).not.toContain("CUSTOM_A");
    const previewRootAsset = await app.request("/app.js", { headers: { cookie: cookieA, referer: "http://relay/__preview/" } });
    expect(await previewRootAsset.text()).toContain("PREVIEW_A");
    const previewModule = await app.request("/__preview/app.js", { headers: { cookie: cookieA } });
    expect(await previewModule.text()).toContain("/__preview/assets/chunk.js");
    const previewChunk = await app.request("/__preview/assets/chunk.js", { headers: { cookie: cookieA } });
    expect(await previewChunk.text()).toContain("/__preview/next.js");
    expect(await (await app.request("/__preview/next.js", { headers: { cookie: cookieA } })).text()).toContain("PREVIEW_A");
    const previewCss = await app.request("/__preview/style.css", { headers: { cookie: cookieA } });
    expect(await previewCss.text()).toContain("/__preview/theme.css");
    const previewTheme = await app.request("/__preview/theme.css", { headers: { cookie: cookieA } });
    const previewThemeText = await previewTheme.text();
    expect(previewThemeText).toContain("body { color: red;");
    expect(previewThemeText).toContain("/__preview/assets/bg.png");
    const previewImage = await app.request("/__preview/assets/bg.png", { headers: { cookie: cookieA } });
    expect(await previewImage.text()).toBe("PREVIEW_A");

    const core = await (await app.request("/api/rpc/schema", { headers: { cookie: cookieA } })).json() as { rpcs: unknown[] };
    expect(core.rpcs).toHaveLength(44);
    online.add(instanceA);
    const full = await (await app.request(`/api/rpc/schema?instanceId=${instanceA}`, { headers: { cookie: cookieA } })).json() as { rpcs: Array<{ name: string }> };
    expect(full.rpcs[0]?.name).toBe("plugin.acme.echo");
    const denied = await app.request(`/api/rpc/schema?instanceId=${instanceA}`, { headers: { cookie: cookieB } });
    expect(denied.status).toBe(404);
    online.delete(instanceA);
    const fallback = await (await app.request(`/api/rpc/schema?instanceId=${instanceA}`, { headers: { cookie: cookieA } })).json() as { rpcs: unknown[]; instanceOffline: boolean };
    expect(fallback.rpcs).toHaveLength(44);
    expect(fallback.instanceOffline).toBe(true);

    online.add(instanceA);
    expect((await configure(app, cookieA, { mode: "instance", instanceId: instanceA, previewMode: "instance", previewInstanceId: instanceA })).status).toBe(200);
    expect(await (await app.request("/__preview/", { headers: { cookie: cookieA } })).text()).toContain("INSTANCE_PREVIEW");
    const accountA = accounts.findByUsername("a")!;
    expect(instances.remove(instanceA, accountA.id)).toBe(true);
    const beforeRemovedRequest = calls.length;
    const removedActive = await app.request("/", { headers: { cookie: cookieA } });
    expect(removedActive.status).toBe(503);
    const removedPreview = await app.request("/__preview/", { headers: { cookie: cookieA } });
    expect(removedPreview.status).toBe(503);
    expect(calls).toHaveLength(beforeRemovedRequest);

    for (const body of ["null", "[]", JSON.stringify({ target: null, files: [] })]) {
      const malformed = await app.request("/api/account/web-shell/bundle", {
        method: "PUT",
        headers: { cookie: cookieA, "content-type": "application/json" },
        body,
      });
      expect(malformed.status).toBe(400);
    }
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(24 * 1024 * 1024 + 1));
        controller.close();
      },
    });
    const oversized = await app.request("/api/account/web-shell/bundle", {
      method: "PUT",
      headers: { cookie: cookieA, "content-type": "application/json" },
      body: streamed as unknown as BodyInit,
    });
    expect(oversized.status).toBe(413);

    const invalid = await app.request("/api/account/web-shell/bundle", {
      method: "PUT",
      headers: { cookie: cookieA, "content-type": "application/json" },
      body: JSON.stringify({ files: [{ path: "../escape.html", contentBase64: b64("bad") }] }),
    });
    expect(invalid.status).toBe(400);
  } finally {
    await cleanup(root, db);
  }
});

test("relay logout clears both the session cookie and browser storage", async () => {
  const { root, db, app, cookieA } = await setup();
  try {
    const response = await app.request("/api/logout", {
      method: "POST",
      headers: { cookie: cookieA },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("clear-site-data")).toBe('"storage"');
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  } finally {
    await cleanup(root, db);
  }
});
