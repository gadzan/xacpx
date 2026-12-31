import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";

import { scanLocalClaudeConfig } from "../../../src/claude-plugins/local-import.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function snapshot(dir: string): Array<{ path: string; mode: number; size: number; mtimeMs: number; content: string | null }> {
  const entries: Array<{ path: string; mode: number; size: number; mtimeMs: number; content: string | null }> = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name);
      const info = statSync(full);
      const rel = relative(dir, full);
      if (info.isDirectory()) {
        entries.push({ path: rel, mode: info.mode, size: info.size, mtimeMs: info.mtimeMs, content: null });
        walk(full);
      } else {
        entries.push({ path: rel, mode: info.mode, size: info.size, mtimeMs: info.mtimeMs, content: readFileSync(full, "utf8") });
      }
    }
  };
  walk(dir);
  return entries;
}

test("scanLocalClaudeConfig reads installed plugins and settings without mutating the config dir", async () => {
  const home = tempDir("xacpx-cp-local-import-");
  const configDir = join(home, ".claude");
  try {
    mkdirSync(join(configDir, "plugins"), { recursive: true });
    writeFileSync(join(configDir, "plugins", "installed_plugins.json"), JSON.stringify({
      version: 2,
      plugins: {
        "alpha@market": [
          { scope: "project", installPath: "/old/alpha", version: "0.1.0" },
          { scope: "user", installPath: "/home/u/.claude/plugins/cache/alpha", version: "1.2.0", gitCommitSha: "abc123", installedAt: "2026-01-01T00:00:00.000Z", lastUpdated: "2026-01-02T00:00:00.000Z" },
        ],
        "beta@local": { installPath: "/home/u/.claude/plugins/cache/beta", version: "2.0.0" },
      },
    }));
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({
      enabledPlugins: { "alpha@market": true, "beta@local": false, "not-a-bool@local": "yes" },
      extraKnownMarketplaces: {
        market: { source: { source: "github", repo: "acme/market" }, autoUpdate: true },
        localMarket: { source: { source: "local", path: "/tmp/market" } },
      },
    }));
    const fixedTime = new Date("2026-01-03T00:00:00.000Z");
    utimesSync(join(configDir, "settings.json"), fixedTime, fixedTime);
    const before = snapshot(configDir);

    const result = await scanLocalClaudeConfig({ claudeConfigDir: configDir });
    expect(result.claudeConfigDir).toBe(configDir);
    expect(result.warnings).toEqual([]);
    expect(result.plugins).toEqual([
      {
        key: "alpha@market",
        name: "alpha",
        marketplaceId: "market",
        version: "1.2.0",
        installPath: "/home/u/.claude/plugins/cache/alpha",
        gitCommitSha: "abc123",
        installedAt: "2026-01-01T00:00:00.000Z",
        lastUpdated: "2026-01-02T00:00:00.000Z",
        enabled: true,
      },
      {
        key: "beta@local",
        name: "beta",
        marketplaceId: "local",
        version: "2.0.0",
        installPath: "/home/u/.claude/plugins/cache/beta",
        enabled: false,
      },
    ]);
    expect(result.enabledPlugins).toEqual({ "alpha@market": true, "beta@local": false });
    expect(result.extraKnownMarketplaces).toEqual({
      market: { source: { source: "github", repo: "acme/market" }, autoUpdate: true },
      localMarket: { source: { source: "local", path: "/tmp/market" } },
    });
    expect(result.marketplaces).toEqual([
      { id: "localMarket", source: { source: "local", path: "/tmp/market" } },
      { id: "market", source: { source: "github", repo: "acme/market" }, autoUpdate: true },
    ]);
    expect(snapshot(configDir)).toEqual(before);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("scanLocalClaudeConfig defaults to <home>/.claude and handles missing or malformed files gracefully", async () => {
  const home = tempDir("xacpx-cp-local-import-missing-");
  try {
    const missing = await scanLocalClaudeConfig({ homeDir: home });
    expect(missing.claudeConfigDir).toBe(join(home, ".claude"));
    expect(missing.plugins).toEqual([]);
    expect(missing.enabledPlugins).toEqual({});
    expect(missing.extraKnownMarketplaces).toEqual({});
    expect(missing.marketplaces).toEqual([]);
    expect(missing.warnings).toEqual([]);
    expect(readdirSync(home)).toEqual([]);

    const configDir = join(home, ".claude");
    mkdirSync(join(configDir, "plugins"), { recursive: true });
    writeFileSync(join(configDir, "plugins", "installed_plugins.json"), "{not valid");
    writeFileSync(join(configDir, "settings.json"), JSON.stringify({ enabledPlugins: { "alpha@local": true } }));
    const before = snapshot(configDir);
    const malformed = await scanLocalClaudeConfig({ claudeConfigDir: configDir });
    expect(malformed.plugins).toEqual([]);
    expect(malformed.enabledPlugins).toEqual({ "alpha@local": true });
    expect(malformed.warnings).toHaveLength(1);
    expect(malformed.warnings[0]).toContain("installed_plugins.json");
    expect(snapshot(configDir)).toEqual(before);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
