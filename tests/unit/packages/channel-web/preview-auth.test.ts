import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { createLocalWebApp, SESSION_COOKIE } from "../../../../packages/channel-web/src/app";
import { WebShellService } from "../../../../src/web-shell/web-shell";

function cleanup(path: string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

test("token auth gates preview and keeps custom shell assets private", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-preview-auth-"));
  const builtin = join(root, "builtin");
  const custom = join(root, "custom");
  const preview = join(root, "preview");
  mkdirSync(join(builtin, "assets"), { recursive: true });
  mkdirSync(join(custom, "assets"), { recursive: true });
  mkdirSync(join(preview, "assets"), { recursive: true });
  writeFileSync(join(builtin, "index.html"), "<!doctype html><html><head></head><body>BUILTIN</body></html>");
  writeFileSync(join(builtin, "style.css"), "BUILTIN_STYLE");
  writeFileSync(join(builtin, "assets", "shared.js"), "BUILTIN_SHARED");
  writeFileSync(join(builtin, "assets", "builtin-only.js"), "BUILTIN_ONLY");
  writeFileSync(join(custom, "index.html"), "<!doctype html><html><head></head><body>CUSTOM</body></html>");
  writeFileSync(join(custom, "assets", "shared.js"), "CUSTOM_SHARED");
  writeFileSync(join(preview, "index.html"), "<!doctype html><html><head></head><body>PREVIEW</body></html>");
  writeFileSync(join(preview, "style.css"), "PREVIEW_STYLE");
  writeFileSync(join(preview, "assets", "preview-only.js"), "PREVIEW_ONLY");

  const shell = new WebShellService({ stateDir: join(root, "state") });
  await shell.activate(custom);
  await shell.preview(preview);
  const local = createLocalWebApp({
    config: { host: "127.0.0.1", port: 4173, token: "secret", terminal: { enabled: false } },
    port: 4173,
    webRoot: builtin,
    rpcGateway: {
      dispatch: async () => ({}),
      handle: async () => ({ ok: true, data: {} }),
      publish: () => undefined,
      subscribe: () => () => undefined,
      resolvePluginWebAsset: async () => { throw new Error("not used"); },
      listRpcSchema: () => ({ version: 1, rpcs: [], realtimeEvents: {} }),
      resolveWebShellAsset: (target, relPath) => shell.resolveAsset(target, relPath),
      getWebShellStatus: () => shell.status(),
    } as never,
  });
  const request = (path: string, init: RequestInit = {}) => local.app.request(`http://127.0.0.1:4173${path}`, {
    ...init,
    headers: { host: "127.0.0.1:4173", ...(init.headers ?? {}) },
  });

  try {
    for (const path of ["/__preview", "/__preview/", "/__preview/style.css"]) {
      const response = await request(path);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }

    const privateRoot = await request("/");
    expect(await privateRoot.text()).toContain("BUILTIN");
    expect(await (await request("/assets/shared.js")).text()).toBe("BUILTIN_SHARED");
    expect(await (await request("/assets/builtin-only.js", { headers: { referer: "http://127.0.0.1:4173/__preview/" } })).text())
      .not.toContain("PREVIEW");

    const login = await request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "secret" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    const signedIn = { cookie };

    expect(await (await request("/", { headers: signedIn })).text()).toContain("CUSTOM");
    expect(await (await request("/assets/shared.js", { headers: signedIn })).text()).toBe("CUSTOM_SHARED");
    expect(await (await request("/__preview/", { headers: signedIn })).text()).toContain("PREVIEW");

    const previewReferer = { ...signedIn, referer: "http://127.0.0.1:4173/__preview/" };
    expect(await (await request("/style.css", { headers: previewReferer })).text()).toBe("PREVIEW_STYLE");
    expect(await (await request("/assets/preview-only.js", { headers: previewReferer })).text()).toBe("PREVIEW_ONLY");
    expect(await (await request("/assets/builtin-only.js", { headers: previewReferer })).text()).toBe("BUILTIN_ONLY");
  } finally {
    cleanup(root);
  }
});
