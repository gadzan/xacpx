import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";

const INSTANCE = "compact-boundary";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-compact-agent.mjs");

interface RecordedCall {
  method: string;
  agent?: string;
  prompt?: Array<{ type: string; text?: string }>;
}

type Mode = "compact" | "no-compact" | "fail-compact" | "hold-compact";

let kernel: BootedXacpxKernel | undefined;
let root = "";
let recordFile = "";
let requestSeq = 0;

afterEach(async () => {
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

function allPrompts(): Array<{ agent?: string; prompt: Array<{ type: string; text?: string }> }> {
  return calls()
    .filter((entry) => entry.method === "session/prompt")
    .map((entry) => ({ agent: entry.agent, prompt: entry.prompt ?? [] }));
}

function countMethod(method: string): number {
  return calls().filter((entry) => entry.method === method).length;
}

async function waitTerminal(threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 2000; index += 1) {
    const run = await kernel!.rpc.dispatch("turns.runs.get", { instanceId: INSTANCE, threadId, runId }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

async function waitForPrompt(agent: string, text: string, total = 1): Promise<void> {
  for (let index = 0; index < 300; index += 1) {
    const match = promptsFor(agent).filter((prompt) => prompt.some((block) => block.text === text)).length;
    if (match >= total) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected ${total} ${text} prompt(s) for ${agent}`);
}

async function waitForPromptSuffix(agent: string, suffix: string): Promise<void> {
  for (let index = 0; index < 300; index += 1) {
    if (promptsFor(agent).some((prompt) => prompt.some((block) => block.text?.endsWith(suffix)))) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected prompt ending with ${suffix} for ${agent}`);
}

async function boot(mode: Mode = "compact"): Promise<void> {
  requestSeq = 0;
  root = mkdtempSync(join(tmpdir(), "xacpx-compact-boundary-"));
  mkdirSync(join(root, "home"), { recursive: true });
  recordFile = join(root, "calls.jsonl");
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: {
        alpha: { driver: "mock", argv: [process.execPath, MOCK_AGENT, recordFile, mode, "alpha"] },
        beta: { driver: "mock", argv: [process.execPath, MOCK_AGENT, recordFile, mode, "beta"] },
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
      efforts: [],
      effortKnown: false,
    }),
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
  };
  kernel = await bootXacpxKernel(options);
}

async function dispatchRaw(name: string, input: unknown): Promise<unknown> {
  return await (kernel!.rpc as unknown as { dispatch(name: string, payload: unknown): Promise<unknown> }).dispatch(name, input);
}

async function createGroup(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "group", agent: "alpha", workspace: "home", title: "Compact group",
  }) as { thread: { id: string } };
  await kernel!.rpc.dispatch("participants.mutate", {
    instanceId: INSTANCE, threadId: created.thread.id, action: "add", botId: "beta", role: "member",
  });
  return created.thread.id;
}

async function createSession(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "alpha", workspace: "home", title: "Compact session",
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function send(threadId: string, text: string, target?: { agent: string; model?: string; effort?: string }): Promise<string> {
  requestSeq += 1;
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text, requestId: `compact-boundary-${requestSeq}`,
    ...(target ? { target } : {}),
  }) as { turn: { id: string } };
  await waitTerminal(threadId, sent.turn.id);
  return sent.turn.id;
}

function promptTexts(agent: string): string[] {
  return promptsFor(agent).map((prompt) => prompt.map((block) => block.text ?? "").join(""));
}

test("turns.compact rejects a pending switch even when both members have warm sessions", async () => {
  await boot();
  const threadId = await createGroup();
  await send(threadId, "warm beta", { agent: "beta" });
  await send(threadId, "warm alpha");
  await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE, threadId, target: { agent: "beta" },
  });
  const alphaBefore = promptsFor("alpha").length;
  const betaBefore = promptsFor("beta").length;
  const eventsBefore = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }))
    .rejects.toMatchObject({ code: "compact-unsupported" });
  expect(promptsFor("alpha")).toHaveLength(alphaBefore);
  expect(promptsFor("beta")).toHaveLength(betaBefore);
  expect(allPrompts().flatMap((entry) => entry.prompt).some((block) => block.text === "/compact")).toBe(false);
  const eventsAfter = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  expect(eventsAfter.events).toHaveLength(eventsBefore.events.length);
}, 60_000);

test("turns.compact follows an explicit per-turn target instead of the thread default", async () => {
  await boot();
  const threadId = await createGroup();
  await send(threadId, "warm alpha");
  await send(threadId, "warm beta", { agent: "beta" });
  const status = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId }) as {
    available: boolean; reason?: string;
  };
  expect(status).toEqual({ available: true });
  const result = await dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }) as { compacted: boolean };
  expect(result.compacted).toBe(true);
  expect(promptTexts("alpha")).not.toContain("/compact");
  const betaTexts = promptTexts("beta");
  expect(betaTexts.filter((text) => text === "/compact")).toHaveLength(1);
  expect(countMethod("session/new")).toBe(2);
}, 60_000);

test("turns.compact ignores a failed attempt without annotations and still compacts the warm session", async () => {
  await boot();
  const threadId = await createSession();
  await send(threadId, "warm alpha");
  kernel!.on("thread/turn.before", (event: { input?: { text?: string }; veto?: string }) => {
    if (event.input?.text?.includes("veto-this-turn")) event.veto = "blocked by boundary test";
  });
  await send(threadId, "veto-this-turn");
  const result = await dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }) as { compacted: boolean };
  expect(result.compacted).toBe(true);
  expect(promptTexts("alpha").filter((text) => text === "/compact")).toHaveLength(1);
}, 60_000);

test("turns.compact isolates an in-flight result after clear and never appends old usage to the new epoch", async () => {
  await boot("hold-compact");
  const threadId = await createSession();
  await send(threadId, "warm alpha");
  const settled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await waitForPrompt("alpha", "/compact");
  const cleared = await kernel!.rpc.dispatch("threads.update", {
    instanceId: INSTANCE, threadId, settings: { clear: true },
  }) as { thread: { clearEpoch: number } };
  expect(cleared.thread.clearEpoch).toBe(1);
  const timeline = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ seq: number; kind: string; payload?: { action?: string } }> };
  const clearSeq = Math.max(...timeline.events
    .filter((event) => event.kind === "lifecycle" && event.payload?.action === "thread.cleared")
    .map((event) => event.seq));
  expect(Number.isFinite(clearSeq)).toBe(true);
  writeFileSync(`${recordFile}.release`, "release\n");
  const outcome = await settled;
  expect(outcome.ok).toBe(false);
  expect(!outcome.ok && (outcome.error as { code?: string }).code).toBe("thread-unavailable");
  expect(countMethod("session/cancel")).toBeGreaterThanOrEqual(1);
  const after = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ seq: number; kind: string; payload?: { stream?: { type?: string } } }> };
  expect(after.events.some((event) =>
    event.seq > clearSeq && event.kind === "trace" && event.payload?.stream?.type === "prompt.usage"
  )).toBe(false);
}, 60_000);

test("turns.compact isolates an in-flight result after archive and asks the existing session to cancel", async () => {
  await boot("hold-compact");
  const threadId = await createSession();
  await send(threadId, "warm alpha");
  const settled = dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })
    .then((value) => ({ ok: true as const, value }), (error) => ({ ok: false as const, error }));
  await waitForPrompt("alpha", "/compact");
  await kernel!.rpc.dispatch("threads.archive", { instanceId: INSTANCE, threadId, archived: true });
  const archivedTimeline = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ seq: number; kind: string; payload?: { action?: string } }> };
  const archivedSeq = Math.max(...archivedTimeline.events
    .filter((event) => event.kind === "lifecycle" && event.payload?.action === "thread.archived")
    .map((event) => event.seq));
  expect(Number.isFinite(archivedSeq)).toBe(true);
  writeFileSync(`${recordFile}.release`, "release\n");
  const outcome = await settled;
  expect(outcome.ok).toBe(false);
  expect(!outcome.ok && (outcome.error as { code?: string }).code).toBe("thread-unavailable");
  expect(countMethod("session/cancel")).toBeGreaterThanOrEqual(1);
  const timeline = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ seq: number; kind: string; payload?: { stream?: { type?: string } } }> };
  expect(timeline.events.some((event) =>
    event.seq > archivedSeq && event.kind === "trace" && event.payload?.stream?.type === "prompt.usage"
  )).toBe(false);
}, 60_000);

test("compact usage snapshot refreshes current usage without adding a history turn or tokens", async () => {
  await boot();
  const threadId = await createSession();
  await send(threadId, "warm alpha");
  const before = await kernel!.rpc.dispatch("plugin.usage.history", {
    instanceId: INSTANCE, range: "today",
  }) as { summary: { totalTokens: number; turnCount: number; todayTokens: number } };
  expect(before.summary.totalTokens).toBe(100);
  expect(before.summary.turnCount).toBe(1);
  await dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId });
  const usage = await kernel!.rpc.dispatch("plugin.usage.get", { instanceId: INSTANCE, threadId }) as {
    usage?: { contextTokens: number; contextWindow: number };
  };
  expect(usage.usage).toMatchObject({ contextTokens: 300, contextWindow: 1000 });
  const after = await kernel!.rpc.dispatch("plugin.usage.history", {
    instanceId: INSTANCE, range: "today",
  }) as { summary: { totalTokens: number; turnCount: number; todayTokens: number } };
  expect(after.summary.totalTokens).toBe(100);
  expect(after.summary.turnCount).toBe(1);
  expect(after.summary.todayTokens).toBe(100);
}, 60_000);

test("turns.compact refuses an unavailable explicit target instead of compacting another warm member", async () => {
  await boot();
  const threadId = await createGroup();
  await send(threadId, "warm alpha");
  kernel!.on("thread/turn.before", (event: { input?: { text?: string }; veto?: string }) => {
    if (event.input?.text?.includes("veto-beta")) event.veto = "blocked beta";
  });
  await send(threadId, "veto-beta", { agent: "beta" });
  const alphaBefore = promptsFor("alpha").length;
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }))
    .rejects.toMatchObject({ code: "compact-unsupported" });
  const status = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId }) as {
    available: boolean; reason?: string;
  };
  expect(status).toEqual({ available: false, reason: "no-warm-session" });
  expect(promptsFor("alpha")).toHaveLength(alphaBefore);
  expect(allPrompts().flatMap((entry) => entry.prompt).some((block) => block.text === "/compact")).toBe(false);
}, 60_000);

test("compact availability rejects an ambiguous multi-member turn", async () => {
  await boot();
  const threadId = await createGroup();
  await kernel!.rpc.dispatch("policies.update", {
    instanceId: INSTANCE, threadId, collaboration: "roundtable",
  });
  await send(threadId, "roundtable warmup");
  const status = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId }) as {
    available: boolean; reason?: string;
  };
  expect(status).toEqual({ available: false, reason: "ambiguous-target" });
  const before = allPrompts().length;
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }))
    .rejects.toMatchObject({ code: "compact-unsupported" });
  expect(allPrompts()).toHaveLength(before);
}, 60_000);

test("compact availability reports busy while a live turn is running", async () => {
  await boot();
  const threadId = await createSession();
  await send(threadId, "warm alpha");
  requestSeq += 1;
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text: "hold", requestId: `compact-boundary-${requestSeq}`,
  }) as { turn: { id: string } };
  try {
    await waitForPromptSuffix("alpha", "\n\nhold");
    const status = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId }) as {
      available: boolean; reason?: string;
    };
    expect(status).toEqual({ available: false, reason: "runtime-busy" });
  } finally {
    writeFileSync(`${recordFile}.release`, "release\n");
  }
  await waitTerminal(threadId, sent.turn.id);
}, 60_000);

test("turns.compact.status is side-effect-free and follows the live warm session boundary", async () => {
  await boot();
  const coldThread = await createSession();
  const cold = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId: coldThread }) as {
    available: boolean; reason?: string;
  };
  expect(cold).toEqual({ available: false, reason: "no-warm-session" });
  expect(calls()).toEqual([]);

  const threadId = await createSession();
  await send(threadId, "warm alpha");
  const callsBefore = calls().length;
  const eventsBefore = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  const warm = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId }) as {
    available: boolean; reason?: string;
  };
  expect(warm).toEqual({ available: true });
  expect(calls().length).toBe(callsBefore);
  const eventsAfter = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  expect(eventsAfter.events).toHaveLength(eventsBefore.events.length);

  const groupId = await createGroup();
  await send(groupId, "warm alpha");
  await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE, threadId: groupId, target: { agent: "beta", model: "mock-model" },
  });
  const pending = await dispatchRaw("turns.compact.status", { instanceId: INSTANCE, threadId: groupId }) as {
    available: boolean; reason?: string;
  };
  expect(pending).toEqual({ available: false, reason: "pending-switch" });
}, 60_000);
