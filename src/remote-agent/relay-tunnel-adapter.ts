import { RequestError } from "@agentclientprotocol/sdk";
import {
  MSG,
  isErrorPayload,
  parseRemoteExecCallPayload,
  parseRemoteSessionEventPayload,
  type RemoteExecCallPayload,
  type RemoteSessionEventPayload,
} from "@ganglion/xacpx-relay-protocol";

import { machineToolNameOf } from "../transport/machine-tool-name";
import type { XacpxRuntimeEvent, XacpxTurnResult } from "../bridge/engine/runtime/runtime-contract";
import {
  createRemoteExecutorDispatcher,
  type RemoteDispatcher,
} from "./remote-handlers";
import { RemoteWorkspaceExecutor } from "./workspace-executor";
import type {
  RemoteRequestEnvelope,
  RemoteResponseEnvelope,
  ReverseTransport,
  TaskCredentials,
} from "./tunnel-protocol";

export type RemoteSessionCall = (
  payload: RemoteExecCallPayload,
) => Promise<unknown>;

/** B-side ReverseTransport over PR #651's reverse exec RPC. */
export function createRelayReverseTransport(options: {
  leaseId: string;
  sendCall: RemoteSessionCall;
}): ReverseTransport {
  return {
    async send(envelope: RemoteRequestEnvelope): Promise<RemoteResponseEnvelope> {
      if (envelope.leaseId !== options.leaseId) {
        return { version: 1, callId: envelope.callId, ok: false, error: { code: -32602, message: "Reverse transport lease mismatch" } };
      }
      let response: unknown;
      try {
        response = await options.sendCall({
          leaseId: envelope.leaseId,
          callId: envelope.callId,
          method: envelope.method,
          params: envelope.params,
        });
      } catch (error) {
        return {
          version: 1,
          callId: envelope.callId,
          ok: false,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        };
      }
      if (isErrorPayload(response)) {
        return {
          version: 1,
          callId: envelope.callId,
          ok: false,
          error: { code: -32602, message: `${response.error.code}: ${response.error.message}` },
        };
      }
      if (!response || typeof response !== "object") {
        return { version: 1, callId: envelope.callId, ok: false, error: { code: -32603, message: "Malformed reverse response" } };
      }
      const candidate = response as Partial<RemoteResponseEnvelope>;
      if (candidate.callId !== envelope.callId || typeof candidate.ok !== "boolean") {
        return { version: 1, callId: envelope.callId, ok: false, error: { code: -32603, message: "Reverse response callId mismatch" } };
      }
      return candidate as RemoteResponseEnvelope;
    },
  };
}

export interface ProjectedRemoteEvent {
  leaseId: string;
  runId: string;
  seq: number;
  event: XacpxRuntimeEvent | { type: "done"; result: XacpxTurnResult } | { type: "closed"; reason?: string };
}

export type RemoteToolEvent = Extract<XacpxRuntimeEvent, { type: "tool_call" }> & {
  machineToolName?: string;
};

function encodeEvent(event: XacpxRuntimeEvent | { type: "done"; result: XacpxTurnResult }): RemoteSessionEventPayload["event"] {
  if (event.type === "text_delta") return { type: "text", text: JSON.stringify(event) };
  if (event.type === "tool_call") return { type: "tool_call", text: JSON.stringify(event) };
  if (event.type === "status") return { type: "status", text: JSON.stringify(event) };
  if (event.type === "done") return { type: "done", text: JSON.stringify(event) };
  return { type: "error", text: JSON.stringify(event) };
}

/** Serialize a runtime event without dropping provider tool identity fields. */
export function encodeRemoteSessionEvent(
  leaseId: string,
  runId: string,
  seq: number,
  event: XacpxRuntimeEvent | { type: "done"; result: XacpxTurnResult },
): RemoteSessionEventPayload {
  return { leaseId, runId, seq, event: encodeEvent(event) };
}

export function decodeRemoteSessionEvent(payload: RemoteSessionEventPayload): ProjectedRemoteEvent {
  if (payload.event.type === "closed") {
    return { leaseId: payload.leaseId, runId: payload.runId, seq: payload.seq, event: { type: "closed", reason: payload.event.reason } };
  }
  if (!payload.event.text) {
    throw new RequestError(-32602, `Remote ${payload.event.type} event is missing its payload`);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(payload.event.text);
  } catch {
    throw new RequestError(-32602, "Remote event payload is not valid JSON");
  }
  if (!decoded || typeof decoded !== "object") throw new RequestError(-32602, "Remote event payload must be an object");
  const event = decoded as XacpxRuntimeEvent | { type: "done"; result: XacpxTurnResult };
  if (payload.event.type === "tool_call" && event.type === "tool_call") {
    const machineToolName = machineToolNameOf({
      rawInput: event.rawInput,
      rawOutput: event.rawOutput,
      _meta: (event as { _meta?: unknown })._meta,
    });
    return { leaseId: payload.leaseId, runId: payload.runId, seq: payload.seq, event: { ...event, ...(machineToolName ? { machineToolName } : {}) } };
  }
  if (payload.event.type === "done" && event.type !== "done") {
    throw new RequestError(-32602, "Remote done event has a mismatched payload");
  }
  return { leaseId: payload.leaseId, runId: payload.runId, seq: payload.seq, event };
}

/** Per-(lease,run) sequence projector: duplicates ignored, gaps buffered. */
export class RemoteEventOrderer {
  private readonly nextSeq = new Map<string, number>();
  private readonly buffered = new Map<string, ProjectedRemoteEvent[]>();

  project(payload: RemoteSessionEventPayload, emit: (event: ProjectedRemoteEvent) => void): void {
    const key = `${payload.leaseId}\u0000${payload.runId}`;
    const expected = this.nextSeq.get(key) ?? 0;
    if (payload.seq < expected) return;
    if (payload.seq > expected) {
      const queue = this.buffered.get(key) ?? [];
      if (queue.length >= 256) throw new RequestError(-32602, "Remote event reorder buffer overflow");
      if (!queue.some((entry) => entry.seq === payload.seq)) queue.push({ ...decodeRemoteSessionEvent(payload) });
      queue.sort((left, right) => left.seq - right.seq);
      this.buffered.set(key, queue);
      return;
    }
    emit(decodeRemoteSessionEvent(payload));
    this.nextSeq.set(key, expected + 1);
    const queue = this.buffered.get(key) ?? [];
    while (queue[0]?.seq === this.nextSeq.get(key)) {
      emit(queue.shift()!);
      this.nextSeq.set(key, this.nextSeq.get(key)! + 1);
    }
    if (queue.length === 0) this.buffered.delete(key);
  }

  forget(leaseId: string): void {
    for (const key of [...this.nextSeq.keys(), ...this.buffered.keys()]) {
      if (key.startsWith(`${leaseId}\u0000`)) {
        this.nextSeq.delete(key);
        this.buffered.delete(key);
      }
    }
  }
}

/** A-side lease-checked wrapper around the existing idempotent executor dispatcher. */
export function createRelayExecutorDispatcher(
  executor: RemoteWorkspaceExecutor,
  credentials: TaskCredentials,
  isActive: (leaseId: string) => boolean,
): RemoteDispatcher {
  const dispatcher = createRemoteExecutorDispatcher(executor, { credentials });
  return {
    stats: dispatcher.stats,
    dispatch: async (envelope) => {
      if (envelope.leaseId !== credentials.leaseId || !isActive(envelope.leaseId)) {
        return { version: 1, callId: envelope.callId, ok: false, error: { code: -32602, message: "Remote lease is no longer active" } };
      }
      return await dispatcher.dispatch(envelope);
    },
  };
}

export function remoteRequestType(type: string): boolean {
  return type === MSG.remoteExecCall || type === MSG.remoteSessionEvent;
}

export function parseRemoteExecCall(payload: unknown): RemoteExecCallPayload | null {
  return parseRemoteExecCallPayload(payload);
}
