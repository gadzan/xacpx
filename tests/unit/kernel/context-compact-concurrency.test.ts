import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, expect, test } from "bun:test";

import { RuntimeSession } from "../../../src/bridge/engine/runtime/runtime-session";
import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";

const INSTANCE = "compact-concurrency";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-compact-agent.mjs");

interface RecordedCall {
  method: string;
  agent?: string;
  prompt?: Array<{ type: string; text?: string }>;
}

interface GateControl {
  entered: Promise<void>;
  release: () => void;
}

interface PendingGate {
  entered: PromiseWithResolvers<void>;
  released: PromiseWithResolvers<void>;
}

interface ArmedStatusGate extends PendingGate {
  passedInspect: boolean;
}

const originalRuntimeSessionRequest = RuntimeSession.prototype.request;
let armedStatusGate: ArmedStatusGate | undefined;

/**
 * Test-controlled point inside RuntimeEngine.compact after compaction registration,
 * after the compact capability status read, and immediately before ACP prompt dispatch.
 * The first status read belongs to inspectCompact (before registration); the second belongs
 * to the registered compact operation itself.
 */
function queueCompactGate(): GateControl {
  const gate: ArmedStatusGate = {
    entered: Promise.withResolvers<void>(),
    released: Promise.withResolvers<void>(),
    passedInspect: false,
  };
  armedStatusGate = gate;
  return { entered: gate.entered.promise, release: () => gate.released.resolve() };
}

async function gatedRequest<T>(
  this: RuntimeSession,
  method: string,
  params?: unknown,
  options?: { onEvent?: (payload: unknown) => void },
): Promise<T> {
  const gate = method === "status" ? armedStatusGate : undefined;
  if (gate) {
    if (!gate.passedInspect) {
      gate.passedInspect = true;
    } else {
      armedStatusGate = undefined;
      gate.entered.resolve();
      await gate.released.promise;
    }
  }
  return await originalRuntimeSessionRequest.call(this, method, params, options) as T;
}

beforeEach(() => {
  RuntimeSession.prototype.request = gatedRequest;
});

let kernel: BootedXacpxKernel | undefined;
let root = "";
let recordFile = "";
let requestSeq = 0;

afterEach(async () => {
  armedStatusGate = undefined;
  RuntimeSession.prototype.request = originalRuntimeSessionRequest;
  if (kernel) {
    await kernel.stop();
    kernel = undefined;
  }
  if (root) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try { rmSync(root, { recursive: true, force: true }); break; } catch { await Bun.sleep(25); }
    }
    root = "";
  }
});

function calls(): RecordedCall[] {
  let content: string;
  try {
    content = readFileSync(recordFile, "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (!content) return [];
  return content.split("\n").map((line) => JSON.parse(line) as RecordedCall);
}

function promptsFor(agent: string): Array<Array<{ type: string; text?: string }>> {
  return calls()
    .filter((entry) => entry.agent === agent && entry.method === "session/prompt")
    .map((entry) => entry.prompt ?? []);
}

function promptTexts(agent: string): string[] {
  return promptsFor(agent).map((prompt) => prompt.map((block) => block.text ?? "").join(""));
}

function countMethod(method: string): number {
  return calls().filter((entry) => entry.method === method).length;
}

async function waitForMethod(method: string, atLeast = 1): Promise<void> {
  for (let index = 0; index < 300; index += 1) {
    if (countMethod(method) >= atLeast) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected at least ${atLeast} ${method} call(s)`);
}

async function waitTerminal(threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 2000; index += 1) {
    const run = await kernel!.rpc.dispatch("turns.runs.get", { instanceId: INSTANCE, threadId, runId }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

async function waitForExactPrompt(agent: string, text: string): Promise<void> {
  for (let index = 0; index < 500; index += 1) {
    if (promptTexts(agent).includes(text)) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected prompt ${JSON.stringify(text)} for ${agent}`);
}

async function waitForPromptSuffix(agent: string, suffix: string): Promise<void> {
  for (let index = 0; index < 500; index += 1) {
    if (promptTexts(agent).some((text) => text.endsWith(suffix))) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected prompt ending with ${JSON.stringify(suffix)} for ${agent}; got ${JSON.stringify(promptTexts(agent))}`);
}

async function boot(mode: "compact" | "hold-compact" = "compact"): Promise<void> {
  requestSeq = 0;
  armedStatusGate = undefined;
  root = mkdtempSync(join(tmpdir(), "xacpx-compact-concurrency-"));
  mkdirSync(join(root, "home"), { recursive: true });
  recordFile = join(root, "calls.jsonl");
  const optionsForKernel: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: {
        alpha: { driver: "mock", argv: [process.execPath, MOCK_AGENT, recordFile, mode, "alpha"] },
      },
      transport: {},
      channel: { ownerIds: [] },
      channels: [],
    } as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
      permissionMode: "approve-all",
      sessionInitTimeoutMs: 20_000,
      idleTtlMs: 60_000,
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
    capabilityProbe: async () => ({
      ok: true,
      models: [{ modelId: "mock-model", name: "Mock" }],
      efforts: ["low", "high"],
      effortKnown: true,
    }),
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  kernel = await bootXacpxKernel(optionsForKernel);
}

async function dispatchRaw(name: string, input: unknown): Promise<unknown> {
  return await (kernel!.rpc as unknown as { dispatch(name: string, payload: unknown): Promise<unknown> }).dispatch(name, input);
}

async function createSession(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "alpha", workspace: "home", title: "Compact concurrency",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function sendAndWait(threadId: string, text: string, target?: { agent: string; model?: string; effort?: string }): Promise<string> {
  requestSeq += 1;
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text, requestId: `compact-concurrency-${requestSeq}`,
    ...(target ? { target } : {}),
  }) as { turn: { id: string } };
  await waitTerminal(threadId, sent.turn.id);
  return sent.turn.id;
}

async function sendQueued(threadId: string, text: string): Promise<string> {
  requestSeq += 1;
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text, requestId: `compact-concurrency-${requestSeq}`,
  }) as { turn: { id: string } };
  return sent.turn.id;
}

async function queueState(threadId: string, runId: string): Promise<string | undefined> {
  const listed = await kernel!.rpc.dispatch("turns.queue.list", {
    instanceId: INSTANCE, threadId,
  }) as { items: Array<{ turnId?: string; state?: string }> };
  return listed.items.find((item) => item.turnId === runId)?.state;
}

async function timeline(threadId: string): Promise<{ events: Array<{ seq: number; kind: string; turnId?: string; payload?: unknown }> }> {
  return await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ seq: number; kind: string; turnId?: string; payload?: unknown }> };
}

function releaseHeldPrompt(): void {
  writeFileSync(`${recordFile}.release`, "release\n");
}

test("queued message waits behind in-flight compact; cancelling it does not interrupt compact or send its prompt", async () => {
  await boot("hold-compact");
  const threadId = await createSession();
  await sendAndWait(threadId, "warm alpha");

  const compactSettled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await waitForExactPrompt("alpha", "/compact");

  const queuedTurnId = await sendQueued(threadId, "queued-during-compact");
  await Bun.sleep(150);
  const stateBeforeCancel = await queueState(threadId, queuedTurnId);
  await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE, threadId, runId: queuedTurnId });
  await Bun.sleep(50);
  const cancelsAfterCancel = countMethod("session/cancel");

  releaseHeldPrompt();
  const outcome = await compactSettled;
  await Bun.sleep(250);

  const promptsAfterCompact = promptTexts("alpha");
  const queuedTurnTimeline = await timeline(threadId);
  const queuedTraceCount = queuedTurnTimeline.events.filter((event) => event.turnId === queuedTurnId && event.kind === "trace").length;

  const followTurnId = await sendQueued(threadId, "after-compact");
  await waitTerminal(threadId, followTurnId);
  const finalPrompts = promptTexts("alpha");

  expect(outcome.ok).toBe(true);
  expect(stateBeforeCancel).toBe("queued");
  expect(cancelsAfterCancel).toBe(0);
  expect(promptsAfterCompact.some((text) => text.includes("queued-during-compact"))).toBe(false);
  expect(queuedTraceCount).toBe(0);
  expect(finalPrompts.filter((text) => text === "/compact")).toHaveLength(1);
  expect(finalPrompts.some((text) => text.includes("after-compact"))).toBe(true);
}, 60_000);

test("clear while compact is in flight and a message is queued emits neither old prompt nor cross-epoch stream", async () => {
  await boot("hold-compact");
  const threadId = await createSession();
  await sendAndWait(threadId, "warm alpha");

  const compactSettled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await waitForExactPrompt("alpha", "/compact");

  const queuedTurnId = await sendQueued(threadId, "queued-before-clear");
  await Bun.sleep(150);
  const cleared = await kernel!.rpc.dispatch("threads.update", {
    instanceId: INSTANCE, threadId, settings: { clear: true },
  }) as { thread: { clearEpoch: number } };
  expect(cleared.thread.clearEpoch).toBe(1);
  const before = await timeline(threadId);
  const clearSeq = Math.max(...before.events
    .filter((event) => event.kind === "lifecycle" && (event.payload as { action?: string } | undefined)?.action === "thread.cleared")
    .map((event) => event.seq));
  expect(Number.isFinite(clearSeq)).toBe(true);

  releaseHeldPrompt();
  const outcome = await compactSettled;
  await Bun.sleep(250);

  const promptsAfterClear = promptTexts("alpha");
  const after = await timeline(threadId);
  expect(outcome.ok).toBe(false);
  expect(!outcome.ok && (outcome.error as { code?: string }).code).toBe("thread-unavailable");
  expect(promptsAfterClear.some((text) => text.includes("queued-before-clear"))).toBe(false);
  expect(after.events.some((event) =>
    event.seq > clearSeq && event.turnId === queuedTurnId && event.kind === "trace"
  )).toBe(false);
  expect(after.events.some((event) =>
    event.seq > clearSeq && event.kind === "trace" && JSON.stringify(event.payload).includes("queued-before-clear")
  )).toBe(false);
}, 60_000);

test("cancelling an ordinary turn preserves explicit model and effort for the warm compact capability", async () => {
  await boot("compact");
  const threadId = await createSession();
  requestSeq += 1;
  const held = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text: "hold",
    requestId: `compact-concurrency-${requestSeq}`,
    target: { agent: "alpha", model: "mock-model", effort: "high" },
  }) as { turn: { id: string } };
  await waitForPromptSuffix("alpha", "hold");
  await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE, threadId, runId: held.turn.id });
  await waitForMethod("session/cancel");
  releaseHeldPrompt();
  await waitTerminal(threadId, held.turn.id);

  let status: { available: boolean; reason?: string } = { available: false };
  for (let index = 0; index < 500; index += 1) {
    status = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId }) as { available: boolean; reason?: string };
    if (status.available || status.reason !== "runtime-busy") break;
    await Bun.sleep(10);
  }
  expect(status).toEqual({ available: true });
  const compacted = await dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }) as { compacted: boolean };
  expect(compacted.compacted).toBe(true);
  expect(promptTexts("alpha").filter((text) => text === "/compact")).toHaveLength(1);
}, 60_000);

test("clear after compact registration and before ACP prompt blocks the send at the dispatch site", async () => {
  await boot("compact");
  const threadId = await createSession();
  await sendAndWait(threadId, "warm alpha");

  const gate = queueCompactGate();
  const compactSettled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await gate.entered;
  expect(promptTexts("alpha")).not.toContain("/compact");

  await kernel!.rpc.dispatch("threads.update", {
    instanceId: INSTANCE, threadId, settings: { clear: true },
  });
  const before = await timeline(threadId);
  const clearSeq = Math.max(...before.events
    .filter((event) => event.kind === "lifecycle" && (event.payload as { action?: string } | undefined)?.action === "thread.cleared")
    .map((event) => event.seq));
  gate.release();
  const outcome = await compactSettled;
  await Bun.sleep(150);
  const after = await timeline(threadId);

  expect(outcome.ok).toBe(false);
  expect(!outcome.ok && (outcome.error as { code?: string }).code).toBe("thread-unavailable");
  expect(promptTexts("alpha")).not.toContain("/compact");
  expect(after.events.some((event) =>
    event.seq > clearSeq && event.kind === "trace" && (event.payload as { stream?: { type?: string } } | undefined)?.stream?.type === "prompt.usage"
  )).toBe(false);
}, 60_000);

test("archive after compact registration and before ACP prompt blocks the send at the dispatch site", async () => {
  await boot("compact");
  const threadId = await createSession();
  await sendAndWait(threadId, "warm alpha");

  const gate = queueCompactGate();
  const compactSettled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await gate.entered;
  expect(promptTexts("alpha")).not.toContain("/compact");

  await kernel!.rpc.dispatch("threads.archive", { instanceId: INSTANCE, threadId, archived: true });
  const before = await timeline(threadId);
  const archivedSeq = Math.max(...before.events
    .filter((event) => event.kind === "lifecycle" && (event.payload as { action?: string } | undefined)?.action === "thread.archived")
    .map((event) => event.seq));
  gate.release();
  const outcome = await compactSettled;
  await Bun.sleep(150);
  const after = await timeline(threadId);

  expect(outcome.ok).toBe(false);
  expect(!outcome.ok && (outcome.error as { code?: string }).code).toBe("thread-unavailable");
  expect(promptTexts("alpha")).not.toContain("/compact");
  expect(after.events.some((event) =>
    event.seq > archivedSeq && event.kind === "trace" && (event.payload as { stream?: { type?: string } } | undefined)?.stream?.type === "prompt.usage"
  )).toBe(false);
}, 60_000);

test("detaching a thread does not cancel an in-flight compact because the session is unchanged", async () => {
  await boot("hold-compact");
  const threadId = await createSession();
  await sendAndWait(threadId, "warm alpha");

  const compactSettled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await waitForExactPrompt("alpha", "/compact");
  const current = await kernel!.rpc.dispatch("threads.get", {
    instanceId: INSTANCE, threadId,
  }) as { thread: { revision: number } };
  await kernel!.rpc.dispatch("threads.delete", {
    instanceId: INSTANCE, threadId, mode: "detach", expectedRevision: current.thread.revision,
  });

  releaseHeldPrompt();
  const outcome = await compactSettled;
  expect(outcome.ok).toBe(true);
  expect(countMethod("session/cancel")).toBe(0);
  expect(promptTexts("alpha").filter((text) => text === "/compact")).toHaveLength(1);
}, 60_000);
