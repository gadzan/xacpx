import type { ChannelVerifyResult } from "@ganglion/xacpx-relay-protocol";

import type { ChannelRuntimeConfig } from "../config/types";
import type { ChannelCliProvider } from "./cli/provider";
import {
  classifyChannelError,
  expandChannelAccounts,
  sanitizeChannelErrorCode,
} from "./channel-status";
import type { ChannelVerifyOutcome, MessageChannelRuntime } from "./types";

/**
 * Explicit auth-verification service (IM-018 / IM-007 B2 first batch).
 *
 * Bound to ONE instance's live registry + config: the target machine is
 * selected by Hub routing / local dispatch, never by a caller-supplied
 * machine id inside this service, and the probe always uses the account's
 * STORED credentials — the request cannot carry a token (the RPC schema
 * is strict). Only feishu and discord implement `verifyAccount` in this
 * batch; every other type — and a runtime without the probe — reports
 * `unsupported` rather than fabricating a verdict. A completed probe's
 * result is recorded by the owning channel itself (per-account memory);
 * a cancelled probe records nothing, so the previous verdict survives.
 * Probing never starts/stops a channel and never writes config.
 */
export interface ChannelVerifyRequest {
  type: string;
  accountId?: string;
}

export interface ChannelVerifyDeps {
  channels: readonly ChannelRuntimeConfig[];
  runtimes: readonly MessageChannelRuntime[];
  providers?: ReadonlyMap<string, ChannelCliProvider | null | undefined>;
  now?: () => number;
  /** Probe deadline handed to the channel implementation. Default 10s. */
  timeoutMs?: number;
}

const DEFAULT_VERIFY_TIMEOUT_MS = 10_000;

/** Channels with a non-destructive stored-credential probe in this batch. */
const VERIFY_SUPPORTED_TYPES = new Set(["feishu", "discord"]);

function isAccountConfigured(
  channel: ChannelRuntimeConfig,
  accountId: string | null,
  provider: ChannelCliProvider | null | undefined,
): boolean {
  if (provider?.isAccountConfigured) {
    try {
      return provider.isAccountConfigured(channel, accountId) === true;
    } catch {
      return false;
    }
  }
  try {
    return provider?.validateConfig(channel).length === 0;
  } catch {
    return false;
  }
}

function failure(
  type: string,
  accountId: string | null,
  outcome: ChannelVerifyResult["outcome"],
  errorCode?: string,
  verifiedAt?: number,
): ChannelVerifyResult {
  return {
    type,
    accountId,
    outcome,
    ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    ...(errorCode ? { errorCode } : {}),
  };
}

export async function verifyChannelAccount(
  deps: ChannelVerifyDeps,
  request: ChannelVerifyRequest,
  opts?: { signal?: AbortSignal },
): Promise<ChannelVerifyResult> {
  const type = request.type;
  const requestedAccountId = request.accountId ?? null;
  const signal = opts?.signal;
  if (signal?.aborted) return failure(type, requestedAccountId, "cancelled");

  if (!VERIFY_SUPPORTED_TYPES.has(type)) {
    return failure(type, requestedAccountId, "unsupported");
  }

  const runtime = deps.runtimes.find((candidate) => candidate.id === type);
  if (!runtime || typeof runtime.verifyAccount !== "function") {
    return failure(type, requestedAccountId, "unsupported");
  }

  const channel = deps.channels.find((candidate) => candidate.type === type);
  if (!channel) return failure(type, requestedAccountId, "not_configured");

  const accounts = expandChannelAccounts(channel);
  const account = accounts.find((candidate) => candidate.accountId === requestedAccountId);
  if (!account) {
    // A bare (account-less) request against a multi-account channel is
    // ambiguous — never guess which account to probe. A named miss means
    // the account does not exist in config at all.
    return failure(
      type,
      requestedAccountId,
      requestedAccountId === null && accounts.length > 1 ? "account_required" : "not_configured",
    );
  }
  if (!account.enabled) return failure(type, account.accountId, "disabled");
  if (!isAccountConfigured(channel, account.accountId, deps.providers?.get(type))) {
    return failure(type, account.accountId, "not_configured");
  }

  const timeoutMs = Math.max(1, Math.floor(deps.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS));
  let outcome;
  try {
    outcome = await runtime.verifyAccount(account.accountId, { signal: signal ?? new AbortController().signal, timeoutMs });
  } catch (error) {
    // A probe that throws instead of returning a classified outcome is a
    // transport-level failure; the raw message (which may embed a
    // credential) is classified into a code here and never echoed.
    const code = classifyChannelError(error instanceof Error ? error.message : String(error));
    return failure(type, account.accountId, code === "timeout" ? "timeout" : "network_unreachable", sanitizeChannelErrorCode(code === "timeout" ? code : "network_unreachable", "network_unreachable"), (deps.now ?? Date.now)());
  }

  if (outcome.status === "cancelled") {
    return failure(type, account.accountId, "cancelled");
  }
  const verifiedAt = (deps.now ?? Date.now)();
  if (outcome.status === "verified") {
    return failure(type, account.accountId, "verified", undefined, verifiedAt);
  }
  const code = sanitizeChannelErrorCode(outcome.errorCode, "network_unreachable");
  const kind: ChannelVerifyResult["outcome"] = code === "auth_rejected" || code === "auth_failed"
    ? "auth_rejected"
    : code === "timeout"
      ? "timeout"
      : "network_unreachable";
  return failure(type, account.accountId, kind, code, verifiedAt);
}
