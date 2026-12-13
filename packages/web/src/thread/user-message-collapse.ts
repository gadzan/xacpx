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
