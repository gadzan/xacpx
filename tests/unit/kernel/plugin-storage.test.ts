import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineRpc, s } from "@ganglion/xacpx-relay-protocol";
import type { Context, XacpxKernel } from "../../../src/kernel/context";
import { createXacpxKernel } from "../../../src/kernel/index";
import {
  PluginStorageManager,
  type PluginSqliteDb,
  type PluginStorage,
} from "../../../src/kernel/plugin-storage";
import { rmTemp } from "../../helpers/rm-temp";

const kernels: XacpxKernel[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.stop()));
  await Promise.all(directories.splice(0).map((dir) => rmTemp(dir)));
});

async function tempDir(prefix = "xacpx-plugin-storage-"): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

async function kernelWithStorage(options: { rootDir?: string; ephemeral?: boolean } = {}): Promise<XacpxKernel> {
  const kernel = await createXacpxKernel({
    storage: options,
    runtime: { createEngine: () => ({ start: () => {}, dispose: async () => {} }) },
  });
  kernels.push(kernel);
  return kernel;
}

function component(run: (ctx: Context, storage: PluginStorage) => void) {
  const plugin = (ctx: Context) => {
    if (!ctx.storage) throw new Error("scoped storage is missing");
    run(ctx, ctx.storage);
  };
  plugin.inject = [] as const;
  return plugin;
}

describe("plugin isolated storage", () => {
  test("two plugins get separate SQLite/KV spaces that survive a kernel restart", async () => {
    const rootDir = await tempDir();
    const first = await kernelWithStorage({ rootDir });
    const spaces = new Map<string, PluginStorage>();
    for (const id of ["alpha", "beta"]) {
      first.plugins.register({
        id,
        component: component((_ctx, storage) => {
          spaces.set(id, storage);
          const db = storage.openSqlite();
          db.exec("CREATE TABLE IF NOT EXISTS values_table(id TEXT PRIMARY KEY, value TEXT NOT NULL)");
          db.run("INSERT OR REPLACE INTO values_table(id, value) VALUES ('owner', ?)", [id]);
          storage.kv.set("owner", id);
        }),
      });
      await first.plugins.set(id, true);
    }
    expect(spaces.get("alpha")!.dataDir).not.toBe(spaces.get("beta")!.dataDir);
    expect(spaces.get("alpha")!.pluginId).toBe("alpha");
    expect(spaces.get("beta")!.pluginId).toBe("beta");
    await first.stop();

    const second = await kernelWithStorage({ rootDir });
    const observed: Array<{ id: string; sqlite: string; kv: unknown }> = [];
    for (const id of ["alpha", "beta"]) {
      second.plugins.register({
        id,
        component: component((_ctx, storage) => {
          const db = storage.openSqlite();
          observed.push({
            id,
            sqlite: db.get<{ value: string }>("SELECT value FROM values_table WHERE id = 'owner'")!.value,
            kv: storage.kv.get("owner"),
          });
        }),
      });
      await second.plugins.set(id, true);
    }
    expect(observed).toEqual([
      { id: "alpha", sqlite: "alpha", kv: "alpha" },
      { id: "beta", sqlite: "beta", kv: "beta" },
    ]);
  });

  test("disable, hot replace and unregister close handles but keep data until purge", async () => {
    const rootDir = await tempDir();
    const kernel = await kernelWithStorage({ rootDir });
    const handles: PluginSqliteDb[] = [];
    const storages: PluginStorage[] = [];
    const make = (value: string) => component((_ctx, storage) => {
      storages.push(storage);
      const db = storage.openSqlite("notes");
      handles.push(db);
      db.exec("CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
      db.run("DELETE FROM notes");
      db.run("INSERT INTO notes(value) VALUES (?)", [value]);
      storage.kv.set("version", value);
    });

    kernel.plugins.register({ id: "demo", component: make("v1") });
    await kernel.plugins.set("demo", true);
    const dataDir = storages[0]!.dataDir;
    expect(handles[0]!.get<{ value: string }>("SELECT value FROM notes")!.value).toBe("v1");

    await kernel.plugins.set("demo", false);
    expect(() => handles[0]!.get("SELECT value FROM notes")).toThrow("sqlite database is closed");
    expect(() => storages[0]!.kv.get("version")).toThrow("plugin storage is closed");
    expect(existsSync(dataDir)).toBe(true);

    await kernel.plugins.set("demo", true);
    expect(handles).toHaveLength(2);
    expect(handles[1]!.get<{ value: string }>("SELECT value FROM notes")!.value).toBe("v1");

    await kernel.plugins.replace("demo", make("v2"));
    expect(() => handles[1]!.get("SELECT value FROM notes")).toThrow("sqlite database is closed");
    expect(handles[2]!.get<{ value: string }>("SELECT value FROM notes")!.value).toBe("v2");
    expect(storages[2]!.kv.get("version")).toBe("v2");

    await kernel.plugins.unregister("demo");
    expect(() => handles[2]!.get("SELECT value FROM notes")).toThrow("sqlite database is closed");
    expect(await kernel.plugins.inspectStorage("demo")).toMatchObject({ exists: true, files: expect.any(Number) });
    await kernel.plugins.purgeStorage("demo");
    expect(await kernel.plugins.inspectStorage("demo")).toEqual({
      pluginId: "demo", dataDir, exists: false, files: 0, bytes: 0,
    });
  });

  test("paths, sqlite names and symlink escapes are confined to the plugin directory", async () => {
    const rootDir = await tempDir();
    const manager = new PluginStorageManager({ rootDir });
    const storage = manager.create("alpha");
    for (const path of ["../other/plugin.sqlite", "/absolute/file", "C:\\absolute\\file", "a\\b", "a\0b", "", "a/./b", "a//b"]) {
      expect(() => storage.resolve(path)).toThrow();
    }
    for (const name of ["../evil", "UPPER", "_kv", "a/b", ""]) {
      expect(() => storage.openSqlite(name)).toThrow("sqlite name");
    }
    expect(() => manager.create("../other")).toThrow("plugin id");

    const outside = join(rootDir, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret");
    mkdirSync(storage.dataDir, { recursive: true });
    symlinkSync(outside, join(storage.dataDir, "escape"), process.platform === "win32" ? "junction" : "dir");
    expect(() => storage.resolve("escape/secret.txt")).toThrow("escapes");

    const linked = join(rootDir, "linked");
    symlinkSync(outside, linked, process.platform === "win32" ? "junction" : "dir");
    expect(() => manager.create("linked")).toThrow("symlink");
    storage.close();
    await manager.dispose();
  });

  test("storage directories are created lazily on first use", async () => {
    const rootDir = await tempDir();
    const manager = new PluginStorageManager({ rootDir });
    const storage = manager.create("lazy");
    expect(existsSync(storage.dataDir)).toBe(false);
    await storage.writeJson("first.json", { ok: true });
    expect(existsSync(storage.dataDir)).toBe(true);
    storage.close();
    await manager.dispose();
  });

  test("JSON and byte files round-trip, missing JSON is undefined and remove is idempotent", async () => {
    const rootDir = await tempDir();
    const manager = new PluginStorageManager({ rootDir });
    const storage = manager.create("alpha");
    await storage.writeJson("nested/meta.json", { version: 1, enabled: true });
    await storage.writeFile("nested/deeper/raw.txt", "nested bytes");
    expect(await manager.inspect("alpha")).toMatchObject({ exists: true, files: 2 });
    expect(await storage.readJson("nested/meta.json")).toEqual({ version: 1, enabled: true });
    expect(await storage.readJson("missing.json")).toBeUndefined();
    const raw = await storage.readFile("nested/meta.json");
    expect(JSON.parse(Buffer.from(raw).toString("utf8"))).toEqual({ version: 1, enabled: true });

    await storage.writeFile("bytes.bin", new Uint8Array([0, 1, 2, 255]));
    expect([...await storage.readFile("bytes.bin")]).toEqual([0, 1, 2, 255]);
    await storage.writeFile("text.txt", "hello");
    expect(Buffer.from(await storage.readFile("text.txt")).toString("utf8")).toBe("hello");
    await storage.remove("text.txt");
    await storage.remove("text.txt");
    await expect(storage.readFile("text.txt")).rejects.toMatchObject({ code: "ENOENT" });
    storage.close();
    await manager.dispose();
  });

  test("ephemeral storage stays in a temporary root and is removed at kernel stop", async () => {
    const kernel = await kernelWithStorage({ ephemeral: true });
    let captured!: PluginStorage;
    let db!: PluginSqliteDb;
    kernel.plugins.register({
      id: "ephemeral",
      component: component((_ctx, storage) => {
        captured = storage;
        db = storage.openSqlite();
        db.exec("CREATE TABLE t(v TEXT)");
        db.run("INSERT INTO t VALUES ('memory')");
        storage.kv.set("memory", true);
      }),
    });
    await kernel.plugins.set("ephemeral", true);
    expect(captured.ephemeral).toBe(true);
    expect(captured.dataDir.startsWith(tmpdir())).toBe(true);
    expect(db.path).toBe(":memory:");
    expect(db.get<{ v: string }>("SELECT v FROM t")!.v).toBe("memory");
    expect(captured.kv.get("memory")).toBe(true);
    await captured.writeJson("ephemeral.json", { ok: true });
    const dataDir = captured.dataDir;
    expect(existsSync(dataDir)).toBe(true);

    await kernel.stop();
    expect(existsSync(dataDir)).toBe(false);
    expect(() => db.get("SELECT v FROM t")).toThrow("sqlite database is closed");
  });

  test("purge is refused for an enabled plugin and never touches another plugin", async () => {
    const rootDir = await tempDir();
    const kernel = await kernelWithStorage({ rootDir });
    for (const id of ["alpha", "beta"]) {
      kernel.plugins.register({
        id,
        component: component((_ctx, storage) => { void storage.writeJson("data.json", { id }); }),
      });
      await kernel.plugins.set(id, true);
      // The component starts synchronously; wait for its async file write.
      for (let index = 0; index < 100; index += 1) {
        if (existsSync(join(storageDir(kernel, id), "data.json"))) break;
        await Bun.sleep(5);
      }
    }
    await expect(kernel.plugins.purgeStorage("alpha")).rejects.toThrow("disable plugin");
    await kernel.plugins.set("alpha", false);
    await kernel.plugins.purgeStorage("alpha");
    expect((await kernel.plugins.inspectStorage("alpha")).exists).toBe(false);
    expect((await kernel.plugins.inspectStorage("beta")).exists).toBe(true);
    await expect(kernel.plugins.purgeStorage("../beta")).rejects.toThrow("plugin id");
  });

  test("scoped contexts keep RPC injection, events and effect cleanup working", async () => {
    const kernel = await kernelWithStorage({ rootDir: await tempDir() });
    let events = 0;
    let cleanups = 0;
    let seenPluginId = "";
    const demo = (ctx: Context) => {
      seenPluginId = ctx.storage!.pluginId;
      ctx.rpc.register(
        defineRpc("plugin.demo.ping", "demo", s.object({}), s.object({ pong: s.boolean() })),
        () => ({ pong: true }),
      );
      ctx.on("thread/turn.before", () => { events += 1; });
      ctx.effect(() => () => { cleanups += 1; }, "demo-effect");
      expect(ctx.plugins.list().map((plugin) => plugin.id)).toContain("demo");
    };
    demo.inject = ["rpc", "plugins"] as const;
    kernel.plugins.register({ id: "demo", component: demo });
    await kernel.plugins.set("demo", true);
    expect(seenPluginId).toBe("demo");
    await expect(kernel.rpc.dispatch("plugin.demo.ping", {})).resolves.toEqual({ pong: true });
    kernel.emit("thread/turn.before", { threadId: "t", turnId: "u", input: { text: "hi" } } as never);
    expect(events).toBe(1);
    await kernel.plugins.set("demo", false);
    kernel.emit("thread/turn.before", { threadId: "t", turnId: "u2", input: { text: "hi" } } as never);
    expect(events).toBe(1);
    expect(cleanups).toBe(1);
    expect(kernel.rpc.has("plugin.demo.ping")).toBe(false);
  });

  test("a config reload closes the old incarnation and opens fresh storage", async () => {
    const rootDir = await tempDir();
    const kernel = await kernelWithStorage({ rootDir });
    const handles: PluginSqliteDb[] = [];
    const configs: unknown[] = [];
    const demo = (ctx: Context, config: unknown) => {
      configs.push(config);
      const storage = ctx.storage!;
      const db = storage.openSqlite();
      handles.push(db);
      db.exec("CREATE TABLE IF NOT EXISTS t(v TEXT)");
      db.run("INSERT OR REPLACE INTO t VALUES ('ok')");
    };
    demo.inject = [] as const;
    kernel.plugins.register({
      id: "demo",
      component: demo,
    });
    await kernel.plugins.set("demo", true, { incarnation: 1 });
    await kernel.plugins.set("demo", true, { incarnation: 2 });
    expect(configs).toEqual([{ incarnation: 1 }, { incarnation: 2 }]);
    expect(handles).toHaveLength(2);
    expect(() => handles[0]!.get("SELECT * FROM t")).toThrow("sqlite database is closed");
    expect(handles[1]!.get<{ v: string }>("SELECT v FROM t")!.v).toBe("ok");
  });

  test("a plugin that fails during startup closes its SQLite and can be replaced", async () => {
    const rootDir = await tempDir();
    const kernel = await kernelWithStorage({ rootDir });
    let handle!: PluginSqliteDb;
    const broken = component((_ctx, storage) => {
      handle = storage.openSqlite();
      handle.exec("CREATE TABLE t(v TEXT)");
      throw new Error("boom");
    });
    kernel.plugins.register({ id: "demo", component: broken });
    await expect(kernel.plugins.set("demo", true)).rejects.toThrow("boom");
    expect(() => handle.get("SELECT * FROM t")).toThrow("sqlite database is closed");
    await kernel.plugins.purgeStorage("demo");
    expect((await kernel.plugins.inspectStorage("demo")).exists).toBe(false);

    kernel.plugins.register({ id: "other", component: component((_ctx, storage) => { void storage.kv.set("ok", true); }) });
    await kernel.plugins.set("other", true);
    expect(kernel.plugins.list().find((plugin) => plugin.id === "other")?.enabled).toBe(true);
  });
});

function storageDir(kernel: XacpxKernel, pluginId: string): string {
  return kernel.plugins.storageDir(pluginId);
}
