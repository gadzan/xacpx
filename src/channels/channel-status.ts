import type { ChannelStatusRow, ChannelStatusSnapshot } from "@ganglion/xacpx-relay-protocol";

import type { ChannelRuntimeConfig } from "../config/types";
import { listKnownPlugins } from "../plugins/known-plugins";
import type { ChannelCliProvider } from "./cli/provider";
import type { ChannelRuntimeStatusFact } from "./types";

/**
 * Single builder behind every channel-status surface (IM-008 / IM-007 B1):
 * the daemon RPC, `xacpx channel list/show`, and later the Web UI all render
 * this one snapshot shape. Callers sample their sources ONCE (config list,
 * registered/internal runtime facts) and hand the samples in; the builder
 * itself performs no I/O, starts nothing, probes nothing, and never reads a
 * credential value beyond asking the owning provider whether an account is
 * configured.
 *
 * Absence is reported as absence: no runtime fact -> connection `unknown`
 * and verification `unverified`; no provider derivation -> configured
 * `null`. Nothing here infers "connected" from configured/registered.
 */
export interface ChannelStatusBuildInput {
  channels?: readonly ChannelRuntimeConfig[];
  registeredTypes?: ReadonlySet<string>;
  installedTypes?: ReadonlySet<string>;
  loadFailedTypes?: ReadonlySet<string>;
  providers?: ReadonlyMap<string, ChannelCliProvider | null | undefined>;
  runtimeFacts?: ReadonlyMap<string, ChannelRuntimeStatusFact>;
  failedStarts?: ReadonlyMap<string, { code: string; at: number }>;
  now?: number;
}

/**
 * Map a raw failure message to a desensitized reason code. The message
 * itself is never stored or returned — only the code crosses into status
 * surfaces, so tokens/URLs inside error text cannot leak through them.
 */
export function classifyChannelError(message: string): string {
  const text = message.toLowerCase();
  if (/conflict|already (connected|logged in)|duplicate.*session|session.*conflict/.test(text)) {
    return "conflict_duplicate";
  }
  if (/timeout|timed out|etimedout/.test(text)) return "timeout";
  if (/\b401\b|unauthor|invalid.token|invalid_grant|access denied|forbidden|token.*(invalid|expired|revoked)/.test(text)) {
    return "auth_rejected";
  }
  if (/econnrefused|enotfound|getaddrinfo|network|dns|fetch failed|socket/.test(text)) {
    return "network_unreachable";
  }
  return "start_failed";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Per-account expansion of one config entry, in config order. */
export function expandChannelAccounts(
  channel: ChannelRuntimeConfig,
): Array<{ accountId: string | null; enabled: boolean }> {
  const accounts = channel.options?.accounts;
  if (isRecord(accounts) && Object.keys(accounts).length > 0) {
    return Object.entries(accounts).map(([accountId, value]) => ({
      accountId,
      enabled: channel.enabled && !(isRecord(value) && value.enabled === false),
    }));
  }
  return [{ accountId: null, enabled: channel.enabled }];
}

function deriveConfigured(
  channel: ChannelRuntimeConfig,
  accountId: string | null,
  provider: ChannelCliProvider | null | undefined,
  multiAccount: boolean,
): boolean | null {
  if (provider?.isAccountConfigured) {
    try {
      return provider.isAccountConfigured(channel, accountId);
    } catch {
      return null;
    }
  }
  if (!provider || multiAccount) return null;
  try {
    return provider.validateConfig(channel).length === 0;
  } catch {
    return null;
  }
}

export function buildChannelStatusSnapshot(input: ChannelStatusBuildInput): ChannelStatusSnapshot {
  const now = input.now ?? Date.now();
  const channels = input.channels ?? [];
  const byType = new Map<string, ChannelRuntimeConfig>();
  for (const channel of channels) {
    if (!byType.has(channel.type)) byType.set(channel.type, channel);
  }

  const orderedTypes: string[] = [];
  const seen = new Set<string>();
  const pushType = (type: string) => {
    if (type && !seen.has(type)) {
      seen.add(type);
      orderedTypes.push(type);
    }
  };
  for (const channel of channels) pushType(channel.type);
  for (const known of listKnownPlugins()) {
    for (const type of known.channels) pushType(type);
  }
  const extras = new Set<string>([
    ...(input.registeredTypes ?? []),
    ...(input.installedTypes ?? []),
    ...(input.loadFailedTypes ?? []),
    ...(input.failedStarts?.keys() ?? []),
  ]);
  for (const type of [...extras].sort()) pushType(type);

  const rows: ChannelStatusRow[] = [];
  for (const type of orderedTypes) {
    const channel = byType.get(type);
    const provider = input.providers?.get(type);
    const installed: ChannelStatusRow["installed"] = input.loadFailedTypes?.has(type)
      ? "load_failed"
      : input.registeredTypes?.has(type) || input.installedTypes?.has(type)
        ? "installed"
        : "not_installed";
    const fact = input.runtimeFacts?.get(type);
    const lastError = input.failedStarts?.get(type) ?? null;
    const accounts = channel
      ? expandChannelAccounts(channel)
      : [{ accountId: null, enabled: false }];

    for (const account of accounts) {
      rows.push({
        type,
        accountId: account.accountId,
        installed,
        enabled: account.enabled,
        configured: channel
          ? deriveConfigured(channel, account.accountId, provider, accounts.length > 1)
          : false,
        verification: fact?.lastVerification?.result === "verified"
          ? { state: "verified", verifiedAt: fact.lastVerification.at }
          : fact?.lastVerification?.result === "failed"
            ? { state: "failed", verifiedAt: fact.lastVerification.at, errorCode: fact.lastVerification.errorCode }
            : { state: "unverified" },
        connection: fact?.connection
          ? {
              state: fact.connection.state,
              ...(fact.connection.errorCode ? { errorCode: fact.connection.errorCode } : {}),
              ...(fact.connection.retryAt ? { retryAt: fact.connection.retryAt } : {}),
            }
          : { state: "unknown" },
        lastError,
      });
    }
  }

  return { generatedAt: now, channels: rows };
}
