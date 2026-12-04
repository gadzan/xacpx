/**
 * Argument-reading primitives for a plugin's `channel` CLI provider.
 *
 * The providers have different flags, but the two failure modes they all guard
 * are identical: a boolean flag must spell `true` or `false`, and a value flag
 * must not swallow the next flag. Keeping those rules here makes every plugin
 * report the same message for the same mistake.
 */

export function parseBooleanFlag(
  value: string,
  flagName: string,
): { ok: true; value: boolean } | { ok: false; message: string } {
  if (value === "true") return { ok: true, value: true };
  if (value === "false") return { ok: true, value: false };
  return { ok: false, message: `${flagName} must be true or false` };
}

export function takeFlagValue(
  args: string[],
  index: number,
  flagName: string,
): { ok: true; value: string; nextIndex: number } | { ok: false; message: string } {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    return { ok: false, message: `${flagName} requires a value` };
  }
  return { ok: true, value, nextIndex: index + 1 };
}

export function stringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
