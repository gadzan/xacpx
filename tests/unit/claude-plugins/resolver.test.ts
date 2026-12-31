import { expect, test } from "bun:test";

import { fingerprintResolvedPlugins, resolveEffectiveClaudePlugins } from "../../../src/claude-plugins/resolver.js";
import type {
  InstalledClaudePlugin,
  InstalledPluginsRegistry,
  PluginCapabilityAudit,
  PluginBindings,
} from "../../../src/claude-plugins/types.js";

function audit(overrides: Partial<PluginCapabilityAudit> = {}): PluginCapabilityAudit {
  return {
    skills: [],
    commands: [],
    agents: [],
    hooks: [],
    mod: { present: false, modules: [], hasUiRender: false, hasPane: false, renderSites: [], specialElements: [] },
    mcpServers: [],
    lspServers: [],
    riskLevel: "low",
    compatibility: { claude: "native", others: "none" },
    ...overrides,
  };
}

function plugin(
  key: string,
  bindings: Partial<PluginBindings> = {},
  overrides: Partial<InstalledClaudePlugin> = {},
): InstalledClaudePlugin {
  const [name, marketplaceId = "local"] = key.split("@");
  return {
    key,
    name: name!,
    marketplaceId,
    version: "1.0.0",
    sourceKind: "local",
    installPath: `/cache/${key}/sha`,
    contentSha256: `${key}-sha`,
    audit: audit(),
    bindings: { instanceEnabled: false, workspaces: {}, bots: {}, ...bindings },
    ...overrides,
  };
}

function registry(...plugins: InstalledClaudePlugin[]): InstalledPluginsRegistry {
  return {
    schemaVersion: 1,
    plugins: Object.fromEntries(plugins.map((entry) => [entry.key, entry])),
  };
}

test("readOnly always returns an empty plugin list and empty fingerprint", () => {
  const reg = registry(plugin("alpha@local", { instanceEnabled: true }));
  expect(resolveEffectiveClaudePlugins(reg, { readOnly: true })).toEqual({
    plugins: [],
    fingerprint: "",
    skippedReasons: [],
  });
  expect(resolveEffectiveClaudePlugins(reg, { readOnly: true, workspaceId: "w1", botId: "b1" }).plugins).toEqual([]);
});

test("binding precedence is bot > workspace > instance including explicit false overrides", () => {
  const reg = registry(
    plugin("instance-off@local", { instanceEnabled: false }),
    plugin("workspace-on@local", { instanceEnabled: false, workspaces: { w1: true } }),
    plugin("workspace-off@local", { instanceEnabled: true, workspaces: { w1: false } }),
    plugin("bot-on@local", { instanceEnabled: false, workspaces: { w1: false }, bots: { b1: true } }),
    plugin("bot-off@local", { instanceEnabled: true, workspaces: { w1: true }, bots: { b1: false } }),
    plugin("bot-fallback@local", { instanceEnabled: true, workspaces: { w1: true }, bots: { other: false } }),
  );

  const resolved = resolveEffectiveClaudePlugins(reg, { workspaceId: "w1", botId: "b1" });
  expect(resolved.plugins.map((entry) => entry.key)).toEqual([
    "bot-fallback@local",
    "bot-on@local",
    "workspace-on@local",
  ]);

  const other = resolveEffectiveClaudePlugins(reg, { workspaceId: "w1", botId: "b2" });
  expect(other.plugins.map((entry) => entry.key)).toEqual([
    "bot-fallback@local",
    "bot-off@local",
    "workspace-on@local",
  ]);

  const instanceOnly = resolveEffectiveClaudePlugins(reg, {});
  expect(instanceOnly.plugins.map((entry) => entry.key)).toEqual([
    "bot-fallback@local",
    "bot-off@local",
    "workspace-off@local",
  ]);
});

test("high-risk plugins without acknowledgement are skipped fail-closed with reasons", () => {
  const highAudit = audit({
    riskLevel: "high",
    hooks: [{ event: "PreToolUse", command: "echo hi", file: "hooks/hooks.json" }],
    mod: { present: true, modules: ["mod/index.js"], hasUiRender: true, hasPane: true, renderSites: ["mod/index.js:1:ui.render"], specialElements: ["Pane"] },
  });
  const reg = registry(
    plugin("unacked@local", { instanceEnabled: true }, { audit: highAudit }),
    plugin("acked@local", { instanceEnabled: true }, { audit: highAudit, riskAcknowledgedAt: "2026-01-01T00:00:00.000Z" }),
  );
  const result = resolveEffectiveClaudePlugins(reg, {});
  expect(result.plugins).toEqual([{
    key: "acked@local",
    name: "acked",
    installPath: "/cache/acked@local/sha",
    contentSha256: "acked@local-sha",
    hasMod: true,
    hasPane: true,
  }]);
  expect(result.skippedReasons).toHaveLength(1);
  expect(result.skippedReasons[0]).toContain("unacked@local");
  expect(result.skippedReasons[0]).toContain("acknowledgement");
});

test("fingerprint is deterministic, order-independent and changes with resolved content", () => {
  const a = plugin("a@local", { instanceEnabled: true });
  const b = plugin("b@local", { instanceEnabled: true });
  const forward = resolveEffectiveClaudePlugins(registry(a, b));
  const reverse = resolveEffectiveClaudePlugins(registry(b, a));
  expect(forward.fingerprint).toBe(reverse.fingerprint);
  expect(forward.fingerprint).toBe(fingerprintResolvedPlugins(forward.plugins));
  expect(forward.fingerprint).toMatch(/^[a-f0-9]{64}$/);

  const changed = resolveEffectiveClaudePlugins(registry(a, { ...b, contentSha256: "new-sha" }));
  expect(changed.fingerprint).not.toBe(forward.fingerprint);

  const none = resolveEffectiveClaudePlugins(registry(a));
  expect(none.fingerprint).not.toBe(forward.fingerprint);
  expect(resolveEffectiveClaudePlugins(undefined).fingerprint).toBe("");
  expect(resolveEffectiveClaudePlugins({ schemaVersion: 1, plugins: {} }).fingerprint).toBe(fingerprintResolvedPlugins([]));
});
