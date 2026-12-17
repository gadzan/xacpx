import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  MSG,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
} from "@ganglion/xacpx-relay-protocol";
import { RemoteExecutionRouter } from "../../../src/remote-agent/remote-execution-router";
import { encodeRemoteSessionEvent } from "../../../src/remote-agent/relay-tunnel-adapter";
import type { RemoteSessionTransport } from "../../../src/remote-agent/remote-agent-contract";
import type { ResolvedSession, SessionTransport } from "../../../src/transport/types";

class FakeRelayTransport implements RemoteSessionTransport {
  readonly requests: Array<{ type: string; payload: any }> = [];
  private readonly events = new Set<(payload: RemoteSessionEventPayload) => void>();
  private readonly reverse = new Set<(payload: RemoteExecCallPayload) => Promise<unknown>>();
  private leaseId = "";

  async request<T>(type: string, payload: unknown): Promise<T> {
    this.requests.push({ type, payload: payload as any });
    if (type === MSG.remoteSessionOpen) {
      this.leaseId = (payload as any).leaseId;
      return { sessionId: "remote-session", agent: (payload as any).agent, mirrorRoot: "/mirror" } as T;
    }
    if (type === MSG.remoteSessionPrompt) {
      queueMicrotask(() => { void this.drive(); });
      return { accepted: true, runId: "run-1" } as T;
    }
    if (type === MSG.remoteModelCatalogRead) return { models: [{ id: "model-b" }] } as T;
    if (type === MSG.remoteAgentsList) return { agents: [{ name: "codex" }] } as T;
    if (type === MSG.remoteSessionNativeHistory) return { messages: [{ role: "agent", text: "remote history" }] } as T;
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

  private async call(method: string, params: Record<string, unknown>): Promise<any> {
    let result: unknown;
    for (const listener of this.reverse) result = await listener({ leaseId: this.leaseId, callId: `call-${method}`, method, params });
    return result;
  }

  private async drive(): Promise<void> {
    const read = await this.call("fs/read_text_file", { sessionId: "remote-session", path: "hello.txt" });
    await this.call("permission/request", { sessionId: "remote-session" });
    await this.call("fs/write_text_file", { sessionId: "remote-session", path: "from-remote.txt", content: "written-on-A" });
    const emit = (event: Parameters<typeof encodeRemoteSessionEvent>[3], seq: number): void => {
      const payload = encodeRemoteSessionEvent(this.leaseId, "run-1", seq, event);
      for (const listener of this.events) listener(payload);
    };
    emit({ type: "tool_call", toolCallId: "read-1", toolName: "Read", kind: "read", status: "completed", rawInput: { _toolName: "Read", path: "hello.txt" }, rawOutput: { content: read.result.content } }, 0);
    emit({ type: "text_delta", stream: "text", text: "remote reply" }, 1);
    emit({ type: "done", result: { status: "completed", stopReason: "end_turn" } }, 2);
  }
}

function localTransport(calls: string[]): SessionTransport {
  return {
    ensureSession: async (session) => { calls.push(`local:${session.transportSession}`); },
    tailSessionHistory: async () => ({ text: "" }),
    prompt: async () => ({ text: "local" }),
    setMode: async () => {},
    cancel: async () => ({ cancelled: false, message: "none" }),
    hasSession: async () => true,
  };
}

test("remote sessions reject enforced execution policies before any RPC", async () => {
  const relay = new FakeRelayTransport();
  const router = new RemoteExecutionRouter({
    localTransport: localTransport([]),
    getRemoteTransport: () => relay,
    getLocalInstanceId: () => "instance-a",
  });
  try {
    await expect(router.ensureSession({
      alias: "relay:readonly", agent: "codex", workspace: "backend", transportSession: "remote-readonly",
      cwd: process.cwd(), executionInstanceId: "instance-b", executionPolicy: "claude-read-only-v1",
    })).rejects.toThrow("REMOTE_EXECUTION_POLICY_UNSUPPORTED");
    expect(relay.requests).toEqual([]);
  } finally {
    await router.dispose();
  }
});

test("agent discovery reuses a client that keeps remote interaction callbacks bound", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-remote-router-interaction-"));
  await writeFile(join(dir, "AGENTS.md"), "# A instructions\n");
  await writeFile(join(dir, "hello.txt"), "hello-from-A\n");
  const relay = new FakeRelayTransport();
  const interactions: unknown[] = [];
  const router = new RemoteExecutionRouter({
    localTransport: localTransport([]),
    getRemoteTransport: () => relay,
    getLocalInstanceId: () => "instance-a",
    onRemoteInteraction: async (request) => { interactions.push(request); return { decision: "allow_once" }; },
    authorizeReverseCall: () => undefined,
  });
  const remote: ResolvedSession = {
    alias: "relay:work", agent: "codex", workspace: "backend", transportSession: "remote-transport",
    cwd: dir, executionInstanceId: "instance-b",
  };
  try {
    await router.listRemoteAgents("instance-b");
    await router.ensureSession(remote);
    await router.prompt(remote, "hello");
    expect(interactions).toHaveLength(1);
    expect(interactions[0]).toMatchObject({ method: "permission/request" });
  } finally {
    await router.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("remote sessions execute on B while files and streamed tool identity stay on A", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xacpx-remote-router-"));
  await writeFile(join(dir, "AGENTS.md"), "# A instructions\n");
  await writeFile(join(dir, "hello.txt"), "hello-from-A\n");
  const relay = new FakeRelayTransport();
  const localCalls: string[] = [];
  const router = new RemoteExecutionRouter({
    localTransport: localTransport(localCalls),
    getRemoteTransport: () => relay,
    getLocalInstanceId: () => "instance-a",
    authorizeReverseCall: () => undefined,
  });
  const remote: ResolvedSession = {
    alias: "relay:work",
    agent: "codex",
    workspace: "backend",
    transportSession: "remote-transport",
    cwd: dir,
    executionInstanceId: "instance-b",
    model: "model-a",
    effort: "medium",
  };
  try {
    await router.ensureSession(remote);
    expect(relay.requests[0]).toMatchObject({ type: MSG.remoteSessionOpen, payload: { targetInstanceId: "instance-b", agent: "codex" } });
    expect(JSON.stringify(relay.requests[0]!.payload.handoff)).toContain("A instructions");
    expect(JSON.stringify(relay.requests[0]!.payload)).not.toContain(dir);

    await expect(router.getSessionModel(remote)).resolves.toMatchObject({ current: "model-a", available: ["model-b"] });
    await expect(router.probeAgentCapabilities({ agent: "codex", cwd: dir, executionInstanceId: "instance-b" }))
      .resolves.toMatchObject({ ok: true, models: [{ modelId: "model-b" }] });
    expect(relay.requests.at(-1)).toMatchObject({
      type: MSG.remoteModelCatalogRead,
      payload: { targetInstanceId: "instance-b", agent: "codex", probe: true },
    });
    await expect(router.listRemoteAgents("instance-b")).resolves.toEqual([{ name: "codex" }]);
    expect(relay.requests.at(-1)).toEqual({ type: MSG.remoteAgentsList, payload: { targetInstanceId: "instance-b" } });
    await expect(router.readNativeHistory(remote)).resolves.toMatchObject({ messages: [{ text: "remote history" }] });

    const tools: string[] = [];
    let text = "";
    await expect(router.prompt(remote, "hello", async (chunk) => { text += chunk; }, undefined, {
      onToolEvent: async (event) => { tools.push(event.machineToolName ?? event.toolName); },
    })).resolves.toEqual({ text: "remote reply" });
    expect(tools).toEqual(["Read"]);
    expect(text).toBe("remote reply");
    expect(await readFile(join(dir, "from-remote.txt"), "utf8")).toBe("written-on-A");

    await router.ensureSession({ ...remote, alias: "relay:local", transportSession: "local-transport", executionInstanceId: undefined });
    expect(localCalls).toEqual(["local:local-transport"]);
  } finally {
    await router.dispose();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
