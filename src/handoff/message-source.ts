/**
 * Two-level source-name disinfection for handoff headers.
 *
 * Level 1 (`sanitizeSourceName`) removes line breaks, control characters,
 * zero-width characters, and fence delimiters so a hostile title can never
 * break the header line or smuggle a closing marker through.
 *
 * Level 2 (`promptSafeSourceName`) additionally fullwidths square/angle
 * brackets, so a malicious username, bot name, or quoted body can never
 * forge `[Assistant]` / `[Human]` / `[System]` role structure past the
 * history boundary.
 */

export const MAX_SOURCE_NAME_CHARS = 80;

const FENCE_TOKENS = ["<<<HISTORY", ">>>END HISTORY", "<xacpx-message>", "</xacpx-message>"];

// Zero-width / invisible format characters (stripped before whitespace
// collapsing: JS \s matches \uFEFF, which must vanish, not become a space).
const ZEROWIDTH_RE = /[\u200b-\u200d\u2060\ufeff]/gu;
// Leftover C0/C1 controls and DEL after collapsing (newlines etc. are
// already folded to spaces by then).
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/gu;

export function sanitizeSourceName(raw: string, maxChars: number = MAX_SOURCE_NAME_CHARS): string {
  let text = typeof raw === "string" ? raw : String(raw ?? "");
  for (const token of FENCE_TOKENS) text = text.split(token).join("");
  // Collapse whitespace first so a newline becomes a space, then strip the
  // invisible characters that remain (controls, zero-width markers).
  text = text.replace(ZEROWIDTH_RE, "").replace(/\s+/gu, " ").replace(CONTROL_RE, "").trim();
  const limit = Math.max(1, Math.floor(maxChars));
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
}

/**
 * Prompt-safe variant: after level-1 disinfection, fullwidth `[` `]` `<` `>`
 * so forged role prefixes and tag structures become inert display text.
 */
export function promptSafeSourceName(raw: string, maxChars: number = MAX_SOURCE_NAME_CHARS): string {
  return sanitizeSourceName(raw, maxChars)
    .replaceAll("[", "［")
    .replaceAll("]", "］")
    .replaceAll("<", "＜")
    .replaceAll(">", "＞");
}
