import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { handleClaudePluginCli, type ClaudePluginCliDeps } from "../../../src/claude-plugins/cli.js";
import { ClaudePluginStore } from "../../../src/claude-plugins/store.js";
import { runCli } from "../../../src/cli.js";
import { setLocale } from "../../../src/i18n/index.js";

let roots: string[] = [];
beforeEach(() => {
  setLocale("en");
});
afterEach(() => {
  setLocale("en");
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { /* retry */ }
    }
  }
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function createPlugin(dir: string, name: string, options: {
  version?: string;
  lsp?: boolean;
  hooks?: string[];
  mcpSecret?: string;
  mod?: string;
} = {}): void {
  writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({
    name,
    version: options.version ?? "1.0.0",
    description: `${name} description`,
  }));
  writeFile(join(dir, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n# Demo\n");
  if (options.lsp) {
    writeFile(join(dir, ".lsp.json"), JSON.stringify({ lspServers: { lang: { command: "lang-ls" } } }));
  }
  if (options.hooks) {
    writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({
      hooks: { PreToolUse: options.hooks.map((command) => ({ hooks: [{ type: "command", command }] })) },
    }));
  }
  if (options.mcpSecret) {
    writeFile(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: { local: { command: "node", args: ["srv.js"], env: { TOKEN: options.mcpSecret } } },
    }));
  }
  if (options.mod) writeFile(join(dir, "mod", "index.js"), options.mod);
}

function createMarketplace(root: string, name: string, entries: Array<{ name: string; source?: unknown; version?: string }>): string {
  const dir = join(root, name);
  writeFile(join(dir, ".claude-plugin", "marketplace.json"), JSON.stringify({
    name,
    owner: { name: "CLI" },
    metadata: { pluginRoot: "plugins" },
    plugins: entries.map((entry) => ({ name: entry.name, source: entry.source ?? `./${entry.name}`, version: entry.version ?? "1.0.0" })),
  }));
  return dir;
}

function parseJson(lines: string[]): any {
  return JSON.parse(lines.join("\n"));
}

function harness(homeDir: string): { deps: ClaudePluginCliDeps; lines: string[]; store: ClaudePluginStore } {
  const lines: string[] = [];
  const store = new ClaudePluginStore({ homeDir, now: () => new Date("2026-02-01T00:00:00.000Z") });
  return {
    lines,
    store,
    deps: {
      store,
      homeDir,
      print: (line) => lines.push(line),
    },
  };
}

describe("xacpx claude-plugin CLI", () => {
  test("marketplace add/list/sync/remove and official preset work with --json and human output", async () => {
    const root = tempRoot("xacpx-cp012-cli-market-");
    const home = join(root, "home");
    const { deps, lines } = harness(home);
    const market = createMarketplace(root, "cli-market", [{ name: "safe", source: "./safe" }]);
    createPlugin(join(market, "plugins", "safe"), "safe");

    expect(await handleClaudePluginCli(["marketplace", "add", market, "--json"], deps)).toBe(0);
    const added = parseJson(lines.splice(0));
    expect(added).toMatchObject({ id: "cli-market", name: "cli-market" });
    expect(added.plugins.map((entry: { name: string }) => entry.name)).toEqual(["safe"]);

    expect(await handleClaudePluginCli(["marketplace", "list", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).map((entry: { id: string }) => entry.id)).toEqual(["cli-market"]);

    const manifestPath = join(market, ".claude-plugin", "marketplace.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { plugins: Array<Record<string, unknown>> };
    manifest.plugins.push({ name: "extra", source: "./extra", version: "1.0.0" });
    writeFile(manifestPath, JSON.stringify(manifest));
    createPlugin(join(market, "plugins", "extra"), "extra");
    expect(await handleClaudePluginCli(["marketplace", "sync", "cli-market", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).plugins.map((entry: { name: string }) => entry.name)).toEqual(["safe", "extra"]);

    expect(await handleClaudePluginCli(["marketplace", "add", "--preset", "official", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0))).toMatchObject({ id: "claude-plugins-official", official: true });

    expect(await handleClaudePluginCli(["marketplace", "remove", "cli-market", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).id).toBe("cli-market");

    expect(await handleClaudePluginCli(["marketplace", "list"], deps)).toBe(0);
    expect(lines.splice(0).join("\n")).toContain("claude-plugins-official");

    expect(await handleClaudePluginCli(["marketplace", "remove", "missing"], deps)).toBe(1);
    expect(lines.splice(0).join("\n")).toContain("marketplace-not-found");

    expect(await handleClaudePluginCli(["marketplace", "add"], deps)).toBeNull();
  });

  test("catalog/search/inspect/install/list/enable/disable/update/uninstall cover flags, scope, ack and purge", async () => {
    const root = tempRoot("xacpx-cp012-cli-flow-");
    const home = join(root, "home");
    const { deps, lines, store } = harness(home);
    const market = createMarketplace(root, "market", [
      { name: "safe", source: "./safe" },
      { name: "high", source: "./high" },
      { name: "pane", source: "./pane" },
    ]);
    const secret = "plain-secret-do-not-print";
    createPlugin(join(market, "plugins", "safe"), "safe");
    createPlugin(join(market, "plugins", "high"), "high", { hooks: ["echo hi"], mcpSecret: secret });
    createPlugin(join(market, "plugins", "pane"), "pane", { mod: "export const p = new Pane();" });
    expect(await handleClaudePluginCli(["marketplace", "add", market], deps)).toBe(0);
    lines.splice(0);

    expect(await handleClaudePluginCli(["catalog", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).map((entry: { key: string }) => entry.key)).toEqual([
      "high@market", "pane@market", "safe@market",
    ]);
    expect(await handleClaudePluginCli(["search", "safe", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).map((entry: { key: string }) => entry.key)).toEqual(["safe@market"]);
    expect(await handleClaudePluginCli(["catalog", "--component", "mcp", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).map((entry: { key: string }) => entry.key)).toEqual(["high@market"]);

    expect(await handleClaudePluginCli(["inspect", join(market, "plugins", "high"), "--json"], deps)).toBe(0);
    const inspectedLocal = parseJson(lines.splice(0));
    expect(inspectedLocal.riskLevel).toBe("high");
    expect(JSON.stringify(inspectedLocal)).not.toContain(secret);
    expect(await handleClaudePluginCli(["inspect", "safe", "--marketplace", "market", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).riskLevel).toBe("low");

    expect(await handleClaudePluginCli(["install", "high@market", "--enable"], deps)).toBe(1);
    expect(lines.splice(0).join("\n")).toMatch(/risk|acknowledge/i);

    expect(await handleClaudePluginCli([
      "install", "high@market", "--acknowledge-risk", "--scope", "workspace:w1", "--json",
    ], deps)).toBe(0);
    const installedHigh = parseJson(lines.splice(0));
    expect(installedHigh.key).toBe("high@market");
    expect(installedHigh.bindings.workspaces).toEqual({ w1: true });
    expect(installedHigh.riskAcknowledgedAt).toBeDefined();
    expect(JSON.stringify(installedHigh)).not.toContain(secret);

    expect(await handleClaudePluginCli(["inspect", "high@market", "--json"], deps)).toBe(0);
    const inspectedInstalled = parseJson(lines.splice(0));
    expect(inspectedInstalled.riskLevel).toBe("high");
    expect(inspectedInstalled.key).toBe("high@market");

    expect(await handleClaudePluginCli(["install", join(market, "plugins", "safe"), "--enable", "--json"], deps)).toBe(0);
    const installedSafe = parseJson(lines.splice(0));
    expect(installedSafe.key).toBe("safe@local");
    expect(installedSafe.bindings.instanceEnabled).toBe(true);

    expect(await handleClaudePluginCli(["install", "pane", "--marketplace", "market", "--acknowledge-risk", "--enable", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).audit.mod.hasPane).toBe(true);

    expect(await handleClaudePluginCli(["list", "--json"], deps)).toBe(0);
    const list = parseJson(lines.splice(0));
    expect(list.map((plugin: { key: string }) => plugin.key).sort()).toEqual(["high@market", "pane@market", "safe@local"]);

    expect(await handleClaudePluginCli(["enable", "safe@local", "--scope", "bot:b1", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).bindings.bots).toEqual({ b1: true });
    expect(await handleClaudePluginCli(["disable", "safe@local", "--scope", "bot:b1", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0)).bindings.bots).toEqual({ b1: false });
    expect(await handleClaudePluginCli(["disable", "safe@local", "--scope", "nonsense"], deps)).toBe(1);
    expect(lines.splice(0).join("\n")).toContain("invalid-binding-scope");
    expect(await handleClaudePluginCli(["enable", "missing@local"], deps)).toBe(1);
    expect(lines.splice(0).join("\n")).toContain("plugin-not-installed");

    const safeV2 = join(root, "safe-v2");
    createPlugin(safeV2, "safe", { version: "2.0.0", lsp: true });
    expect(await handleClaudePluginCli(["update", "safe@local", "--dir", safeV2, "--json"], deps)).toBe(0);
    const updated = parseJson(lines.splice(0));
    expect(updated.riskEscalated).toBe(true);
    expect(updated.plugin.version).toBe("2.0.0");
    expect(updated.plugin.bindings.instanceEnabled).toBe(false);
    expect(updated.plugin.riskAcknowledgedAt).toBeUndefined();

    const highV2 = join(root, "high-v2");
    createPlugin(highV2, "high", { version: "2.0.0", hooks: ["echo hi", "echo bye"], mcpSecret: secret });
    expect(await handleClaudePluginCli(["update", "high@market", "--local", highV2], deps)).toBe(0);
    const updateHuman = lines.splice(0).join("\n");
    expect(updateHuman).toContain("risk increased");
    expect(updateHuman).toContain("high@market");
    expect(updateHuman).not.toContain(secret);

    const installPath = (await store.getInstalledPlugin("safe@local"))!.installPath;
    writeFile(join(store.dataDir, "safe@local", "keep.txt"), "data");
    expect(await handleClaudePluginCli(["uninstall", "safe@local", "--purge-data", "--json"], deps)).toBe(0);
    expect(parseJson(lines.splice(0))).toEqual({ key: "safe@local", uninstalled: true, purgedData: true });
    expect(existsSync(installPath)).toBe(false);
    expect(existsSync(join(store.dataDir, "safe@local"))).toBe(false);
    expect(await handleClaudePluginCli(["uninstall", "safe@local"], deps)).toBe(1);
    expect(lines.splice(0).join("\n")).toContain("plugin-not-installed");

    expect(await handleClaudePluginCli(["bogus"], deps)).toBeNull();
  });

  test("scan-local prints read-only summaries and bilingual errors", async () => {
    const root = tempRoot("xacpx-cp012-cli-scan-");
    const home = join(root, "home");
    const pluginDir = join(root, "local-plugin");
    createPlugin(pluginDir, "local-plugin", { mod: "export const p = new Pane();" });
    writeFile(join(home, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({
      version: 2,
      plugins: { "local-plugin@local": [{ scope: "user", installPath: pluginDir, version: "1.0.0" }] },
    }));
    writeFile(join(home, ".claude", "settings.json"), JSON.stringify({
      enabledPlugins: { "local-plugin@local": true },
      extraKnownMarketplaces: { m: { source: { source: "github", repo: "a/b" } } },
    }));
    const { deps, lines } = harness(home);
    expect(await handleClaudePluginCli(["scan-local", "--json"], deps)).toBe(0);
    const scanned = parseJson(lines.splice(0));
    expect(scanned.plugins[0]).toMatchObject({ key: "local-plugin@local", riskLevel: "high", hasMod: true, hasPane: true });

    expect(await handleClaudePluginCli(["scan-local"], deps)).toBe(0);
    const human = lines.splice(0).join("\n");
    expect(human).toContain("local-plugin@local");
    expect(human).toContain("pane-ui");

    setLocale("zh");
    expect(await handleClaudePluginCli(["enable", "missing@local"], deps)).toBe(1);
    expect(lines.splice(0).join("\n")).toContain("错误");
  });

  test("runCli wires the claude-plugin command and rejects unknown usage with help", async () => {
    const root = tempRoot("xacpx-cp012-cli-run-");
    const home = join(root, "home");
    setLocale("en");
    const lines: string[] = [];
    const code = await runCli(["claude-plugin", "list", "--json"], {
      print: (line) => lines.push(line),
      claudePluginCliDeps: { homeDir: home, store: new ClaudePluginStore({ homeDir: home }) },
    });
    expect(code).toBe(0);
    expect(parseJson(lines)).toEqual([]);

    const badLines: string[] = [];
    const badCode = await runCli(["claude-plugin"], { print: (line) => badLines.push(line) });
    expect(badCode).toBe(1);
    expect(badLines.join("\n")).toContain("claude-plugin");
  });
});
