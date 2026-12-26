import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, expect, test } from "bun:test";

import {
  MSG,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
} from "@ganglion/xacpx-relay-protocol";
import { bootXacpxKernel, type BootedXacpxKernel, type BootXacpxKernelOptions } from "../../../src/kernel/bootstrap";
import type { RemoteSessionTransport } from "../../../src/remote-agent/remote-agent-contract";
import { encodeRemoteSessionEvent } from "../../../src/remote-agent/relay-tunnel-adapter";

const INSTANCE_A = "instance-a";
const INSTANCE_B = "instance-b";
const MOCK_AGENT = resolve(import.meta.dir, "../../fixtures/mock-acp-agent.mjs");

let kernel: BootedXacpxKernel | undefined;
let root = "";
let mirror = "";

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

interface FakeRemoteOptions {
  mode?: "success" | "offline" | "stall" | "permission" | "question";
  permissionMode?: BootXacpxKernelOptions["runtime"] extends infer R ? R extends { permissionMode?: infer M } ? M : never : never;
}

class FakeRemoteTransport implements RemoteSessionTransport {
  readonly requests: Array<{ type: string; payload: any }> = [];
  readonly events = new Set<(payload: RemoteSessionEventPayload) => void>();
  readonly reverse = new Set<(payload: RemoteExecCallPayload) => Promise<unknown>>();
  private readonly mode: NonNullable<FakeRemoteOptions["mode"]>;
  private leaseId = "";
  private runId = "";
  private seq = 0;
  private cancelled = false;
  private emitTask = Promise.resolve();

  constructor(private readonly targetMirror: string, mode: NonNullable<FakeRemoteOptions["mode"]>) {
    this.mode = mode;
  }

  async request<T>(type: string, payload: unknown): Promise<T> {
    this.requests.push({ type, payload: payload as any });
    const data = payload as Record<string, any>;
    if (type === MSG.remoteSessionOpen) {
      if (this.mode === "offline") throw new Error("REMOTE_INSTANCE_OFFLINE: target instance is offline");
      this.leaseId = data.leaseId;
      return { sessionId: "b-session", agent: data.agent, mirrorRoot: this.targetMirror } as T;
    }
    if (type === MSG.remoteSessionPrompt) {
      this.runId = "run-remote";
      this.seq = 0;
      this.cancelled = false;
      if (this.mode === "success") {
        this.emitTask = this.emitTask.then(async () => {
          await this.emit({ type: "text_delta", stream: "output", text: "remote " });
          await this.emit({ type: "text_delta", stream: "output", text: "reply" });
          await this.emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } });
        });
      } else if (this.mode === "permission" || this.mode === "question") {
        this.emitTask = this.emitTask.then(async () => {
          const result = this.mode === "permission"
            ? await this.reverseCall("resolvePermissionRequest", {
                logicalSessionId: "remote:lease",
                sessionKey: "remote:lease",
                requestId: "perm-1",
                toolCallId: "edit-1",
                title: "Edit file",
                kind: "edit",
                rawInput: { path: "a.txt" },
                raw: { toolCall: { toolCallId: "edit-1", title: "Edit file", kind: "edit", rawInput: { path: "a.txt" } } },
                policyGeneration: 0,
                workerGeneration: "remote",
                interactionId: data.interactionId,
                availableOutcomes: ["allow_once", "reject_once"],
              })
            : await this.reverseCall("resolvePermissionRequest", {
                logicalSessionId: "remote:lease",
                sessionKey: "remote:lease",
                requestId: "perm-question-1",
                toolCallId: "interaction_question_1",
                title: "Pick a release channel",
                kind: "other",
                raw: {
                  toolCall: {
                    toolCallId: "interaction_question_1",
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
                interactionId: data.interactionId,
              });
          await this.emit({ type: "text_delta", stream: "output", text: JSON.stringify(result) });
          await this.emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } });
        });
      }
      return { accepted: true, runId: this.runId } as T;
    }
    if (type === MSG.remoteSessionCancel) {
      this.cancelled = true;
      this.emitTask = this.emitTask.then(async () => {
        await this.emit({ type: "text_delta", stream: "output", text: "" });
        await this.emit({ type: "done", result: { status: "cancelled", stopReason: "cancelled" } });
      });
      return { ok: true } as T;
    }
    if (type === MSG.remoteSessionClose) return { ok: true } as T;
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

  private async emit(event: Parameters<typeof encodeRemoteSessionEvent>[3]): Promise<void> {
    if (this.cancelled && event.type !== "done" && event.type !== "text_delta") return;
    const payload = encodeRemoteSessionEvent(this.leaseId, this.runId, this.seq++, event);
    for (const listener of this.events) listener(payload);
  }

  private async reverseCall(method: string, params: Record<string, unknown>): Promise<unknown> {
    let result: unknown;
    for (const listener of this.reverse) {
      result = await listener({ leaseId: this.leaseId, callId: `call-${method}`, method, params });
    }
    return result;
  }
}

async function boot(mode: NonNullable<FakeRemoteOptions["mode"]>, permissionMode: "approve-all" | "approve-reads" | "deny-all" = "approve-all"): Promise<FakeRemoteTransport> {
  root = mkdtempSync(join(tmpdir(), "xacpx-remote-routing-"));
  const home = join(root, "home");
  mirror = join(root, "mirror");
  mkdirSync(home, { recursive: true });
  mkdirSync(mirror, { recursive: true });
  const transport = new FakeRemoteTransport(mirror, mode);
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE_A,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: home }],
    config: {
      agents: { mock: { driver: "mock", argv: [process.execPath, MOCK_AGENT] } },
      transport: { permissionMode },
      channel: { ownerIds: [] },
      channels: [],
    } as never,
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
  return transport;
}

async function startRemoteThread(token: string): Promise<{ threadId: string; turnId: string }> {
  const created = await kernel!.rpc.dispatch("threads.create", {
    instanceId: INSTANCE_A, kind: "session", agent: "mock", workspace: "home", title: `Remote ${token}`,
  }) as { thread: { id: string; revision: number } };
  const threadId = created.thread.id;
  const switched = await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE_A, threadId, expectedRevision: created.thread.revision,
    target: { agent: "mock", executionInstanceId: INSTANCE_B },
  }) as { thread: { revision: number } };
  expect(switched.thread.revision).toBe(created.thread.revision + 1);
  const sent = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE_A, threadId, text: token, requestId: `remote-${token}-${Date.now()}`,
  }) as { turn: { id: string } };
  return { threadId, turnId: sent.turn.id };
}

async function timeline(threadId: string): Promise<{ events: Array<{ kind: string; payload?: any }> }> {
  return await kernel!.rpc.dispatch("threads.timeline.get", {
    instanceId: INSTANCE_A, threadId, afterSeq: 0, limit: 200,
  }) as { events: Array<{ kind: string; payload?: any }> };
}

async function waitTerminal(threadId: string, runId: string): Promise<void> {
  for (let index = 0; index < 2000; index += 1) {
    const run = await kernel!.rpc.dispatch("turns.runs.get", {
      instanceId: INSTANCE_A, threadId, runId,
    }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(10);
  }
  throw new Error("turn did not become terminal");
}

async function waitOpenInteraction(threadId: string): Promise<{ id: string; kind: string; prompt: string; availableOutcomes?: string[] }> {
  for (let index = 0; index < 1000; index += 1) {
    const listed = await kernel!.rpc.dispatch("interactions.list", {
      instanceId: INSTANCE_A, limit: 50,
    }) as { interactions: Array<{ id: string; kind: string; prompt: string; status: string; availableOutcomes?: string[]; threadId: string }> };
    const open = listed.interactions.find((item) => item.threadId === threadId && item.status === "open");
    if (open) return open;
    await Bun.sleep(10);
  }
  throw new Error("interaction did not open");
}

test("explicit B target opens and prompts on B's relay transport without spawning A locally", async () => {
  const transport = await boot("success");
  const { threadId, turnId } = await startRemoteThread("remote-ok");
  await waitTerminal(threadId, turnId);
  expect(transport.requests.map((entry) => entry.type)).toEqual([
    MSG.remoteSessionOpen,
    MSG.remoteSessionPrompt,
  ]);
  expect(transport.requests[0]!.payload).toMatchObject({ targetInstanceId: INSTANCE_B, agent: "mock" });
  expect(transport.requests[1]!.payload).toMatchObject({ targetInstanceId: INSTANCE_B, text: "remote-ok" });
  expect(transport.requests[0]!.payload.leaseId).toBe(transport.requests[1]!.payload.leaseId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "completed", result: { text: "remote reply" } });
  const trace = snapshot.events.filter((event) => event.kind === "trace") as Array<{ payload: { stream: { type: string; text?: string } } }>;
  expect(trace.map((event) => event.payload.stream.type)).toEqual(["prompt.segment", "prompt.segment"]);
  expect(trace.map((event) => event.payload.stream.text).join("")).toBe("remote reply");
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
  expect(existsSync(join(root, "acp-sessions"))).toBe(false);
});

test("an offline or rejecting B target fails the turn and never falls back to A's local agent", async () => {
  const transport = await boot("offline");
  const { threadId, turnId } = await startRemoteThread("remote-offline");
  await waitTerminal(threadId, turnId);
  expect(transport.requests.map((entry) => entry.type)).toEqual([MSG.remoteSessionOpen]);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "failed" });
  expect(JSON.stringify(settled?.payload)).toContain("REMOTE_INSTANCE_OFFLINE");
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
});

test("cancelling an active remote turn sends the remote cancel request and preserves cancelled state", async () => {
  const transport = await boot("stall");
  const { threadId, turnId } = await startRemoteThread("remote-stall");
  for (let index = 0; index < 1000; index += 1) {
    if (transport.requests.some((entry) => entry.type === MSG.remoteSessionPrompt)) break;
    await Bun.sleep(10);
  }
  expect(transport.requests.some((entry) => entry.type === MSG.remoteSessionPrompt)).toBe(true);
  const cancelled = await kernel!.rpc.dispatch("turns.cancel", {
    instanceId: INSTANCE_A, threadId, runId: turnId,
  }) as { turn: { state: string } };
  expect(cancelled.turn.state).toBe("terminal");
  await waitTerminal(threadId, turnId);
  for (let index = 0; index < 1000; index += 1) {
    if (transport.requests.some((entry) => entry.type === MSG.remoteSessionCancel)) break;
    await Bun.sleep(10);
  }
  expect(transport.requests.some((entry) => entry.type === MSG.remoteSessionCancel)).toBe(true);
  const snapshot = await timeline(threadId);
  expect(snapshot.events.some((event) => event.kind === "turn.cancelled" || event.payload?.turnStatus === "cancelled")).toBe(true);
  expect(snapshot.events.some((event) => event.payload?.action === "turn.settled" && event.payload?.status === "completed")).toBe(false);
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
});

test("B permission requests stay on the owner interaction boundary and return the owner's decision", async () => {
  const transport = await boot("permission", "approve-reads");
  const { threadId, turnId } = await startRemoteThread("remote-permission");
  const interaction = await waitOpenInteraction(threadId);
  expect(interaction).toMatchObject({ kind: "permission", prompt: "Edit file", availableOutcomes: ["allow_once", "reject_once"] });
  await kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A,
    interactionId: interaction.id,
    answer: "allow_once",
    requestId: "respond-permission",
  });
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "completed" });
  expect(settled?.payload?.result?.text).toContain('"outcome":"allow_once"');
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
  expect(transport.requests.map((entry) => entry.type)).toEqual([MSG.remoteSessionOpen, MSG.remoteSessionPrompt]);
});

test("B question-style permission requests select the owner's answer option and never auto-approve", async () => {
  const transport = await boot("question", "approve-all");
  const { threadId, turnId } = await startRemoteThread("remote-question");
  const interaction = await waitOpenInteraction(threadId);
  expect(interaction).toMatchObject({ kind: "question" });
  expect((interaction as { prompt: string }).prompt).toContain("Pick a release channel");
  expect((interaction as { prompt: string }).prompt).toContain("Canary (canary)");
  expect((interaction as { prompt: string }).prompt).toContain("Stable (stable)");
  await kernel!.rpc.dispatch("interactions.respond", {
    instanceId: INSTANCE_A,
    interactionId: interaction.id,
    answer: "canary",
    requestId: "respond-question",
  });
  await waitTerminal(threadId, turnId);
  const snapshot = await timeline(threadId);
  const settled = snapshot.events.find((event) => event.payload?.action === "turn.settled");
  expect(settled?.payload).toMatchObject({ status: "completed" });
  expect(settled?.payload?.result?.text).toContain('"outcome":"selected","optionId":"canary"');
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
  expect(transport.requests.map((entry) => entry.type)).toEqual([MSG.remoteSessionOpen, MSG.remoteSessionPrompt]);
});

test("a model-only switch.set after a remote target keeps B and does not fall back to A", async () => {
  const transport = await boot("success");
  const { threadId, turnId } = await startRemoteThread("remote-keep-machine");
  await waitTerminal(threadId, turnId);
  const before = await kernel!.rpc.dispatch("threads.get", {
    instanceId: INSTANCE_A, threadId,
  }) as { thread: { revision: number; switchTarget?: { executionInstanceId?: string } } };
  expect(before.thread.switchTarget?.executionInstanceId).toBe(INSTANCE_B);

  const switched = await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE_A,
    threadId,
    expectedRevision: before.thread.revision,
    target: { agent: "mock", model: "other-model" },
  }) as { thread: { switchTarget?: { agent?: string; model?: string; executionInstanceId?: string } } };
  expect(switched.thread.switchTarget).toMatchObject({
    agent: "mock",
    model: "other-model",
    executionInstanceId: INSTANCE_B,
  });

  const second = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE_A, threadId, text: "after-model", requestId: `remote-after-model-${Date.now()}`,
  }) as { turn: { id: string } };
  await waitTerminal(threadId, second.turn.id);
  const prompts = transport.requests.filter((entry) => entry.type === MSG.remoteSessionPrompt);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]?.payload).toMatchObject({ targetInstanceId: INSTANCE_B });
  expect(String(prompts[1]?.payload.text)).toContain("after-model");
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(false);
});

test("an explicit owner executionInstanceId after a remote target returns the next turn to A", async () => {
  const transport = await boot("success");
  const { threadId, turnId } = await startRemoteThread("remote-return-owner");
  await waitTerminal(threadId, turnId);
  const before = await kernel!.rpc.dispatch("threads.get", {
    instanceId: INSTANCE_A, threadId,
  }) as { thread: { revision: number } };

  await kernel!.rpc.dispatch("threads.switch.set", {
    instanceId: INSTANCE_A,
    threadId,
    expectedRevision: before.thread.revision,
    target: { agent: "mock", executionInstanceId: INSTANCE_A },
  });
  const second = await kernel!.rpc.dispatch("turns.send", {
    instanceId: INSTANCE_A, threadId, text: "back-home", requestId: `remote-back-home-${Date.now()}`,
  }) as { turn: { id: string } };
  await waitTerminal(threadId, second.turn.id);
  expect(transport.requests.filter((entry) => entry.type === MSG.remoteSessionPrompt)).toHaveLength(1);
  expect(existsSync(join(root, "home", ".mock-agent-prompts.json"))).toBe(true);
});
