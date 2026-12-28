import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { buildChannelStatusSnapshot } from "../../../src/channels/channel-status.js";
import type { PluginMarketPluginOptions, PluginMarketItem } from "../../../src/kernel/plugins/market-plugin.js";

const roots: string[] = [];

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "xacpx-market-channel-"));
  roots.push(root);
  return root;
}

function removeTempHome(path: string): void {
  // Windows can still hold a SQLite handle briefly after kernel.stop(); retry
  // like tests/unit/kernel/plugin-market.test.ts rather than failing cleanup.
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); }
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) removeTempHome(root);
});

/** A channel package physically present under pluginHome/node_modules (the CLI
 *  install layout: no registry.json record). */
function writeChannelPackage(root: string, packageName: string, packageJson: Record<string, unknown> | string): void {
  const dir = join(root, "plugins", "node_modules", ...packageName.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    typeof packageJson === "string" ? packageJson : JSON.stringify({ name: packageName, ...packageJson }),
  );
}

/** A registry.json record as plugin.market.install writes it (record wins). */
function writeRegistryRecord(root: string, record: Record<string, unknown>): void {
  const dir = join(root, "plugins");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "registry.json"), JSON.stringify({ schemaVersion: 1, plugins: record }));
}

async function boot(root: string, marketPlugin?: PluginMarketPluginOptions) {
  return await bootXacpxKernel({
    // In-memory DB: no on-disk SQLite file for Windows to keep locked after stop.
    // pluginHome still resolves from stateDir (<stateDir>/plugins).
    dbPath: ":memory:",
    stateDir: root,
    instanceId: "i1",
    workspaces: [{ name: "ws", cwd: root }],
    ...(marketPlugin ? { marketPlugin } : {}),
  });
}

async function catalogOf(kernel: Awaited<ReturnType<typeof boot>>): Promise<PluginMarketItem[]> {
  const result = await kernel.rpc.dispatch("plugin.market.catalog", { instanceId: "i1" }) as { plugins: PluginMarketItem[] };
  return result.plugins;
}

test("a channel package on disk without a registry.json record counts as installed, with its own version", async () => {
  const root = makeRoot();
  writeChannelPackage(root, "@ganglion/xacpx-channel-weixin", { version: "1.4.2" });
  const kernel = await boot(root);
  try {
    const weixin = (await catalogOf(kernel)).find((item) => item.id === "weixin");
    expect(weixin).toMatchObject({
      id: "weixin",
      name: "@ganglion/xacpx-channel-weixin",
      category: "channel",
      installed: true,
      // Presence is not enablement: no record means the host state is not claimed.
      enabled: false,
      version: "1.4.2",
    });
  } finally {
    await kernel.stop();
  }
});

test("an unreadable or versionless on-disk package still counts as installed and never throws", async () => {
  const root = makeRoot();
  writeChannelPackage(root, "@ganglion/xacpx-channel-feishu", { version: "2.0.0" });
  writeChannelPackage(root, "@ganglion/xacpx-channel-discord", "{ not json");
  const kernel = await boot(root);
  try {
    const items = await catalogOf(kernel);
    const feishu = items.find((item) => item.id === "feishu");
    expect(feishu?.installed).toBe(true);
    expect(feishu?.version).toBe("2.0.0");
    // Unparseable package.json: still installed, version omitted, no throw.
    const discord = items.find((item) => item.id === "discord");
    expect(discord?.installed).toBe(true);
    expect(discord?.version).toBeUndefined();
  } finally {
    await kernel.stop();
  }
});

test("host-registered built-in channels (web/relay) count as installed without a package directory", async () => {
  const root = makeRoot();
  const kernel = await boot(root, { registeredChannelTypes: () => ["web", "relay"] });
  try {
    const items = await catalogOf(kernel);
    expect(items.find((item) => item.id === "web")).toMatchObject({ installed: true, enabled: false });
    expect(items.find((item) => item.id === "relay")).toMatchObject({ installed: true, enabled: false });
  } finally {
    await kernel.stop();
  }
});

test("channels that are neither on disk nor registered stay not installed", async () => {
  const root = makeRoot();
  const kernel = await boot(root);
  try {
    const items = await catalogOf(kernel);
    for (const id of ["feishu", "discord", "yuanbao", "weixin", "relay", "web"]) {
      expect(items.find((item) => item.id === id)).toMatchObject({ installed: false, enabled: false });
    }
  } finally {
    await kernel.stop();
  }
});

test("a registry.json record keeps priority over disk evidence", async () => {
  const root = makeRoot();
  // Disk carries a different version; the registry record is the truth.
  writeChannelPackage(root, "@ganglion/xacpx-channel-feishu", { version: "1.0.0" });
  writeRegistryRecord(root, {
    feishu: {
      id: "feishu",
      name: "@ganglion/xacpx-channel-feishu",
      version: "9.9.9",
      kind: "official",
      packageName: "@ganglion/xacpx-channel-feishu",
      sourcePath: join(root, "plugins", "node_modules", "@ganglion", "xacpx-channel-feishu"),
      manifest: { id: "feishu", name: "Feishu", version: "9.9.9", server: "index.js" },
      enabled: true,
      webRevision: 0,
      installedAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const kernel = await boot(root);
  try {
    const feishu = (await catalogOf(kernel)).find((item) => item.id === "feishu");
    expect(feishu).toMatchObject({ installed: true, enabled: true, version: "9.9.9" });
  } finally {
    await kernel.stop();
  }
});

test("a failed-to-load channel stays installed in the catalog and load_failed in the status snapshot", async () => {
  const root = makeRoot();
  writeChannelPackage(root, "@ganglion/xacpx-channel-weixin", { version: "1.4.2" });
  const kernel = await boot(root);
  try {
    // The package is present, so the catalog reports installed (no reinstall
    // offer); it never claims enabled, and the load failure stays visible where
    // it belongs — the channel-status snapshot's installed: "load_failed".
    const weixin = (await catalogOf(kernel)).find((item) => item.id === "weixin");
    expect(weixin).toMatchObject({ installed: true, enabled: false });
    const snapshot = buildChannelStatusSnapshot({
      channels: [],
      installedTypes: new Set(["weixin"]),
      loadFailedTypes: new Set(["weixin"]),
      now: 1,
    });
    expect(snapshot.channels.find((entry) => entry.type === "weixin")?.installed).toBe("load_failed");
  } finally {
    await kernel.stop();
  }
});
