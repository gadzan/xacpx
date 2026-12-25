import type { MessageChannelRuntime } from "xacpx/plugin-api";

import { normalizeAccountId } from "./auth/accounts.js";

export type WeixinStatusFact = NonNullable<
  ReturnType<NonNullable<MessageChannelRuntime["getStatusFact"]>>
>;

/**
 * Last observed runtime facts, keyed by account id. Only the monitor writes
 * here from real getUpdates outcomes; configuration, login state and startup
 * never create a fact. Absence means "unknown" to the status builder.
 */
const facts = new Map<string, WeixinStatusFact>();
/** Accounts with a live monitor; used so `null` never guesses between accounts. */
const activeAccounts = new Set<string>();

function keyOf(accountId: string): string {
  return normalizeAccountId(accountId);
}

function cloneFact(fact: WeixinStatusFact): WeixinStatusFact {
  return {
    ...(fact.connection ? { connection: { ...fact.connection } } : {}),
    ...(fact.lastVerification ? { lastVerification: { ...fact.lastVerification } } : {}),
  };
}

export function markWeixinConnected(accountId: string): void {
  if (!accountId.trim()) return;
  facts.set(keyOf(accountId), { connection: { state: "connected" } });
}

export function markWeixinReconnecting(
  accountId: string,
  errorCode: string,
  retryAt: number,
): void {
  if (!accountId.trim()) return;
  facts.set(keyOf(accountId), {
    connection: { state: "reconnecting", errorCode, retryAt },
  });
}

export function markWeixinPaused(
  accountId: string,
  errorCode: string,
  retryAt: number,
): void {
  if (!accountId.trim()) return;
  facts.set(keyOf(accountId), {
    connection: { state: "disconnected", errorCode, retryAt },
  });
}

export function activateWeixinAccount(accountId: string): void {
  if (!accountId.trim()) return;
  const key = keyOf(accountId);
  activeAccounts.add(key);
  facts.delete(key);
}

export function clearWeixinStatus(accountId: string): void {
  if (!accountId.trim()) return;
  facts.delete(keyOf(accountId));
}

export function deactivateWeixinAccount(accountId: string): void {
  if (!accountId.trim()) return;
  const key = keyOf(accountId);
  activeAccounts.delete(key);
  facts.delete(key);
}

export function clearAllWeixinStatus(): void {
  facts.clear();
  activeAccounts.clear();
}

/**
 * Per-account read used by WeixinChannel.getStatusFact. `null` means the
 * single/default account: report only when exactly one account has an
 * observed fact, never guess between multiple accounts.
 */
export function getWeixinStatusFact(accountId: string | null): WeixinStatusFact | undefined {
  if (accountId !== null && accountId.trim()) {
    const fact = facts.get(keyOf(accountId));
    return fact ? cloneFact(fact) : undefined;
  }
  if (activeAccounts.size > 1) return undefined;
  if (activeAccounts.size === 1) {
    const onlyKey = activeAccounts.values().next().value as string;
    const fact = facts.get(onlyKey);
    return fact ? cloneFact(fact) : undefined;
  }
  if (facts.size !== 1) return undefined;
  const only = facts.values().next().value as WeixinStatusFact | undefined;
  return only ? cloneFact(only) : undefined;
}
