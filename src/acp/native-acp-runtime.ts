import { randomUUID } from "node:crypto";
import path from "node:path";

import type {
  ContentBlock,
  ListSessionsResponse,
  NewSessionRequest,
  PromptResponse,
  SessionConfigOption,
  SessionConfigSelectOptions,
} from "@agentclientprotocol/sdk";

import {
  createAcpClient,
  type AcpClient,
  type AcpClientOptions,
  type AcpRuntimeEvent,
} from "./acp-client";
import { createAgentRegistry } from "./agent-registry";
import type { AgentCommandRegistry } from "../config/agent-catalog";
import { AcpSessionStore } from "./acp-session-store";
import type {
  XacpxConfigSnapshot,
  XacpxNonInteractivePermissions,
  XacpxPermissionMode,
  XacpxRuntimeEvent,
  XacpxRuntimeSessionHandle,
  XacpxTurnHandle,
  XacpxTurnResult,
} from "../bridge/engine/runtime/runtime-contract";
import type {
  XacpxEnsureInput,
  XacpxRuntimeAdapter,
  XacpxStartTurnInput,
} from "../bridge/engine/runtime/runtime-adapter";
import {
  normalizeRuntimeToolCallEvent,
  type RuntimeToolCallSnapshot,
} from "../bridge/engine/runtime/runtime-tool-call-merge";
import {
  createTranscriptTextBoundaryState,
  markTranscriptActivity,
  normalizeTranscriptTextChunk,
} from "../transport/transcript-text-boundary";

export const ACP_MODEL_UNSUPPORTED_ERROR_CODE = "ACP_MODEL_UNSUPPORTED" as const;
export const ACP_MODEL_UNSUPPORTED = ACP_MODEL_UNSUPPORTED_ERROR_CODE;
export const REQUESTED_MODEL_UNSUPPORTED_ERROR_CODE = ACP_MODEL_UNSUPPORTED_ERROR_CODE;
export type RequestedModelUnsupportedReason = "missing-capability" | "unadvertised-model";

export class RequestedModelUnsupportedError extends Error {
  readonly code = ACP_MODEL_UNSUPPORTED_ERROR_CODE;
  readonly reason: RequestedModelUnsupportedReason;
  readonly ambiguous?: true;

  constructor(message: string, reason: RequestedModelUnsupportedReason, options?: { ambiguous?: true }) {
    super(message);
    this.name = "RequestedModelUnsupportedError";
    this.reason = reason;
    if (options?.ambiguous) this.ambiguous = true;
  }
}

export function isRequestedModelUnsupportedError(value: unknown): value is RequestedModelUnsupportedError {
  if (value instanceof RequestedModelUnsupportedError) return true;
  if (!value || typeof value !== "object") return false;
  const candidate = value as { name?: unknown; code?: unknown; reason?: unknown };
  return candidate.name === "RequestedModelUnsupportedError"
    && candidate.code === ACP_MODEL_UNSUPPORTED_ERROR_CODE
    && (candidate.reason === "missing-capability" || candidate.reason === "unadvertised-model");
}

export type NativeAcpClient = Pick<AcpClient,
  | "initialize"
  | "newSession"
  | "resumeSession"
  | "prompt"
  | "cancel"
  | "setMode"
  | "setModel"
  | "setConfigOption"
  | "closeSession"
  | "listSessions"
  | "close"
>;

export type AcpClientFactory = (options: AcpClientOptions) => NativeAcpClient | Promise<NativeAcpClient>;

export interface CreateNativeAcpRuntimeOptions {
  stateDir: string;
  permissionMode?: XacpxPermissionMode;
  nonInteractivePermissions?: XacpxNonInteractivePermissions;
  permissionPolicy?: unknown;
  agentOverrides?: Record<string, string | string[]>;
  agentRegistry?: AgentCommandRegistry;
  agentProcessEnv?: Record<string, string>;
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  processLifecycle?: AcpClientOptions["processLifecycle"];
  elicitationModes?: readonly ("form" | "url")[];
  mcpServers?: NewSessionRequest["mcpServers"];
  onPermissionRequest?: AcpClientOptions["onPermissionRequest"];
  onSessionUpdate?: AcpClientOptions["onSessionUpdate"];
  clientFactory?: AcpClientFactory;
  sessionStore?: AcpSessionStore;
}

export type NativeAcpRuntimeOptions = CreateNativeAcpRuntimeOptions;

export interface NativeAcpStartTurnInput extends XacpxStartTurnInput {
  signal?: AbortSignal;
  _meta?: Record<string, unknown> | null;
}

export type NativeAcpRuntimeEvent =
  | Exclude<XacpxRuntimeEvent, { type: "tool_call" }>
  | (Extract<XacpxRuntimeEvent, { type: "tool_call" }> & {
      _meta?: Record<string, unknown> | null;
    });

export interface NativeAcpTurnHandle extends Omit<XacpxTurnHandle, "events"> {
  events: AsyncIterable<NativeAcpRuntimeEvent>;
}

export interface NativeAcpRuntimeContract extends Omit<XacpxRuntimeAdapter, "raw" | "startTurn"> {
  startTurn(input: NativeAcpStartTurnInput): NativeAcpTurnHandle;
  setModel(handle: XacpxRuntimeSessionHandle, model: string): Promise<void>;
  listSessions(handle: XacpxRuntimeSessionHandle, params?: { cursor?: string }): Promise<ListSessionsResponse>;
}

export type NativeAcpRuntimeAdapter = NativeAcpRuntimeContract;

interface NativeSessionState {
  client: NativeAcpClient;
  handle: XacpxRuntimeSessionHandle;
  agent: string;
  agentCommand: string[];
  cwd: string;
  configOptions?: SessionConfigOption[];
  model?: string;
  modeId?: string;
  closed: boolean;
}

interface ModelState {
  configId: string;
  currentModelId?: string;
  availableModels: Array<{ modelId: string; name: string }>;
}

export class NativeAcpRuntime implements NativeAcpRuntimeContract {
  private readonly options: CreateNativeAcpRuntimeOptions;
  private readonly store: AcpSessionStore;
  private readonly registry: AgentCommandRegistry;
  private readonly clientFactory: AcpClientFactory;
  private readonly sessions = new Map<string, NativeSessionState>();

  constructor(options: CreateNativeAcpRuntimeOptions) {
    this.options = options;
    this.store = options.sessionStore ?? new AcpSessionStore(options.stateDir);
    this.registry = options.agentRegistry ?? createAgentRegistry({
      ...(options.agentOverrides ? { overrides: options.agentOverrides } : {}),
    });
    this.clientFactory = options.clientFactory ?? createAcpClient;
  }

  async ensure(input: XacpxEnsureInput): Promise<XacpxRuntimeSessionHandle> {
    const warm = this.sessions.get(input.sessionKey);
    if (warm && !warm.closed) return warm.handle;

    const cwd = path.resolve(input.cwd ?? process.cwd());
    const launch = resolveAgentLaunch(this.registry, input.agent);
    const stored = await this.store.load(input.sessionKey);
    const canReuseStored = stored !== undefined
      && path.resolve(stored.cwd) === cwd
      && sameAgentCommand(stored.agentCommand, launch.argv)
      && (!input.resumeSessionId || stored.acpSessionId === input.resumeSessionId);
    const resumeSessionId = input.resumeSessionId ?? (canReuseStored ? stored.acpSessionId : undefined);

    let state: NativeSessionState | undefined;
    const client = await this.createClient(launch.command, launch.args, cwd, (sessionId, configOptions) => {
      if (state?.handle.agentSessionId === sessionId && configOptions) state.configOptions = configOptions;
    });
    try {
      await client.initialize();
      const response = resumeSessionId
        ? await client.resumeSession({ sessionId: resumeSessionId, cwd, mcpServers: this.options.mcpServers ?? [] })
        : await client.newSession({ cwd, mcpServers: this.options.mcpServers ?? [] });
      const agentSessionId = resumeSessionId
        ?? (response as { sessionId?: string }).sessionId
        ?? (() => { throw new Error("native ACP agent returned no sessionId for the new session"); })();
      const configOptions = response.configOptions ?? undefined;
      state = {
        client,
        handle: {
          sessionKey: input.sessionKey,
          runtimeSessionName: input.sessionKey,
          acpxRecordId: input.sessionKey,
          agentSessionId,
        },
        agent: input.agent,
        agentCommand: launch.argv,
        cwd,
        configOptions,
        closed: false,
      };
      this.sessions.set(input.sessionKey, state);
      const requestedModel = input.sessionOptions?.model ?? (canReuseStored ? stored?.model : undefined);
      if (requestedModel) {
        await this.applyModel(state, requestedModel, false);
      }
      await this.save(state);
      return state.handle;
    } catch (error) {
      this.sessions.delete(input.sessionKey);
      await client.close().catch(() => {});
      throw error;
    }
  }

  startTurn({ handle, text, attachments, signal, _meta }: NativeAcpStartTurnInput): NativeAcpTurnHandle {
    const state = this.requireSession(handle);
    const requestId = `xacpx-${Date.now()}-${randomUUID()}`;
    const prompt: ContentBlock[] = [{ type: "text", text }];
    for (const attachment of attachments ?? []) {
      const mediaType = attachment.mediaType.split("/", 1)[0];
      if (mediaType === "image" || mediaType === "audio") {
        prompt.push({ type: mediaType, mimeType: attachment.mediaType, data: attachment.data });
      }
    }
    const turn = state.client.prompt({
      sessionId: state.handle.agentSessionId!,
      prompt,
      ...(_meta !== undefined ? { _meta } : {}),
    });
    const promptStarted = Promise.resolve();
    let cancellation: Promise<void> | undefined;
    const cancel = (): Promise<void> => {
      cancellation ??= state.client.cancel({ sessionId: state.handle.agentSessionId! });
      void cancellation.catch(() => {});
      return cancellation;
    };
    const onAbort = (): void => { void cancel(); };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();

    return {
      requestId,
      promptStarted,
      events: mapEvents(turn.events),
      result: mapResult(turn.result).finally(() => signal?.removeEventListener("abort", onAbort)),
      cancel,
    };
  }

  async setMode(handle: XacpxRuntimeSessionHandle, mode: string): Promise<void> {
    const state = this.requireSession(handle);
    await state.client.setMode({ sessionId: state.handle.agentSessionId!, modeId: mode });
    state.modeId = mode;
    await this.save(state);
  }

  async setModel(handle: XacpxRuntimeSessionHandle, model: string): Promise<void> {
    await this.applyModel(this.requireSession(handle), model);
  }

  async setConfigOption(
    handle: XacpxRuntimeSessionHandle,
    key: string,
    value: string,
  ): Promise<XacpxConfigSnapshot | undefined> {
    const state = this.requireSession(handle);
    const response = await state.client.setConfigOption({
      sessionId: state.handle.agentSessionId!,
      configId: key,
      value,
    });
    state.configOptions = response.configOptions;
    if (key === modelConfigId(state.configOptions)) state.model = value;
    await this.save(state);
    return toConfigSnapshot(response);
  }

  async getStatus(handle: XacpxRuntimeSessionHandle): Promise<unknown> {
    const state = this.requireSession(handle);
    const models = modelState(state.configOptions);
    return {
      summary: `session=${state.handle.sessionKey} backendSessionId=${state.handle.agentSessionId}`,
      acpxRecordId: state.handle.acpxRecordId,
      backendSessionId: state.handle.agentSessionId,
      agentSessionId: state.handle.agentSessionId,
      ...(models ? { models: {
        availableModelIds: models.availableModels.map((model) => model.modelId),
        availableModels: models.availableModels,
        ...(models.currentModelId ? { currentModelId: models.currentModelId } : {}),
      } } : {}),
      details: {
        cwd: state.cwd,
        closed: state.closed,
        ...(state.configOptions ? { configOptions: state.configOptions } : {}),
      },
    };
  }

  async cancel(handle: XacpxRuntimeSessionHandle): Promise<void> {
    const state = this.requireSession(handle);
    await state.client.cancel({ sessionId: state.handle.agentSessionId! });
  }

  async close(
    handle: XacpxRuntimeSessionHandle,
    options?: { discardPersistentState?: boolean },
  ): Promise<void> {
    const state = this.requireSession(handle);
    this.sessions.delete(handle.sessionKey);
    state.closed = true;
    let closeError: unknown;
    if (options?.discardPersistentState) {
      try {
        await state.client.closeSession({ sessionId: state.handle.agentSessionId! });
      } catch (error) {
        closeError = error;
      }
    }
    try {
      await state.client.close();
    } finally {
      if (closeError === undefined) {
        if (options?.discardPersistentState) await this.store.remove(handle.sessionKey);
        else await this.save(state);
      }
    }
    if (closeError !== undefined) throw closeError;
  }

  async listSessions(
    handle: XacpxRuntimeSessionHandle,
    params?: { cursor?: string },
  ): Promise<ListSessionsResponse> {
    const state = this.requireSession(handle);
    return await state.client.listSessions({ cwd: state.cwd, ...params });
  }

  private createClient(
    command: string,
    args: string[],
    cwd: string,
    onSessionUpdate: (sessionId: string, configOptions: SessionConfigOption[]) => void,
  ): Promise<NativeAcpClient> {
    return Promise.resolve(this.clientFactory({
      command,
      args,
      cwd,
      ...(this.options.agentProcessEnv ? { agentProcessEnv: this.options.agentProcessEnv } : {}),
      ...(this.options.agentProcessEnvAllow !== undefined ? { agentProcessEnvAllow: this.options.agentProcessEnvAllow } : {}),
      ...(this.options.agentProcessEnvBlock !== undefined ? { agentProcessEnvBlock: this.options.agentProcessEnvBlock } : {}),
      ...(this.options.processLifecycle ? { processLifecycle: this.options.processLifecycle } : {}),
      ...(this.options.elicitationModes ? { elicitationModes: [...this.options.elicitationModes] } : {}),
      onPermissionRequest: this.options.onPermissionRequest ?? permissionHandler(this.options.permissionMode ?? "approve-all"),
      onSessionUpdate: (event, notification) => {
        if (notification.update.sessionUpdate === "config_option_update") {
          onSessionUpdate(notification.sessionId, notification.update.configOptions);
        }
        return this.options.onSessionUpdate?.(event, notification);
      },
    }));
  }

  private requireSession(handle: XacpxRuntimeSessionHandle): NativeSessionState {
    const state = this.sessions.get(handle.sessionKey);
    if (!state || state.handle.agentSessionId !== handle.agentSessionId) {
      throw new Error(`ACP session not found: ${handle.sessionKey}`);
    }
    return state;
  }

  private async applyModel(state: NativeSessionState, requestedModel: string, persist = true): Promise<void> {
    const model = requestedModel.trim();
    if (!model) return;
    const models = modelState(state.configOptions);
    if (!models) {
      throw new RequestedModelUnsupportedError(
        `Cannot apply model "${model}": the ACP agent did not advertise model support through a session config option.`,
        "missing-capability",
      );
    }
    if (!models.availableModels.some((entry) => entry.modelId === model)) {
      throw new RequestedModelUnsupportedError(
        `Cannot apply model "${model}": the ACP agent did not advertise that model. Available models: ${formatModels(models.availableModels)}.`,
        "unadvertised-model",
      );
    }
    if (models.currentModelId === model) {
      state.model = model;
      return;
    }
    const response = await state.client.setModel({ sessionId: state.handle.agentSessionId!, modelId: model });
    if (response) state.configOptions = response.configOptions;
    state.model = model;
    if (persist) await this.save(state);
  }

  private async save(state: NativeSessionState): Promise<void> {
    await this.store.save({
      sessionKey: state.handle.sessionKey,
      acpSessionId: state.handle.agentSessionId!,
      agent: state.agent,
      agentCommand: state.agentCommand,
      cwd: state.cwd,
      ...(state.model ? { model: state.model } : {}),
      ...(state.modeId ? { modeId: state.modeId } : {}),
      closed: state.closed,
    });
  }
}

export function createNativeAcpRuntime(options: CreateNativeAcpRuntimeOptions): NativeAcpRuntime {
  return new NativeAcpRuntime(options);
}

export const createNativeAcpRuntimeAdapter = createNativeAcpRuntime;

function resolveAgentLaunch(registry: AgentCommandRegistry, agent: string): { command: string; args: string[]; argv: string[] } {
  const resolved = registry.resolve(agent);
  const argv = Array.isArray(resolved) ? [...resolved] : splitCommandLine(resolved);
  const [command, ...args] = argv;
  if (!command) throw new Error(`ACP agent "${agent}" has an empty command`);
  return { command, args, argv };
}

function splitCommandLine(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let escaping = false;
  for (const char of value) {
    if (escaping) {
      current += char;
      escaping = false;
    } else if (char === "\\" && quote !== "'") {
      escaping = true;
    } else if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === "'" || char === "\"") {
      quote = char;
    } else if (/\s/u.test(char)) {
      if (current) parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (escaping) current += "\\";
  if (quote) throw new Error("ACP agent command has an unterminated quote");
  if (current) parts.push(current);
  return parts;
}

function sameAgentCommand(left: string | string[], right: string[]): boolean {
  const leftArgv = Array.isArray(left) ? left : splitCommandLine(left);
  return leftArgv.length === right.length && leftArgv.every((value, index) => value === right[index]);
}

function permissionHandler(mode: XacpxPermissionMode): NonNullable<AcpClientOptions["onPermissionRequest"]> {
  return (request) => {
    const allow = mode === "approve-all" || (mode === "approve-reads" && request.toolCall.kind === "read");
    const option = allow
      ? request.options.find((entry) => entry.kind === "allow_once") ?? request.options.find((entry) => entry.kind === "allow_always")
      : request.options.find((entry) => entry.kind === "reject_once") ?? request.options.find((entry) => entry.kind === "reject_always");
    return option
      ? { outcome: { outcome: "selected", optionId: option.optionId } }
      : { outcome: { outcome: "cancelled" } };
  };
}

/** Flatten `Array<Option> | Array<Group>` into plain options. */
function flattenSelectOptions(
  options: SessionConfigSelectOptions,
): Array<{ value: string; name: string }> {
  const out: Array<{ value: string; name: string }> = [];
  for (const entry of options as Array<Record<string, unknown>>) {
    if (entry && typeof entry === "object" && "group" in entry && Array.isArray((entry as { options?: unknown }).options)) {
      for (const inner of (entry as { options: Array<Record<string, unknown>> }).options) {
        if (inner && typeof inner.value === "string") {
          out.push({ value: inner.value, name: typeof inner.name === "string" ? inner.name : inner.value });
        }
      }
    } else if (entry && typeof entry.value === "string") {
      out.push({ value: entry.value as string, name: typeof entry.name === "string" ? (entry.name as string) : (entry.value as string) });
    }
  }
  return out;
}

function modelState(configOptions: SessionConfigOption[] | undefined): ModelState | undefined {
  if (!configOptions) return;
  let selected: SessionConfigOption | undefined;
  let selectedPriority = -1;
  for (const option of configOptions) {
    if (option.type !== "select") continue;
    const priority = option.category === "model" ? (option.id === "model" ? 2 : 1) : (option.id === "model" ? 2 : 0);
    if (priority <= 0 || priority <= selectedPriority) continue;
    selected = option;
    selectedPriority = priority;
  }
  if (!selected || selected.type !== "select") return;
  const availableModels = flattenSelectOptions(selected.options as SessionConfigSelectOptions).flatMap((option) => {
    const modelId = option.value.trim();
    if (!modelId) return [];
    const name = option.name.trim() || modelId;
    return [{ modelId, name }];
  });
  const currentValue = typeof selected.currentValue === "string" ? selected.currentValue.trim() : undefined;
  return {
    configId: selected.id,
    ...(currentValue ? { currentModelId: currentValue } : {}),
    availableModels,
  };
}

function modelConfigId(configOptions: SessionConfigOption[] | undefined): string | undefined {
  if (!configOptions) return;
  return modelState(configOptions)?.configId;
}

function formatModels(models: Array<{ modelId: string }>): string {
  return models.length > 0 ? models.map((model) => model.modelId).join(", ") : "none advertised";
}

function toConfigSnapshot(response: unknown): XacpxConfigSnapshot | undefined {
  if (!response || typeof response !== "object" || !("configOptions" in response)) return;
  const options = response.configOptions;
  if (!Array.isArray(options)) return;
  return {
    options: options.flatMap((entry) => {
      if (!entry || typeof entry !== "object" || !("id" in entry) || typeof entry.id !== "string") return [];
      const current = "currentValue" in entry ? entry.currentValue : undefined;
      if (typeof current === "string") return [{ id: entry.id, currentValue: current }];
      if (typeof current === "boolean") return [{ id: entry.id, currentValue: String(current) }];
      return [{ id: entry.id }];
    }),
  };
}

export async function* mapEvents(events: AsyncIterable<AcpRuntimeEvent>): AsyncIterable<NativeAcpRuntimeEvent> {
  const toolCalls = new Map<string, RuntimeToolCallSnapshot>();
  const textBoundary = createTranscriptTextBoundaryState();
  for await (const event of events) {
    if (event.type === "text_delta") {
      if (event.stream === "thought") {
        markTranscriptActivity(textBoundary);
        yield {
          type: "text_delta",
          text: event.text,
          stream: "thought",
          ...(event.tag ? { tag: event.tag } : {}),
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(event.meta ? { meta: event.meta } : {}),
        };
      } else {
        yield {
          type: "text_delta",
          text: normalizeTranscriptTextChunk(textBoundary, { text: event.text, messageId: event.messageId }),
          ...(event.stream ? { stream: event.stream } : {}),
          ...(event.tag ? { tag: event.tag } : {}),
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(event.meta ? { meta: event.meta } : {}),
        };
      }
    } else if (event.type === "status") {
      yield { ...event };
    } else if (event.type === "tool_call") {
      const initial = event.toolCallId ? !toolCalls.has(event.toolCallId) : event.tag !== "tool_call_update";
      if (initial) markTranscriptActivity(textBoundary);
      const merged = normalizeRuntimeToolCallEvent(toolCalls, {
        type: "tool_call",
        text: event.text,
        ...(event.tag ? { tag: event.tag } : {}),
        ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
        ...(event.status ? { status: event.status } : {}),
        ...(event.title ? { title: event.title } : {}),
        ...(event.kind ? { kind: event.kind } : {}),
        ...(event.locations !== undefined ? { locations: event.locations } : {}),
        ...(event.rawInput !== undefined ? { rawInput: event.rawInput } : {}),
        ...(event.rawOutput !== undefined ? { rawOutput: event.rawOutput } : {}),
        ...(event.content !== undefined ? { content: event.content } : {}),
      });
      yield event._meta !== undefined
        ? { ...merged, _meta: event._meta } as Extract<NativeAcpRuntimeEvent, { type: "tool_call" }>
        : merged;
    }
  }
}

export async function mapResult(result: Promise<PromptResponse>): Promise<XacpxTurnResult> {
  try {
    const response = await result;
    if (response.stopReason === "cancelled") {
      return {
        status: "cancelled",
        stopReason: response.stopReason,
        ...(response._meta !== undefined ? { meta: response._meta } : {}),
      };
    }
    return {
      status: "completed",
      stopReason: response.stopReason,
      ...(response._meta !== undefined ? { meta: response._meta } : {}),
    };
  } catch (error) {
    const details = error && typeof error === "object" ? error as Record<string, unknown> : undefined;
    return {
      status: "failed",
      error: {
        message: error instanceof Error ? error.message : String(error),
        ...(typeof details?.code === "string" ? { code: details.code } : {}),
        ...(typeof details?.detailCode === "string" ? { detailCode: details.detailCode } : {}),
        ...(typeof details?.retryable === "boolean" ? { retryable: details.retryable } : {}),
      },
    };
  }
}
