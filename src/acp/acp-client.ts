import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { spawn, type ChildProcessByStdio } from "node:child_process";

import {
  AGENT_METHODS,
  CLIENT_METHODS,
  client as createClientApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AuthenticateRequest,
  type AuthenticateResponse,
  type CancelNotification,
  type ClientConnection,
  type ClientRequestContext,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ContentBlock,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type CreateTerminalRequest,
  type CreateTerminalResponse,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
  type JsonRpcId,
  type KillTerminalRequest,
  type KillTerminalResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type MaybePromise,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type ReadTextFileRequest,
  type ReadTextFileResponse,
  type ReleaseTerminalRequest,
  type ReleaseTerminalResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SessionNotification,
  type SessionUpdate,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type TerminalExitStatus,
  type TerminalOutputRequest,
  type TerminalOutputResponse,
  type WaitForTerminalExitRequest,
  type WaitForTerminalExitResponse,
  type WriteTextFileRequest,
  type WriteTextFileResponse,
} from "@agentclientprotocol/sdk";

import type {
  XacpxPlanEntry,
  XacpxRuntimeEvent,
} from "../bridge/engine/runtime/runtime-contract";
import {
  spawnAcpProcess,
  type AcpProcess,
  type AcpProcessOptions,
} from "./acp-process";

export type AcpRuntimeEvent =
  | Exclude<XacpxRuntimeEvent, { type: "tool_call" }>
  | (Extract<XacpxRuntimeEvent, { type: "tool_call" }> & {
      _meta?: Record<string, unknown> | null;
    });

export type AcpFsHandler = {
  readTextFile?: (params: ReadTextFileRequest) => MaybePromise<ReadTextFileResponse>;
  writeTextFile?: (params: WriteTextFileRequest) => MaybePromise<WriteTextFileResponse>;
};

export type AcpTerminalHandler = {
  createTerminal?: (params: CreateTerminalRequest) => MaybePromise<CreateTerminalResponse>;
  terminalOutput?: (params: TerminalOutputRequest) => MaybePromise<TerminalOutputResponse>;
  releaseTerminal?: (params: ReleaseTerminalRequest) => MaybePromise<ReleaseTerminalResponse | void>;
  waitForTerminalExit?: (params: WaitForTerminalExitRequest) => MaybePromise<WaitForTerminalExitResponse>;
  killTerminal?: (params: KillTerminalRequest) => MaybePromise<KillTerminalResponse | void>;
};

export interface AcpClientOptions extends Omit<AcpProcessOptions, "args" | "processLaunchScope"> {
  args?: string[];
  clientInfo?: Implementation;
  /**
   * What this connection owns, for the agent-root lifecycle observers: a
   * Runtime session, a cold probe, or a plain client. Defaults to `client`.
   */
  processLaunchScope?: AcpProcessOptions["processLaunchScope"];
  /** Only modes with a real handler should normally be advertised. */
  elicitationModes?: readonly ("form" | "url")[];
  onPermissionRequest?: (
    params: RequestPermissionRequest,
    context: AcpHandlerContext,
  ) => MaybePromise<RequestPermissionResponse>;
  onElicitation?: (
    params: CreateElicitationRequest,
    context: AcpHandlerContext,
  ) => MaybePromise<CreateElicitationResponse>;
  onSessionUpdate?: (event: AcpRuntimeEvent, notification: SessionNotification) => MaybePromise<void>;
  fsHandler?: AcpFsHandler;
  terminalHandler?: AcpTerminalHandler;
}

/**
 * Per-request identity handed to an inbound client handler: the exact JSON-RPC
 * id the agent used (never regenerated, never stringified) and the abort signal
 * that fires when that request or its turn goes away.
 */
export interface AcpHandlerContext {
  requestId: JsonRpcId | undefined;
  signal: AbortSignal;
}

export interface AcpPromptTurn {
  readonly result: Promise<PromptResponse>;
  readonly events: AsyncIterable<AcpRuntimeEvent>;
  /**
   * Resolves once every session update for this turn has been dispatched —
   * i.e. the event stream is closed. The prompt RESPONSE can be dispatched
   * ahead of the turn's last notifications, so anything that must observe the
   * complete turn (transcript persistence, history) waits for this.
   */
  readonly done: Promise<void>;
}

export interface SetSessionModelParams {
  sessionId: string;
  modelId: string;
  _meta?: Record<string, unknown> | null;
}

interface LocalTerminal {
  child: ChildProcessByStdio<null, Readable, Readable>;
  output: Buffer;
  truncated: boolean;
  exit?: TerminalExitStatus;
  error?: unknown;
  exited: Promise<TerminalExitStatus>;
}

class AcpEventQueue {
  private readonly items: AcpRuntimeEvent[] = [];
  private readonly waiters: Array<() => void> = [];
  private closed = false;

  push(event: AcpRuntimeEvent): void {
    if (this.closed) return;
    this.items.push(event);
    this.wake();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wake();
  }

  drain(): AsyncIterable<AcpRuntimeEvent> {
    return this.drainEvents();
  }

  private async *drainEvents(): AsyncIterable<AcpRuntimeEvent> {
    while (true) {
      const event = this.items.shift();
      if (event) {
        yield event;
        continue;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  private wake(): void {
    const waiters = this.waiters.splice(0);
    for (const resolve of waiters) resolve();
  }
}

/** One ACP v1 connection, one agent process, and no acpx dependency. */
export class AcpClient {
  private readonly options: AcpClientOptions;
  private readonly process: AcpProcess;
  private readonly connection: ClientConnection;
  private readonly sessionRoots = new Map<string, string>();
  private readonly sessionConfigOptions = new Map<string, SessionConfigOption[]>();
  /** Sessions that already sent a live available_commands_update before setup returned. */
  private readonly liveCommandSessions = new Set<string>();
  private readonly prompts = new Map<string, AcpEventQueue>();
  /** Sessions with a prompt RESPONSE still outstanding — the exclusivity guard. */
  private readonly inFlightPrompts = new Set<string>();
  private readonly terminals = new Map<string, LocalTerminal>();
  private closePromise?: Promise<void>;

  private constructor(options: AcpClientOptions, agentProcess: AcpProcess) {
    this.options = options;
    this.process = agentProcess;
    // Handlers are registered on the app builder so the SDK hands each one the
    // real request identity: `requestId` is the agent's own JSON-RPC id and
    // `signal` aborts with that request (or the connection). The flat `Client`
    // interface used before dropped both, which made elicitation correlation
    // and per-request cancellation unrepresentable.
    const app = createClientApp({ name: "xacpx" });
    app.onRequest(CLIENT_METHODS.session_request_permission, (context) =>
      this.options.onPermissionRequest
        ? this.options.onPermissionRequest(context.params, handlerContext(context))
        : defaultPermissionResponse(context.params));
    app.onRequest(CLIENT_METHODS.fs_read_text_file, (context) =>
      this.options.fsHandler?.readTextFile
        ? this.options.fsHandler.readTextFile(context.params)
        : this.readTextFile(context.params));
    app.onRequest(CLIENT_METHODS.fs_write_text_file, (context) =>
      this.options.fsHandler?.writeTextFile
        ? this.options.fsHandler.writeTextFile(context.params)
        : this.writeTextFile(context.params));
    app.onRequest(CLIENT_METHODS.terminal_create, (context) =>
      this.options.terminalHandler?.createTerminal
        ? this.options.terminalHandler.createTerminal(context.params)
        : this.createTerminal(context.params));
    app.onRequest(CLIENT_METHODS.terminal_output, (context) =>
      this.options.terminalHandler?.terminalOutput
        ? this.options.terminalHandler.terminalOutput(context.params)
        : this.terminalOutput(context.params));
    app.onRequest(CLIENT_METHODS.terminal_release, (context) =>
      this.options.terminalHandler?.releaseTerminal
        ? this.options.terminalHandler.releaseTerminal(context.params)
        : this.releaseTerminal(context.params));
    app.onRequest(CLIENT_METHODS.terminal_wait_for_exit, (context) =>
      this.options.terminalHandler?.waitForTerminalExit
        ? this.options.terminalHandler.waitForTerminalExit(context.params)
        : this.waitForTerminalExit(context.params));
    app.onRequest(CLIENT_METHODS.terminal_kill, (context) =>
      this.options.terminalHandler?.killTerminal
        ? this.options.terminalHandler.killTerminal(context.params)
        : this.killTerminal(context.params));
    app.onRequest(CLIENT_METHODS.elicitation_create, (context) => {
      // Only answer modes we actually advertised: a mode the daemon never told
      // the agent about must fail closed (cancel), never be answered as if the
      // surface existed.
      const mode = (context.params as { mode?: unknown }).mode;
      if (
        !this.options.onElicitation
        || typeof mode !== "string"
        || !this.advertisedElicitationModes().includes(mode as "form" | "url")
      ) {
        return { action: "cancel" };
      }
      return this.options.onElicitation(context.params, handlerContext(context));
    });
    app.onNotification(CLIENT_METHODS.session_update, (context) => {
      if (context.params.update.sessionUpdate === "available_commands_update") {
        this.liveCommandSessions.add(context.params.sessionId);
      }
      return this.handleSessionUpdate(context.params);
    });
    app.onNotification(CLIENT_METHODS.elicitation_complete, () => {});

    const input = Readable.toWeb(agentProcess.child.stdout) as ReadableStream<Uint8Array>;
    const output = Writable.toWeb(agentProcess.child.stdin) as WritableStream<Uint8Array>;
    const limit = inboundMessageLimit();
    this.connection = app.connect(
      ndJsonStream(output, input, { maxMessageBytes: limit }),
    );
    void this.connection.closed.then(() => {
      for (const queue of this.prompts.values()) queue.close();
      this.prompts.clear();
    });
  }

  static async connect(options: AcpClientOptions): Promise<AcpClient> {
    const agentProcess = await spawnAcpProcess({
      ...options,
      args: options.args ?? [],
      processLaunchScope: options.processLaunchScope ?? { kind: "client" },
    });
    try {
      return new AcpClient(options, agentProcess);
    } catch (error) {
      agentProcess.kill("SIGKILL");
      await agentProcess.waitForExit();
      throw error;
    }
  }

  get signal(): AbortSignal {
    return this.connection.signal;
  }

  get closed(): Promise<void> {
    return this.connection.closed;
  }

  async initialize(params: Partial<InitializeRequest> = {}): Promise<InitializeResponse> {
    const suppliedCapabilities = params.clientCapabilities;
    const modes = this.advertisedElicitationModes();
    const elicitation = modes.length > 0 && suppliedCapabilities?.elicitation !== null
      ? {
          ...suppliedCapabilities?.elicitation,
          ...(modes.includes("form") ? { form: {} } : {}),
          ...(modes.includes("url") ? { url: {} } : {}),
        }
      : suppliedCapabilities?.elicitation;

    return await surfaceAcpRequest(this.connection.agent.request(AGENT_METHODS.initialize, {
      protocolVersion: params.protocolVersion ?? PROTOCOL_VERSION,
      clientInfo: params.clientInfo ?? { name: "xacpx", version: "0.0.0" },
      clientCapabilities: {
        ...suppliedCapabilities,
        fs: {
          readTextFile: true,
          writeTextFile: true,
          ...suppliedCapabilities?.fs,
        },
        terminal: suppliedCapabilities?.terminal ?? true,
        ...(elicitation !== undefined ? { elicitation } : {}),
      },
      ...(params._meta !== undefined ? { _meta: params._meta } : {}),
    }));
  }

  async authenticate(params: AuthenticateRequest): Promise<AuthenticateResponse> {
    return await surfaceAcpRequest(this.connection.agent.request(AGENT_METHODS.authenticate, params));
  }

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    const response = await surfaceAcpRequest(this.connection.agent.request(AGENT_METHODS.session_new, params));
    this.rememberSession(response.sessionId, params.cwd, response.configOptions);
    await this.announceResponseCommands(response.sessionId, response);
    return response;
  }

  async loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    const response = await surfaceAcpRequest(this.connection.agent.request(AGENT_METHODS.session_load, params));
    this.rememberSession(params.sessionId, params.cwd, response?.configOptions);
    await this.announceResponseCommands(params.sessionId, response);
    return response;
  }

  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    const response = await surfaceAcpRequest(this.connection.agent.request(AGENT_METHODS.session_resume, params));
    this.rememberSession(params.sessionId, params.cwd, response.configOptions);
    await this.announceResponseCommands(params.sessionId, response);
    return response;
  }

  /** ACP session setup responses (new/load/resume) may carry initial
   *  `availableCommands`. Surface them exactly like the matching session
   *  notification so the host cache and command palette learn them before the
   *  first prompt instead of waiting for a later `available_commands_update`. */
  private async announceResponseCommands(sessionId: string, response: unknown): Promise<void> {
    const availableCommands = validAvailableCommands(response && typeof response === "object"
      ? (response as { availableCommands?: unknown }).availableCommands
      : undefined);
    if (!availableCommands) return;
    // A real notification received during setup is newer than the setup response;
    // never let the response's older or empty list overwrite it.
    if (this.liveCommandSessions.has(sessionId)) return;
    const notification = {
      sessionId,
      update: { sessionUpdate: "available_commands_update", availableCommands },
    } as unknown as SessionNotification;
    try {
      await this.handleSessionUpdate(notification);
    } catch {
      // A command advertisement must never fail an otherwise valid session.
    }
  }

  async listSessions(params: ListSessionsRequest = {}): Promise<ListSessionsResponse> {
    return await this.connection.agent.request(AGENT_METHODS.session_list, params);
  }

  async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    const response = await this.connection.agent.request(AGENT_METHODS.session_close, params);
    this.sessionRoots.delete(params.sessionId);
    this.sessionConfigOptions.delete(params.sessionId);
    this.liveCommandSessions.delete(params.sessionId);
    return response;
  }

  prompt(params: PromptRequest): AcpPromptTurn {
    if (this.inFlightPrompts.has(params.sessionId)) {
      throw new Error(`ACP session already has an in-flight prompt: ${params.sessionId}`);
    }
    const queue = new AcpEventQueue();
    this.inFlightPrompts.add(params.sessionId);
    this.prompts.set(params.sessionId, queue);
    const result = this.connection.agent.request(AGENT_METHODS.session_prompt, params);
    const done = Promise.withResolvers<void>();
    const finish = (): void => {
      this.inFlightPrompts.delete(params.sessionId);
      // The transport resolves the prompt RESPONSE independently of inbound
      // handler dispatch, so the turn's final `session/update` notifications can
      // still be mid-dispatch when the response settles. Closing the stream on
      // the next macrotask lets those already-received updates reach the
      // consumer first; closing immediately drops a turn's last plan/usage/tool
      // frame and truncates the bubble.
      setImmediate(() => {
        queue.close();
        if (this.prompts.get(params.sessionId) === queue) this.prompts.delete(params.sessionId);
        done.resolve();
      });
    };
    void result.then(finish, finish);
    return { result, events: queue.drain(), done: done.promise };
  }

  async cancel(params: CancelNotification): Promise<void> {
    await this.connection.agent.notify(AGENT_METHODS.session_cancel, params);
  }

  async setMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    return await this.connection.agent.request(AGENT_METHODS.session_set_mode, params);
  }

  async setConfigOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    const response = await surfaceAcpRequest(
      this.connection.agent.request(AGENT_METHODS.session_set_config_option, params),
    );
    this.sessionConfigOptions.set(params.sessionId, response.configOptions);
    return response;
  }

  /**
   * ACP v1 has no stable set-model method. Newer agents expose the
   * `session/set_model` extension; older SDKs exposed the same call as
   * `unstable_setSessionModel`. Only an unsupported method/semantics error
   * falls back to the agent-advertised model config option.
   */
  async setModel(params: SetSessionModelParams): Promise<SetSessionConfigOptionResponse | undefined> {
    try {
      await surfaceAcpRequest(this.connection.agent.request("session/set_model", params));
      return undefined;
    } catch (error) {
      if (!isUnsupportedSetModelError(error)) throw surfaceAcpError(error);
      return await this.setConfigOption({
        sessionId: params.sessionId,
        configId: this.modelConfigId(params.sessionId),
        value: params.modelId,
        ...(params._meta !== undefined ? { _meta: params._meta } : {}),
      });
    }
  }

  close(): Promise<void> {
    this.closePromise ??= (async () => {
      for (const terminal of this.terminals.values()) terminal.child.kill("SIGTERM");
      this.terminals.clear();
      if (!this.process.child.stdin.destroyed && !this.process.child.stdin.writableEnded) {
        this.process.child.stdin.end();
      }
      const exit = this.process.waitForExit();
      await Promise.race([
        exit,
        new Promise<void>((resolve) => setTimeout(resolve, 100)),
      ]);
      if (this.process.child.exitCode === null && this.process.child.signalCode === null) {
        await this.process.terminateTree("SIGTERM");
      }
      let hardKillTimer: ReturnType<typeof setTimeout> | undefined;
      const exited = await Promise.race([
        exit.then(() => true),
        new Promise<boolean>((resolve) => {
          hardKillTimer = setTimeout(() => resolve(false), 3_000);
        }),
      ]);
      if (hardKillTimer) clearTimeout(hardKillTimer);
      if (!exited) {
        await this.process.terminateTree("SIGKILL");
        await exit;
      }
      await this.connection.closed;
    })();
    return this.closePromise;
  }

  /** Modes this connection is allowed to answer; empty advertises nothing. */
  private advertisedElicitationModes(): readonly ("form" | "url")[] {
    return this.options.elicitationModes
      ?? (this.options.onElicitation ? (["form", "url"] as const) : []);
  }

  private rememberSession(sessionId: string, cwd: string, configOptions?: SessionConfigOption[] | null): void {
    this.sessionRoots.set(sessionId, path.resolve(cwd));
    if (configOptions !== undefined && configOptions !== null) {
      this.sessionConfigOptions.set(sessionId, configOptions);
    } else {
      this.sessionConfigOptions.delete(sessionId);
    }
  }

  private modelConfigId(sessionId: string): string {
    const options = this.sessionConfigOptions.get(sessionId) ?? [];
    return options.find((option) => option.category === "model")?.id
      ?? options.find((option) => option.id.toLowerCase() === "model")?.id
      ?? "model";
  }

  private handleSessionUpdate(notification: SessionNotification): MaybePromise<void> {
    if (notification.update.sessionUpdate === "config_option_update") {
      this.sessionConfigOptions.set(
        notification.sessionId,
        notification.update.configOptions,
      );
    }
    const event = mapAcpSessionUpdate(notification.update);
    if (!event) return;
    this.prompts.get(notification.sessionId)?.push(event);
    return this.options.onSessionUpdate?.(event, notification);
  }

  private async resolveSessionPath(sessionId: string, value: string, allowCreate: boolean): Promise<string> {
    const root = this.sessionRoots.get(sessionId);
    if (!root) throw new Error(`Unknown ACP session for local file access: ${sessionId}`);
    const target = path.resolve(root, value);
    assertWithinRoot(root, target);
    const realRoot = await realpath(root);

    if (!allowCreate) {
      const realTarget = await realpath(target);
      assertWithinRoot(realRoot, realTarget);
      return realTarget;
    }

    try {
      const realTarget = await realpath(target);
      assertWithinRoot(realRoot, realTarget);
      return realTarget;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    let probe = path.dirname(target);
    while (true) {
      try {
        const realProbe = await realpath(probe);
        const realTarget = path.resolve(realProbe, path.relative(probe, target));
        assertWithinRoot(realRoot, realTarget);
        return realTarget;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const parent = path.dirname(probe);
        if (parent === probe) throw error;
        probe = parent;
      }
    }
  }

  private async readTextFile(params: ReadTextFileRequest): Promise<ReadTextFileResponse> {
    const filePath = await this.resolveSessionPath(params.sessionId, params.path, false);
    const lines = (await readFile(filePath, "utf8")).split(/\r?\n/u);
    const start = Math.max(0, (params.line ?? 1) - 1);
    const end = params.limit == null ? undefined : start + Math.max(0, params.limit);
    return { content: lines.slice(start, end).join("\n") };
  }

  private async writeTextFile(params: WriteTextFileRequest): Promise<WriteTextFileResponse> {
    const filePath = await this.resolveSessionPath(params.sessionId, params.path, true);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, params.content, "utf8");
    return {};
  }

  private async createTerminal(params: CreateTerminalRequest): Promise<CreateTerminalResponse> {
    const root = this.sessionRoots.get(params.sessionId);
    if (!root) throw new Error(`Unknown ACP session for local terminal access: ${params.sessionId}`);
    const cwd = await this.resolveSessionPath(params.sessionId, params.cwd ?? root, false);
    const env = {
      ...process.env,
      ...Object.fromEntries((params.env ?? []).map((entry) => [entry.name, entry.value])),
    };
    const child = spawn(params.command, params.args ?? [], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const terminalId = randomUUID();
    const outputByteLimit = Math.max(0, Math.floor(params.outputByteLimit ?? 64 * 1024));
    const exited = Promise.withResolvers<TerminalExitStatus>();
    const terminal: LocalTerminal = {
      child,
      output: Buffer.alloc(0),
      truncated: false,
      exited: exited.promise,
    };
    this.terminals.set(terminalId, terminal);

    const collect = (chunk: Buffer | string): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (outputByteLimit === 0) {
        terminal.truncated ||= bytes.length > 0;
        return;
      }
      const combined = Buffer.concat([terminal.output, bytes]);
      terminal.truncated ||= combined.length > outputByteLimit;
      terminal.output = combined.subarray(-outputByteLimit);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", (error) => {
      terminal.error = error;
      exited.resolve({ exitCode: null, signal: null });
    });
    child.once("close", (exitCode, signal) => {
      terminal.exit = { exitCode, signal };
      exited.resolve(terminal.exit);
    });

    return { terminalId };
  }

  private terminalRecord(params: { terminalId: string }): LocalTerminal {
    const terminal = this.terminals.get(params.terminalId);
    if (!terminal) throw new Error(`Unknown ACP terminal: ${params.terminalId}`);
    return terminal;
  }

  private terminalOutput(params: TerminalOutputRequest): TerminalOutputResponse {
    const terminal = this.terminalRecord(params);
    let offset = 0;
    while (offset < terminal.output.length && (terminal.output[offset]! & 0xc0) === 0x80) offset += 1;
    return {
      output: terminal.output.subarray(offset).toString("utf8"),
      truncated: terminal.truncated,
      ...(terminal.exit ? { exitStatus: terminal.exit } : {}),
    };
  }

  private async waitForTerminalExit(params: WaitForTerminalExitRequest): Promise<WaitForTerminalExitResponse> {
    const terminal = this.terminalRecord(params);
    const exit = await terminal.exited;
    if (terminal.error) throw terminal.error;
    return exit;
  }

  private killTerminal(params: KillTerminalRequest): KillTerminalResponse {
    this.terminalRecord(params).child.kill("SIGTERM");
    return {};
  }

  private releaseTerminal(params: ReleaseTerminalRequest): ReleaseTerminalResponse {
    const terminal = this.terminalRecord(params);
    terminal.child.kill("SIGTERM");
    this.terminals.delete(params.terminalId);
    return {};
  }
}

export function createAcpClient(options: AcpClientOptions): Promise<AcpClient> {
  return AcpClient.connect(options);
}

function normalizeUsageBreakdown(value: unknown): Record<string, number> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const fields: Array<[string, readonly string[]]> = [
    ["inputTokens", ["inputTokens", "input_tokens"]],
    ["outputTokens", ["outputTokens", "output_tokens"]],
    ["cachedReadTokens", ["cachedReadTokens", "cacheReadInputTokens", "cache_read_input_tokens", "cached_read_input_tokens"]],
    ["cachedWriteTokens", ["cachedWriteTokens", "cacheCreationInputTokens", "cache_creation_input_tokens", "cached_write_input_tokens"]],
    ["thoughtTokens", ["thoughtTokens", "thought_tokens"]],
    ["totalTokens", ["totalTokens", "total_tokens"]],
  ];
  const result: Record<string, number> = {};
  for (const [key, aliases] of fields) {
    for (const alias of aliases) {
      const number = source[alias];
      if (typeof number === "number" && Number.isFinite(number)) {
        result[key] = number;
        break;
      }
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function validAvailableCommands(raw: unknown): unknown[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const name = (entry as { name?: unknown }).name;
    return typeof name === "string" && name.trim().length > 0;
  });
}

export function mapAvailableCommands(raw: unknown): Array<{
  name: string; description?: string; hasInput?: boolean; kind?: "command" | "skill";
}> | undefined {
  const availableCommands = validAvailableCommands(raw);
  if (!availableCommands) return undefined;
  const mapped = mapAcpSessionUpdate({
    sessionUpdate: "available_commands_update",
    availableCommands,
  } as unknown as SessionUpdate);
  return mapped && mapped.type === "status" ? mapped.availableCommands : undefined;
}

export function mapAcpSessionUpdate(update: SessionUpdate): AcpRuntimeEvent | undefined {
  switch (update.sessionUpdate) {
    case "user_message_chunk":
      return textDelta(update.content, "output", "user_message", update.messageId, update._meta);
    case "agent_message_chunk":
      return textDelta(update.content, "output", undefined, update.messageId, update._meta);
    case "agent_thought_chunk":
      return textDelta(update.content, "thought", undefined, update.messageId, update._meta);
    case "tool_call":
      return {
        type: "tool_call",
        text: update.title ?? update.name ?? "",
        tag: "tool_call",
        toolCallId: update.toolCallId,
        ...(update.title != null ? { title: update.title } : {}),
        ...(update.kind != null ? { kind: update.kind } : {}),
        ...(update.status != null ? { status: update.status } : {}),
        ...(update.locations !== undefined ? { locations: update.locations } : {}),
        ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
        ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {}),
        ...(update.content !== undefined ? { content: update.content } : {}),
        ...(update._meta !== undefined ? { _meta: update._meta } : {}),
      };
    case "tool_call_update":
      return {
        type: "tool_call",
        text: update.title ?? update.name ?? "",
        tag: "tool_call_update",
        toolCallId: update.toolCallId,
        ...(update.title != null ? { title: update.title } : {}),
        ...(update.kind != null ? { kind: update.kind } : {}),
        ...(update.status != null ? { status: update.status } : {}),
        ...(update.locations !== undefined ? { locations: update.locations } : {}),
        ...(update.rawInput !== undefined ? { rawInput: update.rawInput } : {}),
        ...(update.rawOutput !== undefined ? { rawOutput: update.rawOutput } : {}),
        ...(update.content !== undefined ? { content: update.content } : {}),
        ...(update._meta !== undefined ? { _meta: update._meta } : {}),
      };
    case "plan":
      return planStatus(update.entries);
    case "plan_update":
      if (update.plan.type === "items") return planStatus(update.plan.entries);
      return {
        type: "status",
        text: update.plan.type === "markdown" ? update.plan.content : update.plan.uri,
        tag: "plan",
      };
    case "plan_removed":
      return { type: "status", text: `Plan removed: ${update.planId}`, tag: "plan" };
    case "available_commands_update":
      return {
        type: "status",
        text: update.availableCommands.map((command) => command.name).join(", "),
        tag: "commands",
        availableCommands: update.availableCommands.map((command) => {
          const kind = (command as unknown as { kind?: unknown }).kind
            ?? (command as unknown as { _meta?: { kind?: unknown } })._meta?.kind;
          return {
            name: command.name,
            description: command.description,
            hasInput: command.input != null,
            ...(kind === "skill" || kind === "command" ? { kind } : {}),
          };
        }),
      };
    case "current_mode_update":
      return { type: "status", text: `Mode: ${update.currentModeId}`, tag: "mode" };
    case "config_option_update":
      return {
        type: "status",
        text: update.configOptions.map((option) => `${option.id}=${String(option.currentValue)}`).join(", "),
        tag: "config",
      };
    case "session_info_update":
      return {
        type: "status",
        text: update.title ?? update.updatedAt ?? "Session info updated",
        tag: "session_info",
      };
    case "usage_update": {
      const breakdown = normalizeUsageBreakdown(update._meta?.usage);
      return {
        type: "status",
        text: `${update.used}/${update.size}`,
        tag: "usage",
        used: update.used,
        size: update.size,
        ...(update.cost ? { cost: { amount: update.cost.amount, currency: update.cost.currency } } : {}),
        ...(breakdown ? { breakdown } : {}),
      };
    }
    case "notice":
      return {
        type: "status",
        text: update.description ? `${update.title}\n${update.description}` : update.title,
        tag: "notice",
      };
    case "compaction_update":
      return {
        type: "status",
        text: `Compaction ${update.compactionId}: ${update.status}`,
        tag: "compaction",
      };
    case "compaction_summary_chunk":
      return textDelta(update.content, "output", "compaction", undefined, update._meta);
    case "subagent_update":
      return {
        type: "status",
        text: update.title ?? update.description ?? `Subagent: ${update.sessionId}`,
        tag: "subagent",
      };
    case "session_message":
    case "session_message_chunk": {
      const blocks = update.sessionUpdate === "session_message" ? update.content ?? [] : [update.content];
      const text = blocks.map(contentText).filter((value): value is string => value !== undefined).join("");
      if (!text) return;
      return {
        type: "text_delta",
        text,
        messageId: update.messageId,
        meta: {
          kind: "session_message",
          ...(update.senderSessionId ? { origin: update.senderSessionId } : {}),
        },
      };
    }
    default:
      return;
  }
}

function textDelta(
  content: ContentBlock,
  stream: "output" | "thought",
  tag: string | undefined,
  messageId: string | null | undefined,
  meta: Record<string, unknown> | null | undefined,
): AcpRuntimeEvent | undefined {
  const text = contentText(content);
  if (text === undefined) return;
  const normalizedMeta = normalizeTextMeta(meta);
  return {
    type: "text_delta",
    text,
    stream,
    ...(tag ? { tag } : {}),
    ...(messageId ? { messageId } : {}),
    ...(normalizedMeta ? { meta: normalizedMeta } : {}),
  };
}

function contentText(content: ContentBlock): string | undefined {
  return content.type === "text" ? content.text : undefined;
}

function planStatus(entries: readonly XacpxPlanEntry[]): AcpRuntimeEvent {
  return {
    type: "status",
    text: entries.map((entry) => entry.content).join("\n"),
    tag: "plan",
    entries: entries.map((entry) => ({ ...entry })),
  };
}

export function normalizeTextMeta(meta: Record<string, unknown> | null | undefined): {
  origin?: string;
  kind?: string;
  source?: string;
} | undefined {
  if (!meta) return;
  const normalized: { origin?: string; kind?: string; source?: string } = {};
  if (typeof meta.origin === "string" && meta.origin) normalized.origin = meta.origin;
  if (typeof meta.kind === "string" && meta.kind) normalized.kind = meta.kind;
  if (typeof meta.source === "string" && meta.source) normalized.source = meta.source;
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/** Default ceiling on one inbound ACP message: 64 MiB. */
const DEFAULT_MAX_INCOMING_MESSAGE_BYTES = 64 * 1024 * 1024;

/**
 * Inbound message ceiling for this process. It is read ONCE at client
 * construction (like the daemon's other host ceilings), so a raised value needs
 * a fresh worker — the error text says exactly that. `0` disables the ceiling.
 */
function inboundMessageLimit(): number {
  const raw = process.env.ACPX_MAX_ACP_MESSAGE_BYTES;
  if (raw === undefined) return DEFAULT_MAX_INCOMING_MESSAGE_BYTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_MAX_INCOMING_MESSAGE_BYTES;
  return parsed === 0 ? Number.MAX_SAFE_INTEGER : Math.floor(parsed);
}

/** Narrow an SDK handler context down to the identity xacpx handlers act on. */
function handlerContext(context: ClientRequestContext<unknown>): AcpHandlerContext {
  return { requestId: context.requestId, signal: context.signal };
}

function defaultPermissionResponse(params: RequestPermissionRequest): RequestPermissionResponse {
  const reject = params.options.find((option) => option.kind === "reject_once")
    ?? params.options.find((option) => option.kind === "reject_always");
  return reject
    ? { outcome: { outcome: "selected", optionId: reject.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

/** ACP servers disagree on where the actionable reason lives. `data.message`
 *  is the ACP-typed field; `data.details` is what OMP sends, and it is usually
 *  the only place the real cause appears while the outer error is a generic
 *  "Internal error". Prefer whichever adds information. */
export function acpErrorDetail(error: unknown): string | undefined {
  const data = (error as { data?: unknown } | null)?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const base = error instanceof Error ? error.message : undefined;
  const record = data as { message?: unknown; details?: unknown };
  for (const value of [record.message, record.details]) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed && trimmed !== base) return trimmed;
  }
  return undefined;
}

/** Surface the actionable ACP data payload instead of the SDK's bare wrapper. */
export function surfaceAcpError(error: unknown): Error {
  if (error instanceof RequestError) {
    const detail = acpErrorDetail(error);
    if (detail && detail !== error.message) return new RequestError(error.code, detail, error.data);
  }
  return error instanceof Error ? error : new Error(String(error));
}

async function surfaceAcpRequest<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    throw surfaceAcpError(error);
  }
}

function isUnsupportedSetModelError(error: unknown): boolean {
  const code = error instanceof RequestError ? error.code : (error as { code?: unknown } | null)?.code;
  if (code === -32601) return true;
  const detail = acpErrorDetail(error);
  const message = [error instanceof Error ? error.message : String(error), detail].filter(Boolean).join("\n");
  return /method not found|unknown (?:acp )?(?:ext )?method|(?:session\/)?set_model[^\n]*(?:unsupported|not supported)|(?:unsupported|not supported)[^\n]*(?:session\/)?set_model/iu.test(message);
}

function assertWithinRoot(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative === "") return;
  if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) return;
  // RequestError (not a plain Error): the SDK maps plain handler failures to a
  // bare "Internal error", which would hide the actionable cause from agents.
  throw new RequestError(-32602, `Path escapes ACP session workspace: ${target}`);
}
