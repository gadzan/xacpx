import { randomUUID } from "node:crypto";

import {
  MSG,
  parseRemoteAgentsListResult,
  type RemoteExecCallPayload,
  type RemoteAgentsListResult,
  type RemoteModelCatalogResult,
  type RemoteSessionClosePayload,
  type RemoteSessionEventPayload,
  type RemoteSessionNativeHistoryResult,
  type RemoteSessionOpenPayload,
  type RemoteSessionOpenResult,
  type RemoteSessionPromptPayload,
  type RemoteSessionPromptResult,
} from "@ganglion/xacpx-relay-protocol";

import type {
  XacpxRuntimeEvent,
  XacpxTurnResult,
} from "../bridge/engine/runtime/runtime-contract";
import { collectProjectInstructionSnapshot } from "./project-snapshot";
import { WorkspacePathProjector } from "./path-projector";
import {
  createRelayExecutorDispatcher,
  parseRemoteExecCall,
  RemoteEventOrderer,
  type ProjectedRemoteEvent,
} from "./relay-tunnel-adapter";
import { ExecutorGate, RemoteWorkspaceExecutor, type ExecutorGatePolicy } from "./workspace-executor";
import { createTaskCredentials, type RemoteMethod, type TaskCredentials } from "./tunnel-protocol";
import type { RemoteSessionTransport } from "./remote-agent-contract";

export type { RemoteSessionTransport } from "./remote-agent-contract";

export interface RemoteSessionClientOptions {
  workspaceCwd: string;
  transport: RemoteSessionTransport;
  gatePolicy?: ExecutorGatePolicy;
  /** Optional local environment overlay for A-side terminal calls. */
  agentProcessEnv?: Record<string, string>;
  /** Permission/interaction reverse calls that are not filesystem/terminal RPCs. */
  onRemoteInteraction?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<unknown>;
  /** Owner authorization gate for reverse filesystem/terminal execution. */
  authorizeReverseExecution?: (request: {
    leaseId: string;
    targetInstanceId: string;
    method: string;
    params: Record<string, unknown>;
  }) => Promise<void> | void;
}

export interface RemotePromptTurn {
  runId: string;
  events: AsyncIterable<XacpxRuntimeEvent>;
  result: Promise<XacpxTurnResult>;
}

interface RunState {
  runId: string;
  events: XacpxRuntimeEvent[];
  waiters: Array<() => void>;
  result: Promise<XacpxTurnResult>;
  resolveResult: (result: XacpxTurnResult) => void;
  closed: boolean;
}

interface ClientSession {
  leaseId: string;
  targetInstanceId: string;
  sessionId: string;
  credentials: TaskCredentials;
  projector: WorkspacePathProjector;
  executor: RemoteWorkspaceExecutor;
  orderer: RemoteEventOrderer;
  pending: ProjectedRemoteEvent[];
  runs: Map<string, RunState>;
}

const REMOTE_EXECUTOR_METHODS = new Set([
  "fs/read_text_file", "fs/write_text_file", "terminal/create", "terminal/output",
  "terminal/wait_for_exit", "terminal/kill", "terminal/release",
]);

/** A-side remote session client owning the real workspace executor. */
export class RemoteSessionClient {
  private readonly options: RemoteSessionClientOptions;
  private readonly sessions = new Map<string, ClientSession>();
  private readonly unsubscribers: Array<() => void> = [];
  private interactionHandler: RemoteSessionClientOptions["onRemoteInteraction"];

  constructor(options: RemoteSessionClientOptions) {
    this.options = options;
    this.interactionHandler = options.onRemoteInteraction;
    this.unsubscribers.push(options.transport.onEvent((payload) => this.onEvent(payload)));
    this.unsubscribers.push(options.transport.onReverseCall((payload) => this.onReverseCall(payload)));
    if (options.transport.onDisconnect) {
      this.unsubscribers.push(options.transport.onDisconnect(() => this.clearSessions()));
    }
  }

  /** Transport adapters own the permission UI, so they can rebind it after construction. */
  setInteractionHandler(handler: RemoteSessionClientOptions["onRemoteInteraction"]): void {
    this.interactionHandler = handler;
  }

  async openSession(input: {
    targetInstanceId: string;
    agent: string;
    model?: string;
    effort?: string;
    agentSessionId?: string;
    workspaceCwd?: string;
  }): Promise<{ leaseId: string; sessionId: string; mirrorRoot: string }> {
    const workspaceCwd = input.workspaceCwd ?? this.options.workspaceCwd;
    const snapshot = await collectProjectInstructionSnapshot(workspaceCwd);
    const credentials = createTaskCredentials();
    // Only lightweight instruction files + the task credential cross the wire.
    // The real workspace path, environment, and Hub credentials never do.
    const handoff = JSON.stringify({
      collectedAt: snapshot.collectedAt,
      files: snapshot.files,
      taskToken: credentials.taskToken,
    });
    const payload: RemoteSessionOpenPayload = {
      leaseId: credentials.leaseId,
      targetInstanceId: input.targetInstanceId,
      agent: input.agent,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.agentSessionId ? { agentSessionId: input.agentSessionId } : {}),
      handoff,
    };
    const opened = await this.options.transport.request<RemoteSessionOpenResult & { mirrorRoot: string }>(
      MSG.remoteSessionOpen,
      payload,
    );
    const projector = new WorkspacePathProjector(workspaceCwd, opened.mirrorRoot);
    const executor = new RemoteWorkspaceExecutor({
      workspaceCwd,
      projector,
      ...(this.options.gatePolicy ? { gate: new ExecutorGate(this.options.gatePolicy) } : {}),
      ...(this.options.agentProcessEnv ? { agentProcessEnv: this.options.agentProcessEnv } : {}),
    });
    this.sessions.set(credentials.leaseId, {
      leaseId: credentials.leaseId,
      targetInstanceId: input.targetInstanceId,
      sessionId: opened.sessionId,
      credentials,
      projector,
      executor,
      orderer: new RemoteEventOrderer(),
      pending: [],
      runs: new Map(),
    });
    return { leaseId: credentials.leaseId, sessionId: opened.sessionId, mirrorRoot: opened.mirrorRoot };
  }

  private session(leaseId: string): ClientSession {
    const session = this.sessions.get(leaseId);
    if (!session) throw new Error(`Unknown local remote lease: ${leaseId}`);
    return session;
  }

  async prompt(leaseId: string, text: string, options: {
    interactionId?: string;
  } = {}): Promise<RemotePromptTurn> {
    const session = this.session(leaseId);
    const payload: RemoteSessionPromptPayload = {
      leaseId,
      targetInstanceId: session.targetInstanceId,
      sessionId: session.sessionId,
      text,
      ...(options.interactionId ? { interactionId: options.interactionId } : {}),
    };
    const accepted = await this.options.transport.request<RemoteSessionPromptResult>(MSG.remoteSessionPrompt, payload);
    const result = Promise.withResolvers<XacpxTurnResult>();
    const run: RunState = {
      runId: accepted.runId,
      events: [],
      waiters: [],
      result: result.promise,
      resolveResult: result.resolve,
      closed: false,
    };
    session.runs.set(run.runId, run);
    for (const event of session.pending.splice(0)) {
      if (event.runId === run.runId) this.applyEvent(session, run, event);
    }
    return { runId: run.runId, events: this.iterate(run), result: run.result };
  }

  private async *iterate(run: RunState): AsyncIterable<XacpxRuntimeEvent> {
    let index = 0;
    for (;;) {
      if (index < run.events.length) {
        yield run.events[index++]!;
        continue;
      }
      if (run.closed) return;
      await new Promise<void>((resolve) => run.waiters.push(resolve));
    }
  }

  private onEvent(payload: RemoteSessionEventPayload): boolean {
    const session = this.sessions.get(payload.leaseId);
    if (!session) return false;
    session.orderer.project(payload, (event) => {
      if (event.event.type === "closed") {
        for (const active of session.runs.values()) this.applyEvent(session, active, event);
        this.cleanup(session.leaseId);
        return;
      }
      const run = session.runs.get(event.runId);
      if (run) this.applyEvent(session, run, event);
      else session.pending.push(event);
      if (session.pending.length > 512) session.pending.shift();
    });
    return true;
  }

  private applyEvent(session: ClientSession, run: RunState, event: ProjectedRemoteEvent): void {
    if (event.event.type === "done") {
      run.resolveResult(event.event.result);
      run.closed = true;
    } else if (event.event.type === "closed") {
      run.resolveResult({ status: "cancelled", stopReason: "cancelled" });
      run.closed = true;
      this.cleanup(session.leaseId);
    } else {
      run.events.push(event.event);
    }
    for (const waiter of run.waiters.splice(0)) waiter();
  }

  private async onReverseCall(payload: RemoteExecCallPayload): Promise<unknown> {
    const parsed = parseRemoteExecCall(payload);
    if (!parsed) return undefined;
    const session = this.sessions.get(parsed.leaseId);
    if (!session) return undefined;
    if (!REMOTE_EXECUTOR_METHODS.has(parsed.method)) {
      if (!this.interactionHandler) {
        return { error: { code: "REMOTE_INTERACTION_UNSUPPORTED", message: `No local handler for ${parsed.method}` } };
      }
      return await this.interactionHandler({
        leaseId: parsed.leaseId,
        targetInstanceId: session.targetInstanceId,
        method: parsed.method,
        params: parsed.params,
      });
    }
    if (!this.options.authorizeReverseExecution) {
      throw new Error("REMOTE_REVERSE_EXECUTION_DENIED: reverse workspace execution is not authorized");
    }
    await this.options.authorizeReverseExecution({
      leaseId: parsed.leaseId,
      targetInstanceId: session.targetInstanceId,
      method: parsed.method,
      params: parsed.params,
    });
    let cached = this.dispatchers.get(session.leaseId);
    if (!cached) {
      cached = createRelayExecutorDispatcher(
        session.executor,
        session.credentials,
        (leaseId) => this.sessions.has(leaseId),
      );
      this.dispatchers.set(session.leaseId, cached);
    }
    const response = await cached.dispatch({
      version: 1,
      callId: parsed.callId,
      taskToken: session.credentials.taskToken,
      leaseId: parsed.leaseId,
      method: parsed.method as RemoteMethod,
      params: parsed.params,
    });
    if (!response.ok) {
      return { ...response, error: { ...response.error, message: await session.projector.anonymizeText(response.error.message) } };
    }
    if (parsed.method === "terminal/output") {
      const result = response.result as { output?: unknown } | null;
      if (result && typeof result.output === "string") {
        return { ...response, result: { ...result, output: await session.projector.anonymizeText(result.output) } };
      }
    }
    return response;
  }

  private readonly dispatchers = new Map<string, ReturnType<typeof createRelayExecutorDispatcher>>();

  async setModel(leaseId: string, model: string): Promise<{ ok: true }> {
    const session = this.session(leaseId);
    return await this.options.transport.request(MSG.remoteSessionSetModel, {
      leaseId, targetInstanceId: session.targetInstanceId, sessionId: session.sessionId, model,
    });
  }

  async setEffort(leaseId: string, effort: string): Promise<{ ok: true }> {
    const session = this.session(leaseId);
    return await this.options.transport.request(MSG.remoteSessionSetEffort, {
      leaseId, targetInstanceId: session.targetInstanceId, sessionId: session.sessionId, effort,
    });
  }

  async cancel(leaseId: string, runId?: string): Promise<{ ok: true }> {
    const session = this.session(leaseId);
    return await this.options.transport.request(MSG.remoteSessionCancel, {
      leaseId, targetInstanceId: session.targetInstanceId, sessionId: session.sessionId,
      ...(runId ? { runId } : {}),
    });
  }

  async readModelCatalog(leaseId: string, agent: string): Promise<RemoteModelCatalogResult> {
    const session = this.session(leaseId);
    return await this.options.transport.request(MSG.remoteModelCatalogRead, {
      leaseId, targetInstanceId: session.targetInstanceId, agent,
    });
  }

  /** Lease-free catalog probe routed to a target host; no agent session opens. */
  async readModelCatalogForTarget(targetInstanceId: string, agent: string): Promise<RemoteModelCatalogResult> {
    return await this.options.transport.request(MSG.remoteModelCatalogRead, {
      leaseId: `probe-${randomUUID()}`,
      targetInstanceId,
      agent,
      probe: true,
    });
  }

  async listAgents(targetInstanceId: string): Promise<RemoteAgentsListResult> {
    const result = await this.options.transport.request<unknown>(MSG.remoteAgentsList, { targetInstanceId });
    const parsed = parseRemoteAgentsListResult(result);
    if (!parsed) throw new Error("invalid remote agent directory response");
    return parsed;
  }

  async readNativeHistory(leaseId: string, limit = 100): Promise<RemoteSessionNativeHistoryResult> {
    const session = this.session(leaseId);
    return await this.options.transport.request(MSG.remoteSessionNativeHistory, {
      leaseId, targetInstanceId: session.targetInstanceId, sessionId: session.sessionId, limit,
    });
  }

  async closeSession(leaseId: string): Promise<void> {
    const session = this.sessions.get(leaseId);
    if (!session) return;
    const payload: RemoteSessionClosePayload = {
      leaseId,
      targetInstanceId: session.targetInstanceId,
      sessionId: session.sessionId,
    };
    try {
      await this.options.transport.request(MSG.remoteSessionClose, payload);
    } finally {
      this.cleanup(leaseId);
    }
  }

  async releaseSession(leaseId: string): Promise<void> {
    const session = this.sessions.get(leaseId);
    if (!session) return;
    try {
      await this.options.transport.request(MSG.remoteSessionClose, {
        leaseId,
        targetInstanceId: session.targetInstanceId,
        sessionId: session.sessionId,
        release: true,
      });
    } finally {
      this.cleanup(leaseId);
    }
  }

  private cleanup(leaseId: string): void {
    const session = this.sessions.get(leaseId);
    if (!session) return;
    session.executor.dispose();
    session.orderer.forget(leaseId);
    this.dispatchers.delete(leaseId);
    this.sessions.delete(leaseId);
    for (const run of session.runs.values()) {
      if (!run.closed) {
        run.resolveResult({ status: "cancelled", stopReason: "cancelled" });
        run.closed = true;
        for (const waiter of run.waiters.splice(0)) waiter();
      }
    }
  }

  activeLeases(): number {
    return this.sessions.size;
  }

  hasLease(leaseId: string): boolean {
    return this.sessions.has(leaseId);
  }

  dispose(): void {
    this.clearSessions();
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
  }

  private clearSessions(): void {
    for (const leaseId of [...this.sessions.keys()]) this.cleanup(leaseId);
  }
}
