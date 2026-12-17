// Minimal handover repro for remote indeterminate recovery (parent da8d9d518).
// Test 1 asserts the DESIRED settlement; on da8d9d518 it FAILS at the stage
// logged as [stage] below. Test 2 (requeue) is the passing control branch.
// Run: bun test tests/unit/kernel/poteto-1018-recovery.test.ts
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(20_000);

import {
  MSG,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
} from "@ganglion/xacpx-relay-protocol";
import { bootXacpxKernel, type BootedXacpxKernel } from "../../../src/kernel/bootstrap";
import type { RemoteSessionTransport } from "../../../src/remote-agent/remote-agent-contract";
import { encodeRemoteSessionEvent } from "../../../src/remote-agent/relay-tunnel-adapter";

const INSTANCE_A = "instance-a";
const INSTANCE_B = "instance-b";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-agent.mjs");

let kernel: BootedXacpxKernel | undefined;
let root = "";
let home = "";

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

interface ControlledRun {
  leaseId: string;
  runId: string;
  payload: Record<string, any>;
  emit(event: Parameters<typeof encodeRemoteSessionEvent>[3]): void;
  finishCancelled(): void;
  finishCompleted(text?: string): void;
}

interface ControlledSession {
  leaseId: string;
  targetInstanceId: string;
  sessionId: string;
  mirrorRoot: string;
  seq: number;
  run?: ControlledRun;
  finished?: boolean;
}

type PromptBehavior = (run: ControlledRun) => Promise<void> | void;

class ControlledTransport implements RemoteSessionTransport {
  readonly requests: Array<{ type: string; payload: any }> = [];
  readonly events = new Set<(payload: RemoteSessionEventPayload) => void>();
  readonly reverse = new Set<(payload: RemoteExecCallPayload) => Promise<unknown>>();
  readonly disconnects = new Set<() => void>();
  readonly sessions = new Map<string, ControlledSession>();
  promptGate?: Promise<void>;
  cancelGate?: Promise<void>;
  autoDoneOnCancel: boolean;
  failCancel: boolean;
  failClose: boolean;
  private runCounter = 0;
  private callCounter = 0;

  constructor(
    private readonly mirrorRoot: string,
    private readonly behavior?: PromptBehavior,
    options: { autoDoneOnCancel?: boolean; failCancel?: boolean; failClose?: boolean } = {},
  ) {
    this.autoDoneOnCancel = options.autoDoneOnCancel ?? true;
    this.failCancel = options.failCancel ?? false;
    this.failClose = options.failClose ?? false;
  }

  async request<T>(type: string, payload: unknown): Promise<T> {
    this.requests.push({ type, payload: payload as any });
    const data = payload as Record<string, any>;
    if (type === MSG.remoteSessionOpen) {
      const leaseId = String(data.leaseId);
      const session: ControlledSession = {
        leaseId,
        targetInstanceId: String(data.targetInstanceId),
        sessionId: `b-${leaseId}`,
        mirrorRoot: this.mirrorRoot,
        seq: 0,
      };
      this.sessions.set(leaseId, session);
      return { sessionId: session.sessionId, agent: data.agent, mirrorRoot: this.mirrorRoot } as T;
    }
    if (type === MSG.remoteSessionPrompt) {
      if (this.promptGate) await this.promptGate;
      const session = this.sessions.get(String(data.leaseId));
      if (!session) throw new Error(`unknown lease ${String(data.leaseId)}`);
      const runId = `run-${++this.runCounter}`;
      const run: ControlledRun = {
        leaseId: session.leaseId,
        runId,
        payload: data,
        emit: (event) => this.emitEvent(session, runId, event),
        finishCancelled: () => this.finishCancelled(session),
        finishCompleted: (text = "remote reply") => {
          if (session.finished) return;
          run.emit({ type: "text_delta", stream: "output", text });
          run.emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } });
        },
      };
      session.run = run;
      session.finished = false;
      session.seq = 0;
      const behavior = this.behavior;
      if (behavior) {
        setTimeout(() => {
          void Promise.resolve(behavior(run)).catch((error) => {
            if (session.finished) return;
            run.emit({ type: "done", result: { status: "failed", error: { message: error instanceof Error ? error.message : String(error) } } });
          });
        }, 0);
      }
      return { accepted: true, runId } as T;
    }
    if (type === MSG.remoteSessionCancel) {
      if (this.cancelGate) await this.cancelGate;
      if (this.failCancel) throw new Error("remote cancel request failed");
      const session = this.sessions.get(String(data.leaseId));
      const run = session?.run;
      if (!session || !run || session.finished) return { ok: true } as T;
      if (data.runId && data.runId !== run.runId) return { ok: true } as T;
      if (this.autoDoneOnCancel) {
        setTimeout(() => this.finishCancelled(session), 0);
      }
      return { ok: true } as T;
    }
    if (type === MSG.remoteSessionClose) {
      if (this.failClose) throw new Error("remote lease close failed");
      const leaseId = String(data.leaseId);
      this.sessions.delete(leaseId);
      return { ok: true } as T;
    }
    return { ok: true } as T;
  }

  onEvent(listener: (payload: RemoteSessionEventPayload) => void): () => void {
    this.events.add(listener);
    return () => this.events.delete(listener);
  }

  onReverseCall(listener: (payload: RemoteExecCallPayload) => Promise<unknown>): () => void {
    this.reverse.add(listener);
    return () => this.reverse.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnects.add(listener);
    return () => this.disconnects.delete(listener);
  }

  emitEvent(session: ControlledSession, runId: string, event: Parameters<typeof encodeRemoteSessionEvent>[3]): void {
    if (session.finished && event.type !== "done" && event.type !== "closed") return;
    if (event.type === "done" || event.type === "closed") session.finished = true;
    const payload = encodeRemoteSessionEvent(session.leaseId, runId, session.seq++, event);
    for (const listener of this.events) listener(payload);
  }

  finishCancelled(session: ControlledSession): void {
    if (!session.run || session.finished) return;
    this.emitEvent(session, session.run.runId, { type: "done", result: { status: "cancelled", stopReason: "cancelled" } });
  }

  async reverseCall(leaseId: string, method: string, params: Record<string, unknown>): Promise<any> {
    let result: unknown;
    for (const listener of this.reverse) {
      result = await listener({ leaseId, callId: `call-${++this.callCounter}`, method, params });
    }
    return result;
  }

  disconnect(): void {
    for (const listener of this.disconnects) listener();
  }

  promptRequests(): Array<{ leaseId: string; interactionId: string; text: string }> {
    return this.requests
      .filter((entry) => entry.type === MSG.remoteSessionPrompt)
      .map((entry) => ({
        leaseId: String(entry.payload.leaseId),
        interactionId: String(entry.payload.interactionId ?? ""),
        text: String(entry.payload.text ?? ""),
      }));
  }
}

async function bootBoundary(options: {
  permissionMode?: "approve-all" | "approve-reads" | "deny-all";
  behavior?: PromptBehavior;
  autoDoneOnCancel?: boolean;
  turnIdleTimeoutSeconds?: number;
  failCancel?: boolean;
  failClose?: boolean;
  elicitationRequestTimeoutMs?: number;
} = {}): Promise<{ transport: ControlledTransport; mirror: string }> {
  root = mkdtempSync(join(tmpdir(), "xacpx-remote-boundaries-"));
  home = join(root, "home");
  const mirror = join(root, "mirror");
  mkdirSync(home, { recursive: true });
  mkdirSync(mirror, { recursive: true });
  const transport = new ControlledTransport(mirror, options.behavior, {
    autoDoneOnCancel: options.autoDoneOnCancel,
    failCancel: options.failCancel,
    failClose: options.failClose,
  });
  const permissionMode = options.permissionMode ?? "approve-all";
  const config = {
    agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT] } },
    transport: {
      permissionMode,
      ...(options.turnIdleTimeoutSeconds !== undefined ? { turnIdleTimeoutSeconds: options.turnIdleTimeoutSeconds } : {}),
    },
    channel: { ownerIds: [] },
    channels: [],
  };
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE_A,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: home }],
    config: config as never,
    runtime: {
      stateDir: join(root, "acp-sessions"),
      durableRootDir: root,
      queueDir: join(root, "runtime-queue"),
      permissionMode,
      sessionInitTimeoutMs: 15_000,
      idleTtlMs: 60_000,
      ...(options.elicitationRequestTimeoutMs !== undefined ? { elicitationRequestTimeoutMs: options.elicitationRequestTimeoutMs } : {}),
    },
    scheduler: { intervalMs: 5, leaseMs: 60_000, maxConcurrent: 2 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
    autoUpdate: false,
    getRemoteTransport: () => transport,
  });
  return { transport, mirror };
}

async function startRemoteThread(
  transport: ControlledTransport,
  token: string,
  options: { settings?: Record<string, unknown> } = {},
): Promise<{ threadId: string; turnId: string }> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE_A, kind: "session", agent: "mock", workspace: "home", title: `Remote ${token}`,
  }) as { thread: { id: string; revision: number } };
  let thread = created.thread;
  if (options.settings) {
    const updated = await kernel!.rpc.dispatch("threads.update", {
      instanceId: INSTANCE_A, threadId: thread.id, settings: options.settings,
    }) as { thread: { id: string; revision: number } };
    thread = updated.thread;
  }
  const switched = await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE_A, threadId: thread.id, expectedRevision: thread.revision,
    target: { agent: "mock", executionInstanceId: INSTANCE_B },
  }) as { thread: { revision: number } };
  expect(switched.thread.revision).toBe(thread.revision + 1);
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE_A, threadId: thread.id, text: token, requestId: `remote-${token}-${Math.random()}`,
  }) as { turn: { id: string } };
  return { threadId: thread.id, turnId: sent.turn.id };
}

async function waitFor<T>(probe: () => T | undefined | false, label: string, attempts = 400): Promise<T> {
  for (let index = 0; index < attempts; index += 1) {
    const value = probe();
    if (value) return value;
    await Bun.sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function waitPromptRun(transport: ControlledTransport, text: string): Promise<{ leaseId: string; interactionId: string; session: ControlledSession; run: ControlledRun }> {
  return await waitFor(() => {
    const request = transport.promptRequests().find((entry) => entry.text === text);
    if (!request) return undefined;
    const session = transport.sessions.get(request.leaseId);
    if (!session?.run) return undefined;
    return { ...request, session, run: session.run };
  }, `remote prompt ${text}`);
}

async function waitTerminal(threadId: string, runId: string, attempts = 600): Promise<void> {
  for (let index = 0; index < attempts; index += 1) {
    const run = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE_A, threadId, runId,
    }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

async function timeline(threadId: string): Promise<{ events: Array<{ kind: string; payload?: any }> }> {
  return await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE_A, threadId, afterSeq: 0, limit: 200,
  }) as { events: Array<{ kind: string; payload?: any }> };
}

async function openInteractions(): Promise<Array<{ id: string; kind: string; prompt: string; status: string; threadId: string }>> {
  const listed = await kernel!.rpc.dispatch("interactions.list", {
    instanceId: INSTANCE_A, limit: 100,
  }) as { interactions: Array<{ id: string; kind: string; prompt: string; status: string; threadId: string }> };
  return listed.interactions.filter((item) => item.status === "open");
}

async function waitOpenInteraction(threadId: string): Promise<{ id: string; kind: string; prompt: string; threadId: string }> {
  for (let index = 0; index < 600; index += 1) {
    const open = (await openInteractions()).find((item) => item.threadId === threadId);
    if (open) return open;
    await Bun.sleep(10);
  }
  throw new Error("interaction did not open");
}

const EDIT_RAW = {
  toolCall: {
    toolCallId: "edit-1",
    title: "Edit file",
    kind: "edit",
    rawInput: { path: "owned.txt" },
  },
};

function permissionParams(interactionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    logicalSessionId: "remote:lease",
    sessionKey: "remote:lease",
    requestId: "perm-1",
    toolCallId: "edit-1",
    title: "Edit file",
    kind: "edit",
    rawInput: { path: "owned.txt" },
    raw: EDIT_RAW,
    policyGeneration: 0,
    workerGeneration: "remote",
    interactionId,
    availableOutcomes: ["allow_once", "reject_once"],
    ...overrides,
  };
}


// ---------------------------------------------------------------------------
// Poteto #1018 increment: recovery settlement (independent replication)
// ---------------------------------------------------------------------------

function threadsCore(): { recoverExpired(now?: string): { requeued: number; indeterminate: number } } {
  const threads = (kernel as any).threads as { core: { recoverExpired(now?: string): { requeued: number; indeterminate: number } } };
  return threads.core;
}

async function expectRespondRejected(interactionId: string): Promise<void> {
  await expect(kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A, interactionId, answer: "late-answer", requestId: `poteto-late-${Math.random()}`,
  })).rejects.toThrow("interaction is no longer open");
}

async function expectRespondAccepted(interactionId: string, answer = "allow_once"): Promise<void> {
  await expect(kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A, interactionId, answer, requestId: `poteto-ok-${Math.random()}`,
  })).resolves.toBeDefined();
}

test("poteto: indeterminate recovery then old execution settles and closes its interaction; late answer rejected", async () => {
  const stageLog: string[] = [];
  let allowFinish: (() => void) | undefined;
  const finishGate = new Promise<void>((resolve) => { allowFinish = resolve; });
  let reverseResult: Promise<unknown> | undefined;
  const { transport } = await bootBoundary({
    permissionMode: "approve-all",
    behavior: async (run) => {
      reverseResult = transport.reverseCall(run.leaseId, "resolveElicitationRequest", {
        logicalSessionId: "remote:lease", sessionKey: "remote:lease",
        promptRequestId: run.runId, elicitationRequestId: "elicit-poteto-indet",
        interactionId: run.payload.interactionId,
        request: { mode: "form", message: "Ind handshake?", requestedSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } },
      }).then((v) => { stageLog.push(`reverse-resolved:${JSON.stringify(v)}`); return v; }, (e) => { stageLog.push(`reverse-threw:${String(e)}`); return { threw: String(e) }; });
      await finishGate;
      stageLog.push("finishCompleted-called");
      run.finishCompleted("finished after indeterminate recovery");
      stageLog.push("finishCompleted-emitted");
    },
  });
  const { threadId, turnId } = await startRemoteThread(transport, "poteto-indet");
  const interaction = await waitOpenInteraction(threadId);
  // While the old execution has not exited, recovery alone must NOT withdraw the card.
  expect(threadsCore().recoverExpired(new Date(Date.now() + 120_000).toISOString())).toEqual({ requeued: 0, indeterminate: 1 });
  const stillOpen = (await openInteractions()).some((item) => item.id === interaction.id);
  expect(stillOpen).toBe(true);
  allowFinish?.();
  // Staged probe (no hard waitTerminal): poll DB + open-list for up to ~2s, logging each stage.
  // Stage meanings: finishCompleted-emitted (mock done frame sent) -> DB turn.settled event +
  // attempt completed (scheduler settle committed) -> interaction closed + respond rejected
  // (execute finally resolvePending reached). If DB stays indeterminate, settlement never committed.
  const dbh = ((kernel as any).threads as any).db;
  const readRows = () => dbh.transaction((session: any) => ({
    attempt: session.get("SELECT status, generation FROM attempts WHERE work_item_id = (SELECT id FROM work_items WHERE turn_id = ?)", [turnId]),
    work: session.get("SELECT status FROM work_items WHERE turn_id = ?", [turnId]),
    turn: session.get("SELECT status FROM turns WHERE id = ?", [turnId]),
  }), "deferred");
  let rows: any = null;
  for (let i = 0; i < 200; i += 1) {
    rows = readRows();
    if (rows?.turn?.status === "completed" || rows?.turn?.status === "failed") break;
    await Bun.sleep(10);
  }
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((e) => (e as any).kind === "turn.settled");
  const respondProbe = await kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A, interactionId: interaction.id, answer: "probe-answer", requestId: `poteto-probe-${Math.random()}`,
  }).then((v) => `accepted:${JSON.stringify(v)}`, (e: any) => `rejected:${String(e?.message ?? e)}`);
  // eslint-disable-next-line no-console
  console.log("[stage]", JSON.stringify({ mock: stageLog, db: rows, hasTurnSettled: !!settled, settledStatus: (settled as any)?.payload?.status ?? null, kinds: snapshot.events.map((e) => (e as any).kind), respondProbe }));
  // Settlement is proven by DB terminal rows + respond rejection below; timeline
  // kind=turn.settled is not surfaced by threads.timeline.get in this build.
  expect(rows?.attempt?.status).toBe("completed");
  expect(rows?.work?.status).toBe("completed");
  expect(rows?.turn?.status).toBe("completed");
  expect(respondProbe).toContain("rejected:interaction is no longer open");
  const interactionEvents = snapshot.events.filter((e) => e.kind === "interaction" && e.payload?.id === interaction.id);
  expect(interactionEvents.at(-1)?.payload?.status).toBe("cancelled");
  expect((await openInteractions()).some((item) => item.id === interaction.id)).toBe(false);
  await expectRespondRejected(interaction.id);
  expect(await Promise.race([reverseResult, Bun.sleep(500).then(() => "pending")])).toEqual({ action: "cancel" });
});

test("poteto: requeue recovery then old execution exit closes only old generation; new gen and sibling stay answerable", async () => {
  const gates = new Map<string, () => void>();
  const seen = new Map<string, number>();
  const { transport } = await bootBoundary({
    permissionMode: "approve-all",
    behavior: async (run) => {
      if (run.payload.text !== "poteto-requeue") { run.finishCompleted("other"); return; }
      const key = run.payload.interactionId as string;
      const n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
      const reverse = transport.reverseCall(run.leaseId, "resolveElicitationRequest", {
        logicalSessionId: "remote:lease", sessionKey: "remote:lease",
        promptRequestId: run.runId, elicitationRequestId: `elicit-${key}-${n}`,
        interactionId: key,
        request: { mode: "form", message: `Q ${key} #${n}`, requestedSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } },
      });
      if (n === 1) {
        await new Promise<void>((resolve) => { gates.set(key, resolve); });
        run.finishCompleted("old gen finished");
        void reverse;
        return;
      }
      const answer = await (reverse as Promise<any>);
      run.finishCompleted(`new gen answer:${JSON.stringify(answer)}`);
    },
  });
  const first = await startRemoteThread(transport, "poteto-requeue", { settings: { parallelMembers: true } }).catch(async () => { throw new Error("startRemoteThread with settings failed"); });
  const run1 = await waitPromptRun(transport, "poteto-requeue");
  const firstInteraction = await waitOpenInteraction(first.threadId);
  // sibling: second provider thread (same kernel) with its own open interaction
  const second = await startRemoteThread(transport, "poteto-requeue");
  const run2 = await waitPromptRun(transport, "poteto-requeue");
  const siblingInteraction = await waitOpenInteraction(second.threadId);
  expect(firstInteraction.id).not.toBe(siblingInteraction.id);
  // Arm requeue path exactly like the repo regression: read-only + declared-enforced on the old attempt.
  const db = ((kernel as any).threads as any).db;
  db.transaction((session: any) => {
    const attempt = session.get<{ id: string; result_json: string }>("SELECT id, result_json FROM attempts WHERE work_item_id = ? ORDER BY created_at DESC LIMIT 1", [firstInteraction.workItemId]);
    expect(attempt).toBeDefined();
    const metadata = JSON.parse(attempt!.result_json) as Record<string, unknown>;
    session.run("UPDATE attempts SET side_effect_class = 'read-only', result_json = ?, updated_at = ? WHERE id = ?", [JSON.stringify({ ...metadata, effectProvenance: "declared-enforced" }), new Date().toISOString(), attempt!.id]);
    session.run("UPDATE attempts SET lease_expires_at = ? WHERE work_item_id = ?", [new Date(Date.now() + 3_600_000).toISOString(), siblingInteraction.workItemId]);
  }, "immediate");
  expect(threadsCore().recoverExpired(new Date(Date.now() + 120_000).toISOString())).toEqual({ requeued: 1, indeterminate: 0 });
  // Release ONLY the old generation's prompt; its exit must close only its own interaction.
  gates.get(String((run1 as any).run?.payload?.interactionId ?? (run1 as any).interactionId))?.();
  // Wait for the old interaction to close via the teardown path.
  for (let i = 0; i < 600; i += 1) {
    const open = await openInteractions();
    if (!open.some((item) => item.id === firstInteraction.id)) break;
    await Bun.sleep(10);
  }
  const openNow = await openInteractions();
  expect(openNow.some((item) => item.id === firstInteraction.id)).toBe(false);
  expect(openNow.some((item) => item.id === siblingInteraction.id)).toBe(true);
  await expectRespondRejected(firstInteraction.id);
  await expectRespondAccepted(siblingInteraction.id);
  // The sibling behavior awaits its reverse answer; give it a tick, then force-finish its run if still open.
  await Bun.sleep(300);
  try { (run2 as any).run?.finishCompleted?.("sibling done"); } catch {}
  await waitTerminal(second.threadId, second.turnId, 1500).catch(async () => {
    // If still not terminal, cancel as cleanup (assertions above already verified answerability).
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId: second.threadId, runId: second.turnId }).catch(() => {});
  });
  transport.finishCancelled(run1.session);
  transport.finishCancelled(run2.session);
});
