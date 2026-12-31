import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  ClaudePluginStore,
  OFFICIAL_MARKETPLACE,
  PRESET_MARKETPLACES,
  type ClaudePluginRunCommand,
} from "../../../src/claude-plugins/store.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function createPlugin(dir: string, name: string, options: {
  version?: string;
  skill?: string;
  hooks?: Array<{ event: string; command: string; matcher?: string }>;
  lsp?: boolean;
  mcp?: boolean;
  mod?: string;
} = {}): void {
  writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({
    name,
    version: options.version ?? "1.0.0",
    description: `${name} description`,
  }));
  writeFile(join(dir, "skills", options.skill ?? "demo", "SKILL.md"), `---\nname: ${options.skill ?? "demo"}\n---\n# Skill\n`);
  if (options.hooks) {
    const grouped: Record<string, Array<Record<string, unknown>>> = {};
    for (const hook of options.hooks) {
      grouped[hook.event] ??= [];
      grouped[hook.event]!.push({
        ...(hook.matcher ? { matcher: hook.matcher } : {}),
        hooks: [{ type: "command", command: hook.command }],
      });
    }
    writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: grouped }));
  }
  if (options.lsp) {
    writeFile(join(dir, ".lsp.json"), JSON.stringify({ lspServers: { ts: { command: "ts-ls", args: ["--stdio"] } } }));
  }
  if (options.mcp) {
    writeFile(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { local: { command: "node", args: ["srv.js"], env: { SECRET: "plain-secret" } } },
    }));
  }
  if (options.mod) {
    writeFile(join(dir, "mod", "index.js"), options.mod);
  }
}

function createLocalMarketplace(root: string, name: string, plugins: Array<{
  name: string;
  dir: string;
  source?: unknown;
  description?: string;
  version?: string;
  tags?: string[];
}>): string {
  const marketDir = join(root, name);
  writeFile(join(marketDir, ".claude-plugin", "marketplace.json"), JSON.stringify({
    name,
    owner: { name: "Test Owner" },
    metadata: { pluginRoot: "plugins" },
    plugins: plugins.map((entry) => ({
      name: entry.name,
      source: entry.source ?? `./${entry.name}`,
      ...(entry.description ? { description: entry.description } : {}),
      ...(entry.version ? { version: entry.version } : {}),
      ...(entry.tags ? { tags: entry.tags } : {}),
    })),
  }));
  for (const entry of plugins) {
    createPlugin(join(marketDir, "plugins", entry.dir), entry.name, { version: entry.version });
  }
  return marketDir;
}

function makeStore(root: string, runCommand?: ClaudePluginRunCommand): ClaudePluginStore {
  let tick = 0;
  return new ClaudePluginStore({
    homeDir: root,
    ...(runCommand ? { runCommand } : {}),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
}

function sentinelPaths(store: ClaudePluginStore, key: string): { data: string; state: string } {
  return {
    data: join(store.dataDir, key, "keep.txt"),
    state: join(store.storeDir, key, "state.json"),
  };
}

test("store uses <xacpxHome>/claude-plugins layout and starts empty", async () => {
  const root = tempDir("xacpx-cp-store-layout-");
  try {
    const store = makeStore(root);
    expect(store.rootDir).toBe(join(root, ".xacpx", "claude-plugins"));
    expect(store.marketplacesRegistryPath).toBe(join(store.rootDir, "marketplaces.json"));
    expect(store.installedRegistryPath).toBe(join(store.rootDir, "installed.json"));
    expect(store.marketplacesDir).toBe(join(store.rootDir, "marketplaces"));
    expect(store.cacheDir).toBe(join(store.rootDir, "cache"));
    expect(store.dataDir).toBe(join(store.rootDir, "data"));
    expect(store.storeDir).toBe(join(store.rootDir, "store"));
    expect(await store.listMarketplaces()).toEqual([]);
    expect(await store.listInstalled()).toEqual([]);
    expect(await store.catalog()).toEqual([]);

    const explicit = new ClaudePluginStore({ xacpxHome: join(root, "custom-home") });
    expect(explicit.rootDir).toBe(join(root, "custom-home", "claude-plugins"));
    await explicit.addMarketplace({ source: { source: "local", path: createLocalMarketplace(root, "market", []) } });
    for (const dir of [explicit.rootDir, explicit.marketplacesDir, explicit.cacheDir, explicit.dataDir, explicit.storeDir]) {
      expect(existsSync(dir)).toBe(true);
    }
    expect(existsSync(explicit.marketplacesRegistryPath)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("addMarketplace lists local manifests, is offline by default and syncs remote clones with hardened git args", async () => {
  const root = tempDir("xacpx-cp-store-market-");
  const calls: Array<{ command: string; args: string[]; cwd: string }> = [];
  const runCommand: ClaudePluginRunCommand = async (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
    if (command === "git" && args[0] === "clone") {
      const destination = args[args.length - 1]!;
      writeFile(join(destination, ".claude-plugin", "marketplace.json"), JSON.stringify({
        name: "remote-market",
        plugins: [{ name: "remote-plugin", source: "./plugins/remote-plugin", version: "3.0.0" }],
      }));
      createPlugin(join(destination, "plugins", "remote-plugin"), "remote-plugin", { version: "3.0.0" });
    }
    return { stdout: "" };
  };
  try {
    const store = makeStore(root, runCommand);
    const localPath = createLocalMarketplace(root, "local-market", [
      { name: "alpha", dir: "alpha", description: "Alpha plugin", tags: ["tools"], version: "1.2.0" },
    ]);
    const local = await store.addMarketplace({ source: { source: "local", path: localPath } });
    expect(local).toMatchObject({
      id: "local-market",
      name: "local-market",
      rootPath: localPath,
      owner: { name: "Test Owner" },
      plugins: [{ name: "alpha", source: { source: "relative-path", path: "alpha" }, version: "1.2.0", tags: ["tools"] }],
    });
    expect(local.lastSyncedAt).toBeDefined();

    const remote = await store.addMarketplace({
      source: { source: "github", repo: "acme/remote-market", ref: "main", sha: "deadbeef" },
      name: "remote-market",
    });
    expect(remote.plugins).toEqual([]);
    expect(remote.rootPath).toBeUndefined();
    expect(calls).toHaveLength(0);

    const preset = await store.addMarketplace({ preset: "official", source: OFFICIAL_MARKETPLACE.source });
    expect(preset.official).toBe(true);
    expect(preset.id).toBe("claude-plugins-official");
    expect(PRESET_MARKETPLACES).toHaveLength(1);
    expect(calls).toHaveLength(0);

    const synced = await store.syncMarketplace("remote-market");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.command).toBe("git");
    expect(calls[0]!.args).toEqual(expect.arrayContaining([
      "clone", "--depth", "1", "--no-recurse-submodules", "-c", "core.hooksPath=/dev/null",
      "-c", "protocol.file.allow=never", "--branch", "main", "--", "https://github.com/acme/remote-market.git",
    ]));
    expect(calls[1]!.args.slice(0, 4)).toEqual(["-C", join(store.marketplacesDir, "remote-market"), "checkout", "--detach"]);
    expect(calls[1]!.args[4]).toBe("deadbeef");
    expect(synced.rootPath).toBe(join(store.marketplacesDir, "remote-market"));
    expect(synced.commit).toBe("deadbeef");
    expect(synced.plugins[0]?.name).toBe("remote-plugin");
    expect(synced.lastSyncedAt).toBeDefined();

    const listed = await store.listMarketplaces();
    expect(listed.map((item) => item.id)).toEqual(["claude-plugins-official", "local-market", "remote-market"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("addMarketplace rejects duplicate ids without writing duplicates", async () => {
  const root = tempDir("xacpx-cp-store-market-dup-");
  try {
    const store = makeStore(root);
    const localPath = createLocalMarketplace(root, "local-market", []);
    await store.addMarketplace({ source: { source: "local", path: localPath } });
    await expect(store.addMarketplace({ source: { source: "local", path: localPath } }))
      .rejects.toMatchObject({ code: "marketplace-conflict" });
    expect(await store.listMarketplaces()).toHaveLength(1);
    await expect(store.removeMarketplace("missing")).rejects.toMatchObject({ code: "marketplace-not-found" });
    await store.removeMarketplace("local-market");
    expect(await store.listMarketplaces()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catalog merges marketplace entries with installed state and filters by search/component/marketplace", async () => {
  const root = tempDir("xacpx-cp-store-catalog-");
  try {
    const store = makeStore(root);
    const marketPath = join(root, "catalog-market");
    writeFile(join(marketPath, ".claude-plugin", "marketplace.json"), JSON.stringify({
      name: "catalog-market",
      plugins: [
        { name: "skills-only", source: "./skills-only", description: "Skill pack", tags: ["writing"], version: "1.0.0" },
        { name: "lsp-pack", source: "./lsp-pack", description: "Language support", tags: ["dev"] },
      ],
    }));
    createPlugin(join(marketPath, "skills-only"), "skills-only");
    createPlugin(join(marketPath, "lsp-pack"), "lsp-pack", { lsp: true });
    await store.addMarketplace({ source: { source: "local", path: marketPath } });

    const all = await store.catalog();
    expect(all.map((entry) => entry.key)).toEqual(["lsp-pack@catalog-market", "skills-only@catalog-market"]);
    expect(all[0]).toMatchObject({
      installed: false,
      riskLevel: "medium",
      components: { skills: ["demo"], commands: [], agents: [], hooks: false, mod: false, mcpServers: [], lspServers: ["ts"] },
    });
    expect(all[1]).toMatchObject({
      installed: false,
      riskLevel: "low",
      components: { skills: ["demo"], lspServers: [] },
    });
    expect((await store.catalog({ component: "lsp" })).map((entry) => entry.key)).toEqual(["lsp-pack@catalog-market"]);
    expect((await store.catalog({ components: ["skills"] })).map((entry) => entry.key)).toEqual(["lsp-pack@catalog-market", "skills-only@catalog-market"]);
    expect((await store.catalog({ component: "mcp" }))).toEqual([]);
    expect((await store.catalog({ search: "WRITING" })).map((entry) => entry.key)).toEqual(["skills-only@catalog-market"]);
    expect((await store.catalog({ search: "language" })).map((entry) => entry.key)).toEqual(["lsp-pack@catalog-market"]);
    expect(await store.catalog({ marketplaceId: "other" })).toEqual([]);
    expect(await store.catalog({ installed: false })).toHaveLength(2);
    expect(await store.catalog({ installed: true })).toEqual([]);

    const installed = await store.installFromLocalDir(join(marketPath, "skills-only"), { instanceEnabled: true });
    expect(installed.key).toBe("skills-only@local");
    const afterInstall = await store.catalog();
    expect(afterInstall.find((entry) => entry.key === "skills-only@catalog-market")?.installed).toBe(false);
    expect((await store.catalog({ installed: true })).map((entry) => entry.key)).toEqual(["skills-only@local"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inspectPluginDir and local install enforce high-risk acknowledgement and default bindings", async () => {
  const root = tempDir("xacpx-cp-store-local-");
  try {
    const store = makeStore(root);
    const highDir = join(root, "high-local");
    createPlugin(highDir, "high-local", {
      hooks: [{ event: "PreToolUse", command: "echo pre", matcher: "Bash" }],
      mcp: true,
    });
    const inspected = await store.inspectPluginDir(highDir);
    expect(inspected).toMatchObject({
      manifest: { defaulted: false, manifest: { name: "high-local", version: "1.0.0" } },
      riskLevel: "high",
      audit: { riskLevel: "high" },
    });
    expect(inspected.contentSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(inspected.audit)).not.toContain("plain-secret");

    const installed = await store.installFromLocalDir({ dir: highDir });
    expect(installed).toMatchObject({
      key: "high-local@local",
      name: "high-local",
      marketplaceId: "local",
      version: "1.0.0",
      sourceKind: "local",
      contentSha256: inspected.contentSha256,
      bindings: { instanceEnabled: false, workspaces: {}, bots: {} },
      audit: { riskLevel: "high" },
    });
    expect(installed.riskAcknowledgedAt).toBeUndefined();
    expect(installed.installPath.startsWith(store.cacheDir)).toBe(true);
    expect(existsSync(join(store.dataDir, "high-local@local"))).toBe(true);
    expect(existsSync(join(store.storeDir, "high-local@local"))).toBe(true);

    await expect(store.installFromLocalDir(highDir)).rejects.toMatchObject({ code: "plugin-already-installed" });
    await expect(store.setBinding("high-local@local", { scope: "instance", enabled: true }))
      .rejects.toMatchObject({ code: "risk-acknowledgement-required" });
    const bound = await store.setBinding("high-local@local", {
      scope: "workspace", workspaceId: "w1", enabled: true, acknowledgeRisk: true,
    });
    expect(bound.bindings.workspaces).toEqual({ w1: true });
    expect(bound.riskAcknowledgedAt).toBe("2026-01-01T00:00:01.000Z");
    const instance = await store.setBinding("high-local@local", { scope: "instance", enabled: true });
    expect(instance.bindings.instanceEnabled).toBe(true);

    await expect(store.installFromLocalDir({
      dir: highDir, name: "high-local", marketplaceId: "other", enable: true, acknowledgeRisk: false,
    })).rejects.toMatchObject({ code: "risk-acknowledgement-required" });
    expect(await store.getInstalledPlugin("high-local@other")).toBeUndefined();

    const otherDir = join(root, "high-enabled");
    createPlugin(otherDir, "high-enabled", { hooks: [{ event: "Stop", command: "echo stop" }] });
    const enabled = await store.installFromLocalDir(otherDir, { instanceEnabled: true, acknowledgeRisk: true });
    expect(enabled.bindings.instanceEnabled).toBe(true);
    expect(enabled.riskAcknowledgedAt).toBeDefined();

    const lowDir = join(root, "low-local");
    createPlugin(lowDir, "low-local");
    const low = await store.installFromLocalDir(lowDir, { enable: true });
    expect(low.bindings.instanceEnabled).toBe(true);
    expect(low.riskAcknowledgedAt).toBeUndefined();
    expect(low.audit.riskLevel).toBe("low");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updatePlugin preserves data/store and bindings when risk is unchanged", async () => {
  const root = tempDir("xacpx-cp-store-update-");
  try {
    const store = makeStore(root);
    const v1 = join(root, "v1");
    createPlugin(v1, "updatable", { version: "1.0.0", hooks: [{ event: "PreToolUse", command: "echo one" }] });
    const first = await store.installFromLocalDir(v1, { enable: true, acknowledgeRisk: true });
    expect(first.riskAcknowledgedAt).toBe("2026-01-01T00:00:00.000Z");
    await store.setBinding("updatable@local", { scope: "workspace", workspaceId: "w1", enabled: true });
    const paths = sentinelPaths(store, "updatable@local");
    writeFile(paths.data, "keep-data");
    writeFile(paths.state, "keep-state");

    const v2 = join(root, "v2");
    createPlugin(v2, "updatable", { version: "2.0.0", skill: "changed", hooks: [{ event: "PreToolUse", command: "echo one" }] });
    const updated = await store.updatePlugin("updatable@local", { dir: v2 });
    expect(updated).toMatchObject({
      key: "updatable@local",
      version: "2.0.0",
      bindings: { instanceEnabled: true, workspaces: { w1: true }, bots: {} },
      riskAcknowledgedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(updated.contentSha256).not.toBe(first.contentSha256);
    expect(updated.installPath).not.toBe(first.installPath);
    expect(existsSync(first.installPath)).toBe(false);
    expect(existsSync(updated.installPath)).toBe(true);
    expect(readFileSync(paths.data, "utf8")).toBe("keep-data");
    expect(readFileSync(paths.state, "utf8")).toBe("keep-state");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("updatePlugin clears risk acknowledgement and pauses bindings on escalation or new high-risk items", async () => {
  const root = tempDir("xacpx-cp-store-escalate-");
  try {
    const store = makeStore(root);
    const highV1 = join(root, "high-v1");
    createPlugin(highV1, "risky", { version: "1.0.0", hooks: [{ event: "PreToolUse", command: "echo one" }] });
    const first = await store.installFromLocalDir(highV1, { enable: true, acknowledgeRisk: true });
    await store.setBinding("risky@local", { scope: "workspace", workspaceId: "w1", enabled: true });
    await store.setBinding("risky@local", { scope: "bot", botId: "b1", enabled: true });
    expect(first.bindings.instanceEnabled).toBe(true);
    const paths = sentinelPaths(store, "risky@local");
    writeFile(paths.data, "d");
    writeFile(paths.state, "s");

    const highV2 = join(root, "high-v2");
    createPlugin(highV2, "risky", {
      version: "2.0.0",
      hooks: [{ event: "PreToolUse", command: "echo one" }, { event: "Stop", command: "echo two" }],
    });
    const escalated = await store.updatePlugin("risky@local", { dir: highV2 });
    expect(escalated.audit.riskLevel).toBe("high");
    expect(escalated.riskAcknowledgedAt).toBeUndefined();
    expect(escalated.bindings).toMatchObject({
      instanceEnabled: false,
      workspaces: { w1: false },
      bots: { b1: false },
    });
    expect(readFileSync(paths.data, "utf8")).toBe("d");
    expect(readFileSync(paths.state, "utf8")).toBe("s");
    const effective = await store.resolveEffective({ workspaceId: "w1", botId: "b1" });
    expect(effective.plugins).toEqual([]);
    expect(effective.skippedReasons).toEqual([]);

    await expect(store.setBinding("risky@local", { scope: "workspace", workspaceId: "w1", enabled: true }))
      .rejects.toMatchObject({ code: "risk-acknowledgement-required" });
    await store.setBinding("risky@local", { scope: "workspace", workspaceId: "w1", enabled: true, acknowledgeRisk: true });
    const highV3 = join(root, "high-v3");
    createPlugin(highV3, "risky", {
      version: "3.0.0",
      hooks: [{ event: "PreToolUse", command: "echo one" }, { event: "Stop", command: "echo two" }],
      mcp: true,
    });
    const mcpEscalated = await store.updatePlugin("risky@local", { dir: highV3 });
    expect(mcpEscalated.riskAcknowledgedAt).toBeUndefined();
    expect(mcpEscalated.bindings.workspaces).toEqual({ w1: false });

    const lowV1 = join(root, "low-v1");
    createPlugin(lowV1, "graded", { version: "1.0.0" });
    const low = await store.installFromLocalDir(lowV1, { enable: true, acknowledgeRisk: true });
    expect(low.riskAcknowledgedAt).toBeDefined();
    const medV2 = join(root, "med-v2");
    createPlugin(medV2, "graded", { version: "2.0.0", lsp: true });
    const medium = await store.updatePlugin("graded@local", { dir: medV2 });
    expect(medium.audit.riskLevel).toBe("medium");
    expect(medium.riskAcknowledgedAt).toBeUndefined();
    expect(medium.bindings.instanceEnabled).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("uninstallPlugin removes installation and cache but only purges data/store on request", async () => {
  const root = tempDir("xacpx-cp-store-uninstall-");
  try {
    const store = makeStore(root);
    const dir = join(root, "uninstall-me");
    createPlugin(dir, "uninstall-me");
    const installed = await store.installFromLocalDir(dir, { enable: true });
    const paths = sentinelPaths(store, "uninstall-me@local");
    writeFile(paths.data, "data");
    writeFile(paths.state, "state");

    const result = await store.uninstallPlugin("uninstall-me@local");
    expect(result).toEqual({ key: "uninstall-me@local", uninstalled: true, purgedData: false });
    expect(await store.getInstalledPlugin("uninstall-me@local")).toBeUndefined();
    expect(existsSync(installed.installPath)).toBe(false);
    expect(readFileSync(paths.data, "utf8")).toBe("data");
    expect(readFileSync(paths.state, "utf8")).toBe("state");

    const reinstalled = await store.installFromLocalDir(dir);
    writeFile(paths.data, "data2");
    writeFile(paths.state, "state2");
    const purged = await store.uninstallPlugin("uninstall-me@local", { purgeData: true });
    expect(purged.purgedData).toBe(true);
    expect(existsSync(reinstalled.installPath)).toBe(false);
    expect(existsSync(join(store.dataDir, "uninstall-me@local"))).toBe(false);
    expect(existsSync(join(store.storeDir, "uninstall-me@local"))).toBe(false);
    await expect(store.uninstallPlugin("uninstall-me@local")).rejects.toMatchObject({ code: "plugin-not-installed" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("installFromMarketplace installs relative, local and npm entries with source metadata", async () => {
  const root = tempDir("xacpx-cp-store-market-install-");
  const calls: Array<{ command: string; args: string[] }> = [];
  const runCommand: ClaudePluginRunCommand = async (command, args) => {
    calls.push({ command, args });
    if (command === "npm" && args[0] === "install") {
      const prefixIndex = args.indexOf("--prefix");
      const prefix = args[prefixIndex + 1]!;
      createPlugin(join(prefix, "node_modules", "@acme", "npm-plugin"), "npm-plugin", { version: "4.0.0" });
    }
    return { stdout: "" };
  };
  try {
    const store = makeStore(root, runCommand);
    const market = join(root, "multi-market");
    writeFile(join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({
      name: "multi-market",
      metadata: { pluginRoot: "plugins" },
      plugins: [
        { name: "relative-one", source: "./relative-one", version: "1.0.0" },
        { name: "local-one", source: { source: "local", path: "./local-one" }, version: "1.1.0" },
        { name: "npm-plugin", source: { source: "npm", package: "@acme/npm-plugin", version: "4.0.0" } },
      ],
    }));
    createPlugin(join(market, "plugins", "relative-one"), "relative-one", { version: "1.0.0" });
    createPlugin(join(market, "plugins", "local-one"), "local-one", { version: "1.1.0" });
    await store.addMarketplace({ source: { source: "local", path: market } });

    const relativeInstalled = await store.installFromMarketplace("multi-market", "relative-one", { enable: true });
    expect(relativeInstalled).toMatchObject({
      key: "relative-one@multi-market",
      marketplaceId: "multi-market",
      sourceKind: "relative-path",
      version: "1.0.0",
      bindings: { instanceEnabled: true },
    });
    const localInstalled = await store.installFromMarketplace({ marketplaceId: "multi-market", pluginName: "local-one" });
    expect(localInstalled).toMatchObject({
      key: "local-one@multi-market",
      sourceKind: "local",
      version: "1.1.0",
      bindings: { instanceEnabled: false },
    });
    const npmInstalled = await store.installFromMarketplace("multi-market", "npm-plugin");
    expect(npmInstalled).toMatchObject({
      key: "npm-plugin@multi-market",
      sourceKind: "npm",
      version: "4.0.0",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.command).toBe("npm");
    expect(calls[0]!.args).toEqual(expect.arrayContaining([
      "install", "--ignore-scripts", "--no-audit", "--no-fund", "@acme/npm-plugin@4.0.0",
    ]));
    expect(calls[0]!.args).not.toContain("--shell");

    await expect(store.installFromMarketplace("missing", "x")).rejects.toMatchObject({ code: "marketplace-not-found" });
    await expect(store.installFromMarketplace("multi-market", "missing")).rejects.toMatchObject({ code: "plugin-not-found" });
    await expect(store.installFromMarketplace("multi-market", "relative-one"))
      .rejects.toMatchObject({ code: "plugin-already-installed" });
    expect(await store.catalog({ component: "skills" })).toHaveLength(3);
    expect(await store.catalog({ installed: true })).toHaveLength(3);
    expect(await store.catalog({ search: "relative" })).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("remote plugin sources clone safely and updatePlugin resolves marketplace sources", async () => {
  const root = tempDir("xacpx-cp-store-remote-plugin-");
  const calls: Array<{ command: string; args: string[] }> = [];
  const runCommand: ClaudePluginRunCommand = async (command, args) => {
    calls.push({ command, args });
    if (command === "git" && args[0] === "clone") {
      const destination = args[args.length - 1]!;
      const gitSubdirIndex = args.indexOf("https://example.test/sub.git");
      if (gitSubdirIndex >= 0) {
        createPlugin(join(destination, "packages", "sub-plugin"), "sub-plugin", { version: "1.0.0" });
      } else {
        writeFile(join(destination, ".claude-plugin", "marketplace.json"), JSON.stringify({
          name: "git-market",
          plugins: [{ name: "sub-plugin", source: { source: "git-subdir", url: "https://example.test/sub.git", path: "packages/sub-plugin", ref: "v1" } }],
        }));
      }
    }
    return { stdout: "" };
  };
  try {
    const store = makeStore(root, runCommand);
    await store.addMarketplace({
      source: { source: "github", repo: "acme/git-market" },
      manifest: {
        name: "git-market",
        plugins: [{ name: "sub-plugin", source: { source: "git-subdir", url: "https://example.test/sub.git", path: "packages/sub-plugin", ref: "v1" } }],
      },
    });
    const installed = await store.installFromMarketplace("git-market", "sub-plugin", { enable: true });
    expect(installed).toMatchObject({
      key: "sub-plugin@git-market",
      sourceKind: "git-subdir",
      version: "1.0.0",
      bindings: { instanceEnabled: true },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(expect.arrayContaining([
      "clone", "--depth", "1", "--no-recurse-submodules", "-c", "core.hooksPath=/dev/null",
      "-c", "protocol.file.allow=never", "--branch", "v1", "--", "https://example.test/sub.git",
    ]));

    const updated = await store.updatePlugin("sub-plugin@git-market");
    expect(updated.key).toBe("sub-plugin@git-market");
    expect(calls).toHaveLength(2);

    await store.uninstallPlugin("sub-plugin@git-market");
    await expect(store.updatePlugin("sub-plugin@git-market", { dir: join(root, "nowhere") }))
      .rejects.toMatchObject({ code: "plugin-not-installed" });

    createPlugin(join(root, "not-in-market"), "other-plugin");
    await expect(store.updatePlugin("sub-plugin@git-market", { dir: join(root, "not-in-market") }))
      .rejects.toMatchObject({ code: "plugin-not-installed" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("registry writes are serialized by proper-lockfile and corrupt registries fail loudly", async () => {
  const root = tempDir("xacpx-cp-store-lock-");
  try {
    const store = makeStore(root);
    const dir = join(root, "concurrent");
    createPlugin(dir, "concurrent");
    await store.installFromLocalDir(dir);
    const results = await Promise.all([
      store.setBinding("concurrent@local", { scope: "workspace", workspaceId: "w1", enabled: true }),
      store.setBinding("concurrent@local", { scope: "workspace", workspaceId: "w2", enabled: true }),
      store.setBinding("concurrent@local", { scope: "bot", botId: "b1", enabled: true }),
      store.setBinding("concurrent@local", { scope: "instance", enabled: true }),
    ]);
    expect(results).toHaveLength(4);
    const final = await store.getInstalledPlugin("concurrent@local");
    expect(final?.bindings).toMatchObject({
      instanceEnabled: true,
      workspaces: { w1: true, w2: true },
      bots: { b1: true },
    });
    const raw = readFileSync(store.installedRegistryPath, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw).not.toContain("\r\n");
    expect(existsSync(`${store.installedRegistryPath}.lock`)).toBe(false);

    writeFile(store.marketplacesRegistryPath, "{broken");
    await expect(store.listMarketplaces()).rejects.toMatchObject({ code: "invalid-registry" });
    writeFile(store.marketplacesRegistryPath, JSON.stringify({ schemaVersion: 2, marketplaces: {} }));
    await expect(store.listMarketplaces()).rejects.toMatchObject({ code: "invalid-registry" });
    writeFile(store.installedRegistryPath, JSON.stringify({ schemaVersion: 1, plugins: [] }));
    await expect(store.listInstalled()).rejects.toMatchObject({ code: "invalid-registry" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("setBinding validates scope and targets and unknown plugins/updates report typed errors", async () => {
  const root = tempDir("xacpx-cp-store-binding-");
  try {
    const store = makeStore(root);
    const dir = join(root, "bindable");
    createPlugin(dir, "bindable");
    await store.installFromLocalDir(dir);
    await expect(store.setBinding("missing@local", { scope: "instance", enabled: true }))
      .rejects.toMatchObject({ code: "plugin-not-installed" });
    await expect(store.setBinding("bindable@local", { scope: "workspace", enabled: true }))
      .rejects.toMatchObject({ code: "invalid-binding-scope" });
    await expect(store.setBinding("bindable@local", { scope: "bot", enabled: true }))
      .rejects.toMatchObject({ code: "invalid-binding-scope" });
    const enabled = await store.setBinding("bindable@local", { scope: "bot", botId: "b1", enabled: true });
    expect(enabled.bindings.bots).toEqual({ b1: true });
    const disabled = await store.setBinding("bindable@local", { scope: "bot", botId: "b1", enabled: false });
    expect(disabled.bindings.bots).toEqual({ b1: false });

    await expect(store.updatePlugin("bindable@local", { dir: join(root, "missing-dir") }))
      .rejects.toMatchObject({ code: "invalid-plugin-dir" });
    const renamed = join(root, "renamed");
    createPlugin(renamed, "different-name");
    await expect(store.updatePlugin("bindable@local", { dir: renamed }))
      .rejects.toMatchObject({ code: "plugin-name-mismatch" });
    const unchanged = await store.getInstalledPlugin("bindable@local");
    expect(unchanged?.version).toBe("1.0.0");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
