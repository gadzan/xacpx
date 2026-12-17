import type { RemoteModelCatalogResult } from "@ganglion/xacpx-relay-protocol";

import type { PlanEntry, ToolUseEvent, ToolUseKind, ToolUseStatus } from "../channels/types";
import type { NativeHistoryMessage } from "../transport/native-session-history";
import type {
  AgentCapabilityProbeRequest,
  AgentCapabilityProbeResult,
  AgentCommand,
  EnsureSessionProgress,
  PromptOptions,
  ResolvedSession,
  SessionEffortState,
  SessionModelState,
  SessionTransport,
} from "../transport/types";
import { RemoteSessionClient } from "./remote-session-client";

export interface RemoteSessionTransportAdapterOptions {
  client: RemoteSessionClient;
  targetInstanceId: string | ((session: ResolvedSession) => string);
  /** Optional idle watchdog window. Streamed activity resets it; silence cancels the remote run and rejects. */
  promptTimeoutMs?: number;
  /** Default decision for remote permission/interaction calls. */
  onRemoteInteraction?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<unknown>;
  /** Reports lease ownership so the owner scheduler can bind reverse calls. */
  onRemoteLease?: (event: {
    state: "active" | "released";
    leaseId: string;
    targetInstanceId: string;
    sessionKey: string;
  }) => void;
}

interface TransportSession {
  leaseId: string;
  sessionId: string;
  targetInstanceId: string;
  agent: string;
  model?: string;
  effort?: string;
}

interface ActiveRunState {
  key: string;
  leaseId: string;
  runId: string;
  ownerCancelRequested: boolean;
  cancelPromise?: Promise<void>;
  cancelError?: Error;
  fail?: (error: Error) => void;
}

export interface RemoteSessionCapabilities {
  model: SessionModelState;
  effort: SessionEffortState;
}

function sessionKey(session: ResolvedSession): string {
  return session.transportSession || session.alias;
}

function toolKind(value: string | undefined): ToolUseKind {
  switch (value) {
    case "read": return "read";
    case "search": return "search";
    case "edit": return "edit";
    case "execute": return "execute";
    case "think": return "think";
    default: return "other";
  }
}

function toolStatus(value: string | undefined): ToolUseStatus {
  if (value === "completed" || value === "success") return "success";
  if (value === "failed" || value === "error") return "error";
  return "running";
}

/** Adapts the relay remote-session client to xacpx's SessionTransport contract. */
export class RemoteSessionTransportAdapter implements SessionTransport {
  private readonly sessions = new Map<string, TransportSession>();
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly startingRuns = new Map<string, { ownerCancelRequested: boolean }>();
  private readonly leaseRuns = new Map<string, string>();
  private readonly resumeAnchors = new Map<string, string>();

  constructor(private readonly options: RemoteSessionTransportAdapterOptions) {
    if (options.onRemoteInteraction) options.client.setInteractionHandler(options.onRemoteInteraction);
  }

  private target(session: ResolvedSession): string {
    return typeof this.options.targetInstanceId === "function"
      ? this.options.targetInstanceId(session)
      : this.options.targetInstanceId;
  }

  async ensureSession(
    session: ResolvedSession,
    onProgress?: (progress: EnsureSessionProgress) => void,
  ): Promise<void> {
    const key = sessionKey(session);
    if (this.sessions.has(key)) {
      const existing = this.sessions.get(key)!;
      if (this.options.client.hasLease(existing.leaseId)) {
        if (session.model !== undefined && session.model !== existing.model) {
          await this.options.client.setModel(existing.leaseId, session.model);
          existing.model = session.model;
        }
        if (session.effort !== undefined && session.effort !== existing.effort) {
          await this.options.client.setEffort(existing.leaseId, session.effort);
          existing.effort = session.effort;
        }
        this.options.onRemoteLease?.({
          state: "active",
          leaseId: existing.leaseId,
          targetInstanceId: existing.targetInstanceId,
          sessionKey: key,
        });
        return;
      }
      this.sessions.delete(key);
      this.activeRuns.delete(key);
      this.startingRuns.delete(key);
      this.leaseRuns.delete(existing.leaseId);
      this.resumeAnchors.delete(key);
    }
    onProgress?.("spawn");
    const opened = await this.options.client.openSession({
      targetInstanceId: this.target(session),
      agent: session.agent,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
      ...(this.resumeAnchors.get(key) ? { agentSessionId: this.resumeAnchors.get(key)! } : {}),
      workspaceCwd: session.cwd,
    });
    this.resumeAnchors.delete(key);
    const openedSession = {
      leaseId: opened.leaseId,
      sessionId: opened.sessionId,
      targetInstanceId: this.target(session),
      agent: session.agent,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
    };
    this.sessions.set(key, openedSession);
    this.options.onRemoteLease?.({
      state: "active",
      leaseId: openedSession.leaseId,
      targetInstanceId: openedSession.targetInstanceId,
      sessionKey: key,
    });
    onProgress?.("initializing");
    onProgress?.("ready");
  }

  async tailSessionHistory(session: ResolvedSession, lines: number): Promise<{ text: string }> {
    await this.ensureSession(session);
    const entry = this.require(session);
    const history = await this.options.client.readNativeHistory(entry.leaseId, lines);
    return { text: history.messages.map((message) => `${message.role}: ${message.text}`).join("\n") };
  }

  async prompt(
    session: ResolvedSession,
    text: string,
    reply?: (text: string) => Promise<void>,
    _replyContext?: unknown,
    options: PromptOptions = {},
  ): Promise<{ text: string }> {
    if (options.signal?.aborted) {
      throw new Error("REMOTE_TURN_CANCELLED: remote prompt cancelled before start");
    }
    await this.ensureSession(session);
    if (options.signal?.aborted) {
      throw new Error("REMOTE_TURN_CANCELLED: remote prompt cancelled before start");
    }
    const entry = this.require(session);
    const key = sessionKey(session);
    const starting = { ownerCancelRequested: false };
    this.startingRuns.set(key, starting);
    const onStartingAbort = (): void => { starting.ownerCancelRequested = true; };
    options.signal?.addEventListener("abort", onStartingAbort, { once: true });
    if (options.signal?.aborted) starting.ownerCancelRequested = true;
    let turn: Awaited<ReturnType<RemoteSessionClient["prompt"]>>;
    try {
      turn = await this.options.client.prompt(entry.leaseId, text, {
        ...(options.interactionId ? { interactionId: options.interactionId } : {}),
      });
    } finally {
      options.signal?.removeEventListener("abort", onStartingAbort);
      if (this.startingRuns.get(key) === starting) this.startingRuns.delete(key);
    }
    const failure = Promise.withResolvers<never>();
    failure.promise.catch(() => {});
    const runState: ActiveRunState = {
      key,
      leaseId: entry.leaseId,
      runId: turn.runId,
      ownerCancelRequested: starting.ownerCancelRequested,
      fail: (error) => failure.reject(error),
    };
    this.activeRuns.set(key, runState);
    this.leaseRuns.set(entry.leaseId, turn.runId);
    let output = "";
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectTimeout: ((error: Error) => void) | undefined;
    const idleTimeoutMs = this.options.promptTimeoutMs;
    const idleEnabled = idleTimeoutMs !== undefined && Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0;
    const timeoutPromise = idleEnabled
      ? new Promise<never>((_resolve, reject) => { rejectTimeout = reject; })
      : undefined;
    const armIdleTimer = (): void => {
      if (!idleEnabled) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        runState.ownerCancelRequested = true;
        void this.requestRunCancel(runState).catch(() => {});
        rejectTimeout?.(new Error(`remote prompt timed out after ${idleTimeoutMs}ms`));
      }, idleTimeoutMs);
      timer.unref?.();
    };
    const onAbort = (): void => {
      runState.ownerCancelRequested = true;
      void this.requestRunCancel(runState).catch(() => {});
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    const ownerCancelled = (): boolean => Boolean(options.signal?.aborted) || runState.ownerCancelRequested;
    const segment = options.onSegment ?? reply;
    const race = <T>(work: Promise<T>): Promise<T> => Promise.race([
      work,
      failure.promise,
      ...(timeoutPromise ? [timeoutPromise] : []),
    ]);
    try {
      armIdleTimer();
      if (ownerCancelled()) {
        await this.requestRunCancel(runState);
      }
      const iterator = turn.events[Symbol.asyncIterator]();
      for (;;) {
        const next = await race(iterator.next());
        if (next.done) break;
        armIdleTimer();
        const event = next.value;
        if (event.type === "text_delta") {
          if (event.stream === "thought") {
            await options.onThought?.(event.text);
          } else {
            output += event.text;
            await segment?.(event.text);
          }
          continue;
        }
        if (event.type === "tool_call") {
          const tool = event as typeof event & { machineToolName?: string };
          const toolEvent: ToolUseEvent = {
            toolCallId: event.toolCallId ?? `remote-${this.activeRuns.get(key)?.runId ?? turn.runId}`,
            toolName: event.title ?? event.text,
            ...(tool.machineToolName ? { machineToolName: tool.machineToolName } : {}),
            kind: toolKind(event.kind),
            status: toolStatus(event.status),
            ...(event.rawInput !== undefined ? { rawInput: event.rawInput } : {}),
            ...(event.rawOutput !== undefined ? { rawOutput: event.rawOutput } : {}),
            ...(event.content !== undefined ? { content: event.content } : {}),
            ...(event.locations !== undefined ? { locations: event.locations } : {}),
          };
          await options.onToolEvent?.(toolEvent);
          if (options.toolEventMode === "text" || options.toolEventMode === "both") {
            await segment?.(`[${toolEvent.toolName}] ${event.text}`);
          }
          continue;
        }
        if (event.type === "status") {
          if (event.tag === "plan" && event.entries) await options.onPlan?.(event.entries as PlanEntry[]);
          if (event.tag === "usage" && event.used !== undefined && event.size !== undefined) {
            await options.onUsage?.({
              used: event.used,
              size: event.size,
              ...(event.cost ? { cost: event.cost } : {}),
              ...(event.breakdown ? { breakdown: event.breakdown } : {}),
            });
          }
          if (event.tag === "commands" && event.availableCommands) {
            await options.onCommands?.(event.availableCommands as AgentCommand[]);
          }
        }
      }
      const result = await race(turn.result);
      if (ownerCancelled() && runState.cancelPromise) {
        try { await runState.cancelPromise; } catch (error) {
          throw runState.cancelError ?? error;
        }
      }
      if (timedOut) throw new Error(`remote prompt timed out after ${idleTimeoutMs}ms`);
      if (runState.cancelError) throw runState.cancelError;
      if (result.status === "failed") throw new Error(result.error.message);
      if (result.status === "cancelled" && !ownerCancelled()) {
        throw new Error("REMOTE_TURN_INCOMPLETE: remote turn ended without a completed result");
      }
      return { text: output };
    } catch (error) {
      if (timedOut) {
        if (runState.cancelPromise) await runState.cancelPromise.catch(() => {});
        if (runState.cancelError) {
          throw new Error(`remote prompt timed out after ${idleTimeoutMs}ms; ${runState.cancelError.message}`);
        }
        throw new Error(`remote prompt timed out after ${idleTimeoutMs}ms`);
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (this.activeRuns.get(key) === runState) this.activeRuns.delete(key);
    }
  }

  async setModel(session: ResolvedSession, modelId: string): Promise<void> {
    await this.ensureSession(session);
    const entry = this.require(session);
    await this.options.client.setModel(entry.leaseId, modelId);
    entry.model = modelId;
  }

  async getSessionModel(session: ResolvedSession, options?: { refresh?: boolean }): Promise<SessionModelState> {
    void options;
    await this.ensureSession(session);
    const entry = this.require(session);
    const catalog = await this.readModelCatalog(session);
    return { current: entry.model, available: catalog.models.map((model) => model.id) };
  }

  async setSessionEffort(session: ResolvedSession, effort: string): Promise<void> {
    await this.ensureSession(session);
    const entry = this.require(session);
    await this.options.client.setEffort(entry.leaseId, effort);
    entry.effort = effort;
  }

  async getSessionEffort(session: ResolvedSession): Promise<SessionEffortState> {
    await this.ensureSession(session);
    const catalog = await this.readModelCatalog(session);
    return { current: this.require(session).effort ?? catalog.currentEffort, available: catalog.efforts ?? [] };
  }

  async getSessionCapabilities(session: ResolvedSession): Promise<RemoteSessionCapabilities> {
    const [model, effort] = await Promise.all([this.getSessionModel(session), this.getSessionEffort(session)]);
    return { model, effort };
  }

  async readModelCatalog(session: ResolvedSession): Promise<RemoteModelCatalogResult> {
    await this.ensureSession(session);
    const entry = this.require(session);
    return await this.options.client.readModelCatalog(entry.leaseId, entry.agent);
  }

  async probeAgentCapabilities(input: AgentCapabilityProbeRequest): Promise<AgentCapabilityProbeResult> {
    const catalog = await this.options.client.readModelCatalogForTarget(this.target({
      alias: input.agent,
      agent: input.agent,
      workspace: input.cwd,
      transportSession: input.agent,
      cwd: input.cwd,
    }), input.agent);
    return {
      ok: true,
      models: catalog.models.map((model) => ({ modelId: model.id, name: model.name ?? model.id })),
      efforts: catalog.efforts ?? [],
      ...(catalog.currentEffort !== undefined ? { currentEffort: catalog.currentEffort } : {}),
    };
  }

  async readNativeHistory(session: ResolvedSession, limit = 100): Promise<{ messages: NativeHistoryMessage[] }> {
    await this.ensureSession(session);
    const entry = this.require(session);
    const history = await this.options.client.readNativeHistory(entry.leaseId, limit);
    return {
      messages: history.messages.map((message) => ({
        role: message.role,
        text: message.text,
        ...(message.parts ? { parts: message.parts as NativeHistoryMessage["parts"] } : {}),
      })),
    };
  }

  async resumeAgentSession(session: ResolvedSession, agentSessionId: string): Promise<void> {
    this.resumeAnchors.set(sessionKey(session), agentSessionId);
    await this.ensureSession(session);
  }

  async releaseLogicalSession(session: ResolvedSession): Promise<void> {
    await this.release(session);
  }

  async freeWarmProcess(session: ResolvedSession): Promise<void> {
    await this.release(session);
  }

  private async release(session: ResolvedSession): Promise<void> {
    const key = sessionKey(session);
    const entry = this.sessions.get(key);
    if (!entry) return;
    await this.options.client.releaseSession(entry.leaseId);
    this.sessions.delete(key);
    this.activeRuns.delete(key);
    this.startingRuns.delete(key);
    this.leaseRuns.delete(entry.leaseId);
    this.resumeAnchors.delete(key);
    this.options.onRemoteLease?.({
      state: "released",
      leaseId: entry.leaseId,
      targetInstanceId: entry.targetInstanceId,
      sessionKey: key,
    });
  }

  async removeSession(session: ResolvedSession): Promise<void> {
    await this.close(session);
  }

  async deleteSession(session: ResolvedSession): Promise<void> {
    await this.close(session);
  }

  async isSessionWarm(session: ResolvedSession): Promise<boolean> {
    return await this.hasSession(session);
  }

  async cancel(session: ResolvedSession): Promise<{ cancelled: boolean; message: string }> {
    const key = sessionKey(session);
    const entry = this.sessions.get(key);
    if (!entry) return { cancelled: false, message: "No active remote turn" };
    const run = this.activeRuns.get(key);
    if (run && run.leaseId === entry.leaseId) {
      run.ownerCancelRequested = true;
      await this.requestRunCancel(run);
      return { cancelled: true, message: "Remote turn cancellation requested" };
    }
    const starting = this.startingRuns.get(key);
    if (starting) {
      starting.ownerCancelRequested = true;
      return { cancelled: false, message: "Remote turn cancellation pending prompt acceptance" };
    }
    return { cancelled: false, message: "No active remote turn" };
  }

  async hasSession(session: ResolvedSession): Promise<boolean> {
    const entry = this.sessions.get(sessionKey(session));
    return entry !== undefined && this.options.client.hasLease(entry.leaseId);
  }

  async getAgentSessionId(session: ResolvedSession): Promise<string | undefined> {
    return this.sessions.get(sessionKey(session))?.sessionId;
  }

  async setMode(): Promise<void> {
    throw new Error("Remote ACP sessions do not expose mode switching");
  }

  async close(session: ResolvedSession): Promise<void> {
    const key = sessionKey(session);
    const entry = this.sessions.get(key);
    if (!entry) return;
    await this.options.client.closeSession(entry.leaseId);
    this.sessions.delete(key);
    this.activeRuns.delete(key);
    this.startingRuns.delete(key);
    this.leaseRuns.delete(entry.leaseId);
    this.resumeAnchors.delete(key);
    this.options.onRemoteLease?.({
      state: "released",
      leaseId: entry.leaseId,
      targetInstanceId: entry.targetInstanceId,
      sessionKey: key,
    });
  }

  async dispose(): Promise<void> {
    for (const session of this.sessions.values()) {
      await this.options.client.closeSession(session.leaseId).catch(() => {});
    }
    this.sessions.clear();
    this.activeRuns.clear();
    this.startingRuns.clear();
    this.leaseRuns.clear();
    this.resumeAnchors.clear();
    this.options.client.dispose();
  }

  private async requestRunCancel(run: ActiveRunState): Promise<void> {
    run.ownerCancelRequested = true;
    if (!run.cancelPromise) {
      run.cancelPromise = (async () => {
        try {
          await this.options.client.cancel(run.leaseId, run.runId);
        } catch (error) {
          const cancelMessage = error instanceof Error ? error.message : String(error);
          const entry = this.sessions.get(run.key);
          const leaseOwnsRun = entry?.leaseId === run.leaseId && this.leaseRuns.get(run.leaseId) === run.runId;
          let failureMessage: string;
          if (leaseOwnsRun) {
            try {
              await this.options.client.closeSession(run.leaseId);
              failureMessage = `REMOTE_CANCEL_FAILED: run-scoped cancel failed (${cancelMessage}); lease closed to stop the old run`;
            } catch (closeError) {
              const closeMessage = closeError instanceof Error ? closeError.message : String(closeError);
              failureMessage = `REMOTE_CANCEL_FAILED: run-scoped cancel failed (${cancelMessage}); old run could not be stopped (${closeMessage})`;
            }
            this.forgetLease(run.key, entry!);
          } else if (entry) {
            failureMessage = `REMOTE_CANCEL_FAILED: run-scoped cancel failed (${cancelMessage}); old lease was replaced by a newer run and left untouched`;
          } else {
            failureMessage = `REMOTE_CANCEL_FAILED: run-scoped cancel failed (${cancelMessage}); old lease was already closed`;
          }
          const failure = new Error(failureMessage);
          run.cancelError = failure;
          run.fail?.(failure);
          throw failure;
        }
      })();
    }
    return await run.cancelPromise;
  }

  private forgetLease(key: string, entry: TransportSession): void {
    if (this.sessions.get(key) === entry) this.sessions.delete(key);
    const active = this.activeRuns.get(key);
    if (active?.leaseId === entry.leaseId) this.activeRuns.delete(key);
    if (this.leaseRuns.get(entry.leaseId) !== undefined) this.leaseRuns.delete(entry.leaseId);
    this.resumeAnchors.delete(key);
    this.options.onRemoteLease?.({
      state: "released",
      leaseId: entry.leaseId,
      targetInstanceId: entry.targetInstanceId,
      sessionKey: key,
    });
  }

  private require(session: ResolvedSession): TransportSession {
    const entry = this.sessions.get(sessionKey(session));
    if (!entry) throw new Error(`Remote session is not ensured: ${sessionKey(session)}`);
    return entry;
  }
}
