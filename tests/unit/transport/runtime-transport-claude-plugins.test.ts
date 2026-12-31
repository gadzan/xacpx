import { expect, test } from "bun:test";
import { RuntimeTransport } from "../../../src/transport/runtime-transport";
import type { ResolvedSession } from "../../../src/transport/types";
import type { EngineSessionInput } from "../../../src/bridge/engine/runtime-engine-contract";

function fakeEngine(seen: EngineSessionInput[]) {
  return {
    ensureSession: async (input: EngineSessionInput) => { seen.push(input); },
    resumeAgentSession: async (input: EngineSessionInput & { agentSessionId: string }) => { seen.push(input); },
    prompt: async (input: EngineSessionInput) => { seen.push(input); return { text: "ok" }; },
    shutdown: async () => {},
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
