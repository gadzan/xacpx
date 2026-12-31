import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { checkClaudePlugins } from "../../../src/doctor/checks/claude-plugins-check.js";

let roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { /* retry */ }
    }
  }
});

function tempHome(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function pluginRecord(key: string, installPath: string, overrides: Record<string, unknown> = {}) {
  const [name, marketplaceId = "local"] = key.split("@");
  return {
    key,
    name,
    marketplaceId,
    version: "1.0.0",
    sourceKind: "local",
    installPath,
    contentSha256: "a".repeat(64),
    audit: {
      skills: [],
      commands: [],
      agents: [],
      hooks: [],
      mod: { present: false, modules: [], hasUiRender: false, hasPane: false, renderSites: [], specialElements: [] },
      mcpServers: [],
      lspServers: [],
      riskLevel: "low",
      compatibility: { claude: "native", others: "none" },
    },
    bindings: { instanceEnabled: false, workspaces: {}, bots: {} },
    ...overrides,
  };
}

test("missing claude-plugins directory is a clean pass and is not created", async () => {
  const home = tempHome("xacpx-cp012-doctor-clean-");
  const result = await checkClaudePlugins({ home });
  expect(result).toMatchObject({
    id: "claude-plugins",
    label: "Claude plugins",
    severity: "pass",
    summary: "no Claude plugins configured",
  });
  expect(result.details).toBeUndefined();
  expect(result.suggestions).toBeUndefined();
  expect(existsSync(join(home, ".xacpx", "claude-plugins"))).toBe(false);
});

test("corrupt installed.json and marketplaces.json fail with readable details", async () => {
  const home = tempHome("xacpx-cp012-doctor-corrupt-");
  const root = join(home, ".xacpx", "claude-plugins");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "installed.json"), "{broken", "utf8");
  writeFileSync(join(root, "marketplaces.json"), JSON.stringify({ schemaVersion: 2, marketplaces: {} }), "utf8");
  const result = await checkClaudePlugins({ home });
  expect(result.severity).toBe("fail");
  expect(result.details?.join("\n")).toContain("installed registry is corrupt JSON");
  expect(result.details?.join("\n")).toContain("marketplaces registry has an unsupported schema");
  expect(result.suggestions?.length ?? 0).toBe(0);
});

test("missing cache path fails and points at the plugin key", async () => {
  const home = tempHome("xacpx-cp012-doctor-cache-");
  const root = join(home, ".xacpx", "claude-plugins");
  const cache = join(root, "cache", "ghost@local", "sha");
  writeJson(join(root, "installed.json"), {
    schemaVersion: 1,
    plugins: { "ghost@local": pluginRecord("ghost@local", cache) },
  });
  const result = await checkClaudePlugins({ home });
  expect(result.severity).toBe("fail");
  expect(result.summary).toContain("error");
  expect(result.details?.join("\n")).toContain("ghost@local: cached plugin files are missing");
  expect(result.metadata).toMatchObject({ rootDir: root, installedCount: 1, errorCount: 1, warnCount: 0 });
  expect(result.suggestions?.join("\n")).toContain("ghost@local");
});

test("high-risk unacknowledged plugin warns with acknowledgement guidance", async () => {
  const home = tempHome("xacpx-cp012-doctor-risk-");
  const root = join(home, ".xacpx", "claude-plugins");
  const cache = join(root, "cache", "risky@local", "sha");
  mkdirSync(cache, { recursive: true });
  writeJson(join(root, "installed.json"), {
    schemaVersion: 1,
    plugins: {
      "risky@local": pluginRecord("risky@local", cache, {
        audit: {
          skills: [], commands: [], agents: [],
          hooks: [{ event: "PreToolUse", command: "echo hi", file: "hooks/hooks.json" }],
          mod: { present: false, modules: [], hasUiRender: false, hasPane: false, renderSites: [], specialElements: [] },
          mcpServers: [], lspServers: [], riskLevel: "high", compatibility: { claude: "native", others: "none" },
        },
        bindings: { instanceEnabled: false, workspaces: {}, bots: {} },
      }),
    },
  });
  const result = await checkClaudePlugins({ home });
  expect(result.severity).toBe("warn");
  expect(result.summary).toContain("warning");
  expect(result.details?.join("\n")).toContain("risky@local: high-risk plugin has not been risk-acknowledged");
  expect(result.suggestions?.join("\n")).toContain("enable risky@local --acknowledge-risk");
});

test("enabled Pane UI Mod warns while an acknowledged high-risk disabled plugin stays healthy", async () => {
  const home = tempHome("xacpx-cp012-doctor-pane-");
  const root = join(home, ".xacpx", "claude-plugins");
  const paneCache = join(root, "cache", "pane@local", "sha");
  const healthyCache = join(root, "cache", "safe@local", "sha");
  mkdirSync(paneCache, { recursive: true });
  mkdirSync(healthyCache, { recursive: true });
  writeJson(join(root, "installed.json"), {
    schemaVersion: 1,
    plugins: {
      "pane@local": pluginRecord("pane@local", paneCache, {
        audit: {
          skills: [], commands: [], agents: [], hooks: [],
          mod: { present: true, modules: ["mod/index.js"], hasUiRender: true, hasPane: true, renderSites: ["mod/index.js:1:ui.render"], specialElements: ["Pane"] },
          mcpServers: [], lspServers: [], riskLevel: "high", compatibility: { claude: "no-pane-ui", others: "none" },
        },
        riskAcknowledgedAt: "2026-02-01T00:00:00.000Z",
        bindings: { instanceEnabled: false, workspaces: { w1: true }, bots: {} },
      }),
      "safe@local": pluginRecord("safe@local", healthyCache, {
        riskAcknowledgedAt: "2026-02-01T00:00:00.000Z",
      }),
    },
  });
  const result = await checkClaudePlugins({ home });
  expect(result.severity).toBe("warn");
  expect(result.details?.join("\n")).toContain("pane@local: enabled Mod declares Pane UI");
  expect(result.details?.join("\n")).not.toContain("safe@local");
  expect(result.suggestions?.join("\n")).toContain("disable pane@local");
});

test("healthy directory passes and registry files are left untouched", async () => {
  const home = tempHome("xacpx-cp012-doctor-healthy-");
  const root = join(home, ".xacpx", "claude-plugins");
  const cache = join(root, "cache", "safe@local", "sha");
  mkdirSync(cache, { recursive: true });
  writeJson(join(root, "installed.json"), {
    schemaVersion: 1,
    plugins: { "safe@local": pluginRecord("safe@local", cache) },
  });
  writeJson(join(root, "marketplaces.json"), { schemaVersion: 1, marketplaces: {} });
  const installedBefore = readFileSync(join(root, "installed.json"), "utf8");
  const marketBefore = readFileSync(join(root, "marketplaces.json"), "utf8");
  const result = await checkClaudePlugins({ home });
  expect(result).toMatchObject({ severity: "pass", summary: "1 Claude plugin(s) healthy" });
  expect(result.details).toBeUndefined();
  expect(readFileSync(join(root, "installed.json"), "utf8")).toBe(installedBefore);
  expect(readFileSync(join(root, "marketplaces.json"), "utf8")).toBe(marketBefore);
  expect(existsSync(join(root, "installed.json.lock"))).toBe(false);
});
