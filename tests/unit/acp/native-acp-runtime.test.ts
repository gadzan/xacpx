import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import {
  createNativeAcpRuntime,
  type AcpClientFactory,
  type NativeAcpClient,
} from "../../../src/acp/native-acp-runtime";
import type { AcpClientOptions, AcpRuntimeEvent } from "../../../src/acp/acp-client";
import { AcpSessionStore } from "../../../src/acp/acp-session-store";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

function modelOption(currentValue = "model-a"): SessionConfigOption {
  return {
    type: "select",
    id: "model",
    name: "Model",
    category: "model",
    currentValue,
    options: [
      { value: "model-a", name: "Model A" },
      { value: "model-b", name: "Model B" },
    ],
  };
}

function effortOption(currentValue = "medium"): SessionConfigOption {
  return {
    type: "select",
    id: "effort",
    name: "Effort",
    category: "thought_level",
    currentValue,
    options: [
      { value: "low", name: "Low" },
      { value: "high", name: "High" },
    ],
  };
}

interface MockClientOptions {
  configOptions?: SessionConfigOption[];
  sessionId?: string;
  /** Commands an Agent includes directly in its setup responses. */
  initialCommands?: unknown[];
  /** Live notification sent before the setup response resolves. */
  liveCommandsBeforeResponse?: Array<{ name: string; description?: string; hasInput?: boolean; kind?: "command" | "skill" }>;
  /** Advertised ACP capabilities; the runtime never assumes a session method. */
  agentCapabilities?: Record<string, unknown>;
  prompt?: (params: unknown) => { result: Promise<never> | Promise<{ stopReason: "end_turn" | "cancelled"; _meta?: Record<string, unknown> }>; events: AsyncIterable<AcpRuntimeEvent> };
}

function makeClient(options: MockClientOptions = {}, getClientOptions?: () => AcpClientOptions | undefined) {
  const calls: Record<string, unknown[][]> = {
    initialize: [], newSession: [], loadSession: [], resumeSession: [], prompt: [], cancel: [],
    setMode: [], setModel: [], setConfigOption: [], closeSession: [], listSessions: [], close: [],
  };
  const configOptions = options.configOptions ?? [modelOption(), effortOption()];
  // A real agent remembers applied values across calls: model survives an
  // effort change and vice versa. The snapshot assertions depend on it.
  let currentModel = modelOption().currentValue;
  let currentEffort = effortOption().currentValue;
  const raw = {
    initialize: async (params: unknown) => {
      calls.initialize!.push([params]);
      return {
        protocolVersion: 1,
        agentCapabilities: options.agentCapabilities ?? {
          loadSession: true,
          sessionCapabilities: { resume: {}, list: {} },
        },
      };
    },
    newSession: async (params: unknown) => {
      calls.newSession!.push([params]);
      const sessionId = options.sessionId ?? "acp-session-1";
      if (options.liveCommandsBeforeResponse) {
        await getClientOptions?.()?.onSessionUpdate?.({
          type: "status",
          tag: "commands",
          text: "",
          availableCommands: options.liveCommandsBeforeResponse,
        } as unknown as AcpRuntimeEvent, {
          sessionId,
          update: { sessionUpdate: "available_commands_update", availableCommands: options.liveCommandsBeforeResponse },
        } as never);
      }
      return {
        sessionId,
        configOptions,
        ...(options.initialCommands !== undefined ? { availableCommands: options.initialCommands } : {}),
      };
    },
    resumeSession: async (params: unknown) => {
      calls.resumeSession!.push([params]);
      return {
        sessionId: (params as { sessionId: string }).sessionId,
        configOptions,
        ...(options.initialCommands !== undefined ? { availableCommands: options.initialCommands } : {}),
      };
    },
    loadSession: async (params: unknown) => {
      calls.loadSession!.push([params]);
      return {
        sessionId: (params as { sessionId: string }).sessionId,
        configOptions,
        ...(options.initialCommands !== undefined ? { availableCommands: options.initialCommands } : {}),
      };
    },
    prompt: (params: unknown) => {
      calls.prompt!.push([params]);
      return options.prompt?.(params) ?? {
        result: Promise.resolve({ stopReason: "end_turn" as const }),
        events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})(),
      };
    },
    cancel: async (params: unknown) => { calls.cancel!.push([params]); },
    setMode: async (params: unknown) => { calls.setMode!.push([params]); return {}; },
    setModel: async (params: unknown) => {
      calls.setModel!.push([params]);
      currentModel = (params as { modelId: string }).modelId;
      return { configOptions: [modelOption(currentModel), effortOption(currentEffort)] };
    },
    setConfigOption: async (params: unknown) => {
      calls.setConfigOption!.push([params]);
      const { configId, value } = params as { configId: string; value: string };
      if (configId === "model") currentModel = value;
      if (configId === "effort") currentEffort = value;
      return { configOptions: [modelOption(currentModel), effortOption(currentEffort)] };
    },
    closeSession: async (params: unknown) => { calls.closeSession!.push([params]); return {}; },
    listSessions: async (params: unknown) => {
      calls.listSessions!.push([params]);
      return { sessions: [{ sessionId: "native-1", cwd: "/workspace", title: "Native" }], nextCursor: null };
    },
    close: async () => { calls.close!.push([]); },
  };
  return { client: raw as unknown as NativeAcpClient, calls };
}

async function makeRuntime(options: MockClientOptions = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-native-runtime-"));
  temporaryDirectories.push(stateDir);
  const store = new AcpSessionStore(stateDir);
  let latestClientOptions: AcpClientOptions | undefined;
  const mock = makeClient(options, () => latestClientOptions);
  const factoryOptions: AcpClientOptions[] = [];
  const clientFactory: AcpClientFactory = (clientOptions) => {
    latestClientOptions = clientOptions;
    factoryOptions.push(clientOptions);
    return mock.client;
  };
  const runtime = createNativeAcpRuntime({
    stateDir,
    agentOverrides: { mock: ["mock-agent", "--acp"] },
    clientFactory,
  });
  return { runtime, store, stateDir, calls: mock.calls, factoryOptions };
}

describe("NativeAcpRuntime", () => {
  test("cold-starts, applies the requested model, and reuses the warm session", async () => {
    const { runtime, store, calls, factoryOptions } = await makeRuntime();
    const first = await runtime.ensure({
      sessionKey: "wx:test",
      agent: "mock",
      cwd: "/workspace",
      sessionOptions: { model: "model-b" },
    });

    expect(first).toMatchObject({
      sessionKey: "wx:test",
      runtimeSessionName: "wx:test",
      acpxRecordId: "wx:test",
      agentSessionId: "acp-session-1",
    });
    expect(factoryOptions[0]).toMatchObject({ command: "mock-agent", args: ["--acp"], cwd: path.resolve("/workspace") });
    expect(calls.newSession).toHaveLength(1);
    expect(calls.setModel).toEqual([[{ sessionId: "acp-session-1", modelId: "model-b" }]]);
    expect((await store.load("wx:test"))?.model).toBe("model-b");

    const second = await runtime.ensure({ sessionKey: "wx:test", agent: "mock", cwd: "/workspace" });
    expect(second).toBe(first);
    expect(factoryOptions).toHaveLength(1);
    expect(calls.newSession).toHaveLength(1);
  });

  test("keeps live setup commands over stale setup responses and tolerates malformed response commands", async () => {
    const live = [{ name: "live", description: "Live skill", hasInput: true, kind: "skill" as const }];
    const cold = await makeRuntime({
      initialCommands: [{ name: "stale", description: "Stale" }],
      liveCommandsBeforeResponse: live,
    });
    const handle = await cold.runtime.ensure({
      sessionKey: "commands-race",
      agent: "mock",
      cwd: "/workspace",
    });
    expect(await cold.runtime.getStatus(handle)).toMatchObject({ availableCommands: live });

    const emptied = await makeRuntime({ initialCommands: [], liveCommandsBeforeResponse: live });
    const emptiedHandle = await emptied.runtime.ensure({
      sessionKey: "commands-race-empty",
      agent: "mock",
      cwd: "/workspace",
    });
    expect(await emptied.runtime.getStatus(emptiedHandle)).toMatchObject({ availableCommands: live });

    const malformed = await makeRuntime({ initialCommands: [null, { name: "" }, { name: 42 }] });
    const malformedHandle = await malformed.runtime.ensure({
      sessionKey: "commands-malformed",
      agent: "mock",
      cwd: "/workspace",
    });
    expect(await malformed.runtime.getStatus(malformedHandle)).toMatchObject({ availableCommands: [] });
  });

  test("reports availableCommands carried by session setup responses", async () => {
    const rawCommands = [
      { name: "deploy", description: "Deploy the app", input: { hint: "env" }, _meta: { kind: "skill" } },
      { name: "status", description: "Show status" },
    ];
    const cold = await makeRuntime({ initialCommands: rawCommands });
    const handle = await cold.runtime.ensure({
      sessionKey: "commands-cold",
      agent: "mock",
      cwd: "/workspace",
    });
    expect(await cold.runtime.getStatus(handle)).toMatchObject({
      availableCommands: [
        { name: "deploy", description: "Deploy the app", hasInput: true, kind: "skill" },
        { name: "status", description: "Show status", hasInput: false },
      ],
    });

    const resumed = await makeRuntime({ initialCommands: [{ name: "resume-skill", description: "Resumed skill", input: { hint: "x" }, _meta: { kind: "skill" } }] });
    const resumedHandle = await resumed.runtime.ensure({
      sessionKey: "commands-resumed",
      agent: "mock",
      cwd: "/workspace",
      resumeSessionId: "native-existing",
    });
    expect(resumed.calls.newSession).toHaveLength(0);
    expect(resumed.calls.resumeSession).toHaveLength(1);
    expect(await resumed.runtime.getStatus(resumedHandle)).toMatchObject({
      availableCommands: [{ name: "resume-skill", description: "Resumed skill", hasInput: true, kind: "skill" }],
    });
  });

  test("resumes an explicit native session id on a cold ensure", async () => {
    const { runtime, calls } = await makeRuntime();
    const handle = await runtime.ensure({
      sessionKey: "native-attach",
      agent: "mock",
      cwd: "/workspace",
      resumeSessionId: "native-existing",
    });

    expect(handle.agentSessionId).toBe("native-existing");
    expect(calls.newSession).toHaveLength(0);
    expect(calls.resumeSession).toEqual([[{
      sessionId: "native-existing",
      cwd: path.resolve("/workspace"),
      mcpServers: [],
    }]]);
  });

  test("falls back to session/load when the agent advertises load but not resume", async () => {
    // A guard proxy (or an older agent) hides resume while supporting load;
    // sending an unadvertised method would fail the whole ensure.
    const { runtime, calls } = await makeRuntime({
      agentCapabilities: { loadSession: true },
    });
    const handle = await runtime.ensure({
      sessionKey: "native-load-only",
      agent: "mock",
      cwd: "/workspace",
      resumeSessionId: "native-existing",
    });

    expect(calls.resumeSession).toHaveLength(0);
    expect(calls.loadSession).toEqual([[{ sessionId: "native-existing", cwd: path.resolve("/workspace"), mcpServers: [] }]]);
    expect(handle.agentSessionId).toBe("native-existing");
  });

  test("starts a new session when neither resume nor load is advertised", async () => {
    const { runtime, calls } = await makeRuntime({ agentCapabilities: {} });
    const handle = await runtime.ensure({
      sessionKey: "native-nothing",
      agent: "mock",
      cwd: "/workspace",
      resumeSessionId: "native-existing",
    });

    expect(calls.resumeSession).toHaveLength(0);
    expect(calls.loadSession).toHaveLength(0);
    expect(calls.newSession).toHaveLength(1);
    expect(handle.agentSessionId).toBe("acp-session-1");
  });

  test("reuses a stored session after a local close and resumes it in a fresh runtime", async () => {
    const first = await makeRuntime();
    const handle = await first.runtime.ensure({ sessionKey: "persistent", agent: "mock", cwd: "/workspace" });
    await first.runtime.close(handle);
    expect((await first.store.load("persistent"))?.closed).toBe(true);
    expect(first.calls.closeSession).toHaveLength(0);

    const second = await makeRuntime();
    await second.store.save({
      sessionKey: "persistent",
      acpSessionId: "acp-session-1",
      agent: "mock",
      agentCommand: ["mock-agent", "--acp"],
      cwd: "/workspace",
      closed: true,
    });
    const resumed = await second.runtime.ensure({ sessionKey: "persistent", agent: "mock", cwd: "/workspace" });
    expect(resumed.agentSessionId).toBe("acp-session-1");
    expect(second.calls.resumeSession).toHaveLength(1);
    expect(second.calls.newSession).toHaveLength(0);
  });

  test("classifies a missing model capability and an unadvertised model", async () => {
    const unsupported = await makeRuntime({ configOptions: [effortOption()] });
    await expect(unsupported.runtime.ensure({
      sessionKey: "no-model",
      agent: "mock",
      cwd: "/workspace",
      sessionOptions: { model: "model-a" },
    })).rejects.toMatchObject({ code: "ACP_MODEL_UNSUPPORTED", reason: "missing-capability" });
    expect(unsupported.calls.close).toHaveLength(1);
    expect(await unsupported.store.load("no-model")).toBeUndefined();

    const unadvertised = await makeRuntime();
    await expect(unadvertised.runtime.ensure({
      sessionKey: "bad-model",
      agent: "mock",
      cwd: "/workspace",
      sessionOptions: { model: "missing" },
    })).rejects.toMatchObject({ code: "ACP_MODEL_UNSUPPORTED", reason: "unadvertised-model" });
    expect(unadvertised.calls.setModel).toHaveLength(0);
  });

  test("streams normalized text, merged tool calls, prompt metadata, and result metadata", async () => {
    async function* events(): AsyncIterable<AcpRuntimeEvent> {
      yield { type: "text_delta", text: "Thinking", stream: "thought", messageId: "thought-1" };
      yield { type: "text_delta", text: "Hello.", stream: "output", messageId: "message-1" };
      yield {
        type: "tool_call",
        text: "Read",
        tag: "tool_call",
        toolCallId: "tool-1",
        title: "Read",
        kind: "read",
        status: "in_progress",
        rawInput: { path: "README.md" },
        _meta: { provider: { toolName: "Read" } },
      };
      yield { type: "text_delta", text: "After", stream: "output" };
      yield {
        type: "tool_call",
        text: "tool call",
        tag: "tool_call_update",
        toolCallId: "tool-1",
        title: "tool call",
        status: "completed",
        rawOutput: { text: "done" },
      };
    }
    const { runtime, calls } = await makeRuntime({
      prompt: () => ({
        events: events(),
        result: Promise.resolve({ stopReason: "end_turn", _meta: { trace: "result-meta" } }),
      }),
    });
    const handle = await runtime.ensure({ sessionKey: "stream", agent: "mock", cwd: "/workspace" });
    const turn = runtime.startTurn({
      handle,
      text: "hello",
      attachments: [{ mediaType: "image/png", data: "aGVsbG8=" }],
      _meta: { trace: "prompt-meta" },
    });
    await turn.promptStarted;
    const streamed: AcpRuntimeEvent[] = [];
    for await (const event of turn.events) streamed.push(event);

    expect(calls.prompt).toEqual([[{
      sessionId: "acp-session-1",
      prompt: [
        { type: "text", text: "hello" },
        { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
      ],
      _meta: { trace: "prompt-meta" },
    }]]);
    expect(streamed[0]).toMatchObject({ type: "text_delta", text: "Thinking", stream: "thought" });
    expect(streamed[1]).toMatchObject({ type: "text_delta", text: "Hello." });
    expect(streamed[2]).toMatchObject({ type: "tool_call", _meta: { provider: { toolName: "Read" } } });
    expect(streamed[3]).toMatchObject({ type: "text_delta", text: "\n\nAfter" });
    expect(streamed[4]).toMatchObject({
      type: "tool_call",
      toolCallId: "tool-1",
      title: "Read",
      kind: "read",
      status: "completed",
      rawInput: { path: "README.md" },
      rawOutput: { text: "done" },
    });
    expect((streamed[4] as { firstSeen?: number }).firstSeen).toBe((streamed[2] as { firstSeen?: number }).firstSeen);
    expect(await turn.result).toEqual({
      status: "completed",
      stopReason: "end_turn",
      meta: { trace: "result-meta" },
    });
  });

  test("cancels an in-flight turn and maps the cancelled result", async () => {
    const deferred = Promise.withResolvers<{ stopReason: "cancelled"; _meta?: Record<string, unknown> }>();
    const { runtime, calls } = await makeRuntime({
      prompt: () => ({ result: deferred.promise, events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})() }),
    });
    const handle = await runtime.ensure({ sessionKey: "cancel", agent: "mock", cwd: "/workspace" });
    const turn = runtime.startTurn({ handle, text: "wait" });
    await turn.cancel();
    await turn.cancel();
    expect(calls.cancel).toEqual([[{ sessionId: "acp-session-1" }]]);
    deferred.resolve({ stopReason: "cancelled", _meta: { reason: "user" } });
    expect(await turn.result).toEqual({ status: "cancelled", stopReason: "cancelled", meta: { reason: "user" } });

    await runtime.cancel(handle);
    expect(calls.cancel).toHaveLength(2);
  });

  test("abort signals cancel the active turn", async () => {
    const controller = new AbortController();
    const { runtime, calls } = await makeRuntime({
      prompt: () => ({
        result: new Promise<{ stopReason: "cancelled" }>(() => {}),
        events: (async function* (): AsyncIterable<AcpRuntimeEvent> {})(),
      }),
    });
    const handle = await runtime.ensure({ sessionKey: "abort", agent: "mock", cwd: "/workspace" });
    const turn = runtime.startTurn({ handle, text: "wait", signal: controller.signal });
    controller.abort();
    await Promise.resolve();
    expect(calls.cancel).toEqual([[{ sessionId: "acp-session-1" }]]);
    void turn;
  });

  test("applies controls, returns the accepted config snapshot, status, and native list", async () => {
    const { runtime, calls } = await makeRuntime();
    const handle = await runtime.ensure({ sessionKey: "controls", agent: "mock", cwd: "/workspace" });
    await runtime.setMode(handle, "ask");
    await runtime.setModel(handle, "model-b");
    const snapshot = await runtime.setConfigOption(handle, "effort", "high");

    expect(calls.setMode).toEqual([[{ sessionId: "acp-session-1", modeId: "ask" }]]);
    expect(calls.setModel).toEqual([[{ sessionId: "acp-session-1", modelId: "model-b" }]]);
    expect(calls.setConfigOption).toEqual([[{ sessionId: "acp-session-1", configId: "effort", value: "high" }]]);
    expect(snapshot).toEqual({
      options: [
        { id: "model", currentValue: "model-b" },
        { id: "effort", currentValue: "high" },
      ],
    });
    expect(await runtime.getStatus(handle)).toMatchObject({
      acpxRecordId: "controls",
      backendSessionId: "acp-session-1",
      agentSessionId: "acp-session-1",
      models: { currentModelId: "model-b", availableModelIds: ["model-a", "model-b"] },
      details: { cwd: path.resolve("/workspace"), closed: false },
    });
    expect(await runtime.listSessions(handle, { cursor: "next" })).toEqual({
      sessions: [{ sessionId: "native-1", cwd: "/workspace", title: "Native" }],
      nextCursor: null,
    });
    expect(calls.listSessions).toEqual([[{ cwd: path.resolve("/workspace"), cursor: "next" }]]);
  });

  test("discard closes the native session and removes persistent state", async () => {
    const { runtime, store, calls } = await makeRuntime();
    const handle = await runtime.ensure({ sessionKey: "discard", agent: "mock", cwd: "/workspace" });
    await runtime.close(handle, { discardPersistentState: true });

    expect(calls.closeSession).toEqual([[{ sessionId: "acp-session-1" }]]);
    expect(calls.close).toHaveLength(1);
    expect(await store.load("discard")).toBeUndefined();
    await expect(runtime.getStatus(handle)).rejects.toThrow("ACP session not found");
  });
});

describe("CP-005 Claude local plugin injection", () => {
  const plugins = [{ type: "local" as const, path: "/plugins/demo" }];
  const ameta = { claudeCode: { options: { plugins } } };

  async function makeClaudeRuntime(withPlugins: boolean) {
    const stateDir = await mkdtemp(join(tmpdir(), "xacpx-cp005-runtime-"));
    temporaryDirectories.push(stateDir);
    const store = new AcpSessionStore(stateDir);
    const mock = makeClient();
    const runtime = createNativeAcpRuntime({
      stateDir,
      agentOverrides: { claude: ["claude-agent", "--acp"] },
      clientFactory: () => mock.client,
      ...(withPlugins ? { claudePlugins: plugins } : {}),
    });
    return { runtime, store, calls: mock.calls };
  }

  test("newSession carries _meta.claudeCode.options.plugins for the claude driver", async () => {
    const { runtime, calls } = await makeClaudeRuntime(true);
    await runtime.ensure({ sessionKey: "cp005-new", agent: "claude", cwd: "/workspace" });
    expect(calls.newSession).toHaveLength(1);
    expect(calls.newSession![0]![0]).toMatchObject({ _meta: ameta });
  });

  test("resumeSession carries the same _meta on reconnect", async () => {
    const { runtime, store, calls } = await makeClaudeRuntime(true);
    await runtime.ensure({ sessionKey: "cp005-resume", agent: "claude", cwd: "/workspace" });
    const stored = await store.load("cp005-resume");
    expect(stored?.acpSessionId).toBe("acp-session-1");
    const second = await makeClaudeRuntime(true);
    void second;
    await runtime.close({ sessionKey: "cp005-resume", agentSessionId: "acp-session-1" } as never);
    await runtime.ensure({ sessionKey: "cp005-resume", agent: "claude", cwd: "/workspace", resumeSessionId: "acp-session-1" });
    expect(calls.resumeSession ?? calls.loadSession).toBeDefined();
    const attaches = [...(calls.resumeSession ?? []), ...(calls.loadSession ?? [])];
    expect(attaches.length).toBeGreaterThan(0);
    expect(attaches[0]![0]).toMatchObject({ _meta: ameta });
  });

  test("empty/absent plugin list and non-Claude drivers attach no _meta at all", async () => {
    const plain = await makeClaudeRuntime(false);
    await plain.runtime.ensure({ sessionKey: "cp005-plain", agent: "claude", cwd: "/workspace" });
    expect(plain.calls.newSession![0]![0]).not.toHaveProperty("_meta");

    const stateDir = await mkdtemp(join(tmpdir(), "xacpx-cp005-runtime-"));
    temporaryDirectories.push(stateDir);
    const mock = makeClient();
    const other = createNativeAcpRuntime({
      stateDir,
      agentOverrides: { mock: ["mock-agent", "--acp"] },
      clientFactory: () => mock.client,
      claudePlugins: plugins,
    });
    await other.ensure({ sessionKey: "cp005-other", agent: "mock", cwd: "/workspace" });
    expect(mock.calls.newSession![0]![0]).not.toHaveProperty("_meta");
  });

  test("per-ensure claudePlugins override the adapter-level list", async () => {
    const { runtime, calls } = await makeClaudeRuntime(false);
    await runtime.ensure({ sessionKey: "cp005-override", agent: "claude", cwd: "/workspace", claudePlugins: plugins } as never);
    expect(calls.newSession![0]![0]).toMatchObject({ _meta: ameta });
  });
});

describe("CP-005 R2 regressions", () => {
  const plugins = [{ type: "local" as const, path: "/plugins/demo" }];
  const ameta = { claudeCode: { options: { plugins } } };

  async function makeRuntimeWithPlugins(withPlugins: boolean, agentName = "claude") {
    const stateDir = await mkdtemp(join(tmpdir(), "xacpx-cp005r2-runtime-"));
    temporaryDirectories.push(stateDir);
    const mock = makeClient();
    const runtime = createNativeAcpRuntime({
      stateDir,
      agentOverrides: { [agentName]: ["claude-agent", "--acp"] },
      clientFactory: () => mock.client,
      ...(withPlugins ? { claudePlugins: plugins } : {}),
    });
    return { runtime, calls: mock.calls };
  }

  test("P1-1: managed alias agent injects plugins when driver is claude", async () => {
    const { runtime, calls } = await makeRuntimeWithPlugins(true, "xacpx-managed-claude-abc123");
    await runtime.ensure({ sessionKey: "r2-alias", agent: "xacpx-managed-claude-abc123", driver: "claude", cwd: "/workspace" } as never);
    expect(calls.newSession![0]![0]).toMatchObject({ _meta: ameta });
  });

  test("P1-1: driver wins over agent name (non-claude driver with claude alias gets no _meta)", async () => {
    const { runtime, calls } = await makeRuntimeWithPlugins(true, "claude");
    await runtime.ensure({ sessionKey: "r2-alias2", agent: "claude", driver: "codex", cwd: "/workspace" } as never);
    expect(calls.newSession![0]![0]).not.toHaveProperty("_meta");
  });

  test("P3: load-only agent (no resume capability) still injects on session/load", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "xacpx-cp005r2-load-"));
    temporaryDirectories.push(stateDir);
    const mock = makeClient({ agentCapabilities: { loadSession: true } });
    const runtime = createNativeAcpRuntime({
      stateDir,
      agentOverrides: { claude: ["claude-agent", "--acp"] },
      clientFactory: () => mock.client,
      claudePlugins: plugins,
    });
    await runtime.ensure({ sessionKey: "r2-load", agent: "claude", cwd: "/workspace", resumeSessionId: "acp-session-1" });
    expect(mock.calls.resumeSession).toHaveLength(0);
    expect(mock.calls.loadSession![0]![0]).toMatchObject({ _meta: ameta });
  });

  test("P2-1: syncTeamTools reconfigure reuses the per-ensure plugin override", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "xacpx-cp005r2-team-"));
    temporaryDirectories.push(stateDir);
    const mock = makeClient({ agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, list: {} } } });
    let resolveCalls = 0;
    const binding = { bindingId: "b1", authorize: async () => ({ ok: true as const }), callTool: async () => ({}) };
    const runtime = createNativeAcpRuntime({
      stateDir,
      permissionMode: "approve-all",
      agentOverrides: { claude: ["claude-agent", "--acp"] },
      clientFactory: () => mock.client,
      teamToolsHost: {
        resolveSessionBinding: () => (++resolveCalls === 1 ? binding : { bindingId: "b2", authorize: async () => ({ ok: true as const }), callTool: async () => ({}) }),
        sessionBindingRetained: () => false,
      } as never,
    });
    const handle = await runtime.ensure({ sessionKey: "r2-team", agent: "claude", cwd: "/workspace", claudePlugins: plugins } as never);
    await runtime.syncTeamTools(handle);
    const attaches = [...(mock.calls.resumeSession ?? []), ...(mock.calls.loadSession ?? [])];
    expect(attaches.length).toBeGreaterThan(0);
    expect(attaches[attaches.length - 1]![0]).toMatchObject({ _meta: ameta });
  });
});
