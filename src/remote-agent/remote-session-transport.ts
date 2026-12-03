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
  PermissionPolicy,
  SessionTransport,
} from "../transport/types";
import { RemoteSessionClient } from "./remote-session-client";

export interface RemoteSessionTransportAdapterOptions {
  client: RemoteSessionClient;
  targetInstanceId: string | ((session: ResolvedSession) => string);
  /** Optional per-turn deadline. Expiry cancels the remote run and rejects. */
  promptTimeoutMs?: number;
  /** Default decision for remote permission/interaction calls. */
  onRemoteInteraction?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<unknown>;
  /** A's live session policy, forwarded so B never invents an approval. */
  permissionPolicy?: PermissionPolicy;
}

interface TransportSession {
  leaseId: string;
  sessionId: string;
  targetInstanceId: string;
  agent: string;
  model?: string;
  effort?: string;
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
  private readonly activeRuns = new Map<string, { leaseId: string; runId: string }>();
  private readonly resumeAnchors = new Map<string, string>();
  private permissionPolicy?: PermissionPolicy;

  constructor(private readonly options: RemoteSessionTransportAdapterOptions) {
    this.permissionPolicy = options.permissionPolicy;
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
      if (this.options.client.hasLease(existing.leaseId)) return;
      this.sessions.delete(key);
      this.activeRuns.delete(key);
      this.resumeAnchors.delete(key);
    }
    onProgress?.("spawn");
    const opened = await this.options.client.openSession({
      targetInstanceId: this.target(session),
      agent: session.agent,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
      ...(this.resumeAnchors.get(key) ? { agentSessionId: this.resumeAnchors.get(key)! } : {}),
      ...(this.permissionPolicy?.permissionMode ? { permissionMode: this.permissionPolicy.permissionMode } : {}),
      workspaceCwd: session.cwd,
    });
    this.resumeAnchors.delete(key);
    this.sessions.set(key, {
      leaseId: opened.leaseId,
      sessionId: opened.sessionId,
      targetInstanceId: this.target(session),
      agent: session.agent,
      ...(session.model ? { model: session.model } : {}),
      ...(session.effort ? { effort: session.effort } : {}),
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
    await this.ensureSession(session);
    const entry = this.require(session);
    const turn = await this.options.client.prompt(entry.leaseId, text, {
      ...(options.interactionId ? { interactionId: options.interactionId } : {}),
      ...(this.permissionPolicy?.permissionMode ? { permissionMode: this.permissionPolicy.permissionMode } : {}),
    });
    const key = sessionKey(session);
    this.activeRuns.set(key, { leaseId: entry.leaseId, runId: turn.runId });
    let output = "";
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = (): void => {
      void this.options.client.cancel(entry.leaseId, turn.runId).catch(() => {});
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    if (this.options.promptTimeoutMs !== undefined) {
      timer = setTimeout(() => {
        timedOut = true;
        onAbort();
      }, this.options.promptTimeoutMs);
    }
    const segment = options.onSegment ?? reply;
    try {
      for await (const event of turn.events) {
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
      const result = await turn.result;
      if (timedOut) throw new Error(`remote prompt timed out after ${this.options.promptTimeoutMs}ms`);
      if (result.status === "failed") throw new Error(result.error.message);
      return { text: output };
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (this.activeRuns.get(key)?.runId === turn.runId) this.activeRuns.delete(key);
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

  async updatePermissionPolicy(policy: PermissionPolicy): Promise<void> {
    this.permissionPolicy = { ...policy };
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
    this.resumeAnchors.delete(key);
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
    const entry = this.sessions.get(sessionKey(session));
    const run = this.activeRuns.get(sessionKey(session));
    if (!entry || !run) return { cancelled: false, message: "No active remote turn" };
    await this.options.client.cancel(entry.leaseId, run.runId);
    return { cancelled: true, message: "Remote turn cancellation requested" };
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
    this.resumeAnchors.delete(key);
  }

  async dispose(): Promise<void> {
    for (const session of this.sessions.values()) {
      await this.options.client.closeSession(session.leaseId).catch(() => {});
    }
    this.sessions.clear();
    this.activeRuns.clear();
    this.resumeAnchors.clear();
    this.options.client.dispose();
  }

  private require(session: ResolvedSession): TransportSession {
    const entry = this.sessions.get(sessionKey(session));
    if (!entry) throw new Error(`Remote session is not ensured: ${sessionKey(session)}`);
    return entry;
  }
}
