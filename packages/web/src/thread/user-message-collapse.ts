/**
 * Visual-line estimate for auto-collapsing long user messages in the
 * timeline. Pure and layout-free: explicit line breaks count one each,
 * and each logical line is wrapped by width where CJK / full-width
 * characters count double. Thresholds mirror the product rule (ordinary
 * user messages collapse past 14 visual lines; scheduler/automation
 * messages use the tighter 4-line threshold).
 */
export const LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD = 14;
export const AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD = 4;

const HALF_WIDTH_UNITS_PER_VISUAL_LINE = 60;

const WIDE_CHAR_RE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/g;

const LINE_BREAK_RE = /\r\n|\r|\n/;

function estimateLogicalLineVisualLines(line: string): number {
  if (!line) return 1;
  const wideCount = line.match(WIDE_CHAR_RE)?.length ?? 0;
  const units = line.length + wideCount;
  return Math.max(1, Math.ceil(units / HALF_WIDTH_UNITS_PER_VISUAL_LINE));
}

/** Estimated visual rows for `text` in a typical user-message bubble. */
export function estimateUserMessageVisualLines(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let visualLines = 0;
  for (const line of trimmed.split(LINE_BREAK_RE)) {
    visualLines += estimateLogicalLineVisualLines(line);
  }
  return visualLines;
}

export function shouldCollapseUserMessage(
  text: string,
  threshold: number = LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD,
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  let visualLines = 0;
  for (const line of trimmed.split(LINE_BREAK_RE)) {
    visualLines += estimateLogicalLineVisualLines(line);
    if (visualLines > threshold) return true;
  }
  return false;
}

/** Threshold for a payload: the automation threshold only when the
 *  message is verifiably scheduler-sourced, otherwise the ordinary one. */
export function userMessageCollapseThreshold(isSchedulerSourced: boolean): number {
  return isSchedulerSourced
    ? AUTOMATION_USER_MESSAGE_VISUAL_LINE_THRESHOLD
    : LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD;
}

/**
 * Collapsed height, in visual lines. These are the two numbers the collapsed
 * bubble clamps to: an ordinary long message shows ten lines, a scheduler
 * automation shows three (it is usually a machine-written paragraph the reader
 * did not type and rarely needs in full).
 */
export const COLLAPSED_VISUAL_LINES = 10;
export const AUTOMATION_COLLAPSED_VISUAL_LINES = 3;

export function collapsedVisualLines(isSchedulerSourced: boolean): number {
  return isSchedulerSourced ? AUTOMATION_COLLAPSED_VISUAL_LINES : COLLAPSED_VISUAL_LINES;
}

/** Cheapest possible "could this possibly be long?" test, used to decide
 *  whether a message is worth measuring at all. Every line can wrap to at
 *  least MIN_UNITS_PER_LINE half-width units, so this never says no about a
 *  message the ruler below would call long. */
const MIN_HALF_WIDTH_UNITS_PER_VISUAL_LINE = 24;

export function mayExceedVisualLineThreshold(
  text: string,
  threshold: number = LONG_USER_MESSAGE_VISUAL_LINE_THRESHOLD,
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const logicalLines = trimmed.split(LINE_BREAK_RE).length;
  return logicalLines + (trimmed.length * 2) / MIN_HALF_WIDTH_UNITS_PER_VISUAL_LINE > threshold;
}

/** What the DOM actually laid out for one message at one width. */
export interface MeasuredCollapse {
  width: number;
  collapsed: boolean;
}

/** What the cache stores per entry, including the exact characters it charges
 *  the budget so eviction can hand back the same amount it took. */
interface MeasuredEntry extends MeasuredCollapse {
  chars: number;
}

const MEASURED_LIMIT = 500;
const MEASURED_MAX_CHARACTERS = 1_000_000;
const MEASURED_MAX_ENTRY_CHARACTERS = 64 * 1024;
const measured = new Map<string, MeasuredEntry>();
let measuredCharacters = 0;

function measurementKey(text: string, threshold: number): string {
  return `${threshold}\u0000${text}`;
}

/**
 * The ruler is the bubble itself, so a remembered answer is only reused for the
 * same content at the same width: re-wrapping at another width can change how
 * many lines a message takes.
 */
export function readMeasuredUserMessage(
  text: string,
  threshold: number,
  width: number,
): boolean | undefined {
  const entry = measured.get(measurementKey(text, threshold));
  if (!entry || entry.width !== width) return undefined;
  return entry.collapsed;
}

export function rememberMeasuredUserMessage(
  text: string,
  threshold: number,
  width: number,
  collapsed: boolean,
): void {
  if (text.length > MEASURED_MAX_ENTRY_CHARACTERS) return;
  const key = measurementKey(text, threshold);
  // Charge exactly `chars` on the way in and give exactly that back on the way
  // out: the key carries a threshold prefix, so subtracting the key length
  // would over-refund and walk the budget negative until the cap stopped
  // evicting at all.
  const chars = text.length;
  const previous = measured.get(key);
  if (previous) {
    measured.delete(key);
    measuredCharacters -= previous.chars;
  }
  measuredCharacters += chars;
  measured.set(key, { width, collapsed, chars });
  while (measured.size > MEASURED_LIMIT || measuredCharacters > MEASURED_MAX_CHARACTERS) {
    const oldestKey = measured.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = measured.get(oldestKey);
    measured.delete(oldestKey);
    if (oldest) measuredCharacters -= oldest.chars;
  }
}

/** Test seam: forget every remembered measurement. */
export function resetMeasuredUserMessages(): void {
  measured.clear();
  measuredCharacters = 0;
}

/** Test seam: the characters currently charged against the cache budget. */
export function measuredUserMessageCharacters(): number {
  return measuredCharacters;
}
