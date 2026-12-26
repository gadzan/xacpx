/**
 * Sensitive-text redaction for auto-review reasons and logs (PR-2).
 *
 * Review reasons travel to the human card, IM channels, and logs. They must
 * never carry credential material. This is a deliberately conservative
 * string scrub for free text (model output reasons, error strings): bearer
 * tokens, `key=value` secrets, long opaque tokens, and credential-shaped
 * assignments are replaced wholesale. It complements — never replaces — the
 * structured redlines (no apiKey in settings views, no key in review
 * payloads): the configured API key itself is simply never placed into any
 * text this module scrubs.
 */

const REDACTED = "[redacted]";

const PATTERNS: readonly RegExp[] = [
  // Authorization-style headers / bearer tokens.
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  // key=value / key: value secret assignments.
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|credential|authorization|cookie)\s*[:=]\s*\S+/gi,
  // Common provider key shapes.
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{8,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{8,}/g,
  // Long opaque tokens (the V12-style sentinel shape and friends).
  /\b[A-Za-z0-9]{24,}\b/g,
];

/** Replace credential-shaped substrings in free text. Never throws. */
export function redactSensitiveText(text: string): string {
  let out = text;
  for (const pattern of PATTERNS) {
    out = out.replace(pattern, (match) => {
      // Keep a recognizable assignment skeleton so the surviving reason
      // still reads sensibly, but never any of the secret value itself.
      const eq = match.indexOf("=");
      const colon = match.indexOf(":");
      const sep = eq >= 0 && (colon < 0 || eq < colon) ? eq : colon;
      if (sep > 0 && sep <= 32 && /^[A-Za-z_-]+\s*$/.test(match.slice(0, sep))) {
        return `${match.slice(0, sep + 1)}${REDACTED}`;
      }
      return REDACTED;
    });
  }
  return out;
}

/** Truncate to `max` chars after redaction; ellipsize with a single char. */
export function redactAndTruncate(text: string, max: number): string {
  const redacted = redactSensitiveText(text);
  if (redacted.length <= max) return redacted;
  if (max <= 1) return redacted.slice(0, Math.max(0, max));
  return `${redacted.slice(0, max - 1)}…`;
}
