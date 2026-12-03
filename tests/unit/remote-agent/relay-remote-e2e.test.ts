import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";

import {
  MSG,
  RELAY_PROTOCOL_VERSION,
  decodeEnvelope,
  encodeEnvelope,
  errorPayload,
  isErrorPayload,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
  type RelayEnvelope,
} from "@ganglion/xacpx-relay-protocol";
import { InstanceGateway, type GatewaySocket } from "../../../packages/relay/src/gateway/instance-gateway";
import { RemoteExecutionHost, RemoteExecutionError } from "../../../src/remote-agent/remote-execution-host";
import {
  RemoteSessionClient,
  type RemoteSessionTransport,
} from "../../../src/remote-agent/remote-session-client";
import { RemoteSessionTransportAdapter } from "../../../src/remote-agent/remote-session-transport";
import { resolveRemotePermissionRequest } from "../../../src/remote-agent/remote-interaction-authority";
import type { RuntimePermissionInteractionRequest } from "../../../src/permissions/permission-types";
import type { ResolvedSession } from "../../../src/transport/types";
import type { XacpxRuntimeEvent } from "../../../src/bridge/engine/runtime/runtime-contract";

const MOCK_AGENT = String.raw`
import { createInterface } from "node:readline";
function send(message) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"); }
function respond(id, result) { send({ id, result }); }
function update(sessionId, value) { send({ method: "session/update", params: { sessionId, update: value } }); }
const pending = new Map();
let nextId = 1000;
let pendingPrompt = null;
function request(method, params) {
  const id = nextId++;
  return new Promise((resolve) => { pending.set(id, resolve); send({ id, method, params }); });
}
let model = "model-a";
let effort = "medium";
function configOptions() {
  return [
    { type: "select", id: "model", name: "Model", category: "model", currentValue: model,
      options: [{ value: "model-a", name: "A" }, { value: "model-b", name: "B" }] },
    { type: "select", id: "effort", name: "Effort", category: "thought_level", currentValue: effort,
      options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ];
}
async function handle(message) {
  if (!message.method) {
    const resolve = pending.get(message.id);
    if (resolve) { pending.delete(message.id); resolve(message); }
    return;
  }
  const { id, method, params } = message;
  if (method === "initialize") return respond(id, { protocolVersion: 1, agentCapabilities: { fs: true, terminal: true } });
  if (method === "session/new") return respond(id, { sessionId: "mock-session-" + process.pid, configOptions: configOptions() });
  if (method === "session/set_model") { model = params.modelId; return respond(id, { configOptions: configOptions() }); }
  if (method === "session/set_config_option") {
    if (params.configId === "effort") effort = params.value;
    return respond(id, { configOptions: configOptions() });
  }
  if (method === "session/close") return respond(id, {});
  if (method === "session/cancel") {
    if (pendingPrompt) { respond(pendingPrompt.id, { stopReason: "cancelled" }); pendingPrompt = null; }
    return;
  }
  if (method === "session/prompt") {
    const sessionId = params.sessionId;
    const promptText = params.prompt.map((part) => part.text ?? "").join("");
    if (promptText === "wait") { pendingPrompt = { id, sessionId }; return; }
    if (promptText === "permission") {
      const permission = await request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "perm-1", title: "Edit hello", kind: "edit", rawInput: { path: "hello.txt" } },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "permission:" + JSON.stringify(permission.result) } });
      return respond(id, { stopReason: "end_turn" });
    }
    if (promptText === "question") {
      const question = await request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "interaction_question_1", title: "Pick a release channel", kind: "other" },
        options: [
          { optionId: "stable", name: "Stable", kind: "allow_once" },
          { optionId: "canary", name: "Canary", kind: "allow_once" },
        ],
      });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "question:" + JSON.stringify(question.result) } });
      return respond(id, { stopReason: "end_turn" });
    }
    if (promptText === "elicit") {
      const elicitation = await request("elicitation/create", {
        sessionId,
        mode: "form",
        message: "Need an answer from the operator",
        requestedSchema: { type: "object", properties: { answer: { type: "string" } }, required: ["answer"] },
      });
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "elicitation:" + JSON.stringify(elicitation.result) } });
      return respond(id, { stopReason: "end_turn" });
    }
    if (promptText === "state") {
      update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "state:" + model + ":" + effort } });
      return respond(id, { stopReason: "end_turn" });
    }
    const read = await request("fs/read_text_file", { sessionId, path: "hello.txt" });
    await request("fs/write_text_file", { sessionId, path: "from-agent.txt", content: "written-over-relay" });
    const terminal = await request("terminal/create", {
      sessionId, command: process.execPath,
      args: ["-e", "process.stdout.write(process.cwd())"], outputByteLimit: 4096,
    });
    const waited = await request("terminal/wait_for_exit", { sessionId, terminalId: terminal.result.terminalId });
    const output = await request("terminal/output", { sessionId, terminalId: terminal.result.terminalId });
    await request("terminal/release", { sessionId, terminalId: terminal.result.terminalId });
    update(sessionId, {
      sessionUpdate: "tool_call", toolCallId: "read-1", title: "Read hello", kind: "read", status: "completed",
      rawInput: { _toolName: "Read", path: "hello.txt" }, rawOutput: { content: read.result.content },
      content: [{ type: "content", content: { type: "text", text: read.result.content } }],
    });
    update(sessionId, {
      sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REMOTE_REPORT:" + JSON.stringify({
        read: read.result.content, waited: waited.result, output: output.result.output,
      }) },
    });
    return respond(id, { stopReason: "end_turn" });
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: "unknown method" } });
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => { void handle(JSON.parse(line)).catch((error) => send({ id: undefined, error: { code: -32603, message: String(error) } })); });
`;

class Mailbox {
  readonly messages: RelayEnvelope[] = [];
  private readonly listeners = new Set<() => void>();
  push(envelope: RelayEnvelope): void {
    this.messages.push(envelope);
    for (const listener of this.listeners) listener();
  }
  async wait(predicate: (envelope: RelayEnvelope) => boolean, timeoutMs = 5000): Promise<RelayEnvelope> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.messages.findIndex(predicate);
      if (index >= 0) return this.messages.splice(index, 1)[0]!;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error("timed out waiting for relay envelope");
      await new Promise<void>((resolve) => {
        const listener = (): void => { this.listeners.delete(listener); resolve(); };
        this.listeners.add(listener);
        setTimeout(listener, remaining);
      });
    }
  }
}

class RelayTransportError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "RelayTransportError"; }
}

async function makeStack() {
  const base = await mkdtemp(path.join(tmpdir(), "xacpx-relay-remote-e2e-"));
  const workspaceA = path.join(base, "workspaceA");
  const stateB = path.join(base, "stateB");
  await mkdir(workspaceA, { recursive: true });
  await mkdir(stateB, { recursive: true });
  await writeFile(path.join(workspaceA, "AGENTS.md"), "# A instructions\n", "utf8");
  await writeFile(path.join(workspaceA, "hello.txt"), "hello-from-A\n", "utf8");
  await writeFile(path.join(base, "secret.txt"), "outside-secret\n", "utf8");
  const agentPath = path.join(base, "mock-agent.mjs");
  await writeFile(agentPath, MOCK_AGENT, "utf8");

  const identities: Array<{ id: string; accountId: string; credential: string }> = [];
  const gateway = new InstanceGateway({
    instances: {
      verifyCredential: (id: string, credential: string) => identities.find((entry) => entry.id === id && entry.credential === credential),
      redeemPairingToken: () => null,
      registerInstanceForAccount: () => { throw new Error("unused"); },
      touch: () => {},
    } as never,
    accounts: { resolveLoginToken: () => null } as never,
    requestTimeoutMs: 5000,
    heartbeatIntervalMs: 60_000,
  });
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.on("listening", () => resolve()));
  wss.on("connection", (socket) => gateway.handleConnection(socket as unknown as GatewaySocket));
  const port = (wss.address() as { port: number }).port;
  const sockets: WebSocket[] = [];

  const connect = async (accountId: string) => {
    const id = `instance-${identities.length + 1}`;
    const credential = `credential-${id}`;
    identities.push({ id, accountId, credential });
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => { socket.once("open", () => resolve()); socket.once("error", reject); });
    const mailbox = new Mailbox();
    socket.on("message", (data) => {
      const decoded = decodeEnvelope(String(data));
      if (decoded.ok) mailbox.push(decoded.envelope);
    });
    socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "req", id: `auth-${id}`, type: MSG.instanceAuth, payload: { instanceId: id, credential } }));
    expect((await mailbox.wait((envelope) => envelope.id === `auth-${id}`)).payload).toEqual({ ok: true });
    await mailbox.wait((envelope) => envelope.type === MSG.agentDirectorySnapshot);
    return { id, socket, mailbox };
  };

  let nextRpc = 0;
  const rpc = async (client: { socket: WebSocket; mailbox: Mailbox }, type: string, payload: unknown): Promise<unknown> => {
    const id = `rpc-${++nextRpc}`;
    client.socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "req", id, type, payload }));
    return (await client.mailbox.wait((envelope) => envelope.kind === "res" && envelope.id === id)).payload;
  };

  const a = await connect("account-a");
  const b = await connect("account-a");
  const eventListeners = new Set<(payload: RemoteSessionEventPayload) => void>();
  const reverseListeners = new Set<(payload: RemoteExecCallPayload) => Promise<unknown>>();
  const host = new RemoteExecutionHost({
    stateDir: stateB,
    agentOverrides: { mock: [process.execPath, agentPath] },
    allowRemoteExecution: (agent) => agent === "mock",
    transportFactory: ({ leaseId, sourceInstanceId }) => ({
      sendCall: (call) => rpc(b, MSG.remoteExecCall, call),
      sendEvent: (payload) => b.socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "event", type: MSG.remoteSessionEvent, payload })),
    }),
  });

  const forwardedOpenPayloads: unknown[] = [];
  b.socket.once("close", () => { void host.dispose(); });
  b.socket.on("message", (data) => {
    const decoded = decodeEnvelope(String(data));
    if (!decoded.ok || decoded.envelope.kind !== "req") return;
    const envelope = decoded.envelope;
    void (async () => {
      const payload = envelope.payload as any;
      if (envelope.type === MSG.remoteSessionOpen) forwardedOpenPayloads.push(payload);
      let result: unknown;
      try {
        switch (envelope.type) {
          case MSG.remoteSessionOpen: result = await host.handleOpen(payload); break;
          case MSG.remoteSessionPrompt: result = await host.handlePrompt(payload); break;
          case MSG.remoteSessionCancel: result = await host.handleCancel(payload); break;
          case MSG.remoteSessionClose: result = await host.handleClose(payload); break;
          case MSG.remoteSessionSetModel: result = await host.handleSetModel(payload); break;
          case MSG.remoteSessionSetEffort: result = await host.handleSetEffort(payload); break;
          case MSG.remoteModelCatalogRead: result = await host.handleReadModelCatalog(payload); break;
          case MSG.remoteSessionNativeHistory: result = await host.handleReadNativeHistory(payload); break;
          default: result = errorPayload("invalid-request", "unknown host request");
        }
      } catch (error) {
        result = errorPayload(error instanceof RemoteExecutionError ? error.code : "REMOTE_HOST_FAILED", error instanceof Error ? error.message : String(error));
      }
      b.socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: envelope.id, type: envelope.type, payload: result }));
    })();
  });
  b.socket.on("message", (data) => {
    const decoded = decodeEnvelope(String(data));
    if (!decoded.ok || decoded.envelope.kind !== "event" || decoded.envelope.type !== MSG.remoteSessionEvent) return;
    const event = decoded.envelope.payload as RemoteSessionEventPayload;
    if (event.event.type === "closed") void host.onSourceDisconnected({ leaseId: event.leaseId, sourceInstanceId: a.id });
  });
  a.socket.on("message", (data) => {
    const decoded = decodeEnvelope(String(data));
    if (!decoded.ok || decoded.envelope.kind !== "req" || decoded.envelope.type !== MSG.remoteExecCall) return;
    const envelope = decoded.envelope;
    void (async () => {
      let result: unknown;
      for (const listener of reverseListeners) {
        result = await listener(envelope.payload as RemoteExecCallPayload);
      }
      a.socket.send(encodeEnvelope({ protocolVersion: RELAY_PROTOCOL_VERSION, kind: "res", id: envelope.id, type: envelope.type, payload: result }));
    })();
  });

  const transport: RemoteSessionTransport = {
    request: async <T,>(type: string, payload: unknown): Promise<T> => {
      const response = await rpc(a, type, payload);
      if (isErrorPayload(response)) throw new RelayTransportError(response.error.code, response.error.message);
      return response as T;
    },
    onEvent: (listener) => {
      eventListeners.add(listener);
      a.socket.on("message", (data) => {
        const decoded = decodeEnvelope(String(data));
        if (decoded.ok && decoded.envelope.kind === "event" && decoded.envelope.type === MSG.remoteSessionEvent) {
          listener(decoded.envelope.payload as RemoteSessionEventPayload);
        }
      });
      return () => eventListeners.delete(listener);
    },
    onReverseCall: (listener) => {
      reverseListeners.add(listener);
      return () => reverseListeners.delete(listener);
    },
  };
  const client = new RemoteSessionClient({ workspaceCwd: workspaceA, transport });
  const cleanup = async (): Promise<void> => {
    client.dispose();
    await host.dispose();
    for (const socket of sockets.splice(0)) socket.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  return { base, workspaceA, stateB, a, b, host, client, connect, forwardedOpenPayloads, cleanup };
}

const stacks: Array<Awaited<ReturnType<typeof makeStack>>> = [];
afterEach(async () => {
  await Promise.all(stacks.splice(0).map((stack) => stack.cleanup()));
});

async function collect(events: AsyncIterable<XacpxRuntimeEvent>): Promise<XacpxRuntimeEvent[]> {
  const out: XacpxRuntimeEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe("RemoteExecutionHost + RemoteSessionClient over real Relay Hub", () => {
  test("prompt round-trip reads/writes/executes on A, preserves tool identity, catalogs, history, and path privacy", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const opened = await stack.client.openSession({ targetInstanceId: stack.b.id, agent: "mock" });
    expect(opened.sessionId).toMatch(/^mock-session/);
    expect(JSON.stringify(stack.forwardedOpenPayloads)).not.toContain(stack.workspaceA);
    expect(JSON.stringify(stack.forwardedOpenPayloads)).toContain("AGENTS.md");
    expect((await readdir(path.join(opened.mirrorRoot, "fs"))).sort()).toEqual(["AGENTS.md"]);

    const turn = await stack.client.prompt(opened.leaseId, "run");
    const events = await collect(turn.events);
    const result = await turn.result;
    expect(result.status).toBe("completed");
    expect(await readFile(path.join(stack.workspaceA, "from-agent.txt"), "utf8")).toBe("written-over-relay");
    const tool = events.find((event) => event.type === "tool_call") as any;
    expect(tool).toMatchObject({ machineToolName: "Read", toolCallId: "read-1", status: "completed" });
    expect(tool.rawInput).toMatchObject({ _toolName: "Read", path: "hello.txt" });
    expect(tool.content).toBeDefined();
    const text = events.filter((event) => event.type === "text_delta").map((event) => (event as any).text).join("");
    expect(text).toContain("hello-from-A");
    expect(text).not.toContain(stack.workspaceA);
    expect(text).toContain(opened.mirrorRoot.replaceAll("\\", "/"));
    expect((await readdir(path.join(opened.mirrorRoot, "fs"))).sort()).toEqual(["AGENTS.md"]);

    expect(await stack.client.readModelCatalog(opened.leaseId, "mock")).toEqual({
      models: [{ id: "model-a", name: "A" }, { id: "model-b", name: "B" }],
      efforts: ["low", "high"],
      currentEffort: "medium",
    });
    expect(await stack.client.setModel(opened.leaseId, "model-b")).toEqual({ ok: true });
    expect(await stack.client.setEffort(opened.leaseId, "high")).toEqual({ ok: true });
    const history = await stack.client.readNativeHistory(opened.leaseId);
    const historyTool = history.messages.flatMap((message) => message.parts ?? []).find((part) => part.kind === "tool") as any;
    expect(historyTool.machineToolName).toBe("Read");
    expect(historyTool.rawInput).toMatchObject({ path: "hello.txt" });
    expect(history.messages.some((message) => message.text.includes("REMOTE_REPORT"))).toBe(true);

    await stack.client.closeSession(opened.leaseId);
    expect(stack.client.activeLeases()).toBe(0);
    expect(stack.host.activeLeases()).toBe(0);
  });

  test("B permission and elicitation requests round-trip through the Hub to A and resume execution", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const opened = await stack.client.openSession({
      targetInstanceId: stack.b.id,
      agent: "mock",
    });
    const interactions: Array<{ method: string; params: Record<string, unknown> }> = [];
    stack.client.setInteractionHandler(async (request) => {
      interactions.push({ method: request.method, params: request.params });
      if (request.method === "resolvePermissionRequest") return { outcome: "allow_once" };
      if (request.method === "resolveElicitationRequest") return { action: "accept", content: { answer: "approved" } };
      return { action: "cancel" };
    });

    const permissionTurn = await stack.client.prompt(opened.leaseId, "permission", { interactionId: "turn-permission" });
    const permissionEvents = await collect(permissionTurn.events);
    expect(await permissionTurn.result).toMatchObject({ status: "completed" });
    expect(permissionEvents.filter((event) => event.type === "text_delta").map((event) => (event as any).text).join(""))
      .toContain('permission:{"outcome":{"outcome":"selected","optionId":"allow"}}');

    const elicitationTurn = await stack.client.prompt(opened.leaseId, "elicit", { interactionId: "turn-elicit" });
    const elicitationEvents = await collect(elicitationTurn.events);
    expect(await elicitationTurn.result).toMatchObject({ status: "completed" });
    expect(elicitationEvents.filter((event) => event.type === "text_delta").map((event) => (event as any).text).join(""))
      .toContain('elicitation:{"action":"accept","content":{"answer":"approved"}}');

    expect(interactions.map((entry) => entry.method)).toEqual(["resolvePermissionRequest", "resolveElicitationRequest"]);
    expect(interactions[0]!.params).toMatchObject({
      interactionId: "turn-permission",
      kind: "edit",
      rawInput: { path: "hello.txt" },
      availableOutcomes: ["allow_once", "reject_once"],
      raw: { toolCall: { toolCallId: "perm-1", title: "Edit hello", kind: "edit", rawInput: { path: "hello.txt" } } },
    });
    expect(interactions[1]!.params).toMatchObject({ interactionId: "turn-elicit", agentName: "mock" });
    expect(JSON.stringify(interactions)).not.toContain(stack.workspaceA);

    await stack.client.closeSession(opened.leaseId);
  });

  test("a question-style permission returns the selected answer even under approve-all", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const interactions: Array<Record<string, unknown>> = [];
    const elicitations: unknown[] = [];
    stack.client.setInteractionHandler(async (request) => {
      if (request.method !== "resolvePermissionRequest") return { action: "cancel" };
      interactions.push(request.params);
      return await resolveRemotePermissionRequest({
        config: { permissionMode: "approve-all", nonInteractivePermissions: "deny" },
        broker: { requestPermission: async () => { throw new Error("tool broker must not run"); } } as never,
        elicitationBroker: {
          resolveElicitation: async (input) => {
            elicitations.push(input);
            return { action: "accept", content: { answer: "canary" } };
          },
        } as never,
        request: request.params as unknown as RuntimePermissionInteractionRequest,
      });
    });

    const opened = await stack.client.openSession({ targetInstanceId: stack.b.id, agent: "mock" });
    const turn = await stack.client.prompt(opened.leaseId, "question", { interactionId: "turn-question" });
    const events = await collect(turn.events);
    expect(await turn.result).toMatchObject({ status: "completed" });
    expect(events.filter((event) => event.type === "text_delta").map((event) => (event as any).text).join(""))
      .toContain('question:{"outcome":{"outcome":"selected","optionId":"canary"}}');
    expect(interactions).toHaveLength(1);
    expect(interactions[0]).toMatchObject({
      agentName: "mock",
      interactionId: "turn-question",
      raw: { toolCall: { toolCallId: "interaction_question_1", title: "Pick a release channel" } },
    });
    expect(elicitations).toHaveLength(1);

    await stack.client.closeSession(opened.leaseId);
  });

  test("B forwards a permission request to A even without a human turn route", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const interactions: string[] = [];
    stack.client.setInteractionHandler(async (request) => {
      interactions.push(request.method);
      return { outcome: "reject_once" };
    });

    const opened = await stack.client.openSession({ targetInstanceId: stack.b.id, agent: "mock" });
    const deniedTurn = await stack.client.prompt(opened.leaseId, "permission");
    const deniedEvents = await collect(deniedTurn.events);
    expect(await deniedTurn.result).toMatchObject({ status: "completed" });
    expect(deniedEvents.filter((event) => event.type === "text_delta").map((event) => (event as any).text).join(""))
      .toContain('permission:{"outcome":{"outcome":"selected","optionId":"reject"}}');
    expect(interactions).toEqual(["resolvePermissionRequest"]);

    await stack.client.closeSession(opened.leaseId);
  });

  test("the same remote lease completes three consecutive turns without stalling", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const opened = await stack.client.openSession({ targetInstanceId: stack.b.id, agent: "mock" });
    for (let turn = 1; turn <= 3; turn += 1) {
      const pending = await stack.client.prompt(opened.leaseId, `turn-${turn}`);
      const events = await collect(pending.events);
      expect(await pending.result).toMatchObject({ status: "completed" });
      expect(events.some((event) => event.type === "text_delta")).toBe(true);
    }
  });

  test("a hot model and effort switch reaches the live lease on B before the next turn", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const adapter = new RemoteSessionTransportAdapter({
      client: stack.client,
      targetInstanceId: stack.b.id,
    });
    const session: ResolvedSession = {
      alias: "direct-hot",
      agent: "mock",
      workspace: "backend",
      transportSession: "direct-hot",
      cwd: stack.workspaceA,
      model: "model-a",
      effort: "medium",
    };
    try {
      await adapter.ensureSession(session);
      const first = await adapter.prompt(session, "state");
      expect(first.text).toBe("state:model-a:medium");

      const switched = { ...session, model: "model-b", effort: "high" };
      await adapter.ensureSession(switched);
      const second = await adapter.prompt(switched, "state");
      expect(second.text).toBe("state:model-b:high");
    } finally {
      await adapter.dispose();
    }
  });

  test("cross-account and unauthorized agents fail closed", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const foreign = await stack.connect("account-b");
    for (const [target, agent, code] of [[foreign.id, "mock", "DELIVERY_DENIED"], [stack.b.id, "forbidden", "REMOTE_AGENT_NOT_ALLOWED"]] as const) {
      let error: Error | undefined;
      try {
        await stack.client.openSession({ targetInstanceId: target, agent });
      } catch (caught) {
        error = caught instanceof Error ? caught : new Error(String(caught));
      }
      expect((error as RelayTransportError).code).toBe(code);
    }
    expect(stack.client.activeLeases()).toBe(0);
    expect(stack.host.activeLeases()).toBe(0);
  });

  test("B disconnect cancels A's run and cleans both lease sides", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const opened = await stack.client.openSession({ targetInstanceId: stack.b.id, agent: "mock" });
    // A control-frame event uses a synthetic run and exercises the same closed path.
    const turn = await stack.client.prompt(opened.leaseId, "wait");
    stack.b.socket.close();
    expect((await turn.result).status).toBe("cancelled");
    expect(stack.client.activeLeases()).toBe(0);
    expect(stack.host.activeLeases()).toBe(0);
  });

  test("A disconnect automatically aborts the host turn and removes its lease", async () => {
    const stack = await makeStack();
    stacks.push(stack);
    const opened = await stack.client.openSession({ targetInstanceId: stack.b.id, agent: "mock" });
    await stack.client.prompt(opened.leaseId, "wait");
    stack.a.socket.close();
    const deadline = Date.now() + 3000;
    while (stack.host.activeLeases() > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(stack.host.activeLeases()).toBe(0);
    expect(opened.leaseId).toBeTruthy();
  });
});
