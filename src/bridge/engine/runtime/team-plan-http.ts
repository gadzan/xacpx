import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import {
  handleTeamPlanMcpMessage,
  type TeamPlanMcpResponse,
  type TeamPlanSessionBinding,
} from "./team-plan";

/** Local loopback MCP endpoint bound to one Lead session's plan receiver. */
export interface TeamPlanHttpEndpoint {
  /** Loopback URL (127.0.0.1, ephemeral port) for ACP `McpServerHttp`. */
  readonly url: string;
  /** Per-session auth header for the ACP session request; never persisted. */
  readonly headers: Array<{ name: string; value: string }>;
  close(): Promise<void>;
}

export interface CreateTeamPlanHttpEndpointInput {
  binding: TeamPlanSessionBinding;
  sessionKey: string;
  isActive: () => boolean;
  signal?: AbortSignal;
}

const AUTH_HEADER = "x-xacpx-team-plan";
const MAX_BODY_BYTES = 256 * 1024;

type JsonRpcId = string | number | null;

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function writeStatus(res: ServerResponse, status: number, message: string): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(message);
}

function authorized(req: IncomingMessage, credential: string): boolean {
  const raw = req.headers[AUTH_HEADER];
  const supplied = Array.isArray(raw) ? raw[0] : raw;
  if (typeof supplied !== "string") return false;
  const expected = Buffer.from(credential);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk: Buffer | string) => {
      if (failed) return;
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        failed = true;
        reject(new Error("body_too_large"));
        req.resume();
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => {
      if (!failed) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => {
      if (!failed) reject(error);
    });
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

async function handleMessage(
  raw: unknown,
  input: CreateTeamPlanHttpEndpointInput,
):
  Promise<{ kind: "notification" } | { kind: "response"; id: JsonRpcId; response: TeamPlanMcpResponse } | { kind: "invalid"; id: JsonRpcId | undefined; code: number; message: string }> {
  if (!isRecord(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string" || raw.method.length === 0) {
    return { kind: "invalid", id: undefined, code: -32600, message: "invalid JSON-RPC request" };
  }
  const hasId = Object.hasOwn(raw, "id");
  const id = hasId ? raw.id : undefined;
  if (hasId && !isJsonRpcId(id)) {
    return { kind: "invalid", id: undefined, code: -32600, message: "invalid JSON-RPC id" };
  }
  if (!hasId) return { kind: "notification" };
  if (raw.params !== undefined && raw.params !== null && !isRecord(raw.params)) {
    return { kind: "invalid", id: id as JsonRpcId, code: -32602, message: "params must be an object or null" };
  }
  const response = await handleTeamPlanMcpMessage({
    request: {
      method: raw.method,
      ...(raw.params !== undefined ? { params: raw.params as Record<string, unknown> | null } : {}),
    },
    sessionKey: input.sessionKey,
    binding: input.binding,
    isActive: input.isActive,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { kind: "response", id: id as JsonRpcId, response };
}

function toJsonRpcResult(id: JsonRpcId, response: TeamPlanMcpResponse): Record<string, unknown> {
  if ("error" in response) {
    return { jsonrpc: "2.0", id, error: response.error };
  }
  return { jsonrpc: "2.0", id, result: response.result };
}

/**
 * Starts a narrow, authenticated, loopback-only MCP endpoint for one Lead
 * session. It exposes only the structured plan handler; there is no generic
 * command execution, no kernel registry exposure, and no persisted credential.
 */
export async function createTeamPlanHttpEndpoint(
  input: CreateTeamPlanHttpEndpointInput,
): Promise<TeamPlanHttpEndpoint> {
  const credential = randomBytes(32).toString("base64url");
  let closePromise: Promise<void> | undefined;
  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (!authorized(req, credential)) {
          writeStatus(res, 401, "unauthorized");
          return;
        }
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (pathname !== "/mcp") {
          writeStatus(res, 404, "not found");
          return;
        }
        if (req.method !== "POST") {
          res.setHeader("Allow", "POST");
          writeStatus(res, 405, "method not allowed");
          return;
        }
        let text: string;
        try {
          text = await readBody(req);
        } catch (error) {
          if (error instanceof Error && error.message === "body_too_large") {
            writeStatus(res, 413, "payload too large");
            return;
          }
          writeStatus(res, 400, "bad request");
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          writeJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
          return;
        }
        if (Array.isArray(parsed)) {
          if (parsed.length === 0) {
            writeJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "empty batch" } });
            return;
          }
          const outcomes = await Promise.all(parsed.map((message) => handleMessage(message, input)));
          const responses = outcomes.flatMap((outcome) => {
            if (outcome.kind === "response") return [toJsonRpcResult(outcome.id, outcome.response)];
            if (outcome.kind === "invalid") {
              return [{ jsonrpc: "2.0", id: outcome.id ?? null, error: { code: outcome.code, message: outcome.message } }];
            }
            return [];
          });
          if (responses.length === 0) {
            res.writeHead(202);
            res.end();
            return;
          }
          writeJson(res, 200, responses);
          return;
        }
        const outcome = await handleMessage(parsed, input);
        if (outcome.kind === "notification") {
          res.writeHead(202);
          res.end();
          return;
        }
        if (outcome.kind === "invalid") {
          writeJson(res, 200, { jsonrpc: "2.0", id: outcome.id ?? null, error: { code: outcome.code, message: outcome.message } });
          return;
        }
        writeJson(res, 200, toJsonRpcResult(outcome.id, outcome.response));
      } catch {
        if (!res.headersSent) {
          writeStatus(res, 500, "internal error");
        } else if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("team plan HTTP endpoint did not bind to a loopback port");
  }
  server.unref?.();

  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    return closePromise;
  };

  if (input.signal) {
    if (input.signal.aborted) {
      await close();
    } else {
      input.signal.addEventListener("abort", () => { void close(); }, { once: true });
    }
  }

  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    headers: [{ name: "X-Xacpx-Team-Plan", value: credential }],
    close,
  };
}

