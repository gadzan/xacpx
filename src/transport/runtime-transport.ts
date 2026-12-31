import type {
  AgentSessionListQuery,
  AgentSessionListResult,
  EnsureSessionProgress,
  EnsureSessionProgressStage,
  PermissionPolicy,
  PromptOptions,
  ReplyQuotaContext,
  ResolvedSession,
  SessionMessageInput,
  SessionMessageReceipt,
  AgentCapabilityProbeRequest,
  AgentCapabilityProbeResult,
  SessionTransport,
  SessionEffortState,
  SessionModelState,
} from "./types";
import {
  buildOverflowSummary,
  createQuotaGatedReplySink,
  createVerbatimReplySink,
} from "./quota-gated-reply-sink";
import { createSerializedCallbackQueue } from "./serialized-callback-queue";
import { resolveToolEventMode } from "./tool-event-mode.js";
import { explainSessionSpawnFailure } from "./session-spawn-failure";
import type { RuntimeEngineContract, EnginePromptStreamEvent, EngineSessionInput } from "../bridge/engine";
import type { RuntimeEngine } from "../bridge/engine/runtime-engine";
import {
  defaultClaudePluginsResolver,
  isReadOnlyClaudeResolution,
  type ClaudePluginsResolver,
} from "../threads/plugin/claude-plugins-wiring";
import type { Context } from "../kernel/context";
import type { PermissionMode } from "../config/types";

export interface RuntimeEngineCapabilities {
  runtimeAvailable: boolean;
  runtimeImportOk: boolean;
  contractProbeOk: boolean;
  reason?: string;
}

/**
 * SessionTransport backed by the in-process RuntimeEngine.
 *
 * The daemon no longer spawns a bridge host or a per-session worker. The only
 * child process below this boundary is the ACP agent itself.
 */
export interface RuntimeTransportOptions {
  /** CP-014 seam: resolves Claude plugins when the session carries none (B-side/direct). */
  resolveClaudePlugins?: ClaudePluginsResolver;
  /** Persistent plugin state root forwarded to the default resolver. */
  claudePluginStateRoot?: string;
  /** CP-014 R2 P2-2: xacpx home for the default resolver (B-side/direct). */
  coreHome?: string;
  /** CP-014 R2 P2-2: kernel ctx so a disabled plugin-claude-plugins domain stops injection. */
  ctx?: Context;
}

export class RuntimeTransport implements SessionTransport {
  private readonly resolveClaudePluginsImpl?: ClaudePluginsResolver;
  private readonly transportOptions?: RuntimeTransportOptions;

  constructor(
    private readonly engine: RuntimeEngine | RuntimeEngineContract,
    options: RuntimeTransportOptions = {},
  ) {
    this.transportOptions = options;
    this.resolveClaudePluginsImpl = options.resolveClaudePlugins;
  }

  async ensureSession(session: ResolvedSession, onProgress?: (progress: EnsureSessionProgress) => void): Promise<void> {
    try {
      await this.engine.ensureSession(await this.withClaudePlugins(this.toInput(session), session), onProgress
        ? (progress) => {
            if (typeof progress === "string") {
              onProgress(progress as EnsureSessionProgressStage);
            } else {
              onProgress(progress);
            }
          }
        : undefined);
    } catch (error) {
      throw explainSessionSpawnFailure(session, error);
    }
  }

  async tailSessionHistory(session: ResolvedSession, lines: number): Promise<{ text: string }> {
    return await this.engine.tailSessionHistory({ ...this.toInput(session), lines });
  }

  async listAgentSessions(query: AgentSessionListQuery): Promise<AgentSessionListResult | undefined> {
    return await this.engine.listAgentSessions({ ...query });
  }

  async resumeAgentSession(session: ResolvedSession, agentSessionId: string): Promise<void> {
    try {
      await this.engine.resumeAgentSession({ ...(await this.withClaudePlugins(this.toInput(session), session)), agentSessionId });
    } catch (error) {
      throw explainSessionSpawnFailure(session, error);
    }
  }

  async prompt(
    session: ResolvedSession,
    text: string,
    reply?: (text: string) => Promise<void>,
    replyContext?: ReplyQuotaContext,
    options?: PromptOptions,
  ): Promise<{ text: string }> {
    const streamMode = (session.effectiveReplyMode ?? session.replyMode) === "stream";
    const sink = reply
      ? streamMode
        ? createVerbatimReplySink(reply)
        : createQuotaGatedReplySink({
            reply,
            ...(replyContext ? { replyContext } : {}),
          })
      : null;
    const transcriptEvents = createSerializedCallbackQueue();
    let streamedText = "";
    let planError: unknown;
    let planChain = Promise.resolve();
    let usageError: unknown;
    let usageChain = Promise.resolve();
    let commandsError: unknown;
    let commandsChain = Promise.resolve();
    let toolEventMode = resolveToolEventMode(options);
    if ((toolEventMode === "structured" || toolEventMode === "both") && !options?.onToolEvent) {
      toolEventMode = "text";
    }
    const pluginInput = await this.withClaudePlugins(this.toInput(session), session);
    const result = await this.engine.prompt({
      ...pluginInput,
      sessionKey: session.alias,
      text,
      ...(options?.media ? { media: options.media } : {}),
      ...(options?.interactionId ? { interactionId: options.interactionId } : {}),
      toolEventMode,
      ...(toolEventMode === "structured" || toolEventMode === "both" ? { toolEvents: true } : {}),
    }, (event: EnginePromptStreamEvent) => {
      if (event.type === "prompt.segment") {
        const onSegment = options?.onSegment;
        const segmentText = event.text;
        if (streamMode && sink) streamedText += segmentText;
        transcriptEvents.enqueue(async () => {
          const segmentResult = onSegment?.(segmentText);
          sink?.feedSegment(segmentText);
          await segmentResult;
        });
        return;
      }
      if (event.type === "prompt.tool_event") {
        const onToolEvent = options?.onToolEvent;
        if (onToolEvent) {
          const toolEvent = event.event;
          transcriptEvents.enqueue(() => onToolEvent(toolEvent));
        }
        return;
      }
      if (event.type === "prompt.thought") {
        const onThought = options?.onThought;
        if (onThought) {
          const thoughtText = event.text;
          transcriptEvents.enqueue(() => onThought(thoughtText));
        }
        return;
      }
      if (event.type === "prompt.plan") {
        const onPlan = options?.onPlan;
        if (onPlan) {
          const entries = event.entries;
          planChain = planChain
            .then(() => onPlan(entries))
            .catch((error) => {
              planError ??= error;
            });
        }
        return;
      }
      if (event.type === "prompt.usage") {
        const onUsage = options?.onUsage;
        if (onUsage) {
          const usage = { used: event.used, size: event.size, ...(event.cost ? { cost: event.cost } : {}), ...(event.breakdown ? { breakdown: event.breakdown } : {}) };
          usageChain = usageChain
            .then(() => onUsage(usage))
            .catch((error) => {
              usageError ??= error;
            });
        }
        return;
      }
      if (event.type === "prompt.commands") {
        const onCommands = options?.onCommands;
        if (onCommands) {
          const commands = event.commands;
          commandsChain = commandsChain
            .then(() => onCommands(commands))
            .catch((error) => {
              commandsError ??= error;
            });
        }
      }
    });
    await transcriptEvents.drain();
    await planChain;
    await usageChain;
    await commandsChain;
    if (sink) {
      const { overflowCount } = sink.finalize();
      await sink.drain({ timeoutMs: 30_000 });
      const deferred = sink.getPendingError();
      if (deferred) throw deferred;
      const summary = buildOverflowSummary(overflowCount);
      const transcriptError = transcriptEvents.getError();
      if (transcriptError) throw transcriptError;
      if (planError) throw planError;
      if (usageError) throw usageError;
      if (commandsError) throw commandsError;
      if (streamMode) {
        return { text: result.text.startsWith(streamedText) ? result.text.slice(streamedText.length) : "" };
      }
      return { text: summary ? `${summary}\n\n${result.text}` : "" };
    }
    const transcriptError = transcriptEvents.getError();
    if (transcriptError) throw transcriptError;
    if (planError) throw planError;
    if (usageError) throw usageError;
    if (commandsError) throw commandsError;
    return result;
  }

  async injectMessage(session: ResolvedSession, input: SessionMessageInput): Promise<SessionMessageReceipt> {
    return await this.engine.injectMessage({
      ...this.toInput(session),
      sessionKey: session.alias,
      text: input.text,
      messageId: input.messageId,
      mode: input.mode,
    });
  }

  async setMode(session: ResolvedSession, modeId: string): Promise<void> {
    await this.engine.setMode({ ...(await this.withClaudePlugins(this.toInput(session), session)), modeId });
  }

  async setModel(session: ResolvedSession, modelId: string): Promise<void> {
    await this.engine.setModel({ ...(await this.withClaudePlugins(this.toInput({ ...session, model: modelId }), session)), modelId });
  }

  async prepareSessionCommands(session: ResolvedSession): Promise<import("./types").AgentCommand[] | undefined> {
    return await this.engine.prepareSessionCommands?.(await this.withClaudePlugins(this.toInput(session), session));
  }

  async getSessionModel(session: ResolvedSession, options?: { refresh?: boolean }): Promise<SessionModelState> {
    return await this.engine.getSessionModel({
      ...(await this.withClaudePlugins(this.toInput(session), session)),
      ...(options?.refresh ? { refresh: true } : {}),
    });
  }

  async probeAgentCapabilities(input: AgentCapabilityProbeRequest): Promise<AgentCapabilityProbeResult> {
    return await this.engine.probeAgentCapabilities({
      agent: input.agent,
      cwd: input.cwd,
      ...(input.driver ? { driver: input.driver } : {}),
      ...(input.settingsPolicy ? { settingsPolicy: input.settingsPolicy } : {}),
      ...(input.agentCommand ? { agentCommand: input.agentCommand } : {}),
      ...(input.acpxAgent ? { acpxAgent: input.acpxAgent } : {}),
      ...(input.rawCommand ? { rawCommand: input.rawCommand } : {}),
      ...(input.agentArgv ? { agentArgv: [...input.agentArgv] } : {}),
      ...(input.agentProcessEnv ? { agentProcessEnv: { ...input.agentProcessEnv } } : {}),
      ...(input.refresh !== undefined ? { refresh: input.refresh } : {}),
    });
  }

  async setSessionEffort(session: ResolvedSession, effort: string): Promise<void> {
    await this.engine.setSessionEffort({ ...(await this.withClaudePlugins(this.toInput(session), session)), effort });
  }

  async getSessionEffort(session: ResolvedSession): Promise<SessionEffortState> {
    return await this.engine.getSessionEffort(await this.withClaudePlugins(this.toInput(session), session));
  }

  async cancel(session: ResolvedSession): Promise<{ cancelled: boolean; message: string }> {
    return await this.engine.cancel(this.toInput(session));
  }

  async removeSession(session: ResolvedSession): Promise<void> {
    await this.engine.removeSession(this.toInput(session));
  }

  async deleteSession(session: ResolvedSession): Promise<void> {
    await this.engine.deleteSession(this.toInput(session));
  }

  async releaseLogicalSession(session: ResolvedSession): Promise<void> {
    await this.engine.releaseLogicalSession?.(this.toInput(session));
  }

  async freeWarmProcess(session: ResolvedSession): Promise<void> {
    await this.engine.freeWarmProcess(this.toInput(session));
  }

  async isSessionWarm(session: ResolvedSession): Promise<boolean> {
    return (await this.engine.isSessionWarm(this.toInput(session))).warm === true;
  }

  async getAgentSessionId(session: ResolvedSession): Promise<string | undefined> {
    return (await this.engine.getAgentSessionId(await this.withClaudePlugins(this.toInput(session), session))).agentSessionId;
  }

  async hasSession(session: ResolvedSession): Promise<boolean> {
    return (await this.engine.hasSession(this.toInput(session))).exists;
  }

  async updatePermissionPolicy(policy: PermissionPolicy): Promise<void> {
    await this.engine.updatePermissionPolicy(policy);
  }

  async primeRuntimeQueues(sessions: ResolvedSession[]): Promise<void> {
    const engine = this.engine as RuntimeEngine;
    if (typeof engine.primeQueuesFromCatalog === "function") {
      await engine.primeQueuesFromCatalog(sessions.map((session) => this.toInput(session)));
    }
  }

  async getEngineCapabilities(): Promise<RuntimeEngineCapabilities> {
    return { runtimeAvailable: true, runtimeImportOk: true, contractProbeOk: true };
  }

  async dispose(): Promise<void> {
    await this.engine.shutdown();
  }

  private toInput(session: ResolvedSession): EngineSessionInput {
    const transportEngine = session.transportEngine ?? "cli";
    return {
      agent: session.agent,
      driver: session.driver,
      settingsPolicy: session.settingsPolicy,
      agentCommand: session.agentCommand,
      acpxAgent: session.acpxAgent,
      rawCommand: session.rawCommand,
      agentArgv: session.agentArgv,
      cwd: session.cwd,
      name: session.transportSession,
      mcpCoordinatorSession: session.mcpCoordinatorSession,
      mcpSourceHandle: session.mcpSourceHandle,
      logicalSessionId: session.logicalSessionId,
      transportEngine,
      ...(session.executionInstanceId ? { executionInstanceId: session.executionInstanceId } : {}),
      ...(session.model?.trim() ? { model: session.model.trim() } : {}),
      ...(session.effort?.trim() ? { effort: session.effort.trim() } : {}),
      ...(session.claudePlugins && session.claudePlugins.length > 0
        ? {
            claudePlugins: session.claudePlugins,
            ...(session.claudePluginsFingerprint ? { claudePluginsFingerprint: session.claudePluginsFingerprint } : {}),
            ...(session.claudePluginStateRoot ? { claudePluginStateRoot: session.claudePluginStateRoot } : {}),
          }
        : {}),
      ...(session.executionPolicy ? { executionPolicy: session.executionPolicy } : {}),
    };
  }

  /**
   * CP-014: resolve (once per call) and merge Claude plugins into the
   * engine input when the session carries none. Sync entry points keep
   * the pre-existing fields; resolution is best-effort and fail-closed
   * for read-only/non-Claude/non-local execution.
   */
  private async withClaudePlugins(input: EngineSessionInput, session: ResolvedSession): Promise<EngineSessionInput> {
    if (input.claudePlugins && input.claudePlugins.length > 0) return input;
    // CP-014 R2 P3: judge by the effective driver only (driver ?? agent);
    // a codex driver with a claude agent label never reaches the resolver.
    const driver = session.driver ?? session.agent;
    if (driver !== "claude") return input;
    if (session.executionInstanceId) return input;
    // CP-014 R2 P2-1: engine default permission mode, same verdict as
    // RuntimeEngine.effectiveClaudePlugins.
    const engineDefault = (this.engine as { currentPermissionMode?: () => PermissionMode }).currentPermissionMode?.();
    const readOnly = isReadOnlyClaudeResolution({
      permissionMode: session.permissionMode ?? engineDefault,
      threadPermissionMode: session.threadPermissionMode,
      ...(session.executionPolicy ? { executionPolicy: session.executionPolicy } : {}),
    });
    if (readOnly) return input;
    const resolver = this.resolveClaudePluginsImpl ?? defaultClaudePluginsResolver;
    const resolved = await resolver({
      driver,
      agent: session.agent,
      readOnly,
      remoteExecution: Boolean(session.executionInstanceId),
      ...(this.transportOptions?.coreHome ? { coreHome: this.transportOptions.coreHome } : {}),
      ...(this.transportOptions?.claudePluginStateRoot ? { claudePluginStateRoot: this.transportOptions.claudePluginStateRoot } : {}),
      ...(this.transportOptions?.ctx ? { ctx: this.transportOptions.ctx } : {}),
    });
    if (!resolved.claudePlugins || resolved.claudePlugins.length === 0) return input;
    return {
      ...input,
      claudePlugins: resolved.claudePlugins,
      ...(resolved.claudePluginsFingerprint ? { claudePluginsFingerprint: resolved.claudePluginsFingerprint } : {}),
      ...(resolved.claudePluginStateRoot ? { claudePluginStateRoot: resolved.claudePluginStateRoot } : {}),
    };
  }
}
