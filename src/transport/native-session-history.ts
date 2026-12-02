import { join } from "node:path";

import { AcpSessionStore, defaultAcpStateDir } from "../acp/acp-session-store";
import type { AcpSessionMessage, AcpSessionMessagePart } from "../acp/acp-session-store";
import type { ToolUseEvent, ToolUseKind } from "../channels/types";
import { scanAcpxSessionRecords } from "./acpx-record-discovery";
import { resolveAcpxHomeDir } from "./acpx-session-files";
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

// --- acpx on-disk shapes (the subset we read) -------------------------------------
// acpx persists a faithful conversation in its session record. Records are
// discovered by the canonical scan in acpx-record-discovery.ts (acpx 0.19 ignores
// the legacy index.json); the snake_case field names there mirror acpx
// `src/session/persistence/serialize.ts`. Shapes mirror acpx `src/types.ts`
// (SessionMessage union). Treated defensively — any shape drift just yields
// fewer/zero messages, never a throw that breaks attach.

function classifyToolKind(name: string): ToolUseKind {
  const n = name.toLowerCase();
  if (/(^|[^a-z])(read|cat|view|open)([^a-z]|$)/.test(n)) return "read";
  if (/(grep|search|find|glob|ripgrep|rg)/.test(n)) return "search";
  if (/(edit|write|apply|patch|replace|create)/.test(n)) return "edit";
  if (/(bash|shell|exec|run|terminal|command)/.test(n)) return "execute";
  if (/(think|reason|plan)/.test(n)) return "think";
  return "other";
}

function textOfUserContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const out: string[] = [];
  for (const c of content) {
    if (c && typeof c === "object") {
      const o = c as Record<string, unknown>;
      if (typeof o.Text === "string") out.push(o.Text);
      else if (o.Mention && typeof (o.Mention as Record<string, unknown>).content === "string") out.push(String((o.Mention as Record<string, unknown>).content));
      else if (o.Image) out.push("[image]");
      else if (o.Audio) out.push("[audio]");
    }
  }
  return out.join("\n");
}

interface ToolResultText {
  text?: string;
  rawOutput?: unknown;
  content?: unknown;
  isError: boolean;
}

function toolResultText(result: unknown): ToolResultText {
  if (!isRecord(result)) return { isError: false };
  const isError = result.is_error === true;
  const output = result.output ?? result.raw_output;
  const rawOutput = output !== undefined ? output : isStructuredResult(result) ? result : undefined;
  const text = toolOutputText(rawOutput) ?? toolResultContentText(result.content);
  const content = toolResultContent(result.content) ?? toolOutputContent(rawOutput);
  return {
    ...(text !== undefined ? { text } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
    ...(content !== undefined ? { content } : {}),
    isError,
  };
}

function toolUseEventOf(toolUse: Record<string, unknown>, result: unknown): ToolUseEvent {
  const id = typeof toolUse.id === "string" ? toolUse.id : "";
  const name = typeof toolUse.name === "string" ? toolUse.name : "tool";
  const rawInput = toolUse.input ?? (typeof toolUse.raw_input === "string" ? safeParse(toolUse.raw_input) : undefined);
  const res = toolResultText(result);
  const rawOutput = res.rawOutput ?? res.text;
  const machineToolName = machineToolNameOf({ rawInput, rawOutput, _meta: toolUse._meta });
  return {
    toolCallId: id,
    toolName: name,
    ...(machineToolName ? { machineToolName } : {}),
    kind: classifyToolKind(name),
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...(res.content !== undefined ? { content: res.content } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
    status: result ? (res.isError ? "error" : "success") : "success",
  };
}

function isStructuredResult(result: Record<string, unknown>): boolean {
  return result.details !== undefined || result.structuredContent !== undefined;
}

function toolOutputText(output: unknown): string | undefined {
  if (typeof output === "string" || typeof output === "number" || typeof output === "boolean") {
    return String(output);
  }
  const record = isRecord(output) ? output : undefined;
  if (!record) return undefined;
  const resultValue = record.result;
  return toolResultContentText(record.content)
    ?? toolResultContentText(isRecord(resultValue) ? resultValue.content : undefined)
    ?? toolResultContentText(toolOutputContent(record))
    ?? (typeof record.text === "string" ? record.text : undefined)
    ?? (typeof record.output === "string" ? record.output : undefined)
    ?? (typeof record.structuredContent === "string" ? record.structuredContent : undefined);
}

function toolOutputContent(output: unknown): unknown | undefined {
  const record = isRecord(output) ? output : undefined;
  if (!record) return undefined;
  const direct = toolResultContent(record.content);
  if (direct !== undefined) return direct;
  const resultValue = record.result;
  const result = isRecord(resultValue) ? resultValue : undefined;
  const enveloped = toolResultContent(result?.content);
  if (enveloped !== undefined) return enveloped;
  const detailsValue = record.details;
  const details = isRecord(detailsValue) ? detailsValue : undefined;
  const xdevValue = details?.xdev;
  const xdev = isRecord(xdevValue) ? xdevValue : undefined;
  const innerValue = xdev?.inner;
  const inner = isRecord(innerValue) ? innerValue : undefined;
  return toolResultContent(inner?.rawContent);
}

function toolResultContent(content: unknown): unknown | undefined {
  if (Array.isArray(content)) return content;
  if (!isRecord(content)) return undefined;
  return content.type === "content"
    || content.type === "text"
    || content.type === "resource"
    || content.type === "resource_link"
    ? content
    : undefined;
}

function toolResultContentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content
      .map(toolResultContentText)
      .filter((part): part is string => part !== undefined);
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  if (!isRecord(content)) return undefined;
  if (typeof content.Text === "string") return content.Text;
  if (content.type === "content") return toolResultContentText(content.content);
  if (content.type === "text" && typeof content.text === "string") return content.text;
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return s; }
}

/** Map an acpx SessionMessage[] (the persisted conversation) to neutral history. The
 *  `"Resume"` marker entries are dropped. Pure + defensive: unknown shapes are skipped. */
export function mapAcpxMessagesToHistory(raw: unknown): NativeHistoryMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: NativeHistoryMessage[] = [];
  for (const msg of raw) {
    if (msg === "Resume" || !msg || typeof msg !== "object") continue;
    const m = msg as Record<string, unknown>;
    if (m.User && typeof m.User === "object") {
      const text = textOfUserContent((m.User as Record<string, unknown>).content);
      out.push({ role: "user", text });
      continue;
    }
    if (m.Agent && typeof m.Agent === "object") {
      const agent = m.Agent as Record<string, unknown>;
      const toolResults = (agent.tool_results as Record<string, unknown>) ?? {};
      const parts: NativeHistoryPart[] = [];
      const textChunks: string[] = [];
      for (const c of Array.isArray(agent.content) ? agent.content : []) {
        if (!c || typeof c !== "object") continue;
        const o = c as Record<string, unknown>;
        if (typeof o.Text === "string") { parts.push({ kind: "text", text: o.Text }); textChunks.push(o.Text); }
        else if (o.Thinking && typeof (o.Thinking as Record<string, unknown>).text === "string") parts.push({ kind: "reasoning", text: String((o.Thinking as Record<string, unknown>).text) });
        else if (typeof o.RedactedThinking === "string") parts.push({ kind: "reasoning", text: "[redacted reasoning]" });
        else if (o.ToolUse && typeof o.ToolUse === "object") {
          const tu = o.ToolUse as Record<string, unknown>;
          const result = typeof tu.id === "string" ? toolResults[tu.id] : undefined;
          parts.push({ kind: "tool", tool: toolUseEventOf(tu, result) });
        }
      }
      out.push({ role: "agent", text: textChunks.join("\n\n"), ...(parts.length ? { parts } : {}) });
    }
  }
  return out;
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
  /** The acpx `--name` this daemon launched, i.e. `ResolvedSession.transportSession`. */
  transportSession: string;
  cwd?: string;
  agentCommand?: string;
  /** Override for the acpx sessions dir (tests). Defaults to `<acpx home>/.acpx/sessions`. */
  sessionsDir?: string;
  homeDir?: string;
  /** Observability seam for scan diagnostics (unreadable dir, skipped records). */
  onDiagnostic?: (diagnostic: string) => void;
}

/** Recover an ordinary session's prior conversation from the acpx record its
 *  daemon launch wrote. `readNativeSessionHistory` keys on the agent session id,
 *  which only native attaches carry; every `--name` launch also records `name`,
 *  and `cwd` + `agentCommand` disambiguate a reused name. Best-effort: any I/O
 *  or shape problem yields `[]`. */
export async function readTransportSessionHistory(
  opts: ReadTransportSessionHistoryOptions,
): Promise<NativeHistoryMessage[]> {
  const onDiagnostic = (diagnostic: string): void => {
    opts.onDiagnostic?.(diagnostic);
  };
  try {
    const dir = opts.sessionsDir ?? join(opts.homeDir ?? resolveAcpxHomeDir(), ".acpx", "sessions");
    const records = await scanAcpxSessionRecords({ sessionsDir: dir, onDiagnostic });
    const candidates = records.filter(
      (record) =>
        record.name === opts.transportSession
        && (!opts.cwd || record.cwd === opts.cwd)
        && (!opts.agentCommand || record.agentCommand === opts.agentCommand),
    );
    if (candidates.length === 0) {
      onDiagnostic(
        `no acpx record matches transport session "${opts.transportSession}" in "${dir}" (${records.length} record(s) scanned)`,
      );
      return [];
    }
    let best: NativeHistoryMessage[] = [];
    let bestLastUsed = "";
    for (const record of candidates) {
      const mapped = mapAcpxMessagesToHistory(record.messages);
      if (
        mapped.length > best.length
        || (mapped.length === best.length && record.lastUsedAt > bestLastUsed)
      ) {
        best = mapped;
        bestLastUsed = record.lastUsedAt;
      }
    }
    if (best.length === 0) {
      onDiagnostic(
        `acpx record(s) for transport session "${opts.transportSession}" in "${dir}" hold no mappable messages`,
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
