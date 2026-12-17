import type {
  AgentCapabilityProbeRequest,
  AgentCapabilityProbeResult,
  AgentCommand,
  AgentSessionListQuery,
  AgentSessionListResult,
  EnsureSessionProgress,
  PromptOptions,
  PermissionPolicy,
  ResolvedSession,
  SessionEffortState,
  SessionMessageInput,
  SessionMessageReceipt,
  SessionModelState,
  SessionTransport,
} from "../transport/types";
import { RemoteSessionClient } from "./remote-session-client";
import { RemoteSessionTransportAdapter } from "./remote-session-transport";
import type { RemoteSessionTransport } from "./remote-agent-contract";

export interface RemoteExecutionRouterOptions {
  localTransport?: SessionTransport;
  getRemoteTransport: () => RemoteSessionTransport | undefined;
  getLocalInstanceId: () => string;
  onRemoteInteraction?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<unknown>;
  onRemoteLease?: (event: {
    state: "active" | "released";
    leaseId: string;
    targetInstanceId: string;
    sessionKey: string;
  }) => void;
  /** Owner authorization gate; absent means reverse execution is denied. */
  authorizeReverseCall?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<void> | void;
  /** Optional remote idle watchdog; streamed activity resets it, silence cancels and fails the turn. */
  promptTimeoutMs?: number;
}

/** Routes each resolved session to its local or Relay-backed remote transport. */
export class RemoteExecutionRouter implements SessionTransport {
  private readonly remote = new Map<string, SessionTransport>();
  private readonly remoteClients = new Map<string, RemoteSessionClient>();

  constructor(private readonly options: RemoteExecutionRouterOptions) {}

  private readonly authorizeReverseExecution = async (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }): Promise<void> => {
    if (!this.options.authorizeReverseCall) {
      throw new Error("REMOTE_REVERSE_EXECUTION_DENIED: reverse workspace execution is not authorized");
    }
    await this.options.authorizeReverseCall(request);
  };

  private localTransport(): SessionTransport {
    const local = this.options.localTransport;
    if (!local) throw new Error("REMOTE_LOCAL_TRANSPORT_UNAVAILABLE: local transport is not configured");
    return local;
  }

  private isLocalTarget(session: ResolvedSession): boolean {
    const id = session.executionInstanceId;
    return !id || id === "local" || id === this.options.getLocalInstanceId();
  }

  private target(session: ResolvedSession): string {
    const id = session.executionInstanceId;
    if (!id || id === "local") return this.options.getLocalInstanceId();
    return id;
  }

  private localSession(session: ResolvedSession): ResolvedSession {
    if (!session.executionInstanceId) return session;
    const { executionInstanceId: _ignored, ...local } = session;
    return local;
  }

  private route(session: ResolvedSession): { transport: SessionTransport; session: ResolvedSession } {
    if (this.isLocalTarget(session)) {
      return { transport: this.localTransport(), session: this.localSession(session) };
    }
    return { transport: this.remoteTransport(session), session };
  }

  private remoteTransport(session: ResolvedSession): SessionTransport {
    const target = this.target(session);
    if (session.executionPolicy) {
      throw new Error("REMOTE_EXECUTION_POLICY_UNSUPPORTED: enforced execution policies require a local executor");
    }
    const existing = this.remote.get(target);
    if (existing) return existing;
    const relay = this.options.getRemoteTransport();
    if (!relay) throw new Error("REMOTE_AGENT_DISABLED: Relay remote transport is not connected");
    const client = new RemoteSessionClient({
      workspaceCwd: session.cwd,
      transport: relay,
      ...(this.options.onRemoteInteraction ? { onRemoteInteraction: this.options.onRemoteInteraction } : {}),
      authorizeReverseExecution: this.authorizeReverseExecution,
    });
    const transport = new RemoteSessionTransportAdapter({
      client,
      targetInstanceId: target,
      ...(this.options.onRemoteLease ? { onRemoteLease: this.options.onRemoteLease } : {}),
      ...(this.options.promptTimeoutMs !== undefined ? { promptTimeoutMs: this.options.promptTimeoutMs } : {}),
    });
    this.remote.set(target, transport);
    this.remoteClients.set(target, client);
    return transport;
  }

  async listRemoteAgents(instanceId: string): Promise<Array<{ name: string; driver?: string }>> {
    let client = this.remoteClients.get(instanceId);
    if (!client) {
      const relay = this.options.getRemoteTransport();
      if (!relay) throw new Error("REMOTE_AGENT_DISABLED: Relay remote transport is not connected");
      client = new RemoteSessionClient({
        workspaceCwd: process.cwd(),
        transport: relay,
        ...(this.options.onRemoteInteraction ? { onRemoteInteraction: this.options.onRemoteInteraction } : {}),
        authorizeReverseExecution: this.authorizeReverseExecution,
      });
      this.remoteClients.set(instanceId, client);
      this.remote.set(instanceId, new RemoteSessionTransportAdapter({
        client,
        targetInstanceId: instanceId,
        ...(this.options.onRemoteLease ? { onRemoteLease: this.options.onRemoteLease } : {}),
        ...(this.options.promptTimeoutMs !== undefined ? { promptTimeoutMs: this.options.promptTimeoutMs } : {}),
      }));
    }
    return (await client.listAgents(instanceId)).agents;
  }

  async prepareSessionCommands(session: ResolvedSession): Promise<AgentCommand[] | undefined> {
    const { transport, session: target } = this.route(session);
    return await transport.prepareSessionCommands?.(target);
  }

  async ensureSession(session: ResolvedSession, onProgress?: (progress: EnsureSessionProgress) => void): Promise<void> {
    const { transport, session: target } = this.route(session);
    await transport.ensureSession(target, onProgress);
  }

  async tailSessionHistory(session: ResolvedSession, lines: number): Promise<{ text: string }> {
    const { transport, session: target } = this.route(session);
    return await transport.tailSessionHistory(target, lines);
  }

  async readNativeHistory(session: ResolvedSession, limit?: number): Promise<{ messages: Awaited<ReturnType<NonNullable<SessionTransport["readNativeHistory"]>>>["messages"] }> {
    const { transport, session: target } = this.route(session);
    const read = transport.readNativeHistory;
    if (!read) throw new Error("the selected transport does not expose native history");
    return await read.call(transport, target, limit);
  }

  async prompt(
    session: ResolvedSession,
    text: string,
    reply?: (text: string) => Promise<void>,
    replyContext?: Parameters<SessionTransport["prompt"]>[3],
    options?: PromptOptions,
  ): Promise<{ text: string }> {
    const { transport, session: target } = this.route(session);
    return await transport.prompt(target, text, reply, replyContext, options);
  }

  async injectMessage(session: ResolvedSession, input: SessionMessageInput): Promise<SessionMessageReceipt> {
    const { transport, session: target } = this.route(session);
    const inject = transport.injectMessage;
    if (!inject) throw new Error("the selected transport does not support message injection");
    return await inject.call(transport, target, input);
  }

  async setMode(session: ResolvedSession, modeId: string): Promise<void> {
    const { transport, session: target } = this.route(session);
    await transport.setMode(target, modeId);
  }

  async setModel(session: ResolvedSession, modelId: string): Promise<void> {
    const { transport, session: target } = this.route(session);
    const set = transport.setModel;
    if (!set) throw new Error("the selected transport does not support switching models");
    await set.call(transport, target, modelId);
  }

  async getSessionModel(session: ResolvedSession, options?: { refresh?: boolean }): Promise<SessionModelState> {
    const { transport, session: target } = this.route(session);
    const get = transport.getSessionModel;
    if (!get) throw new Error("the selected transport does not expose model state");
    return await get.call(transport, target, options);
  }

  async setSessionEffort(session: ResolvedSession, effort: string): Promise<void> {
    const { transport, session: target } = this.route(session);
    const set = transport.setSessionEffort;
    if (!set) throw new Error("the selected transport does not support setting reasoning effort");
    await set.call(transport, target, effort);
  }

  async getSessionEffort(session: ResolvedSession): Promise<SessionEffortState> {
    const { transport, session: target } = this.route(session);
    const get = transport.getSessionEffort;
    if (!get) throw new Error("the selected transport does not expose reasoning effort");
    return await get.call(transport, target);
  }

  async probeAgentCapabilities(input: AgentCapabilityProbeRequest): Promise<AgentCapabilityProbeResult> {
    const transport = input.executionInstanceId
      ? this.route({
          alias: input.agent,
          agent: input.agent,
          workspace: input.cwd,
          transportSession: input.agent,
          cwd: input.cwd,
          executionInstanceId: input.executionInstanceId,
        }).transport
      : this.localTransport();
    const probe = transport.probeAgentCapabilities;
    if (!probe) throw new Error("the selected transport does not support capability probes");
    return await probe.call(transport, input);
  }

  async cancel(session: ResolvedSession): Promise<{ cancelled: boolean; message: string }> {
    const { transport, session: target } = this.route(session);
    return await transport.cancel(target);
  }

  async hasSession(session: ResolvedSession): Promise<boolean> {
    const { transport, session: target } = this.route(session);
    return await transport.hasSession(target);
  }

  async listAgentSessions(query: AgentSessionListQuery): Promise<AgentSessionListResult | undefined> {
    return await this.options.localTransport?.listAgentSessions?.(query);
  }

  async resumeAgentSession(session: ResolvedSession, agentSessionId: string): Promise<void> {
    const { transport, session: target } = this.route(session);
    const resume = transport.resumeAgentSession;
    if (!resume) throw new Error("the selected transport does not support native resume");
    await resume.call(transport, target, agentSessionId);
  }

  async removeSession(session: ResolvedSession): Promise<void> {
    const { transport, session: target } = this.route(session);
    await transport.removeSession?.(target);
  }

  async deleteSession(session: ResolvedSession): Promise<void> {
    const { transport, session: target } = this.route(session);
    await transport.deleteSession?.(target);
  }

  async releaseLogicalSession(session: ResolvedSession): Promise<void> {
    const { transport, session: target } = this.route(session);
    const release = transport.releaseLogicalSession;
    if (release) await release.call(transport, target);
  }

  async freeWarmProcess(session: ResolvedSession): Promise<void> {
    const { transport, session: target } = this.route(session);
    const free = transport.freeWarmProcess;
    if (free) await free.call(transport, target);
  }

  async isSessionWarm(session: ResolvedSession): Promise<boolean> {
    const { transport, session: target } = this.route(session);
    return await transport.isSessionWarm?.(target) ?? false;
  }

  async getAgentSessionId(session: ResolvedSession): Promise<string | undefined> {
    const { transport, session: target } = this.route(session);
    return await transport.getAgentSessionId?.(target);
  }

  async updatePermissionPolicy(policy: Parameters<NonNullable<SessionTransport["updatePermissionPolicy"]>>[0]): Promise<void> {
    await this.options.localTransport?.updatePermissionPolicy?.(policy);
  }

  async dispose(): Promise<void> {
    for (const transport of this.remote.values()) await transport.dispose?.();
    this.remote.clear();
    this.remoteClients.clear();
    await this.options.localTransport?.dispose?.();
  }
}
