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
  localTransport: SessionTransport;
  getRemoteTransport: () => RemoteSessionTransport | undefined;
  getLocalInstanceId: () => string;
  onRemoteInteraction?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<unknown>;
  /** Initial permission policy; live updates are pushed to every remote adapter. */
  permissionPolicy?: PermissionPolicy;
}

/** Routes each resolved session to its local or Relay-backed remote transport. */
export class RemoteExecutionRouter implements SessionTransport {
  private readonly remote = new Map<string, SessionTransport>();
  private readonly remoteClients = new Map<string, RemoteSessionClient>();
  private permissionPolicy?: PermissionPolicy;

  constructor(private readonly options: RemoteExecutionRouterOptions) {
    this.permissionPolicy = options.permissionPolicy ? { ...options.permissionPolicy } : undefined;
  }

  private target(session: ResolvedSession): string {
    return session.executionInstanceId ?? this.options.getLocalInstanceId();
  }

  private transport(session: ResolvedSession): SessionTransport {
    const target = this.target(session);
    if (!session.executionInstanceId || target === this.options.getLocalInstanceId()) {
      return this.options.localTransport;
    }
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
    });
    const transport = new RemoteSessionTransportAdapter({
      client,
      targetInstanceId: target,
      ...(this.permissionPolicy ? { permissionPolicy: this.permissionPolicy } : {}),
    });
    this.remote.set(target, transport);
    this.remoteClients.set(target, client);
    return transport;
  }

  private transportForInstance(instanceId: string | undefined, fallback: ResolvedSession): SessionTransport {
    return instanceId === undefined
      ? this.options.localTransport
      : this.transport({ ...fallback, executionInstanceId: instanceId });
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
      });
      this.remoteClients.set(instanceId, client);
      this.remote.set(instanceId, new RemoteSessionTransportAdapter({
        client,
        targetInstanceId: instanceId,
        ...(this.permissionPolicy ? { permissionPolicy: this.permissionPolicy } : {}),
      }));
    }
    return (await client.listAgents(instanceId)).agents;
  }

  async prepareSessionCommands(session: ResolvedSession): Promise<AgentCommand[] | undefined> {
    return await this.transport(session).prepareSessionCommands?.(session);
  }

  async ensureSession(session: ResolvedSession, onProgress?: (progress: EnsureSessionProgress) => void): Promise<void> {
    await this.transport(session).ensureSession(session, onProgress);
  }

  async tailSessionHistory(session: ResolvedSession, lines: number): Promise<{ text: string }> {
    return await this.transport(session).tailSessionHistory(session, lines);
  }

  async readNativeHistory(session: ResolvedSession, limit?: number): Promise<{ messages: Awaited<ReturnType<NonNullable<SessionTransport["readNativeHistory"]>>>["messages"] }> {
    const read = this.transport(session).readNativeHistory;
    if (!read) throw new Error("the selected transport does not expose native history");
    return await read.call(this.transport(session), session, limit);
  }

  async prompt(
    session: ResolvedSession,
    text: string,
    reply?: (text: string) => Promise<void>,
    replyContext?: Parameters<SessionTransport["prompt"]>[3],
    options?: PromptOptions,
  ): Promise<{ text: string }> {
    return await this.transport(session).prompt(session, text, reply, replyContext, options);
  }

  async injectMessage(session: ResolvedSession, input: SessionMessageInput): Promise<SessionMessageReceipt> {
    const inject = this.transport(session).injectMessage;
    if (!inject) throw new Error("the selected transport does not support message injection");
    return await inject.call(this.transport(session), session, input);
  }

  async setMode(session: ResolvedSession, modeId: string): Promise<void> {
    await this.transport(session).setMode(session, modeId);
  }

  async setModel(session: ResolvedSession, modelId: string): Promise<void> {
    const set = this.transport(session).setModel;
    if (!set) throw new Error("the selected transport does not support switching models");
    await set.call(this.transport(session), session, modelId);
  }

  async getSessionModel(session: ResolvedSession, options?: { refresh?: boolean }): Promise<SessionModelState> {
    const get = this.transport(session).getSessionModel;
    if (!get) throw new Error("the selected transport does not expose model state");
    return await get.call(this.transport(session), session, options);
  }

  async setSessionEffort(session: ResolvedSession, effort: string): Promise<void> {
    const set = this.transport(session).setSessionEffort;
    if (!set) throw new Error("the selected transport does not support setting reasoning effort");
    await set.call(this.transport(session), session, effort);
  }

  async getSessionEffort(session: ResolvedSession): Promise<SessionEffortState> {
    const get = this.transport(session).getSessionEffort;
    if (!get) throw new Error("the selected transport does not expose reasoning effort");
    return await get.call(this.transport(session), session);
  }

  async probeAgentCapabilities(input: AgentCapabilityProbeRequest): Promise<AgentCapabilityProbeResult> {
    const transport = input.executionInstanceId
      ? this.transportForInstance(input.executionInstanceId, {
          alias: input.agent,
          agent: input.agent,
          workspace: input.cwd,
          transportSession: input.agent,
          cwd: input.cwd,
          executionInstanceId: input.executionInstanceId,
        })
      : this.options.localTransport;
    const probe = transport.probeAgentCapabilities;
    if (!probe) throw new Error("the selected transport does not support capability probes");
    return await probe.call(transport, input);
  }

  async cancel(session: ResolvedSession): Promise<{ cancelled: boolean; message: string }> {
    return await this.transport(session).cancel(session);
  }

  async hasSession(session: ResolvedSession): Promise<boolean> {
    return await this.transport(session).hasSession(session);
  }

  async listAgentSessions(query: AgentSessionListQuery): Promise<AgentSessionListResult | undefined> {
    return await this.options.localTransport.listAgentSessions?.(query);
  }

  async resumeAgentSession(session: ResolvedSession, agentSessionId: string): Promise<void> {
    const resume = this.transport(session).resumeAgentSession;
    if (!resume) throw new Error("the selected transport does not support native resume");
    await resume.call(this.transport(session), session, agentSessionId);
  }

  async removeSession(session: ResolvedSession): Promise<void> {
    await this.transport(session).removeSession?.(session);
  }

  async deleteSession(session: ResolvedSession): Promise<void> {
    await this.transport(session).deleteSession?.(session);
  }

  async releaseLogicalSession(session: ResolvedSession): Promise<void> {
    const release = this.transport(session).releaseLogicalSession;
    if (release) await release.call(this.transport(session), session);
  }

  async freeWarmProcess(session: ResolvedSession): Promise<void> {
    const free = this.transport(session).freeWarmProcess;
    if (free) await free.call(this.transport(session), session);
  }

  async isSessionWarm(session: ResolvedSession): Promise<boolean> {
    return await this.transport(session).isSessionWarm?.(session) ?? false;
  }

  async getAgentSessionId(session: ResolvedSession): Promise<string | undefined> {
    return await this.transport(session).getAgentSessionId?.(session);
  }

  async updatePermissionPolicy(policy: Parameters<NonNullable<SessionTransport["updatePermissionPolicy"]>>[0]): Promise<void> {
    this.permissionPolicy = { ...policy };
    await this.options.localTransport.updatePermissionPolicy?.(policy);
    for (const transport of this.remote.values()) await transport.updatePermissionPolicy?.(policy);
  }

  async dispose(): Promise<void> {
    for (const transport of this.remote.values()) await transport.dispose?.();
    this.remote.clear();
    this.remoteClients.clear();
    await this.options.localTransport.dispose?.();
  }
}
