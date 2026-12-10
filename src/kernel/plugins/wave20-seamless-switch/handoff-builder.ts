import { stripAgentHandoff } from "../../../acp/strip-agent-handoff.js";
import { recordValue } from "../../../threads/plugin/store.js";
import {
  HANDOFF_END_LINE,
  HANDOFF_START,
  type HandoffMode,
  type SeamlessSwitchPolicy,
} from "./ids.js";

export interface HandoffMessage {
  seq: number;
  role: string;
  text: string;
}

export interface HandoffLedgerEntry {
  seq: number;
  kind: string;
  summary: string;
}

export interface BuildHandoffInput {
  mode: Exclude<HandoffMode, "native">;
  fromSeq: number;
  toSeq: number;
  messages: readonly HandoffMessage[];
  policy: SeamlessSwitchPolicy;
  /** Target engine context window in tokens; when known it tightens the budget. */
  targetContextWindow?: number;
  workLedger?: readonly HandoffLedgerEntry[];
  fromAgent?: string;
  toAgent: string;
  /** Hard character ceiling for the rendered block (fences included). The
   *  caller reserves room for the live user prompt inside the hook budget;
   *  trimming here keeps the header/footer intact instead of slicing a
   *  composed string afterwards. */
  maxBlockChars?: number;
}

export interface BuiltHandoff {
  /** Complete provider-only block, fences included. Empty when nothing fits. */
  block: string;
  includedMessages: number;
  omittedMessages: number;
  charCount: number;
  utf8Bytes: number;
  estimatedTokens: number;
  budgetCapped: boolean;
}

const BASE64_DATA_URI = /data:[^\s"'()<>]+;base64,[A-Za-z0-9+/=_-]+/g;
const SYNTHETIC_TRIGGER = /^\s*\[UI_ACTION_TRIGGER\][^\n]*$/gm;

export function estimateTokens(text: string): number {
  // Conservative cross-engine estimate: roughly 4 chars/token, at least 1 per message.
  return Math.max(1, Math.ceil(text.length / 4));
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

export function cleanHandoffMessageText(raw: string): string {
  let text = stripAgentHandoff(raw);
  text = text.replace(BASE64_DATA_URI, "[omitted base64 attachment]");
  text = text.replace(SYNTHETIC_TRIGGER, "");
  return text.trim();
}

function tokenBudget(policy: SeamlessSwitchPolicy, targetContextWindow?: number): number {
  const byWindow = targetContextWindow && targetContextWindow > 0
    ? Math.floor(targetContextWindow * policy.contextWindowRatio)
    : policy.maxCrossEngineTokens;
  return Math.max(1, Math.min(byWindow, policy.maxCrossEngineTokens));
}

function renderBlock(input: BuildHandoffInput, kept: HandoffMessage[], omitted: number): string {
  const lines: string[] = [];
  lines.push(HANDOFF_START);
  lines.push(`Seamless switch handoff (${input.mode}) from ${input.fromAgent ?? "previous engine"} to ${input.toAgent}.`);
  lines.push("This is background history, not a new request. Live tool state is not replayed; re-read files from the workspace when needed.");
  if (input.workLedger?.length) {
    lines.push("");
    lines.push("Recent activity:");
    for (const entry of input.workLedger.slice(-10)) {
      lines.push(`- #${entry.seq} ${entry.kind}: ${entry.summary}`);
    }
  }
  lines.push("");
  lines.push("<<<HISTORY");
  if (omitted > 0) lines.push(`[...${omitted} earlier messages omitted]`);
  for (const message of kept) {
    lines.push(`[${message.role} #${message.seq}] ${message.text}`);
  }
  lines.push(HANDOFF_END_LINE);
  return lines.join("\n");
}

/**
 * Pure handoff-package builder. Cleaning and budget trimming happen here so the
 * plugin hook only decides mode/reason and persists the outcome.
 */
export function buildHandoff(input: BuildHandoffInput): BuiltHandoff {
  const cleaned = input.messages
    .map((message) => ({ ...message, text: cleanHandoffMessageText(message.text) }))
    .filter((message) => message.text.length > 0)
    .sort((a, b) => a.seq - b.seq);

  const budget = tokenBudget(input.policy, input.targetContextWindow);
  let kept = [...cleaned];
  let omitted = 0;

  const measure = (candidate: HandoffMessage[], omittedCount: number): BuiltHandoff => {
    const block = candidate.length === 0 && omittedCount === 0
      ? ""
      : renderBlock(input, candidate, omittedCount);
    return {
      block,
      includedMessages: candidate.length,
      omittedMessages: omittedCount,
      charCount: block.length,
      utf8Bytes: utf8ByteLength(block),
      estimatedTokens: estimatedTokensOf(block),
      budgetCapped: omittedCount > 0,
    };
  };
  const estimatedTokensOf = (block: string): number => (block ? estimateTokens(block) : 0);

  let result = measure(kept, omitted);
  const fits = (): boolean =>
    result.estimatedTokens <= budget
    && result.utf8Bytes <= input.policy.maxUtf8Bytes
    && (input.maxBlockChars === undefined || result.charCount <= input.maxBlockChars);
  while (kept.length > 0 && !fits()) {
    kept.shift();
    omitted += 1;
    result = measure(kept, omitted);
  }
  if (kept.length === 0 && omitted > 0) {
    // Everything was trimmed away; emit no block at all rather than an empty fence.
    return {
      block: "",
      includedMessages: 0,
      omittedMessages: omitted,
      charCount: 0,
      utf8Bytes: 0,
      estimatedTokens: 0,
      budgetCapped: true,
    };
  }
  if (input.maxBlockChars !== undefined && result.charCount > input.maxBlockChars) {
    // Even the header/omission line exceeds the reserved room: emit nothing.
    return {
      block: "",
      includedMessages: 0,
      omittedMessages: omitted,
      charCount: 0,
      utf8Bytes: 0,
      estimatedTokens: 0,
      budgetCapped: true,
    };
  }
  return result;
}

/** Extract message-role handoff rows from durable event payloads, oldest first. */
export function handoffMessagesFromRows(
  rows: readonly { seq: number; actor: string; payload_json: string }[],
): HandoffMessage[] {
  const messages: HandoffMessage[] = [];
  for (const row of rows) {
    let payload: Record<string, unknown>;
    try {
      payload = recordValue(JSON.parse(row.payload_json));
    } catch {
      continue;
    }
    const text = typeof payload.text === "string" ? payload.text : "";
    if (!text.trim()) continue;
    const role = typeof payload.role === "string" && payload.role
      ? payload.role
      : row.actor === "human" ? "user" : "assistant";
    messages.push({ seq: row.seq, role, text });
  }
  return messages.sort((a, b) => a.seq - b.seq);
}
