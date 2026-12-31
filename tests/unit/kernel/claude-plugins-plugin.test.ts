import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import { CLAUDE_PLUGINS_PLUGIN_ID } from "../../../src/kernel/plugins/official-ids.js";

const RPC_NAMES = [
  "plugin.claude_plugins.marketplaces.list",
  "plugin.claude_plugins.marketplaces.add",
  "plugin.claude_plugins.marketplaces.sync",
  "plugin.claude_plugins.marketplaces.remove",
  "plugin.claude_plugins.catalog",
  "plugin.claude_plugins.inspect",
  "plugin.claude_plugins.install",
  "plugin.claude_plugins.update",
  "plugin.claude_plugins.uninstall",
  "plugin.claude_plugins.bindings.set",
  "plugin.claude_plugins.local_claude.scan",
];

let roots: string[] = [];
let boots: Array<{ stop: () => Promise<void> }> = [];
afterEach(async () => {
  for (const boot of boots.splice(0)) await boot.stop().catch(() => {});
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
  }
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function fakeRuntime() {
  return {
    createEngine: () => ({
      start: () => {},
      dispose: async () => {},
      prompt: async () => ({ text: "ok" }),
      cancel: async () => ({ cancelled: true, message: "x" }),
    }),
  };
}

async function boot(extra: Record<string, unknown> = {}) {
  const root = tempRoot("xacpx-cp012-kernel-");
  const stateDir = join(root, "state");
  const homeDir = join(root, "home");
  mkdirSync(homeDir, { recursive: true });
  const kernel = await bootXacpxKernel({
    instanceId: "cp012-local",
    stateDir,
    dbPath: ":memory:",
    workspaces: [{ name: "home", cwd: root }],
    runtime: fakeRuntime() as never,
    scheduler: false,
    autoUpdate: false,
    webShellPlugin: false,
    mcpPlugin: false,
    claudePlugins: {
      homeDir,
      ...(extra.claudePlugins as object ?? {}),
    },
    ...extra,
  });
  boots.push(kernel);
  return { kernel, root, stateDir, homeDir };
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function createPlugin(dir: string, name: string, options: {
  version?: string;
  skills?: boolean;
  lsp?: boolean;
  hooks?: string[];
  mcp?: Record<string, unknown>;
  mod?: string;
} = {}): void {
  writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({
    name,
    version: options.version ?? "1.0.0",
    description: `${name} plugin`,
  }));
  if (options.skills !== false) {
    writeFile(join(dir, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: Demo skill\n---\n# Demo\n");
  }
  if (options.lsp) {
    writeFile(join(dir, ".lsp.json"), JSON.stringify({ lspServers: { lang: { command: "lang-ls", args: ["--stdio"] } } }));
  }
  if (options.hooks) {
    const hooks: Record<string, Array<Record<string, unknown>>> = {};
    for (const command of options.hooks) {
      hooks.PreToolUse ??= [];
      hooks.PreToolUse.push({ hooks: [{ type: "command", command }] });
    }
    writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks }));
  }
  if (options.mcp) {
    writeFile(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: options.mcp }));
  }
  if (options.mod) {
    writeFile(join(dir, "mod", "index.js"), options.mod);
  }
}

function createMarketplace(root: string, name: string, entries: Array<{ name: string; source?: unknown; version?: string }>): string {
  const dir = join(root, name);
  writeFile(join(dir, ".claude-plugin", "marketplace.json"), JSON.stringify({
    name,
    owner: { name: "CP012" },
    metadata: { pluginRoot: "plugins" },
    plugins: entries.map((entry) => ({
      name: entry.name,
      source: entry.source ?? `./${entry.name}`,
      version: entry.version ?? "1.0.0",
    })),
  }));
  return dir;
}

describe("plugin-claude-plugins official domain", () => {
  test("default boot registers the 13th domain with exactly 11 typed RPCs; minimal omits it; hot-disable reclaims RPCs", async () => {
    const { kernel, root } = await boot();
    const listed = await kernel.rpc.dispatch("plugins.list", {}) as {
      plugins: Array<{ id: string; enabled: boolean; rpcs: Array<{ name: string }> }>;
    };
    const domain = listed.plugins.find((plugin) => plugin.id === CLAUDE_PLUGINS_PLUGIN_ID);
    expect(domain?.enabled).toBe(true);
    expect(domain?.rpcs.map((rpc) => rpc.name).sort()).toEqual([...RPC_NAMES].sort());

    const manifest = kernel.rpc.listManifest().filter((entry) => entry.name.startsWith("plugin.claude_plugins."));
    expect(manifest.map((entry) => entry.name).sort()).toEqual([...RPC_NAMES].sort());
    expect(new Set(manifest.map((entry) => entry.domain))).toEqual(new Set(["claude-plugins"]));
    for (const rpc of manifest) {
      expect(rpc.input).toMatchObject({ type: "object" });
      expect(rpc.output).toMatchObject({ type: "object" });
    }

    await expect(kernel.rpc.dispatch("plugin.market.uninstall", {
      instanceId: "cp012-local", pluginId: CLAUDE_PLUGINS_PLUGIN_ID,
    })).rejects.toMatchObject({ code: "builtin-plugin-protected" });

    await kernel.rpc.dispatch("plugins.set", { pluginId: CLAUDE_PLUGINS_PLUGIN_ID, enabled: false });
    const after = kernel.rpc.listManifest().map((entry) => entry.name);
    for (const name of RPC_NAMES) expect(after).not.toContain(name);
    await expect(kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.list", { instanceId: "cp012-local" }))
      .rejects.toMatchObject({ code: "unknown-rpc" });
    await kernel.rpc.dispatch("plugins.set", { pluginId: CLAUDE_PLUGINS_PLUGIN_ID, enabled: true });
    const restored = kernel.rpc.listManifest().map((entry) => entry.name);
    for (const name of RPC_NAMES) expect(restored).toContain(name);
    expect(existsSync(root)).toBe(true);
  });

  test("minimal official selection exposes none of the Claude plugin RPCs", async () => {
    const { kernel } = await boot({ officialPlugins: "minimal" });
    const names = kernel.rpc.listManifest().map((entry) => entry.name);
    for (const name of RPC_NAMES) expect(names).not.toContain(name);
    const listed = await kernel.rpc.dispatch("plugins.list", {}) as { plugins: Array<{ id: string }> };
    expect(listed.plugins.some((plugin) => plugin.id === CLAUDE_PLUGINS_PLUGIN_ID)).toBe(false);
  });

  test("assertLocalInstance rejects remote instance ids on every RPC", async () => {
    const { kernel } = await boot();
    await expect(kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.list", { instanceId: "other-instance" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel.rpc.dispatch("plugin.claude_plugins.catalog", { instanceId: "other-instance" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(kernel.rpc.dispatch("plugin.claude_plugins.local_claude.scan", { instanceId: "other-instance" }))
      .rejects.toMatchObject({ code: "instance-mismatch" });
    const ok = await kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.list", { instanceId: "cp012-local" }) as {
      marketplaces: unknown[];
    };
    expect(ok.marketplaces).toEqual([]);
  });

  test("full marketplace, catalog, inspect, install, bindings, update, uninstall flow over RPC with publish events and no secret leakage", async () => {
    const { kernel, root, stateDir } = await boot();
    const secret = "super-secret-env-value-123";
    const marketRoot = tempRoot("xacpx-cp012-market-root-");
    const marketDir = createMarketplace(marketRoot, "cp012-market", [
      { name: "safe-plugin", source: "./safe-plugin" },
      { name: "high-plugin", source: "./high-plugin" },
      { name: "pane-plugin", source: "./pane-plugin" },
    ]);
    createPlugin(join(marketDir, "plugins", "safe-plugin"), "safe-plugin");
    createPlugin(join(marketDir, "plugins", "high-plugin"), "high-plugin", {
      hooks: ["echo pre"],
      mcp: { local: { command: "node", args: ["srv.js"], env: { SECRET_TOKEN: secret } } },
    });
    createPlugin(join(marketDir, "plugins", "pane-plugin"), "pane-plugin", {
      mod: "export function activate(ctx) { ctx.ui.render('<div/>'); return new Pane(); }",
    });
    const events: Array<{ type: string; pluginId?: string; revision?: number }> = [];
    kernel.rpcGateway.subscribe((event) => events.push(event as never));

    const added = await kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.add", {
      instanceId: "cp012-local", source: { source: "local", path: marketDir },
    }) as { marketplace: { id: string; plugins: Array<{ name: string }> } };
    expect(added.marketplace.id).toBe("cp012-market");
    expect(added.marketplace.plugins.map((entry) => entry.name)).toEqual(["safe-plugin", "high-plugin", "pane-plugin"]);
    expect(events.some((event) => event.type === "plugin.changed" && event.pluginId === CLAUDE_PLUGINS_PLUGIN_ID)).toBe(true);

    const list = await kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.list", { instanceId: "cp012-local" }) as {
      marketplaces: Array<{ id: string }>;
    };
    expect(list.marketplaces.map((entry) => entry.id)).toEqual(["cp012-market"]);

    const catalog = await kernel.rpc.dispatch("plugin.claude_plugins.catalog", {
      instanceId: "cp012-local", marketplaceId: "cp012-market",
    }) as { entries: Array<{ key: string; riskLevel?: string }>; plugins: unknown[] };
    expect(catalog.entries.map((entry) => entry.key)).toEqual([
      "high-plugin@cp012-market", "pane-plugin@cp012-market", "safe-plugin@cp012-market",
    ]);
    expect(catalog.entries.find((entry) => entry.key === "high-plugin@cp012-market")?.riskLevel).toBe("high");
    expect(catalog.plugins).toEqual(catalog.entries);
    const catalogSearch = await kernel.rpc.dispatch("plugin.claude_plugins.catalog", {
      instanceId: "cp012-local", search: "safe",
    }) as { entries: Array<{ key: string }> };
    expect(catalogSearch.entries.map((entry) => entry.key)).toEqual(["safe-plugin@cp012-market"]);
    const catalogComponent = await kernel.rpc.dispatch("plugin.claude_plugins.catalog", {
      instanceId: "cp012-local", component: "mcp",
    }) as { entries: Array<{ key: string }> };
    expect(catalogComponent.entries.map((entry) => entry.key)).toEqual(["high-plugin@cp012-market"]);

    const inspectLocal = await kernel.rpc.dispatch("plugin.claude_plugins.inspect", {
      instanceId: "cp012-local", localPath: join(marketDir, "plugins", "high-plugin"),
    }) as { riskLevel: string; audit: { mcpServers: Array<{ envKeys: string[] }> }; inspection: { riskLevel: string } };
    expect(inspectLocal.riskLevel).toBe("high");
    expect(inspectLocal.inspection.riskLevel).toBe("high");
    expect(inspectLocal.audit.mcpServers[0]?.envKeys).toContain("SECRET_TOKEN");
    expect(JSON.stringify(inspectLocal)).not.toContain(secret);
    const inspectMarket = await kernel.rpc.dispatch("plugin.claude_plugins.inspect", {
      instanceId: "cp012-local", marketplaceId: "cp012-market", pluginName: "safe-plugin",
    }) as { riskLevel: string; manifest: { manifest: { name: string } } };
    expect(inspectMarket.riskLevel).toBe("low");
    expect(inspectMarket.manifest.manifest.name).toBe("safe-plugin");

    await expect(kernel.rpc.dispatch("plugin.claude_plugins.install", {
      instanceId: "cp012-local", marketplaceId: "cp012-market", pluginName: "high-plugin", enable: true,
    })).rejects.toMatchObject({ code: "risk-acknowledgement-required" });
    const installedHigh = await kernel.rpc.dispatch("plugin.claude_plugins.install", {
      instanceId: "cp012-local", marketplaceId: "cp012-market", pluginName: "high-plugin",
    }) as { plugin: { key: string; bindings: { instanceEnabled: boolean }; riskLevel?: string; riskAcknowledgedAt?: string; audit: { riskLevel: string } } };
    expect(installedHigh.plugin.key).toBe("high-plugin@cp012-market");
    expect(installedHigh.plugin.bindings.instanceEnabled).toBe(false);
    expect(installedHigh.plugin.riskAcknowledgedAt).toBeUndefined();
    expect(installedHigh.plugin.audit.riskLevel).toBe("high");
    expect(JSON.stringify(installedHigh)).not.toContain(secret);

    const inspectInstalled = await kernel.rpc.dispatch("plugin.claude_plugins.inspect", {
      instanceId: "cp012-local", key: "high-plugin@cp012-market",
    }) as { riskLevel: string; key: string; plugin: { key: string } };
    expect(inspectInstalled.riskLevel).toBe("high");
    expect(inspectInstalled.key).toBe("high-plugin@cp012-market");
    expect(inspectInstalled.plugin.key).toBe("high-plugin@cp012-market");

    await expect(kernel.rpc.dispatch("plugin.claude_plugins.bindings.set", {
      instanceId: "cp012-local", key: "high-plugin@cp012-market", scope: "workspace", workspaceId: "w1", enabled: true,
    })).rejects.toMatchObject({ code: "risk-acknowledgement-required" });
    const bound = await kernel.rpc.dispatch("plugin.claude_plugins.bindings.set", {
      instanceId: "cp012-local", key: "high-plugin@cp012-market", scope: "workspace", workspaceId: "w1",
      enabled: true, acknowledgeRisk: true,
    }) as { plugin: { bindings: { workspaces: Record<string, boolean> }; riskAcknowledgedAt?: string } };
    expect(bound.plugin.bindings.workspaces).toEqual({ w1: true });
    expect(bound.plugin.riskAcknowledgedAt).toBeDefined();

    // Local install with explicit acknowledgement enables immediately; disabled by default otherwise.
    const paneDir = join(marketDir, "plugins", "pane-plugin");
    const installedPane = await kernel.rpc.dispatch("plugin.claude_plugins.install", {
      instanceId: "cp012-local", localPath: paneDir, enable: true, acknowledgeRisk: true,
    }) as { plugin: { key: string; bindings: { instanceEnabled: boolean }; audit: { mod: { hasPane: boolean } } } };
    expect(installedPane.plugin.key).toBe("pane-plugin@local");
    expect(installedPane.plugin.bindings.instanceEnabled).toBe(true);
    expect(installedPane.plugin.audit.mod.hasPane).toBe(true);

    const installedSafe = await kernel.rpc.dispatch("plugin.claude_plugins.install", {
      instanceId: "cp012-local", marketplaceId: "cp012-market", pluginName: "safe-plugin", enable: true,
    }) as { plugin: { key: string; bindings: { instanceEnabled: boolean } } };
    expect(installedSafe.plugin.key).toBe("safe-plugin@cp012-market");
    expect(installedSafe.plugin.bindings.instanceEnabled).toBe(true);

    // update low -> medium (LSP added): riskEscalated true, ack cleared, bindings paused.
    const safeV2 = join(marketRoot, "safe-v2");
    createPlugin(safeV2, "safe-plugin", { version: "2.0.0", lsp: true });
    const updated = await kernel.rpc.dispatch("plugin.claude_plugins.update", {
      instanceId: "cp012-local", key: "safe-plugin@cp012-market", dir: safeV2,
    }) as { plugin: { version: string; bindings: { instanceEnabled: boolean }; riskAcknowledgedAt?: string; audit: { riskLevel: string } }; riskEscalated: boolean };
    expect(updated.riskEscalated).toBe(true);
    expect(updated.plugin.version).toBe("2.0.0");
    expect(updated.plugin.audit.riskLevel).toBe("medium");
    expect(updated.plugin.bindings.instanceEnabled).toBe(false);
    expect(updated.plugin.riskAcknowledgedAt).toBeUndefined();
    expect(Object.keys(updated).sort()).toEqual(["plugin", "riskEscalated"]);

    // high plugin risk acknowledged; updating to a new high-risk hook escalates again.
    const highV2 = join(marketRoot, "high-v2");
    createPlugin(highV2, "high-plugin", {
      version: "2.0.0", hooks: ["echo one", "echo two"],
      mcp: { local: { command: "node", args: ["srv.js"], env: { SECRET_TOKEN: secret } } },
    });
    const escalated = await kernel.rpc.dispatch("plugin.claude_plugins.update", {
      instanceId: "cp012-local", key: "high-plugin@cp012-market", dir: highV2,
    }) as { plugin: { riskAcknowledgedAt?: string; bindings: { workspaces: Record<string, boolean> } }; riskEscalated: boolean };
    expect(escalated.riskEscalated).toBe(true);
    expect(escalated.plugin.riskAcknowledgedAt).toBeUndefined();
    expect(escalated.plugin.bindings.workspaces).toEqual({ w1: false });

    // Same-risk update keeps acknowledgement and reports riskEscalated false.
    const highV3 = join(marketRoot, "high-v3");
    createPlugin(highV3, "high-plugin", {
      version: "3.0.0", hooks: ["echo one", "echo two"],
      mcp: { local: { command: "node", args: ["srv.js"], env: { SECRET_TOKEN: secret } } },
    });
    const ackedAgain = await kernel.rpc.dispatch("plugin.claude_plugins.bindings.set", {
      instanceId: "cp012-local", key: "high-plugin@cp012-market", scope: "instance", enabled: true, acknowledgeRisk: true,
    }) as { plugin: { riskAcknowledgedAt?: string } };
    expect(ackedAgain.plugin.riskAcknowledgedAt).toBeDefined();
    const sameRisk = await kernel.rpc.dispatch("plugin.claude_plugins.update", {
      instanceId: "cp012-local", key: "high-plugin@cp012-market", dir: highV3,
    }) as { plugin: { version: string; riskAcknowledgedAt?: string; bindings: { instanceEnabled: boolean } }; riskEscalated: boolean };
    expect(sameRisk.riskEscalated).toBe(false);
    expect(sameRisk.plugin.version).toBe("3.0.0");
    expect(sameRisk.plugin.bindings.instanceEnabled).toBe(true);
    expect(sameRisk.plugin.riskAcknowledgedAt).toBeDefined();

    const uninstalled = await kernel.rpc.dispatch("plugin.claude_plugins.uninstall", {
      instanceId: "cp012-local", key: "safe-plugin@cp012-market", purgeData: true,
    }) as { key: string; uninstalled: boolean; purgedData: boolean };
    expect(uninstalled).toEqual({ key: "safe-plugin@cp012-market", uninstalled: true, purgedData: true });
    const installedAfter = await kernel.rpc.listManifest();
    expect(installedAfter.length).toBeGreaterThan(0);

    // marketplace sync (local manifest change) and remove.
    const marketManifestPath = join(marketDir, ".claude-plugin", "marketplace.json");
    const manifest = JSON.parse(readFileSync(marketManifestPath, "utf8")) as { plugins: Array<Record<string, unknown>> };
    manifest.plugins.push({ name: "late-plugin", source: "./late-plugin", version: "1.0.0" });
    writeFile(marketManifestPath, JSON.stringify(manifest));
    createPlugin(join(marketDir, "plugins", "late-plugin"), "late-plugin");
    const synced = await kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.sync", {
      instanceId: "cp012-local", id: "cp012-market",
    }) as { marketplace: { plugins: Array<{ name: string }> } };
    expect(synced.marketplace.plugins.map((entry) => entry.name)).toContain("late-plugin");
    const removed = await kernel.rpc.dispatch("plugin.claude_plugins.marketplaces.remove", {
      instanceId: "cp012-local", id: "cp012-market",
    }) as { ok: boolean; id: string; marketplace: { id: string } };
    expect(removed.ok).toBe(true);
    expect(removed.id).toBe("cp012-market");
    expect(removed.marketplace.id).toBe("cp012-market");

    const revisions = events.filter((event) => event.type === "plugin.changed" && event.pluginId === CLAUDE_PLUGINS_PLUGIN_ID)
      .map((event) => event.revision ?? 0);
    expect(revisions.length).toBeGreaterThanOrEqual(5);
    expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    expect(JSON.stringify(events)).not.toContain(secret);
    expect(existsSync(join(stateDir, "claude-plugins", "installed.json"))).toBe(true);
  });

  test("local_claude.scan is read-only and annotates existing install dirs with riskLevel/hasMod/hasPane without leaking settings secrets", async () => {
    const { kernel, root, stateDir, homeDir } = await boot();
    const claudeDir = join(homeDir, ".claude");
    const pluginRoot = join(root, "local-plugins");
    const safeDir = join(pluginRoot, "safe-local");
    const paneDir = join(pluginRoot, "pane-local");
    createPlugin(safeDir, "safe-local");
    createPlugin(paneDir, "pane-local", {
      mod: "export const x = new Pane();",
      mcp: { local: { command: "node", args: ["srv.js"], env: { MCP_SECRET: "mcp-secret-value-should-not-leak" } } },
    });
    writeFile(join(claudeDir, "plugins", "installed_plugins.json"), JSON.stringify({
      version: 2,
      plugins: {
        "safe-local@local": [{ scope: "user", installPath: safeDir, version: "1.0.0" }],
        "pane-local@local": [{ scope: "user", installPath: paneDir, version: "1.0.0" }],
        "missing@local": [{ scope: "user", installPath: join(pluginRoot, "missing"), version: "1.0.0" }],
      },
    }));
    writeFile(join(claudeDir, "settings.json"), JSON.stringify({
      enabledPlugins: { "safe-local@local": true, "pane-local@local": true },
      extraKnownMarketplaces: { market: { source: { source: "github", repo: "acme/market" } } },
      unrelatedSecret: "settings-secret-value-should-not-leak",
    }));
    const beforeFiles = [
      readFileSync(join(claudeDir, "settings.json"), "utf8"),
      readFileSync(join(claudeDir, "plugins", "installed_plugins.json"), "utf8"),
    ];
    expect(existsSync(join(stateDir, "claude-plugins"))).toBe(false);

    const scanned = await kernel.rpc.dispatch("plugin.claude_plugins.local_claude.scan", { instanceId: "cp012-local" }) as {
      claudeConfigDir: string;
      plugins: Array<{ key: string; riskLevel?: string; hasMod?: boolean; hasPane?: boolean }>;
      extraKnownMarketplaces: Record<string, unknown>;
      warnings: string[];
    };
    expect(scanned.claudeConfigDir).toBe(claudeDir);
    const byKey = new Map(scanned.plugins.map((plugin) => [plugin.key, plugin]));
    expect(byKey.get("safe-local@local")).toMatchObject({ riskLevel: "low", hasMod: false, hasPane: false });
    expect(byKey.get("pane-local@local")).toMatchObject({ riskLevel: "high", hasMod: true, hasPane: true });
    expect(byKey.get("missing@local")?.riskLevel).toBeUndefined();
    expect(scanned.extraKnownMarketplaces).toEqual({ market: { source: { source: "github", repo: "acme/market" } } });
    expect(JSON.stringify(scanned)).not.toContain("settings-secret-value-should-not-leak");
    expect(JSON.stringify(scanned)).not.toContain("mcp-secret-value-should-not-leak");
    expect(existsSync(join(stateDir, "claude-plugins"))).toBe(false);
    expect(readFileSync(join(claudeDir, "settings.json"), "utf8")).toBe(beforeFiles[0]);
    expect(readFileSync(join(claudeDir, "plugins", "installed_plugins.json"), "utf8")).toBe(beforeFiles[1]);
  });
});
