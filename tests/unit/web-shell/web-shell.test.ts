import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { WebShellService } from "../../../src/web-shell/web-shell.js";

function temp() { return mkdtempSync(join(tmpdir(), "xacpx-web-shell-")); }
function cleanup(path: string) { for (let i = 0; i < 40; i++) { try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); } } }

test("web shell scaffolds minimal and blank sites and persists preview/active state", async () => {
  const root = temp();
  try {
    const service = new WebShellService({ stateDir: root });
    const preview = await service.scaffold({ name: "minimal-one", template: "minimal" });
    expect(preview.files).toEqual(["index.html", "app.js", "style.css"]);
    expect(preview.status).toMatchObject({ mode: "builtin", activeDir: null, previewDir: join(root, "web", "minimal-one") });
    expect(readFileSync(join(preview.dir, "app.js"), "utf8")).toContain('/sdk/xacpx-client.js');
    expect(readFileSync(join(preview.dir, "index.html"), "utf8")).toContain('?safe=1');
    const minimalHtml = readFileSync(join(preview.dir, "index.html"), "utf8");
    expect(minimalHtml).toContain('href="./style.css"');
    expect(minimalHtml).toContain('src="./app.js"');

    const activated = await service.scaffold({ name: "blank-one", template: "blank", activate: true });
    expect(activated.files).toEqual(["index.html"]);
    expect(activated.status).toMatchObject({ mode: "custom", activeDir: join(root, "web", "blank-one"), previewDir: null });
    expect(JSON.parse(readFileSync(join(root, "web-shell.json"), "utf8")).mode).toBe("custom");
    expect((await service.resolveAsset("active", "")).contentType).toContain("text/html");
    expect((await service.resolveAsset("active", "deep/route")).contentType).toContain("text/html");
    await expect(service.resolveAsset("active", "missing.js")).rejects.toMatchObject({ code: "web-shell-asset-not-found" });
    await expect(service.resolveAsset("active", "../secret.js")).rejects.toMatchObject({ code: "invalid-web-shell-asset" });
    await expect(service.resolveAsset("active", "..\\secret.js")).rejects.toMatchObject({ code: "invalid-web-shell-asset" });

    const reset = await service.reset();
    expect(reset).toMatchObject({ mode: "builtin", activeDir: null, previewDir: null });
    expect(readFileSync(join(root, "web", "blank-one", "index.html"), "utf8")).toContain("Replace this app");
  } finally { cleanup(root); }
});

test.skipIf(process.platform === "win32")("web shell rejects symlink escapes", async () => {
  const root = temp();
  try {
    const shell = join(root, "web", "linked");
    const outside = join(root, "outside");
    mkdirSync(shell, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(shell, "index.html"), "<h1>shell</h1>");
    writeFileSync(join(outside, "secret.js"), "export const secret = true;");
    symlinkSync(outside, join(shell, "escape"), "dir");
    const service = new WebShellService({ stateDir: root });
    await service.activate(shell);
    await expect(service.resolveAsset("active", "escape/secret.js")).rejects.toMatchObject({ code: "invalid-web-shell-asset" });
  } finally { cleanup(root); }
});

test("web shell scaffold never overwrites an existing shell unless asked", async () => {
  const root = temp();
  try {
    const service = new WebShellService({ stateDir: root });
    await service.scaffold({ name: "demo" });
    const original = readFileSync(join(root, "web", "demo", "index.html"), "utf8");
    writeFileSync(join(root, "web", "demo", "index.html"), "CUSTOM WORK");

    await expect(service.scaffold({ name: "demo" })).rejects.toMatchObject({ code: "web-shell-already-exists" });
    expect(readFileSync(join(root, "web", "demo", "index.html"), "utf8")).toBe("CUSTOM WORK");

    await service.scaffold({ name: "demo", overwrite: true });
    expect(readFileSync(join(root, "web", "demo", "index.html"), "utf8")).toBe(original);

    mkdirSync(join(root, "web", "empty"));
    expect((await service.scaffold({ name: "empty" })).files).toEqual(["index.html", "app.js", "style.css"]);
  } finally { cleanup(root); }
});

test.skipIf(process.platform === "win32")("web shell scaffold refuses a symlinked target outside the web home", async () => {
  const root = temp();
  try {
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "index.html"), "OUTSIDE");
    mkdirSync(join(root, "web"), { recursive: true });
    symlinkSync(outside, join(root, "web", "linked"), "dir");
    const service = new WebShellService({ stateDir: root });
    await expect(service.scaffold({ name: "linked", overwrite: true })).rejects.toMatchObject({ code: "invalid-web-shell-dir" });
    expect(readFileSync(join(outside, "index.html"), "utf8")).toBe("OUTSIDE");
  } finally { cleanup(root); }
});
