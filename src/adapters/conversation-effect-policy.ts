import { fileURLToPath } from "node:url";
import type { AgentConfig, TransportConfig } from "../config/types";
import { XACPX_CORE_VERSION } from "../version";
import { effectiveAdapterVersion } from "./adapter-catalog";
import { DEFAULT_ADAPTER_REGISTRY, effectiveAdapterRegistry } from "./adapter-registry";
import { unwrapAcpOutputGuardArgv } from "./acp-output-guard";
export const CLAUDE_READ_ONLY_POLICY = "claude-read-only-v1" as const;
export type EnforcedExecutionPolicy = typeof CLAUDE_READ_ONLY_POLICY;
export type RequestedFilesystemPolicy = "read-only" | "read-write";
export const ENFORCED_READ_ONLY_EXECUTOR_VERSION = XACPX_CORE_VERSION;
export interface EnforcedReadOnlyExecutor {
  source: "config" | "bundled" | "PATH";
  packageVersion?: string;
}
export function supportsEnforcedReadOnly(
  agent: Pick<AgentConfig, "driver" | "command" | "argv"> | undefined,
  transport?: Pick<TransportConfig, "adapterVersions" | "adapterRegistry">,
  executor?: EnforcedReadOnlyExecutor,
): boolean {
  return (
    agent?.driver === "claude" &&
    !agent.command &&
    agent.argv === undefined &&
    executor?.source === "bundled" &&
    executor.packageVersion === ENFORCED_READ_ONLY_EXECUTOR_VERSION &&
    effectiveAdapterVersion("claude", transport?.adapterVersions) === "0.78.0" &&
    effectiveAdapterRegistry(transport?.adapterRegistry) === DEFAULT_ADAPTER_REGISTRY
  );
}
export function wrapReadOnlyAgentArgv(argv: readonly string[], moduleUrl = import.meta.url): string[] {
  const dist = moduleUrl.lastIndexOf("/dist/");
  const entry = moduleUrl.endsWith(".ts")
    ? new URL("./acp-read-only-guard-main.ts", moduleUrl)
    : new URL(dist >= 0 ? `${moduleUrl.slice(0, dist + 6)}adapters/acp-read-only-guard-main.js` : "./acp-read-only-guard-main.js", moduleUrl);
  return [process.execPath, fileURLToPath(entry), "--", ...unwrapAcpOutputGuardArgv(argv)];
}
export function isReadOnlyAgentArgv(argv: readonly string[]): boolean {
  const inner = unwrapAcpOutputGuardArgv(argv);
  return inner[2] === "--" && /[/\\]acp-read-only-guard-main\.(?:ts|js)$/.test(inner[1] ?? "");
}
export function claudeReadOnlyOptions(): Record<string, unknown> {
  return {
    tools: ["Read", "Glob", "Grep"],
    allowedTools: ["Read", "Glob", "Grep"],
    disallowedTools: ["mcp__*"],
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: {},
    plugins: [],
    agents: {},
    skills: [],
    toolAliases: {},
    additionalDirectories: [],
    allowDangerouslySkipPermissions: false,
    settings: { disableAllHooks: true, autoMemoryEnabled: false },
    extraArgs: { bare: null, "disable-slash-commands": null, restricted: null },
  };
}
type Rpc = Record<string, any>;
export type PolicyDecision = { forward: Rpc } | { reply: Rpc } | { drop: true };
const denied = (message: Rpc): PolicyDecision => ({
  reply: {
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32601, message: "accepted read-only execution forbids this capability" },
  },
});
function assertRpcObject(message: Rpc): void {
  if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("read-only guard requires one RPC object per frame");
}
export function guardReadOnlyClientMessage(message: Rpc): PolicyDecision {
  assertRpcObject(message);
  if (typeof message.method !== "string") return { forward: message };
  const p = message.params ?? {};
  if (message.method === "initialize")
    return {
      forward: {
        ...message,
        params: {
          protocolVersion: p.protocolVersion,
          clientInfo: p.clientInfo,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: false }, terminal: false },
        },
      },
    };
  if (message.method === "session/new" || message.method === "session/load") {
    return {
      forward: {
        ...message,
        params: {
          cwd: p.cwd,
          ...(message.method === "session/load" ? { sessionId: p.sessionId } : {}),
          mcpServers: [],
          _meta: { claudeCode: { options: claudeReadOnlyOptions() } },
        },
      },
    };
  }
  if (message.method === "session/prompt") {
    if (!Array.isArray(p.prompt) || p.prompt.some((block: any) => block?.type !== "text" || typeof block.text !== "string" || block.text.trimStart().startsWith("/"))) {
      return denied(message);
    }
    return { forward: { ...message, params: { sessionId: p.sessionId, prompt: p.prompt } } };
  }
  if (message.method === "session/cancel")
    return {
      forward: {
        ...message,
        params: { sessionId: p.sessionId },
      },
    };
  if (message.method === "session/set_model")
    return {
      forward: {
        ...message,
        params: { sessionId: p.sessionId, modelId: p.modelId },
      },
    };
  if (message.method === "session/set_config_option" && ["model", "effort", "thinking"].includes(p.configId)) {
    return { forward: { ...message, params: { sessionId: p.sessionId, configId: p.configId, value: p.value } } };
  }
  return denied(message);
}
export function guardReadOnlyAgentMessage(message: Rpc): PolicyDecision {
  assertRpcObject(message);
  if (typeof message.method !== "string" && message.result?.agentCapabilities) {
    return {
      forward: {
        ...message,
        result: { ...message.result, agentCapabilities: { loadSession: message.result.agentCapabilities.loadSession === true, promptCapabilities: {} }, authMethods: [] },
      },
    };
  }
  if (typeof message.method !== "string") return { forward: message };
  if (!("id" in message)) {
    return message.method === "session/update" ? { forward: message } : { drop: true };
  }
  if (message.method === "fs/read_text_file") return { forward: message };
  if (message.method === "session/request_permission")
    return {
      reply: {
        jsonrpc: "2.0",
        id: message.id,
        result: { outcome: { outcome: "cancelled" } },
      },
    };
  return denied(message);
}
