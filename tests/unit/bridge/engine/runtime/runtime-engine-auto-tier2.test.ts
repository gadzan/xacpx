import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import type { NativeAcpClient } from "../../../../../src/acp/native-acp-runtime";
import type { AcpClientOptions, AcpRuntimeEvent } from "../../../../../src/acp/acp-client";
import { RuntimeEngine } from "../../../../../src/bridge/engine/runtime-engine";
import { openThreadServices } from "../../../../../src/threads";
import { appendEvent } from "../../../../../src/threads/plugin/store";

// AUTO-013 PR-2 end-to-end Tier-2 proof through the REAL
// RuntimeEngine -> RuntimeSession chain (fake ACP client at the wire edge,
// fake direct-model endpoint as the only other seam): gray-zone actions go
// intent -> prompt -> direct reviewer; allow executes silently, block
// rejects, unavailable escalates to a human card carrying the three
// metadata keys, and an expired (context-moved) allow never takes effect.

type PermissionCall = { kind?: string; title?: string; rawInput?: unknown };
type HumanPayload = {
  title?: string;
  availableOutcomes?: string[];
  autoReviewReason?: string;
  autoReviewUnavailable?: boolean;
  autoReviewUnavailableReason?: string;
};

function modelOption(): SessionConfigOption {
  return { type: "select", id: "model", name: "Model", category: "model", currentValue: "m1", options: [{ value: "m1", name: "M1" }] };
}

function scriptedClientFactory(scripts: Array<() => PermissionCall[]>) {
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
        const runCalls = async () => {
          await new Promise((r) => setTimeout(r, 0));
          for (const [i, call] of calls.entries()) {
            const response = await handler!({
              sessionId: "s1",
              toolCall: { toolCallId: `tc-${i}`, title: call.title ?? "tool", kind: call.kind ?? "execute", rawInput: call.rawInput },
              options: [
                { optionId: "o-allow-once", kind: "allow_once", name: "Allow once" },
                { optionId: "o-allow-always", kind: "allow_always", name: "Allow always" },
                { optionId: "o-reject-once", kind: "reject_once", name: "Reject once" },
                { optionId: "o-reject-always", kind: "reject_always", name: "Reject always" },
              ],
            } as never, { requestId: i + 1, signal: new AbortController().signal });
            const outcome = (response as { outcome?: { outcome?: string; optionId?: string } } | undefined)?.outcome;
            decisions.push({ outcome: outcome?.outcome ?? "cancelled", optionId: outcome?.optionId });
          }
          return { stopReason: "end_turn" as const };
        };
        return {
          result: runCalls(),
          events: (async function* (): AsyncIterable<AcpRuntimeEvent> { yield { type: "text_delta", text: "hi" }; })(),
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
  return { factory, decisions };
}

const dirs: string[] = [];
function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), "auto013-tier2-"));
  dirs.push(dir);
  mkdirSync(join(dir, "src"), { recursive: true });
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const DIRECT_KEY = "sk-TIER2KEY" + "Q1W2E3R4T5Y6";

interface FetchCall { url: string; init: RequestInit }

function seedIntent(dir: string) {
  const services = openThreadServices(":memory:");
  const created = services.threads.createBundle({
    ownerInstanceId: "i1",
    thread: { kind: "direct", title: "T" },
    workspace: { ensure: { id: "ws", name: "ws", path: dir } },
    members: [{ profile: { ensure: { id: "pf", name: "A", agent: "codex", driver: "codex" } }, role: "lead" }],
  });
  const now = new Date().toISOString();
  services.db.transaction((db) => db.run(
    "INSERT INTO turns (id, thread_id, kind, status, request_id, clear_epoch, created_at, updated_at) VALUES ('turn-1', ?, 'chat', 'running', 'req-1', 0, ?, ?)",
    [created.thread.id, now, now],
  ), "immediate");
  services.db.transaction((db) => appendEvent(db, created.thread.id, {
    turnId: "turn-1", kind: "message", actor: "human", payload: { text: "please run the tests" },
  }), "immediate");
  return { services, threadId: created.thread.id, turnId: "turn-1" };
}

function makeEngine(dir: string, factory: (o: AcpClientOptions) => NativeAcpClient, opts: {
  fetchImpl: (call: FetchCall, index: number) => Promise<Response>;
  withIntent?: boolean;
  humanOutcome?: "allow_once" | "reject_once";
  onFetchFirst?: (engine: RuntimeEngine) => Promise<void>;
}) {
  const humanCalls: HumanPayload[] = [];
  const fetchCalls: FetchCall[] = [];
  let engineRef: RuntimeEngine | undefined;
  const seeded = opts.withIntent === false ? undefined : seedIntent(dir);
  const fetchFn = (async (url: string, init: RequestInit) => {
    const index = fetchCalls.length;
    fetchCalls.push({ url, init });
    if (index === 0 && opts.onFetchFirst && engineRef) await opts.onFetchFirst(engineRef);
    return opts.fetchImpl({ url, init }, index);
  }) as typeof fetch;
  const engine = new RuntimeEngine({
    stateDir: join(dir, "sessions"),
    queueDir: join(dir, "queue"),
    permissionMode: "approve-all",
    permissionInteractionCapable: true,
    onPermissionRequest: async (payload: HumanPayload) => {
      humanCalls.push(payload);
      return { outcome: opts.humanOutcome ?? "reject_once" } as { outcome: "allow_once" | "reject_once" };
    },
    clientFactory: factory as never,
    autoReview: {
      getDirectConfig: async () => ({
        enabled: true as const,
        transport: "openai-chat" as const,
        baseUrl: "https://api.example.test",
        model: "m1",
        apiKey: DIRECT_KEY,
        timeoutMs: 1_000,
      }),
      deps: { fetchFn },
    },
    ...(seeded ? { autoReviewDb: seeded.services.db } : {}),
  });
  engineRef = engine;
  engine.start();
  return { engine, humanCalls, fetchCalls, seeded };
}

function fakeResponse(status: number, payload: unknown): Response {
  return { status, json: async () => payload } as Response;
}
function verdictResponse(verdict: string, extra: Record<string, unknown> = {}): Response {
  return fakeResponse(200, { choices: [{ message: { content: JSON.stringify({ verdict, ...extra }) } }] });
}

function promptInput(dir: string, seeded?: { threadId: string; turnId: string }) {
  return {
    agent: "mock",
    cwd: dir,
    name: "demo",
    logicalSessionId: "lid-tier2",
    agentArgv: ["mock-agent", "--acp"],
    interactionId: "ix-tier2",
    text: "work",
    permissionMode: "approve-reads",
    threadPermissionMode: "auto",
    ...(seeded ? { threadId: seeded.threadId, turnId: seeded.turnId, requesterAuthority: "owner", requesterSource: "direct" } : {}),
  };
}

const grayCall = (dir: string) => () => [{ kind: "execute", title: "Run command", rawInput: { command: "npm test", cwd: dir } }];

describe("AUTO-013 Tier-2 end-to-end (real RuntimeEngine -> RuntimeSession)", () => {
  test("direct allow: gray action executes silently; key only in the auth header", async () => {
    const dir = makeWorkspace();
    const { factory, decisions } = scriptedClientFactory([grayCall(dir)]);
    const { engine, humanCalls, fetchCalls, seeded } = makeEngine(dir, factory, { fetchImpl: async () => verdictResponse("allow"), humanOutcome: "reject_once" });
    try {
      await engine.prompt(promptInput(dir, seeded));
      expect(decisions[0]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
      expect(humanCalls).toHaveLength(0);
      expect(fetchCalls).toHaveLength(1);
      expect(fetchCalls[0]?.url).toBe("https://api.example.test/v1/chat/completions");
      const headers = fetchCalls[0]?.init.headers as Record<string, string>;
      expect(headers.authorization).toBe(`Bearer ${DIRECT_KEY}`);
      const body = String(fetchCalls[0]?.init.body);
      expect(body).toContain("please run the tests");
      expect(body).not.toContain(DIRECT_KEY);
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });

  test("direct block: gray action rejected without a human card", async () => {
    const dir = makeWorkspace();
    const { factory, decisions } = scriptedClientFactory([grayCall(dir)]);
    const { engine, humanCalls, seeded } = makeEngine(dir, factory, {
      fetchImpl: async () => verdictResponse("block", { reason: "tests were not requested" }),
      humanOutcome: "allow_once",
    });
    try {
      await engine.prompt(promptInput(dir, seeded));
      expect(decisions[0]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
      expect(humanCalls).toHaveLength(0);
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });

  test("direct quota unavailable: human card carries the three metadata keys, human decides", async () => {
    const dir = makeWorkspace();
    const { factory, decisions } = scriptedClientFactory([grayCall(dir)]);
    const { engine, humanCalls, fetchCalls, seeded } = makeEngine(dir, factory, {
      fetchImpl: async () => fakeResponse(429, {}),
      humanOutcome: "allow_once",
    });
    try {
      await engine.prompt(promptInput(dir, seeded));
      expect(fetchCalls).toHaveLength(1); // quota: no retry
      expect(humanCalls).toHaveLength(1);
      expect(humanCalls[0]?.autoReviewUnavailable).toBe(true);
      expect(humanCalls[0]?.autoReviewUnavailableReason).toBe("quota_exhausted");
      expect(decisions[0]).toEqual({ outcome: "selected", optionId: "o-allow-once" });
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });

  test("ask verdict escalates with autoReviewReason on the human card", async () => {
    const dir = makeWorkspace();
    const { factory, decisions } = scriptedClientFactory([grayCall(dir)]);
    const { engine, humanCalls, seeded } = makeEngine(dir, factory, {
      fetchImpl: async () => verdictResponse("ask", { reason: "should this deploy?" }),
      humanOutcome: "reject_once",
    });
    try {
      await engine.prompt(promptInput(dir, seeded));
      expect(humanCalls).toHaveLength(1);
      expect(humanCalls[0]?.autoReviewReason).toContain("should this deploy");
      expect(decisions[0]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });

  test("no intent identity: Tier-2 never calls the model, fails closed to human (PR-1 preserved)", async () => {
    const dir = makeWorkspace();
    const { factory, decisions } = scriptedClientFactory([grayCall(dir)]);
    const { engine, humanCalls, fetchCalls, seeded } = makeEngine(dir, factory, {
      fetchImpl: async () => verdictResponse("allow"),
      humanOutcome: "reject_once",
      withIntent: false,
    });
    try {
      await engine.prompt(promptInput(dir, undefined));
      expect(fetchCalls).toHaveLength(0);
      expect(humanCalls).toHaveLength(1);
      expect(humanCalls[0]?.autoReviewReason).toBeUndefined();
      expect(decisions[0]).toEqual({ outcome: "selected", optionId: "o-reject-once" });
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });

  test("evidence gate: path-less file-change action is blocked before any model call", async () => {
    const dir = makeWorkspace();
    // `other` kind with a file_change envelope lacking paths: Tier-1 has
    // no concrete evidence for it, so the gate blocks pre-model.
    const envelope = JSON.stringify({ toolName: "file_change", input: { changes: [] } });
    const { factory, decisions } = scriptedClientFactory([() => [{ kind: "other", title: "file_change", rawInput: { tool: "file_change", input: JSON.parse(envelope).input } }]]);
    const { engine, fetchCalls, seeded } = makeEngine(dir, factory, {
      fetchImpl: async () => verdictResponse("allow"),
      humanOutcome: "allow_once",
    });
    try {
      await engine.prompt(promptInput(dir, seeded));
      expect(fetchCalls).toHaveLength(0);
      expect(decisions[0]?.optionId).not.toBe("o-allow-once");
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });

  test("freshness: context move mid-review discards the first allow, re-reviews exactly once, never executes the expired allow", async () => {
    const dir = makeWorkspace();
    const { factory, decisions } = scriptedClientFactory([grayCall(dir)]);
    const { engine, fetchCalls, seeded } = makeEngine(dir, factory, {
      fetchImpl: async () => verdictResponse("allow"),
      // Human would allow — so any execution here can only come from the
      // (expired) Tier-2 allow; the assertion proves it never lands.
      humanOutcome: "allow_once",
      onFetchFirst: async (eng) => {
        // White-box context move: the engine policy plane refuses updates
        // mid-turn by design (RUNTIME_PERMISSION_BUSY), so simulate the
        // remaining internal generation movers (new prompt / config
        // switch) at the session boundary the skeleton actually guards.
        const manager = (eng as unknown as { manager?: { get: (k: string) => { request: (m: string, p: unknown) => Promise<unknown> } | undefined } }).manager;
        const session = manager?.get("lid-tier2");
        if (session) {
          await session.request("permission.update", { generation: 10_000, permissionMode: "approve-reads", threadPermissionMode: "auto" });
        }
      },
    });
    try {
      await engine.prompt(promptInput(dir, seeded));
      // First allow discarded as stale; exactly one re-review happened.
      expect(fetchCalls).toHaveLength(2);
      // The expired allows never executed the action.
      expect(decisions[0]?.optionId).not.toBe("o-allow-once");
    } finally { await engine.dispose(); seeded?.services.threads.close(); }
  });
});
