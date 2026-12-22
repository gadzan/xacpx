import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { TeamToolName, TeamToolsSessionBinding } from "../bridge/engine/runtime/team-tools";

/** Local loopback MCP endpoint bound to one Lead session's team tools. */
export interface TeamToolsHttpEndpoint {
  /** Loopback URL (127.0.0.1, ephemeral port) for ACP `McpServerHttp`. */
  readonly url: string;
  /** Per-session auth header for the ACP session request; never persisted. */
  readonly headers: Array<{ name: string; value: string }>;
  close(): Promise<void>;
}

export interface CreateTeamToolsHttpEndpointInput {
  binding: TeamToolsSessionBinding;
  signal?: AbortSignal;
}

const AUTH_HEADER = "x-xacpx-team-tools";
const MAX_BODY_BYTES = 256 * 1024;
const TEAM_TOOLS = new Set<TeamToolName>([
  "list_members",
  "create_worker",
  "attach_partner",
  "send_to_member",
  "read_member",
]);

const TOOL_DEFINITIONS = [
  {
    name: "list_members",
    description: "List this Lead's visible team members and recent task dispatches.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "create_worker",
    description: "Create a new visible worker conversation in this Lead's workspace and add it to the team. Returns the new member and thread ids.",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string", description: "Optional human-readable worker name." },
        agent: { type: "string", description: "Optional configured agent name. Omit to use the Lead's agent or first available." },
        model: { type: "string", description: "Optional model override." },
        effort: { type: "string", description: "Optional effort override." },
        roleTemplateId: { type: "string", maxLength: 200, description: "Optional built-in or custom role template id. Omit for a free worker." },
        roleName: { type: "string", maxLength: 100, description: "Optional role name override or inline role name." },
        rolePrompt: { type: "string", maxLength: 8000, description: "Optional role prompt override or inline prompt." },
        readOnly: { type: "boolean", description: "Optional read-only override or inline role flag." },
        memberInstanceId: { type: "string", maxLength: 200, description: "Optional target instance id for a member on another paired machine; omit for local." },
        workspaceId: { type: "string", maxLength: 200, description: "Optional target workspace id on the remote instance; only valid with memberInstanceId." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "attach_partner",
    description: "Attach an existing local conversation as a partner in this team. Only session or direct threads not already bound to another Lead can be attached.",
    inputSchema: {
      type: "object",
      properties: {
        memberThreadId: { type: "string", description: "Existing thread id to attach (local unless memberInstanceId is supplied)." },
        memberInstanceId: { type: "string", maxLength: 200, description: "Optional target instance id where memberThreadId lives; omit for local." },
        label: { type: "string", description: "Optional display label." },
        roleTemplateId: { type: "string", maxLength: 200, description: "Optional built-in or custom role template id." },
        roleName: { type: "string", maxLength: 100, description: "Optional role name override or inline role name." },
        rolePrompt: { type: "string", maxLength: 8000, description: "Optional role prompt override or inline prompt." },
        readOnly: { type: "boolean", description: "Optional read-only override or inline role flag." },
      },
      required: ["memberThreadId"],
      additionalProperties: false,
    },
  },
  {
    name: "send_to_member",
    description: "Send a directed task message to one team member. Pass the current memberThreadId and message text; the call returns immediately with a dispatch receipt whose status updates as the member works.",
    inputSchema: {
      type: "object",
      properties: {
        memberThreadId: { type: "string", description: "Member thread id from list_members or create_worker." },
        text: { type: "string", description: "Task or message for the member." },
      },
      required: ["memberThreadId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "read_member",
    description: "Read recent events, dispatch receipts, and active turn state for one team member.",
    inputSchema: {
      type: "object",
      properties: {
        memberThreadId: { type: "string", description: "Member thread id to read." },
        afterSeq: { type: "integer", minimum: 0, description: "Return events after this sequence number." },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum number of events to return." },
      },
      required: ["memberThreadId"],
      additionalProperties: false,
    },
  },
] as const;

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

interface JsonRpcErrorShape {
  code: number;
  message: string;
  data?: unknown;
}

type McpResult =
  | { kind: "notification" }
  | { kind: "result"; id: JsonRpcId; result: unknown }
  | { kind: "error"; id: JsonRpcId; error: JsonRpcErrorShape };

function toolInputError(message: string): never {
  throw new RpcError("team-tool-invalid", message);
}

function validateToolArgs(name: TeamToolName, raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) toolInputError("tool arguments must be an object");
  const args = raw;
  const allow = (keys: readonly string[]): void => {
    for (const key of Object.keys(args)) {
      if (!keys.includes(key)) toolInputError(`unexpected argument: ${key}`);
    }
  };
  const optionalString = (key: string): void => {
    if (args[key] !== undefined && typeof args[key] !== "string") toolInputError(`${key} must be a string`);
  };
  const requiredString = (key: string): void => {
    if (typeof args[key] !== "string" || !(args[key] as string).trim()) toolInputError(`${key} must be a non-empty string`);
  };
  const optionalRoleFields = (): void => {
    if (args.roleTemplateId !== undefined) {
      if (typeof args.roleTemplateId !== "string" || !args.roleTemplateId.trim() || args.roleTemplateId.length > 200) {
        toolInputError("roleTemplateId must be a non-empty string up to 200 characters");
      }
    }
    if (args.roleName !== undefined) {
      if (typeof args.roleName !== "string" || !args.roleName.trim() || args.roleName.length > 100) {
        toolInputError("roleName must be a non-empty string up to 100 characters");
      }
    }
    if (args.rolePrompt !== undefined) {
      if (typeof args.rolePrompt !== "string" || !args.rolePrompt.trim() || args.rolePrompt.length > 8_000) {
        toolInputError("rolePrompt must be a non-empty string up to 8000 characters");
      }
    }
    if (args.readOnly !== undefined && typeof args.readOnly !== "boolean") {
      toolInputError("readOnly must be a boolean");
    }
  };
  if (name === "list_members") {
    allow([]);
  } else if (name === "create_worker") {
    allow([
      "label", "agent", "model", "effort", "roleTemplateId", "roleName", "rolePrompt",
      "readOnly", "memberInstanceId", "workspaceId",
    ]);
    optionalString("label");
    optionalString("agent");
    optionalString("model");
    optionalString("effort");
    optionalString("memberInstanceId");
    optionalString("workspaceId");
    optionalRoleFields();
  } else if (name === "attach_partner") {
    allow(["memberThreadId", "label", "roleTemplateId", "roleName", "rolePrompt", "readOnly", "memberInstanceId"]);
    requiredString("memberThreadId");
    optionalString("label");
    optionalString("memberInstanceId");
    optionalRoleFields();
  } else if (name === "send_to_member") {
    allow(["memberThreadId", "text"]);
    requiredString("memberThreadId");
    requiredString("text");
  } else if (name === "read_member") {
    allow(["memberThreadId", "afterSeq", "limit"]);
    requiredString("memberThreadId");
    if (args.afterSeq !== undefined && (typeof args.afterSeq !== "number" || !Number.isSafeInteger(args.afterSeq) || args.afterSeq < 0)) {
      toolInputError("afterSeq must be a non-negative integer");
    }
    if (args.limit !== undefined && (typeof args.limit !== "number" || !Number.isSafeInteger(args.limit) || args.limit < 1 || args.limit > 200)) {
      toolInputError("limit must be an integer between 1 and 200");
    }
  }
  return args;
}

async function handleMessage(raw: unknown, binding: TeamToolsSessionBinding): Promise<McpResult> {
  if (!isRecord(raw)) {
    return { kind: "error", id: null, error: { code: -32600, message: "invalid JSON-RPC request" } };
  }
  const hasId = Object.hasOwn(raw, "id");
  const id = hasId ? raw.id : undefined;
  if (raw.jsonrpc !== "2.0" || typeof raw.method !== "string" || raw.method.length === 0) {
    return { kind: "error", id: hasId && isJsonRpcId(id) ? id as JsonRpcId : null, error: { code: -32600, message: "invalid JSON-RPC request" } };
  }
  if (hasId && !isJsonRpcId(id)) {
    return { kind: "error", id: null, error: { code: -32600, message: "invalid JSON-RPC id" } };
  }
  if (!hasId) return { kind: "notification" };
  if (raw.params !== undefined && raw.params !== null && !isRecord(raw.params)) {
    return { kind: "error", id: id as JsonRpcId, error: { code: -32602, message: "params must be an object or null" } };
  }
  const params = (raw.params ?? {}) as Record<string, unknown>;
  if (raw.method === "initialize") {
    const requested = typeof params.protocolVersion === "string" && params.protocolVersion.length > 0
      ? params.protocolVersion : "2025-03-26";
    return {
      kind: "result",
      id: id as JsonRpcId,
      result: {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "xacpx-team", version: "1.0.0" },
      },
    };
  }
  if (raw.method === "ping") return { kind: "result", id: id as JsonRpcId, result: {} };
  if (raw.method === "tools/list") return { kind: "result", id: id as JsonRpcId, result: { tools: TOOL_DEFINITIONS } };
  if (raw.method === "tools/call") {
    const toolName = params.name;
    if (typeof toolName !== "string" || !TEAM_TOOLS.has(toolName as TeamToolName)) {
      return { kind: "error", id: id as JsonRpcId, error: { code: -32602, message: `unknown team tool: ${String(toolName)}` } };
    }
    const authorization = await binding.authorize();
    if (!authorization.ok) {
      return { kind: "error", id: id as JsonRpcId, error: { code: -32001, message: authorization.reason } };
    }
    try {
      const args = validateToolArgs(toolName as TeamToolName, params.arguments);
      const value = await binding.callTool(toolName as TeamToolName, args, authorization.context);
      return {
        kind: "result",
        id: id as JsonRpcId,
        result: { content: [{ type: "text", text: JSON.stringify(value) }] },
      };
    } catch (error) {
      const message = error instanceof RpcError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : "team tool failed";
      return {
        kind: "result",
        id: id as JsonRpcId,
        result: { isError: true, content: [{ type: "text", text: message }] },
      };
    }
  }
  return { kind: "error", id: id as JsonRpcId, error: { code: -32601, message: `method not found: ${raw.method}` } };
}

function outcomeToResponse(outcome: McpResult): Record<string, unknown> | undefined {
  if (outcome.kind === "notification") return undefined;
  if (outcome.kind === "error") return { jsonrpc: "2.0", id: outcome.id, error: outcome.error };
  return { jsonrpc: "2.0", id: outcome.id, result: outcome.result };
}

/**
 * Starts a narrow, authenticated, loopback-only MCP endpoint for one Lead
 * session. It exposes only the five team tools; there is no generic command
 * execution, no kernel registry exposure, and no persisted credential.
 */
export async function createTeamToolsHttpEndpoint(
  input: CreateTeamToolsHttpEndpointInput,
): Promise<TeamToolsHttpEndpoint> {
  const credential = randomBytes(32).toString("hex");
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
          const outcomes = await Promise.all(parsed.map((message) => handleMessage(message, input.binding)));
          const responses = outcomes.flatMap((outcome) => {
            const response = outcomeToResponse(outcome);
            return response ? [response] : [];
          });
          if (responses.length === 0) {
            res.writeHead(202);
            res.end();
            return;
          }
          writeJson(res, 200, responses);
          return;
        }
        const outcome = await handleMessage(parsed, input.binding);
        if (outcome.kind === "notification") {
          res.writeHead(202);
          res.end();
          return;
        }
        writeJson(res, 200, outcomeToResponse(outcome));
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
    throw new Error("team tools HTTP endpoint did not bind to a loopback port");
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
    headers: [{ name: "X-Xacpx-Team-Tools", value: credential }],
    close,
  };
}
