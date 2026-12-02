import { randomUUID } from "node:crypto";

import { RequestError } from "@agentclientprotocol/sdk";

import type { AcpFsHandler, AcpTerminalHandler } from "../acp/acp-client";
import { RemoteWorkspaceExecutor } from "./workspace-executor";
import {
  IdempotencyCache,
  encodeRemoteRequest,
  type RemoteDispatchHandler,
  type RemoteMethod,
  type RemoteRequestEnvelope,
  type RemoteResponseEnvelope,
  type ReverseTransport,
  type TaskCredentials,
} from "./tunnel-protocol";

/**
 * Reverse-execution endpoints.
 *
 * - B side (agent host): `createRemoteFsHandler` / `createRemoteTerminalHandler`
 *   implement the exact `AcpClient` handler types, so they plug straight into
 *   `AcpClientOptions.fsHandler / terminalHandler`. The B side holds only the
 *   tunnel plus task credentials — never A-side paths or secrets.
 * - A side (control host): `createRemoteExecutorDispatcher` verifies the
 *   task token/lease, dedupes by `callId`, and routes onto a
 *   `RemoteWorkspaceExecutor`.
 */

export interface RemoteProxyOptions {
  credentials: TaskCredentials;
}

export interface RemoteDispatcherOptions {
  /** Expected single-task credentials; mismatches fail closed. */
  credentials: TaskCredentials;
  /** Bind one dispatcher to exactly one executor/lease. */
  executor?: RemoteWorkspaceExecutor;
  idempotencySize?: number;
}

export interface RemoteDispatcher {
  dispatch: RemoteDispatchHandler;
  stats(): { executed: number; deduplicated: number; rejected: number };
}

const PROTOCOL_MISMATCH_CODE = -32600;

function throwRemoteError(callId: string, error: { code: number; message: string }): never {
  const code = typeof error.code === "number" ? error.code : -32603;
  throw new RequestError(code, `Remote call ${callId} failed: ${error.message}`);
}

async function invokeRemote<T>(
  transport: ReverseTransport,
  credentials: TaskCredentials,
  method: RemoteMethod,
  params: Record<string, unknown>,
): Promise<T> {
  const envelope = encodeRemoteRequest(method, params, credentials);
  const response = await transport.send(envelope);
  if (response.callId !== envelope.callId) {
    throw new RequestError(PROTOCOL_MISMATCH_CODE, `Remote callId mismatch for ${method}`);
  }
  if (!response.ok) throwRemoteError(envelope.callId, response.error);
  return response.result as T;
}

/** B-side filesystem proxy: implements `AcpFsHandler` over the tunnel. */
export function createRemoteFsHandler(
  transport: ReverseTransport,
  options: RemoteProxyOptions,
): AcpFsHandler {
  return {
    readTextFile: (params) =>
      invokeRemote(transport, options.credentials, "fs/read_text_file", {
        path: params.path,
        ...(params.line !== undefined ? { line: params.line } : {}),
        ...(params.limit !== undefined ? { limit: params.limit } : {}),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
    writeTextFile: (params) =>
      invokeRemote(transport, options.credentials, "fs/write_text_file", {
        path: params.path,
        content: params.content,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
  };
}

/** B-side terminal proxy: implements `AcpTerminalHandler` over the tunnel. */
export function createRemoteTerminalHandler(
  transport: ReverseTransport,
  options: RemoteProxyOptions,
): AcpTerminalHandler {
  return {
    createTerminal: (params) =>
      invokeRemote(transport, options.credentials, "terminal/create", {
        command: params.command,
        ...(params.args !== undefined ? { args: params.args } : {}),
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.env !== undefined ? { env: params.env } : {}),
        ...(params.outputByteLimit !== undefined ? { outputByteLimit: params.outputByteLimit } : {}),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
    terminalOutput: (params) =>
      invokeRemote(transport, options.credentials, "terminal/output", {
        terminalId: params.terminalId,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
    waitForTerminalExit: (params) =>
      invokeRemote(transport, options.credentials, "terminal/wait_for_exit", {
        terminalId: params.terminalId,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
    killTerminal: (params) =>
      invokeRemote(transport, options.credentials, "terminal/kill", {
        terminalId: params.terminalId,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
    releaseTerminal: (params) =>
      invokeRemote(transport, options.credentials, "terminal/release", {
        terminalId: params.terminalId,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      }),
  };
}

function invalidEnvelope(callId: string, message: string): RemoteResponseEnvelope {
  return {
    version: 1,
    callId,
    ok: false,
    error: { code: PROTOCOL_MISMATCH_CODE, message },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A-side dispatcher: verify → dedupe → route onto the executor. */
export function createRemoteExecutorDispatcher(
  executor: RemoteWorkspaceExecutor,
  options: RemoteDispatcherOptions,
): RemoteDispatcher {
  const expected = options.credentials;
  const cache = new IdempotencyCache(options.idempotencySize ?? 500);
  let executed = 0;
  let deduplicated = 0;
  let rejected = 0;

  const dispatch: RemoteDispatchHandler = async (
    envelope: RemoteRequestEnvelope,
  ): Promise<RemoteResponseEnvelope> => {
    const callId = typeof envelope?.callId === "string" && envelope.callId
      ? envelope.callId
      : randomUUID();
    if (envelope?.version !== 1 || typeof envelope?.method !== "string" || !isRecord(envelope?.params)) {
      rejected += 1;
      return invalidEnvelope(callId, "Malformed remote envelope");
    }
    if (envelope.taskToken !== expected.taskToken || envelope.leaseId !== expected.leaseId) {
      rejected += 1;
      return {
        version: 1,
        callId,
        ok: false,
        error: { code: -32602, message: "Remote task credentials rejected" },
      };
    }
    const cached = cache.get(envelope.callId);
    if (cached) {
      deduplicated += 1;
      return cached;
    }
    let result: unknown;
    try {
      result = await routeMethod(executor, envelope.method, envelope.params);
    } catch (error) {
      rejected += 1;
      const response: RemoteResponseEnvelope = {
        version: 1,
        callId: envelope.callId,
        ok: false,
        error: {
          code: error instanceof RequestError ? error.code : -32603,
          message: error instanceof Error ? error.message : String(error),
        },
      };
      // Cache terminal-create failures too? No — only successes and
      // fail-closed rejections are safe to replay; spawn errors may be
      // transient, so let a retried callId re-execute. Rejections above are
      // deterministic (gate/boundary), hence replayable.
      cache.set(envelope.callId, response);
      return response;
    }
    executed += 1;
    const response: RemoteResponseEnvelope = { version: 1, callId: envelope.callId, ok: true, result };
    cache.set(envelope.callId, response);
    return response;
  };

  return {
    dispatch,
    stats: () => ({ executed, deduplicated, rejected }),
  };
}

async function routeMethod(
  executor: RemoteWorkspaceExecutor,
  method: RemoteMethod,
  params: Record<string, unknown>,
): Promise<unknown> {
  switch (method) {
    case "fs/read_text_file": {
      if (typeof params.path !== "string") throw new RequestError(-32602, "fs/read_text_file requires a string path");
      return await executor.readTextFile({
        path: params.path,
        ...(typeof params.line === "number" ? { line: params.line } : {}),
        ...(typeof params.limit === "number" ? { limit: params.limit } : {}),
      });
    }
    case "fs/write_text_file": {
      if (typeof params.path !== "string") throw new RequestError(-32602, "fs/write_text_file requires a string path");
      if (typeof params.content !== "string") {
        throw new RequestError(-32602, "fs/write_text_file requires string content");
      }
      return await executor.writeTextFile({ path: params.path, content: params.content });
    }
    case "terminal/create": {
      if (typeof params.command !== "string" || !params.command) {
        throw new RequestError(-32602, "terminal/create requires a command");
      }
      return await executor.createTerminal({
        command: params.command,
        ...(Array.isArray(params.args) ? { args: params.args as string[] } : {}),
        ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
        ...(Array.isArray(params.env) ? { env: params.env as Array<{ name: string; value: string }> } : {}),
        ...(typeof params.outputByteLimit === "number" ? { outputByteLimit: params.outputByteLimit } : {}),
      });
    }
    case "terminal/output": {
      if (typeof params.terminalId !== "string") throw new RequestError(-32602, "terminal/output requires a terminalId");
      return executor.terminalOutput({ terminalId: params.terminalId });
    }
    case "terminal/wait_for_exit": {
      if (typeof params.terminalId !== "string") {
        throw new RequestError(-32602, "terminal/wait_for_exit requires a terminalId");
      }
      return await executor.waitForTerminalExit({ terminalId: params.terminalId });
    }
    case "terminal/kill": {
      if (typeof params.terminalId !== "string") throw new RequestError(-32602, "terminal/kill requires a terminalId");
      return executor.killTerminal({ terminalId: params.terminalId });
    }
    case "terminal/release": {
      if (typeof params.terminalId !== "string") {
        throw new RequestError(-32602, "terminal/release requires a terminalId");
      }
      return executor.releaseTerminal({ terminalId: params.terminalId });
    }
    default:
      throw new RequestError(PROTOCOL_MISMATCH_CODE, `Unknown remote method: ${String(method)}`);
  }
}
