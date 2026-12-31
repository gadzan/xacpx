import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import {
  parseMarketplaceManifest,
  parseMarketplaceSource,
  parsePluginManifest,
  parsePluginSourceSpec,
  readMarketplaceManifest,
  readPluginManifest,
  resolveMarketplacePluginDir,
} from "../../../src/claude-plugins/manifest.js";
import { ClaudePluginError } from "../../../src/claude-plugins/types.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClaudePluginError);
  expect((caught as ClaudePluginError).code).toBe(code);
}

test("parsePluginManifest validates fields and relative paths", () => {
  const manifest = parsePluginManifest({
    name: "my-plugin",
    version: "1.2.3",
    description: "A plugin",
    author: { name: "Ada", email: "ada@example.test" },
    keywords: ["one", "two"],
    skills: "./skills/",
    commands: ["./commands/", "commands/extra"],
    agents: "agents",
    hooks: "./hooks/hooks.json",
    mcpServers: ".mcp.json",
    lspServers: ".lsp.json",
  });
  expect(manifest).toMatchObject({
    name: "my-plugin",
    version: "1.2.3",
    description: "A plugin",
    author: { name: "Ada", email: "ada@example.test" },
    keywords: ["one", "two"],
    skills: "skills",
    commands: ["commands/", "commands/extra"].map((value) => value.replace(/\/$/, "")),
    agents: "agents",
    hooks: "hooks/hooks.json",
    mcpServers: ".mcp.json",
    lspServers: ".lsp.json",
  });
  expect(() => parsePluginManifest({ description: "missing name" })).toThrow(/requires a name/);
  expectCode(() => parsePluginManifest({ name: "../bad" }), "invalid-plugin-manifest");
  expectCode(() => parsePluginManifest({ name: "ok", skills: "../escape" }), "invalid-relative-path");
  expectCode(() => parsePluginManifest({ name: "ok", commands: "/absolute" }), "invalid-relative-path");
  expectCode(() => parsePluginManifest({ name: "ok", agents: "a\\b" }), "invalid-relative-path");
  expect(parsePluginManifest({ name: "ok", hooks: { hooks: {} } }).hooks).toEqual({ hooks: {} });
  expectCode(() => parsePluginManifest({ name: "ok", hooks: 42 }), "invalid-plugin-manifest");
});

test("readPluginManifest derives defaults for standard layouts and rejects empty dirs", async () => {
  const root = tempDir("xacpx-cp-manifest-");
  try {
    const pluginDir = join(root, "standard-plugin");
    mkdirSync(join(pluginDir, "skills", "demo"), { recursive: true });
    writeFileSync(join(pluginDir, "skills", "demo", "SKILL.md"), "---\nname: demo\n---\n# Demo\n");
    const parsed = await readPluginManifest(pluginDir);
    expect(parsed.defaulted).toBe(true);
    expect(parsed.hasPluginJson).toBe(false);
    expect(parsed.manifest.name).toBe("standard-plugin");
    expect(parsed.manifest.version).toBe("0.0.0");

    const empty = join(root, "empty");
    mkdirSync(empty);
    await expect(readPluginManifest(empty)).rejects.toMatchObject({ code: "invalid-plugin-manifest" });

    const explicit = join(root, "explicit");
    mkdirSync(join(explicit, ".claude-plugin"), { recursive: true });
    writeFileSync(join(explicit, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "Explicit", version: "2.0.0" }));
    await expect(readPluginManifest(explicit)).rejects.toMatchObject({ code: "invalid-plugin-manifest" });
    writeFileSync(join(explicit, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "explicit", version: "2.0.0" }));
    const parsedExplicit = await readPluginManifest(explicit);
    expect(parsedExplicit).toMatchObject({
      defaulted: false,
      hasPluginJson: true,
      manifest: { name: "explicit", version: "2.0.0" },
    });

    const broken = join(root, "broken");
    mkdirSync(join(broken, ".claude-plugin"), { recursive: true });
    writeFileSync(join(broken, ".claude-plugin", "plugin.json"), "{not-json");
    await expect(readPluginManifest(broken)).rejects.toMatchObject({ code: "invalid-plugin-manifest" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parsePluginSourceSpec supports every marketplace source form", () => {
  expect(parsePluginSourceSpec("./plugins/one")).toEqual({ source: "relative-path", path: "plugins/one" });
  expect(parsePluginSourceSpec({ source: "relative-path", path: "./plugins/two" })).toEqual({ source: "relative-path", path: "plugins/two" });
  expect(parsePluginSourceSpec({ source: "github", repo: "owner/repo", ref: "main", sha: "abc123" })).toEqual({
    source: "github", repo: "owner/repo", ref: "main", sha: "abc123",
  });
  expect(parsePluginSourceSpec({ source: "url", url: "https://example.test/repo.git", ref: "v1" })).toEqual({
    source: "url", url: "https://example.test/repo.git", ref: "v1",
  });
  expect(parsePluginSourceSpec({ source: "git", url: "git@example.test:owner/repo.git" })).toEqual({
    source: "git", url: "git@example.test:owner/repo.git",
  });
  expect(parsePluginSourceSpec({ source: "git-subdir", url: "https://example.test/repo.git", path: "./packages/plugin", ref: "dev" })).toEqual({
    source: "git-subdir", url: "https://example.test/repo.git", path: "packages/plugin", ref: "dev",
  });
  expect(parsePluginSourceSpec({ source: "npm", package: "@scope/plugin", version: "1.0.0", registry: "https://registry.npmjs.org" })).toEqual({
    source: "npm", package: "@scope/plugin", version: "1.0.0", registry: "https://registry.npmjs.org",
  });
  expect(parsePluginSourceSpec({ source: "local", path: "/opt/plugins/local" })).toEqual({
    source: "local", path: "/opt/plugins/local",
  });

  expectCode(() => parsePluginSourceSpec("../escape"), "invalid-relative-path");
  expectCode(() => parsePluginSourceSpec("/absolute"), "invalid-relative-path");
  expectCode(() => parsePluginSourceSpec({ source: "github", repo: "not-a-repo" }), "invalid-plugin-source");
  expectCode(() => parsePluginSourceSpec({ source: "git", url: "file:///tmp/repo" }), "invalid-plugin-source");
  expectCode(() => parsePluginSourceSpec({ source: "git-subdir", url: "https://example.test/r.git", path: "../out" }), "invalid-relative-path");
  expectCode(() => parsePluginSourceSpec({ source: "npm", package: "bad package" }), "invalid-plugin-source");
  expectCode(() => parsePluginSourceSpec({ source: "npm", package: "ok", registry: "ftp://example.test" }), "invalid-plugin-source");
  expectCode(() => parsePluginSourceSpec({ source: "unknown" }), "invalid-plugin-source");
});

test("parseMarketplaceManifest validates owner, metadata, plugins and duplicate names", () => {
  const parsed = parseMarketplaceManifest({
    name: "acme-market",
    owner: { name: "Acme", email: "acme@example.test" },
    metadata: { description: "Acme plugins", version: "1.0.0", pluginRoot: "./plugins" },
    plugins: [
      {
        name: "one",
        source: "./one",
        description: "First",
        version: "1.0.0",
        tags: ["ui", "tools"],
      },
      { name: "two", source: { source: "github", repo: "acme/two" } },
    ],
  });
  expect(parsed).toEqual({
    name: "acme-market",
    owner: { name: "Acme", email: "acme@example.test" },
    metadata: { description: "Acme plugins", version: "1.0.0", pluginRoot: "plugins" },
    plugins: [
      { name: "one", source: { source: "relative-path", path: "one" }, description: "First", version: "1.0.0", tags: ["ui", "tools"] },
      { name: "two", source: { source: "github", repo: "acme/two" } },
    ],
  });
  expect(parseMarketplaceManifest({ name: "minimal", plugins: [] })).toEqual({ name: "minimal", plugins: [] });

  expectCode(() => parseMarketplaceManifest({ plugins: [] }), "invalid-marketplace-manifest");
  expectCode(() => parseMarketplaceManifest({ name: "bad name", plugins: [] }), "invalid-marketplace-manifest");
  expectCode(() => parseMarketplaceManifest({ name: "m", plugins: {} }), "invalid-marketplace-manifest");
  expectCode(() => parseMarketplaceManifest({ name: "m", plugins: [{ name: "a", source: "./a" }, { name: "a", source: "./b" }] }), "invalid-marketplace-manifest");
  expectCode(() => parseMarketplaceManifest({ name: "m", metadata: { pluginRoot: "../root" }, plugins: [] }), "invalid-relative-path");
  expectCode(() => parseMarketplaceManifest({ name: "m", plugins: [{ name: "a", source: { source: "git", url: "javascript:alert(1)" } }] }), "invalid-plugin-source");

  expect(parseMarketplaceSource({ source: "github", repo: "acme/market" })).toEqual({
    source: "github", repo: "acme/market",
  });
  expect(parseMarketplaceSource({ source: "git", url: "https://example.test/market.git", ref: "main" })).toEqual({
    source: "git", url: "https://example.test/market.git", ref: "main",
  });
  expect(parseMarketplaceSource({ source: "local", path: "/tmp/market" })).toEqual({
    source: "local", path: "/tmp/market",
  });
  expectCode(() => parseMarketplaceSource({ source: "local" }), "invalid-marketplace-source");
  expectCode(() => parseMarketplaceSource({ source: "github", repo: "bad" }), "invalid-marketplace-source");
});

test("readMarketplaceManifest reads .claude-plugin/marketplace.json and resolves plugin dirs safely", async () => {
  const root = tempDir("xacpx-cp-market-");
  try {
    mkdirSync(join(root, ".claude-plugin"), { recursive: true });
    writeFileSync(join(root, ".claude-plugin", "marketplace.json"), JSON.stringify({
      name: "market",
      owner: { name: "Owner" },
      metadata: { pluginRoot: "plugins" },
      plugins: [{ name: "alpha", source: "./alpha" }],
    }));
    const parsed = await readMarketplaceManifest(root);
    expect(parsed.plugins[0]?.name).toBe("alpha");
    const dir = resolveMarketplacePluginDir(root, parsed.plugins[0]!, parsed.metadata);
    expect(dir).toBe(join(root, "plugins", "alpha"));

    const localEntry = { name: "beta", source: { source: "local" as const, path: "./beta" } };
    expect(resolveMarketplacePluginDir(root, localEntry, parsed.metadata)).toBe(join(root, "plugins", "beta"));
    const absoluteEntry = { name: "gamma", source: { source: "local" as const, path: "/opt/gamma" } };
    const resolvedAbsolute = resolveMarketplacePluginDir(root, absoluteEntry, parsed.metadata);
    expect(resolvedAbsolute).toBe(resolve("/opt/gamma"));
    expect(isAbsolute(resolvedAbsolute)).toBe(true);
    expect(() => resolveMarketplacePluginDir(root, { name: "remote", source: { source: "github" as const, repo: "a/b" } }))
      .toThrow(/not a local directory source/);

    await expect(readMarketplaceManifest(join(root, "missing"))).rejects.toMatchObject({ code: "invalid-marketplace-manifest" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
