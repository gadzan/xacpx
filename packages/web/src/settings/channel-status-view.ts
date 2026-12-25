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
