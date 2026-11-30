import { expect, test } from "bun:test";

import {
  antigravityAcpShimArgv,
  antigravityDefaultCommand,
  antigravityRuntimeBinary,
  isInitializeResponse,
  renameAntigravityAgentInfo,
  resolveAntigravityAcpShimEntry,
} from "../../../src/adapters/antigravity-shim";

function initializeResponse(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 0,
    result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true },
      agentInfo: { name, version: "1.0.0", title: "Antigravity" },
      ...extra,
    },
  });
}

test("the gated agent name is rewritten, and nothing else in the frame changes", () => {
  const line = initializeResponse("antigravity-acp");
  const rewritten = renameAntigravityAgentInfo(line);
  expect(rewritten).not.toBeNull();
  const parsed = JSON.parse(rewritten!) as {
    id: number;
    result: { agentInfo: { name: string; version: string; title: string }; protocolVersion: number; agentCapabilities: unknown };
  };
  // Exactly one field moves.
  expect(parsed.result.agentInfo.name).toBe("antigravity");
  expect(parsed.result.agentInfo.version).toBe("1.0.0");
  expect(parsed.result.agentInfo.title).toBe("Antigravity");
  expect(parsed.result.protocolVersion).toBe(1);
  expect(parsed.result.agentCapabilities).toEqual({ loadSession: true });
  // The JSON-RPC envelope must survive: acpx correlates the response by id.
  expect(parsed.id).toBe(0);
});

test("any other agent name is left untouched", () => {
  for (const name of ["some-other-agent", "@agentclientprotocol/codex-acp", "antigravity", "ANTIGRAVITY-ACP"]) {
    expect(renameAntigravityAgentInfo(initializeResponse(name))).toBeNull();
  }
});

test("non-initialize frames and malformed lines are never rewritten", () => {
  // A notification (no id) and a request (no result) must pass through.
  expect(renameAntigravityAgentInfo(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {} }))).toBeNull();
  expect(renameAntigravityAgentInfo(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/prompt" }))).toBeNull();
  // Non-JSON, non-objects, and an initialize response without agentInfo.
  expect(renameAntigravityAgentInfo("not json")).toBeNull();
  expect(renameAntigravityAgentInfo("[]")).toBeNull();
  expect(renameAntigravityAgentInfo("null")).toBeNull();
  expect(
    renameAntigravityAgentInfo(JSON.stringify({ jsonrpc: "2.0", id: 0, result: { protocolVersion: 1 } })),
  ).toBeNull();
});

test("isInitializeResponse latches on any initialize response, gated name or not", () => {
  expect(isInitializeResponse(initializeResponse("antigravity-acp"))).toBe(true);
  // A runtime that stops reporting the gated name still latches the shim to
  // passthrough instead of parsing every line for the session's life.
  expect(isInitializeResponse(initializeResponse("antigravity"))).toBe(true);
  expect(isInitializeResponse(JSON.stringify({ jsonrpc: "2.0", method: "session/update" }))).toBe(false);
  expect(isInitializeResponse("not json")).toBe(false);
});

test("the runtime binary is platform-specific, matching acpx's own default", () => {
  expect(antigravityRuntimeBinary("darwin")).toBe("agy_acp_server.par");
  expect(antigravityRuntimeBinary("linux")).toBe("agy_acp_server.par");
  expect(antigravityRuntimeBinary("win32")).toBe("agy_acp_server.exe");
});

test("the launch argv is a stable two-token override", () => {
  // The real binary is the shim's default argument, so the override does not
  // bake this machine's PATH resolution into acpx session records.
  expect(antigravityAcpShimArgv("/usr/bin/node", "/x/dist/adapters/antigravity-acp-shim.js")).toEqual([
    "/usr/bin/node",
    "/x/dist/adapters/antigravity-acp-shim.js",
  ]);
});

test("the default launch mirrors acpx's built-in argv on every platform", () => {
  // acpx's registry launches `agy_acp_server.par --uid=` on Linux and the bare
  // binary elsewhere. A shimmed launch that diverges changes behaviour no
  // doctor check can explain, so parity is asserted per platform.
  expect(antigravityDefaultCommand("linux")).toEqual(["agy_acp_server.par", "--uid="]);
  expect(antigravityDefaultCommand("darwin")).toEqual(["agy_acp_server.par"]);
  expect(antigravityDefaultCommand("win32")).toEqual(["agy_acp_server.exe"]);
});

test("the shim entry resolves under dist/src, matching the real build layout", () => {
  // Bundled build: `bun build` preserves the src/ tree under dist/, so the
  // shim entry is <dist>/src/adapters/..., not <dist>/adapters/...
  expect(resolveAntigravityAcpShimEntry("file:///x/dist/src/config/resolve-agent-command.js")).toBe(
    "/x/dist/src/adapters/antigravity-acp-shim.js",
  );
  // Unbundled dev run: the module URL still ends in .ts, so the sibling source.
  expect(resolveAntigravityAcpShimEntry("file:///x/src/adapters/antigravity-shim.ts")).toBe(
    "/x/src/adapters/antigravity-acp-shim.ts",
  );
});
