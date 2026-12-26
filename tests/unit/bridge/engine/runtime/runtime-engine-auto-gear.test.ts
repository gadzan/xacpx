import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import type { NativeAcpClient } from "../../../../../src/acp/native-acp-runtime";
import type { AcpClientOptions, AcpRuntimeEvent } from "../../../../../src/acp/acp-client";
import { RuntimeEngine } from "../../../../../src/bridge/engine/runtime-engine";
import { resolveThreadPermissionOverride } from "../../../../../src/threads/plugin/turn-scheduler";

// AUTO-008 P1-1: end-to-end cold-start + hot-switch proof through the REAL
// RuntimeEngine -> RuntimeSession chain (fake ACP client only at the wire
// edge; permission handling runs in the real session). On the parent commit
// 3b31d1dc0b the gear never reaches the cold session and the signature
// ignores it, so these cases are red there by construction.

type PermissionCall = {
  kind?: string;
  title?: string;
  availableOutcomes?: string[];
};

function modelOption(): SessionConfigOption {
  return {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue: "m1",
    options: [{ value: "m1", name: "M1" }],
  };
}

interface ScriptedClient {
  client: NativeAcpClient;
  permissionCalls: PermissionCall[];
  decisions: Array<{ outcome: string; optionId?: string }>;
}

function scriptedClientFactory(scripts: Array<() => PermissionCall[]>) {
  const permissionCalls: PermissionCall[] = [];
  const decisions: Array<{ outcome: string; optionId?: string }> = [];
  let turnIndex = 0;
  const factory = (options: AcpClientOptions): NativeAcpClient => {
    const handler = options.onPermissionRequest;
    return {
      initialize: async () => ({ protocolVersion: 1, agentCapabilities: { promptCapabilities: {} } }) as never,
      newSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
      loadSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
      resumeSession: async () => ({ sessionId: "s1", configOptions: [modelOption()] }) as never,
      prompt: () => {
        const calls = (scripts[turnIndex++] ?? (() => []))();
        // RuntimeSession sets activeInteractionId right after startTurn
        // returns, so permission calls must not fire synchronously inside
        // prompt(): defer to a macrotask, after the session has armed.
        const runCalls = async () => {
          await new Promise((r) => setTimeout(r, 0));
          for (const call of calls) {
              permissionCalls.push(call);
              const response = await handler!(
                {
                  sessionId: "s1",
                  toolCall: {
                    toolCallId: `tc-${permissionCalls.length}`,
                    title: call.title ?? "tool",
                    kind: call.kind ?? "execute",
                    rawInput: (call as { rawInput?: unknown }).rawInput,
                  },
                  options: [
                    { optionId: "o-allow-once", kind: "allow_once", name: "Allow once" },
                    { optionId: "o-allow-always", kind: "allow_always", name: "Allow always" },
                    { optionId: "o-reject-once", kind: "reject_once", name: "Reject once" },
                    { optionId: "o-reject-always", kind: "reject_always", name: "Reject always" },
                  ],
                } as never,
                { requestId: permissionCalls.length, signal: new AbortController().signal },
              );
              const outcome = (response as { outcome?: { outcome?: string; optionId?: string } } | undefined)?.outcome;
              decisions.push({ outcome: outcome?.outcome ?? "cancelled", optionId: outcome?.optionId });
          }
          return { stopReason: "end_turn" as const };
        };
        return {
          result: runCalls(),
          events: (async function* (): AsyncIterable<AcpRuntimeEvent> {
            yield { type: "text_delta", text: "hi" };
          })(),
        } as never;
      },
      cancel: async () => {},
      setMode: async () => ({}),
      setModel: async () => ({ configOptions: [modelOption()] }),
      setConfigOption: async () => ({ configOptions: [modelOption()] }),
      closeSession: async () => ({}),
      listSessions: async () => ({ sessions: [] }),
      close: async () => {},
    } as NativeAcpClient;
  };
  const built: ScriptedClient = {
    client: undefined as never,
    permissionCalls,
    decisions,
  };
  return { factory, built };
}

function gearInput(gear: string, base: Record<string, unknown>) {
  const override = resolveThreadPermissionOverride({ permissionMode: gear });
  return { ...base, ...(override ?? {}) };
}

const dirs: string[] = [];
function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "auto008-gear-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src/a.ts"), "export const a = 1;\n");
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeEngine(dir: string, factory: AcpClientOptions extends never ? never : (options: AcpClientOptions) => NativeAcpClient, interactive: PermissionCall[] | null) {
  const humanCalls: PermissionCall[] = [];
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    permissionInteractionCapable: interactive !== null,
    ...(interactive !== null
      ? {
          onPermissionRequest: async (payload: PermissionCall & { availableOutcomes?: string[] }) => {
            humanCalls.push(payload);
            return { outcome: "reject_once" as const };
          },
        }
      : {}),
    clientFactory: factory as never,
  });
  engine.start();
  return { engine, humanCalls };
}

const baseInput = (dir: string) => ({
  agent: "mock",
  cwd: dir,
  name: "demo",
  logicalSessionId: "lid-auto008",
  agentArgv: ["mock-agent", "--acp"],
  interactionId: "ix-auto008",
  text: "work",
});

describe("AUTO-008 P1-1 cold start: threadPermissionMode reaches RuntimeSession.initialize", () => {
  test("auto gear: in-workspace edit + read-only shell silent, red line cards without allow_always, gray zone to human", async () => {
    const dir = makeWorkspace();
    const { factory, built } = scriptedClientFactory([
      () => [
        { kind: "edit", title: "Write file", rawInput: { path: join(dir, "src/a.ts") } },
        { kind: "execute", title: "Run command", rawInput: { command: "git status --short", cwd: dir } },
        { kind: "read", title: "Read file", rawInput: { path: join(dir, ".env") } },
        { kind: "execute", title: "Run command", rawInput: { command: "npm test", cwd: dir } },
      ],
    ]);
    const { engine, humanCalls } = makeEngine(dir, factory, []);
    try {
      await engine.prompt({ ...gearInput("auto", baseInput(dir)) });
      // Tier-1 silent allows never reach the human channel.
      expect(built.permissionCalls).toHaveLength(4);
      expect(built.decisions[0]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
      expect(built.decisions[1]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
      // Red line: human card, human rejects, no allow_always offered.
      expect(built.decisions[2]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
      const redPayload = humanCalls.find((c) => String(c.title ?? "").includes("Read"));
      expect(redPayload?.availableOutcomes ?? []).not.toContain("allow_always");
      // Gray zone: fail-closed to human (PR-1, no Tier-2 delegate yet).
      expect(built.decisions[3]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
      expect(humanCalls).toHaveLength(2);
    } finally {
      await engine.dispose();
    }
  });
});

describe("AUTO-008 P1-1 hot switches through warm sessions", () => {
  test("auto -> default: signature changes, gear cleared, in-workspace write back to human", async () => {
    const dir = makeWorkspace();
    const editCall = () => ({ kind: "edit", title: "Write file", rawInput: { path: join(dir, "src/a.ts") } });
    const { factory, built } = scriptedClientFactory([() => [editCall()], () => [editCall()]]);
    const { engine, humanCalls } = makeEngine(dir, factory, []);
    try {
      await engine.prompt({ ...gearInput("auto", baseInput(dir)) });
      expect(built.decisions[0]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
      expect(humanCalls).toHaveLength(0);
      await engine.prompt({ ...gearInput("default", { ...baseInput(dir), text: "again" }) });
      expect(built.decisions[1]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
      expect(humanCalls).toHaveLength(1);
      expect(humanCalls[0]?.availableOutcomes ?? []).toContain("allow_always");
    } finally {
      await engine.dispose();
    }
  });

  test("bypassPermissions -> default: no retained approve-all, write back to human", async () => {
    const dir = makeWorkspace();
    const editCall = () => ({ kind: "edit", title: "Write file", rawInput: { path: join(dir, "src/a.ts") } });
    const { factory, built } = scriptedClientFactory([() => [editCall()], () => [editCall()]]);
    const { engine, humanCalls } = makeEngine(dir, factory, []);
    try {
      await engine.prompt({ ...gearInput("bypassPermissions", baseInput(dir)) });
      expect(built.decisions[0]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
      await engine.prompt({ ...gearInput("default", { ...baseInput(dir), text: "again" }) });
      expect(built.decisions[1]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
      expect(humanCalls).toHaveLength(1);
    } finally {
      await engine.dispose();
    }
  });

  test("default -> auto: hot switch activates Tier-1 silent allow", async () => {
    const dir = makeWorkspace();
    const editCall = () => ({ kind: "edit", title: "Write file", rawInput: { path: join(dir, "src/a.ts") } });
    const { factory, built } = scriptedClientFactory([() => [editCall()], () => [editCall()]]);
    const { engine, humanCalls } = makeEngine(dir, factory, []);
    try {
      await engine.prompt({ ...gearInput("default", baseInput(dir)) });
      expect(built.decisions[0]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
      expect(humanCalls).toHaveLength(1);
      await engine.prompt({ ...gearInput("auto", { ...baseInput(dir), text: "again" }) });
      expect(built.decisions[1]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
      expect(humanCalls).toHaveLength(1);
    } finally {
      await engine.dispose();
    }
  });
});
