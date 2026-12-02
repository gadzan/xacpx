import { join } from "node:path";

import { AcpSessionStore, defaultAcpStateDir } from "../acp/acp-session-store";
import type { AcpSessionMessage, AcpSessionMessagePart } from "../acp/acp-session-store";
import type { ToolUseEvent, ToolUseKind } from "../channels/types";
import { machineToolNameOf } from "./machine-tool-name";

// Neutral (channel-agnostic) representation of a recovered native-session turn. The
// relay connector maps this to wire DTOs; WeChat etc. could render it differently.
export type NativeHistoryPart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; tool: ToolUseEvent };

export interface NativeHistoryMessage {
  role: "user" | "agent";
  /** Flattened text (the `out`/`in` body); `parts` carries the ordered transcript for agents. */
  text: string;
  /** Ordered transcript for agent turns (text / reasoning / tool), as the agent produced it. */
  parts?: NativeHistoryPart[];
}

/** Map xacpx ACP store messages to neutral history. Pure + defensive: unknown
 *  message/part shapes are skipped rather than breaking a native attach. */
export function mapAcpSessionMessagesToHistory(messages: AcpSessionMessage[]): NativeHistoryMessage[] {
  if (!Array.isArray(messages)) return [];
  const out: NativeHistoryMessage[] = [];
  for (const message of messages) {
    if (!isRecord(message) || (message.role !== "user" && message.role !== "agent")) continue;
    const parts = Array.isArray(message.parts) ? message.parts : [];
    if (message.role === "user") {
      const text = parts
        .filter((part): part is AcpSessionMessagePart & { type: "text"; text: string } =>
          isRecord(part) && part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n");
      out.push({ role: "user", text });
      continue;
    }

    const mappedParts: NativeHistoryPart[] = [];
    const textChunks: string[] = [];
    for (const part of parts) {
      if (!isRecord(part)) continue;
      if (part.type === "text" && typeof part.text === "string") {
        mappedParts.push({ kind: "text", text: part.text });
        textChunks.push(part.text);
      } else if ((part.type === "reasoning" || part.type === "thought") && typeof part.text === "string") {
        mappedParts.push({ kind: "reasoning", text: part.text });
      } else if (part.type === "tool") {
        const tool = mapAcpToolPart(part as AcpSessionMessagePart);
        if (tool) mappedParts.push(tool);
      }
    }
    out.push({ role: "agent", text: textChunks.join("\n\n"), ...(mappedParts.length ? { parts: mappedParts } : {}) });
  }
  return out;
}

function mapAcpToolPart(part: AcpSessionMessagePart): NativeHistoryPart | undefined {
  // A tool part with neither an id nor a name identifies nothing; skipping it
  // keeps a malformed record readable instead of inventing an empty step.
  if (typeof part.toolCallId !== "string" && typeof part.toolName !== "string") return undefined;
  const toolName = typeof part.toolName === "string" && part.toolName
    ? part.toolName
    : typeof part.text === "string" && part.text
      ? part.text
      : "tool";
  const machineToolName = typeof part.machineToolName === "string"
    ? part.machineToolName
    : machineToolNameOf({
      rawInput: part.rawInput,
      rawOutput: part.rawOutput,
      _meta: part._meta,
    });
  const kind = isToolUseKind(part.kind) ? part.kind : classifyToolKind(toolName);
  const status = part.status === "running" || part.status === "success" || part.status === "error"
    ? part.status
    : "success";
  return {
    kind: "tool",
    tool: {
      toolCallId: typeof part.toolCallId === "string" ? part.toolCallId : "",
      toolName,
      ...(machineToolName !== undefined ? { machineToolName } : {}),
      kind,
      ...(part.rawInput !== undefined ? { rawInput: part.rawInput } : {}),
      ...(part.content !== undefined ? { content: part.content } : {}),
      ...(part.rawOutput !== undefined ? { rawOutput: part.rawOutput } : {}),
      status,
    },
  };
}

function isToolUseKind(value: unknown): value is ToolUseKind {
  return value === "read"
    || value === "search"
    || value === "execute"
    || value === "edit"
    || value === "delete"
    || value === "move"
    || value === "fetch"
    || value === "think"
    || value === "other";
}

function normalizedAgentCommand(command: string | string[]): string {
  return (Array.isArray(command) ? command.join(" ") : command).trim().replace(/\s+/g, " ");
}

function classifyToolKind(name: string): ToolUseKind {
  const n = name.toLowerCase();
  if (/(^|[^a-z])(read|cat|view|open)([^a-z]|$)/.test(n)) return "read";
  if (/(grep|search|find|glob|ripgrep|rg)/.test(n)) return "search";
  if (/(edit|write|apply|patch|replace|create)/.test(n)) return "edit";
  if (/(bash|shell|exec|run|terminal|command)/.test(n)) return "execute";
  if (/(think|reason|plan)/.test(n)) return "think";
  return "other";
}

export interface ReadNativeHistoryOptions {
  agentSessionId: string;
  agentCommand?: string;
  /** Override for the ACP session store root (tests). Defaults to the canonical xacpx ACP state dir. */
  sessionsDir?: string;
  /** Test home override; the ACP session store lives under `<homeDir>/acp-sessions`. */
  homeDir?: string;
  /** Observability seam for store diagnostics (unreadable dir, corrupt records). */
  onDiagnostic?: (diagnostic: string) => void;
}

/** Recover a native (agent-side) session's prior conversation from xacpx's ACP
 *  session store. Best-effort: any I/O or shape problem yields `[]` so a native
 *  attach never fails just because history couldn't be read. When several records
 *  share the ACP session id (the source record plus a freshly-created empty attach
 *  record), the one with the most mappable messages wins. */
export async function readNativeSessionHistory(opts: ReadNativeHistoryOptions): Promise<NativeHistoryMessage[]> {
  const onDiagnostic = (diagnostic: string): void => {
    opts.onDiagnostic?.(diagnostic);
  };
  try {
    const dir = opts.sessionsDir ?? (opts.homeDir ? join(opts.homeDir, "acp-sessions") : defaultAcpStateDir());
    const store = new AcpSessionStore(dir);
    // findByAcpSessionId returns only the first match; inspect all matches so command
    // filtering and richest-record selection still work when ids are shared.
    const records = await store.list();
    const candidates = records.filter(
      (record) =>
        record.acpSessionId === opts.agentSessionId
        && (!opts.agentCommand || normalizedAgentCommand(record.agentCommand) === normalizedAgentCommand(opts.agentCommand)),
    );
    if (candidates.length === 0) {
      onDiagnostic(
        `no record matches acp session id "${opts.agentSessionId}" in ACP store "${dir}" (${records.length} record(s) scanned)`,
      );
      return [];
    }
    let best: NativeHistoryMessage[] = [];
    for (const record of candidates) {
      const mapped = mapAcpSessionMessagesToHistory(record.messages);
      if (mapped.length > best.length) best = mapped;
    }
    if (best.length === 0) {
      onDiagnostic(
        `ACP store record(s) for acp session id "${opts.agentSessionId}" in "${dir}" hold no mappable messages`,
      );
    }
    return best;
  } catch (error) {
    onDiagnostic(
      `native history read failed for acp session id "${opts.agentSessionId}": ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}


export interface ReadTransportSessionHistoryOptions {
  /** ACP store key of the session (`transport_session` on the session record). */
  transportSession: string;
  cwd?: string;
  agentCommand?: string;
  /** Override for the ACP session store root (tests). */
  sessionsDir?: string;
  homeDir?: string;
  /** Observability seam for store diagnostics (unreadable dir, corrupt records). */
  onDiagnostic?: (diagnostic: string) => void;
}

/**
 * Recover an ordinary session's prior conversation from the record its own
 * launch wrote. Ordinary sessions are keyed by their transport session name,
 * which `readNativeSessionHistory` cannot use (it keys on the agent-side id), so
 * `cwd` + `agentCommand` disambiguate a reused name. Best-effort: any I/O or
 * shape problem yields `[]`.
 */
export async function readTransportSessionHistory(
  opts: ReadTransportSessionHistoryOptions,
): Promise<NativeHistoryMessage[]> {
  const onDiagnostic = (diagnostic: string): void => {
    opts.onDiagnostic?.(diagnostic);
  };
  try {
    const dir = opts.sessionsDir ?? (opts.homeDir ? join(opts.homeDir, "acp-sessions") : defaultAcpStateDir());
    const records = await new AcpSessionStore(dir).list();
    const candidates = records.filter(
      (record) =>
        record.sessionKey === opts.transportSession
        && (!opts.cwd || record.cwd === opts.cwd)
        && (!opts.agentCommand
          || normalizedAgentCommand(record.agentCommand) === normalizedAgentCommand(opts.agentCommand)),
    );
    if (candidates.length === 0) {
      onDiagnostic(
        `no record matches transport session "${opts.transportSession}" in ACP store "${dir}" (${records.length} record(s) scanned)`,
      );
      return [];
    }
    let best: NativeHistoryMessage[] = [];
    let bestUpdated = "";
    for (const record of candidates) {
      const mapped = mapAcpSessionMessagesToHistory(record.messages);
      if (mapped.length > best.length || (mapped.length === best.length && record.updatedAt > bestUpdated)) {
        best = mapped;
        bestUpdated = record.updatedAt;
      }
    }
    if (best.length === 0) {
      onDiagnostic(
        `ACP store record(s) for transport session "${opts.transportSession}" in "${dir}" hold no mappable messages`,
      );
    }
    return best;
  } catch (error) {
    onDiagnostic(
      `transport session history read failed for "${opts.transportSession}": ${error instanceof Error ? error.message : String(error)}`,
    );
    return [];
  }
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
