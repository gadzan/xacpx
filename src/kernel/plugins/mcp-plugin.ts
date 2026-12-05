import { randomUUID } from "node:crypto";

import {
  defineRpc,
  RpcError,
  SchemaError,
  s,
  type CoreRpcInput,
  type CoreRpcName,
  type CoreRpcOutput,
  type JsonValue,
} from "@ganglion/xacpx-relay-protocol";
import { Service, symbols } from "cordis";

import type { Context } from "../context";
import { registerPluginAuthoringTools, type PluginAuthoringToolsOptions } from "./plugin-authoring-tools";

export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolContext {
  instanceId: string;
  threadId?: string;
}

export type McpToolHandler = (input: unknown, context: McpToolContext) => unknown | Promise<unknown>;

export interface McpToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

interface Entry {
  spec: McpToolSpec;
  handler: McpToolHandler;
}

const toolSchema = s.object({
  name: s.string(),
  description: s.string(),
  inputSchema: s.json(),
});
const listRpc = defineRpc("plugin.mcp.list", "mcp", s.object({}), s.object({ tools: s.array(toolSchema).max(500) }));
const callRpc = defineRpc("plugin.mcp.call", "mcp", s.object({
  name: s.string().min(1).max(200),
  input: s.json().optional(),
  instanceId: s.string().min(1).max(200).optional(),
  threadId: s.string().min(1).max(200).optional(),
}), s.object({ result: s.json() }));

function stringSchema(max = 100_000): ReturnType<typeof s.string> {
  return s.string().min(1).max(max);
}

export interface McpPluginOptions extends PluginAuthoringToolsOptions {
  instanceId?: string;
}

/** In-process MCP tool registry consumed by ACP adapters and third-party plugins. */
export class McpPlugin extends Service {
  static inject = ["rpc", "threads"] as const;

  private readonly entries = new Map<string, Entry>();

  constructor(ctx: Context, private readonly options: McpPluginOptions = {}) {
    super(ctx, "mcp");
    this.registerBuiltins();
    registerPluginAuthoringTools(this, this.ctx, this.options);
    this.ctx.rpc.register(listRpc, () => ({
      tools: this.listTools().map((tool) => ({ ...tool, inputSchema: (tool.inputSchema ?? {}) as JsonValue })),
    }));
    this.ctx.rpc.register(callRpc, async (input) => ({
      result: await this.callTool(input.name, input.input, {
        instanceId: input.instanceId ?? this.options.instanceId ?? "local",
        ...(input.threadId ? { threadId: input.threadId } : {}),
      }) as unknown as JsonValue,
    }));
  }

  registerTool(spec: McpToolSpec, handler: McpToolHandler): () => void {
    if (!/^[a-z][a-z0-9_.-]*$/.test(spec.name)) throw new RpcError("invalid-tool", `invalid MCP tool name: ${spec.name}`);
    if (this.entries.has(spec.name)) throw new RpcError("duplicate-tool", `MCP tool already registered: ${spec.name}`);
    const entry: Entry = { spec, handler };
    const caller = ((this as unknown as Record<symbol, Context>)[symbols.caller] ?? this.ctx) as Context;
    let disposed = false;
    const disposeEntry = (): void => {
      if (disposed) return;
      disposed = true;
      if (this.entries.get(spec.name) === entry) this.entries.delete(spec.name);
    };
    const effect = caller.effect(() => disposeEntry, `mcp-tool:${spec.name}`);
    this.entries.set(spec.name, entry);
    return () => {
      disposeEntry();
      void effect();
    };
  }

  listTools(): McpToolSpec[] {
    return [...this.entries.values()]
      .map((entry) => ({ ...entry.spec, inputSchema: entry.spec.inputSchema ?? { type: "object" } }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async callTool(name: string, input: unknown, context: McpToolContext): Promise<McpToolResult> {
    const entry = this.entries.get(name);
    if (!entry) return this.textResult(`Unknown MCP tool: ${name}`, true);
    try {
      const value = await entry.handler(input ?? {}, context);
      return this.textResult(JSON.stringify(value) ?? "null");
    } catch (error) {
      if (error instanceof RpcError) {
        return this.textResult(JSON.stringify({ error: { code: error.code, message: error.message } }), true);
      }
      if (error instanceof SchemaError) {
        return this.textResult(JSON.stringify({ error: { code: "schema-error", message: error.message } }), true);
      }
      throw error;
    }
  }

  private textResult(text: string, isError = false): McpToolResult {
    return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
  }

  private rpc<K extends CoreRpcName>(name: K, input: CoreRpcInput<K>): Promise<CoreRpcOutput<K>> {
    return this.ctx.rpc.dispatch(name, input) as Promise<CoreRpcOutput<K>>;
  }

  private requireThread(context: McpToolContext): string {
    if (!context.threadId) throw new RpcError("missing-thread", "threadId is required when no current thread is available");
    return context.threadId;
  }

  private registerBuiltins(): void {
    this.registerTool({
      name: "threads.list",
      description: "List threads visible to the current instance",
      inputSchema: s.object({}).toJsonSchema(),
    }, async (_raw, context) => this.rpc("threads.list", { instanceId: context.instanceId, limit: 50 }));

    this.registerTool({
      name: "threads.members",
      description: "List members of a thread, defaulting to the current thread",
      inputSchema: s.object({ threadId: s.string().max(200).optional() }).toJsonSchema(),
    }, async (raw, context) => {
      const input = raw as { threadId?: string };
      return this.rpc("participants.list", {
        instanceId: context.instanceId,
        threadId: input.threadId ?? this.requireThread(context),
      });
    });

    this.registerTool({
      name: "threads.send",
      description: "Send a collaborative prompt to a target thread, defaulting to the current thread",
      inputSchema: s.object({
        threadId: s.string().max(200).optional(), text: stringSchema(), requestId: s.string().max(200).optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = raw as { threadId?: string; text: string; requestId?: string };
      return this.rpc("turns.send", {
        instanceId: context.instanceId,
        threadId: input.threadId ?? this.requireThread(context),
        text: input.text,
        requestId: input.requestId ?? randomUUID(),
      });
    });

    this.registerTool({
      name: "workspaces.list",
      description: "List registered workspaces",
      inputSchema: s.object({}).toJsonSchema(),
    }, async (_raw, context) => this.rpc("workspaces.list", { instanceId: context.instanceId }));

    this.registerTool({
      name: "remote.agents.list",
      description: "List agents advertised by a remote execution instance",
      inputSchema: s.object({ executionInstanceId: s.string().max(200) }).toJsonSchema(),
    }, async (raw) => this.rpc("remote.agents.list", { executionInstanceId: (raw as { executionInstanceId: string }).executionInstanceId }));

    this.registerTool({
      name: "files.read",
      description: "Read a file inside a registered workspace",
      inputSchema: s.object({ path: stringSchema(4_096) }).toJsonSchema(),
    }, async (raw, context) => {
      const input = raw as { path: string };
      return this.rpc("files.read", { instanceId: context.instanceId, path: input.path });
    });

    this.registerTool({
      name: "files.write",
      description: "Write a file inside a registered workspace",
      inputSchema: s.object({
        path: stringSchema(4_096), content: s.string().max(1_000_000), expectedRevision: s.number().int().min(0).optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = raw as { path: string; content: string; expectedRevision?: number };
      return this.rpc("files.write", {
        instanceId: context.instanceId,
        path: input.path,
        content: input.content,
        ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      });
    });
  }
}

declare module "cordis" {
  interface Context {
    mcp: McpPlugin;
  }
}
