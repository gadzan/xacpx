/**
 * Prediction prompt assembly and output cleaning (pure).
 *
 * The conversation and working directory are untrusted data: they enter
 * the user prompt XML-escaped inside `<recent_conversation>` /
 * `<working_dir>` zones, so a forged closing tag in thread content can
 * never break out. The system instruction is fixed and carries no user
 * content. Model output is cleaned strictly: single line, no markdown
 * fences/headings/role or meta prefixes, no instruction echo, one
 * wrapping-quote layer stripped, capped at 140 code points. Anything
 * else is rejected (`null`) rather than shown.
 */

export const PREDICTION_OUTPUT_MAX_CODE_POINTS = 140;
export const PREDICTION_OUTPUT_REJECT_CODE_POINTS = 512;

export function escapePredictionXmlData(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export interface PredictionPrompt {
  system: string;
  user: string;
  /** Single-string form for single-turn transports (ACP fallback). */
  promptForAcp: string;
}

export function buildPredictionPrompt(input: {
  context: string;
  workspacePath?: string;
  locale?: string;
}): PredictionPrompt {
  const system = [
    "You are a prompt-prediction utility. Given a recent conversation, reply with exactly one concise next user prompt the user might plausibly type next.",
    "Reply with the prompt text only: no quotes, no preamble, no role labels, no markdown. Keep it under 140 characters.",
    ...(input.locale ? [`Prefer replies in locale ${input.locale}.`] : []),
  ].join(" ");
  const userLines = [
    "Predict the user's next message.",
    ...(input.workspacePath
      ? [`<working_dir>${escapePredictionXmlData(input.workspacePath)}</working_dir>`]
      : []),
    "<recent_conversation>",
    escapePredictionXmlData(input.context),
    "</recent_conversation>",
  ];
  const user = userLines.join("\n");
  return { system, user, promptForAcp: `${system}\n\n${user}` };
}

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["「", "」"],
  ["『", "』"],
  ["“", "”"],
  ["‘", "’"],
  ['"', '"'],
  ["'", "'"],
];

const ROLE_PREFIX = /^(assistant|user)\s*[:：\-]\s*/i;
const ROLE_PREFIX_CJK = /^(助手|用户)\s*[:：\-]\s*/;
const META_PREFIX = /^(根据对话内容|标题|title|here is|here's|below is)\b\s*[:：]?\s*/i;
const META_PREFIX_CJK = /^根据对话内容|^标题\s*[:：]\s*/;

/**
 * Clean a raw model reply into a displayable prediction, or reject it.
 * Mirrors Cindy `validateTitleOutput` discipline at prediction scale:
 * multi-line output, fences, headings, role/meta prefixes and
 * instruction echo are rejected (never truncated into shape); valid
 * output is capped at 140 code points (Unicode-safe).
 */
export function cleanPredictionOutput(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  if (/[\n\r\u2028\u2029]/.test(trimmed)) return null;
  let value = trimmed.replace(/\s+/g, " ");
  for (const [open, close] of QUOTE_PAIRS) {
    if (value.length >= open.length + close.length && value.startsWith(open) && value.endsWith(close)) {
      value = value.slice(open.length, value.length - close.length).trim();
      break;
    }
  }
  if (value.length === 0) return null;
  if (value.includes("```")) return null;
  if (/^#{1,6}\s/.test(value)) return null;
  if (ROLE_PREFIX.test(value) || ROLE_PREFIX_CJK.test(value)) return null;
  if (META_PREFIX.test(value) || META_PREFIX_CJK.test(value)) return null;
  if (/under 140 characters/i.test(value)) return null;
  if (/ignore (all )?(previous|prior|the above) instructions/i.test(value)) return null;
  const points = Array.from(value);
  if (points.length > PREDICTION_OUTPUT_REJECT_CODE_POINTS) return null;
  return points.slice(0, PREDICTION_OUTPUT_MAX_CODE_POINTS).join("");
}
