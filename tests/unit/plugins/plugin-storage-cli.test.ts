import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AppConfig, PluginConfig } from "../../../src/config/types";
import { handlePluginCli, type PluginCliDeps } from "../../../src/plugins/plugin-cli";
import { readPluginRegistry } from "../../../src/kernel/plugins/market-plugin";
import { rmTemp } from "../../helpers/rm-temp";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((dir) => rmTemp(dir))); });

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-plugin-data-cli-"));
  directories.push(dir);
  return dir;
}

function config(plugins: PluginConfig[] = []): AppConfig {
  return {
    transport: { type: "acpx-bridge", permissionMode: "approve-all", nonInteractivePermissions: "deny" },
    logging: { level: "info", maxSizeBytes: 2097152, maxFiles: 5, retentionDays: 7 },
    channel: { type: "weixin", replyMode: "stream" },
    channels: [],
    plugins,
    agents: { codex: { driver: "codex" } },
    workspaces: {},
    orchestration: {
      maxPendingAgentRequestsPerCoordinator: 3,
      allowWorkerChainedRequests: false,
      allowedAgentRequestTargets: [],
      allowedAgentRequestRoles: [],
      progressHeartbeatSeconds: 300,
    },
  };
}

function harness(initial: AppConfig, pluginDataRoot: string) {
  let current = structuredClone(initial);
  const lines: string[] = [];
  const removed: string[] = [];
  const deps: PluginCliDeps = {
    loadConfig: async () => structuredClone(current),
    savePlugins: async (plugins) => { current = { ...current, plugins: structuredClone(plugins) }; },
    getDaemonStatus: async () => ({ state: "stopped" }),
    restartDaemon: async () => 0,
    print: (line) => lines.push(line),
    isInteractive: () => false,
    promptText: async () => "",
    pluginHome: "/tmp/xacpx-plugins",
    pluginDataRoot,
    removePackage: async (name) => { removed.push(name); },
    validateInstalledPlugin: async (name) => ({ name, channels: [] }),
  };
  return { deps, lines, removed, config: () => current };
}

async function seedData(root: string, pluginId: string, files: Record<string, string>): Promise<void> {
  const dir = join(root, pluginId);
  await mkdir(dir, { recursive: true });
  for (const [name, value] of Object.entries(files)) await writeFile(join(dir, name), value);
}

describe("plugin data CLI", () => {
  test("data prints the directory, existence, file count and bytes", async () => {
    const root = await tempDir();
    await seedData(root, "demo", { "a.json": "1234", "b.txt": "12345" });
    const cli = harness(config(), root);
    expect(await handlePluginCli(["data", "demo"], cli.deps)).toBe(0);
    expect(cli.lines).toEqual([
      `Data directory: ${join(root, "demo")}`,
      "Exists: yes",
      "Files: 2",
      "Bytes: 9",
    ]);

    expect(await handlePluginCli(["data", "missing"], cli.deps)).toBe(0);
    expect(cli.lines.slice(-3)).toEqual(["Exists: no", "Files: 0", "Bytes: 0"]);
  });

  test("remove keeps plugin data by default", async () => {
    const root = await tempDir();
    await seedData(root, "demo", { "keep.json": "{}" });
    const cli = harness(config([{ name: "demo", enabled: true }]), root);
    expect(await handlePluginCli(["remove", "demo", "--no-restart"], cli.deps)).toBe(0);
    expect(cli.removed).toEqual(["demo"]);
    expect(existsSync(join(root, "demo", "keep.json"))).toBe(true);
  });

  test("remove --purge-data deletes only that plugin's data", async () => {
    const root = await tempDir();
    await seedData(root, "demo", { "remove.json": "{}" });
    await seedData(root, "other", { "keep.json": "{}" });
    const cli = harness(config([{ name: "demo", enabled: true }]), root);
    expect(await handlePluginCli(["remove", "demo", "--purge-data", "--no-restart"], cli.deps)).toBe(0);
    expect(existsSync(join(root, "demo"))).toBe(false);
    expect(existsSync(join(root, "other", "keep.json"))).toBe(true);
  });

  test("remove --purge-data keeps data when a running daemon cannot unload the plugin", async () => {
    const root = await tempDir();
    const pluginHome = join(root, "plugins");
    await mkdir(pluginHome, { recursive: true });
    const record = {
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      kind: "local",
      sourcePath: join(root, "source"),
      manifest: { id: "demo", name: "Demo", version: "1.0.0" },
      enabled: true,
      webRevision: 1,
      installedAt: "2026-01-01T00:00:00.000Z",
    };
    await writeFile(join(pluginHome, "registry.json"), JSON.stringify({ schemaVersion: 1, plugins: { demo: record } }));
    await seedData(root, "demo", { "keep.json": "{}" });
    const cli = harness(config(), root);
    cli.deps.pluginHome = pluginHome;
    let daemonRunning = true;
    cli.deps.getDaemonStatus = async () => daemonRunning
      ? { state: "running", pid: 1 }
      : { state: "stopped" };
    cli.deps.notifyPluginMarket = async () => { throw new Error("rpc unavailable"); };

    expect(await handlePluginCli(["remove", "demo", "--purge-data"], cli.deps)).toBe(1);
    expect(existsSync(join(root, "demo", "keep.json"))).toBe(true);
    expect((await readPluginRegistry(pluginHome)).plugins.demo).toBeDefined();

    daemonRunning = false;
    delete cli.deps.notifyPluginMarket;
    expect(await handlePluginCli(["remove", "demo", "--purge-data"], cli.deps)).toBe(0);
    expect((await readPluginRegistry(pluginHome)).plugins.demo).toBeUndefined();
    expect(existsSync(join(root, "demo"))).toBe(false);
  });

  test("remove refuses an indeterminate daemon without deleting registry or data", async () => {
    const root = await tempDir();
    const pluginHome = join(root, "plugins");
    await mkdir(pluginHome, { recursive: true });
    const record = {
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      kind: "local",
      sourcePath: join(root, "source"),
      manifest: { id: "demo", name: "Demo", version: "1.0.0" },
      enabled: true,
      webRevision: 1,
      installedAt: "2026-01-01T00:00:00.000Z",
    };
    await writeFile(join(pluginHome, "registry.json"), JSON.stringify({ schemaVersion: 1, plugins: { demo: record } }));
    await seedData(root, "demo", { "keep.json": "{}" });
    const cli = harness(config(), root);
    cli.deps.pluginHome = pluginHome;
    cli.deps.getDaemonStatus = async () => ({ state: "indeterminate", pid: 1, reason: "missing-status" });

    expect(await handlePluginCli(["remove", "demo"], cli.deps)).toBe(1);
    expect(await handlePluginCli(["remove", "demo", "--purge-data"], cli.deps)).toBe(1);
    expect((await readPluginRegistry(pluginHome)).plugins.demo).toBeDefined();
    expect(existsSync(join(root, "demo", "keep.json"))).toBe(true);
    expect(cli.lines.at(-1)).toContain("could not be confirmed stopped");
  });

  test("remove treats a live foreground consumer lock as running even when daemon status is stopped", async () => {
    const root = await tempDir();
    const pluginHome = join(root, "plugins");
    const runtimeDir = join(root, "runtime");
    await mkdir(pluginHome, { recursive: true });
    await mkdir(runtimeDir, { recursive: true });
    const record = {
      id: "demo",
      name: "Demo",
      version: "1.0.0",
      kind: "local",
      sourcePath: join(root, "source"),
      manifest: { id: "demo", name: "Demo", version: "1.0.0" },
      enabled: true,
      webRevision: 1,
      installedAt: "2026-01-01T00:00:00.000Z",
    };
    await writeFile(join(pluginHome, "registry.json"), JSON.stringify({ schemaVersion: 1, plugins: { demo: record } }));
    await writeFile(join(runtimeDir, "runtime-consumer.lock.json"), JSON.stringify({
      pid: process.pid,
      mode: "foreground",
      startedAt: new Date().toISOString(),
      configPath: join(root, "config.json"),
      statePath: join(root, "state.json"),
    }));
    await seedData(join(root, "plugin-data"), "demo", { "keep.json": "{}" });
    const cli = harness(config(), join(root, "plugin-data"));
    cli.deps.pluginHome = pluginHome;

    expect(await handlePluginCli(["remove", "demo", "--purge-data"], cli.deps)).toBe(1);
    expect((await readPluginRegistry(pluginHome)).plugins.demo).toBeDefined();
    expect(existsSync(join(root, "plugin-data", "demo", "keep.json"))).toBe(true);
    expect(cli.lines.at(-1)).toContain("could not be confirmed stopped");
  });

  test("remove fails closed when an existing consumer lock cannot be parsed", async () => {
    for (const contents of ["", "{not-json"]) {
      const root = await tempDir();
      const pluginHome = join(root, "plugins");
      const runtimeDir = join(root, "runtime");
      await mkdir(pluginHome, { recursive: true });
      await mkdir(runtimeDir, { recursive: true });
      const record = {
        id: "demo",
        name: "Demo",
        version: "1.0.0",
        kind: "local",
        sourcePath: join(root, "source"),
        manifest: { id: "demo", name: "Demo", version: "1.0.0" },
        enabled: true,
        webRevision: 1,
        installedAt: "2026-01-01T00:00:00.000Z",
      };
      await writeFile(join(pluginHome, "registry.json"), JSON.stringify({ schemaVersion: 1, plugins: { demo: record } }));
      await writeFile(join(runtimeDir, "runtime-consumer.lock.json"), contents);
      await seedData(join(root, "plugin-data"), "demo", { "keep.json": "{}" });
      const cli = harness(config(), join(root, "plugin-data"));
      cli.deps.pluginHome = pluginHome;

      expect(await handlePluginCli(["remove", "demo", "--purge-data"], cli.deps)).toBe(1);
      expect((await readPluginRegistry(pluginHome)).plugins.demo).toBeDefined();
      expect(existsSync(join(root, "plugin-data", "demo", "keep.json"))).toBe(true);
      expect(cli.lines.at(-1)).toContain("could not be confirmed stopped");
    }
  });

  test("invalid plugin ids are rejected without touching the filesystem", async () => {
    const root = await tempDir();
    await seedData(root, "safe", { "keep.json": "{}" });
    const cli = harness(config([{ name: "safe", enabled: true }]), root);
    expect(await handlePluginCli(["data", "../safe"], cli.deps)).toBe(1);
    expect(await handlePluginCli(["remove", "../safe", "--purge-data"], cli.deps)).toBe(1);
    expect(existsSync(join(root, "safe", "keep.json"))).toBe(true);
    expect(cli.removed).toEqual([]);
  });
});
