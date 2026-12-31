import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { auditPluginDirectory, parseMarkdownFrontmatter } from "../../../src/claude-plugins/audit.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function write(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
}

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content, "utf8");
}

function makePlugin(root: string): string {
  const dir = join(root, "plugin");
  writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "test-plugin", version: "1.0.0" }));
  return dir;
}

test("parseMarkdownFrontmatter parses scalar, array, quoted and block values", () => {
  const parsed = parseMarkdownFrontmatter(`---
name: demo
description: "A quoted description"
enabled: true
tags: [one, two]
body: |
  line one
  line two
---
# Body
Hello`);
  expect(parsed.frontmatter).toEqual({
    name: "demo",
    description: "A quoted description",
    enabled: true,
    tags: ["one", "two"],
    body: "line one\nline two",
  });
  expect(parsed.body).toBe("# Body\nHello");
  expect(parseMarkdownFrontmatter("no frontmatter").frontmatter).toEqual({});
});

test("auditPluginDirectory collects skills, commands, agents and hooks as high risk", async () => {
  const root = tempDir("xacpx-cp-audit-");
  try {
    const dir = makePlugin(root);
    writeFile(join(dir, "skills", "alpha", "SKILL.md"), "---\nname: Alpha Skill\ndescription: Does alpha\n---\n# Alpha\n");
    writeFile(join(dir, "commands", "review.md"), "---\ndescription: Review code\n---\nReview it\n");
    writeFile(join(dir, "agents", "helper.md"), "---\nname: Helper Agent\n---\nHelp\n");
    writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "echo pre" }] },
        ],
        Stop: [
          { hooks: [{ type: "command", command: "echo stop" }] },
        ],
      },
    }));
    const audit = await auditPluginDirectory(dir);
    expect(audit.skills).toHaveLength(1);
    expect(audit.skills[0]).toMatchObject({ name: "Alpha Skill", description: "Does alpha", path: "skills/alpha/SKILL.md" });
    expect(audit.commands).toEqual([{ name: "review", description: "Review code", path: "commands/review.md" }]);
    expect(audit.agents).toEqual([{ name: "Helper Agent", path: "agents/helper.md" }]);
    expect(audit.hooks).toEqual([
      { event: "PreToolUse", matcher: "Bash", command: "echo pre", file: "hooks/hooks.json" },
      { event: "Stop", command: "echo stop", file: "hooks/hooks.json" },
    ]);
    expect(audit.mod.present).toBe(false);
    expect(audit.mcpServers).toEqual([]);
    expect(audit.lspServers).toEqual([]);
    expect(audit.riskLevel).toBe("high");
    expect(audit.compatibility).toEqual({ claude: "native", others: "none" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditPluginDirectory keeps hooks separate from Mod modules and detects pane/UI signals", async () => {
  const root = tempDir("xacpx-cp-mod-");
  try {
    const dir = makePlugin(root);
    writeFile(join(dir, "mod", "index.js"), [
      "export function activate(ctx) {",
      "  ctx.ui.render('<div />');",
      "  $.ui.open('pane');",
      "  const x = new Pane();",
      "  return [AbovePrompt, BesidePrompt, Client, Shader, Raster];",
      "}",
    ].join("\n"));
    writeFile(join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }));
    const audit = await auditPluginDirectory(dir);
    expect(audit.hooks).toHaveLength(1);
    expect(audit.mod).toMatchObject({
      present: true,
      modules: ["mod/index.js"],
      hasUiRender: true,
      hasPane: true,
      specialElements: ["AbovePrompt", "BesidePrompt", "Client", "Pane", "Raster", "Shader"],
    });
    expect(audit.mod.renderSites).toContain("mod/index.js:2:ui.render");
    expect(audit.mod.renderSites).toContain("mod/index.js:3:$.ui.open");
    expect(audit.mod.modules).not.toContain("hooks/hooks.json");
    expect(audit.riskLevel).toBe("high");
    expect(audit.compatibility).toEqual({ claude: "native-no-pane-ui", others: "none" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Mod modules without pane patterns stay native compatible", async () => {
  const root = tempDir("xacpx-cp-mod2-");
  try {
    const dir = makePlugin(root);
    writeFile(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "plain-mod", version: "1.0.0", mod: "./mod/main.ts" }));
    writeFile(join(dir, "mod", "main.ts"), "export const value = new Client();\n");
    const audit = await auditPluginDirectory(dir);
    expect(audit.mod.present).toBe(true);
    expect(audit.mod.hasPane).toBe(false);
    expect(audit.mod.hasUiRender).toBe(false);
    expect(audit.compatibility.claude).toBe("native");
    expect(audit.mod.specialElements).toEqual(["Client"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditPluginDirectory parses MCP servers and never exposes secret env values", async () => {
  const root = tempDir("xacpx-cp-mcp-");
  try {
    const dir = makePlugin(root);
    writeFile(join(dir, ".mcp.json"), JSON.stringify({
      mcpServers: {
        local: {
          type: "stdio",
          command: "node",
          args: ["server.js", "--token=${MCP_FLAG_TOKEN}"],
          env: { API_KEY: "super-secret-value", TOKEN_REF: "${TOKEN_REF_NAME}" },
        },
        remote: {
          url: "https://mcp.example.test/sse",
          headers: { Authorization: "Bearer super-secret-value" },
        },
      },
    }));
    const audit = await auditPluginDirectory(dir);
    expect(audit.mcpServers).toEqual([
      {
        name: "local",
        transport: "stdio",
        commandOrUrl: "node",
        envKeys: ["API_KEY", "MCP_FLAG_TOKEN", "TOKEN_REF", "TOKEN_REF_NAME"],
      },
      {
        name: "remote",
        transport: "http",
        commandOrUrl: "https://mcp.example.test/sse",
        envKeys: [],
      },
    ]);
    expect(JSON.stringify(audit)).not.toContain("super-secret-value");
    expect(audit.riskLevel).toBe("high");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("LSP-only plugin is medium risk; skills-only is low; malformed configs fail", async () => {
  const root = tempDir("xacpx-cp-risk-");
  try {
    const lspDir = makePlugin(root);
    writeFile(join(lspDir, ".lsp.json"), JSON.stringify({
      lspServers: {
        typescript: { command: "typescript-language-server", args: ["--stdio"], env: { TS_TOKEN: "do-not-store" } },
      },
    }));
    const lspAudit = await auditPluginDirectory(lspDir);
    expect(lspAudit.lspServers).toEqual([{
      name: "typescript",
      command: "typescript-language-server",
      args: ["--stdio"],
      envKeys: ["TS_TOKEN"],
    }]);
    expect(lspAudit.riskLevel).toBe("medium");
    expect(JSON.stringify(lspAudit)).not.toContain("do-not-store");

    const lowDir = join(root, "low-plugin");
    writeFile(join(lowDir, "skills", "x", "SKILL.md"), "---\nname: x\n---\nBody\n");
    writeFile(join(lowDir, "commands", "y.md"), "Command body\n");
    const lowAudit = await auditPluginDirectory(lowDir);
    expect(lowAudit.riskLevel).toBe("low");
    expect(lowAudit.compatibility).toEqual({ claude: "native", others: "none" });
    expect(lowAudit.skills[0]?.name).toBe("x");
    expect(lowAudit.commands[0]?.name).toBe("y");

    const badDir = makePlugin(join(root, "bad"));
    writeFile(join(badDir, ".mcp.json"), "{bad");
    await expect(auditPluginDirectory(badDir)).rejects.toMatchObject({ code: "invalid-mcp-config" });
    writeFile(join(badDir, ".mcp.json"), JSON.stringify({ mcpServers: {} }));
    writeFile(join(badDir, ".lsp.json"), "{bad");
    await expect(auditPluginDirectory(badDir)).rejects.toMatchObject({ code: "invalid-lsp-config" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
