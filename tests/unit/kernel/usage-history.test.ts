import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import type { DbSession } from "../../../src/threads/db.js";

const INSTANCE = "local-uuid";

function fakeEngine() {
  return {
    start() {},
    async dispose() {},
    async prompt(input: EnginePromptInput) {
      void input;
      return { text: "ok" };
    },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  } satisfies RuntimeEngineLike;
}

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;

let root = "";
let instance: Booted;

async function bootFresh(): Promise<Booted> {
  root = mkdtempSync(join(tmpdir(), "xacpx-wave22-usage-"));
  instance = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine: () => fakeEngine() },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
  return instance;
}

async function stop(): Promise<void> {
  await instance.stop();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

async function rpc(name: string, input: Record<string, unknown> = {}): Promise<any> {
  return instance.rpc.dispatch(name, input);
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function at(day: string): string {
  return `${day}T12:00:00.000Z`;
}

async function createThreadWithAgent(title: string, agent: string): Promise<string> {
  const created = (await instance.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "direct",
    agent,
    botId: `${agent}-bot`,
    workspace: "home",
    title,
  })) as { thread: { id: string }; members: Array<{ id: string }> };
  return created.thread.id;
}

function directDb(): { transaction: Booted["threads"]["db"]["transaction"] } {
  return instance.threads.db;
}

let seqCounter = 1000;

function ensureTurn(session: DbSession, threadId: string, turnId: string, createdAt: string): void {
  session.run(
    `INSERT OR IGNORE INTO turns (id, thread_id, kind, status, request_id, clear_epoch, created_at, updated_at)
     VALUES (?, ?, 'prompt', 'completed', ?, 0, ?, ?)`,
    [turnId, threadId, `req-${turnId}`, createdAt, createdAt],
  );
}

function insertUsageEvent(
  session: DbSession,
  input: {
    threadId: string;
    turnId?: string | null;
    workItemId?: string | null;
    createdAt: string;
    payload: unknown;
    rawPayload?: string;
  },
): void {
  if (input.turnId) ensureTurn(session, input.threadId, input.turnId, input.createdAt);
  seqCounter += 1;
  const payloadJson = input.rawPayload ?? JSON.stringify({ stream: input.payload });
  session.run(
    `INSERT INTO events (seq, thread_id, turn_id, work_item_id, kind, actor, payload_json, created_at)
     VALUES (?, ?, ?, ?, 'trace', 'system', ?, ?)`,
    [seqCounter, input.threadId, input.turnId ?? null, input.workItemId ?? null, payloadJson, input.createdAt],
  );
}

function usagePayload(parts: {
  used?: number;
  breakdown?: Record<string, unknown>;
  cost?: { amount?: number; currency?: string };
  driver?: string;
  model?: string;
}): Record<string, unknown> {
  return {
    type: "prompt.usage",
    used: parts.used ?? 0,
    size: 200_000,
    ...(parts.breakdown ? { breakdown: parts.breakdown } : {}),
    ...(parts.cost ? { cost: parts.cost } : {}),
    ...(parts.driver ? { driver: parts.driver } : {}),
    ...(parts.model ? { model: parts.model } : {}),
  };
}

function firstWorkItemId(threadId: string): string {
  return instance.threads.db.transaction((session) => {
    const row = session.get<{ id: string }>(
      "SELECT id FROM work_items WHERE thread_id = ? ORDER BY created_at, id LIMIT 1",
      [threadId],
    );
    return row?.id ?? "";
  }, "deferred");
}

async function sendTurn(threadId: string, text: string): Promise<string> {
  const sent = (await instance.rpc.dispatch("turns.send", {
    instanceId: INSTANCE,
    threadId,
    text,
    requestId: `req-${Date.now()}-${Math.random()}`,
  })) as { turn: { id: string } };
  for (let i = 0; i < 400; i += 1) {
    const run = (await instance.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE,
      threadId,
      runId: sent.turn.id,
    })) as { turn: { state: string } };
    if (run.turn.state === "terminal") break;
    await Bun.sleep(5);
  }
  return sent.turn.id;
}

beforeEach(async () => {
  seqCounter = 1000;
  await bootFresh();
});

afterEach(async () => {
  await stop();
});

describe("wave22 usage history", () => {
  test("empty database returns zeros and empty arrays", async () => {
    const result = await rpc("plugin.usage.history", { instanceId: INSTANCE });
    expect(result.todayKey).toBe(todayKey());
    expect(result.range).toBe("30d");
    expect(result.summary).toMatchObject({
      totalTokens: 0,
      inputTokens: 0,
      cacheHitRate: 0,
      totalCostUsd: 0,
      turnCount: 0,
      threadCount: 0,
      todayTokens: 0,
    });
    expect(result.summary.currencies).toEqual({});
    expect(result.daily).toEqual([]);
    expect(result.byAgent).toEqual([]);
    expect(result.byModel).toEqual([]);
    expect(result.byThread).toEqual([]);
  });

  test("non-local instanceId is rejected", async () => {
    await expect(rpc("plugin.usage.history", { instanceId: "other-instance" })).rejects.toMatchObject({ code: "instance-mismatch" });
  });

  test("same-turn streaming usage rows dedupe to the latest seq only", async () => {
    const threadId = await createThreadWithAgent("Dedupe thread", "codex");
    const turnId = await sendTurn(threadId, "hello");
    const workItemId = firstWorkItemId(threadId);
    const day = todayKey();
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId, turnId, workItemId, createdAt: at(day),
        payload: usagePayload({ used: 500, breakdown: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } }),
      });
      insertUsageEvent(session, {
        threadId, turnId, workItemId, createdAt: at(day),
        payload: usagePayload({ used: 900, breakdown: { inputTokens: 300, outputTokens: 100, cachedReadTokens: 40, totalTokens: 440 } }),
      });
      insertUsageEvent(session, {
        threadId, turnId: null, workItemId: null, createdAt: at(day),
        payload: usagePayload({ used: 10, breakdown: { inputTokens: 10, outputTokens: 5 } }),
      });
    });
    const result = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all" });
    // Latest turn row (440) + independent row (10+5=15 fallback) = 455; turnCount counts 2 logical turns.
    expect(result.summary.totalTokens).toBe(455);
    expect(result.summary.inputTokens).toBe(310);
    expect(result.summary.outputTokens).toBe(105);
    expect(result.summary.turnCount).toBe(2);
    expect(result.summary.threadCount).toBe(1);
  });

  test("aggregates across days, drivers and models with currencies and today tokens", async () => {
    const codexThread = await createThreadWithAgent("Codex thread", "codex");
    const claudeThread = await createThreadWithAgent("Claude thread", "claude");
    const today = todayKey();
    const oldDay = daysAgo(10);
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId: codexThread, turnId: "turn-a", createdAt: at(oldDay),
        payload: usagePayload({ driver: "codex", model: "gpt-5", breakdown: { inputTokens: 1000, outputTokens: 500, cachedReadTokens: 250, totalTokens: 1750 }, cost: { amount: 0.5, currency: "USD" } }),
      });
      insertUsageEvent(session, {
        threadId: codexThread, turnId: "turn-b", createdAt: at(today),
        payload: usagePayload({ driver: "codex", model: "gpt-5", breakdown: { inputTokens: 800, outputTokens: 200, cachedReadTokens: 200, cachedWriteTokens: 50, totalTokens: 1250 }, cost: { amount: 0.25 } }),
      });
      insertUsageEvent(session, {
        threadId: claudeThread, turnId: "turn-c", createdAt: at(today),
        payload: usagePayload({ driver: "claude", model: "sonnet", breakdown: { inputTokens: 600, outputTokens: 400, totalTokens: 1000 }, cost: { amount: 3, currency: "EUR" } }),
      });
    });
    const all = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all" });
    expect(all.summary.totalTokens).toBe(4000);
    expect(all.summary.inputTokens).toBe(2400);
    expect(all.summary.cachedReadTokens).toBe(450);
    expect(all.summary.cacheHitRate).toBe(15.8);
    expect(all.summary.totalCostUsd).toBe(0.75);
    expect(all.summary.currencies).toEqual({ USD: 0.75, EUR: 3 });
    expect(all.summary.todayTokens).toBe(2250);
    expect(all.summary.todayCostUsd).toBe(0.25);
    expect(all.summary.turnCount).toBe(3);
    expect(all.summary.threadCount).toBe(2);
    expect(all.daily.map((d: any) => d.day)).toEqual([oldDay, today]);
    expect(all.byAgent.map((a: any) => a.driver)).toEqual(["codex", "claude"]);
    expect(all.byAgent[0].todayTokens).toBe(1250);
    expect(all.byModel.map((m: any) => `${m.driver}/${m.model}`)).toContain("codex/gpt-5");
    expect(all.byThread[0].threadId).toBe(codexThread);
    expect(all.byThread[0].title).toBe("Codex thread");
  });

  test("range filters summary while daily keeps full history; day drill-down scopes aggregates", async () => {
    const threadId = await createThreadWithAgent("Range thread", "codex");
    const today = todayKey();
    const twoDaysAgo = daysAgo(2);
    const fortyDaysAgo = daysAgo(40);
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId, turnId: "t-old", createdAt: at(fortyDaysAgo),
        payload: usagePayload({ driver: "codex", breakdown: { inputTokens: 100, outputTokens: 0, totalTokens: 100 } }),
      });
      insertUsageEvent(session, {
        threadId, turnId: "t-recent", createdAt: at(twoDaysAgo),
        payload: usagePayload({ driver: "codex", breakdown: { inputTokens: 200, outputTokens: 0, totalTokens: 200 } }),
      });
      insertUsageEvent(session, {
        threadId, turnId: "t-today", createdAt: at(today),
        payload: usagePayload({ driver: "codex", breakdown: { inputTokens: 300, outputTokens: 0, totalTokens: 300 } }),
      });
    });
    const week = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "7d" });
    expect(week.summary.totalTokens).toBe(500);
    expect(week.summary.todayTokens).toBe(300);
    expect(week.daily.map((d: any) => d.day)).toEqual([fortyDaysAgo, twoDaysAgo, today]);
    const todayOnly = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "today" });
    expect(todayOnly.summary.totalTokens).toBe(300);
    expect(todayOnly.daily).toHaveLength(3);
    const drill = await rpc("plugin.usage.history", { instanceId: INSTANCE, day: twoDaysAgo });
    expect(drill.range).toBe("day");
    expect(drill.selectedDay).toBe(twoDaysAgo);
    expect(drill.summary.totalTokens).toBe(200);
    expect(drill.byAgent[0].totalTokens).toBe(200);
    expect(drill.daily.map((d: any) => d.day)).toEqual([fortyDaysAgo, twoDaysAgo, today]);

    // Past-day drill-down must not surface today-only drivers as byAgent rows:
    // todayTokens may annotate in-scope rows, never create a new one.
    const todayOnlyThread = await createThreadWithAgent("Today only", "claude");
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId: todayOnlyThread, turnId: "t-today-only", createdAt: at(today),
        payload: usagePayload({ driver: "claude", breakdown: { inputTokens: 999, outputTokens: 0, totalTokens: 999 } }),
      });
    });
    const pastDrill = await rpc("plugin.usage.history", { instanceId: INSTANCE, day: twoDaysAgo });
    expect(pastDrill.byAgent.map((row: any) => row.driver)).toEqual(["codex"]);
    expect(pastDrill.byAgent[0].totalTokens).toBe(200);
    expect(pastDrill.byModel.map((row: any) => row.driver)).toEqual(["codex"]);
    expect(pastDrill.byThread.map((row: any) => row.threadId)).toEqual([threadId]);
    expect(pastDrill.daily.map((d: any) => d.day)).toEqual([fortyDaysAgo, twoDaysAgo, today]);
    await expect(rpc("plugin.usage.history", { instanceId: INSTANCE, day: "2026-02-30" })).rejects.toMatchObject({ code: "invalid-day" });
    await expect(rpc("plugin.usage.history", { instanceId: INSTANCE, day: "10-01-2026" })).rejects.toMatchObject({ code: "invalid-day" });
  });

  test("driver filter and byThread limit apply", async () => {
    const first = await createThreadWithAgent("First", "codex");
    const second = await createThreadWithAgent("Second", "claude");
    const third = await createThreadWithAgent("Third", "codex");
    const today = todayKey();
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, { threadId: first, turnId: "a", createdAt: at(today), payload: usagePayload({ driver: "codex", breakdown: { inputTokens: 900, totalTokens: 900 } }) });
      insertUsageEvent(session, { threadId: second, turnId: "b", createdAt: at(today), payload: usagePayload({ driver: "claude", breakdown: { inputTokens: 800, totalTokens: 800 } }) });
      insertUsageEvent(session, { threadId: third, turnId: "c", createdAt: at(today), payload: usagePayload({ driver: "codex", breakdown: { inputTokens: 700, totalTokens: 700 } }) });
    });
    const filtered = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all", driver: "codex" });
    expect(filtered.summary.totalTokens).toBe(1600);
    expect(filtered.summary.todayTokens).toBe(1600);
    expect(filtered.byAgent.map((a: any) => a.driver)).toEqual(["codex"]);
    const limited = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all", limit: 2 });
    expect(limited.byThread).toHaveLength(2);
    expect(limited.byThread[0].totalTokens).toBe(900);
  });

  test("corrupt payloads and invalid numbers are skipped silently", async () => {
    const threadId = await createThreadWithAgent("Corrupt thread", "codex");
    const today = todayKey();
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, { threadId, turnId: "bad-json", createdAt: at(today), rawPayload: "{not json", payload: {} });
      insertUsageEvent(session, {
        threadId, turnId: "bad-numbers", createdAt: at(today),
        payload: usagePayload({ used: 42, breakdown: { inputTokens: -5, outputTokens: "nope" as unknown as number, totalTokens: -1 as unknown as number } }),
      });
      insertUsageEvent(session, {
        threadId, turnId: "good", createdAt: at(today),
        payload: usagePayload({ breakdown: { inputTokens: 120, outputTokens: 30, totalTokens: 150 } }),
      });
    });
    const result = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all" });
    // bad-numbers falls back to used=42 with zero breakdown parts.
    expect(result.summary.totalTokens).toBe(192);
    expect(result.summary.inputTokens).toBe(120);
    expect(result.summary.turnCount).toBe(2);
  });

  test("fractional token counts are treated as absent instead of breaking the RPC", async () => {
    const threadId = await createThreadWithAgent("Fractional thread", "codex");
    const today = todayKey();
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId, turnId: "fractional", createdAt: at(today),
        payload: usagePayload({ breakdown: { inputTokens: 1.5, outputTokens: 0, totalTokens: 3.5 } }),
      });
      insertUsageEvent(session, {
        threadId, turnId: "integral", createdAt: at(today),
        payload: usagePayload({ breakdown: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } }),
      });
    });
    // A single fractional row must not turn the whole response into a SchemaError.
    const result = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all" });
    expect(result.summary.totalTokens).toBe(120);
    expect(result.summary.inputTokens).toBe(100);
    expect(result.summary.outputTokens).toBe(20);
    expect(Number.isInteger(result.summary.totalTokens)).toBe(true);
    expect(result.daily.every((day: any) => Number.isInteger(day.totalTokens))).toBe(true);
  });

  test("overlong driver labels become unknown instead of overflowing the schema", async () => {
    const threadId = await createThreadWithAgent("Long driver thread", "codex");
    const today = todayKey();
    const longDriver = "d".repeat(250);
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId, turnId: "long-driver", createdAt: at(today),
        payload: usagePayload({ driver: longDriver, model: "m".repeat(350), breakdown: { inputTokens: 50, totalTokens: 50 } }),
      });
    });
    const result = await rpc("plugin.usage.history", { instanceId: INSTANCE, range: "all" });
    expect(result.summary.totalTokens).toBe(50);
    expect(result.byAgent).toHaveLength(1);
    expect(result.byAgent[0].driver).toBe("unknown");
    expect(result.byAgent[0].driver.length).toBeGreaterThanOrEqual(1);
    expect(result.byAgent[0].driver.length).toBeLessThanOrEqual(200);
  });

  test("existing plugin.usage.get still returns the latest snapshot", async () => {
    const threadId = await createThreadWithAgent("Legacy thread", "codex");
    const turnId = await sendTurn(threadId, "legacy ping");
    const today = todayKey();
    instance.threads.db.transaction((session) => {
      insertUsageEvent(session, {
        threadId, turnId, createdAt: at(today),
        payload: usagePayload({ used: 1234, breakdown: { inputTokens: 1000, outputTokens: 234, totalTokens: 1234 } }),
      });
    });
    const result = await rpc("plugin.usage.get", { instanceId: INSTANCE, threadId, runId: turnId });
    expect(result.usage.contextTokens).toBe(1234);
    expect(result.usage.inputTokens).toBe(1000);
    expect(result.usage.turnId).toBe(turnId);
  });
});
