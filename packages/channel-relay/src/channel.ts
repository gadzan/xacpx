import { homedir } from "node:os";
import { join } from "node:path";

import type {
  ChannelStartInput,
  ChannelStopReason,
  CoordinatorMessageInput,
  MessageChannelRuntime,
  PublicControlService,
  RpcGatewayPort,
  ScheduledChannelMessageInput,
  SessionResourceCatalog,
} from "xacpx/plugin-api";
import { coreHomeDir } from "xacpx/plugin-api";

import { TEAM_REMOTE_CAPABILITY, type TeamRemoteHost, type TeamRemoteTransport } from "@ganglion/xacpx-relay-protocol";

import { parseRelayChannelConfig, type RelayChannelConfig } from "./config.js";
import type { TerminalViewerEvent } from "./terminal/terminal-runtime.js";
import {
  CredentialStore,
  defaultCredentialPath,
  type RelayCredential,
} from "./credential-store.js";
import { RPC_SCHEMA_REQUEST_TYPE, RELAY_PLUGIN_ASSET_REQUEST_TYPE, RELAY_RPC_EVENT_TYPE, RELAY_RPC_REQUEST_TYPE, WEB_SHELL_ASSET_REQUEST_TYPE } from "./rpc-transport.js";
import { RelayClient, type RelayClientOptions } from "./relay-client.js";
import { TUNNEL, type RelayEnvelope } from "./tunnel.js";
import {
  RmuxSidecarSupervisor,
  SupervisedRmuxDriver,
} from "./terminal/rmux-sidecar-supervisor.js";
import {
  missingRequiredRmuxBridgeCapabilities,
  type RmuxTerminalDriver,
} from "./terminal/rmux-driver.js";
import { TerminalRegistryStore } from "./terminal/terminal-registry-store.js";
import {
  DefaultRelayTerminalRuntime,
  type RelayTerminalRuntime,
} from "./terminal/terminal-runtime.js";
import {
  createTerminalViewerPublisher,
  handleTerminalEvent,
  handleTerminalRequest,
  isTerminalEventType,
  isTerminalRequestType,
} from "./terminal-bridge.js";
import { retireRelayTerminals } from "./terminal/retire-terminals.js";
import { DesktopTunnelRuntime } from "./desktop/desktop-tunnel-runtime.js";
import { logTerminalEvent } from "./terminal/terminal-log.js";
import {
  RMUX_BUNDLED_VERSION,
  type ResolvedRmuxBinaries,
} from "./terminal/resolve-rmux-binaries.js";
import { redactPathForDoctor } from "./terminal/terminal-diagnostics.js";
import { RemoteAgentBridge, type RemoteAgentHost } from "./remote-agent-bridge.js";
import { RemoteTeamBridge, type RemoteTeamBridgeOptions } from "./remote-team-bridge.js";

type OrchestrationTaskRecord = Parameters<MessageChannelRuntime["notifyTaskCompletion"]>[0];
type RpcGateway = RpcGatewayPort;

interface CredentialStoreLike {
  load(): RelayCredential | null;
  save(credential: RelayCredential): void;
  clear(): void;
}

interface RelayClientLike {
  start(abortSignal: AbortSignal): void;
  stop(): void;
  isReady?(): boolean;
  sendEvent(type: string, payload: unknown, onFlush?: (error?: Error) => void): void;
  sendRequest?<T = unknown>(
    type: string,
    payload: unknown,
    options?: { timeoutMs?: number },
  ): Promise<T>;
}

export function defaultTerminalRegistryDir(): string {
  return join(coreHomeDir(process.env.HOME ?? homedir()), "relay");
}

export type TeamRemoteTransportReady = (input: {
  transport: TeamRemoteTransport;
  instanceId?: string;
}) => void | Promise<void>;

export interface RelayChannelDeps {
  credentialStore?: CredentialStoreLike;
  createClient?: (options: RelayClientOptions) => RelayClientLike;
  terminalRegistryDir?: string;
  createTerminalDriver?: () => RmuxTerminalDriver;
  remoteAgentHost?: RemoteAgentHost;
  remoteAgentBridge?: RemoteAgentBridge;
  teamRemoteHost?: TeamRemoteHost;
  teamRemoteEnabled?: boolean;
  teamRemoteTransportReady?: TeamRemoteTransportReady;
  createTeamBridge?: (options: RemoteTeamBridgeOptions) => RemoteTeamBridge;
  rpcGateway?: RpcGateway;
}

/**
 * Structured relay connector.
 *
 * Inbound work arrives over the relay tunnel as `rpc.unified` and leaves again
 * as `rpc.event`. Remote execution keeps its own lease-bound frames. Terminal
 * and desktop binary planes stay on their dedicated sockets because they carry
 * bytes, not RPC.
 */
export class RelayChannel implements MessageChannelRuntime {
  readonly id = "relay";
  readonly nativeSessionListFormat = "table" as const;

  private readonly config: RelayChannelConfig;
  private readonly credentials: CredentialStoreLike;
  private activeRpcGateway: RpcGateway | null = null;
  private client: RelayClientLike | null = null;
  private rpcUnsubscribe: (() => void) | null = null;
  private catalogUnsub: (() => void) | null = null;
  private control: PublicControlService | null = null;
  private terminal: DefaultRelayTerminalRuntime | null = null;
  private terminalReady = false;
  private terminalSupervisor: RmuxSidecarSupervisor | null = null;
  private startLogger: ChannelStartInput["logger"] | undefined;
  private readonly pendingRetirements = new Set<Promise<void>>();
  private desktop: DesktopTunnelRuntime | null = null;
  private remoteAgentBridge: RemoteAgentBridge | null = null;
  private teamRemoteBridge: RemoteTeamBridge | null = null;
  private teamRemoteTransportReady: TeamRemoteTransportReady | undefined;
  private viewerPublish:
    | ((event: TerminalViewerEvent, onFlush?: (error?: Error) => void) => void)
    | null = null;
  /**
   * Kernel identity alignment for the currently authenticated hub
   * socket. Resolves only after the hub-assigned instance id has
   * been adopted by the kernel (run-console awaits setInstanceId);
   * rejects when alignment fails, leaving the channel not-ready
   * until the next authenticated socket retries the handshake.
   * Until it resolves, kernel-bound requests are refused rather
   * than answered under the pre-pairing "local" identity.
   */
  private identityReady: Promise<void> | null = null;
  private identityInstanceId = "";

  constructor(
    options: Record<string, unknown> | undefined,
    private readonly deps: RelayChannelDeps = {},
  ) {
    this.config = parseRelayChannelConfig(options);
    this.credentials = deps.credentialStore ?? new CredentialStore(defaultCredentialPath());
  }

  isLoggedIn(): boolean {
    return this.credentials.load() !== null || this.config.pairingToken !== undefined;
  }

  async login(): Promise<string> {
    return "relay channel pairs automatically on start; configure it via: xacpx channel add relay --url <ws-url> --token <pairing-token>";
  }

  async logout(): Promise<void> {
    await this.detachCatalogAndDrainRetirements();
    if (this.terminal) {
      try {
        await this.terminal.terminateAll("logout");
      } catch {
        // The credential still has to be removable when the terminal host is gone.
      }
      try {
        await this.terminal.stop();
      } catch {
        // ignore
      }
      this.terminal = null;
      this.terminalReady = false;
    }
    this.desktop?.closeAll("logout");
    this.desktop = null;
    await this.stopTerminalSupervisor();
    this.credentials.clear();
  }

  async start(input: ChannelStartInput): Promise<void> {
    if (!input.control) {
      throw new Error("relay channel requires ChannelStartInput.control (xacpx >= 0.11)");
    }
    this.activeRpcGateway = input.rpcGateway ?? this.deps.rpcGateway ?? null;
    this.control = input.control;
    this.startLogger = input.logger;

    await this.bootstrapTerminal(input);
    this.bootstrapDesktop();

    let fatalError: Error | null = null;
    let resolveStarted: () => void = () => {};
    const startedSettled = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    this.remoteAgentBridge = this.deps.remoteAgentBridge ?? new RemoteAgentBridge({
      host: input.remoteAgentHost ?? this.deps.remoteAgentHost,
    });

    const inputTeam = input as unknown as {
      teamRemoteHost?: TeamRemoteHost;
      teamRemoteEnabled?: boolean;
      teamRemoteTransportReady?: TeamRemoteTransportReady;
    };
    const teamHost = inputTeam.teamRemoteHost ?? this.deps.teamRemoteHost;
    const teamEnabled = (inputTeam.teamRemoteEnabled ?? this.deps.teamRemoteEnabled) ?? (teamHost !== undefined);
    const teamReady = inputTeam.teamRemoteTransportReady ?? this.deps.teamRemoteTransportReady;
    this.teamRemoteTransportReady = teamEnabled ? teamReady : undefined;
    this.teamRemoteBridge = (this.deps.createTeamBridge ?? ((options) => new RemoteTeamBridge(options)))({
      host: teamEnabled ? teamHost : undefined,
      enabled: teamEnabled,
    });
    const capabilities = teamEnabled ? [TEAM_REMOTE_CAPABILITY] : [];

    const client = (
      this.deps.createClient ?? ((options) => new RelayClient(options))
    )({
      url: this.config.url,
      credentialStore: this.credentials,
      pairingToken: this.config.pairingToken,
      instanceName: this.config.name,
      coreVersion: input.coreVersion,
      capabilities,
      onRequest: (envelope, respond) => this.handleRequest(envelope, respond),
      onReady: () => this.beginIdentityAlignment(input),
      onEvent: (envelope) => this.handleEvent(envelope),
      onDisconnected: () => {
        void this.remoteAgentBridge?.handleDisconnected().catch(() => {});
        void this.teamRemoteBridge?.handleDisconnected().catch(() => {});
        this.terminal?.detachAllAttachments();
        this.desktop?.closeAll("control-disconnected");
      },
      logger: input.logger,
      onFatal: (reason) => {
        fatalError ??= new Error(`relay channel stopped: ${reason}`);
        resolveStarted();
      },
    });

    this.client = client;
    this.rpcUnsubscribe?.();
    this.rpcUnsubscribe = this.activeRpcGateway?.subscribe((event) => {
      client.sendEvent(RELAY_RPC_EVENT_TYPE, { event });
    }) ?? null;
    this.remoteAgentBridge.bindSender({
      sendRequest: <T = unknown>(type: string, payload: unknown, options?: { timeoutMs?: number }) =>
        client.sendRequest!<T>(type, payload, options),
      sendEvent: (type, payload, onFlush) => client.sendEvent(type, payload, onFlush),
    });
    this.teamRemoteBridge.bindSender({
      sendRequest: <T = unknown>(type: string, payload: unknown, options?: { timeoutMs?: number }) =>
        client.sendRequest!<T>(type, payload, options),
      sendEvent: (type, payload, onFlush) => client.sendEvent(type, payload, onFlush),
      isReady: () => client.isReady?.() ?? true,
    });
    if (this.teamRemoteTransportReady && this.teamRemoteBridge) {
      void Promise.resolve(this.teamRemoteTransportReady({ transport: this.teamRemoteBridge })).catch((error: unknown) => {
        void input.logger?.warn(
          "relay.team_transport_announce_failed",
          "pre-start team transport announcement failed",
          { error: error instanceof Error ? error.message : String(error) },
        );
      });
    }
    // Announce the transport before the socket opens so the host
    // can register it. Identity alignment itself runs only on the
    // authenticated onReady path below (every connect, first
    // pairing included): the kernel already seeds its instance id
    // from the stored credential at boot, so racing a second
    // alignment here would only duplicate it — and a rejection
    // nobody awaits would escape as an unhandled rejection.
    void Promise.resolve(
      input.remoteAgentTransportReady?.({ transport: this.remoteAgentBridge }),
    ).catch((error: unknown) => {
      void input.logger?.warn(
        "relay.transport_announce_failed",
        "pre-start remote-agent transport announcement failed; identity alignment still runs on the authenticated socket",
        { error: error instanceof Error ? error.message : String(error) },
      );
    });

    if (this.terminal) {
      this.viewerPublish = createTerminalViewerPublisher(
        this.terminal,
        (type, payload, onFlush) => {
          if (!this.client) {
            onFlush?.(new Error("not-ready"));
            return;
          }
          this.client.sendEvent(type, payload, onFlush);
        },
      );
    }

    client.start(input.abortSignal);
    if (input.abortSignal.aborted) {
      resolveStarted();
    } else {
      input.abortSignal.addEventListener("abort", () => resolveStarted(), { once: true });
    }
    await startedSettled;
    if (fatalError !== null) {
      await this.stop("shutdown").catch(() => {});
      throw fatalError;
    }
    await this.stop("shutdown");
  }

  async stop(_reason: ChannelStopReason = "shutdown"): Promise<void> {
    await this.remoteAgentBridge?.dispose().catch(() => {});
    this.remoteAgentBridge = null;
    await this.teamRemoteBridge?.dispose().catch(() => {});
    this.teamRemoteBridge = null;
    this.teamRemoteTransportReady = undefined;
    this.rpcUnsubscribe?.();
    this.rpcUnsubscribe = null;
    this.activeRpcGateway = null;
    await this.detachCatalogAndDrainRetirements();

    if (this.terminal) {
      await this.terminal.stop();
      this.terminal = null;
      this.terminalReady = false;
      this.viewerPublish = null;
    }
    await this.stopTerminalSupervisor();
    this.desktop?.closeAll("stop");
    this.desktop = null;
    this.client?.stop();
    this.client = null;
    this.control = null;
  }

  async notifyTaskCompletion(_task: OrchestrationTaskRecord): Promise<void> {}

  async notifyTaskProgress(_task: OrchestrationTaskRecord, _text: string): Promise<void> {}

  async sendCoordinatorMessage(_input: CoordinatorMessageInput): Promise<void> {}

  async sendScheduledMessage(input: ScheduledChannelMessageInput): Promise<void> {
    if (!this.control) {
      throw new Error("relay channel cannot dispatch scheduled task before start()");
    }
    const result = await this.control.runScheduledTurn({
      chatKey: input.chatKey,
      sessionAlias: input.sessionAlias,
      promptText: input.promptText,
      taskId: input.taskId ?? "",
      executeAt: input.executeAt ?? new Date(0).toISOString(),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
    });
    if (!result.ok) throw new Error(result.errorMessage ?? "scheduled turn failed");
  }

  getTerminalRuntimeForTests(): RelayTerminalRuntime | null {
    return this.terminal;
  }

  getDesktopRuntimeForTests(): DesktopTunnelRuntime | null {
    return this.desktop;
  }

  private identityAlignmentFailed = false;

  private beginIdentityAlignment(input: ChannelStartInput): void {
    const instanceId = this.credentials.load()?.instanceId;
    if (!instanceId) {
      this.identityReady = null;
      this.identityInstanceId = "";
      this.identityAlignmentFailed = false;
      return;
    }
    // One alignment per identity; a FAILED alignment may retry on
    // the next authenticated socket (onReady fires per connect).
    if (instanceId === this.identityInstanceId && this.identityReady && !this.identityAlignmentFailed) return;
    this.identityInstanceId = instanceId;
    this.identityAlignmentFailed = false;
    const run = input.remoteAgentTransportReady;
    this.identityReady = (async () => {
      if (run) {
        await run({ transport: this.remoteAgentBridge!, instanceId });
      }
    })();
    if (this.teamRemoteTransportReady && this.teamRemoteBridge) {
      void Promise.resolve(this.teamRemoteTransportReady({ transport: this.teamRemoteBridge, instanceId })).catch((error: unknown) => {
        void this.startLogger?.warn(
          "relay.team_transport_announce_failed",
          "authenticated team transport announcement failed",
          { error: error instanceof Error ? error.message : String(error) },
        );
      });
    }
    // A failed alignment must not surface as an unhandled rejection;
    // handleRequest observes the same promise and refuses meanwhile.
    this.identityReady.catch(() => {
      this.identityAlignmentFailed = true;
    });
  }

  private handleRequest(envelope: RelayEnvelope, respond: (payload: unknown) => void): void {
    if (envelope.type === RELAY_PLUGIN_ASSET_REQUEST_TYPE
      || envelope.type === WEB_SHELL_ASSET_REQUEST_TYPE
      || envelope.type === RPC_SCHEMA_REQUEST_TYPE
      || envelope.type === RELAY_RPC_REQUEST_TYPE) {
      const ready = this.identityReady;
      if (ready) {
        void ready.then(
          () => this.dispatchKernelRequest(envelope, respond),
          () => respond({ ok: false, error: "instance identity is not ready", code: "instance-not-ready" }),
        );
        return;
      }
      // No alignment in flight (no credential yet / direct local
      // path): fall through to the existing dispatch unchanged.
    }
    this.dispatchKernelRequest(envelope, respond);
  }

  private dispatchKernelRequest(envelope: RelayEnvelope, respond: (payload: unknown) => void): void {
    if (envelope.type === RELAY_PLUGIN_ASSET_REQUEST_TYPE) {
      const rpc = this.activeRpcGateway;
      const payload = (envelope.payload ?? {}) as { pluginId?: unknown; path?: unknown };
      if (!rpc || typeof payload.pluginId !== "string" || typeof payload.path !== "string") {
        respond({ ok: false, error: "plugin-assets-unavailable", code: "plugin-assets-unavailable" });
        return;
      }
      void rpc.resolvePluginWebAsset(payload.pluginId, payload.path)
        .then((asset) => respond({
          ok: true,
          bodyBase64: Buffer.from(asset.body).toString("base64"),
          contentType: asset.contentType,
        }))
        .catch((error: unknown) => respond({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          code: typeof (error as { code?: unknown }).code === "string"
            ? (error as { code: string }).code
            : "plugin-asset-not-found",
        }));
      return;
    }
    if (envelope.type === WEB_SHELL_ASSET_REQUEST_TYPE) {
      const rpc = this.activeRpcGateway;
      const payload = (envelope.payload ?? {}) as { target?: unknown; path?: unknown };
      const target = payload.target === undefined || payload.target === "active"
        ? "active"
        : payload.target === "preview" ? "preview" : null;
      const path = payload.path === undefined ? "index.html" : payload.path;
      if (!rpc || typeof rpc.resolveWebShellAsset !== "function" || !target || typeof path !== "string") {
        respond({ ok: false, error: "web-shell-assets-unavailable", code: "web-shell-assets-unavailable" });
        return;
      }
      void Promise.resolve()
        .then(() => rpc.resolveWebShellAsset(target, path))
        .then((asset) => respond({
          ok: true,
          bodyBase64: Buffer.from(asset.body).toString("base64"),
          contentType: asset.contentType,
        }))
        .catch((error: unknown) => respond({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          code: typeof (error as { code?: unknown }).code === "string"
            ? (error as { code: string }).code
            : "web-shell-asset-not-found",
        }));
      return;
    }
    if (envelope.type === RPC_SCHEMA_REQUEST_TYPE) {
      const rpc = this.activeRpcGateway;
      if (!rpc || typeof rpc.listRpcSchema !== "function") {
        respond({ ok: false, error: "rpc-schema-unavailable", code: "rpc-schema-unavailable" });
        return;
      }
      void Promise.resolve()
        .then(() => rpc.listRpcSchema())
        .then((schema) => respond({ ok: true, schema }))
        .catch((error: unknown) => respond({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          code: typeof (error as { code?: unknown }).code === "string"
            ? (error as { code: string }).code
            : "rpc-schema-failed",
        }));
      return;
    }
    if (envelope.type === RELAY_RPC_REQUEST_TYPE) {
      const rpc = this.activeRpcGateway;
      if (!rpc) {
        respond({ ok: false, error: "rpc-unavailable", code: "rpc-unavailable" });
        return;
      }
      void rpc.handle(envelope.payload)
        .then(respond)
        .catch((error: unknown) => respond({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          code: "rpc-failed",
        }));
      return;
    }
    if (this.teamRemoteBridge?.handleRequest(envelope, respond)) return;
    if (this.remoteAgentBridge?.handleRequest(envelope, respond)) return;
    if (this.desktop && envelope.type === TUNNEL.desktopPrepare) {
      void this.desktop.handlePrepare(envelope, respond);
      return;
    }
    if (this.terminal && this.terminalReady && isTerminalRequestType(envelope.type)) {
      void handleTerminalRequest(this.terminal, envelope, respond);
      return;
    }
    respond({ error: { code: "unsupported-request", message: `unsupported request type: ${envelope.type}` } });
  }

  private handleEvent(envelope: RelayEnvelope): void {
    if (this.teamRemoteBridge?.handleEvent(envelope)) return;
    if (this.remoteAgentBridge?.handleEvent(envelope)) return;
    if (this.desktop?.handleCancel(envelope)) return;
    if (this.terminal && this.terminalReady && isTerminalEventType(envelope.type)) {
      void handleTerminalEvent(this.terminal, envelope);
    }
  }

  private async detachCatalogAndDrainRetirements(): Promise<void> {
    this.catalogUnsub?.();
    this.catalogUnsub = null;
    if (this.pendingRetirements.size === 0) return;
    await Promise.allSettled([...this.pendingRetirements]);
  }

  private queueLogicalRetirement(
    runtime: DefaultRelayTerminalRuntime,
    logicalSessionId: string,
    reason: "archive" | "delete",
  ): void {
    const work = runtime.retireLogicalSession(logicalSessionId, reason).catch((err) => {
      void this.startLogger?.error(
        "relay.terminal_retire_failed",
        `logical session retirement failed: ${err instanceof Error ? err.message : String(err)}`,
        {},
      );
    });
    const tracked = work.finally(() => {
      this.pendingRetirements.delete(tracked);
    });
    this.pendingRetirements.add(tracked);
  }

  private async stopTerminalSupervisor(): Promise<void> {
    if (!this.terminalSupervisor) return;
    try {
      await this.terminalSupervisor.stop();
    } catch {
      // ignore
    }
    this.terminalSupervisor = null;
  }

  private resolutionForBootstrapLog(
    resolution: ResolvedRmuxBinaries | null | undefined,
  ): Record<string, string> {
    const base = { rmuxExpectedVersion: RMUX_BUNDLED_VERSION };
    if (!resolution) return base;
    return {
      ...base,
      bridgeSource: resolution.source.bridge,
      bridgePath: redactPathForDoctor(resolution.bridgeCommand),
      ...(resolution.rmuxCommand && resolution.source.rmux
        ? {
            rmuxSource: resolution.source.rmux,
            rmuxPath: redactPathForDoctor(resolution.rmuxCommand),
          }
        : {}),
    };
  }

  private async bootstrapTerminal(input: ChannelStartInput): Promise<void> {
    const registryDir = this.deps.terminalRegistryDir ?? defaultTerminalRegistryDir();
    if (!this.config.terminal.enabled) {
      try {
        await retireRelayTerminals({
          registryDir,
          terminalConfig: this.config.terminal,
          createDriver: this.deps.createTerminalDriver,
        });
      } catch (err) {
        void input.logger?.error(
          "relay.terminal_retire_on_disabled",
          `Failed to retire leftover terminals after terminal.enabled=false: ${err instanceof Error ? err.message : String(err)}`,
          {},
        );
      }
      return;
    }

    const catalog = input.sessionResources as SessionResourceCatalog | undefined;
    if (!catalog) {
      throw new Error(
        "relay terminal.enabled requires ChannelStartInput.sessionResources (xacpx with SessionResourceCatalog)",
      );
    }

    const registry = new TerminalRegistryStore({ dir: registryDir, exclusiveWriter: true });
    try {
      let driver: RmuxTerminalDriver;
      if (this.deps.createTerminalDriver) {
        driver = this.deps.createTerminalDriver();
      } else {
        const supervisor = new RmuxSidecarSupervisor({ config: this.config.terminal });
        this.terminalSupervisor = supervisor;
        driver = new SupervisedRmuxDriver(supervisor);
        await supervisor.start();
      }

      const bridgeDiagnostics = await driver.diagnostics();
      const missingBridgeCapabilities = missingRequiredRmuxBridgeCapabilities(
        bridgeDiagnostics.capabilities,
      );
      if (missingBridgeCapabilities.length > 0) {
        throw new Error(
          `RMUX bridge is missing required terminal capabilities: ${missingBridgeCapabilities.join(", ")}`,
        );
      }

      const runtime = new DefaultRelayTerminalRuntime({
        registry,
        driver,
        catalog,
        config: this.config.terminal,
        onViewerEvent: (event, onFlush) => {
          this.viewerPublish?.(event, onFlush);
        },
      });
      await runtime.start();
      this.terminal = runtime;
      this.terminalReady = true;
      void logTerminalEvent(input.logger, "relay.terminal.runtime_ready", {
        capabilityCount: 2,
        maxSessions: this.config.terminal.maxSessions,
        maxViewersPerTerminal: this.config.terminal.maxViewersPerTerminal,
      });

      this.catalogUnsub = catalog.subscribe((event) => {
        if (event.type === "archived" || event.type === "removed") {
          this.queueLogicalRetirement(
            runtime,
            event.session.logicalSessionId,
            event.type === "archived" ? "archive" : "delete",
          );
        }
      });
    } catch (err) {
      const resolution = this.resolutionForBootstrapLog(this.terminalSupervisor?.getResolution());
      void logTerminalEvent(input.logger, "relay.terminal.runtime_unavailable", {
        errorClass: err instanceof Error ? err.name : "Error",
        ...resolution,
      });
      void input.logger?.error(
        "relay.terminal_bootstrap_failed",
        `RMUX terminal runtime failed to start; continuing without terminal capabilities: ${err instanceof Error ? err.message : String(err)}`,
        resolution,
      );
      const running = this.terminal;
      this.terminal = null;
      this.terminalReady = false;
      if (running) {
        try {
          await running.stop();
        } catch {
          // ignore
        }
      } else {
        try {
          await registry.close();
        } catch {
          // ignore
        }
      }
      await this.stopTerminalSupervisor();
    }
  }

  private bootstrapDesktop(): void {
    if (!this.config.desktop.enabled) {
      this.desktop = null;
      return;
    }
    this.desktop = new DesktopTunnelRuntime({
      config: this.config.desktop,
      hubUrl: this.config.url,
      ...(this.startLogger ? { logger: this.startLogger } : {}),
    });
  }
}
