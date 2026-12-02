import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { spawn, type ChildProcessByStdio } from "node:child_process";

import {
  ClientSideConnection,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AuthenticateRequest,
  type AuthenticateResponse,
  type CancelNotification,
  type Client,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ContentBlock,
  type CreateTerminalRequest,
  type CreateTerminalResponse,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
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
  readTextFile?: NonNullable<Client["readTextFile"]>;
  writeTextFile?: NonNullable<Client["writeTextFile"]>;
};

export type AcpTerminalHandler = {
  createTerminal?: NonNullable<Client["createTerminal"]>;
  terminalOutput?: NonNullable<Client["terminalOutput"]>;
  releaseTerminal?: NonNullable<Client["releaseTerminal"]>;
  waitForTerminalExit?: NonNullable<Client["waitForTerminalExit"]>;
  killTerminal?: NonNullable<Client["killTerminal"]>;
};

export interface AcpClientOptions extends Omit<AcpProcessOptions, "args" | "processLaunchScope"> {
  args?: string[];
  clientInfo?: Implementation;
  /** Only modes with a real handler should normally be advertised. */
  elicitationModes?: readonly ("form" | "url")[];
  onPermissionRequest?: NonNullable<Client["requestPermission"]>;
  onElicitation?: NonNullable<Client["createElicitation"]>;
  onSessionUpdate?: (event: AcpRuntimeEvent, notification: SessionNotification) => MaybePromise<void>;
  fsHandler?: AcpFsHandler;
  terminalHandler?: AcpTerminalHandler;
}

export interface AcpPromptTurn {
  readonly result: Promise<PromptResponse>;
  readonly events: AsyncIterable<AcpRuntimeEvent>;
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
  private readonly connection: ClientSideConnection;
  private readonly clientHandler: Client;
  private readonly sessionRoots = new Map<string, string>();
  private readonly sessionConfigOptions = new Map<string, SessionConfigOption[]>();
  private readonly prompts = new Map<string, AcpEventQueue>();
  private readonly terminals = new Map<string, LocalTerminal>();
  private closePromise?: Promise<void>;

  private constructor(options: AcpClientOptions, agentProcess: AcpProcess) {
    this.options = options;
    this.process = agentProcess;
    this.clientHandler = {
      requestPermission: (params) => this.options.onPermissionRequest
        ? this.options.onPermissionRequest(params)
        : defaultPermissionResponse(params),
      sessionUpdate: (params) => this.handleSessionUpdate(params),
      readTextFile: (params) => this.options.fsHandler?.readTextFile
        ? this.options.fsHandler.readTextFile(params)
        : this.readTextFile(params),
      writeTextFile: (params) => this.options.fsHandler?.writeTextFile
        ? this.options.fsHandler.writeTextFile(params)
        : this.writeTextFile(params),
      createTerminal: (params) => this.options.terminalHandler?.createTerminal
        ? this.options.terminalHandler.createTerminal(params)
        : this.createTerminal(params),
      terminalOutput: (params) => this.options.terminalHandler?.terminalOutput
        ? this.options.terminalHandler.terminalOutput(params)
        : this.terminalOutput(params),
      releaseTerminal: (params) => this.options.terminalHandler?.releaseTerminal
        ? this.options.terminalHandler.releaseTerminal(params)
        : this.releaseTerminal(params),
      waitForTerminalExit: (params) => this.options.terminalHandler?.waitForTerminalExit
        ? this.options.terminalHandler.waitForTerminalExit(params)
        : this.waitForTerminalExit(params),
      killTerminal: (params) => this.options.terminalHandler?.killTerminal
        ? this.options.terminalHandler.killTerminal(params)
        : this.killTerminal(params),
      createElicitation: (params) => this.options.onElicitation
        ? this.options.onElicitation(params)
        : { action: "cancel" },
      completeElicitation: () => {},
    };

    const input = Readable.toWeb(agentProcess.child.stdout) as ReadableStream<Uint8Array>;
    const output = Writable.toWeb(agentProcess.child.stdin) as WritableStream<Uint8Array>;
    this.connection = new ClientSideConnection(
      () => this.clientHandler,
      ndJsonStream(output, input),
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
      processLaunchScope: { kind: "client" },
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
    const modes = this.options.elicitationModes
      ?? (this.options.onElicitation ? ["form", "url"] as const : []);
    const elicitation = modes.length > 0 && suppliedCapabilities?.elicitation !== null
      ? {
          ...suppliedCapabilities?.elicitation,
          ...(modes.includes("form") ? { form: {} } : {}),
          ...(modes.includes("url") ? { url: {} } : {}),
        }
      : suppliedCapabilities?.elicitation;

    return await this.connection.initialize({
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
    });
  }

  async authenticate(params: AuthenticateRequest): Promise<AuthenticateResponse> {
    return await this.connection.authenticate(params);
  }

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    const response = await this.connection.newSession(params);
    this.rememberSession(response.sessionId, params.cwd, response.configOptions);
    return response;
  }

  async loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    const response = await this.connection.loadSession(params);
    this.rememberSession(params.sessionId, params.cwd, response?.configOptions);
    return response;
  }

  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    const response = await this.connection.resumeSession(params);
    this.rememberSession(params.sessionId, params.cwd, response.configOptions);
    return response;
  }

  async listSessions(params: ListSessionsRequest = {}): Promise<ListSessionsResponse> {
    return await this.connection.listSessions(params);
  }

  async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    const response = await this.connection.closeSession(params);
    this.sessionRoots.delete(params.sessionId);
    this.sessionConfigOptions.delete(params.sessionId);
    return response;
  }

  prompt(params: PromptRequest): AcpPromptTurn {
    if (this.prompts.has(params.sessionId)) {
      throw new Error(`ACP session already has an in-flight prompt: ${params.sessionId}`);
    }
    const queue = new AcpEventQueue();
    this.prompts.set(params.sessionId, queue);
    const result = this.connection.prompt(params);
    const finish = (): void => {
      queue.close();
      if (this.prompts.get(params.sessionId) === queue) this.prompts.delete(params.sessionId);
    };
    void result.then(finish, finish);
    return { result, events: queue.drain() };
  }

  async cancel(params: CancelNotification): Promise<void> {
    await this.connection.cancel(params);
  }

  async setMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    return await this.connection.setSessionMode(params);
  }

  async setConfigOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    const response = await this.connection.setSessionConfigOption(params);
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
      const legacyConnection = this.connection as ClientSideConnection & {
        unstable_setSessionModel?: (request: SetSessionModelParams) => Promise<unknown>;
      };
      if (legacyConnection.unstable_setSessionModel) {
        await legacyConnection.unstable_setSessionModel(params);
      } else {
        await this.connection.request("session/set_model", params);
      }
      return undefined;
    } catch (error) {
      if (!isUnsupportedSetModelError(error)) throw error;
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
      this.process.kill("SIGTERM");
      await this.process.waitForExit();
      await this.connection.closed;
    })();
    return this.closePromise;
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
        availableCommands: update.availableCommands.map((command) => ({
          name: command.name,
          description: command.description,
        })),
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
    case "usage_update":
      return {
        type: "status",
        text: `${update.used}/${update.size}`,
        tag: "usage",
        used: update.used,
        size: update.size,
        ...(update.cost ? { cost: { amount: update.cost.amount, currency: update.cost.currency } } : {}),
      };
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

function normalizeTextMeta(meta: Record<string, unknown> | null | undefined): {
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

function defaultPermissionResponse(params: RequestPermissionRequest): RequestPermissionResponse {
  const reject = params.options.find((option) => option.kind === "reject_once")
    ?? params.options.find((option) => option.kind === "reject_always");
  return reject
    ? { outcome: { outcome: "selected", optionId: reject.optionId } }
    : { outcome: { outcome: "cancelled" } };
}

function isUnsupportedSetModelError(error: unknown): boolean {
  const code = error instanceof RequestError ? error.code : (error as { code?: unknown } | null)?.code;
  if (code === -32601) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /method not found|unknown method|(?:session\/)?set_model[^\n]*(?:unsupported|not supported)|(?:unsupported|not supported)[^\n]*(?:session\/)?set_model/iu.test(message);
}

function assertWithinRoot(root: string, target: string): void {
  const relative = path.relative(root, target);
  if (relative === "") return;
  if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) return;
  // RequestError (not a plain Error): the SDK maps plain handler failures to a
  // bare "Internal error", which would hide the actionable cause from agents.
  throw new RequestError(-32602, `Path escapes ACP session workspace: ${target}`);
}
