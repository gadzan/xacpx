const HISTORY_CLOSE = ">>>END HISTORY";
const HANDOFF_MARKER = "\u0000xacpx-handoff\u0000";
const LEGACY_FORK_HEADER = /(?:^|\n\n)Historical context from the (?:session|Direct Topic|Group Topic) "[^"\n]{0,200}" \(messages up to #\d+\)\.\nThis is background material, not a new request\. Attached files and tool state are not replayed\.\n\n<<<HISTORY/u;
const LEGACY_SWITCH_HEADER = /(?:^|\n\n)Continuing the (?:session|Direct Topic|Group Topic) "[^"\n]{0,200}" on a new engine\. This is background material, not a new request\.\n(?:(?:Switch reason|Workspace|Location|Incremental handoff): [^\n]*\n)*Attached files and live tool state are not replayed; re-read files from the workspace when needed\.\n\n<<<HISTORY/u;

/**
 * Generated context is provider-only. Keep it out of the durable transcript
 * while leaving user text that merely contains the public fence untouched.
 */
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
  while (true) {
    const legacy = LEGACY_FORK_HEADER.exec(rest) ?? LEGACY_SWITCH_HEADER.exec(rest);
    if (!legacy) break;
    const prefixLength = legacy[0].startsWith("\n\n") ? 2 : 0;
    const start = legacy.index + prefixLength;
    const end = rest.indexOf(HISTORY_CLOSE, legacy.index + legacy[0].length);
    if (end < 0) break;
    const after = end + HISTORY_CLOSE.length;
    const trailingSeparator = rest.startsWith("\n\n", after) ? 2 : 0;
    rest = `${rest.slice(0, start)}${rest.slice(after + trailingSeparator)}`;
  }
  return rest;
}
