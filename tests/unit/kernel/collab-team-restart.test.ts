import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";

const INSTANCE = "local-uuid";

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;
type Envelope = {
  id: string;
  sourceThreadId: string;
  sourceTitle: string;
  sourceKind: string;
  targetThreadId: string;
  targetTitle: string;
  targetKind: string;
  mode: string;
  status: string;
  correlationId: string;
  parentEnvelopeId?: string;
  depth: number;
  autoReturn: boolean;
  summary: string;
  targetTurnId?: string;
  replyText?: string;
  settledAt?: string;
};

interface PromptRecord {
  role: string;
  threadId: string;
  turnId?: string;
  text: string;
  phase: "start" | "end";
}

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function cleanupRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function bootKernel(root: string, createEngine: () => RuntimeEngineLike): Promise<Booted> {
  return await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: { createEngine },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
}

async function createThread(kernel: Booted, title: string, botId: string): Promise<string> {
  const created = await kernel.rpc.dispatch("threads.create", {
    instanceId: INSTANCE,
    kind: "direct",
    agent: "codex",
    botId,
    workspace: "home",
    title,
  }) as { thread: { id: string } };
  return created.thread.id;
}

async function collab(kernel: Booted, name: string, input: Record<string, unknown>): Promise<any> {
  return kernel.rpc.dispatch(name, { instanceId: INSTANCE, ...input });
}

async function getEnvelope(kernel: Booted, id: string): Promise<Envelope> {
  return (await collab(kernel, "plugin.collab.get", { envelopeId: id })).envelope as Envelope;
}

async function listCorrelation(kernel: Booted, correlationId: string, limit = 50): Promise<Envelope[]> {
  return (await collab(kernel, "plugin.collab.list", { correlationId, limit })).envelopes as Envelope[];
}

let root = "";
let instance: Booted;
let prompts: PromptRecord[] = [];

async function bootHarness(createEngine: () => RuntimeEngineLike): Promise<void> {
  root = tempRoot("xacpx-collab-team-");
  prompts = [];
  instance = await bootKernel(root, createEngine);
}

async function teardown(): Promise<void> {
  await instance.stop();
  await cleanupRoot(root);
}

beforeEach(async () => {
  await bootHarness(() => ({
    start() {},
    async dispose() {},
    async prompt() { return { text: "ok" }; },
    async cancel() { return { cancelled: true, message: "cancelled" }; },
  }));
});

afterEach(async () => {
  await teardown();
});

describe("collab team concurrency baseline", () => {
  test("keeps B1 running, runs C in parallel while B2 waits, and returns each task once to Lead A", async () => {
    const known = new Map<string, "A" | "B" | "C">();
    let b1Calls = 0;
    let b2Calls = 0;
    let cCalls = 0;
    let aCalls = 0;
    let cancels = 0;
    let releaseB1: (() => void) | undefined;
    const b1Gate = new Promise<void>((resolve) => { releaseB1 = resolve; });
    let resolveB1Started: (() => void) | undefined;
    const b1Started = new Promise<void>((resolve) => { resolveB1Started = resolve; });

    const createEngine = () => ({
      start() {},
      async dispose() {},
      async prompt(input: EnginePromptInput) {
        const threadId = input.logicalSessionId?.split(":")[0] ?? "";
        const turnId = input.interactionId?.split(":")[1];
        const role = known.get(threadId) ?? "unknown";
        prompts.push({ role, threadId, ...(turnId ? { turnId } : {}), text: input.text, phase: "start" });
        if (role === "B") {
          if (input.text.includes("summary: TASK-B1")) {
            b1Calls += 1;
            resolveB1Started?.();
            await b1Gate;
            prompts.push({ role, threadId, text: input.text, phase: "end" });
            return { text: "B1-RESULT" };
          }
          if (input.text.includes("summary: TASK-B2")) {
            b2Calls += 1;
            prompts.push({ role, threadId, text: input.text, phase: "end" });
            return { text: "B2-RESULT" };
          }
          throw new Error(`unexpected B prompt: ${input.text}`);
        }
        if (role === "C") {
          cCalls += 1;
          prompts.push({ role, threadId, text: input.text, phase: "end" });
          return { text: "C-RESULT" };
        }
        if (role === "A") {
          aCalls += 1;
          return { text: `LEAD-ACK-${aCalls}` };
        }
        throw new Error(`unexpected prompt role ${role}: ${input.text}`);
      },
      async cancel() {
        cancels += 1;
        return { cancelled: true, message: "cancelled" };
      },
    }) as unknown as RuntimeEngineLike;

    await teardown();
    await bootHarness(createEngine);

    const a = await createThread(instance, "Lead A", "lead-a");
    const b = await createThread(instance, "Worker B", "worker-b");
    const c = await createThread(instance, "Worker C", "worker-c");
    known.set(a, "A"); known.set(b, "B"); known.set(c, "C");

    const b1 = (await collab(instance, "plugin.collab.delegate", {
      sourceThreadId: a, targetThreadId: b, task: "TASK-B1", correlationId: "corr-team", autoReturn: true,
    })).envelope as Envelope;
    expect(b1.status).toBe("running");
    expect(b1.targetTurnId).toBeString();
    await b1Started;

    const b2 = (await collab(instance, "plugin.collab.delegate", {
      sourceThreadId: a, targetThreadId: b, task: "TASK-B2", correlationId: "corr-team", autoReturn: true,
    })).envelope as Envelope;
    expect(b2.status).toBe("running");
    expect(b2.targetTurnId).toBeString();

    // B is busy with B1; B2 must wait in FIFO order instead of starting.
    await Bun.sleep(60);
    expect(b1Calls).toBe(1);
    expect(b2Calls).toBe(0);

    const cTask = (await collab(instance, "plugin.collab.delegate", {
      sourceThreadId: a, targetThreadId: c, task: "TASK-C", correlationId: "corr-team", autoReturn: true,
    })).envelope as Envelope;
    expect(cTask.targetTurnId).toBeString();

    // C must finish and auto-return to A while B1 is still blocked: claim skipped
    // the busy B member and picked C instead of stalling the tick.
    await waitFor(
      () => prompts.some((entry) => entry.role === "A" && entry.phase === "start" && entry.text.includes("C-RESULT")),
      "Lead A to receive C's result while B1 is still busy",
    );
    expect(b1Calls).toBe(1);
    expect(b2Calls).toBe(0);
    expect(cCalls).toBe(1);
    expect(cancels).toBe(0);
    expect(prompts.some((entry) => entry.role === "B" && entry.phase === "end")).toBe(false);

    releaseB1?.();

    await waitFor(
      () => prompts.some((entry) => entry.role === "B" && entry.phase === "end" && entry.text.includes("TASK-B2")),
      "B2 to run after B1 completes",
    );
    await waitFor(
      async () => {
        const envelopes = await listCorrelation(instance, "corr-team");
        return envelopes.length === 6 && envelopes.every((entry) => entry.status === "completed");
      },
      "all six delegate/return envelopes to settle",
    );

    expect(b1Calls).toBe(1);
    expect(b2Calls).toBe(1);
    expect(cCalls).toBe(1);
    expect(cancels).toBe(0);

    // FIFO: B1 ran to completion before B2 started, and B2 ran exactly once.
    const bStarts = prompts.filter((entry) => entry.role === "B" && entry.phase === "start");
    expect(bStarts).toHaveLength(2);
    expect(bStarts[0]?.text).toContain("summary: TASK-B1");
    expect(bStarts[1]?.text).toContain("summary: TASK-B2");
    const b1EndIndex = prompts.findIndex((entry) => entry.role === "B" && entry.phase === "end" && entry.text.includes("summary: TASK-B1"));
    const b2StartIndex = prompts.findIndex((entry) => entry.role === "B" && entry.phase === "start" && entry.text.includes("summary: TASK-B2"));
    expect(b1EndIndex).toBeGreaterThan(-1);
    expect(b2StartIndex).toBeGreaterThan(b1EndIndex);

    const envelopes = await listCorrelation(instance, "corr-team");
    const delegates = envelopes.filter((entry) => entry.mode === "delegate");
    const returns = envelopes.filter((entry) => entry.parentEnvelopeId);
    expect(delegates).toHaveLength(3);
    expect(returns).toHaveLength(3);

    const expected = [
      { task: "TASK-B1", result: "B1-RESULT", target: b },
      { task: "TASK-B2", result: "B2-RESULT", target: b },
      { task: "TASK-C", result: "C-RESULT", target: c },
    ];
    const leadPrompts = prompts.filter((entry) => entry.role === "A" && entry.phase === "start");
    expect(leadPrompts).toHaveLength(3);
    expect(new Set(leadPrompts.map((entry) => entry.turnId)).size).toBe(3);

    for (const item of expected) {
      const delegate = delegates.find((entry) => entry.summary === item.task);
      if (!delegate) throw new Error(`missing delegate envelope for ${item.task}`);
      expect(delegate).toMatchObject({
        sourceThreadId: a,
        targetThreadId: item.target,
        status: "completed",
        replyText: item.result,
        autoReturn: true,
        correlationId: "corr-team",
      });
      expect(delegate.settledAt).toBeDefined();
      expect(delegate.targetTurnId).toBeString();

      const matchingReturns = returns.filter((entry) => entry.parentEnvelopeId === delegate.id);
      expect(matchingReturns).toHaveLength(1);
      const reply = matchingReturns[0]!;
      expect(reply).toMatchObject({
        sourceThreadId: item.target,
        targetThreadId: a,
        mode: "message",
        depth: delegate.depth + 1,
        autoReturn: false,
        status: "completed",
        correlationId: "corr-team",
      });
      expect(reply.replyText).toStartWith("LEAD-ACK-");
      expect(reply.targetTurnId).toBeString();

      // Every task identity comes back to Lead A exactly once, tied to the
      // return envelope's own target turn (not a later conversation-memory copy).
      const received = leadPrompts.filter((entry) => entry.turnId === reply.targetTurnId);
      expect(received).toHaveLength(1);
      expect(received[0]?.text).toContain("[COLLAB RESULT]");
      expect(received[0]?.text).toContain(`Envelope: ${delegate.id}`);
      expect(received[0]?.text).toContain(item.result);
      expect(received[0]?.text).toContain("corr-team");
    }
  });
});

describe("collab delegate restart association", () => {
  test("recovers the persisted targetTurnId envelope after restart, injects context, settles once and auto-returns once", async () => {
    const known = new Map<string, "A" | "B" | "C">();
    let aCalls = 0;
    let bCalls = 0;
    const createEngine = () => ({
      start() {},
      async dispose() {},
      async prompt(input: EnginePromptInput) {
        const threadId = input.logicalSessionId?.split(":")[0] ?? "";
        const turnId = input.interactionId?.split(":")[1];
        const role = known.get(threadId) ?? "unknown";
        prompts.push({ role, threadId, ...(turnId ? { turnId } : {}), text: input.text, phase: "start" });
        if (role === "B") {
          bCalls += 1;
          prompts.push({ role, threadId, text: input.text, phase: "end" });
          return { text: "RESTART-B2-RESULT" };
        }
        if (role === "A") {
          aCalls += 1;
          return { text: `LEAD-ACK-${aCalls}` };
        }
        throw new Error(`unexpected prompt role ${role}: ${input.text}`);
      },
      async cancel() { return { cancelled: true, message: "cancelled" }; },
    }) as unknown as RuntimeEngineLike;

    await teardown();
    await bootHarness(createEngine);

    const a = await createThread(instance, "Restart Lead", "restart-lead");
    const b = await createThread(instance, "Restart Worker B", "restart-b");
    const c = await createThread(instance, "Restart Other C", "restart-c");
    known.set(a, "A"); known.set(b, "B"); known.set(c, "C");

    const paused = await instance.rpc.dispatch("turns.queue.pause", {
      instanceId: INSTANCE, threadId: b, paused: true,
    }) as { paused: boolean };
    expect(paused.paused).toBe(true);

    const delegated = (await collab(instance, "plugin.collab.delegate", {
      sourceThreadId: a,
      targetThreadId: b,
      task: "RESTART-B2",
      correlationId: "corr-restart",
      autoReturn: true,
    })).envelope as Envelope;
    expect(delegated.status).toBe("running");
    expect(delegated.targetTurnId).toBeString();
    const targetTurnId = delegated.targetTurnId!;

    await Bun.sleep(60);
    expect(bCalls).toBe(0);
    const queued = await instance.rpc.dispatch("turns.queue.list", {
      instanceId: INSTANCE, threadId: b,
    }) as { paused: boolean; items: Array<{ turnId: string; state: string }> };
    expect(queued.paused).toBe(true);
    expect(queued.items.some((item) => item.turnId === targetTurnId && item.state === "queued")).toBe(true);

    // Normal unload of the isolated kernel; only SQLite survives.
    await instance.stop();

    // Seed decoys that share the target turn id but must never be picked:
    // another instance, another target thread, and an already-terminal record.
    const db = new Database(join(root, "plugin-data", "plugin-collab-bus", "collab.sqlite"));
    try {
      const insertClone = (id: string, overrides: { instanceId: string; targetThreadId: string; status: string; summary: string; correlationId: string; createdAt: string }) => {
        db.run(
          `INSERT INTO collab_envelopes (
             id, instance_id, source_thread_id, source_title, source_kind,
             target_thread_id, target_title, target_kind, mode, status, correlation_id,
             parent_envelope_id, depth, auto_return, round, max_rounds, verdict, summary,
             target_turn_id, reply_text, created_at, updated_at, settled_at
           )
           SELECT ?, ?, source_thread_id, source_title, source_kind,
             ?, target_title, target_kind, mode, ?, ?, parent_envelope_id, depth, 1,
             round, max_rounds, verdict, ?, target_turn_id, reply_text, ?, ?, NULL
           FROM collab_envelopes WHERE id = ?`,
          [id, overrides.instanceId, overrides.targetThreadId, overrides.status, overrides.correlationId,
            overrides.summary, overrides.createdAt, overrides.createdAt, delegated.id],
        );
      };
      insertClone("decoy-other-instance", {
        instanceId: "other-instance", targetThreadId: b, status: "running",
        summary: "DECOY OTHER INSTANCE", correlationId: "corr-decoy-other", createdAt: "2020-01-01T00:00:00.000Z",
      });
      insertClone("decoy-other-thread", {
        instanceId: INSTANCE, targetThreadId: c, status: "running",
        summary: "DECOY OTHER THREAD", correlationId: "corr-decoy-thread", createdAt: "2020-01-01T00:00:01.000Z",
      });
      insertClone("decoy-terminal", {
        instanceId: INSTANCE, targetThreadId: b, status: "completed",
        summary: "DECOY TERMINAL", correlationId: "corr-decoy-terminal", createdAt: "2020-01-01T00:00:02.000Z",
      });
    } finally {
      db.close();
    }

    // Reboot the isolated kernel on the same SQLite database. The queue pause
    // must survive, so the queued target turn waits until the explicit resume.
    instance = await bootKernel(root, createEngine);
    await Bun.sleep(80);
    expect(bCalls).toBe(0);
    const stillPaused = await instance.rpc.dispatch("turns.queue.list", {
      instanceId: INSTANCE, threadId: b,
    }) as { paused: boolean };
    expect(stillPaused.paused).toBe(true);

    await instance.rpc.dispatch("turns.queue.pause", {
      instanceId: INSTANCE, threadId: b, paused: false,
    });

    await waitFor(() => bCalls === 1 && prompts.some((entry) => entry.role === "B" && entry.phase === "end"), "queued B delegate to run after resume");

    // The recovered turn still receives the durable envelope's collab context.
    const bPrompt = prompts.find((entry) => entry.role === "B" && entry.phase === "start");
    expect(bPrompt?.text).toContain("[COLLAB CONTEXT]");
    expect(bPrompt?.text).toContain("from: Restart Lead (");
    expect(bPrompt?.text).toContain("mode: delegate");
    expect(bPrompt?.text).toContain("correlation: corr-restart");
    expect(bPrompt?.text).toContain("summary: RESTART-B2");
    expect(bPrompt?.text).toContain("RESTART-B2");
    expect(bPrompt?.text).not.toContain("DECOY");

    await waitFor(
      async () => (await getEnvelope(instance, delegated.id)).status === "completed",
      "recovered delegate envelope to settle",
      2_500,
    );

    const settledDelegate = await getEnvelope(instance, delegated.id);
    expect(settledDelegate).toMatchObject({
      id: delegated.id,
      status: "completed",
      replyText: "RESTART-B2-RESULT",
      targetTurnId,
      autoReturn: true,
    });
    expect(settledDelegate.settledAt).toBeDefined();

    await waitFor(
      async () => {
        const envelopes = await listCorrelation(instance, "corr-restart");
        const returned = envelopes.find((entry) => entry.parentEnvelopeId === delegated.id);
        return !!returned && returned.status === "completed";
      },
      "autoReturn envelope to settle on Lead A",
    );

    const corrEnvelopes = await listCorrelation(instance, "corr-restart");
    expect(corrEnvelopes).toHaveLength(2);
    const returned = corrEnvelopes.find((entry) => entry.parentEnvelopeId === delegated.id);
    expect(returned).toMatchObject({
      sourceThreadId: b,
      targetThreadId: a,
      mode: "message",
      depth: delegated.depth + 1,
      autoReturn: false,
      status: "completed",
      correlationId: "corr-restart",
      replyText: "LEAD-ACK-1",
    });
    expect(returned?.targetTurnId).toBeString();

    // Lead A receives exactly one return prompt for this task identity.
    const leadPrompts = prompts.filter((entry) => entry.role === "A" && entry.phase === "start");
    expect(leadPrompts).toHaveLength(1);
    expect(leadPrompts[0]?.turnId).toBe(returned?.targetTurnId);
    expect(leadPrompts[0]?.text).toContain("[COLLAB RESULT]");
    expect(leadPrompts[0]?.text).toContain(`Envelope: ${delegated.id}`);
    expect(leadPrompts[0]?.text).toContain("RESTART-B2-RESULT");
    expect(leadPrompts[0]?.text).toContain("corr-restart");

    // Decoys still belong to their own rows; the wrong-instance/wrong-thread
    // records were never settled by this turn, and the terminal one was not
    // auto-returned a second time.
    const decoyOtherThread = await getEnvelope(instance, "decoy-other-thread");
    expect(decoyOtherThread.status).toBe("running");
    expect(decoyOtherThread.replyText).toBeUndefined();
    expect(decoyOtherThread.settledAt).toBeUndefined();
    const decoyTerminal = await getEnvelope(instance, "decoy-terminal");
    expect(decoyTerminal.status).toBe("completed");
    expect(decoyTerminal.replyText).toBeUndefined();
    expect(decoyTerminal.settledAt).toBeUndefined();

    // A late duplicate after-turn for the same turn must not create a second
    // return envelope or touch the already-settled delegate.
    await (instance as unknown as {
      parallel(name: string, event: Record<string, unknown>): Promise<void>;
    }).parallel("thread/after-turn", {
      threadId: b,
      turnId: targetTurnId,
      workItemId: "late-work-item",
      attemptId: "late-attempt",
      memberId: "late-member",
      clearEpoch: 0,
      attemptGeneration: 1,
      status: "completed",
      text: "RESTART-B2-RESULT",
    });
    await Bun.sleep(120);
    expect(await listCorrelation(instance, "corr-restart")).toHaveLength(2);
    expect(prompts.filter((entry) => entry.role === "A" && entry.phase === "start")).toHaveLength(1);
    expect(prompts.filter((entry) => entry.role === "B" && entry.phase === "start")).toHaveLength(1);
    expect(await getEnvelope(instance, delegated.id)).toMatchObject({
      status: "completed",
      replyText: "RESTART-B2-RESULT",
    });

    await instance.stop();
    const verifyDb = new Database(join(root, "plugin-data", "plugin-collab-bus", "collab.sqlite"), { readonly: true });
    try {
      const otherInstance = verifyDb.query(
        "SELECT status, reply_text, settled_at FROM collab_envelopes WHERE id = 'decoy-other-instance'",
      ).get();
      expect(otherInstance).toEqual({ status: "running", reply_text: null, settled_at: null });
    } finally {
      verifyDb.close();
    }
  }, 15_000);
});
