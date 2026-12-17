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
  autoDoneOnCancel: boolean;
  private runCounter = 0;
  private callCounter = 0;

  constructor(
    private readonly mirrorRoot: string,
    private readonly behavior?: PromptBehavior,
    options: { autoDoneOnCancel?: boolean } = {},
  ) {
    this.autoDoneOnCancel = options.autoDoneOnCancel ?? true;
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
} = {}): Promise<{ transport: ControlledTransport; mirror: string }> {
  root = mkdtempSync(join(tmpdir(), "xacpx-remote-boundaries-"));
  home = join(root, "home");
  const mirror = join(root, "mirror");
  mkdirSync(home, { recursive: true });
  mkdirSync(mirror, { recursive: true });
  const transport = new ControlledTransport(mirror, options.behavior, { autoDoneOnCancel: options.autoDoneOnCancel });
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
    },
    scheduler: { intervalMs: 5, leaseMs: 5_000, maxConcurrent: 2 },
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
// Blocker 1: owner interaction identity / lease binding / active attempt
// ---------------------------------------------------------------------------

test("a permission request carrying another active turn's interactionId is rejected and cannot inherit its policy", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-reads" });
  const first = await startRemoteThread(transport, "identity-first");
  const second = await startRemoteThread(transport, "identity-second", { settings: { permissionMode: "bypassPermissions" } });
  const run1 = await waitPromptRun(transport, "identity-first");
  const run2 = await waitPromptRun(transport, "identity-second");
  expect(run1.interactionId).not.toBe(run2.interactionId);
  try {
    const result = await transport.reverseCall(
      run1.leaseId,
      "resolvePermissionRequest",
      permissionParams(run2.interactionId, { logicalSessionId: "remote:lease", requestId: "perm-cross" }),
    );
    expect(result).toEqual({ outcome: "reject_once" });
    expect(await openInteractions()).toEqual([]);
  } finally {
    transport.finishCancelled(run1.session);
    transport.finishCancelled(run2.session);
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId: first.threadId, runId: first.turnId });
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId: second.threadId, runId: second.turnId });
  }
});

test("an elicitation carrying another active turn's interactionId is cancelled without opening an owner interaction", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-all" });
  const first = await startRemoteThread(transport, "elicitation-first");
  const second = await startRemoteThread(transport, "elicitation-second");
  const run1 = await waitPromptRun(transport, "elicitation-first");
  const run2 = await waitPromptRun(transport, "elicitation-second");
  try {
    const pending = transport.reverseCall(run1.leaseId, "resolveElicitationRequest", {
      logicalSessionId: "remote:lease",
      sessionKey: "remote:lease",
      elicitationRequestId: "elicit-cross",
      interactionId: run2.interactionId,
      request: { mode: "form", message: "Wrong thread?", requestedSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } },
    });
    const raced = await Promise.race([pending, Bun.sleep(150).then(() => "pending" as const)]);
    expect(raced).toEqual({ action: "cancel" });
    expect(await openInteractions()).toEqual([]);
  } finally {
    transport.finishCancelled(run1.session);
    transport.finishCancelled(run2.session);
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId: first.threadId, runId: first.turnId });
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId: second.threadId, runId: second.turnId });
  }
});

test("a cancelled turn rejects late permission and elicitation requests from its still-open lease", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-all", autoDoneOnCancel: false });
  const { threadId, turnId } = await startRemoteThread(transport, "cancelled-late");
  const run = await waitPromptRun(transport, "cancelled-late");
  try {
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId, runId: turnId });
    await waitTerminal(threadId, turnId);
    const permission = await transport.reverseCall(run.leaseId, "resolvePermissionRequest", permissionParams(run.interactionId, { requestId: "perm-late" }));
    expect(permission).toEqual({ outcome: "reject_once" });
    const elicitation = await transport.reverseCall(run.leaseId, "resolveElicitationRequest", {
      logicalSessionId: "remote:lease",
      sessionKey: "remote:lease",
      elicitationRequestId: "elicit-late",
      interactionId: run.interactionId,
      request: { mode: "form", message: "Late question", requestedSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] } },
    });
    expect(elicitation).toEqual({ action: "cancel" });
    expect(await openInteractions()).toEqual([]);
  } finally {
    transport.finishCancelled(run.session);
  }
});

// ---------------------------------------------------------------------------
// Blocker 2: owner policy + workspace path boundaries for reverse execution
// ---------------------------------------------------------------------------

async function withActiveRemoteRun<T>(
  options: Parameters<typeof bootBoundary>[0],
  token: string,
  body: (context: { transport: ControlledTransport; home: string; run: Awaited<ReturnType<typeof waitPromptRun>>; threadId: string; turnId: string }) => Promise<T>,
): Promise<T> {
  const { transport } = await bootBoundary(options);
  const { threadId, turnId } = await startRemoteThread(transport, token);
  const run = await waitPromptRun(transport, token);
  try {
    return await body({ transport, home, run, threadId, turnId });
  } finally {
    transport.finishCancelled(run.session);
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId, runId: turnId }).catch(() => {});
  }
}

test("owner approve-reads rejects direct reverse fs write and terminal execution with no side effects", async () => {
  await withActiveRemoteRun({ permissionMode: "approve-reads" }, "policy-approve-reads", async ({ transport, home, run }) => {
    await expect(transport.reverseCall(run.leaseId, "fs/write_text_file", {
      sessionId: "b-session", path: "owned.txt", content: "written",
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    expect(existsSync(join(home, "owned.txt"))).toBe(false);
    await expect(transport.reverseCall(run.leaseId, "terminal/create", {
      sessionId: "b-session",
      command: process.execPath,
      args: ["-e", "require('node:fs').writeFileSync('terminal-owned.txt','spawned')"],
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    expect(existsSync(join(home, "terminal-owned.txt"))).toBe(false);
  });
});

test("owner deny-all rejects direct reverse read, write, and terminal execution", async () => {
  await withActiveRemoteRun({ permissionMode: "deny-all" }, "policy-deny-all", async ({ transport, home, run }) => {
    writeFileSync(join(home, "secret.txt"), "secret");
    await expect(transport.reverseCall(run.leaseId, "fs/read_text_file", {
      sessionId: "b-session", path: "secret.txt",
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    await expect(transport.reverseCall(run.leaseId, "fs/write_text_file", {
      sessionId: "b-session", path: "owned.txt", content: "written",
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    expect(existsSync(join(home, "owned.txt"))).toBe(false);
    await expect(transport.reverseCall(run.leaseId, "terminal/create", {
      sessionId: "b-session",
      command: process.execPath,
      args: ["-e", "require('node:fs').writeFileSync('terminal-owned.txt','spawned')"],
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    expect(existsSync(join(home, "terminal-owned.txt"))).toBe(false);
  });
});

test("owner plan thread rejects direct reverse write and terminal execution while reads keep working", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-reads" });
  const { threadId, turnId } = await startRemoteThread(transport, "policy-plan", { settings: { permissionMode: "plan" } });
  const run = await waitPromptRun(transport, "policy-plan");
  try {
    writeFileSync(join(home, "plan-read.txt"), "plan-read-ok");
    const read = await transport.reverseCall(run.leaseId, "fs/read_text_file", {
      sessionId: "b-session", path: "plan-read.txt",
    });
    expect(read).toMatchObject({ ok: true, result: { content: "plan-read-ok" } });
    await expect(transport.reverseCall(run.leaseId, "fs/write_text_file", {
      sessionId: "b-session", path: "owned.txt", content: "written",
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    expect(existsSync(join(home, "owned.txt"))).toBe(false);
    await expect(transport.reverseCall(run.leaseId, "terminal/create", {
      sessionId: "b-session",
      command: process.execPath,
      args: ["-e", "require('node:fs').writeFileSync('terminal-owned.txt','spawned')"],
    })).rejects.toThrow("REMOTE_REVERSE_EXECUTION_DENIED");
    expect(existsSync(join(home, "terminal-owned.txt"))).toBe(false);
  } finally {
    transport.finishCancelled(run.session);
    await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId, runId: turnId }).catch(() => {});
  }
});

test("owner approve-all allows policy-approved reverse write while workspace boundary still rejects escapes", async () => {
  await withActiveRemoteRun({ permissionMode: "approve-all" }, "policy-approve-all", async ({ transport, home, run }) => {
    const write = await transport.reverseCall(run.leaseId, "fs/write_text_file", {
      sessionId: "b-session", path: "allowed.txt", content: "ok",
    });
    expect(write).toMatchObject({ ok: true });
    expect(readFileSync(join(home, "allowed.txt"), "utf8")).toBe("ok");
    const escape = await transport.reverseCall(run.leaseId, "fs/write_text_file", {
      sessionId: "b-session", path: "../escaped.txt", content: "escape",
    });
    expect(escape).toMatchObject({ ok: false });
    expect(JSON.stringify(escape)).toContain("Path escapes remote workspace");
    expect(existsSync(join(root, "escaped.txt"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Blocker 3: disconnect / remote closed / timeout must not settle completed
// ---------------------------------------------------------------------------

test("remote closed event without a completed result fails the turn instead of settling completed", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-all" });
  const { threadId, turnId } = await startRemoteThread(transport, "remote-closed");
  const run = await waitPromptRun(transport, "remote-closed");
  run.run.emit({ type: "closed", reason: "peer-offline" });
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "failed" });
  expect(JSON.stringify(settled?.payload)).toContain("REMOTE_TURN_INCOMPLETE");
  expect(snapshot.events.some((event) => event.payload?.action === "turn.settled" && event.payload?.status === "completed")).toBe(false);
});

test("transport disconnect mid-turn fails the turn instead of settling completed", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-all" });
  const { threadId, turnId } = await startRemoteThread(transport, "disconnect");
  await waitPromptRun(transport, "disconnect");
  transport.disconnect();
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "failed" });
  expect(JSON.stringify(settled?.payload)).toContain("REMOTE_TURN_INCOMPLETE");
  expect(snapshot.events.some((event) => event.payload?.action === "turn.settled" && event.payload?.status === "completed")).toBe(false);
});

test("a silent remote that never completes times out as failed and sends a cancel", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-all", turnIdleTimeoutSeconds: 0.05 });
  const { threadId, turnId } = await startRemoteThread(transport, "timeout");
  await waitPromptRun(transport, "timeout");
  await waitTerminal(threadId, turnId, 300);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "failed" });
  expect(JSON.stringify(settled?.payload)).toContain("timed out");
  expect(transport.requests.some((entry) => entry.type === MSG.remoteSessionCancel)).toBe(true);
  expect(snapshot.events.some((event) => event.payload?.action === "turn.settled" && event.payload?.status === "completed")).toBe(false);
});

// ---------------------------------------------------------------------------
// P2-1: cancel while remote prompt request has not been accepted yet
// ---------------------------------------------------------------------------

test("cancelling before the remote prompt request is accepted still cancels the accepted remote run", async () => {
  const { transport } = await bootBoundary({ permissionMode: "approve-all", autoDoneOnCancel: true });
  let releasePrompt: (() => void) | undefined;
  transport.promptGate = new Promise<void>((resolveGate) => { releasePrompt = resolveGate; });
  const { threadId, turnId } = await startRemoteThread(transport, "cancel-before-accepted");
  await waitFor(() => transport.requests.some((entry) => entry.type === MSG.remoteSessionPrompt), "prompt request in flight");
  await kernel!.rpc.dispatch("turns.cancel", { instanceId: INSTANCE_A, threadId, runId: turnId });
  releasePrompt?.();
  try {
    await waitFor(() => {
      const accepted = transport.requests.find((entry) => entry.type === MSG.remoteSessionPrompt);
      if (!accepted) return undefined;
      const session = transport.sessions.get(String(accepted.payload.leaseId));
      if (!session?.run) return undefined;
      const cancelled = transport.requests.some((entry) =>
        entry.type === MSG.remoteSessionCancel
        && entry.payload.leaseId === accepted.payload.leaseId
        && entry.payload.runId === session.run.runId);
      return cancelled ? true : undefined;
    }, "run-scoped remote cancel after prompt acceptance", 300);
    await waitTerminal(threadId, turnId);
    const snapshot = await timeline(threadId);
    expect(snapshot.events.some((event) => event.kind === "turn.cancelled" || event.payload?.turnStatus === "cancelled")).toBe(true);
    expect(snapshot.events.some((event) => event.payload?.action === "turn.settled" && event.payload?.status === "completed")).toBe(false);
  } finally {
    for (const session of transport.sessions.values()) transport.finishCancelled(session);
  }
});

// ---------------------------------------------------------------------------
// P2-2: bounded question / elicitation semantics
// ---------------------------------------------------------------------------

test("question-style permission validates the owner's answer against the offered options", async () => {
  const { transport } = await bootBoundary({
    permissionMode: "approve-all",
    behavior: async (run) => {
      const result = await transport.reverseCall(run.leaseId, "resolvePermissionRequest", {
        logicalSessionId: "remote:lease",
        sessionKey: "remote:lease",
        requestId: "perm-question-invalid",
        toolCallId: "interaction_question_invalid",
        title: "Pick a release channel",
        kind: "other",
        raw: {
          toolCall: {
            toolCallId: "interaction_question_invalid",
            title: "Pick a release channel",
            kind: "other",
            content: [{ type: "text", text: "Pick a release channel" }],
          },
          options: [
            { optionId: "canary", name: "Canary" },
            { optionId: "stable", name: "Stable" },
          ],
        },
        policyGeneration: 0,
        workerGeneration: "remote",
        interactionId: run.payload.interactionId,
      });
      run.emit({ type: "text_delta", stream: "output", text: JSON.stringify(result) });
      run.emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } });
    },
  });
  const { threadId, turnId } = await startRemoteThread(transport, "question-invalid");
  const interaction = await waitOpenInteraction(threadId);
  expect(interaction.kind).toBe("question");
  expect(interaction.prompt).toContain("Pick a release channel");
  expect(interaction.prompt).toContain("Canary (canary)");
  expect(interaction.prompt).toContain("Stable (stable)");
  await kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A,
    interactionId: interaction.id,
    answer: "bogus",
    requestId: "respond-question-invalid",
  });
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "completed" });
  expect(settled?.payload?.result?.text).toContain('"outcome":"cancel"');
});

test("a single-field form elicitation opens the real question and maps the answer by schema key", async () => {
  const { transport } = await bootBoundary({
    permissionMode: "approve-all",
    behavior: async (run) => {
      const result = await transport.reverseCall(run.leaseId, "resolveElicitationRequest", {
        logicalSessionId: "remote:lease",
        sessionKey: "remote:lease",
        promptRequestId: run.runId,
        elicitationRequestId: "elicit-form-ok",
        interactionId: run.payload.interactionId,
        request: {
          mode: "form",
          message: "Approve the release?",
          requestedSchema: {
            type: "object",
            properties: { answer: { type: "string" } },
            required: ["answer"],
          },
        },
      });
      run.emit({ type: "text_delta", stream: "output", text: JSON.stringify(result) });
      run.emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } });
    },
  });
  const { threadId, turnId } = await startRemoteThread(transport, "elicitation-form-ok");
  const interaction = await waitOpenInteraction(threadId);
  expect(interaction.kind).toBe("question");
  expect(interaction.prompt).toBe("Approve the release?");
  await kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A,
    interactionId: interaction.id,
    answer: "approved",
    requestId: "respond-elicit-form",
  });
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "completed" });
  expect(settled?.payload?.result?.text).toContain('"action":"accept"');
  expect(settled?.payload?.result?.text).toContain('"answer":"approved"');
});

test("unsupported elicitation shapes are cancelled without opening an owner interaction", async () => {
  const { transport } = await bootBoundary({
    permissionMode: "approve-all",
    behavior: async (run) => {
      const result = await transport.reverseCall(run.leaseId, "resolveElicitationRequest", {
        logicalSessionId: "remote:lease",
        sessionKey: "remote:lease",
        promptRequestId: run.runId,
        elicitationRequestId: "elicit-form-multi",
        interactionId: run.payload.interactionId,
        request: {
          mode: "form",
          message: "Two fields",
          requestedSchema: {
            type: "object",
            properties: { first: { type: "string" }, second: { type: "string" } },
            required: ["first", "second"],
          },
        },
      });
      run.emit({ type: "text_delta", stream: "output", text: JSON.stringify(result) });
      run.emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } });
    },
  });
  const { threadId, turnId } = await startRemoteThread(transport, "elicitation-form-multi");
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "completed" });
  expect(settled?.payload?.result?.text).toContain('"action":"cancel"');
  expect(await openInteractions()).toEqual([]);
});
