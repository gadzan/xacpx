import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";

const INSTANCE = "compact-test";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-compact-agent.mjs");

interface RecordedCall {
  method: string;
  prompt?: Array<{ type: string; text?: string }>;
}

let kernel: BootedXacpxKernel | undefined;
let root = "";
let recordFile = "";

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

function prompts(): Array<Array<{ type: string; text?: string }>> {
  return calls().filter((entry) => entry.method === "session/prompt").map((entry) => entry.prompt ?? []);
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

async function waitForPromptCount(total: number): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    if (prompts().length >= total) return;
    await Bun.sleep(10);
  }
  throw new Error(`expected ${total} recorded prompts`);
}

async function boot(mode: "compact" | "no-compact" | "fail-compact" = "compact"): Promise<void> {
  root = mkdtempSync(join(tmpdir(), "xacpx-compact-kernel-"));
  mkdirSync(join(root, "home"), { recursive: true });
  recordFile = join(root, "calls.jsonl");
  const options: BootXacpxKernelOptions = {
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: join(root, "home") }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT, recordFile, mode] } },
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

async function createWarmThread(): Promise<string> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Compact thread",
  }) as { thread: { id: string } };
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId: created.thread.id, text: "hello", requestId: "warm-1",
  }) as { turn: { id: string } };
  await waitTerminal(created.thread.id, sent.turn.id);
  return created.thread.id;
}

async function dispatchRaw(name: string, input: unknown): Promise<unknown> {
  return await (kernel!.rpc as unknown as { dispatch(name: string, payload: unknown): Promise<unknown> }).dispatch(name, input);
}

test("ordinary turns.send default memory path cannot deliver a native /compact prompt", async () => {
  await boot();
  const threadId = await createWarmThread();
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text: "/compact", requestId: "ordinary-compact-1",
  }) as { turn: { id: string } };
  await waitTerminal(threadId, sent.turn.id);
  const all = prompts();
  expect(all).toHaveLength(2);
  expect(all[0]).toEqual([{ type: "text", text: "hello" }]);
  // The default memory hook prefixes history, so the engine receives a normal message rather than /compact.
  expect(all[1]).not.toEqual([{ type: "text", text: "/compact" }]);
  expect(all[1]?.[0]?.text).toContain("[Conversation memory]");
  expect(all[1]?.[0]?.text?.endsWith("/compact")).toBe(true);
}, 60_000);

test("turns.compact sends exact /compact to the existing session and publishes actual engine usage", async () => {
  await boot();
  const threadId = await createWarmThread();
  const before = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ id: string; kind: string; payload: unknown }> };
  const beforeUsage = await kernel!.rpc.dispatch("plugin.usage.get", {
    instanceId: INSTANCE, threadId,
  }) as { usage?: { contextTokens: number; contextWindow: number; eventSeq: number } };
  expect(beforeUsage.usage).toMatchObject({ contextTokens: 100, contextWindow: 1000 });

  const result = await dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }) as {
    compacted: boolean;
    usage?: { contextTokens: number; contextWindow: number; percent?: number };
  };
  expect(result).toEqual({
    compacted: true,
    usage: { contextTokens: 300, contextWindow: 1000, percent: 30 },
  });
  expect(prompts()).toEqual([
    [{ type: "text", text: "hello" }],
    [{ type: "text", text: "/compact" }],
  ]);
  expect(countMethod("session/new")).toBe(1);
  expect(countMethod("session/load")).toBe(0);
  expect(countMethod("session/resume")).toBe(0);

  const after = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: Array<{ id: string; kind: string; payload: { stream?: { type?: string; used?: number; size?: number } } }> };
  const added = after.events.slice(before.events.length);
  expect(added).toHaveLength(1);
  expect(added[0]?.kind).toBe("trace");
  expect(added[0]?.payload.stream).toMatchObject({ type: "prompt.usage", used: 300, size: 1000 });
  expect(after.events.some((event) => event.kind === "message" && (event.payload as { text?: string }).text === "/compact")).toBe(false);

  const afterUsage = await kernel!.rpc.dispatch("plugin.usage.get", {
    instanceId: INSTANCE, threadId,
  }) as { usage?: { contextTokens: number; contextWindow: number; eventSeq: number } };
  expect(afterUsage.usage).toMatchObject({ contextTokens: 300, contextWindow: 1000 });
  expect(afterUsage.usage!.eventSeq).toBeGreaterThan(beforeUsage.usage!.eventSeq);
}, 60_000);

test("turns.compact rejects when the existing session does not advertise compact, with no prompt or session side effect", async () => {
  await boot("no-compact");
  const threadId = await createWarmThread();
  const before = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  const beforeCalls = calls().length;
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }))
    .rejects.toMatchObject({ code: "compact-unsupported" });
  expect(prompts()).toEqual([[{ type: "text", text: "hello" }]]);
  expect(calls().length).toBe(beforeCalls);
  expect(countMethod("session/new")).toBe(1);
  const after = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  expect(after.events).toHaveLength(before.events.length);
}, 60_000);

test("turns.compact rejects a cold thread without spawning a session or writing an event", async () => {
  await boot();
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE, kind: "session", agent: "mock", workspace: "home", title: "Cold compact thread",
  }) as { thread: { id: string } };
  const before = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId: created.thread.id, limit: 200,
  }) as { events: unknown[] };
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId: created.thread.id }))
    .rejects.toMatchObject({ code: "compact-unsupported" });
  expect(prompts()).toEqual([]);
  expect(countMethod("session/new")).toBe(0);
  const after = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId: created.thread.id, limit: 200,
  }) as { events: unknown[] };
  expect(after.events).toHaveLength(before.events.length);
}, 60_000);

test("turns.compact rejects while a turn is in progress without sending compact or changing state", async () => {
  await boot();
  const releaseFile = `${recordFile}.release`;
  const release = () => writeFileSync(releaseFile, "release\n");
  const threadId = await createWarmThread();
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE, threadId, text: "hold", requestId: "hold-1",
  }) as { turn: { id: string } };
  await waitForPromptCount(2);
  try {
    const before = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId, limit: 200,
    }) as { events: unknown[] };
    await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }))
      .rejects.toMatchObject({ code: "runtime-busy" });
    const inProgressPrompts = prompts();
    expect(inProgressPrompts).toHaveLength(2);
    expect(inProgressPrompts[0]).toEqual([{ type: "text", text: "hello" }]);
    expect(inProgressPrompts[1]?.[0]?.text).toContain("hold");
    expect(inProgressPrompts.flat().some((block) => block.text?.includes("/compact"))).toBe(false);
    expect(countMethod("session/new")).toBe(1);
    expect(countMethod("session/cancel")).toBe(0);
    release();
    await waitTerminal(threadId, sent.turn.id);
    const after = await kernel!.rpc.dispatch("threads.timeline.get", {
      instanceId: INSTANCE, threadId, limit: 200,
    }) as { events: unknown[] };
    expect(after.events.length).toBeGreaterThanOrEqual(before.events.length);
    expect(prompts()).toEqual(inProgressPrompts);
  } finally {
    release();
  }
}, 60_000);

test("turns.compact reports an engine error without appending usage or a fake message", async () => {
  await boot("fail-compact");
  const threadId = await createWarmThread();
  const before = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  const beforeUsage = await kernel!.rpc.dispatch("plugin.usage.get", {
    instanceId: INSTANCE, threadId,
  }) as { usage?: { contextTokens: number; contextWindow: number; eventSeq: number } };
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId })).rejects.toBeDefined();
  expect(prompts()).toEqual([[{ type: "text", text: "hello" }], [{ type: "text", text: "/compact" }]]);
  expect(countMethod("session/new")).toBe(1);
  const after = await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE, threadId, limit: 200,
  }) as { events: unknown[] };
  expect(after.events).toHaveLength(before.events.length);
  const afterUsage = await kernel!.rpc.dispatch("plugin.usage.get", {
    instanceId: INSTANCE, threadId,
  }) as { usage?: { contextTokens: number; contextWindow: number; eventSeq: number } };
  expect(afterUsage.usage).toEqual(beforeUsage.usage);
}, 60_000);

test("turns.compact rejects a remote execution target without touching the local warm session", async () => {
  await boot();
  const threadId = await createWarmThread();
  await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE, threadId, target: { agent: "mock", executionInstanceId: "instance-b" },
  });
  const beforeCalls = calls().length;
  await expect(dispatchRaw("turns.compact", { instanceId: INSTANCE, threadId }))
    .rejects.toMatchObject({ code: "remote-unavailable" });
  expect(calls().length).toBe(beforeCalls);
  expect(prompts()).toEqual([[{ type: "text", text: "hello" }]]);
  expect(countMethod("session/new")).toBe(1);
}, 60_000);
