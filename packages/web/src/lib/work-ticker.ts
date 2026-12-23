import type { TurnPartView } from "./turn-parts";

export const WORK_TICKER_THROTTLE_MS = 250;

export type TickerKind = "tool" | "thinking" | "plan";
export type TickerStatus = "running" | "completed" | "error";

/** One row of the live work-process micro-window. */
export interface TickerEntry {
  /** Stable identity: a tool keeps its row when its status changes. */
  key: string;
  kind: TickerKind;
  status: TickerStatus;
  label: string;
  /** Consecutive identical completed tools collapse to `×N`. */
  count?: number;
  /** Completed / total plan progress, e.g. `2/4`. */
  progress?: string;
  toolKind?: string;
}

function cleanLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Remove the Markdown marks that make a one-line ticker label look noisy.
 *  Link targets and images are dropped; their visible text is kept. */
function stripReasoningMarkdown(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/```[^\n]*/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/<https?:\/\/[^>]+>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/^\s{0,3}#{1,6}[ \t]*/gm, "")
    .replace(/^\s{0,3}>[ \t]?/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/[*~`]+/g, "")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[^A-Za-z0-9_])_([^_]+)_(?=$|[^A-Za-z0-9_])/g, "$1$2")
    .replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, "$1");
}

/** The latest non-empty sentence, with Markdown stripped and a hard 96-char
 *  bound. Sentence separators are not invented: newlines and real terminal
 *  punctuation only. */
export function tickerThinkingLabel(text: string): string {
  const cleaned = stripReasoningMarkdown(text);
  const pieces = cleaned
    .split(/\r?\n+|(?<=[。！？])|(?<=[.!?])(?=\s|$)/u)
    .map((piece) => cleanLine(piece))
    .filter(Boolean);
  const latest = pieces.at(-1) ?? "";
  return latest.slice(0, 96);
}

function toolStatus(status: "running" | "success" | "error"): TickerStatus {
  return status === "success" ? "completed" : status;
}

function toolLabel(title: string, locale: "zh" | "en"): string {
  return cleanLine(title) || (locale === "zh" ? "工具" : "Tool");
}

function isPinnedRunning(entry: TickerEntry): boolean {
  return entry.status === "running" && (entry.kind === "tool" || entry.kind === "plan");
}

/** Turn parts → ticker rows. Markdown, agent messages, usage and unknown
 *  frames are deliberately excluded: the ticker narrates work, not replies. */
export function extractTickerEntries(parts: TurnPartView[], locale: "zh" | "en"): TickerEntry[] {
  const entries: TickerEntry[] = [];
  const indexByKey = new Map<string, number>();
  const put = (entry: TickerEntry): void => {
    const existing = indexByKey.get(entry.key);
    if (existing === undefined) {
      indexByKey.set(entry.key, entries.length);
      entries.push(entry);
      return;
    }
    // A tool's running → completed / error update reuses its key and row.
    entries[existing] = entry;
  };

  for (const part of parts) {
    if (part.type === "tool") {
      const key = `tool:${part.step.toolCallId || part.key}`;
      put({
        key,
        kind: "tool",
        status: toolStatus(part.step.status),
        label: toolLabel(part.step.title, locale),
        ...(part.step.kind ? { toolKind: part.step.kind } : {}),
      });
      continue;
    }
    if (part.type === "reasoning") {
      const label = tickerThinkingLabel(part.text);
      if (!label) continue;
      put({
        key: `think:${part.key}`,
        kind: "thinking",
        status: part.streaming ? "running" : "completed",
        label,
      });
      continue;
    }
    if (part.type === "plan") {
      const total = part.entries.length;
      const done = part.entries.filter((entry) => entry.status === "completed").length;
      part.entries.forEach((entry, index) => {
        if (entry.status !== "in_progress") return;
        const label = cleanLine(entry.content);
        if (!label) return;
        put({
          key: `plan:${part.key}:${index}`,
          kind: "plan",
          status: "running",
          label,
          progress: `${done}/${total}`,
        });
      });
    }
  }

  // Only adjacent completed tool rows of the same kind and title merge. A
  // running/error row or any other kind breaks the run.
  const merged: TickerEntry[] = [];
  for (const entry of entries) {
    const previous = merged.at(-1);
    if (
      entry.kind === "tool"
      && entry.status === "completed"
      && previous?.kind === "tool"
      && previous.status === "completed"
      && previous.label === entry.label
      && previous.toolKind === entry.toolKind
    ) {
      previous.count = (previous.count ?? 1) + 1;
      continue;
    }
    merged.push(entry);
  }
  return merged;
}

/** Pick the newest rows, reserving bottom slots for earlier running tools or
 *  in-progress plan items that would otherwise slide out of the window. */
export function selectTickerEntries(entries: TickerEntry[], maxVisible: number): TickerEntry[] {
  const limit = Number.isFinite(maxVisible) ? Math.max(0, Math.floor(maxVisible)) : 0;
  if (limit === 0 || entries.length === 0) return [];
  if (entries.length <= limit) return entries.slice();

  const tailStart = entries.length - limit;
  const pinned = entries.slice(0, tailStart).filter(isPinnedRunning);
  if (pinned.length === 0) return entries.slice(tailStart);
  if (pinned.length >= limit) return pinned.slice(-limit);

  const pinnedKeys = new Set(pinned.map((entry) => entry.key));
  const recent = entries.filter((entry) => !pinnedKeys.has(entry.key)).slice(-(limit - pinned.length));
  return [...recent, ...pinned];
}

export function tickerEntriesEqual(a: readonly TickerEntry[], b: readonly TickerEntry[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((entry, index) => {
    const other = b[index]!;
    return entry.key === other.key
      && entry.kind === other.kind
      && entry.status === other.status
      && entry.label === other.label
      && entry.count === other.count
      && entry.progress === other.progress
      && entry.toolKind === other.toolKind;
  });
}

export interface TickerThrottle {
  push(entries: TickerEntry[]): void;
  flush(): void;
  cancel(): void;
}

function snapshot(entries: readonly TickerEntry[]): TickerEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

/** A tiny leading + trailing throttle for streaming parts. Identical snapshots
 *  never trigger a second render; cancelling on unmount leaves no timer. */
export function createTickerThrottle(
  onEmit: (entries: TickerEntry[]) => void,
  delayMs = WORK_TICKER_THROTTLE_MS,
): TickerThrottle {
  const delay = Math.max(0, delayMs);
  let lastEmitted: TickerEntry[] | null = null;
  let pending: TickerEntry[] | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastEmittedAt = Number.NEGATIVE_INFINITY;

  const emit = (entries: TickerEntry[]): void => {
    lastEmitted = entries;
    lastEmittedAt = Date.now();
    onEmit(entries);
  };

  const flushPending = (): void => {
    timer = null;
    const next = pending;
    pending = null;
    if (!next || (lastEmitted && tickerEntriesEqual(next, lastEmitted))) return;
    emit(next);
  };

  return {
    push(entries) {
      const next = snapshot(entries);
      if (tickerEntriesEqual(next, pending ?? lastEmitted ?? [])) return;
      if (timer === null && Date.now() - lastEmittedAt >= delay) {
        emit(next);
        return;
      }
      pending = next;
      if (timer !== null) return;
      timer = setTimeout(flushPending, Math.max(0, delay - (Date.now() - lastEmittedAt)));
    },
    flush() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      flushPending();
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
