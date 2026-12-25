import type { ChannelRuntimeConfig } from "../../config/types";

/**
 * Builds the single-account flat validation probe shared by CLI account add
 * and credential save. Returns null when the channel has no accounts map or
 * the target account is absent.
 */
export function buildAccountValidationProbe(
  existing: ChannelRuntimeConfig,
  accountId: string,
  channelLevelKeys: ReadonlySet<string>,
): ChannelRuntimeConfig | null {
  const options = (existing.options as Record<string, unknown> | undefined) ?? {};
  const accounts = options.accounts;
  if (accounts === undefined || accounts === null) return null;
  if (typeof accounts !== "object") return null;
  const accountMap = accounts as Record<string, Record<string, unknown>>;
  if (!(accountId in accountMap)) return null;
  const account = accountMap[accountId];
  const flatOptions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (channelLevelKeys.has(key)) continue;
    flatOptions[key] = value;
  }
  Object.assign(flatOptions, account);
  delete flatOptions.enabled;
  delete flatOptions.name;
  return { id: existing.id, type: existing.type, enabled: existing.enabled, options: flatOptions };
}
