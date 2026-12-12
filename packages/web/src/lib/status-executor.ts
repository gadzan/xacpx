/**
 * The conversation's own `/status` preference, exactly as the server stores it:
 * `settings.composer.commandDefaults["/status"] === "default"` pins this
 * conversation to the official handler. Anything else is not a preference.
 */
export function pinsOfficialStatus(thread: unknown): boolean {
  const settings = recordOf(recordOf(thread)?.settings);
  const composer = recordOf(settings?.composer);
  const defaults = recordOf(composer?.commandDefaults);
  return defaults?.["/status"] === "default";
}

/** The canonical `/status` row in the command catalog, as every surface matches it. */
export function isStatusCommandName(name: string): boolean {
  return name.trim().toLowerCase() === "/status";
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
