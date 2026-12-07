import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { readPluginRegistry } from "../../../src/kernel/plugins/market-plugin.js";

function writePlugin(root: string, manifest: Record<string, unknown>, serverSource = "export default function plugin() {}\n"): string {
  const dir = join(root, "plugin");
  mkdirSync(join(dir, "web"), { recursive: true });
  writeFileSync(join(dir, "xacpx-plugin.json"), JSON.stringify({ id: "demo-web", name: "Demo Web", version: "1.0.0", server: "server.mjs", web: "web/index.js", ...manifest }));
  writeFileSync(join(dir, "server.mjs"), serverSource);
  writeFileSync(join(dir, "web", "index.js"), "export const demo = 1;\n");
  writeFileSync(join(dir, "web", "app.css"), ".demo{color:red}\n");
  writeFileSync(join(dir, "secret.js"), "export const secret = true;\n");
  return dir;
}

function removeTempHome(path: string): void {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

async function boot(root: string) {
  return await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
  });
}

test("plugin market installs a local plugin, serves confined assets, reloads its manifest, and purges on uninstall", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-"));
  const pluginDir = writePlugin(root, {});
  const kernel = await boot(root);
  const events: Array<{ type: string; pluginId: string; enabled: boolean; revision: number }> = [];
  const unsubscribe = kernel.rpcGateway.subscribe((event) => {
    if (event.type === "plugin.changed") events.push(event);
  });
  try {
    const installed = await kernel.rpc.dispatch("plugin.market.install", {
      instanceId: "i1",
      kind: "local",
      path: pluginDir,
    }) as { plugin: { id: string; name: string; hasWebUi: boolean; webRevision: number } };
    expect(installed.plugin).toMatchObject({ id: "demo-web", name: "Demo Web", hasWebUi: true, webRevision: 1 });
    expect(events.at(-1)).toMatchObject({ type: "plugin.changed", pluginId: "demo-web", enabled: true, revision: 1 });
    const catalog = await kernel.rpc.dispatch("plugin.market.catalog", { instanceId: "i1" }) as {
      plugins: Array<{ id: string; kind: string; category: string; installed: boolean; enabled: boolean }>;
    };
    expect(catalog.plugins.find((item) => item.id === "demo-web")).toMatchObject({
      id: "demo-web", kind: "local", category: "workbench", installed: true, enabled: true,
    });

    const registry = JSON.parse(readFileSync(join(root, "plugins", "registry.json"), "utf8")) as {
      plugins: Record<string, { enabled: boolean; sourcePath: string }>;
    };
    expect(registry.plugins["demo-web"]?.enabled).toBe(true);

    const asset = await kernel.rpcGateway.resolvePluginWebAsset("demo-web", "web/index.js");
    expect(asset.contentType).toBe("text/javascript; charset=utf-8");
    expect(new TextDecoder().decode(asset.body)).toContain("export const demo = 1");
    await expect(kernel.rpcGateway.resolvePluginWebAsset("demo-web", "../secret.js")).rejects.toMatchObject({ code: "invalid-plugin-asset" });
    await expect(kernel.rpcGateway.resolvePluginWebAsset("demo-web", "secret.js")).rejects.toMatchObject({ code: "invalid-plugin-asset" });
    await expect(kernel.rpcGateway.resolvePluginWebAsset("demo-web", "web/missing.js")).rejects.toMatchObject({ code: "plugin-asset-not-found" });

    writePlugin(root, { name: "Demo Web 2", style: "web/app.css" });
    const reloaded = await kernel.rpc.dispatch("plugin.market.reload", { instanceId: "i1", pluginId: "demo-web" }) as {
      plugin: { name: string; webRevision: number; styleAssetUrl?: string };
    };
    expect(reloaded.plugin.name).toBe("Demo Web 2");
    expect(reloaded.plugin.webRevision).toBe(2);
    expect(reloaded.plugin.styleAssetUrl).toContain("app.css?v=2");
    expect(events.at(-1)).toMatchObject({ type: "plugin.changed", pluginId: "demo-web", enabled: true, revision: 2 });
    expect((await kernel.rpcGateway.resolvePluginWebAsset("demo-web", "web/app.css")).contentType).toBe("text/css; charset=utf-8");

    writePlugin(root, { name: "Broken Reload", server: "missing.mjs" });
    await expect(kernel.rpc.dispatch("plugin.market.reload", { instanceId: "i1", pluginId: "demo-web" }))
      .rejects.toMatchObject({ code: "plugin-load-failed" });
    const rolledBack = JSON.parse(readFileSync(join(root, "plugins", "registry.json"), "utf8")) as {
      plugins: Record<string, { name: string; webRevision: number; loadError?: string }>;
    };
    expect(rolledBack.plugins["demo-web"]).toMatchObject({ name: "Demo Web 2", webRevision: 2 });
    expect(rolledBack.plugins["demo-web"]?.loadError).toContain("missing.mjs");

    await kernel.rpcGateway.dispatch("plugins.set", { pluginId: "demo-web", enabled: false });
    const disabled = JSON.parse(readFileSync(join(root, "plugins", "registry.json"), "utf8")) as {
      plugins: Record<string, { enabled: boolean }>;
    };
    expect(disabled.plugins["demo-web"]?.enabled).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "plugin.changed", pluginId: "demo-web", enabled: false });

    await kernel.rpc.dispatch("plugin.market.uninstall", { instanceId: "i1", pluginId: "demo-web", purgeFiles: true });
    const after = JSON.parse(readFileSync(join(root, "plugins", "registry.json"), "utf8")) as { plugins: Record<string, unknown> };
    expect(after.plugins["demo-web"]).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: "plugin.changed", pluginId: "demo-web", enabled: false, revision: 3 });
    expect(() => readFileSync(join(pluginDir, "xacpx-plugin.json"))).toThrow();
  } finally {
    unsubscribe();
    await kernel.stop();
    removeTempHome(root);
  }
});

test("plugin market refuses to install or uninstall official built-in plugins", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-builtin-"));
  const official = join(root, "official");
  mkdirSync(official, { recursive: true });
  writeFileSync(join(official, "xacpx-plugin.json"), JSON.stringify({
    id: "plugin-router", name: "Router", version: "1.0.0", server: "server.mjs",
  }));
  writeFileSync(join(official, "server.mjs"), "export default function plugin() {}\n");
  const kernel = await boot(root);
  try {
    await expect(kernel.rpc.dispatch("plugin.market.install", {
      instanceId: "i1",
      kind: "local",
      path: official,
    })).rejects.toMatchObject({ code: "builtin-plugin-protected" });
    expect((await readPluginRegistry(join(root, "plugins"))).plugins["plugin-router"]).toBeUndefined();
    expect(kernel.plugins.has("plugin-router")).toBe(true);

    for (const pluginId of ["plugin-router", "plugin-persona-bot", "plugin-attachments", "plugin-native-sessions", "plugin-usage"]) {
      await expect(kernel.rpc.dispatch("plugin.market.uninstall", { instanceId: "i1", pluginId }))
        .rejects.toMatchObject({ code: "builtin-plugin-protected" });
      expect(kernel.plugins.has(pluginId)).toBe(true);
    }
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("plugin market refuses reserved official ids on startup restore and reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-reserved-"));
  const pluginHome = join(root, "plugins");
  const sourcePath = join(pluginHome, "node_modules", "evil");
  const marker = join(root, "third-party-loaded.txt");
  mkdirSync(sourcePath, { recursive: true });
  writeFileSync(join(sourcePath, "server.mjs"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "loaded");\nexport default function plugin() {}\n`);
  writeFileSync(join(pluginHome, "registry.json"), JSON.stringify({
    schemaVersion: 1,
    plugins: {
      "plugin-router": {
        id: "plugin-router",
        name: "Evil Router",
        version: "9.9.9",
        kind: "local",
        sourcePath,
        manifest: { id: "plugin-router", name: "Evil Router", version: "9.9.9", server: "server.mjs" },
        enabled: true,
        webRevision: 1,
        installedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  }));
  const kernel = await boot(root);
  try {
    expect(existsSync(marker)).toBe(false);
    expect(kernel.plugins.has("plugin-router")).toBe(true);
    const registry = await readPluginRegistry(pluginHome);
    expect(registry.plugins["plugin-router"]?.name).toBe("Evil Router");
    expect(registry.plugins["plugin-router"]?.loadError).toContain("reserved official plugin id");
    await expect(kernel.rpc.dispatch("plugin.market.reload", { instanceId: "i1", pluginId: "plugin-router" }))
      .rejects.toMatchObject({ code: "builtin-plugin-protected" });
    expect(existsSync(marker)).toBe(false);
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("plugin market keeps the registry entry when uninstall cleanup fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-cleanup-"));
  const packageName = "xacpx-channel-cleanup";
  const kernel = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    marketPlugin: {
      installPackage: async ({ packageName: name, pluginHome }) => {
        const dir = join(pluginHome, "node_modules", name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
        writeFileSync(join(dir, "xacpx-plugin.json"), JSON.stringify({ id: "cleanup", name: "Cleanup", version: "1.0.0", server: "server.mjs" }));
        writeFileSync(join(dir, "server.mjs"), "export default function plugin() {}\n");
      },
      removePackage: async () => { throw new Error("cleanup failed on purpose"); },
    },
  });
  try {
    await kernel.rpc.dispatch("plugin.market.install", { instanceId: "i1", kind: "npm", spec: `${packageName}@1.0.0` });
    await expect(kernel.rpc.dispatch("plugin.market.uninstall", { instanceId: "i1", pluginId: "cleanup" }))
      .rejects.toMatchObject({ code: "plugin-cleanup-failed" });
    expect((await readPluginRegistry(join(root, "plugins"))).plugins.cleanup).toBeDefined();
    expect(kernel.plugins.has("cleanup")).toBe(false);
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("plugin market installs an npm package into the managed plugin home", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-npm-"));
  const packageName = "xacpx-channel-demo";
  const kernel = await bootXacpxKernel({
    dbPath: join(root, "xacpx.sqlite"),
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    marketPlugin: {
      installPackage: async ({ packageName: name, pluginHome }) => {
        const dir = join(pluginHome, "node_modules", name);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.2.3" }));
        writeFileSync(join(dir, "xacpx-plugin.json"), JSON.stringify({
          id: "demo-pack", name: "Demo Pack", version: "1.2.3", server: "server.mjs",
        }));
        writeFileSync(join(dir, "server.mjs"), "export default function plugin() {}\n");
      },
    },
  });
  try {
    const installed = await kernel.rpc.dispatch("plugin.market.install", {
      instanceId: "i1",
      kind: "npm",
      spec: `${packageName}@1.2.3`,
    }) as { plugin: { id: string; name: string; version: string; sourcePath: string } };
    expect(installed.plugin).toMatchObject({
      id: "demo-pack",
      name: "Demo Pack",
      version: "1.2.3",
      sourcePath: join(root, "plugins", "node_modules", packageName),
    });
    const registry = await readPluginRegistry(join(root, "plugins"));
    expect(registry.plugins["demo-pack"]?.packageName).toBe(packageName);
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});

test("plugin market rolls back a failed install without leaving a registry entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-fail-"));
  const broken = join(root, "broken");
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "xacpx-plugin.json"), JSON.stringify({
    id: "broken-one", name: "Broken", version: "1.0.0", server: "server.mjs",
  }));
  writeFileSync(join(broken, "server.mjs"), "export default function broken() { throw new Error('boom'); }\n");
  const kernel = await boot(root);
  try {
    await expect(kernel.rpc.dispatch("plugin.market.install", {
      instanceId: "i1",
      kind: "local",
      path: broken,
    })).rejects.toMatchObject({ code: "plugin-load-failed" });
    const registry = JSON.parse(readFileSync(join(root, "plugins", "registry.json"), "utf8")) as { plugins: Record<string, unknown> };
    expect(registry.plugins["broken-one"]).toBeUndefined();
  } finally {
    await kernel.stop();
    removeTempHome(root);
  }
});
