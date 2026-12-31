import { randomUUID } from "node:crypto";
import path from "node:path";

import type {
  ContentBlock,
  ListSessionsResponse,
  NewSessionRequest,
  InitializeResponse,
  PromptResponse,
  SessionConfigOption,
  SessionConfigSelectOptions,
} from "@agentclientprotocol/sdk";

import {
  createAcpClient,
  mapAvailableCommands,
  normalizeTextMeta,
  type AcpClient,
  type AcpClientOptions,
  type AcpRuntimeEvent,
} from "./acp-client";
import { createAgentRegistry } from "./agent-registry";
import { stripAgentHandoff } from "./strip-agent-handoff";
import type { AgentCommandRegistry } from "../config/agent-catalog";
import { AcpSessionStore, type AcpSessionMessage, type AcpSessionMessagePart } from "./acp-session-store";
import type { AgentCommand } from "../transport/types";
import type {
  XacpxConfigSnapshot,
  XacpxNonInteractivePermissions,
  XacpxPermissionMode,
  XacpxPlanEntry,
  XacpxRuntimeEvent,
  XacpxRuntimeSessionHandle,
  XacpxTurnHandle,
  XacpxTurnResult,
} from "../bridge/engine/runtime/runtime-contract";
import type {
  XacpxElicitationContext,
  XacpxElicitationHandler,
  XacpxElicitationRequest,
  XacpxElicitationResponse,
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
import { machineToolNameOf } from "../transport/machine-tool-name";
import type {
  TeamToolsHost,
  TeamToolsSessionBinding,
} from "../bridge/engine/runtime/team-tools";
import {
  createTeamToolsHttpEndpoint,
  type TeamToolsHttpEndpoint,
} from "../kernel/team-tools-http";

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
  | "loadSession"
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

/** A local Claude Code plugin the ACP agent should load for a session (CP-001 §1/§5). */
export interface ClaudeLocalPluginRef {
  readonly type: "local";
  readonly path: string;
}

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
  /**
   * Claude local plugins to inject via `_meta.claudeCode.options.plugins`
   * on session setup. Only applied to the `claude` driver; empty/absent
   * attaches no `_meta` at all (existing behavior unchanged).
   */
  claudePlugins?: readonly ClaudeLocalPluginRef[];
  /**
   * Host-owned Lead team tool binding. Absent by default: ordinary sessions
   * receive no extra MCP server.
   */
  teamToolsHost?: TeamToolsHost;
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

interface TeamToolsScope {
  active: boolean;
  sessionKey: string;
  binding?: TeamToolsSessionBinding;
  endpoint?: TeamToolsHttpEndpoint;
  abort: AbortController;
}

async function closeTeamToolsScope(scope: TeamToolsScope): Promise<void> {
  scope.active = false;
  scope.abort.abort();
  const endpoint = scope.endpoint;
  scope.endpoint = undefined;
  if (endpoint) await endpoint.close().catch(() => {});
}

interface NativeSessionState {
  client: NativeAcpClient;
  handle: XacpxRuntimeSessionHandle;
  agent: string;
  /** Driver discriminant captured at ensure (CP-005 R2, P1-1/P2-1). */
  driver?: string;
  /** Effective Claude plugin list applied at ensure (CP-005 R2, P2-1). */
  claudePlugins?: readonly ClaudeLocalPluginRef[];
  agentCommand: string[];
  cwd: string;
  configOptions?: SessionConfigOption[];
  availableCommands?: AgentCommand[];
  model?: string;
  modeId?: string;
  closed: boolean;
  /** What the agent advertised at initialize: capabilities are never assumed. */
  capabilities: AgentSessionCapabilities;
  teamToolsScope?: TeamToolsScope;
  /** Elicitation handler of the turn currently in flight on this client. */
  onElicitation?: XacpxElicitationHandler;
  /** Transcript of the turn currently in flight, fed by session updates. */
  transcript?: TurnTranscript;
}

interface ModelState {
  configId: string;
  currentModelId?: string;
  availableModels: Array<{ modelId: string; name: string }>;
}

/** The parts of an agent's advertised ACP capabilities this runtime gates on. */
interface AgentSessionCapabilities {
  /** `session/resume` (no history replay). Advertised by newer agents only. */
  resume: boolean;
  /** `session/load` (replays history to the client). */
  load: boolean;
  /** `session/list`. */
  list: boolean;
  /** Standard HTTP MCP servers advertised by the agent (`mcpCapabilities.http`). */
  mcpHttp: boolean;
}

function availableCommandsFromResponse(response: unknown): AgentCommand[] | undefined {
  if (!response || typeof response !== "object") return undefined;
  return mapAvailableCommands((response as { availableCommands?: unknown }).availableCommands);
}

function readAgentSessionCapabilities(
  response: InitializeResponse,
): AgentSessionCapabilities {
  const capabilities = response.agentCapabilities;
  const sessions = capabilities?.sessionCapabilities;
  return {
    // An advertised sub-capability is the presence signal: a guard proxy or an
    // older agent may support load only, and choosing an unadvertised method
    // fails the whole ensure.
    resume: sessions?.resume !== undefined,
    load: capabilities?.loadSession === true,
    list: sessions?.list !== undefined,
    mcpHttp: capabilities?.mcpCapabilities?.http === true,
  };
}

export class NativeAcpRuntime implements NativeAcpRuntimeContract {
  private readonly options: CreateNativeAcpRuntimeOptions;
  /**
   * Snapshot of the trusted child-only env. Taken once at construction so a
   * caller mutating its own map afterwards cannot change what any agent child
   * receives.
   */
  private readonly agentProcessEnv?: Record<string, string>;
  private readonly store: AcpSessionStore;
  private readonly registry: AgentCommandRegistry;
  private readonly clientFactory: AcpClientFactory;
  private readonly sessions = new Map<string, NativeSessionState>();
  /**
   * Per-session transcript write chain. `appendMessage` is a
   * read-modify-write, so two appends racing (the prompt's user turn and the
   * previous turn's agent turn, or two workers of one session) would drop one
   * of them. Serialized per session, best-effort: a history write never fails
   * a turn.
   */
  private readonly transcriptWrites = new Map<string, Promise<void>>();

  constructor(options: CreateNativeAcpRuntimeOptions) {
    this.options = options;
    this.agentProcessEnv = options.agentProcessEnv ? { ...options.agentProcessEnv } : undefined;
    this.store = options.sessionStore ?? new AcpSessionStore(options.stateDir);
    this.registry = options.agentRegistry ?? createAgentRegistry({
      ...(options.agentOverrides ? { overrides: options.agentOverrides } : {}),
    });
    this.clientFactory = options.clientFactory ?? createAcpClient;
  }

  async ensure(input: XacpxEnsureInput): Promise<XacpxRuntimeSessionHandle> {
    if (input.signal?.aborted) throw new Error("native ACP initialization aborted");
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
    let client: NativeAcpClient | undefined;
    let setupCommands: AgentCommand[] | undefined;
    const teamToolsScope: TeamToolsScope = { active: true, sessionKey: input.sessionKey, abort: new AbortController() };
    let rejectAbort: ((error: Error) => void) | undefined;
    const onAbort = (): void => rejectAbort?.(new Error("native ACP initialization aborted"));
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject;
      if (input.signal?.aborted) onAbort();
      else input.signal?.addEventListener("abort", onAbort, { once: true });
    });
    const work = (async (): Promise<XacpxRuntimeSessionHandle> => {
      const created = await this.createClient(
        launch.command,
        launch.args,
        cwd,
        input.sessionKey,
        (sessionId, configOptions) => {
          if (state?.handle.agentSessionId === sessionId && configOptions) state.configOptions = configOptions;
        },
        () => state?.onElicitation,
        () => state?.transcript,
        (commands) => { setupCommands = commands; },
      );
      client = created;
      if (input.signal?.aborted) {
        await created.close().catch(() => {});
        client = undefined;
        throw new Error("native ACP initialization aborted");
      }
      const initialize = await created.initialize();
      if (input.signal?.aborted) throw new Error("native ACP initialization aborted");
      const capabilities = readAgentSessionCapabilities(initialize);
      const teamToolsBinding = this.resolveTeamToolsBinding(input, capabilities);
      if (teamToolsBinding) {
        teamToolsScope.binding = teamToolsBinding;
        teamToolsScope.endpoint = await createTeamToolsHttpEndpoint({
          binding: teamToolsBinding,
          signal: teamToolsScope.abort.signal,
        });
        if (input.signal?.aborted) throw new Error("native ACP initialization aborted");
      }
      const mcpServers = this.buildMcpServers(teamToolsScope.endpoint);
      const pluginMeta = this.claudePluginMeta(input.agent, input.claudePlugins, input.driver);
      // An explicit resume id is only a request: the agent decides which session
      // method exists. Prefer resume (no replay), fall back to load (replays
      // history), and start a new session when neither is advertised.
      const attach = resumeSessionId === undefined
        ? undefined
        : capabilities.resume
          ? await created.resumeSession({ sessionId: resumeSessionId, cwd, mcpServers, ...pluginMeta })
          : capabilities.load
            ? await created.loadSession({ sessionId: resumeSessionId, cwd, mcpServers, ...pluginMeta })
            : undefined;
      const response = attach ?? await created.newSession({ cwd, mcpServers, ...pluginMeta });
      if (input.signal?.aborted) throw new Error("native ACP initialization aborted");
      const agentSessionId = (response as { sessionId?: string }).sessionId
        ?? (attach === undefined
          ? (() => { throw new Error("native ACP agent returned no sessionId for the new session"); })()
          : resumeSessionId!);
      const configOptions = response.configOptions ?? undefined;
      // A live available_commands_update received during setup is newer than
      // the setup response's initial list (which may be stale or empty).
      const initialCommands = setupCommands ?? availableCommandsFromResponse(response);
      state = {
        client: created,
        handle: {
          sessionKey: input.sessionKey,
          runtimeSessionName: input.sessionKey,
          acpxRecordId: input.sessionKey,
          agentSessionId,
        },
        agent: input.agent,
        ...(input.driver !== undefined ? { driver: input.driver } : {}),
        ...(input.claudePlugins !== undefined ? { claudePlugins: input.claudePlugins } : {}),
        agentCommand: launch.argv,
        cwd,
        configOptions,
        ...(initialCommands !== undefined ? { availableCommands: initialCommands } : {}),
        closed: false,
        capabilities,
        teamToolsScope,
      };
      this.sessions.set(input.sessionKey, state);
      const requestedModel = input.sessionOptions?.model ?? (canReuseStored ? stored?.model : undefined);
      if (requestedModel) {
        await this.applyModel(state, requestedModel, false);
      }
      await this.save(state);
      if (input.signal?.aborted) throw new Error("native ACP initialization aborted");
      return state.handle;
    })();
    try {
      return await Promise.race([work, aborted]);
    } catch (error) {
      await closeTeamToolsScope(teamToolsScope);
      this.sessions.delete(input.sessionKey);
      await client?.close().catch(() => {});
      throw error;
    } finally {
      input.signal?.removeEventListener("abort", onAbort);
    }
  }

  async syncTeamTools(handle: XacpxRuntimeSessionHandle): Promise<void> {
    const state = this.requireSession(handle);
    const desired = this.resolveTeamToolsBinding(
      { sessionKey: handle.sessionKey, agent: state.agent } as XacpxEnsureInput,
      state.capabilities,
    );
    const currentScope = state.teamToolsScope;
    const hasCurrent = currentScope?.endpoint !== undefined;
    if (!hasCurrent && !desired) return;
    if (hasCurrent && !desired) {
      const input = { sessionKey: handle.sessionKey, agent: state.agent };
      if (this.options.teamToolsHost?.sessionBindingRetained?.(input) === true) return;
    }
    if (hasCurrent && desired) {
      const authorized = await currentScope?.binding?.authorize();
      if (authorized?.ok && currentScope?.binding?.bindingId === desired.bindingId) return;
    }
    try {
      await this.reconfigureTeamTools(state);
    } catch {
      // A failed team-server switch must not fail ordinary chat. The previous
      // warm client (and its ACP history) is still open because the new client
      // is only adopted after a successful attach; the host refuses any stale
      // tool writes while the desired binding is unavailable.
    }
  }

  /** Resume the same ACP session with the desired MCP server set, never starting a new session. */
  private async reconfigureTeamTools(state: NativeSessionState): Promise<void> {
    const sessionId = state.handle.agentSessionId;
    if (!sessionId) throw new Error("cannot update team tool access: ACP session id missing");
    if (!state.capabilities.resume && !state.capabilities.load) {
      throw new Error("cannot update team tool access: ACP agent does not support session/resume or session/load");
    }
    const [command, ...args] = state.agentCommand;
    const scope: TeamToolsScope = { active: true, sessionKey: state.handle.sessionKey, abort: new AbortController() };
    let next: NativeSessionState | undefined;
    let client: NativeAcpClient | undefined;
    let setupCommands: AgentCommand[] | undefined;
    try {
      const created = await this.createClient(
        command!,
        args,
        state.cwd,
        state.handle.sessionKey,
        (sid, configOptions) => {
          if (next?.handle.agentSessionId === sid && configOptions) next.configOptions = configOptions;
        },
        () => next?.onElicitation,
        () => next?.transcript,
        (commands) => { setupCommands = commands; },
      );
      client = created;
      const initialized = await created.initialize();
      const capabilities = readAgentSessionCapabilities(initialized);
      if (!capabilities.resume && !capabilities.load) {
        throw new Error("cannot update team tool access: ACP agent does not support session/resume or session/load");
      }
      const binding = this.resolveTeamToolsBinding(
        { sessionKey: state.handle.sessionKey, agent: state.agent } as XacpxEnsureInput,
        capabilities,
      );
      if (binding) {
        scope.binding = binding;
        scope.endpoint = await createTeamToolsHttpEndpoint({
          binding,
          signal: scope.abort.signal,
        });
      }
      const mcpServers = this.buildMcpServers(scope.endpoint);
      const pluginMeta = this.claudePluginMeta(state.agent, state.claudePlugins, state.driver);
      const attach = capabilities.resume
        ? await created.resumeSession({ sessionId, cwd: state.cwd, mcpServers, ...pluginMeta })
        : await created.loadSession({ sessionId, cwd: state.cwd, mcpServers, ...pluginMeta });
      const agentSessionId = (attach as { sessionId?: string }).sessionId ?? sessionId;
      const refreshedCommands = setupCommands ?? availableCommandsFromResponse(attach);
      next = {
        client: created,
        handle: { ...state.handle, agentSessionId },
        agent: state.agent,
        ...(state.driver !== undefined ? { driver: state.driver } : {}),
        ...(state.claudePlugins !== undefined ? { claudePlugins: state.claudePlugins } : {}),
        agentCommand: state.agentCommand,
        cwd: state.cwd,
        configOptions: (attach as { configOptions?: SessionConfigOption[] }).configOptions ?? state.configOptions,
        ...(refreshedCommands !== undefined
          ? { availableCommands: refreshedCommands }
          : state.availableCommands !== undefined ? { availableCommands: state.availableCommands } : {}),
        closed: false,
        capabilities,
        teamToolsScope: scope,
        ...(state.model ? { model: state.model } : {}),
        ...(state.modeId ? { modeId: state.modeId } : {}),
      };
      if (state.modeId) await created.setMode({ sessionId: agentSessionId, modeId: state.modeId }).catch(() => {});
      if (state.model) await this.applyModel(next, state.model, false).catch(() => {});
      await this.save(next);
      // The replacement is fully attached on the same ACP session id and saved;
      // only now retire the previous warm client. If anything above failed, the
      // old client and its history remain untouched and usable for normal chat.
      if (state.teamToolsScope) await closeTeamToolsScope(state.teamToolsScope);
      await state.client.close().catch(() => {});
      this.sessions.set(state.handle.sessionKey, next);
    } catch (error) {
      await closeTeamToolsScope(scope);
      await client?.close().catch(() => {});
      throw error;
    }
  }

  startTurn({ handle, text, attachments, signal, _meta, onElicitation }: NativeAcpStartTurnInput): NativeAcpTurnHandle {
    const state = this.requireSession(handle);
    const requestId = `xacpx-${Date.now()}-${randomUUID()}`;
    const prompt: ContentBlock[] = [{ type: "text", text }];
    for (const attachment of attachments ?? []) {
      const mediaType = attachment.mediaType.split("/", 1)[0];
      if (mediaType === "image" || mediaType === "audio") {
        prompt.push({ type: mediaType, mimeType: attachment.mediaType, data: attachment.data });
      }
    }
    // The transcript is persisted so native history is readable from the same
    // xacpx-owned store the session itself lives in: the user's prompt first,
    // then the agent turn (text / reasoning / merged tool parts) when it
    // settles. Best-effort: history writes never fail a turn.
    this.appendTranscript(state.handle.sessionKey, { role: "user", parts: [{ type: "text", text: stripAgentHandoff(text) }] });
    // Observation happens on the session-update hook, not on the consumer's
    // event iterator: the transcript must be complete even if the caller stops
    // draining early. The turn only settles once the stream itself is closed
    // (`turn.done`), because the prompt response can be dispatched ahead of the
    // turn's last notifications.
    const transcript = new TurnTranscript();
    state.onElicitation = onElicitation;
    state.transcript = transcript;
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
      // The turn settles only after its transcript is durable, so a tail/history
      // read that starts right after the reply can never miss the agent turn.
      result: (async () => {
        try {
          const mapped = await mapResult(turn.result);
          await turn.done;
          return mapped;
        } finally {
          signal?.removeEventListener("abort", onAbort);
          if (state.onElicitation === onElicitation) state.onElicitation = undefined;
          if (state.transcript === transcript) state.transcript = undefined;
          const parts = transcript.parts();
          if (parts.length > 0) {
            await this.appendTranscript(state.handle.sessionKey, { role: "agent", parts });
          }
        }
      })(),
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
      ...(state.availableCommands !== undefined ? { availableCommands: state.availableCommands } : {}),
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
    if (state.teamToolsScope) await closeTeamToolsScope(state.teamToolsScope);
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
    // Capability, not hope: an agent that never advertised `session/list` gets
    // no request, and the caller keeps its own fallback.
    if (!state.capabilities.list) {
      throw new Error(`agent "${state.agent}" does not implement ACP session/list`);
    }
    return await state.client.listSessions({ cwd: state.cwd, ...params });
  }

  /**
   * Only a host-recognized Lead binding, an unrestricted permission mode, and
   * an agent that explicitly advertises standard HTTP MCP get the extra tools.
   * Everything else — including unknown capability — stays untouched.
   */
  private resolveTeamToolsBinding(
    input: XacpxEnsureInput,
    capabilities: AgentSessionCapabilities,
  ): TeamToolsSessionBinding | undefined {
    if (!this.options.teamToolsHost) return undefined;
    if (this.options.permissionMode !== "approve-all") return undefined;
    if (!capabilities.mcpHttp) return undefined;
    const binding = this.options.teamToolsHost.resolveSessionBinding({
      sessionKey: input.sessionKey,
      agent: input.agent,
    });
    if (!binding || typeof binding.bindingId !== "string" || binding.bindingId.length === 0) return undefined;
    return binding;
  }

  /**
   * CP-001 §1: `_meta.claudeCode.options.plugins` reaches the SDK `query()`
   * unfiltered on session/new|load|resume (all three share `createSession`).
   * Only the `claude` driver accepts it, and only with a non-empty list;
   * anything else attaches no `_meta` key so existing requests stay
   * byte-identical.
   */
  private claudePluginMeta(agent: string, override?: readonly ClaudeLocalPluginRef[], driver?: string): { _meta?: Record<string, unknown> } {
    // P1-1: managed aliases (`xacpx-managed-claude-<hash>`) are NOT the
    // literal agent name — judge by driver when present, agent otherwise.
    const isClaude = driver !== undefined ? driver === "claude" : agent === "claude";
    const plugins = override ?? this.options.claudePlugins;
    if (!isClaude || !plugins || plugins.length === 0) return {};
    return {
      _meta: {
        claudeCode: {
          options: {
            plugins: plugins.map((plugin) => ({ type: plugin.type, path: plugin.path })),
          },
        },
      },
    };
  }

  private buildMcpServers(endpoint: TeamToolsHttpEndpoint | undefined): NewSessionRequest["mcpServers"] {
    const base = this.options.mcpServers ?? [];
    if (!endpoint) return base;
    return [
      ...base,
      { type: "http", name: "team", url: endpoint.url, headers: endpoint.headers },
    ];
  }

  private createClient(
    command: string,
    args: string[],
    cwd: string,
    sessionKey: string,
    onSessionUpdate: (sessionId: string, configOptions: SessionConfigOption[]) => void,
    currentElicitationHandler: () => XacpxElicitationHandler | undefined,
    currentTranscript: () => TurnTranscript | undefined,
    onLiveCommands?: (commands: AgentCommand[]) => void,
  ): Promise<NativeAcpClient> {
    return Promise.resolve(this.clientFactory({
      command,
      args,
      cwd,
      // Agent-root observers classify by scope: a Runtime session must be
      // admissible as `runtime-session`, never as an anonymous client.
      processLaunchScope: { kind: "runtime-session", sessionKey },
      ...(this.agentProcessEnv ? { agentProcessEnv: this.agentProcessEnv } : {}),
      ...(this.options.agentProcessEnvAllow !== undefined ? { agentProcessEnvAllow: this.options.agentProcessEnvAllow } : {}),
      ...(this.options.agentProcessEnvBlock !== undefined ? { agentProcessEnvBlock: this.options.agentProcessEnvBlock } : {}),
      ...(this.options.processLifecycle ? { processLifecycle: this.options.processLifecycle } : {}),
      ...(this.options.elicitationModes ? { elicitationModes: [...this.options.elicitationModes] } : {}),
      onPermissionRequest: this.options.onPermissionRequest ?? permissionHandler(this.options.permissionMode ?? "approve-all"),
      // One client serves exactly one session, so the turn's handler is the
      // session's current handler: no request-to-turn routing needed here.
      onElicitation: async (params: XacpxElicitationRequest, context) => {
        const handler = currentElicitationHandler();
        if (!handler) return { action: "cancel" } as XacpxElicitationResponse;
        const response = await handler(params, {
          requestId: context.requestId ?? null,
          signal: context.signal,
        } satisfies XacpxElicitationContext);
        return response;
      },
      onSessionUpdate: (event, notification) => {
        if (notification.update.sessionUpdate === "config_option_update") {
          onSessionUpdate(notification.sessionId, notification.update.configOptions);
        }
        if (event.type === "status" && "availableCommands" in event && Array.isArray(event.availableCommands)) {
          const commands = event.availableCommands as AgentCommand[];
          const live = this.sessions.get(sessionKey);
          if (live) live.availableCommands = commands;
          onLiveCommands?.(commands);
        }
        currentTranscript()?.observe(event as NativeAcpRuntimeEvent);
        return this.options.onSessionUpdate?.(event, notification);
      },
    }));
  }

  private appendTranscript(sessionKey: string, message: AcpSessionMessage): Promise<void> {
    const prior = this.transcriptWrites.get(sessionKey) ?? Promise.resolve();
    const next = prior
      .then(() => this.store.appendMessage(sessionKey, message))
      .then(() => undefined, () => undefined);
    this.transcriptWrites.set(sessionKey, next);
    return next;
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

/**
 * Ordered transcript of one agent turn, persisted into the ACP session store so
 * native history (attach seed, tail, Web fold/unfold) can be read back without
 * a third-party record format. Tool parts are mutable in place: a tool call
 * arrives as pending and only its terminal frame carries output.
 */
class TurnTranscript {
  private readonly partsOut: AcpSessionMessagePart[] = [];
  private readonly tools = new Map<string, AcpSessionMessagePart>();

  observe(event: NativeAcpRuntimeEvent): void {
    if (event.type === "text_delta") {
      if (!event.text) return;
      const type = event.stream === "thought" ? "reasoning" : "text";
      const tail = this.partsOut[this.partsOut.length - 1];
      if (tail && tail.type === type && typeof tail.text === "string") {
        tail.text += event.text;
      } else {
        this.partsOut.push({ type, text: event.text });
      }
      return;
    }
    if (event.type !== "tool_call") return;
    const toolCallId = event.toolCallId ?? `tool-${this.tools.size + 1}`;
    let part = this.tools.get(toolCallId);
    if (!part) {
      // Flat part, matching what every store reader (native history, the remote
      // execution host) and writer uses: tool fields live on the part itself.
      part = { type: "tool", toolCallId };
      this.tools.set(toolCallId, part);
      this.partsOut.push(part);
    }
    if (event.title) part.toolName = event.title;
    if (event.kind) part.kind = event.kind;
    if (event.status) part.status = event.status;
    if (event.rawInput !== undefined) part.rawInput = event.rawInput;
    if (event.rawOutput !== undefined) part.rawOutput = event.rawOutput;
    if (event.content !== undefined) part.content = event.content;
    if (event.locations !== undefined) part.locations = event.locations;
    const machineToolName = machineToolNameOf({
      rawInput: event.rawInput,
      rawOutput: event.rawOutput,
      _meta: event._meta,
    });
    if (machineToolName) part.machineToolName = machineToolName;
  }

  parts(): AcpSessionMessagePart[] {
    return [...this.partsOut];
  }
}

const PLAN_STATUSES = new Set(["pending", "in_progress", "completed"]);
const PLAN_PRIORITIES = new Set(["high", "medium", "low"]);

/**
 * Normalize an agent plan list defensively. Returns undefined when the agent
 * sent no list at all, so "absent" stays distinguishable from "explicitly
 * empty" (the agent cleared its plan).
 */
function normalizePlanEntries(value: unknown): XacpxPlanEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0) return [];
  const entries: XacpxPlanEntry[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const content = typeof record.content === "string" ? record.content.trim() : "";
    const status = typeof record.status === "string" ? record.status.trim() : "";
    if (!content || !PLAN_STATUSES.has(status)) continue;
    const priority = typeof record.priority === "string" ? record.priority.trim() : "";
    entries.push({
      content,
      status: status as XacpxPlanEntry["status"],
      ...(PLAN_PRIORITIES.has(priority) ? { priority: priority as XacpxPlanEntry["priority"] } : {}),
    });
  }
  return entries.length > 0 ? entries : undefined;
}

export async function* mapEvents(events: AsyncIterable<AcpRuntimeEvent>): AsyncIterable<NativeAcpRuntimeEvent> {
  const toolCalls = new Map<string, RuntimeToolCallSnapshot>();
  const textBoundary = createTranscriptTextBoundaryState();
  for await (const event of events) {
    if (event.type === "text_delta") {
      // Only the allowlisted text metadata crosses into the Runtime; anything
      // else (`_meta` extras, driver-private keys) stays inside the ACP layer.
      const meta = normalizeTextMeta(event.meta);
      if (event.stream === "thought") {
        markTranscriptActivity(textBoundary);
        yield {
          type: "text_delta",
          text: event.text,
          stream: "thought",
          ...(event.tag ? { tag: event.tag } : {}),
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(meta ? { meta } : {}),
        };
      } else {
        yield {
          type: "text_delta",
          text: normalizeTranscriptTextChunk(textBoundary, { text: event.text, messageId: event.messageId }),
          ...(event.stream ? { stream: event.stream } : {}),
          ...(event.tag ? { tag: event.tag } : {}),
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(meta ? { meta } : {}),
        };
      }
    } else if (event.type === "status") {
      // Structured plan entries ride on status events. Absent stays absent
      // (text-only plan), an explicit empty list clears a displayed plan, and
      // malformed entries are skipped rather than fabricated — a wholly
      // unusable list is absence, never a clearing replacement.
      const { entries: rawEntries, ...rest } = event as typeof event & { entries?: unknown };
      const entries = normalizePlanEntries(rawEntries);
      yield (entries !== undefined ? { ...rest, entries } : rest) as NativeAcpRuntimeEvent;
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
        // Name the knob the operator can turn: the transport's own wording
        // ("incoming data exceeds the configured N byte limit") is accurate but
        // not actionable on its own.
        message: error instanceof Error && error.name === "MessageTooLargeError"
          ? `ACP message exceeded ACPX_MAX_ACP_MESSAGE_BYTES (${String(details?.maxMessageBytes ?? "unknown")} bytes). The limit is read at runtime startup — raise it and restart the runtime.`
          : error instanceof Error ? error.message : String(error),
        ...(typeof details?.code === "string" ? { code: details.code } : {}),
        ...(typeof details?.detailCode === "string" ? { detailCode: details.detailCode } : {}),
        ...(typeof details?.retryable === "boolean" ? { retryable: details.retryable } : {}),
      },
    };
  }
}
