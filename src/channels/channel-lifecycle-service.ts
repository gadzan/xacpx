import type { ConfigStore } from "../config/config-store";
import { parseConfig } from "../config/load-config";
import type { ChannelRuntimeConfig } from "../config/types";
import { buildAccountValidationProbe } from "./cli/account-probe";
import { getChannelCliProvider } from "./cli/registry";
import type { ChannelCliProvider, ChannelCliValidationIssue } from "./cli/provider";

export type ChannelLifecycleErrorCode =
  | "unsupported-channel"
  | "channel-not-found"
  | "invalid-account"
  | "account-not-found"
  | "not-configured"
  | "invalid-config"
  | "last-enabled-channel"
  | "last-enabled-account"
  | "write-failed";

export interface SetChannelLifecycleRequest {
  type: string;
  enabled: boolean;
  /**
   * Omit/null to toggle the channel-level `enabled` switch. A non-empty string
   * targets one account inside a multi-account channel's `options.accounts`.
   */
  accountId?: string | null;
}

export interface ChannelLifecycleOptions {
  /**
   * Optional local paired-credential detector for Weixin (used instead of the
   * provider's read-only `isAccountConfigured`). Must be local and side-effect
   * free; the service never triggers QR login or any network request.
   */
  isWeixinConfigured?: (config: ChannelRuntimeConfig) => boolean;
}

export type ChannelLifecycleResult =
  | { ok: true; changed: boolean }
  | { ok: false; errorCode: ChannelLifecycleErrorCode };

const IM_CHANNELS = new Set(["feishu", "discord", "yuanbao", "weixin"]);
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

class LifecycleFailure extends Error {
  constructor(readonly result: ChannelLifecycleResult) {
    super("channel-lifecycle-failed");
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(errorCode: ChannelLifecycleErrorCode): never {
  throw new LifecycleFailure({ ok: false, errorCode });
}

type AccountTarget = { kind: "channel" } | { kind: "account"; accountId: string };

function resolveAccountTarget(raw: unknown): AccountTarget | null {
  if (raw === undefined || raw === null) return { kind: "channel" };
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || UNSAFE_KEYS.has(value)) return null;
  return { kind: "account", accountId: value };
}

function parseDocument(raw: Record<string, unknown>): ReturnType<typeof parseConfig> {
  return parseConfig({ transport: {}, agents: {}, workspaces: {}, ...raw });
}

function ensureValidDocument(raw: Record<string, unknown>): void {
  try {
    parseDocument(raw);
  } catch {
    fail("invalid-config");
  }
}

function safeValidate(
  provider: ChannelCliProvider,
  config: ChannelRuntimeConfig,
): ChannelCliValidationIssue[] | null {
  try {
    return provider.validateConfig(config);
  } catch {
    return null;
  }
}

function validateChannelEnable(
  channel: ChannelRuntimeConfig,
  provider: ChannelCliProvider | null,
  type: string,
  options: ChannelLifecycleOptions,
): void {
  const candidate: ChannelRuntimeConfig = { ...channel, enabled: true, options: channel.options };
  if (type === "weixin") {
    if (provider) {
      const issues = safeValidate(provider, candidate);
      if (issues === null) fail("invalid-config");
      if (issues.length > 0) fail("invalid-config");
    }
    const providerDetector = provider?.isAccountConfigured
      ? (config: ChannelRuntimeConfig) => provider.isAccountConfigured!(config, null)
      : undefined;
    const detector = options.isWeixinConfigured ?? providerDetector;
    if (!detector) fail("not-configured");
    let configured = false;
    try {
      configured = detector(candidate) === true;
    } catch {
      configured = false;
    }
    if (!configured) fail("not-configured");
    return;
  }

  if (!provider) fail("invalid-config");
  const issues = safeValidate(provider, candidate);
  if (issues === null) fail("invalid-config");
  if (issues.length > 0) {
    fail(issues.some((issue) => issue.kind === "invalid-config") ? "invalid-config" : "not-configured");
  }
}

function validateAccountEnable(
  channel: ChannelRuntimeConfig,
  optionsRecord: Record<string, unknown>,
  accounts: Record<string, Record<string, unknown>>,
  accountId: string,
  provider: ChannelCliProvider | null,
): void {
  if (!provider) fail("invalid-config");
  if (provider.supportsMultipleAccounts !== true) fail("invalid-account");

  const target = accounts[accountId]!;
  const candidateOptions: Record<string, unknown> = {
    ...optionsRecord,
    accounts: { ...accounts, [accountId]: { ...target, enabled: true } },
  };
  const candidate: ChannelRuntimeConfig = { ...channel, options: candidateOptions };
  const channelLevelKeys = new Set<string>([
    ...(provider.channelLevelOptionKeys ?? []),
    "accounts",
    "defaultAccount",
  ]);
  const accountProbe = buildAccountValidationProbe(candidate, accountId, channelLevelKeys);
  if (!accountProbe) fail("account-not-found");
  const probeIssues = safeValidate(provider, accountProbe);
  if (probeIssues === null) fail("invalid-config");
  if (probeIssues.length > 0) {
    fail(probeIssues.some((issue) => issue.kind === "invalid-config") ? "invalid-config" : "not-configured");
  }

  const wholeIssues = safeValidate(provider, candidate);
  if (wholeIssues === null) fail("invalid-config");
  if (wholeIssues.some((issue) => issue.kind === "invalid-config")) fail("invalid-config");
}

/**
 * Toggles one IM channel's channel-level switch or one account inside a
 * multi-account channel through ConfigStore's existing single file lock
 * (`updateRawConfig`), so concurrent writers never lose updates.
 *
 * - Only IM channels (`feishu`, `discord`, `yuanbao`, `weixin`) are accepted.
 * - No daemon restart, no network or runtime start/stop, no logging, and no
 *   credential/account-file deletion. Results contain only booleans or a
 *   redacted error code.
 * - Validation failures and idempotent repeats leave the config file bytes
 *   untouched.
 */
export async function setChannelLifecycle(
  store: ConfigStore,
  request: SetChannelLifecycleRequest,
  options: ChannelLifecycleOptions = {},
): Promise<ChannelLifecycleResult> {
  const type = typeof request?.type === "string" ? request.type.trim() : "";
  if (!type || !IM_CHANNELS.has(type)) return { ok: false, errorCode: "unsupported-channel" };

  const target = resolveAccountTarget(request.accountId);
  if (!target) return { ok: false, errorCode: "invalid-account" };
  if (typeof request.enabled !== "boolean") return { ok: false, errorCode: "invalid-config" };

  // Weixin is login/paired-account based and has no multi-account config surface.
  if (target.kind === "account" && type === "weixin") {
    return { ok: false, errorCode: "invalid-account" };
  }

  try {
    return await store.updateRawConfig<ChannelLifecycleResult>((raw) => {
      let parsed: ReturnType<typeof parseConfig>;
      try {
        parsed = parseDocument(raw);
      } catch {
        fail("invalid-config");
      }
      const index = parsed.channels.findIndex((channel) => channel.type === type || channel.id === type);
      if (index < 0) fail("channel-not-found");
      const parsedChannel = parsed.channels[index]!;

      const legacyTopLevel = raw.channels === undefined;
      let rawChannel: Record<string, unknown>;
      if (legacyTopLevel) {
        if (!isPlainRecord(raw.channel)) fail("invalid-config");
        rawChannel = raw.channel;
      } else {
        if (!Array.isArray(raw.channels) || !isPlainRecord(raw.channels[index])) fail("invalid-config");
        rawChannel = raw.channels[index] as Record<string, unknown>;
      }

      const provider = getChannelCliProvider(type);

      if (target.kind === "account") {
        if (provider && provider.supportsMultipleAccounts !== true) fail("invalid-account");
        const optionsRecord = parsedChannel.options;
        if (!isPlainRecord(optionsRecord)) fail("invalid-account");
        const accountsRaw = optionsRecord.accounts;
        if (accountsRaw === undefined || accountsRaw === null) fail("invalid-account");
        if (!isPlainRecord(accountsRaw)) fail("invalid-config");
        if (!Object.prototype.hasOwnProperty.call(accountsRaw, target.accountId)) fail("account-not-found");
        const accounts = accountsRaw as Record<string, Record<string, unknown>>;
        const account = accounts[target.accountId]!;
        if (!isPlainRecord(account)) fail("invalid-config");
        const currentEnabled = account.enabled !== false;
        if (currentEnabled === request.enabled) return { changed: false, result: { ok: true, changed: false } };
        for (const value of Object.values(accounts)) {
          if (!isPlainRecord(value)) fail("invalid-config");
        }

        if (request.enabled) {
          validateAccountEnable(parsedChannel, optionsRecord, accounts, target.accountId, provider);
          account.enabled = true;
        } else {
          const enabledRemaining = Object.entries(accounts).some(
            ([accountId, entry]) => accountId !== target.accountId && entry.enabled !== false,
          );
          if (!enabledRemaining) fail("last-enabled-account");
          account.enabled = false;
        }
        ensureValidDocument(raw);
        return { changed: true, result: { ok: true, changed: true } };
      }

      const currentEnabled = parsedChannel.enabled;
      if (currentEnabled === request.enabled) return { changed: false, result: { ok: true, changed: false } };

      if (request.enabled) {
        validateChannelEnable(parsedChannel, provider, type, options);
        rawChannel.enabled = true;
      } else {
        const enabledCount = parsed.channels.filter((channel) => channel.enabled).length;
        if (enabledCount <= 1) fail("last-enabled-channel");
        rawChannel.enabled = false;
      }
      ensureValidDocument(raw);
      return { changed: true, result: { ok: true, changed: true } };
    });
  } catch (error) {
    if (error instanceof LifecycleFailure) return error.result;
    return { ok: false, errorCode: "write-failed" };
  }
}
