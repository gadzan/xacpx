import type { ChannelStatusRow, ChannelStatusSnapshot } from "@ganglion/xacpx-relay-protocol";

/**
 * IM-031 channel rows: the B1 facts (installed/enabled/configured/
 * verification/connection) projected to ONE first-hit priority per
 * IM-013 v1.2 §2. The table order below IS the priority order; the first
 * row whose test matches wins and no later row is consulted. Secondary
 * facts travel in `meta` as small text only. Nothing here infers a state
 * the snapshot did not report: `connected` shows only from an observed
 * connection fact, `configured=null` stays unknown, and relay/web are
 * boundary rows that never enter this table at all.
 */
export type ChannelRowPriority =
  | "not_installed"
  | "load_failed"
  | "disabled"
  | "config_unknown"
  | "not_configured"
  | "connected"
  | "verify_failed"
  | "connection_abnormal"
  | "verified"
  | "configured_unobserved";

export type ChannelRowTone = "neutral" | "danger" | "warn" | "success";

export interface ChannelRowView {
  priority: ChannelRowPriority;
  tone: ChannelRowTone;
  /** Lead-facing headline above the row; copy injected per locale. */
  headlineKey: "notInstalled" | "loadFailed" | "disabled" | "configUnknown" | "notConfigured" | "connected" | "verifyFailed" | "reconnecting" | "disconnected" | "conflict" | "verified" | "unverified";
  /** Desensitized error/connection code when the row carries one. */
  code?: string;
  retryAt?: number;
  verifiedAt?: number;
}

const ABNORMAL: Record<string, ChannelRowView["headlineKey"]> = {
  reconnecting: "reconnecting",
  disconnected: "disconnected",
  conflict: "conflict",
};

/** IM-013 v1.2 §2, first hit wins. Pure: callers pass one snapshot row. */
export function channelRowView(row: ChannelStatusRow): ChannelRowView {
  // P1/P2 installed facts outrank every account-level fact.
  if (row.installed === "not_installed") return { priority: "not_installed", tone: "neutral", headlineKey: "notInstalled" };
  if (row.installed === "load_failed") return { priority: "load_failed", tone: "danger", headlineKey: "loadFailed" };
  // P3 disabled: pill stays "已停用" whatever configured says; the
  // configured fact only shapes the secondary copy (handled by caller).
  if (!row.enabled) return { priority: "disabled", tone: "neutral", headlineKey: "disabled" };
  // P4/P5 configured facts (enabled rows only from here on).
  if (row.configured === null) return { priority: "config_unknown", tone: "neutral", headlineKey: "configUnknown" };
  if (row.configured === false) return { priority: "not_configured", tone: "neutral", headlineKey: "notConfigured" };
  const verifiedAt = row.verification.state === "unverified" ? undefined : row.verification.verifiedAt;
  // P6 observed connection alone lights 已连接 — even unverified.
  if (row.connection.state === "connected") {
    return {
      priority: "connected",
      tone: "success",
      headlineKey: "connected",
      ...(row.connection.errorCode ? { code: row.connection.errorCode } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    };
  }
  // P7 explicit verification failure (below connected, above abnormal).
  if (row.verification.state === "failed") {
    return { priority: "verify_failed", tone: "danger", headlineKey: "verifyFailed", code: row.verification.errorCode, verifiedAt };
  }
  // P8 abnormal connection.
  const abnormal = ABNORMAL[row.connection.state];
  if (abnormal) {
    const { errorCode, retryAt } = row.connection as { errorCode?: string; retryAt?: number };
    return {
      priority: "connection_abnormal",
      tone: row.connection.state === "disconnected" ? "neutral" : "warn",
      headlineKey: abnormal,
      ...(errorCode ? { code: errorCode } : {}),
      ...(retryAt !== undefined ? { retryAt } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    };
  }
  // P9 verified but never observed connected: NEVER falls back to 未验证.
  if (row.verification.state === "verified") {
    return { priority: "verified", tone: "success", headlineKey: "verified", verifiedAt };
  }
  // P10 configured, unverified, unobserved.
  return { priority: "configured_unobserved", tone: "neutral", headlineKey: "unverified" };
}

/** relay/web are local surfaces, not IM channels: read-only boundary rows. */
export const CHANNEL_BOUNDARY_TYPES = new Set(["relay", "web"]);

export interface ChannelGroupView {
  type: string;
  boundary: boolean;
  rows: Array<{ row: ChannelStatusRow; view: ChannelRowView | null }>;
}

/** Group snapshot rows by channel type, preserving snapshot order. */
export function groupChannelRows(snapshot: ChannelStatusSnapshot): ChannelGroupView[] {
  const groups: ChannelGroupView[] = [];
  const byType = new Map<string, ChannelGroupView>();
  for (const row of snapshot.channels) {
    let group = byType.get(row.type);
    if (!group) {
      group = { type: row.type, boundary: CHANNEL_BOUNDARY_TYPES.has(row.type), rows: [] };
      byType.set(row.type, group);
      groups.push(group);
    }
    group.rows.push({ row, view: group.boundary ? null : channelRowView(row) });
  }
  return groups;
}

/**
 * IM-055 v2 write surfaces: which channels may show a credential form, a
 * set_enabled switch, and an explicit verify button. All three are
 * capability-shaped — a channel the snapshot does not report installed
 * (or a load failure) never renders a write control, and boundary
 * channels (relay/web) never enter the IM write surfaces at all.
 * Weixin keeps its terminal-only boundary: switch yes (it is an IM
 * channel with a lifecycle service), credential form and verify no.
 */
export const CREDENTIAL_SAVE_TYPES = new Set(["feishu", "discord", "yuanbao"]);
export const SET_ENABLED_TYPES = new Set(["feishu", "discord", "yuanbao", "weixin"]);
export const VERIFY_TYPES = new Set(["feishu", "discord"]);

export interface CredentialFieldSpec {
  key: string;
  secret: boolean;
  required: boolean;
}

/** Provider credential fields (IM-030 credentialFields), in form order. */
export const CREDENTIAL_FIELDS: Record<string, CredentialFieldSpec[]> = {
  feishu: [
    { key: "appId", secret: false, required: true },
    { key: "appSecret", secret: true, required: true },
  ],
  discord: [
    { key: "token", secret: true, required: true },
    { key: "applicationId", secret: false, required: false },
  ],
  yuanbao: [
    { key: "appKey", secret: true, required: true },
    { key: "appSecret", secret: true, required: true },
    { key: "botId", secret: false, required: false },
    { key: "token", secret: true, required: false },
  ],
};

export function credentialFieldsFor(type: string): CredentialFieldSpec[] {
  return CREDENTIAL_FIELDS[type] ?? [];
}

/** A row may offer the inline credential form only when it is an
 *  installed credential-save channel with a known field list. */
export function canConfigureCredentials(row: ChannelStatusRow): boolean {
  return row.installed === "installed" && CREDENTIAL_SAVE_TYPES.has(row.type) && credentialFieldsFor(row.type).length > 0;
}

/** The set_enabled switch renders for installed IM channels only. */
export function canToggleEnabled(row: ChannelStatusRow): boolean {
  return row.installed === "installed" && SET_ENABLED_TYPES.has(row.type);
}

/** Explicit verify renders only for installed, enabled, configured
 *  feishu/discord accounts — the B2 first batch probes. */
export function canVerify(row: ChannelStatusRow): boolean {
  return row.installed === "installed" && row.enabled && row.configured === true && VERIFY_TYPES.has(row.type);
}

/** Desensitized save error codes (IM-043 contract), as copy keys. */
export type ChannelSaveErrorKey =
  | "unsupported" | "invalidAccount" | "invalidCredentials" | "invalidConfig" | "writeFailed" | "unavailable";

export function saveErrorKey(code: string | undefined): ChannelSaveErrorKey {
  switch (code) {
    case "unsupported-channel": return "unsupported";
    case "invalid-account": return "invalidAccount";
    case "invalid-credentials": return "invalidCredentials";
    case "invalid-config": return "invalidConfig";
    case "write-failed": return "writeFailed";
    default: return "unavailable";
  }
}

/** Desensitized set_enabled error codes (IM-051 contract), as copy keys. */
export type ChannelToggleErrorKey =
  | "unsupported" | "channelNotFound" | "invalidAccount" | "accountNotFound"
  | "notConfigured" | "invalidConfig" | "lastEnabledChannel" | "lastEnabledAccount"
  | "writeFailed" | "unavailable";

export function toggleErrorKey(code: string | undefined): ChannelToggleErrorKey {
  switch (code) {
    case "unsupported-channel": return "unsupported";
    case "channel-not-found": return "channelNotFound";
    case "invalid-account": return "invalidAccount";
    case "account-not-found": return "accountNotFound";
    case "not-configured": return "notConfigured";
    case "invalid-config": return "invalidConfig";
    case "last-enabled-channel": return "lastEnabledChannel";
    case "last-enabled-account": return "lastEnabledAccount";
    case "write-failed": return "writeFailed";
    default: return "unavailable";
  }
}

/** All nine ChannelVerifyOutcomeKind values mapped to copy keys (IM-055). */
export type ChannelVerifyOutcomeKey =
  | "verified" | "authRejected" | "timeout" | "networkUnreachable" | "cancelled"
  | "unsupported" | "disabled" | "notConfigured" | "accountRequired" | "unavailable";

export function verifyOutcomeKey(outcome: string | undefined): ChannelVerifyOutcomeKey {
  switch (outcome) {
    case "verified": return "verified";
    case "auth_rejected": return "authRejected";
    case "timeout": return "timeout";
    case "network_unreachable": return "networkUnreachable";
    case "cancelled": return "cancelled";
    case "unsupported": return "unsupported";
    case "disabled": return "disabled";
    case "not_configured": return "notConfigured";
    case "account_required": return "accountRequired";
    default: return "unavailable";
  }
}

/** Official channel packages the Discover surface may install (IM-031).
 *  The catalog is the only source of `spec`; a name the catalog did not
 *  return is never installable from this surface. Channel types map to
 *  the well-known official packages — the same names the backend
 *  `known-plugins` registry uses — and a catalog entry only counts as
 *  the channel's package when its spec carries that exact package name. */
export const OFFICIAL_CHANNEL_PACKAGES: Record<string, string> = {
  discord: "@ganglion/xacpx-channel-discord",
  feishu: "@ganglion/xacpx-channel-feishu",
  weixin: "@ganglion/xacpx-channel-weixin",
  yuanbao: "@ganglion/xacpx-channel-yuanbao",
  relay: "@ganglion/xacpx-channel-relay",
  web: "@ganglion/xacpx-channel-web",
};

export interface MarketCatalogEntry {
  id?: string;
  name?: string;
  description?: string;
  version?: string;
  spec?: string;
  installed?: boolean;
  enabled?: boolean;
  kind?: string;
  category?: string;
}

/** The npm spec the catalog actually returned for this channel, or null. */
export function officialChannelSpec(catalog: MarketCatalogEntry[], channelType: string): string | null {
  const pkg = OFFICIAL_CHANNEL_PACKAGES[channelType];
  if (!pkg) return null;
  for (const entry of catalog) {
    const spec = entry.spec?.trim();
    if (spec && (spec === pkg || spec.startsWith(`${pkg}@`))) return spec;
  }
  return null;
}

/**
 * True when the catalog already reports this channel's package installed
 * (installed flag on the entry carrying the package spec), so the
 * Discover surface never offers a second install of the same package.
 */
export function officialChannelInstalled(catalog: MarketCatalogEntry[], channelType: string): boolean {
  const pkg = OFFICIAL_CHANNEL_PACKAGES[channelType];
  if (!pkg) return false;
  return catalog.some((entry) => {
    if (!entry.installed) return false;
    const spec = entry.spec?.trim() ?? "";
    return spec === pkg || spec.startsWith(`${pkg}@`) || entry.name === pkg;
  });
}
