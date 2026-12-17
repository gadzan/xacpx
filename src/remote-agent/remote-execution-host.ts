import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  RemoteModelCatalogReadPayload,
  RemoteModelCatalogResult,
  RemoteSessionCancelPayload,
  RemoteSessionClosePayload,
  RemoteSessionEventPayload,
  RemoteSessionNativeHistoryPayload,
  RemoteSessionNativeHistoryResult,
  RemoteSessionOpenPayload,
  RemoteSessionOpenResult,
  RemoteSessionPromptPayload,
  RemoteSessionPromptResult,
  RemoteSessionSetEffortPayload,
  RemoteSessionSetModelPayload,
} from "@ganglion/xacpx-relay-protocol";
import type { RequestPermissionRequest, RequestPermissionResponse } from "@agentclientprotocol/sdk";

import { isAgentInteractionQuestion } from "../bridge/engine/runtime/agent-interaction-question";

import { createAcpClient, type AcpClientOptions } from "../acp/acp-client";
import { inspectNativeAcpModels } from "../acp/acp-model-inspector";
import { AcpSessionStore, type AcpSessionMessagePart } from "../acp/acp-session-store";
import { createAgentRegistry } from "../acp/agent-registry";
import {
  createNativeAcpRuntime,
  type NativeAcpRuntime,
  type NativeAcpTurnHandle,
} from "../acp/native-acp-runtime";
import type {
  XacpxElicitationContext,
  XacpxElicitationRequest,
  XacpxElicitationResponse,
} from "../bridge/engine/runtime/runtime-adapter";
import {
  readOfferedPermissionOptions,
  toUpstreamPermissionDecision,
  type RuntimePermissionOutcome,
} from "../bridge/engine/runtime/runtime-permission-decision";
import type {
  XacpxRuntimeEvent,
  XacpxRuntimeSessionHandle,
  XacpxTurnResult,
} from "../bridge/engine/runtime/runtime-contract";
import { machineToolNameOf } from "../transport/machine-tool-name";
import { stripAgentHandoff } from "../acp/strip-agent-handoff";
import {
  materializeShadowWorkspace,
  type ProjectInstructionSnapshot,
  type ProjectSnapshotFile,
} from "./project-snapshot";
import {
  createRemoteFsHandler,
  createRemoteTerminalHandler,
} from "./remote-handlers";
import {
  createRelayReverseTransport,
  encodeRemoteSessionEvent,
} from "./relay-tunnel-adapter";
import { createTaskCredentials, type TaskCredentials } from "./tunnel-protocol";

export class RemoteExecutionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "RemoteExecutionError";
  }
}

export interface RemoteHostTransportContext {
  leaseId: string;
  sourceInstanceId: string;
  sendCall(payload: {
    leaseId: string;
    callId: string;
    method: string;
    params: Record<string, unknown>;
  }): Promise<unknown>;
  sendEvent(payload: RemoteSessionEventPayload): void | Promise<void>;
}

export interface RemoteExecutionHostOptions {
  stateDir: string;
  agentOverrides?: Record<string, string | string[]>;
  agentProcessEnv?: Record<string, string>;
  agentProcessEnvAllow?: readonly string[];
  agentProcessEnvBlock?: readonly string[];
  /** Secure default: deny every agent until the operator opts in. */
  allowRemoteExecution?: (agent: string) => boolean;
  transportFactory: (context: RemoteHostTransportContext) => {
    sendCall: RemoteHostTransportContext["sendCall"];
    sendEvent: RemoteHostTransportContext["sendEvent"];
  };
  maxSnapshotBytes?: number;
}

interface HostSession {
  leaseId: string;
  sourceInstanceId: string;
  sessionKey: string;
  agent: string;
  mirrorRoot: string;
  fsRoot: string;
  credentials: TaskCredentials;
  transport: ReturnType<RemoteExecutionHostOptions["transportFactory"]>;
  handle?: XacpxRuntimeSessionHandle;
  abort: AbortController;
  runId?: string;
  turn?: NativeAcpTurnHandle;
  seq: number;
  eventTail: Promise<void>;
  activeInteractionId?: string;
}

interface SnapshotEnvelope {
  files?: unknown;
  taskToken?: unknown;
}

/**
 * B-side managed host. One NativeAcpRuntime owns all lease-scoped sessions;
 * each session runs in an instruction-only shadow directory and receives
 * reverse fs/terminal handlers bound to its A-side workspace executor.
 */
export class RemoteExecutionHost {
  private readonly options: RemoteExecutionHostOptions;
  private readonly store: AcpSessionStore;
  private readonly registry: ReturnType<typeof createAgentRegistry>;
  private readonly runtime: NativeAcpRuntime;
  private readonly sessions = new Map<string, HostSession>();

  constructor(options: RemoteExecutionHostOptions) {
    this.options = options;
    this.store = new AcpSessionStore(path.join(options.stateDir, "sessions"));
    this.registry = createAgentRegistry({ overrides: options.agentOverrides });
    this.runtime = createNativeAcpRuntime({
      stateDir: options.stateDir,
      agentRegistry: this.registry,
      sessionStore: this.store,
      ...(options.agentProcessEnv ? { agentProcessEnv: options.agentProcessEnv } : {}),
      ...(options.agentProcessEnvAllow ? { agentProcessEnvAllow: options.agentProcessEnvAllow } : {}),
      ...(options.agentProcessEnvBlock ? { agentProcessEnvBlock: options.agentProcessEnvBlock } : {}),
      onPermissionRequest: (request) => this.handlePermission(request),
      clientFactory: (clientOptions) => this.createClient(clientOptions),
    });
  }

  private createClient(options: AcpClientOptions) {
    const session = [...this.sessions.values()].find((entry) => path.resolve(entry.fsRoot) === path.resolve(options.cwd));
    if (!session) throw new RemoteExecutionError("REMOTE_LEASE_NOT_FOUND", "No remote lease owns this shadow workspace");
    const transport = createRelayReverseTransport({
      leaseId: session.leaseId,
      sendCall: session.transport.sendCall,
    });
    return createAcpClient({
      ...options,
      fsHandler: createRemoteFsHandler(transport, { credentials: session.credentials }),
      terminalHandler: createRemoteTerminalHandler(transport, { credentials: session.credentials }),
    });
  }

  private assertAllowed(agent: string): void {
    if (!(this.options.allowRemoteExecution?.(agent) ?? false)) {
      throw new RemoteExecutionError("REMOTE_AGENT_NOT_ALLOWED", `Agent "${agent}" is not allowed for remote execution`);
    }
  }

  private sessionForAgentSession(sessionId: string): HostSession | undefined {
    return [...this.sessions.values()].find((session) => session.handle?.agentSessionId === sessionId);
  }

  private permissionResponse(
    request: RequestPermissionRequest,
    outcome: RuntimePermissionOutcome | { outcome: "selected"; optionId: string },
  ): RequestPermissionResponse {
    if (typeof outcome === "object") {
      return { outcome: { outcome: "selected", optionId: outcome.optionId } };
    }
    const decision = toUpstreamPermissionDecision(outcome, readOfferedPermissionOptions(request));
    return decision.outcome === "selected"
      ? { outcome: { outcome: "selected", optionId: decision.optionId } }
      : { outcome: { outcome: "cancelled" } };
  }

  /**
   * B-side permission transport only. A owns policy: every request goes back
   * over the lease so `autoDeny` / `escalate` / `defaultAction` and the exact
   * human route see the same decision a local session would.
   */
  private async handlePermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const session = this.sessionForAgentSession(request.sessionId);
    if (!session) return this.permissionResponse(request, "reject_once");
    const availableOutcomes = [...new Set(request.options.map((entry) => entry.kind))]
      .filter((kind): kind is "allow_once" | "allow_always" | "reject_once" | "reject_always" =>
        kind === "allow_once" || kind === "allow_always" || kind === "reject_once" || kind === "reject_always");
    // A question carries answers, not permission kinds. Send it even when no
    // kind matches; A recognizes it before policy and renders the answers.
    const question = isAgentInteractionQuestion(request);
    if (!question && availableOutcomes.length === 0) return this.permissionResponse(request, "reject_once");
    const requestId = `perm-${randomUUID()}`;
    const raw = request as unknown as Record<string, unknown>;
    const toolCall = request.toolCall as unknown as Record<string, unknown> | undefined;
    try {
      const result = await session.transport.sendCall({
        leaseId: session.leaseId,
        callId: requestId,
        method: "resolvePermissionRequest",
        params: {
          logicalSessionId: session.sessionKey,
          sessionKey: session.sessionKey,
          requestId,
          toolCallId: request.toolCall?.toolCallId ?? "",
          ...(request.toolCall?.title ? { title: request.toolCall.title } : {}),
          ...(request.toolCall?.kind ? { kind: request.toolCall.kind } : {}),
          ...(request.toolCall?.rawInput !== undefined ? { rawInput: request.toolCall.rawInput } : {}),
          raw,
          ...(toolCall?.input !== undefined ? { input: toolCall.input } : {}),
          ...(toolCall?.content !== undefined ? { content: toolCall.content } : {}),
          ...(raw.subject !== undefined ? { subject: raw.subject } : {}),
          ...(raw.description !== undefined ? { description: raw.description } : {}),
          ...(raw.inferredKind !== undefined ? { inferredKind: raw.inferredKind } : {}),
          policyGeneration: 0,
          workerGeneration: "remote",
          agentName: session.agent,
          ...(session.activeInteractionId ? { interactionId: session.activeInteractionId } : {}),
          availableOutcomes,
        },
      }) as { outcome?: unknown; optionId?: unknown } | undefined;
      const outcome = result?.outcome;
      if (outcome === "selected" && typeof result?.optionId === "string") {
        return this.permissionResponse(request, { outcome: "selected", optionId: result.optionId });
      }
      return this.permissionResponse(
        request,
        outcome === "allow_once" || outcome === "allow_always"
          || outcome === "reject_once" || outcome === "reject_always" || outcome === "cancel"
          ? outcome
          : "reject_once",
      );
    } catch {
      return this.permissionResponse(request, "reject_once");
    }
  }

  private async handleElicitation(
    session: HostSession,
    request: XacpxElicitationRequest,
    context: XacpxElicitationContext,
  ): Promise<XacpxElicitationResponse> {
    try {
      const result = await session.transport.sendCall({
        leaseId: session.leaseId,
        callId: `elicit-${randomUUID()}`,
        method: "resolveElicitationRequest",
        params: {
          logicalSessionId: session.sessionKey,
          sessionKey: session.sessionKey,
          promptRequestId: session.runId ?? "remote",
          elicitationRequestId: `elicit-${randomUUID()}`,
          ...(session.activeInteractionId ? { interactionId: session.activeInteractionId } : {}),
          agentName: session.agent,
          acpRequestId: context.requestId,
          request,
          workerGeneration: "remote",
        },
      }) as XacpxElicitationResponse | undefined;
      return result?.action === "accept" || result?.action === "decline" || result?.action === "cancel"
        ? result
        : { action: "cancel" };
    } catch {
      return { action: "cancel" };
    }
  }

  private shadowRoot(leaseId: string): string {
    const digest = createHash("sha256").update(leaseId).digest("hex").slice(0, 32);
    return path.join(this.options.stateDir, "shadows", digest);
  }

  private parseSnapshot(handoff: string | undefined, fsRoot: string): { snapshot: ProjectInstructionSnapshot; taskToken?: string } {
    if (!handoff) return { snapshot: { workspaceCwd: fsRoot, collectedAt: new Date().toISOString(), files: [], truncated: false } };
    let parsed: unknown;
    try {
      parsed = JSON.parse(handoff);
    } catch {
      return {
        snapshot: {
          workspaceCwd: fsRoot,
          collectedAt: new Date().toISOString(),
          files: [{ path: "REMOTE_HANDOFF.md", content: handoff, size: Buffer.byteLength(handoff) }],
          truncated: false,
        },
      };
    }
    const envelope = parsed as SnapshotEnvelope;
    if (!Array.isArray(envelope.files)) {
      return {
        snapshot: {
          workspaceCwd: fsRoot,
          collectedAt: new Date().toISOString(),
          files: [{ path: "REMOTE_HANDOFF.md", content: handoff, size: Buffer.byteLength(handoff) }],
          truncated: false,
        },
      };
    }
    const maxBytes = this.options.maxSnapshotBytes ?? 256 * 1024;
    let total = 0;
    const files: ProjectSnapshotFile[] = [];
    for (const candidate of envelope.files.slice(0, 16)) {
      if (!candidate || typeof candidate !== "object") continue;
      const file = candidate as Partial<ProjectSnapshotFile>;
      if (typeof file.path !== "string" || typeof file.content !== "string") continue;
      const size = Buffer.byteLength(file.content);
      if (size > 32 * 1024 || total + size > maxBytes) {
        throw new RemoteExecutionError("REMOTE_SNAPSHOT_TOO_LARGE", "Remote instruction snapshot exceeds the host limit");
      }
      total += size;
      files.push({ path: file.path, content: file.content, size });
    }
    return {
      snapshot: { workspaceCwd: fsRoot, collectedAt: new Date().toISOString(), files, truncated: false },
      ...(typeof envelope.taskToken === "string" && envelope.taskToken ? { taskToken: envelope.taskToken } : {}),
    };
  }

  async handleOpen(payload: RemoteSessionOpenPayload & { sourceInstanceId: string }): Promise<RemoteSessionOpenResult & { mirrorRoot: string }> {
    this.assertAllowed(payload.agent);
    const existing = this.sessions.get(payload.leaseId);
    if (existing) {
      if (existing.sourceInstanceId !== payload.sourceInstanceId) {
        throw new RemoteExecutionError("DELIVERY_DENIED", "Remote lease belongs to another source instance");
      }
      if (existing.handle) {
        return { sessionId: existing.handle.agentSessionId!, agent: payload.agent, mirrorRoot: existing.mirrorRoot };
      }
      throw new RemoteExecutionError("REMOTE_OPEN_IN_PROGRESS", "Remote lease is still opening");
    }
    const mirrorRoot = this.shadowRoot(payload.leaseId);
    const provisionalFsRoot = path.join(mirrorRoot, "fs");
    await mkdir(provisionalFsRoot, { recursive: true });
    const { snapshot, taskToken } = this.parseSnapshot(payload.handoff, provisionalFsRoot);
    const shadow = await materializeShadowWorkspace(mirrorRoot, snapshot);
    const credentials = { leaseId: payload.leaseId, taskToken: taskToken ?? randomUUID() };
    let session: HostSession;
    const transport = this.options.transportFactory({
      leaseId: payload.leaseId,
      sourceInstanceId: payload.sourceInstanceId,
      sendCall: (call) => session.transport.sendCall(call),
      sendEvent: (event) => session.transport.sendEvent(event),
    });
    session = {
      leaseId: payload.leaseId,
      sourceInstanceId: payload.sourceInstanceId,
      sessionKey: `remote:${payload.leaseId}`,
      agent: payload.agent,
      mirrorRoot,
      fsRoot: shadow.fsRoot,
      credentials,
      transport,
      abort: new AbortController(),
      seq: 0,
      eventTail: Promise.resolve(),
    };
    this.sessions.set(payload.leaseId, session);
    try {
      session.handle = await this.runtime.ensure({
        sessionKey: session.sessionKey,
        agent: payload.agent,
        cwd: session.fsRoot,
        ...(payload.agentSessionId ? { resumeSessionId: payload.agentSessionId } : {}),
        ...(payload.model ? { sessionOptions: { model: payload.model } } : {}),
      });
      if (payload.effort) await this.setEffort(session, payload.effort);
      return { sessionId: session.handle.agentSessionId!, agent: payload.agent, mirrorRoot };
    } catch (error) {
      if (session.handle) await this.runtime.close(session.handle, { discardPersistentState: true }).catch(() => {});
      this.sessions.delete(payload.leaseId);
      await rm(mirrorRoot, { recursive: true, force: true });
      throw error;
    }
  }

  private requireSession(leaseId: string): HostSession {
    const session = this.sessions.get(leaseId);
    if (!session) throw new RemoteExecutionError("REMOTE_LEASE_NOT_FOUND", `Unknown remote lease: ${leaseId}`);
    return session;
  }

  private emit(session: HostSession, event: XacpxRuntimeEvent | { type: "done"; result: XacpxTurnResult }): void {
    if (this.sessions.get(session.leaseId) !== session) return;
    const payload = encodeRemoteSessionEvent(session.leaseId, session.runId ?? "control", session.seq++, event);
    session.eventTail = session.eventTail.then(() => session.transport.sendEvent(payload));
  }

  async handlePrompt(payload: RemoteSessionPromptPayload): Promise<RemoteSessionPromptResult> {
    const session = this.requireSession(payload.leaseId);
    if (session.turn) throw new RemoteExecutionError("REMOTE_TURN_BUSY", "A remote turn is already running for this lease");
    if (payload.interactionId) session.activeInteractionId = payload.interactionId;
    else delete session.activeInteractionId;
    const runId = `run-${randomUUID()}`;
    session.runId = runId;
    session.seq = 0;
    session.abort = new AbortController();
    const turn = this.runtime.startTurn({
      handle: session.handle!,
      text: payload.text,
      signal: session.abort.signal,
      onElicitation: (request, context) => this.handleElicitation(session, request, context),
    });
    session.turn = turn;
    void this.driveTurn(session, turn);
    return { accepted: true, runId };
  }

  private async driveTurn(session: HostSession, turn: NativeAcpTurnHandle): Promise<void> {
    let result: XacpxTurnResult;
    try {
      // The runtime owns the durable transcript: it persists the turn's text,
      // reasoning and tool parts into the session store once the event stream
      // closes. Writing a second copy here raced that write (two read-modify-
      // writes on one record) and duplicated every turn in native history.
      for await (const event of turn.events) {
        this.emit(session, event);
      }
      result = await turn.result;
    } catch (error) {
      result = { status: "failed", error: { message: error instanceof Error ? error.message : String(error) } };
    }
    session.turn = undefined;
    this.emit(session, { type: "done", result });
  }

  async handleSetModel(payload: RemoteSessionSetModelPayload): Promise<{ ok: true }> {
    const session = this.requireSession(payload.leaseId);
    await this.preserveHistory(session, () => this.runtime.setModel(session.handle!, payload.model));
    return { ok: true };
  }

  private async preserveHistory(session: HostSession, operation: () => Promise<void>): Promise<void> {
    const before = await this.store.load(session.sessionKey);
    await operation();
    const after = await this.store.load(session.sessionKey);
    if (before && after && before.messages.length > 0) {
      await this.store.save({ ...after, messages: before.messages });
    }
  }

  private async setEffort(session: HostSession, effort: string): Promise<void> {
    await this.preserveHistory(session, async () => {
      await this.runtime.setConfigOption(session.handle!, "effort", effort);
    });
  }

  async handleSetEffort(payload: RemoteSessionSetEffortPayload): Promise<{ ok: true }> {
    await this.setEffort(this.requireSession(payload.leaseId), payload.effort);
    return { ok: true };
  }

  async handleCancel(payload: RemoteSessionCancelPayload): Promise<{ ok: true }> {
    const session = this.requireSession(payload.leaseId);
    if (payload.runId && payload.runId !== session.runId) return { ok: true };
    session.abort.abort();
    if (!session.turn) return { ok: true };
    try {
      await session.turn.cancel();
      return { ok: true };
    } catch (error) {
      if (payload.runId && session.runId !== payload.runId) return { ok: true };
      const cancelMessage = error instanceof Error ? error.message : String(error);
      let stopError: unknown;
      try {
        if (session.handle) await this.runtime.close(session.handle, { discardPersistentState: true });
        if (this.sessions.get(session.leaseId) === session) this.sessions.delete(session.leaseId);
        session.turn = undefined;
        await this.store.remove(session.sessionKey);
        await rm(session.mirrorRoot, { recursive: true, force: true }).catch(() => {});
      } catch (caught) {
        stopError = caught;
      }
      if (stopError !== undefined) {
        const stopMessage = stopError instanceof Error ? stopError.message : String(stopError);
        throw new RemoteExecutionError(
          "REMOTE_CANCEL_FAILED",
          `Run-scoped cancel failed (${cancelMessage}); old run could not be stopped (${stopMessage})`,
        );
      }
      throw new RemoteExecutionError(
        "REMOTE_CANCEL_FAILED",
        `Run-scoped cancel failed (${cancelMessage}); lease closed to stop the old run`,
      );
    }
  }

  async handleClose(payload: RemoteSessionClosePayload): Promise<{ ok: true }> {
    if (payload.release) return await this.handleRelease(payload);
    const session = this.sessions.get(payload.leaseId);
    if (!session) return { ok: true };
    this.sessions.delete(payload.leaseId);
    session.abort.abort();
    if (session.turn) await session.turn.cancel().catch(() => {});
    if (session.handle) await this.runtime.close(session.handle, { discardPersistentState: true }).catch(() => {});
    await this.store.remove(session.sessionKey);
    await rm(session.mirrorRoot, { recursive: true, force: true });
    return { ok: true };
  }

  async handleRelease(payload: RemoteSessionClosePayload): Promise<{ ok: true }> {
    const session = this.sessions.get(payload.leaseId);
    if (!session) return { ok: true };
    this.sessions.delete(payload.leaseId);
    session.abort.abort();
    if (session.turn) await session.turn.cancel().catch(() => {});
    if (session.handle) await this.runtime.close(session.handle).catch(() => {});
    await rm(session.mirrorRoot, { recursive: true, force: true });
    return { ok: true };
  }

  async handleReadModelCatalog(payload: RemoteModelCatalogReadPayload): Promise<RemoteModelCatalogResult> {
    this.assertAllowed(payload.agent);
    const session = this.sessions.get(payload.leaseId);
    const cwd = session?.fsRoot ?? path.join(this.options.stateDir, "inspect", createHash("sha256").update(payload.agent).digest("hex").slice(0, 16));
    await mkdir(cwd, { recursive: true });
    const command = this.registry.resolve(payload.agent);
    const argv = Array.isArray(command) ? [...command] : [command];
    const result = await inspectNativeAcpModels({
      agentCommand: argv,
      cwd,
      ...(this.options.agentProcessEnv ? { agentProcessEnv: this.options.agentProcessEnv } : {}),
      ...(this.options.agentProcessEnvAllow ? { agentProcessEnvAllow: this.options.agentProcessEnvAllow } : {}),
      ...(this.options.agentProcessEnvBlock ? { agentProcessEnvBlock: this.options.agentProcessEnvBlock } : {}),
    });
    if (!result.ok) {
      throw new RemoteExecutionError("REMOTE_MODEL_CATALOG_FAILED", result.message ?? "Model catalog is unavailable");
    }
    if (!result.models) {
      throw new RemoteExecutionError("REMOTE_MODEL_CATALOG_FAILED", "Model catalog is unavailable");
    }
    return {
      models: result.models.map((model) => ({ id: model.modelId, name: model.name })),
      efforts: result.efforts,
      ...(result.currentEffort !== undefined ? { currentEffort: result.currentEffort } : {}),
    };
  }

  async handleReadNativeHistory(payload: RemoteSessionNativeHistoryPayload): Promise<RemoteSessionNativeHistoryResult> {
    const session = this.requireSession(payload.leaseId);
    const record = await this.store.load(session.sessionKey);
    const messages = (record?.messages ?? []).slice(-(payload.limit ?? 100));
    return {
      messages: messages.map((message) => ({
        role: message.role,
        text: stripAgentHandoff(message.parts.filter((part) => part.type === "text").map((part) => String(part.text ?? "")).join("\n")),
        parts: message.parts.map((part) => ({ ...part, kind: part.type,
          ...(part.type === "text" && typeof part.text === "string" ? { text: stripAgentHandoff(part.text) } : {}),
        })),
      })),
    };
  }

  /** Hub disconnect hook: abort orphan turns and reclaim every bound lease. */
  async onSourceDisconnected(identity: { leaseId?: string; sourceInstanceId: string }): Promise<void> {
    const matches = [...this.sessions.values()].filter((session) =>
      (identity.leaseId !== undefined && session.leaseId === identity.leaseId)
      || (identity.leaseId === undefined && session.sourceInstanceId === identity.sourceInstanceId));
    for (const session of matches) {
      await this.handleClose({ leaseId: session.leaseId, targetInstanceId: "", sessionId: session.handle?.agentSessionId ?? "" });
    }
  }

  activeLeases(): number {
    return this.sessions.size;
  }

  async dispose(): Promise<void> {
    for (const session of [...this.sessions.values()]) {
      await this.handleClose({ leaseId: session.leaseId, targetInstanceId: "", sessionId: session.handle?.agentSessionId ?? "" });
    }
  }
}
