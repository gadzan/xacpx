import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudePluginStore } from "../../../src/claude-plugins/index";
import { RuntimeTransport } from "../../../src/transport/runtime-transport";
import type { ResolvedSession } from "../../../src/transport/types";
import type { EngineSessionInput } from "../../../src/bridge/engine/runtime-engine-contract";

function fakeEngine(seen: EngineSessionInput[], extra: Record<string, unknown> = {}) {
  return {
    ensureSession: async (input: EngineSessionInput) => { seen.push(input); },
    resumeAgentSession: async (input: EngineSessionInput & { agentSessionId: string }) => { seen.push(input); },
    prompt: async (input: EngineSessionInput) => { seen.push(input); return { text: "ok" }; },
    setMode: async (input: EngineSessionInput) => { seen.push(input); },
    setModel: async (input: EngineSessionInput) => { seen.push(input); },
    prepareSessionCommands: async (input: EngineSessionInput) => { seen.push(input); return []; },
    getSessionModel: async (input: EngineSessionInput) => { seen.push(input); return { currentModelId: "m1", available: true }; },
    setSessionEffort: async (input: EngineSessionInput) => { seen.push(input); return {}; },
    getSessionEffort: async (input: EngineSessionInput) => { seen.push(input); return { effort: undefined, available: true }; },
    getAgentSessionId: async (input: EngineSessionInput) => { seen.push(input); return { agentSessionId: "native-1" }; },
    shutdown: async () => {},
    ...extra,
  } as never;
}

function session(overrides: Partial<ResolvedSession> = {}): ResolvedSession {
  return {
    alias: "a1", agent: "claude", driver: "claude", workspace: "/ws",
    transportSession: "a1", cwd: "/ws", ...overrides,
  };
}

test("CP-014 transport: resolver hook injects plugins on ensure/prompt", async () => {
  const seen: EngineSessionInput[] = [];
  const transport = new RuntimeTransport(fakeEngine(seen), {
    resolveClaudePlugins: async () => ({
      claudePlugins: [{ type: "local", path: "/plugins/demo" }],
      claudePluginsFingerprint: "fp1",
      claudePluginStateRoot: "/state/claude-plugins",
    }),
  });
  await transport.ensureSession(session());
  expect(seen[0]!.claudePlugins?.[0]?.path).toBe("/plugins/demo");
  expect(seen[0]!.claudePluginsFingerprint).toBe("fp1");
  await transport.prompt(session(), "hi");
  expect(seen[1]!.claudePlugins?.[0]?.path).toBe("/plugins/demo");
});

test("CP-014 transport: session-carried plugins win over the resolver", async () => {
  const seen: EngineSessionInput[] = [];
  let calls = 0;
  const transport = new RuntimeTransport(fakeEngine(seen), {
    resolveClaudePlugins: async () => { calls += 1; return { claudePlugins: [{ type: "local", path: "/plugins/other" }] }; },
  });
  await transport.ensureSession(session({ claudePlugins: [{ type: "local", path: "/plugins/carried" }] }));
  expect(seen[0]!.claudePlugins?.[0]?.path).toBe("/plugins/carried");
  expect(calls).toBe(0);
});

test("CP-014 transport: read-only and non-Claude sessions resolve empty", async () => {
  const seen: EngineSessionInput[] = [];
  const transport = new RuntimeTransport(fakeEngine(seen), {
    resolveClaudePlugins: async () => ({ claudePlugins: [{ type: "local", path: "/plugins/demo" }] }),
  });
  await transport.ensureSession(session({ permissionMode: "approve-reads" }));
  expect(seen[0]!.claudePlugins).toBeUndefined();
  await transport.ensureSession(session({ driver: "codex", agent: "codex" }));
  expect(seen[1]!.claudePlugins).toBeUndefined();
  await transport.ensureSession(session({ executionInstanceId: "remote-1" }));
  expect(seen[2]!.claudePlugins).toBeUndefined();
});

test("CP-014 R2 P1-2: every withSession method stamps the same plugin set", async () => {
  const seen: EngineSessionInput[] = [];
  let calls = 0;
  const transport = new RuntimeTransport(fakeEngine(seen), {
    resolveClaudePlugins: async () => { calls += 1; return { claudePlugins: [{ type: "local", path: "/plugins/other" }] }; },
  });
  const warm = session({
    claudePlugins: [{ type: "local", path: "/plugins/warm" }],
    claudePluginsFingerprint: "fp-warm",
    claudePluginStateRoot: "/state/claude-plugins",
  });
  await transport.setMode(warm, "full-auto");
  await transport.setModel(warm, "model-x");
  await transport.prepareSessionCommands(warm);
  await transport.getSessionModel(warm, { refresh: true });
  await transport.setSessionEffort(warm, "high");
  await transport.getSessionEffort(warm);
  await transport.getAgentSessionId(warm);
  expect(seen).toHaveLength(7);
  for (const input of seen) {
    expect(input.claudePlugins).toEqual([{ type: "local", path: "/plugins/warm" }]);
    expect(input.claudePluginsFingerprint).toBe("fp-warm");
    expect(input.claudePluginStateRoot).toBe("/state/claude-plugins");
  }
  expect(calls).toBe(0);
  // Resolver-injected leg: a session carrying nothing must still stamp
  // identically on every withSession method (the R1 identity gap).
  const seen2: EngineSessionInput[] = [];
  const injecting = new RuntimeTransport(fakeEngine(seen2), {
    resolveClaudePlugins: async () => ({
      claudePlugins: [{ type: "local", path: "/plugins/injected" }],
      claudePluginsFingerprint: "fp-injected",
      claudePluginStateRoot: "/state/claude-plugins",
    }),
  });
  const bare = session();
  await injecting.setMode(bare, "full-auto");
  await injecting.setModel(bare, "model-x");
  await injecting.prepareSessionCommands(bare);
  await injecting.getSessionModel(bare, { refresh: true });
  await injecting.setSessionEffort(bare, "high");
  await injecting.getSessionEffort(bare);
  await injecting.getAgentSessionId(bare);
  expect(seen2).toHaveLength(7);
  for (const input of seen2) {
    expect(input.claudePlugins).toEqual([{ type: "local", path: "/plugins/injected" }]);
    expect(input.claudePluginsFingerprint).toBe("fp-injected");
    expect(input.claudePluginStateRoot).toBe("/state/claude-plugins");
  }
});

test("CP-014 R2 P2-1: engine-default approve-reads/deny-all strips without thread override", async () => {
  for (const mode of ["approve-reads", "deny-all"] as const) {
    const seen: EngineSessionInput[] = [];
    let calls = 0;
    const transport = new RuntimeTransport(fakeEngine(seen, { currentPermissionMode: () => mode }), {
      resolveClaudePlugins: async () => { calls += 1; return { claudePlugins: [{ type: "local", path: "/plugins/demo" }] }; },
    });
    await transport.ensureSession(session());
    expect(seen[0]!.claudePlugins).toBeUndefined();
    expect(seen[0]!.claudePluginStateRoot).toBeUndefined();
    expect(calls).toBe(0);
  }
});

test("CP-014 R2 P3: codex driver with claude agent label never reaches the resolver", async () => {
  const seen: EngineSessionInput[] = [];
  let calls = 0;
  const transport = new RuntimeTransport(fakeEngine(seen), {
    resolveClaudePlugins: async () => { calls += 1; return { claudePlugins: [{ type: "local", path: "/plugins/demo" }] }; },
  });
  await transport.ensureSession(session({ driver: "codex", agent: "claude" }));
  expect(seen[0]!.claudePlugins).toBeUndefined();
  expect(calls).toBe(0);
});

test("CP-014 R2 P2-2: disabled plugin-claude-plugins domain stops the default resolver via ctx", async () => {
  const home = mkdtempSync(join(tmpdir(), "xacpx-cp014t-"));
  try {
    const store = new ClaudePluginStore({ xacpxHome: home });
    await store.ensureLayout();
    const pluginDir = join(home, "fixtures", "demo-plugin");
    mkdirSync(join(pluginDir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));
    const installed = await store.installFromLocalDir(pluginDir, { instanceEnabled: true });
    await store.setBinding(installed.key, { scope: "instance", enabled: true });
    const seen: EngineSessionInput[] = [];
    const disabledCtx = { get: () => ({ has: () => true, list: () => [{ id: "plugin-claude-plugins", enabled: false }] }) };
    const off = new RuntimeTransport(fakeEngine(seen), { coreHome: home, ctx: disabledCtx as never });
    await off.ensureSession(session());
    expect(seen[0]!.claudePlugins).toBeUndefined();
    const seen2: EngineSessionInput[] = [];
    const enabledCtx = { get: () => ({ has: () => true, list: () => [{ id: "plugin-claude-plugins", enabled: true }] }) };
    const on = new RuntimeTransport(fakeEngine(seen2), { coreHome: home, ctx: enabledCtx as never });
    await on.ensureSession(session());
    expect(seen2[0]!.claudePlugins?.[0]?.path).toContain("demo@local");
    expect(seen2[0]!.claudePluginStateRoot).toBe(join(home, "claude-plugins"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
