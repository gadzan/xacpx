import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  antigravityAcpShimArgv,
  antigravityDefaultCommand,
  antigravityRuntimeBinary,
  isInitializeResponse,
  renameAntigravityAgentInfo,
  resolveAntigravityAcpShimEntry,
  SHIMMED_AGENT_NAME,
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

// ---------------------------------------------------------------------------
// Upgrade guard: acpx gates `agentInfo.name` by EXACT equality. This shim is
// sound only while that stays true — a future acpx that matches by substring,
// or that adds a new exact-match gate the shimmed name happens to hit, would
// silently change the shim's blast radius. The tests below read the INSTALLED
// acpx (the exact version xacpx pins) rather than a hand-copied list, so a
// bump that introduces such a gate fails here instead of in production.
// ---------------------------------------------------------------------------

const ACPX_DIST = join(createRequire(import.meta.url).resolve("acpx/package.json"), "..", "dist");

/** Every `agentInfo?.name` / `agentName` comparison against a string literal in acpx's dist. */
function acpxNameGates(): Array<{ operator: string; literal: string }> {
  const gates: Array<{ operator: string; literal: string }> = [];
  for (const file of readdirSync(ACPX_DIST)) {
    if (!file.endsWith(".js")) continue;
    const source = readFileSync(join(ACPX_DIST, file), "utf8");
    const pattern = /(?:agentInfo\??\.name|agentName)\s*(===|!==)\s*"([^"]+)"/g;
    for (const match of source.matchAll(pattern)) gates.push({ operator: match[1]!, literal: match[2]! });
  }
  return gates;
}

test("the shimmed name triggers none of acpx's agentInfo.name gates", () => {
  const gates = acpxNameGates();
  // The one gate the shim exists to dodge must still be there, or the shim is
  // now pointless and should be deleted rather than kept.
  expect(gates).toContainEqual({ operator: "===", literal: "antigravity-acp" });
  const hits = gates.filter((g) => g.operator === "===" && g.literal === SHIMMED_AGENT_NAME);
  expect(hits).toEqual([]);
});

test("acpx does not match agentInfo.name by substring (the shimmed name is a prefix of the gate literal)", () => {
  // `SHIMMED_AGENT_NAME` is a PREFIX of the gate literal ("antigravity" ⊂
  // "antigravity-acp"), which is harmless under the exact-equality gates acpx
  // uses today but would make the shim a silent no-op under any substring
  // match — regardless of what else acpx compares. So ANY substring-style
  // read of agentInfo.name is a failure, with the fix spelled out.
  for (const file of readdirSync(ACPX_DIST)) {
    if (!file.endsWith(".js")) continue;
    const source = readFileSync(join(ACPX_DIST, file), "utf8");
    const loose = /agentInfo\??\.name\s*\.\s*(includes|startsWith|endsWith|match|test)\b/.exec(source);
    expect(
      loose,
      `${file}: acpx now reads agentInfo.name with .${loose?.[1]}; the shimmed name "antigravity" is a substring of the "antigravity-acp" gate, so rename SHIMMED_AGENT_NAME (and expect a fresh backend session record, since argv is part of acpx's session identity)`,
    ).toBeNull();
  }
});

test("a real shim launch reports exactly the shimmed name to acpx", async () => {
  // Runs the actual shim process against a stub agent, so this proves the
  // wire-level name acpx will see — not just what the pure helper returns.
  const stubDir = mkdtempSync(join(tmpdir(), "antigravity-shim-guard-"));
  try {
    const stubPath = join(stubDir, "stub-agent.js");
    writeFileSync(
      stubPath,
      `process.stdin.on("data", (chunk) => {
        if (chunk.toString("utf8").includes('"initialize"')) {
          process.stdout.write(${JSON.stringify(initializeResponse("antigravity-acp"))} + "\\n");
          process.exit(0);
        }
      });`,
    );
    const shimEntry = fileURLToPath(new URL("../../../src/adapters/antigravity-acp-shim.ts", import.meta.url));
    const child = spawn(process.execPath, [shimEntry, process.execPath, stubPath], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    child.stdin.write('{"jsonrpc":"2.0","id":0,"method":"initialize","params":{}}\n');
    const stdout = await new Promise<string>((resolve, reject) => {
      let collected = "";
      child.stdout.on("data", (chunk: Buffer) => {
        collected += chunk.toString("utf8");
      });
      child.on("close", () => resolve(collected));
      child.on("error", reject);
    });
    const frame = JSON.parse(stdout.trim().split("\n")[0]!) as { result: { agentInfo: { name: string } } };
    expect(frame.result.agentInfo.name).toBe(SHIMMED_AGENT_NAME);
  } finally {
    rmSync(stubDir, { recursive: true, force: true });
  }
}, 15000);
