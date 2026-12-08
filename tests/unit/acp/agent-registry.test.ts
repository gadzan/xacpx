import { describe, expect, test } from "bun:test";

import { listAgentTemplates } from "../../../src/config/agent-templates";
import {
  AGENT_ARGV_REGISTRY,
  AGENT_REGISTRY,
  createAgentRegistry,
  mergeAgentRegistry,
  normalizeAgentName,
  resolveAgentArgv,
  resolveAgentCommand,
  resolveAntigravityArgv,
  resolveCanonicalAgentName,
} from "../../../src/acp/agent-registry";

describe("Node-native ACP agent registry", () => {
  test("covers every configured driver template, including xacpx-local fallbacks", () => {
    const registry = createAgentRegistry();
    for (const driver of listAgentTemplates()) {
      expect(registry.resolve(driver)).not.toBe(driver);
    }
    expect(registry.resolve("hermes")).toEqual(["hermes", "acp"]);
    expect(registry.resolve("omp")).toEqual(["omp", "acp"]);
    expect(registry.resolve("reasonix")).toEqual(["reasonix", "acp"]);
  });

  test("pins the acpx 0.23.0 argv table and prefers the Antigravity CLI", () => {
    expect(AGENT_ARGV_REGISTRY.codex).toEqual([
      "npx", "-y", "--package=@agentclientprotocol/codex-acp@^1.1.5", "--", "codex-acp",
    ]);
    expect(AGENT_ARGV_REGISTRY.claude).toEqual([
      "npx", "-y", "--package=@agentclientprotocol/claude-agent-acp@^0.95.0", "--", "claude-agent-acp",
    ]);
    expect(AGENT_ARGV_REGISTRY.antigravity).toEqual(["agy", "acp"]);
    expect(AGENT_REGISTRY.droid).toBe("droid exec --output-format acp");
    expect(AGENT_REGISTRY["deepseek-harness"]).toBe("dsh --profile acp");
    expect(AGENT_REGISTRY.goose).toBe("goose acp");
    expect(AGENT_REGISTRY.trae).toEqual("traecli acp serve");
  });

  test("prefers agy acp and falls back to the legacy standalone runtime", () => {
    const none = () => false;
    expect(resolveAntigravityArgv({ platform: "win32", onPath: none })).toEqual(["agy", "acp"]);
    expect(resolveAntigravityArgv({ platform: "darwin", onPath: none })).toEqual(["agy", "acp"]);
    expect(resolveAntigravityArgv({ platform: "linux", onPath: none })).toEqual(["agy", "acp"]);

    expect(resolveAntigravityArgv({ platform: "win32", onPath: (bin) => bin === "agy" })).toEqual(["agy", "acp"]);
    expect(resolveAntigravityArgv({ platform: "win32", onPath: (bin) => bin === "agy_acp_server.exe" })).toEqual([
      "agy_acp_server.exe",
    ]);
    expect(resolveAntigravityArgv({ platform: "darwin", onPath: (bin) => bin === "agy_acp_server.par" })).toEqual([
      "agy_acp_server.par",
    ]);
    expect(resolveAntigravityArgv({ platform: "linux", onPath: (bin) => bin === "agy_acp_server.par" })).toEqual([
      "agy_acp_server.par",
      "--uid=",
    ]);
    expect(resolveAntigravityArgv({ platform: "win32", onPath: () => true })).toEqual(["agy", "acp"]);

    const fallbackRegistry = createAgentRegistry({
      platform: "linux",
      onPath: (bin) => bin === "agy_acp_server.par",
    });
    expect(fallbackRegistry.resolve("antigravity")).toEqual(["agy_acp_server.par", "--uid="]);
    const noRuntime = createAgentRegistry({ platform: "win32", onPath: () => false });
    expect(noRuntime.resolve("antigravity")).toEqual(["agy", "acp"]);
    const explicit = createAgentRegistry({
      platform: "win32",
      onPath: (bin) => bin === "agy_acp_server.exe",
      overrides: { antigravity: ["C:\\Tools\\agy.exe", "acp"] },
    });
    expect(explicit.resolve("antigravity")).toEqual(["C:\\Tools\\agy.exe", "acp"]);
    const explicitCommand = createAgentRegistry({
      overrides: { antigravity: "C:\\Tools\\agy.exe acp" },
      onPath: () => false,
    });
    expect(explicitCommand.resolve("antigravity")).toBe("C:\\Tools\\agy.exe acp");
  });

  test("normalizes case/whitespace and resolves common aliases", () => {
    expect(normalizeAgentName("  CoDeX  ")).toBe("codex");
    expect(resolveCanonicalAgentName(" Factory-Droid ")).toBe("droid");
    expect(resolveAgentArgv(" FACTORYDROID ")).toEqual(AGENT_ARGV_REGISTRY.droid);
    expect(resolveAgentCommand("factory-droid")).toBe(AGENT_REGISTRY.droid);
    expect(resolveAgentCommand("not-installed")).toBe("not-installed");
  });

  test("returns defensive argv copies", () => {
    const first = resolveAgentArgv("codex")!;
    first[0] = "changed";
    expect(resolveAgentArgv("codex")![0]).toBe("npx");

    const registry = createAgentRegistry();
    const resolved = registry.resolve("codex") as string[];
    resolved[0] = "changed";
    expect(registry.resolve("codex")).toEqual(AGENT_ARGV_REGISTRY.codex);
  });

  test("supports string and argv overrides with exact-name precedence over aliases", () => {
    const registry = createAgentRegistry({
      overrides: {
        " CoDeX ": " /opt/My Agent/codex --acp ",
        droid: ["custom-droid", "exec", "--stdio"],
        "factory-droid": "exact-alias-override",
        empty: "   ",
      },
    });
    expect(registry.resolve("codex")).toBe("/opt/My Agent/codex --acp");
    expect(registry.resolve(" FACTORYDROID ")).toEqual(["custom-droid", "exec", "--stdio"]);
    expect(registry.resolve("factory-droid")).toBe("exact-alias-override");
    expect(registry.resolve("empty")).toBe("empty");
    expect(registry.list()).toContain("codex");
    expect(registry.list()).toContain("factory-droid");
    expect(registry.list()).not.toContain("empty");
  });

  test("keeps mergeAgentRegistry compatible with the string command view", () => {
    const merged = mergeAgentRegistry({ CODEX: " custom codex ", gemini: "" });
    expect(merged.codex).toBe("custom codex");
    expect(merged.gemini).toBe(AGENT_REGISTRY.gemini);
    expect(merged).not.toBe(AGENT_REGISTRY);
  });
});
