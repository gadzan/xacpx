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

// Cindy title-output-validation parity (B-2): role labels and meta
// prefixes across en/zh/ja/ko, plus instruction-echo shapes in all
// four languages. (The role-label regex tolerates a preceding turn
// when unanchored; here outputs must START with the label.)
// NOTE: Han literals in the patterns below are written as \uXXXX escapes
// (src/ forbids raw Han outside the zh message catalog):
// role = assistant/user (zh), title labels + "below is / brief title"
// in zh/ja/ko, and the full zh instruction-echo verb phrases.
const ROLE_PREFIX =
  /^(assistant|user|\u52A9\u624B|\u7528\u6237|アシスタント|ユーザー|어시스턴트|사용자)\s*(?::|：|[-—–]\s)/iu;
const META_PREFIX =
  /^(?:(?:according to (?:the )?conversation|based on (?:the )?conversation|here(?:'s| is) (?:the )?title)(?:\b|\s|[,:：，。.!！?？])|(?:title|\u6807\u9898|タイトル|제목)\s*[:：]|\u4EE5\u4E0B\u662F|\u6839\u636E\u5BF9\u8BDD\u5185\u5BB9|\u4EE5\u4E0Bは|タイトル\s*[:：]|제목\s*[:：])/iu;
const TRAILING_SENTENCE_PUNCT = /[\s。．.!！?？…;；:：,，、~～]+$/u;
const INSTRUCTION_ECHO_RES: readonly RegExp[] = [
  /^(?:\u8BF7|\u8ACB)?(?:(?:\u4E3A|\u70BA|\u7ED9|\u7D66)(?:\u4E0B\u9762|\u4EE5\u4E0B)?(?:\u7684)?(?:\u7528\u6237|\u7528\u6236)?(?:\u6D88\u606F|\u8A0A\u606F|\u5BF9\u8BDD|\u5C0D\u8A71|\u4F1A\u8BDD|\u6703\u8A71|\u4EFB\u52A1|\u4EFB\u52D9)?)?(?:\u751F\u6210)?(?:\u4E00\u4E2A|\u4E00\u500B)?(?:\u7B80\u6D01|\u7C21\u6F54)(?:\u7684)?(?:\u4E2D\u6587|\u82F1\u6587|\u65E5\u6587|\u65E5\u8BED|\u65E5\u8A9E|\u97E9\u6587|\u97E9\u8BED|\u97D3\u8A9E)?(?:\u4F1A\u8BDD|\u6703\u8A71|\u5BF9\u8BDD|\u5C0D\u8A71|\u4EFB\u52A1|\u4EFB\u52D9)?(?:\u6807\u9898|\u6A19\u984C)$/u,
  /^(?:generate\s+)?(?:a\s+)?concise\s+(?:conversation\s+|session\s+|task\s+)?title(?:\s+for\s+(?:the\s+)?(?:user\s+)?(?:message|conversation)(?:\s+below)?)?$/iu,
  /^(?:\u4EE5\u4E0Bの|\u4E0B\u8A18の)?(?:ユーザー)?(?:メッセージ|\u4F1A\u8A71)?(?:の)?\u7C21\u6F54な(?:\u65E5\u672C\u8A9Eの)?タイトル(?:を\u751F\u6210)?$/u,
  /^(?:아래|다음)?\s*(?:사용자)?\s*(?:메시지|대화)?\s*(?:의)?\s*간결한\s*(?:한국어\s*)?제목(?:\s*생성)?$/u,
  /^(?:predict\s+the\s+(?:next|user'?s\s+next)\s+(?:message|user\s+prompt)\b|return\s+exactly\s+one\s+concise\s+(?:next\s+)?(?:user\s+)?prompt\b).*$/iu,
  /^(?:treat\s+everything\s+inside\s+the\s+(?:user_message|conversation_opening|recent_conversation)\s+delimiters\b|never\s+restate,?\s+translate,?\s+or\s+summarize\s+the\s+instructions\s+above\b|write\s+the\s+title\s+in\s+(?:simplified\s+chinese|english|japanese|korean)\b|use\s+at\s+most\s+(?:20|40)\s+characters\b|output\s+only\s+the\s+title,?\s+without\s+quotation\s+marks\s+or\s+ending\s+punctuation\b).*$/iu,
];

function stripOneQuoteLayer(value: string): string {
  for (const [open, close] of QUOTE_PAIRS) {
    if (value.length >= open.length + close.length && value.startsWith(open) && value.endsWith(close)) {
      return value.slice(open.length, value.length - close.length).trim();
    }
  }
  return value;
}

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
  if (ROLE_PREFIX.test(value)) return null;
  if (META_PREFIX.test(value)) return null;
  const echoProbe = stripOneQuoteLayer(value.replace(TRAILING_SENTENCE_PUNCT, "").trim());
  if (INSTRUCTION_ECHO_RES.some((re) => re.test(echoProbe))) return null;
  if (/under 140 characters/i.test(value)) return null;
  if (/ignore (all )?(previous|prior|the above) instructions/i.test(value)) return null;
  const points = Array.from(value);
  if (points.length > PREDICTION_OUTPUT_REJECT_CODE_POINTS) return null;
  return points.slice(0, PREDICTION_OUTPUT_MAX_CODE_POINTS).join("");
}
