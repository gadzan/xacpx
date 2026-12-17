import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  AcpClient,
  mapAcpSessionUpdate,
  mapAvailableCommands,
  type AcpClientOptions,
  type AcpRuntimeEvent,
} from "../../../src/acp/acp-client";
import { machineToolNameOf } from "../../../src/transport/machine-tool-name";

const MOCK_AGENT_SOURCE = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const logFile = process.env.MOCK_AGENT_LOG;
function record(message) {
  if (logFile) appendFileSync(logFile, JSON.stringify(message) + "\n");
}
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}
function respond(id, result) { send({ id, result }); }
function fail(id, code, message, data) { send({ id, error: { code, message, ...(data === undefined ? {} : { data }) } }); }
function update(sessionId, value) {
  send({ method: "session/update", params: { sessionId, update: value } });
}

const pendingRequests = new Map();
let nextRequestId = 1000;
function request(method, params) {
  const id = nextRequestId++;
  return new Promise((resolve) => {
    pendingRequests.set(id, resolve);
    record({ id, method, params });
    send({ id, method, params });
  });
}

const sessions = new Map();
let nextSession = 1;
let pendingPrompt = null;
const modelOption = {
  type: "select",
  id: "model",
  name: "Model",
  category: "model",
  currentValue: "model-a",
  options: [
    { value: "model-a", name: "Model A" },
    { value: "model-b", name: "Model B" },
  ],
};
const effortOption = {
  type: "select",
  id: "effort",
  name: "Effort",
  category: "thought_level",
  currentValue: "medium",
  options: [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
  ],
};
const modes = {
  currentModeId: "code",
  availableModes: [{ id: "code", name: "Code" }, { id: "ask", name: "Ask" }],
};

function promptText(prompt) {
  return Array.isArray(prompt)
    ? prompt.map((block) => block?.type === "text" ? block.text : "").join("")
    : String(prompt ?? "");
}

async function handle(message) {
  if (!message.method) {
    record(message);
    const resolve = pendingRequests.get(message.id);
    if (resolve) {
      pendingRequests.delete(message.id);
      resolve(message);
    }
    return;
  }

  record(message);
  const { id, method, params } = message;
  switch (method) {
    case "initialize":
      respond(id, {
        protocolVersion: 1,
        authMethods: [{ id: "token", name: "Token", description: "test auth" }],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { embeddedContext: true },
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        },
      });
      return;
    case "authenticate":
      respond(id, {});
      return;
    case "session/new": {
      const sessionId = "acp-" + nextSession++;
      sessions.set(sessionId, { cwd: params.cwd, title: "Session " + sessionId });
      if (Array.isArray(params._meta?.preResponseCommands)) {
        update(sessionId, {
          sessionUpdate: "available_commands_update",
          availableCommands: params._meta.preResponseCommands,
        });
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      respond(id, {
        sessionId,
        modes,
        configOptions: [modelOption, effortOption],
        ...(Array.isArray(params._meta?.responseCommands) ? { availableCommands: params._meta.responseCommands } : {}),
      });
      if (params._meta?.advertiseCommands) {
        update(sessionId, {
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "review", description: "Review", input: { hint: "path" }, _meta: { kind: "skill" } }],
        });
      }
      return;
    }
    case "session/load":
      sessions.set(params.sessionId, { cwd: params.cwd, title: "Loaded" });
      respond(id, {
        modes,
        configOptions: [modelOption, effortOption],
        ...(Array.isArray(params._meta?.responseCommands) ? { availableCommands: params._meta.responseCommands } : {}),
      });
      return;
    case "session/resume":
      sessions.set(params.sessionId, { cwd: params.cwd, title: "Resumed" });
      respond(id, {
        modes,
        configOptions: [modelOption, effortOption],
        ...(Array.isArray(params._meta?.responseCommands) ? { availableCommands: params._meta.responseCommands } : {}),
      });
      return;
    case "session/list":
      respond(id, {
        sessions: [...sessions.entries()].map(([sessionId, session]) => ({
          sessionId,
          cwd: session.cwd,
          title: session.title,
          updatedAt: "2026-01-01T00:00:00.000Z",
        })),
      });
      return;
    case "session/close":
      sessions.delete(params.sessionId);
      respond(id, {});
      return;
    case "session/set_mode":
      respond(id, {});
      return;
    case "session/set_model":
      if (params.modelId === "bad") fail(id, -32602, "model does not exist");
      else if (params._meta?.ompWrappedUnknown) {
        fail(id, -32603, "Internal error", { details: "Unknown ACP ext method: session/set_model" });
      } else if (params._meta?.ompWrappedAuth) {
        fail(id, -32603, "Internal error", { details: "No API key for magpie/zcode/GLM-5.4" });
      } else fail(id, -32602, "session/set_model semantics are unsupported");
      return;
    case "session/set_config_option":
      if (params.value === "failing-model") {
        fail(id, -32603, "Internal error", { details: "Unknown ACP model: failing-model" });
        return;
      }
      respond(id, {
        configOptions: [modelOption, effortOption].map((option) =>
          option.id === params.configId
            ? { ...option, currentValue: String(params.value) }
            : option,
        ),
      });
      return;
    case "session/cancel":
      if (pendingPrompt) {
        respond(pendingPrompt.id, { stopReason: "cancelled" });
        pendingPrompt = null;
      }
      return;
    case "session/prompt": {
      const sessionId = params.sessionId;
      const text = promptText(params.prompt);
      if (text === "wait") {
        update(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "waiting" },
        });
        pendingPrompt = { id, sessionId };
        return;
      }

      if (text === "stream") {
        update(sessionId, {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Thinking" },
          messageId: "thought-1",
        });
        update(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Hello" },
          messageId: "message-1",
        });
        update(sessionId, {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: " world" },
          messageId: "message-1",
        });

        const toolCalls = [
          {
            toolCallId: "claude-tool",
            title: "Claude read",
            kind: "read",
            status: "in_progress",
            rawInput: { file_path: "README.md" },
            rawOutput: { provider: "claude" },
            content: [{ type: "content", content: { type: "text", text: "claude content" } }],
            _meta: { claudeCode: { toolName: "Read" } },
          },
          {
            toolCallId: "qoder-tool",
            title: "Qoder search",
            kind: "search",
            status: "in_progress",
            rawInput: { query: "acp" },
            content: [],
            _meta: { qoder: { toolName: "Grep" } },
          },
          {
            toolCallId: "codex-tool",
            title: "Codex MCP",
            kind: "execute",
            status: "in_progress",
            rawInput: { server: "filesystem", tool: "read_file" },
            content: [],
          },
          {
            toolCallId: "cursor-tool",
            title: "Cursor edit",
            kind: "edit",
            status: "in_progress",
            rawInput: { _toolName: "edit_file", path: "src/index.ts" },
            content: [],
          },
          {
            toolCallId: "omp-tool",
            title: "OMP device",
            kind: "execute",
            status: "in_progress",
            rawInput: { path: "xd://omp/terminal", command: "pwd" },
            rawOutput: { details: {} },
            content: [],
          },
        ];
        for (const toolCall of toolCalls) {
          update(sessionId, { sessionUpdate: "tool_call", ...toolCall });
        }
        update(sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId: "omp-tool",
          status: "completed",
          rawInput: { path: "xd://omp/terminal", command: "pwd" },
          rawOutput: { details: { xdev: { tool: "omp_terminal" } } },
          content: [{ type: "content", content: { type: "text", text: "omp output" } }],
          _meta: { complete: true },
        });
        update(sessionId, {
          sessionUpdate: "plan",
          entries: [{ content: "Inspect", priority: "high", status: "completed" }],
        });
        update(sessionId, {
          sessionUpdate: "usage_update",
          used: 20,
          size: 100,
          cost: { amount: 0.01, currency: "USD" },
          _meta: { usage: { input_tokens: 10, output_tokens: 5, cached_read_input_tokens: 3 } },
        });
        respond(id, { stopReason: "end_turn", _meta: { trace: "done" } });
        return;
      }

      if (text === "callbacks" || text === "defaults") {
        const permission = await request("session/request_permission", {
          sessionId,
          toolCall: { toolCallId: "permission-tool", title: "Sensitive tool", rawInput: { action: "test" } },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        });
        const elicitation = text === "callbacks"
          ? await request("elicitation/create", {
              sessionId,
              mode: "form",
              message: "Pick an answer",
              requestedSchema: {
                type: "object",
                properties: { answer: { type: "string" } },
                required: ["answer"],
              },
            })
          : null;
        const read = await request("fs/read_text_file", {
          sessionId,
          path: "hello.txt",
          line: 1,
          limit: 1,
        });
        await request("fs/write_text_file", {
          sessionId,
          path: "written.txt",
          content: "written by agent",
        });
        const terminal = await request("terminal/create", {
          sessionId,
          command: process.execPath,
          args: ["-e", "process.stdout.write('terminal-ok')"],
          outputByteLimit: 1024,
        });
        const terminalId = terminal.result.terminalId;
        const waited = await request("terminal/wait_for_exit", { sessionId, terminalId });
        const output = await request("terminal/output", { sessionId, terminalId });
        await request("terminal/kill", { sessionId, terminalId });
        await request("terminal/release", { sessionId, terminalId });

        if (text === "defaults") {
          const escaped = await request("fs/read_text_file", {
            sessionId,
            path: "../outside.txt",
          });
          const written = readFileSync("written.txt", "utf8");
          update(sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: JSON.stringify({
                permission: permission.result,
                read: read.result,
                written,
                waited: waited.result,
                output: output.result,
                escaped: escaped.error?.message,
              }),
            },
          });
        } else {
          update(sessionId, {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "callbacks complete" },
          });
        }
        respond(id, { stopReason: "end_turn" });
        return;
      }

      update(sessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "echo:" + text },
      });
      respond(id, { stopReason: "end_turn" });
      return;
    }
    default:
      if (id !== undefined) fail(id, -32601, "method not found");
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  void handle(JSON.parse(line)).catch((error) => record({ handlerError: String(error) }));
});
`;

const temporaryDirectories: string[] = [];
const clients: AcpClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

async function startClient(options: Partial<AcpClientOptions> = {}): Promise<{
  client: AcpClient;
  directory: string;
  logPath: string;
}> {
  const directory = await mkdtemp(join(tmpdir(), "xacpx-acp-client-"));
  temporaryDirectories.push(directory);
  const agentPath = join(directory, "mock-agent.mjs");
  const logPath = join(directory, "agent.jsonl");
  await writeFile(agentPath, MOCK_AGENT_SOURCE, "utf8");
  await writeFile(logPath, "", "utf8");
  const client = await AcpClient.connect({
    command: process.execPath,
    args: [agentPath],
    cwd: directory,
    ...options,
    agentProcessEnv: { MOCK_AGENT_LOG: logPath, ...options.agentProcessEnv },
  });
  clients.push(client);
  return { client, directory, logPath };
}

async function readLog(logPath: string): Promise<Array<Record<string, any>>> {
  try {
    const text = await readFile(logPath, "utf8");
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function collectEvents(events: AsyncIterable<AcpRuntimeEvent>): Promise<AcpRuntimeEvent[]> {
  const collected: AcpRuntimeEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

describe("AcpClient", () => {
  test("runs ACP v1 lifecycle, streams updates, preserves tool fields, and falls back for unsupported set-model", async () => {
    const { client, directory, logPath } = await startClient();
    const initialized = await client.initialize({
      _meta: { claudeCode: { options: { verbose: true } } },
    });
    expect(initialized.protocolVersion).toBe(1);

    const created = await client.newSession({
      cwd: directory,
      mcpServers: [],
      systemPrompt: { mode: "append", content: [{ type: "text", text: "Be precise" }] },
      _meta: { claudeCode: { options: { model: "model-a", effort: "high" } } },
    });
    const sessionId = created.sessionId;
    expect(created.modes?.currentModeId).toBe("code");

    const turn = client.prompt({
      sessionId,
      prompt: [{ type: "text", text: "stream" }],
      _meta: { trace: "prompt-meta" },
    });
    const events = await collectEvents(turn.events);
    expect(await turn.result).toEqual({ stopReason: "end_turn", _meta: { trace: "done" } });

    expect(events.filter((event): event is Extract<AcpRuntimeEvent, { type: "text_delta" }> =>
      event.type === "text_delta",
    ).map((event) => event.text).join("")).toBe("ThinkingHello world");
    expect(events).toContainEqual({
      type: "status",
      text: "Inspect",
      tag: "plan",
      entries: [{ content: "Inspect", priority: "high", status: "completed" }],
    });
    expect(events).toContainEqual({
      type: "status",
      text: "20/100",
      tag: "usage",
      used: 20,
      size: 100,
      cost: { amount: 0.01, currency: "USD" },
      breakdown: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 3 },
    });

    const tools = events.filter((event): event is Extract<AcpRuntimeEvent, { type: "tool_call" }> =>
      event.type === "tool_call",
    );
    const byId = new Map(tools.map((event) => [event.toolCallId, event]));
    expect(machineToolNameOf(byId.get("claude-tool")!, "claude")).toBe("Read");
    expect(machineToolNameOf(byId.get("qoder-tool")!, "qoder")).toBe("Grep");
    expect(machineToolNameOf(byId.get("codex-tool")!, "codex")).toBe("read_file");
    expect(machineToolNameOf(byId.get("cursor-tool")!, "cursor")).toBe("edit_file");
    expect(machineToolNameOf(byId.get("omp-tool")!, "omp")).toBe("omp_terminal");
    expect(byId.get("claude-tool")).toMatchObject({
      rawInput: { file_path: "README.md" },
      rawOutput: { provider: "claude" },
      content: [{ type: "content", content: { type: "text", text: "claude content" } }],
      _meta: { claudeCode: { toolName: "Read" } },
    });
    expect(byId.get("omp-tool")).toMatchObject({
      tag: "tool_call_update",
      status: "completed",
      rawInput: { path: "xd://omp/terminal", command: "pwd" },
      rawOutput: { details: { xdev: { tool: "omp_terminal" } } },
      content: [{ type: "content", content: { type: "text", text: "omp output" } }],
      _meta: { complete: true },
    });

    await client.authenticate({ methodId: "token", _meta: { source: "test" } });
    await client.loadSession({ sessionId: "acp-loaded", cwd: directory, mcpServers: [] });
    await client.resumeSession({ sessionId: "acp-resumed", cwd: directory, mcpServers: [] });
    expect((await client.listSessions({ cwd: directory })).sessions.length).toBeGreaterThanOrEqual(3);
    await client.setMode({ sessionId, modeId: "ask", _meta: { source: "test" } });
    await client.setConfigOption({ sessionId, configId: "effort", value: "high" });

    // NOTE: intentionally try/catch instead of expect().rejects — the SDK's
    // live-connection rejection promise hangs under expect().rejects in bun
    // test (reproduced deterministically), while try/catch settles in ~100ms.
    // Same contract: a non-unsupported model error must surface to the caller.
    try {
      await client.setModel({ sessionId, modelId: "bad" });
      expect.unreachable("setModel with an unknown model must reject");
    } catch (error) {
      expect((error as Error).message).toContain("model does not exist");
    }
    const modelResponse = await client.setModel({
      sessionId,
      modelId: "model-b",
      _meta: { claudeCode: { options: { model: "model-b" } } },
    });
    expect(modelResponse?.configOptions.find((option) => option.id === "model")?.currentValue).toBe("model-b");
    await client.closeSession({ sessionId, _meta: { source: "test" } });

    const log = await readLog(logPath);
    const initializeRequest = log.find((message) => message.method === "initialize");
    expect(initializeRequest?.params).toMatchObject({
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
      },
      _meta: { claudeCode: { options: { verbose: true } } },
    });
    const newRequest = log.find((message) => message.method === "session/new");
    expect(newRequest?.params).toMatchObject({
      cwd: directory,
      systemPrompt: { mode: "append", content: [{ type: "text", text: "Be precise" }] },
      _meta: { claudeCode: { options: { model: "model-a", effort: "high" } } },
    });
    expect(log.find((message) => message.method === "session/prompt")?.params._meta)
      .toEqual({ trace: "prompt-meta" });
    expect(log.filter((message) => message.method === "session/set_model")).toHaveLength(2);
    expect(log.filter((message) => message.method === "session/set_config_option")).toHaveLength(2);
    expect(log.find((message) => message.method === "session/set_config_option" && message.params.configId === "model"))
      .toMatchObject({
        params: {
          sessionId,
          configId: "model",
          value: "model-b",
          _meta: { claudeCode: { options: { model: "model-b" } } },
        },
      });
    expect(log.some((message) => message.method === "session/close")).toBe(true);
  }, 20_000);

  test("falls back to the model config option when OMP wraps unknown session/set_model as Internal error", async () => {
    const { client, directory, logPath } = await startClient();
    await client.initialize();
    const created = await client.newSession({ cwd: directory, mcpServers: [] });
    const response = await client.setModel({
      sessionId: created.sessionId,
      modelId: "model-b",
      _meta: { ompWrappedUnknown: true },
    });
    expect(response?.configOptions.find((option) => option.id === "model")?.currentValue).toBe("model-b");
    const log = await readLog(logPath);
    expect(log.filter((message) => message.method === "session/set_model")).toHaveLength(1);
    expect(log.filter((message) => message.method === "session/set_config_option")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          sessionId: created.sessionId,
          configId: "model",
          value: "model-b",
        }),
      }),
    ]);
  }, 20_000);

  test("surfaces ACP data.details for real model failures without falling back or hiding the cause", async () => {
    const { client, directory, logPath } = await startClient();
    await client.initialize();
    const created = await client.newSession({ cwd: directory, mcpServers: [] });

    try {
      await client.setModel({
        sessionId: created.sessionId,
        modelId: "failing-model",
        _meta: { ompWrappedUnknown: true },
      });
      expect.unreachable("a real config-option failure must reject");
    } catch (error) {
      expect((error as Error).message).toBe("Unknown ACP model: failing-model");
    }

    try {
      await client.setModel({
        sessionId: created.sessionId,
        modelId: "model-b",
        _meta: { ompWrappedAuth: true },
      });
      expect.unreachable("a real credential failure must reject");
    } catch (error) {
      expect((error as Error).message).toBe("No API key for magpie/zcode/GLM-5.4");
    }

    const log = await readLog(logPath);
    expect(log.filter((message) => message.method === "session/set_config_option" && message.params.configId === "model"))
      .toHaveLength(1);
  }, 20_000);

  test("delegates permission, elicitation, filesystem, and terminal callbacks", async () => {
    const permissionRequests: unknown[] = [];
    const elicitationRequests: unknown[] = [];
    const fsRequests: unknown[] = [];
    const terminalRequests: unknown[] = [];
    const { client, directory, logPath } = await startClient({
      elicitationModes: ["form"],
      onPermissionRequest: async (request) => {
        permissionRequests.push(request);
        return { outcome: { outcome: "selected", optionId: "allow" } };
      },
      onElicitation: async (request) => {
        elicitationRequests.push(request);
        return { action: "accept", content: { answer: "yes" } };
      },
      fsHandler: {
        readTextFile: async (request) => {
          fsRequests.push(request);
          return { content: "custom-read" };
        },
        writeTextFile: async (request) => {
          fsRequests.push(request);
          return {};
        },
      },
      terminalHandler: {
        createTerminal: async (request) => {
          terminalRequests.push(request);
          return { terminalId: "custom-terminal" };
        },
        waitForTerminalExit: async (request) => {
          terminalRequests.push(request);
          return { exitCode: 0 };
        },
        terminalOutput: async (request) => {
          terminalRequests.push(request);
          return { output: "custom-output", truncated: false, exitStatus: { exitCode: 0 } };
        },
        killTerminal: async (request) => {
          terminalRequests.push(request);
          return {};
        },
        releaseTerminal: async (request) => {
          terminalRequests.push(request);
          return {};
        },
      },
    });

    await client.initialize({});
    const { sessionId } = await client.newSession({ cwd: directory, mcpServers: [] });
    const turn = client.prompt({ sessionId, prompt: [{ type: "text", text: "callbacks" }] });
    const events = await collectEvents(turn.events);
    expect((await turn.result).stopReason).toBe("end_turn");
    expect(events).toContainEqual({
      type: "text_delta",
      text: "callbacks complete",
      stream: "output",
    });

    expect(permissionRequests).toHaveLength(1);
    expect(permissionRequests[0]).toMatchObject({
      sessionId,
      toolCall: { toolCallId: "permission-tool", rawInput: { action: "test" } },
    });
    expect(elicitationRequests).toHaveLength(1);
    expect(elicitationRequests[0]).toMatchObject({ sessionId, mode: "form", message: "Pick an answer" });
    expect(fsRequests).toHaveLength(2);
    expect(terminalRequests).toHaveLength(5);

    const log = await readLog(logPath);
    const callbackMethods = new Set([
      "session/request_permission",
      "elicitation/create",
      "fs/read_text_file",
      "fs/write_text_file",
      "terminal/create",
      "terminal/wait_for_exit",
      "terminal/output",
      "terminal/kill",
      "terminal/release",
    ]);
    const callbackRequests = log.filter((message) => callbackMethods.has(message.method));
    const responses = new Map(log
      .filter((message) => message.method === undefined && message.id !== undefined)
      .map((message) => [message.id, message]));
    expect(responses.get(callbackRequests.find((message) => message.method === "session/request_permission")?.id)?.result)
      .toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(responses.get(callbackRequests.find((message) => message.method === "elicitation/create")?.id)?.result)
      .toEqual({ action: "accept", content: { answer: "yes" } });
    expect(responses.get(callbackRequests.find((message) => message.method === "fs/read_text_file")?.id)?.result)
      .toEqual({ content: "custom-read" });
    expect(responses.get(callbackRequests.find((message) => message.method === "terminal/output")?.id)?.result)
      .toMatchObject({ output: "custom-output", truncated: false, exitStatus: { exitCode: 0 } });
    expect(log.find((message) => message.method === "initialize")?.params.clientCapabilities.elicitation)
      .toEqual({ form: {} });
  }, 20_000);

  test("cancels an in-flight prompt and provides safe local filesystem/terminal defaults", async () => {
    const { client, directory, logPath } = await startClient();
    await writeFile(join(directory, "hello.txt"), "hello\nworld\n", "utf8");
    await client.initialize({});
    const { sessionId } = await client.newSession({ cwd: directory, mcpServers: [] });

    const waiting = client.prompt({ sessionId, prompt: [{ type: "text", text: "wait" }] });
    const first = await waiting.events[Symbol.asyncIterator]().next();
    expect(first.value).toMatchObject({ type: "text_delta", text: "waiting" });
    await client.cancel({ sessionId });
    expect((await waiting.result).stopReason).toBe("cancelled");

    const defaults = client.prompt({ sessionId, prompt: [{ type: "text", text: "defaults" }] });
    const events = await collectEvents(defaults.events);
    expect((await defaults.result).stopReason).toBe("end_turn");
    const summaryEvent = events.find((event) => event.type === "text_delta" && event.text.startsWith("{"));
    expect(summaryEvent).toBeDefined();
    const summary = JSON.parse((summaryEvent as Extract<AcpRuntimeEvent, { type: "text_delta" }>).text);
    expect(summary.permission).toEqual({ outcome: { outcome: "selected", optionId: "reject" } });
    expect(summary.read).toEqual({ content: "hello" });
    expect(summary.written).toBe("written by agent");
    expect(summary.waited).toEqual({ exitCode: 0, signal: null });
    expect(summary.output).toMatchObject({ output: "terminal-ok", truncated: false, exitStatus: { exitCode: 0, signal: null } });
    expect(summary.escaped).toContain("escapes ACP session workspace");
    expect(await readFile(join(directory, "written.txt"), "utf8")).toBe("written by agent");

    const log = await readLog(logPath);
    expect(log.some((message) => message.method === "session/cancel")).toBe(true);
    expect(log.some((message) => message.handlerError)).toBe(false);
  }, 20_000);
});

test("forwards initial available_commands_update advertisements during newSession", async () => {
  const seen: AcpRuntimeEvent[] = [];
  const { client, directory } = await startClient({
    onSessionUpdate: (event) => { seen.push(event); },
  });
  await client.initialize({});
  await client.newSession({
    cwd: directory,
    mcpServers: [],
    _meta: { advertiseCommands: true },
  } as never);
  for (let index = 0; index < 100 && !seen.some((event) => event.type === "status" && event.tag === "commands"); index += 1) {
    await Bun.sleep(10);
  }
  const commands = seen.find((event) => event.type === "status" && event.tag === "commands");
  expect(commands).toMatchObject({
    type: "status",
    tag: "commands",
    availableCommands: [{ name: "review", description: "Review", hasInput: true, kind: "skill" }],
  });
});

test("surfaces availableCommands carried on session/new, load and resume setup responses", async () => {
  const seen: AcpRuntimeEvent[] = [];
  const { client, directory } = await startClient({
    onSessionUpdate: (event) => { seen.push(event); },
  });
  await client.initialize({});
  const responseCommands = (name: string) => [{
    name,
    description: `${name} description`,
    input: { hint: "arg" },
    _meta: { kind: "skill" },
  }];
  await client.newSession({ cwd: directory, mcpServers: [], _meta: { responseCommands: responseCommands("deploy") } } as never);
  await client.loadSession({ sessionId: "loaded-1", cwd: directory, mcpServers: [], _meta: { responseCommands: responseCommands("load-skill") } } as never);
  await client.resumeSession({ sessionId: "resumed-1", cwd: directory, mcpServers: [], _meta: { responseCommands: responseCommands("resume-cmd") } } as never);
  const advertised = seen
    .filter((event): event is Extract<AcpRuntimeEvent, { type: "status"; tag: "commands" }> => event.type === "status" && event.tag === "commands")
    .map((event) => event.availableCommands?.[0]);
  expect(advertised).toEqual([
    { name: "deploy", description: "deploy description", hasInput: true, kind: "skill" },
    { name: "load-skill", description: "load-skill description", hasInput: true, kind: "skill" },
    { name: "resume-cmd", description: "resume-cmd description", hasInput: true, kind: "skill" },
  ]);
});

test("filters malformed availableCommands entries without throwing", () => {
  expect(mapAvailableCommands(null)).toBeUndefined();
  expect(mapAvailableCommands([null, 7, "bad", [], {}, { name: "" }, { name: "   " }, { name: 42 }])).toEqual([]);
  expect(mapAvailableCommands([
    null,
    { name: "review", description: "Review", input: { hint: "path" }, _meta: { kind: "skill" } },
  ])).toEqual([{ name: "review", description: "Review", hasInput: true, kind: "skill" }]);
});

test("does not let a stale or empty setup response overwrite a live command notification", async () => {
  const seen: AcpRuntimeEvent[] = [];
  const { client, directory } = await startClient({
    onSessionUpdate: (event) => { seen.push(event); },
  });
  await client.initialize({});
  const processCommands = (name: string) => [{
    name,
    description: `${name} description`,
    input: { hint: "arg" },
    _meta: { kind: "skill" },
  }];
  await client.newSession({
    cwd: directory,
    mcpServers: [],
    _meta: {
      preResponseCommands: processCommands("live"),
      responseCommands: processCommands("stale"),
    },
  } as never);
  for (let index = 0; index < 100 && !seen.some((event) => event.type === "status" && event.tag === "commands"); index += 1) {
    await Bun.sleep(10);
  }
  await client.newSession({
    cwd: directory,
    mcpServers: [],
    _meta: {
      preResponseCommands: processCommands("live-empty"),
      responseCommands: [],
    },
  } as never);
  for (let index = 0; index < 100 && seen.filter((event) => event.type === "status" && event.tag === "commands").length < 2; index += 1) {
    await Bun.sleep(10);
  }
  const advertised = seen
    .filter((event): event is Extract<AcpRuntimeEvent, { type: "status"; tag: "commands" }> => event.type === "status" && event.tag === "commands")
    .map((event) => event.availableCommands?.map((command) => command.name));
  expect(advertised).toEqual([["live"], ["live-empty"]]);
});

test("ignores malformed setup response commands and still surfaces valid ones", async () => {
  const seen: AcpRuntimeEvent[] = [];
  const { client, directory } = await startClient({
    onSessionUpdate: (event) => { seen.push(event); },
  });
  await client.initialize({});
  const created = await client.newSession({
    cwd: directory,
    mcpServers: [],
    _meta: { responseCommands: [null, { name: "" }, { name: "review", description: "Review", input: { hint: "path" }, _meta: { kind: "skill" } }] },
  } as never);
  expect(created.sessionId).toBe("acp-1");
  const commands = seen.find((event) => event.type === "status" && event.tag === "commands");
  expect(commands).toMatchObject({
    type: "status",
    tag: "commands",
    availableCommands: [{ name: "review", description: "Review", hasInput: true, kind: "skill" }],
  });
});

test("maps available command skill metadata and usage token breakdown", () => {
  const commands = mapAcpSessionUpdate({
    sessionUpdate: "available_commands_update",
    availableCommands: [
      { name: "review", description: "Review the change", input: { hint: "path" }, _meta: { kind: "skill" } },
      { name: "fix", description: "Apply a fix", _meta: { kind: "command" } },
    ],
  } as never);
  expect(commands).toMatchObject({
    type: "status",
    tag: "commands",
    availableCommands: [
      { name: "review", description: "Review the change", hasInput: true, kind: "skill" },
      { name: "fix", description: "Apply a fix", hasInput: false, kind: "command" },
    ],
  });

  const usage = mapAcpSessionUpdate({
    sessionUpdate: "usage_update",
    used: 50,
    size: 200,
    _meta: { usage: { input_tokens: 20, output_tokens: 10, cache_read_input_tokens: 5, thought_tokens: 2 } },
  } as never);
  expect(usage).toMatchObject({
    type: "status",
    tag: "usage",
    used: 50,
    size: 200,
    breakdown: { inputTokens: 20, outputTokens: 10, cachedReadTokens: 5, thoughtTokens: 2 },
  });
});
