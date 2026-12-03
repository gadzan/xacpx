import { MSG } from "@ganglion/xacpx-relay-protocol";
import type { RemoteAgentSender } from "./remote-agent-contract";

import {
  RemoteExecutionHost,
  RemoteExecutionError,
  type RemoteExecutionHostOptions,
  type RemoteHostTransportContext,
} from "./remote-execution-host";

export type RemoteHostSender = RemoteAgentSender;

export interface RemoteHostServiceOptions extends Omit<RemoteExecutionHostOptions, "allowRemoteExecution" | "transportFactory"> {
  /** Secure default: no local agent is exposed until explicitly allowlisted. */
  allowedAgents?: readonly string[];
  /** Driver identity published by B for each exposed agent. Unknown stays undefined. */
  agentDrivers?: Readonly<Record<string, string | undefined>>;
  allowRemoteExecution?: (agent: string) => boolean;
}

export interface RemoteHostRequest {
  type: string;
  payload: unknown;
  /** Hub-stamped authenticated source instance. Never taken from client claims. */
  sourceInstanceId: string;
}

/**
 * Daemon-facing B-side service. It owns the NativeAcpRuntime/session store via
 * RemoteExecutionHost and exposes one strict inbound dispatch seam for Relay.
 */
export class RemoteHostService {
  private readonly host: RemoteExecutionHost;
  private readonly allowedAgents: ReadonlySet<string>;
  private sender: RemoteHostSender | undefined;
  private readonly allow: (agent: string) => boolean;
  private readonly agentDrivers: Readonly<Record<string, string | undefined>>;

  constructor(options: RemoteHostServiceOptions) {
    const allowed = new Set(options.allowedAgents ?? []);
    this.allowedAgents = allowed;
    this.agentDrivers = options.agentDrivers ?? {};
    this.allow = options.allowRemoteExecution ?? ((agent) => allowed.has(agent));
    this.host = new RemoteExecutionHost({
      stateDir: options.stateDir,
      ...(options.agentOverrides ? { agentOverrides: options.agentOverrides } : {}),
      ...(options.agentProcessEnv ? { agentProcessEnv: options.agentProcessEnv } : {}),
      ...(options.agentProcessEnvAllow ? { agentProcessEnvAllow: options.agentProcessEnvAllow } : {}),
      ...(options.agentProcessEnvBlock ? { agentProcessEnvBlock: options.agentProcessEnvBlock } : {}),
      ...(options.maxSnapshotBytes !== undefined ? { maxSnapshotBytes: options.maxSnapshotBytes } : {}),
      allowRemoteExecution: this.allow,
      transportFactory: (context: RemoteHostTransportContext) => this.transportFor(context),
    });
  }

  private transportFor(context: RemoteHostTransportContext): ReturnType<RemoteExecutionHostOptions["transportFactory"]> {
    const requireSender = (): RemoteHostSender => {
      if (!this.sender) throw new RemoteExecutionError("REMOTE_TRANSPORT_OFFLINE", "Remote host sender is not attached");
      return this.sender;
    };
    return {
      sendCall: (call) => requireSender().sendRequest(MSG.remoteExecCall, call),
      sendEvent: (event) => requireSender().sendEvent(MSG.remoteSessionEvent, event),
    };
  }

  /** Attach/rebind the channel sender. Existing leases always use the current
   *  authenticated socket, so a reconnect never writes through a stale client. */
  setSender(sender: RemoteHostSender): void {
    this.sender = sender;
  }

  async handleRequest(request: RemoteHostRequest): Promise<unknown> {
    if (!request.sourceInstanceId) {
      throw new RemoteExecutionError("DELIVERY_DENIED", "Remote request has no authenticated source instance");
    }
    const payload = request.payload as Record<string, unknown> | null;
    switch (request.type) {
      case MSG.remoteSessionOpen:
        return await this.host.handleOpen({ ...(payload as object), sourceInstanceId: request.sourceInstanceId } as Parameters<RemoteExecutionHost["handleOpen"]>[0]);
      case MSG.remoteSessionPrompt:
        return await this.host.handlePrompt(payload as unknown as Parameters<RemoteExecutionHost["handlePrompt"]>[0]);
      case MSG.remoteSessionCancel:
        return await this.host.handleCancel(payload as unknown as Parameters<RemoteExecutionHost["handleCancel"]>[0]);
      case MSG.remoteSessionClose:
        return await this.host.handleClose(payload as unknown as Parameters<RemoteExecutionHost["handleClose"]>[0]);
      case MSG.remoteSessionSetModel:
        return await this.host.handleSetModel(payload as unknown as Parameters<RemoteExecutionHost["handleSetModel"]>[0]);
      case MSG.remoteSessionSetEffort:
        return await this.host.handleSetEffort(payload as unknown as Parameters<RemoteExecutionHost["handleSetEffort"]>[0]);
      case MSG.remoteAgentsList:
        return { agents: [...this.allowedAgents].map((name) => ({ name, driver: this.agentDrivers[name] })) };
      case MSG.remoteModelCatalogRead:
        return await this.host.handleReadModelCatalog(payload as unknown as Parameters<RemoteExecutionHost["handleReadModelCatalog"]>[0]);
      case MSG.remoteSessionNativeHistory:
        return await this.host.handleReadNativeHistory(payload as unknown as Parameters<RemoteExecutionHost["handleReadNativeHistory"]>[0]);
      default:
        throw new RemoteExecutionError("invalid-request", `Unsupported remote host request: ${request.type}`);
    }
  }

  /** Socket drop/reconnect/stop: no orphan agent process or shadow workspace survives. */
  async onDisconnected(): Promise<void> {
    await this.host.dispose();
  }

  async dispose(): Promise<void> {
    await this.host.dispose();
    this.sender = undefined;
  }

  activeLeases(): number {
    return this.host.activeLeases();
  }
}
