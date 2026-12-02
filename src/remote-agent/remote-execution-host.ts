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
  XacpxRuntimeEvent,
  XacpxRuntimeSessionHandle,
  XacpxTurnResult,
} from "../bridge/engine/runtime/runtime-contract";
import { machineToolNameOf } from "../transport/machine-tool-name";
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
    const runId = `run-${randomUUID()}`;
    session.runId = runId;
    session.abort = new AbortController();
    const turn = this.runtime.startTurn({
      handle: session.handle!,
      text: payload.text,
      signal: session.abort.signal,
    });
    session.turn = turn;
    void this.driveTurn(session, payload.text, turn);
    return { accepted: true, runId };
  }

  private async driveTurn(session: HostSession, text: string, turn: NativeAcpTurnHandle): Promise<void> {
    const parts: AcpSessionMessagePart[] = [];
    let textOutput = "";
    let result: XacpxTurnResult;
    try {
      for await (const event of turn.events) {
        this.emit(session, event);
        if (event.type === "text_delta" && event.stream !== "thought") {
          textOutput += event.text;
          parts.push({ type: "text", text: event.text });
        } else if (event.type === "text_delta") {
          parts.push({ type: "reasoning", text: event.text });
        } else if (event.type === "tool_call") {
          parts.push({
            type: "tool",
            toolCallId: event.toolCallId,
            toolName: event.title ?? event.text,
            ...(machineToolNameOf({ rawInput: event.rawInput, rawOutput: event.rawOutput, _meta: (event as { _meta?: unknown })._meta })
              ? { machineToolName: machineToolNameOf({ rawInput: event.rawInput, rawOutput: event.rawOutput, _meta: (event as { _meta?: unknown })._meta }) } : {}),
            status: event.status,
            kind: event.kind,
            rawInput: event.rawInput,
            rawOutput: event.rawOutput,
            content: event.content,
            locations: event.locations,
          });
        }
      }
      result = await turn.result;
    } catch (error) {
      result = { status: "failed", error: { message: error instanceof Error ? error.message : String(error) } };
    }
    session.turn = undefined;
    try {
      if (this.sessions.get(session.leaseId) !== session) return;
      const record = await this.store.load(session.sessionKey);
      if (record) {
        await this.store.save({
          ...record,
          messages: [
            ...record.messages,
            { role: "user", parts: [{ type: "text", text }] },
            { role: "agent", parts: [{ type: "text", text: textOutput }, ...parts.filter((part) => part.type !== "text")] },
          ],
        });
      }
    } catch (error) {
      result = { status: "failed", error: { message: error instanceof Error ? error.message : String(error) } };
    }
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
    session.abort.abort();
    if (session.turn) await session.turn.cancel().catch(() => {});
    return { ok: true };
  }

  async handleClose(payload: RemoteSessionClosePayload): Promise<{ ok: true }> {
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
    });
    if (!result.ok) {
      throw new RemoteExecutionError("REMOTE_MODEL_CATALOG_FAILED", result.message ?? "Model catalog is unavailable");
    }
    if (!result.models) {
      throw new RemoteExecutionError("REMOTE_MODEL_CATALOG_FAILED", "Model catalog is unavailable");
    }
    return { models: result.models.map((model) => ({ id: model.modelId, name: model.name })) };
  }

  async handleReadNativeHistory(payload: RemoteSessionNativeHistoryPayload): Promise<RemoteSessionNativeHistoryResult> {
    const session = this.requireSession(payload.leaseId);
    const record = await this.store.load(session.sessionKey);
    const messages = (record?.messages ?? []).slice(-(payload.limit ?? 100));
    return {
      messages: messages.map((message) => ({
        role: message.role,
        text: message.parts.filter((part) => part.type === "text").map((part) => String(part.text ?? "")).join("\n"),
        parts: message.parts.map((part) => ({ ...part, kind: part.type })),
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
