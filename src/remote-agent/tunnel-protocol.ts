import { randomUUID } from "node:crypto";

/**
 * Transport-agnostic reverse-execution contract between the B-side agent host
 * and the A-side workspace executor.
 *
 * The B side only holds a `ReverseTransport` plus task credentials; it never
 * sees A-side paths, Hub credentials, or environment variables. Any duplex
 * byte stream (Relay Hub, stdio, in-memory loopback for tests) can carry
 * these envelopes; only the `ReverseTransport.send` implementation changes.
 */

export const REMOTE_PROTOCOL_VERSION = 1 as const;

export type RemoteMethod =
  | "fs/read_text_file"
  | "fs/write_text_file"
  | "terminal/create"
  | "terminal/output"
  | "terminal/wait_for_exit"
  | "terminal/kill"
  | "terminal/release";

export interface TaskCredentials {
  /** Random per-task token; every envelope must carry it. */
  taskToken: string;
  /** Random per-executor-binding lease; rotated when the executor rebinds. */
  leaseId: string;
}

export interface RemoteRequestEnvelope {
  version: typeof REMOTE_PROTOCOL_VERSION;
  callId: string;
  taskToken: string;
  leaseId: string;
  method: RemoteMethod;
  params: Record<string, unknown>;
}

export type RemoteResponseEnvelope =
  | { version: typeof REMOTE_PROTOCOL_VERSION; callId: string; ok: true; result: unknown }
  | {
      version: typeof REMOTE_PROTOCOL_VERSION;
      callId: string;
      ok: false;
      error: { code: number; message: string };
    };

export interface ReverseTransport {
  send(envelope: RemoteRequestEnvelope): Promise<RemoteResponseEnvelope>;
}

export type RemoteDispatchHandler = (
  envelope: RemoteRequestEnvelope,
) => Promise<RemoteResponseEnvelope>;

/** Mint fresh single-task credentials (token + lease). */
export function createTaskCredentials(): TaskCredentials {
  return { taskToken: randomUUID(), leaseId: randomUUID() };
}

/** Build a protocol envelope from method params and task credentials. */
export function encodeRemoteRequest(
  method: RemoteMethod,
  params: Record<string, unknown>,
  credentials: TaskCredentials,
  callId: string = randomUUID(),
): RemoteRequestEnvelope {
  return {
    version: REMOTE_PROTOCOL_VERSION,
    callId,
    taskToken: credentials.taskToken,
    leaseId: credentials.leaseId,
    method,
    params,
  };
}

/** Bounded callId → response cache giving at-most-once dispatch semantics. */
export class IdempotencyCache {
  private readonly entries = new Map<string, RemoteResponseEnvelope>();
  private readonly maxSize: number;

  constructor(maxSize = 500) {
    this.maxSize = Math.max(1, Math.floor(maxSize));
  }

  get(callId: string): RemoteResponseEnvelope | undefined {
    return this.entries.get(callId);
  }

  set(callId: string, response: RemoteResponseEnvelope): void {
    if (!this.entries.has(callId) && this.entries.size >= this.maxSize) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(callId, response);
  }

  get size(): number {
    return this.entries.size;
  }
}

/**
 * In-memory loopback transport for tests: B-side `send` calls land directly
 * on the A-side dispatcher with no serialization boundary.
 */
export function createLoopbackTransport(handler: RemoteDispatchHandler): ReverseTransport {
  return {
    send: (envelope) => handler(envelope),
  };
}
