import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { createSqlDriver, initSchema, type SqlDriver } from "../../../../packages/relay/src/db";
import { WebShellStore } from "../../../../packages/relay/src/stores/web-shells";

const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64");

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "xacpx-relay-web-shells-"));
  const db = await createSqlDriver(":memory:");
  initSchema(db);
  const store = new WebShellStore(db, { bundleRoot: join(root, "bundles"), now: () => new Date("2026-01-02T03:04:05.000Z") });
  return { root, db, store };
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

test("account web shell bundles are isolated, replace atomically, and reset independently", async () => {
  const { root, db, store } = await setup();
  try {
    expect(store.getStatus("account-a")).toEqual({
      mode: "builtin",
      instanceId: null,
      previewMode: "none",
      previewInstanceId: null,
      bundleFiles: 0,
      bundleBytes: 0,
      updatedAt: null,
    });

    const active = await store.replaceBundle("account-a", "active", [
      { path: "index.html", contentBase64: b64("<h1>A</h1>") },
      { path: "assets/app.js", contentBase64: b64("export const a = 1;") },
    ]);
    expect(active).toMatchObject({ mode: "builtin", bundleFiles: 2, bundleBytes: Buffer.byteLength("<h1>A</h1>") + Buffer.byteLength("export const a = 1;") });
    expect(new TextDecoder().decode((await store.readBundleAsset("account-a", "active", "")).body)).toContain("A");
    expect(new TextDecoder().decode((await store.readBundleAsset("account-a", "active", "deep/route")).body)).toContain("A");
    await expect(store.readBundleAsset("account-a", "active", "assets/missing.js")).rejects.toMatchObject({ code: "web-shell-asset-not-found" });

    await store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: b64("<h1>A2</h1>") }]);
    expect(existsSync(join(root, "bundles", "account-a", "active", "assets", "app.js"))).toBe(false);
    expect(readFileSync(join(root, "bundles", "account-a", "active", "index.html"), "utf8")).toContain("A2");

    await store.replaceBundle("account-b", "active", [{ path: "index.html", contentBase64: b64("<h1>B</h1>") }]);
    await store.update("account-b", { mode: "bundle" }, () => false);
    await store.reset("account-a");
    expect(store.getStatus("account-a")).toMatchObject({ mode: "builtin", previewMode: "none", bundleFiles: 0, bundleBytes: 0 });
    expect(existsSync(join(root, "bundles", "account-a"))).toBe(false);
    expect(store.getStatus("account-b")).toMatchObject({ mode: "bundle", bundleFiles: 1 });
    expect(new TextDecoder().decode((await store.readBundleAsset("account-b", "active", "index.html")).body)).toContain("B");
  } finally {
    await cleanup(root, db);
  }
});

test("bundle validation rejects traversal, invalid manifests, duplicates, and oversized uploads", async () => {
  const { root, db, store } = await setup();
  try {
    const index = { path: "index.html", contentBase64: b64("ok") };
    const invalidPaths = ["../escape.html", "./index.html", "a/../../escape.html", "/absolute.html", "a\\escape.html", "a\0b.html"];
    for (const path of invalidPaths) {
      await expect(store.replaceBundle("account-a", "active", [index, { path, contentBase64: b64("bad") }])).rejects.toMatchObject({ code: "invalid-web-shell-bundle" });
    }
    await expect(store.replaceBundle("account-a", "active", [{ path: "app.js", contentBase64: b64("bad") }])).rejects.toMatchObject({ code: "invalid-web-shell-bundle" });
    await expect(store.replaceBundle("account-a", "active", [index, index])).rejects.toMatchObject({ code: "invalid-web-shell-bundle" });
    await expect(store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: "not base64!" }])).rejects.toMatchObject({ code: "invalid-web-shell-bundle" });
    await expect(store.replaceBundle("account-a", "active", Array.from({ length: 201 }, (_, i) => ({ path: i === 0 ? "index.html" : `f${i}.txt`, contentBase64: b64("x") })))).rejects.toMatchObject({ code: "invalid-web-shell-bundle" });
    await expect(store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: b64(Buffer.alloc(16 * 1024 * 1024 + 1, 0x61)) }])).rejects.toMatchObject({ code: "web-shell-bundle-too-large" });
    expect(existsSync(join(root, "bundles", "account-a"))).toBe(false);
  } finally {
    await cleanup(root, db);
  }
});

test("failed bundle metadata writes restore the previous directory", async () => {
  const { root, db } = await setup();
  try {
    let fail = false;
    const run = db.run.bind(db);
    const flaky = {
      ...db,
      run: (sql: string, params?: ReadonlyArray<string | number | null>) => {
        if (fail && sql.includes("INSERT INTO account_web_shells")) throw new Error("db-write-failed");
        run(sql, params);
      },
    } satisfies SqlDriver;
    const store = new WebShellStore(flaky, { bundleRoot: join(root, "bundles") });
    await store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: b64("old") }]);
    fail = true;
    await expect(store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: b64("new") }])).rejects.toThrow("db-write-failed");
    expect(new TextDecoder().decode((await store.readBundleAsset("account-a", "active", "index.html")).body)).toBe("old");
    expect(store.getStatus("account-a").bundleFiles).toBe(1);
  } finally {
    await cleanup(root, db);
  }
});

test("failed resets restore bundles and preserve their activated metadata", async () => {
  const { root, db } = await setup();
  try {
    let fail = false;
    const run = db.run.bind(db);
    const flaky = {
      ...db,
      run: (sql: string, params?: ReadonlyArray<string | number | null>) => {
        if (fail && sql.includes("INSERT INTO account_web_shells")) throw new Error("db-write-failed");
        run(sql, params);
      },
    } satisfies SqlDriver;
    const store = new WebShellStore(flaky, { bundleRoot: join(root, "bundles") });
    await store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: b64("keep") }]);
    await store.update("account-a", { mode: "bundle" }, () => false);
    fail = true;
    await expect(store.reset("account-a")).rejects.toThrow("db-write-failed");
    expect(store.getStatus("account-a")).toMatchObject({ mode: "bundle", bundleFiles: 1 });
    expect(new TextDecoder().decode((await store.readBundleAsset("account-a", "active", "index.html")).body)).toBe("keep");
  } finally {
    await cleanup(root, db);
  }
});

test("bundle reads keep realpath containment and enforce the per-file size cap", async () => {
  const { root, db, store } = await setup();
  try {
    await store.replaceBundle("account-a", "active", [{ path: "index.html", contentBase64: b64("ok") }]);
    const outside = join(root, "outside.js");
    writeFileSync(outside, "secret");
    if (process.platform !== "win32") {
      symlinkSync(outside, join(root, "bundles", "account-a", "active", "linked.js"));
      await expect(store.readBundleAsset("account-a", "active", "linked.js")).rejects.toMatchObject({ code: "invalid-web-shell-asset" });
    }
    writeFileSync(join(root, "bundles", "account-a", "active", "large.js"), Buffer.alloc(16 * 1024 * 1024 + 1));
    await expect(store.readBundleAsset("account-a", "active", "large.js")).rejects.toMatchObject({ code: "web-shell-asset-too-large" });
  } finally {
    await cleanup(root, db);
  }
});

test("instance and preview bindings require ownership and existing bundles", async () => {
  const { root, db, store } = await setup();
  try {
    const owned = new Set(["instance-a"]);
    await expect(store.update("account-a", { mode: "instance", instanceId: "instance-b" }, (id) => owned.has(id))).rejects.toMatchObject({ code: "instance-not-owned" });
    await expect(store.update("account-a", { mode: "bundle" }, () => false)).rejects.toMatchObject({ code: "bundle-required" });
    await expect(store.update("account-a", { previewMode: "bundle" }, () => false)).rejects.toMatchObject({ code: "preview-bundle-required" });
    await store.replaceBundle("account-a", "preview", [{ path: "index.html", contentBase64: b64("preview") }]);
    const status = await store.update("account-a", { mode: "instance", instanceId: "instance-a", previewMode: "instance", previewInstanceId: "instance-a" }, (id) => owned.has(id));
    expect(status).toMatchObject({ mode: "instance", instanceId: "instance-a", previewMode: "instance", previewInstanceId: "instance-a" });
  } finally {
    await cleanup(root, db);
  }
});
