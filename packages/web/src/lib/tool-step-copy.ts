/**
 * Extracts the copyable command and full output text from a tool step.
 *
 * Shapes mirror what `ToolDetail.vue` actually renders: inputs carry the
 * executable text under `command`/`cmd`/`script` (or a bare string), and
 * outputs are strings, ACP content-part arrays (`{ type: "text", text }`),
 * or structured records whose readable fields are `stdout`/`stderr`/
 * `output`/`text` (in that display order). Anything else object-shaped
 * falls back to pretty JSON so no information is lost. Extraction always
 * reads the step's full untruncated payload, never the collapsed view.
 */
import type { ToolStepView } from "./turn-parts";

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const COMMAND_KEYS = ["command", "cmd", "script", "input"] as const;

/**
 * The command (or primary input text) a step ran with:
 * - bare string input → itself (trimmed check only; the copy keeps the
 *   exact text the step ran, leading/trailing whitespace included),
 * - `{ command | cmd | script | input }` string field → that field,
 * - anything else (file writes, structured args) → null: there is no
 *   single "command" worth a one-click copy button.
 */
export function extractToolCommandText(step: ToolStepView): string | null {
  const raw = step.rawInput;
  if (typeof raw === "string") return raw.trim() ? raw : null;
  const record = recordOf(raw);
  if (!record) return null;
  for (const key of COMMAND_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

function stringifyValue(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const text = value.map((entry) => {
      if (typeof entry === "string") return entry;
      const record = recordOf(entry);
      if (typeof record?.text === "string") return record.text;
      const content = recordOf(record?.content);
      if (typeof content?.text === "string") return content.text;
      try { return JSON.stringify(entry); } catch { return String(entry); }
    }).filter(Boolean).join("\n");
    return text;
  }
  return stringifyUnknown(value);
}

function stringifyUnknown(value: unknown): string {
  try { return JSON.stringify(value, null, 2) ?? ""; } catch { return String(value); }
}

const OUTPUT_KEYS = ["stdout", "stderr", "output", "text"] as const;

/**
 * Readable output text for a raw output/content value: structured
 * `{ stdout, stderr, output, text }` records are copied as the readable
 * fields joined in display order (stderr after stdout), not escaped JSON;
 * other objects fall back to pretty JSON.
 */
function outputTextOf(value: unknown): string {
  const record = recordOf(value);
  if (record) {
    // An empty object is empty output (same rule as an empty array),
    // never a literal "{}" to copy.
    if (Object.keys(record).length === 0) return "";
    const parts: string[] = [];
    for (const key of OUTPUT_KEYS) {
      const field = record[key];
      if (field === undefined || field === null) continue;
      const text = stringifyValue(field);
      if (text) parts.push(text);
    }
    if (parts.length) return parts.join("\n");
  }
  return stringifyValue(value);
}

/**
 * The complete, untruncated output text of a step: raw output, falling
 * back to content when the raw output extracts to blank, plus
 * `step.error` appended when it is not already part of that text — the
 * same rule the error banner uses. An error-only step copies just the
 * error. Blank everywhere → null.
 */
export function extractToolOutputText(step: ToolStepView): string | null {
  let text = step.rawOutput === undefined || step.rawOutput === null ? "" : outputTextOf(step.rawOutput);
  if (!text.trim()) {
    text = step.content === undefined || step.content === null ? "" : outputTextOf(step.content);
  }
  const error = step.error?.trim() ?? "";
  if (error && !text.includes(error)) {
    text = text.trim() ? `${text}\n${step.error}` : (step.error ?? "");
  }
  return text.trim() ? text : null;
}
