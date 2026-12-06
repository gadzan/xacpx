import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { createLocalWebApp } from "../../../../packages/channel-web/src/app.js";
import { WebShellService } from "../../../../src/web-shell/web-shell.js";

function cleanup(path: string) { for (let i = 0; i < 40; i++) { try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); } } }

test("channel-web hosts builtin SDK/rescue, custom shell and preview with schema and boot guards", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-web-shell-http-"));
  const builtin = join(root, "builtin");
  const custom = join(root, "custom");
  const preview = join(root, "preview");
  mkdirSync(join(builtin, "assets"), { recursive: true });
  mkdirSync(join(builtin, "sdk"), { recursive: true });
  mkdirSync(custom, { recursive: true });
  mkdirSync(preview, { recursive: true });
  writeFileSync(join(builtin, "index.html"), "<!doctype html><html><head></head><body>BUILTIN</body></html>");
  mkdirSync(join(custom, "assets"), { recursive: true });
  writeFileSync(join(builtin, "assets", "builtin-only.js"), "export const BUILTIN_BUNDLE = true;");
  writeFileSync(join(builtin, "assets", "shadow.js"), "export const BUILTIN_SHADOW = true;");
  writeFileSync(join(custom, "assets", "custom-bundle.js"), "export const CUSTOM_BUNDLE = true;");
  writeFileSync(join(custom, "assets", "shadow.js"), "export const CUSTOM_SHADOW = true;");
  writeFileSync(join(builtin, "assets", "fallback.js"), "export const builtin = true;");
  writeFileSync(join(builtin, "sdk", "xacpx-client.js"), "export const createXacpxClient = () => ({});");
  writeFileSync(join(custom, "index.html"), "<!doctype html><html><head></head><body>CUSTOM</body></html>");
  writeFileSync(join(preview, "index.html"), "<!doctype html><html><head></head><body>PREVIEW</body></html>");

  const service = new WebShellService({ stateDir: join(root, "state") });
  await service.activate(custom);
  await service.preview(preview);
  const local = createLocalWebApp({
    config: { host: "127.0.0.1", port: 4173, terminal: { enabled: false } },
    port: 4173,
    webRoot: builtin,
    rpcGateway: {
      dispatch: async () => ({}),
      handle: async () => ({ ok: true, data: {} }),
      publish: () => undefined,
      subscribe: () => () => undefined,
      resolvePluginWebAsset: async () => { throw new Error("not used"); },
      listRpcSchema: () => ({ version: 1, rpcs: [{ name: "threads.list", domain: "threads", input: {}, output: {} }], realtimeEvents: { type: "union" } }),
      resolveWebShellAsset: (target, relPath) => service.resolveAsset(target, relPath),
      getWebShellStatus: () => service.status(),
    } as never,
  });
  const request = (path: string, init?: RequestInit) => local.app.request(`http://127.0.0.1:4173${path}`, {
    ...init,
    headers: { ...(init?.headers ?? {}), host: "127.0.0.1:4173" },
  });
  try {
    const config = await (await request("/api/config")).json() as { capabilities: { webShell: boolean } };
    expect(config.capabilities.webShell).toBe(true);

    const schema = await request("/api/rpc/schema");
    expect(schema.status).toBe(200);
    expect(schema.headers.get("cache-control")).toBe("no-store");
    expect(await schema.json()).toMatchObject({ version: 1, rpcs: [{ name: "threads.list" }] });

    const sdk = await request("/sdk/xacpx-client.js");
    expect(sdk.status).toBe(200);
    expect(await sdk.text()).toContain("createXacpxClient");

    const previewResponse = await request("/__preview/");
    expect(previewResponse.status).toBe(200);
    const previewHtml = await previewResponse.text();
    expect(previewHtml).toContain("PREVIEW");
    expect(previewHtml).toContain("__xacpxWebReady");
    expect((await request("/__preview")).headers.get("location")).toBe("/__preview/");

    const rescue = await request("/__rescue");
    const rescueHtml = await rescue.text();
    expect(rescueHtml).toContain("BUILTIN");
    expect(rescueHtml).not.toContain("CUSTOM");
    expect(rescueHtml).not.toContain("__xacpxWebReady");

    const safe = await request("/?safe=1");
    const safeHtml = await safe.text();
    expect(safeHtml).toContain("BUILTIN");
    expect(safeHtml).not.toContain("CUSTOM");

    const active = await request("/");
    const activeHtml = await active.text();
    expect(activeHtml).toContain("CUSTOM");
    expect(activeHtml).toContain("__xacpxWebReady");
    expect(activeHtml).toContain("webShellRollback=1");

    const fallback = await request("/assets/fallback.js");
    expect(fallback.status).toBe(200);
    expect(await fallback.text()).toContain("builtin");
    expect((await request("/missing.js")).status).toBe(404);

    const customAsset = await request("/assets/custom-bundle.js");
    expect(customAsset.status).toBe(200);
    expect(customAsset.headers.get("cache-control")).toBe("no-store");
    expect(await customAsset.text()).toContain("CUSTOM_BUNDLE");

    const builtinAsset = await request("/assets/builtin-only.js");
    expect(builtinAsset.status).toBe(200);
    expect(builtinAsset.headers.get("cache-control")).toContain("immutable");
    expect(await builtinAsset.text()).toContain("BUILTIN_BUNDLE");

    const rescueAsset = await request("/assets/builtin-only.js", { headers: { referer: "http://127.0.0.1:4173/?safe=1" } });
    expect(rescueAsset.status).toBe(200);
    expect(await rescueAsset.text()).toContain("BUILTIN_BUNDLE");

    const shadow = await request("/assets/shadow.js");
    expect(await shadow.text()).toContain("CUSTOM_SHADOW");
    const shadowRescue = await request("/assets/shadow.js", { headers: { referer: "http://127.0.0.1:4173/__rescue/" } });
    expect(await shadowRescue.text()).toContain("BUILTIN_SHADOW");
  } finally { cleanup(root); }
});
