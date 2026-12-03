import { promptSafeSourceName } from "./message-source";

/**
 * Agent/model switch handoff builder with laddered compression and three
 * explicit invariants:
 *
 * 1. The end marker (`>>>END HISTORY`) always stays complete at the tail.
 * 2. The top retrieval-guide section (workspace pointer, location note,
 *    switch reason) is never trimmed.
 * 3. Whenever anything is omitted or truncated, an explicit omission
 *    declaration is present.
 *
 *ladder (most valuable first): verbatim user text > the most recent 4 full
 * rounds > earlier text excerpts > compressed tool stubs (machine identity +
 * target summary + status; diffs/stdout discarded) > attachment name/MIME/size
 * references (bytes are never read or inlined).
 */

export const HISTORY_OPEN = "<<<HISTORY";
export const HISTORY_CLOSE = ">>>END HISTORY";
export const OMISSION_MARKER = "[…earlier context omitted…]";

/**
 * Private prefix for the provider-only history injection. A NUL-delimited
 * marker cannot be typed or pasted through any channel, so user text that
 * merely contains the public fence stays untouched when the transcript strips
 * the injection.
 */
export const HANDOFF_MARKER = "\u0000xacpx-handoff\u0000";

/**
 * Legacy fork handoffs predate the NUL marker. Only the exact generated
 * header qualifies; a user typing `<<<HISTORY` has no such header and stays
 * untouched.
 */
const LEGACY_FORK_HEADER = /(?:^|\n\n)Historical context from the (?:session|Direct Topic|Group Topic) "[^"\n]{0,200}" \(messages up to #\d+\)\.\nThis is background material, not a new request\. Attached files and tool state are not replayed\.\n\n<<<HISTORY/u;

/**
 * Pre-marker switch handoffs used a different generated header with optional
 * reason/workspace/location lines. Require the complete fixed guide, including
 * the final replay sentence, before treating it as generated.
 */
const LEGACY_SWITCH_HEADER = /(?:^|\n\n)Continuing the (?:session|Direct Topic|Group Topic) "[^"\n]{0,200}" on a new engine\. This is background material, not a new request\.\n(?:(?:Switch reason|Workspace|Location|Incremental handoff): [^\n]*\n)*Attached files and live tool state are not replayed; re-read files from the workspace when needed\.\n\n<<<HISTORY/u;

export const DEFAULT_UNKNOWN_WINDOW_BUDGET_CHARS = 16_000;
export const MAX_HANDOFF_BUDGET_CHARS = 100_000;
const BUDGET_RATIO = 0.3;
const RECENT_ROUND_COUNT = 4;
const EXCERPT_CHARS = 400;
const TOOL_STUB_TARGET_CHARS = 120;

export type HandoffRole = "user" | "agent";

export interface HandoffToolCall {
  toolCallId?: string;
  toolName: string;
  machineToolName?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
}

export type HandoffHistoryPart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; tool: HandoffToolCall };

/** Structural subset of `NativeHistoryMessage`: native history is accepted as-is. */
export interface HandoffHistoryMessage {
  role: HandoffRole;
  text: string;
  parts?: HandoffHistoryPart[];
}

export interface HandoffAttachmentRef {
  name: string;
  mediaType?: string;
  size?: number;
}

export type HandoffMode = "full" | "delta";

export interface BuildAgentHandoffInput {
  sourceTitle: string;
  /** Defaults to "session". */
  surface?: string;
  /** Why the switch happens; carried verbatim in the untouchable guide. */
  reason?: string;
  /** Workspace pointer the new engine should resume from. */
  workspaceCwd?: string;
  locationNote?: string;
  /** `full`: whole history. `delta`: recent messages + complete work state. */
  mode?: HandoffMode;
  history: readonly HandoffHistoryMessage[];
  /** Carried whole in `delta` mode (still capped by the ladder). */
  workStateMessages?: readonly HandoffHistoryMessage[];
  attachments?: readonly HandoffAttachmentRef[];
  /** `budgetChars` wins; else derived from the context window. */
  targetContextWindow?: number;
  budgetChars?: number;
  throughSeq?: number;
}

export interface BuiltAgentHandoff {
  text: string;
  messageCount: number;
  omittedMessages: number;
  truncated: boolean;
  budgetChars: number;
}

export interface CondensedReplay {
  rows: string[];
  messageCount: number;
  omittedMessages: number;
  truncated: boolean;
}

export function resolveHandoffBudgetChars(input: {
  targetContextWindow?: number;
  budgetChars?: number;
}): number {
  if (typeof input.budgetChars === "number" && Number.isFinite(input.budgetChars)) {
    return Math.max(1, Math.floor(input.budgetChars));
  }
  const window = input.targetContextWindow;
  if (typeof window !== "number" || !Number.isFinite(window) || window <= 0) {
    return DEFAULT_UNKNOWN_WINDOW_BUDGET_CHARS;
  }
  return Math.min(Math.floor(window * BUDGET_RATIO), MAX_HANDOFF_BUDGET_CHARS);
}

export function stripAgentHandoff(text: string): string {
  let rest = text;
  const start = rest.indexOf(HANDOFF_MARKER);
  if (start >= 0) {
    const end = rest.indexOf(HISTORY_CLOSE, start + HANDOFF_MARKER.length);
    if (end >= 0) {
      const after = end + HISTORY_CLOSE.length;
      const separator = rest.startsWith("\n\n", after) ? 2 : 0;
      rest = `${rest.slice(0, start)}${rest.slice(after + separator)}`;
    }
  }
  // Dispatcher history can concatenate both legacy handoffs without a NUL
  // marker. Strip every generated block at a boundary, not just the first.
  while (true) {
    const legacy = LEGACY_FORK_HEADER.exec(rest) ?? LEGACY_SWITCH_HEADER.exec(rest);
    if (!legacy) break;
    const prefixLength = legacy[0].startsWith("\n\n") ? 2 : 0;
    const start = legacy.index + prefixLength;
    // `legacy[0]` includes the optional boundary prefix. Search from its real
    // end: using `start + length` would double-count that prefix and skip an
    // empty body whose close marker sits immediately after one newline.
    const end = rest.indexOf(HISTORY_CLOSE, legacy.index + legacy[0].length);
    if (end < 0) break;
    const after = end + HISTORY_CLOSE.length;
    const trailingSeparator = rest.startsWith("\n\n", after) ? 2 : 0;
    rest = `${rest.slice(0, start)}${rest.slice(after + trailingSeparator)}`;
  }
  // Never trim the surviving text: generated separators were removed above,
  // and the rest is the user's real message, including trailing whitespace.
  return rest;
}

/** Tag a built handoff as injected so stripping never touches user text. */
export function wrapAgentHandoff(handoff: string): string {
  return `${HANDOFF_MARKER}${handoff}`;
}

/** Neutralize fence markers inside untrusted row text (mirrors the fork seam). */
export function neutralizeFences(text: string): string {
  return text
    .split(HISTORY_OPEN).join("[HISTORY")
    .split(HISTORY_CLOSE).join("END HISTORY]")
    .split("<xacpx-message>").join("[message]")
    .split("</xacpx-message>").join("[/message]");
}

function collapse(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function excerpt(text: string, limit: number): { text: string; cut: boolean } {
  const flat = collapse(text);
  if (flat.length <= limit) return { text: flat, cut: false };
  return { text: `${flat.slice(0, Math.max(0, limit - 1))}…`, cut: true };
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const TOOL_TARGET_KEYS = ["path", "file_path", "file", "command", "query", "pattern", "url", "input"];

/** One-line tool stub: machine identity + target summary + status, never outputs. */
export function summarizeToolCall(tool: HandoffToolCall): string {
  const identity = tool.machineToolName?.trim() || tool.toolName.trim() || "tool";
  const input = recordOf(tool.rawInput);
  let target = "";
  if (input) {
    for (const key of TOOL_TARGET_KEYS) {
      const value = input[key];
      if (typeof value === "string" && value.trim()) {
        target = value.trim();
        break;
      }
    }
    if (!target) {
      try {
        target = JSON.stringify(input);
      } catch {
        target = "";
      }
    }
  }
  if (target.length > TOOL_STUB_TARGET_CHARS) target = `${target.slice(0, TOOL_STUB_TARGET_CHARS - 1)}…`;
  const meta = [tool.kind, tool.status].filter(Boolean).join("/");
  return `[tool ${identity}${target ? `: ${target}` : ""}${meta ? ` (${meta})` : ""}]`;
}

function attachmentLine(attachment: HandoffAttachmentRef): string {
  const bits = [attachment.name];
  if (attachment.mediaType) bits.push(attachment.mediaType);
  if (typeof attachment.size === "number") bits.push(`${attachment.size} bytes`);
  return `[attachment: ${bits.join(", ")}]`;
}

function prefixOf(role: HandoffRole, index: number): string {
  return role === "user" ? `Human #${index}: ` : `Agent #${index}: `;
}

/** Split history into rounds (user-led pairs); a leading agent turn is its own round. */
function splitRounds(history: readonly HandoffHistoryMessage[]): HandoffHistoryMessage[][] {
  const rounds: HandoffHistoryMessage[][] = [];
  let current: HandoffHistoryMessage[] = [];
  for (const message of history) {
    if (message.role === "user" && current.length > 0) {
      rounds.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) rounds.push(current);
  return rounds;
}

function fullRoundRows(round: HandoffHistoryMessage[], baseIndex: number): { rows: string[]; cut: boolean } {
  const rows: string[] = [];
  let cut = false;
  round.forEach((message, offset) => {
    const index = baseIndex + offset;
    const prefix = prefixOf(message.role, index);
    const text = neutralizeFences(message.text);
    if (text.trim()) rows.push(`${prefix}${text}`);
    for (const part of message.parts ?? []) {
      if (part.kind === "tool") rows.push(`${prefix}${summarizeToolCall(part.tool)}`);
      else if (part.kind === "reasoning" && part.text.trim()) {
        const { text: short, cut: reasoningCut } = excerpt(part.text, EXCERPT_CHARS);
        cut ||= reasoningCut;
        rows.push(`${prefix}(thinking) ${short}`);
      }
    }
  });
  return { rows, cut };
}

function excerptMessageRow(message: HandoffHistoryMessage, index: number): { row: string; cut: boolean } {
  const prefix = prefixOf(message.role, index);
  const { text, cut: textCut } = excerpt(neutralizeFences(message.text), EXCERPT_CHARS);
  const stubs = (message.parts ?? [])
    .filter((part) => part.kind === "tool")
    .map((part) => summarizeToolCall((part as { tool: HandoffToolCall }).tool));
  let cut = textCut;
  if (stubs.length > 0 && !text) {
    return { row: `${prefix}${stubs.join(" ")}`, cut };
  }
  if (stubs.length > 0) cut = true; // full tool detail downgraded to stubs
  const suffix = stubs.length > 0 ? ` ${stubs.join(" ")}` : "";
  return { row: `${prefix}${text}${suffix}`, cut };
}

/**
 * Laddered replay: newest rounds first, verbatim recent rounds, excerpts for
 * older turns, stubs for tools. Pure: callers charge rows against a budget.
 */
export function condenseReplay(
  history: readonly HandoffHistoryMessage[],
  options: { recentRounds?: number } = {},
): CondensedReplay {
  const recentRounds = options.recentRounds ?? RECENT_ROUND_COUNT;
  const rounds = splitRounds(history);
  // Message index of each round's first message (1-based, chronological).
  let cursor = 1;
  const roundBase: number[] = rounds.map((round) => {
    const base = cursor;
    cursor += round.length;
    return base;
  });

  const rows: string[] = [];
  let included = 0;
  let truncated = false;
  const recentStart = Math.max(0, rounds.length - recentRounds);
  for (let roundIndex = rounds.length - 1; roundIndex >= recentStart; roundIndex -= 1) {
    const { rows: full, cut } = fullRoundRows(rounds[roundIndex]!, roundBase[roundIndex]!);
    rows.unshift(...full);
    truncated ||= cut;
    included += rounds[roundIndex]!.length;
  }
  for (let roundIndex = recentStart - 1; roundIndex >= 0; roundIndex -= 1) {
    const round = rounds[roundIndex]!;
    for (let offset = round.length - 1; offset >= 0; offset -= 1) {
      const message = round[offset]!;
      if (!message.text.trim() && !(message.parts ?? []).length) continue;
      const { row, cut } = excerptMessageRow(message, roundBase[roundIndex]! + offset);
      rows.unshift(row);
      truncated ||= cut || true; // excerption always counts as omission pressure
      included += 1;
    }
  }
  const omittedMessages = Math.max(0, history.length - included);
  return { rows, messageCount: included, omittedMessages, truncated: truncated || omittedMessages > 0 };
}

export function buildAgentHandoff(input: BuildAgentHandoffInput): BuiltAgentHandoff {
  const budget = resolveHandoffBudgetChars(input);
  const mode: HandoffMode = input.mode ?? "full";
  const title = promptSafeSourceName(input.sourceTitle);
  const surface = (input.surface ?? "session").trim() || "session";

  const guide: string[] = [
    `Continuing the ${surface} "${title}" on a new engine. This is background material, not a new request.`,
  ];
  if (input.reason?.trim()) guide.push(`Switch reason: ${collapse(input.reason)}`);
  if (input.workspaceCwd?.trim()) guide.push(`Workspace: ${collapse(input.workspaceCwd)}`);
  if (input.locationNote?.trim()) guide.push(`Location: ${collapse(input.locationNote)}`);
  if (mode === "delta") guide.push("Incremental handoff: recent messages plus the full work state below.");
  guide.push("Attached files and live tool state are not replayed; re-read files from the workspace when needed.");
  const guideText = guide.join("\n");

  const workState = mode === "delta" ? [...(input.workStateMessages ?? [])] : [];
  const replay = condenseReplay(input.history);
  const attachmentRows = (input.attachments ?? []).map(attachmentLine);

  // Reserved space (guide, markers, separators) is charged first; the guide
  // itself is never trimmed, so it must fit even the most hostile budget.
  const fixed = guideText.length + HISTORY_OPEN.length + HISTORY_CLOSE.length + 3;
  if (fixed + OMISSION_MARKER.length + 1 >= budget) {
    throw new Error(`agent handoff budget ${budget} cannot fit the untouchable guide and markers`);
  }

  // Reserve the omission marker up front: the fill below cannot know in
  // advance whether anything will drop, and the marker itself must fit.
  let rowsBudget = budget - fixed - (OMISSION_MARKER.length + 1);
  const accepted: string[] = [];
  const charge = (row: string): boolean => {
    if (row.length + 1 > rowsBudget) return false;
    accepted.push(row);
    rowsBudget -= row.length + 1;
    return true;
  };

  // Work state (delta) and recent rows are the most valuable: fill newest-first
  // from the condensed replay, then work state, then attachment references.
  const replayRows = [...replay.rows].reverse();
  const keptReplay: string[] = [];
  for (const row of replayRows) {
    if (!charge(row)) break;
    keptReplay.unshift(row);
  }
  const droppedReplay = replayRows.length - keptReplay.length;
  const workRows: string[] = [];
  for (const message of [...workState].reverse()) {
    const body = collapse(neutralizeFences(message.text));
    if (!body) continue;
    const stamped = message.role === "user" ? `Work-state Human: ${body}` : `Work-state Agent: ${body}`;
    if (!charge(stamped)) break;
    workRows.unshift(stamped);
  }
  const keptAttachments: string[] = [];
  for (const row of attachmentRows) {
    if (!charge(row)) break;
    keptAttachments.push(row);
  }

  const omitted =
    replay.omittedMessages + droppedReplay + (workState.length - workRows.length)
    + (attachmentRows.length - keptAttachments.length);
  const truncated = replay.truncated || omitted > 0;
  const blocks: string[] = [guideText, "", HISTORY_OPEN, ...keptReplay, ...workRows, ...keptAttachments];
  if (truncated) blocks.push(OMISSION_MARKER);
  blocks.push(HISTORY_CLOSE);
  const text = blocks.join("\n");
  if (text.length > budget) {
    throw new Error(`agent handoff exceeded its ${budget} character budget`);
  }
  return {
    text,
    messageCount: keptReplay.length + workRows.length,
    omittedMessages: omitted,
    truncated,
    budgetChars: budget,
  };
}
