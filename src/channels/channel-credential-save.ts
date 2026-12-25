import type { ConfigStore } from "../config/config-store";
import { parseConfig } from "../config/load-config";
import type { ChannelRuntimeConfig } from "../config/types";
import { buildAccountValidationProbe } from "./cli/account-probe";
import { getChannelCliProvider } from "./cli/registry";
import type { ChannelCliProvider } from "./cli/provider";

export type ChannelCredentialSaveErrorCode =
  | "unsupported-channel"
  | "invalid-account"
  | "invalid-credentials"
  | "invalid-config"
  | "write-failed";

export type ChannelCredentialInput = Readonly<Record<string, string | null | undefined>>;

export interface SaveChannelAccountCredentialsRequest {
  type: string;
  /** Target account id; null/undefined/empty means the channel's default account. */
  accountId?: string | null;
  /** Sparse credential patch; null/undefined/empty values keep the old value. */
  credentials: ChannelCredentialInput;
}

export type ChannelCredentialSaveResult =
  | {
      ok: true;
      changed: boolean;
      channelCreated: boolean;
      accountCreated: boolean;
    }
  | {
      ok: false;
      errorCode: ChannelCredentialSaveErrorCode;
    };

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

class CredentialSaveFailure extends Error {
  constructor(readonly result: ChannelCredentialSaveResult) {
    super("credential-save-failed");
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(errorCode: ChannelCredentialSaveErrorCode): never {
  throw new CredentialSaveFailure({ ok: false, errorCode });
}

function normalizeCredentials(
  credentials: unknown,
  allowedFields: readonly string[],
): { ok: true; patch: Record<string, string> } | { ok: false } {
  if (!isPlainRecord(credentials)) return { ok: false };
  const allowed = new Set(allowedFields);
  const patch: Record<string, string> = {};
  for (const [key, raw] of Object.entries(credentials)) {
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== "string") return { ok: false };
    const value = raw.trim();
    if (value.length === 0) continue;
    if (!allowed.has(key)) return { ok: false };
    patch[key] = value;
  }
  return { ok: true, patch };
}

function resolveRequestedAccountId(raw: unknown): { ok: true; value: string } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false };
  const value = raw.trim();
  if (value && UNSAFE_KEYS.has(value)) return { ok: false };
  return { ok: true, value };
}

function providerAccepts(provider: ChannelCliProvider, config: ChannelRuntimeConfig): boolean {
  try {
    return provider.validateConfig(config).length === 0;
  } catch {
    return false;
  }
}

function buildFlatTargetProbe(
  candidate: ChannelRuntimeConfig,
  options: Record<string, unknown>,
  channelLevelKeys: ReadonlySet<string>,
): ChannelRuntimeConfig {
  const flatOptions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (channelLevelKeys.has(key)) continue;
    flatOptions[key] = value;
  }
  delete flatOptions.accounts;
  delete flatOptions.defaultAccount;
  delete flatOptions.enabled;
  delete flatOptions.name;
  return { ...candidate, options: flatOptions };
}

function hasAnyEnabledAccount(options: Record<string, unknown>, hasAccounts: boolean): boolean {
  if (!hasAccounts) return options.enabled !== false;
  const accounts = options.accounts;
  if (!isPlainRecord(accounts)) return false;
  return Object.values(accounts).some((account) => isPlainRecord(account) && account.enabled !== false);
}

function withTargetEnabled(
  candidate: ChannelRuntimeConfig,
  options: Record<string, unknown>,
  hasAccounts: boolean,
  targetId: string,
): ChannelRuntimeConfig {
  if (!hasAccounts) return { ...candidate, options: { ...options, enabled: true } };
  const accounts = options.accounts;
  if (!isPlainRecord(accounts)) return candidate;
  const target = accounts[targetId];
  if (!isPlainRecord(target)) return candidate;
  return {
    ...candidate,
    options: {
      ...options,
      accounts: {
        ...accounts,
        [targetId]: { ...target, enabled: true },
      },
    },
  };
}

function validateCandidate(
  provider: ChannelCliProvider,
  candidate: ChannelRuntimeConfig,
  options: Record<string, unknown>,
  hasAccounts: boolean,
  targetId: string,
  channelLevelKeys: ReadonlySet<string>,
): boolean {
  const targetProbe = hasAccounts
    ? buildAccountValidationProbe(candidate, targetId, channelLevelKeys)
    : buildFlatTargetProbe(candidate, options, channelLevelKeys);
  if (!targetProbe || !providerAccepts(provider, targetProbe)) {
    return false;
  }
  if (providerAccepts(provider, candidate)) return true;
  if (hasAnyEnabledAccount(options, hasAccounts)) return false;
  return providerAccepts(provider, withTargetEnabled(candidate, options, hasAccounts, targetId));
}

function coreConfigValid(raw: Record<string, unknown>): boolean {
  try {
    parseConfig({ transport: {}, agents: {}, workspaces: {}, ...raw });
    return true;
  } catch {
    return false;
  }
}

function resolveMultiAccountTargetId(
  options: Record<string, unknown>,
  accounts: Record<string, unknown>,
  requestedAccountId: string,
): string {
  if (requestedAccountId) return requestedAccountId;
  const rawDefault = options.defaultAccount;
  const explicitDefault =
    typeof rawDefault === "string" && rawDefault.trim().length > 0
      ? rawDefault.trim()
      : undefined;
  const hasAccount = (id: string): boolean => Object.prototype.hasOwnProperty.call(accounts, id);
  if (explicitDefault) {
    if (hasAccount(explicitDefault)) return explicitDefault;
    if (Object.keys(accounts).length === 0) return explicitDefault;
    fail("invalid-account");
  }
  if (hasAccount("default")) return "default";
  const accountIds = Object.keys(accounts);
  if (accountIds.length === 1) return accountIds[0]!;
  if (accountIds.length === 0) return "default";
  fail("invalid-account");
}

function applyPatch(
  target: Record<string, unknown>,
  patch: Record<string, string>,
): boolean {
  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    if (target[key] !== value) {
      target[key] = value;
      changed = true;
    }
  }
  return changed;
}

/**
 * Saves sparse account credentials into the existing channels config through
 * ConfigStore's existing lock (read-modify-write in one locked span).
 *
 * - Only providers that explicitly declare `credentialFields` accept this
 *   path; weixin/relay/web keep their login-based boundary.
 * - Empty/null/undefined credential values keep the old value.
 * - Existing flat and multi-account shapes, switches, account order, and
 *   unrelated config fields are preserved as-is.
 * - New channels/accounts are saved disabled; existing enable flags are left
 *   untouched. Validation is local config validation only: nothing is verified
 *   against the network, started, restarted, or enabled.
 * - Validation failures leave the file untouched. Results contain only
 *   booleans/error codes and never echo credential values.
 */
export async function saveChannelAccountCredentials(
  store: ConfigStore,
  request: SaveChannelAccountCredentialsRequest,
): Promise<ChannelCredentialSaveResult> {
  const type = typeof request?.type === "string" ? request.type.trim() : "";
  if (!type) return { ok: false, errorCode: "unsupported-channel" };
  const provider = getChannelCliProvider(type);
  const allowedFields = provider?.credentialFields?.filter(
    (field): field is string => typeof field === "string" && field.length > 0,
  );
  if (!provider || !allowedFields || allowedFields.length === 0) {
    return { ok: false, errorCode: "unsupported-channel" };
  }

  const requested = resolveRequestedAccountId(request.accountId);
  if (!requested.ok) return { ok: false, errorCode: "invalid-account" };

  const normalized = normalizeCredentials(request.credentials, allowedFields);
  if (!normalized.ok) return { ok: false, errorCode: "invalid-credentials" };
  const patch = normalized.patch;

  const channelLevelKeys = new Set<string>([
    ...(provider.channelLevelOptionKeys ?? []),
    "accounts",
    "defaultAccount",
  ]);

  try {
    return await store.updateRawConfig<ChannelCredentialSaveResult>((raw) => {
      const channelsRaw = raw.channels;
      let channels: unknown[];
      let channel: Record<string, unknown> | undefined;
      let legacyTopLevel = false;
      let channelCreated = false;

      if (channelsRaw !== undefined) {
        if (!Array.isArray(channelsRaw)) fail("invalid-config");
        channels = channelsRaw;
      } else {
        channels = [];
        if (raw.channel !== undefined) {
          if (!isPlainRecord(raw.channel)) fail("invalid-config");
          const legacyType =
            typeof raw.channel.type === "string" && raw.channel.type.trim().length > 0
              ? raw.channel.type.trim()
              : "weixin";
          if (legacyType === type) {
            channel = raw.channel;
            legacyTopLevel = true;
          } else {
            let legacyEntry: ChannelRuntimeConfig | undefined;
            try {
              legacyEntry = parseConfig({
                transport: {},
                agents: {},
                workspaces: {},
                ...raw,
              }).channels[0];
            } catch {
              fail("invalid-config");
            }
            if (!legacyEntry) fail("invalid-config");
            channels.push(structuredClone(legacyEntry));
            raw.channels = channels;
          }
        }
      }

      if (!legacyTopLevel && !channel) {
        channel = channels.find(
          (entry) => isPlainRecord(entry) && (entry.type === type || entry.id === type),
        ) as Record<string, unknown> | undefined;
      }

      if (!channel) {
        const initialAccountId = requested.value || "default";
        if (UNSAFE_KEYS.has(initialAccountId)) fail("invalid-account");
        channel = {
          id: type,
          type,
          enabled: false,
          options: {
            defaultAccount: initialAccountId,
            accounts: {},
          },
        };
        channels.push(channel);
        raw.channels = channels;
        channelCreated = true;
      }

      let options: Record<string, unknown>;
      if (isPlainRecord(channel.feishu)) {
        options = channel.feishu;
      } else if (isPlainRecord(channel.options)) {
        options = channel.options;
      } else if (channel.options !== undefined || channel.feishu !== undefined) {
        fail("invalid-config");
      } else {
        options = {};
        channel.options = options;
      }

      const candidate: ChannelRuntimeConfig = {
        id: typeof channel.id === "string" ? channel.id : type,
        type: typeof channel.type === "string" ? channel.type : type,
        enabled: legacyTopLevel ? true : channel.enabled !== false,
        options,
      };

      const accountsRaw = options.accounts;
      let hasAccounts = accountsRaw !== undefined;
      if (hasAccounts && !isPlainRecord(accountsRaw)) fail("invalid-config");

      let accountCreated = false;
      let changed = false;
      let targetId: string;

      if (!hasAccounts) {
        const flatDefaultId =
          typeof options.defaultAccount === "string" && options.defaultAccount.trim().length > 0
            ? options.defaultAccount.trim()
            : "default";
        targetId = requested.value || flatDefaultId;
        if (UNSAFE_KEYS.has(targetId)) fail("invalid-account");

        if (targetId === flatDefaultId) {
          changed = applyPatch(options, patch);
        } else {
          const moved: Record<string, unknown> = {};
          for (const [key, value] of Object.entries(options)) {
            if (channelLevelKeys.has(key)) continue;
            moved[key] = value;
          }
          for (const key of Object.keys(moved)) delete options[key];
          if (typeof options.defaultAccount !== "string" || options.defaultAccount.trim().length === 0) {
            options.defaultAccount = flatDefaultId;
          }
          const accounts: Record<string, unknown> = { [flatDefaultId]: moved };
          const newAccount: Record<string, unknown> = {};
          applyPatch(newAccount, patch);
          newAccount.enabled = false;
          accounts[targetId] = newAccount;
          options.accounts = accounts;
          hasAccounts = true;
          accountCreated = true;
          changed = true;
        }
      } else {
        const accounts = accountsRaw as Record<string, unknown>;
        if (requested.value && UNSAFE_KEYS.has(requested.value)) fail("invalid-account");
        targetId = resolveMultiAccountTargetId(options, accounts, requested.value);
        if (UNSAFE_KEYS.has(targetId)) fail("invalid-config");

        if (Object.prototype.hasOwnProperty.call(accounts, targetId)) {
          const existing = accounts[targetId];
          if (!isPlainRecord(existing)) fail("invalid-config");
          changed = applyPatch(existing, patch);
        } else {
          const newAccount: Record<string, unknown> = {};
          applyPatch(newAccount, patch);
          newAccount.enabled = false;
          accounts[targetId] = newAccount;
          accountCreated = true;
          changed = true;
        }
      }

      if (
        !validateCandidate(
          provider,
          candidate,
          options,
          hasAccounts,
          targetId,
          channelLevelKeys,
        )
      ) {
        fail("invalid-config");
      }
      if (!coreConfigValid(raw)) fail("invalid-config");

      const didChange = changed || channelCreated || accountCreated;
      return {
        changed: didChange,
        result: {
          ok: true,
          changed: didChange,
          channelCreated,
          accountCreated,
        },
      };
    });
  } catch (error) {
    if (error instanceof CredentialSaveFailure) return error.result;
    return { ok: false, errorCode: "write-failed" };
  }
}
