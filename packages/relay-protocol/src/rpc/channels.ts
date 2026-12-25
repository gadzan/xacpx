import { defineRpc } from "./definitions.js";
import { s } from "./schema.js";

/**
 * IM channel status read contract (IM-008 / IM-007 B1).
 *
 * Deliberately NOT part of CORE_RPCS: this is an extensible plugin-namespace
 * read (`plugin.channel_status.list`, same family as `plugin.market.*`), so
 * the 59-entry core RPC count and the Wave 4A official snapshot are
 * untouched. The handler is bound to the local instance by construction;
 * Hub routing already selects the target instance under account ownership,
 * and `instanceId` in the input is accepted only for symmetry with the other
 * plugin reads — it never selects another machine from inside the instance.
 *
 * Every row reports observed facts only:
 * - `installed` — package present / factory registered (or a recorded load failure)
 * - `enabled` — config switch (channel level, then account level when present)
 * - `configured` — provider-owned completeness derivation; `null` = unknown
 * - `verification` — last explicit auth-verification result; B1 has no probe,
 *   so real channels report `unverified` until a runtime reports one
 * - `connection` — only runtime events may move it off `unknown`; being
 *   configured or registered is never reported as connected
 * - `verification`/`connection` facts are per-account: a fact sampled for
 *   account A is never copied onto account B's row
 * - `channelErrors` (snapshot level) — channel-level last start failure
 *   (`{ code, at }` by type); deliberately NOT an account verification
 *   verdict, and never a raw message
 */
export type ChannelInstalledState = "installed" | "not_installed" | "load_failed";

export type ChannelVerificationState =
  | { state: "unverified" }
  | { state: "verified"; verifiedAt: number }
  | { state: "failed"; verifiedAt: number; errorCode: string };

export type ChannelConnectionState =
  | { state: "unknown" }
  | {
      state: "connected" | "reconnecting" | "disconnected" | "conflict";
      errorCode?: string;
      retryAt?: number;
    };

export interface ChannelStatusRow {
  type: string;
  accountId: string | null;
  installed: ChannelInstalledState;
  enabled: boolean;
  configured: boolean | null;
  verification: ChannelVerificationState;
  connection: ChannelConnectionState;
}

export interface ChannelStatusSnapshot {
  generatedAt: number;
  channels: ChannelStatusRow[];
  /** Channel-level last start failures by type (desensitized codes only). */
  channelErrors: Record<string, { code: string; at: number }>;
}

const verificationSchema = s.union(
  s.object({ state: s.literal("unverified") }),
  s.object({ state: s.literal("verified"), verifiedAt: s.number().int().min(0) }),
  s.object({
    state: s.literal("failed"),
    verifiedAt: s.number().int().min(0),
    errorCode: s.string().min(1).max(100),
  }),
);

const connectionSchema = s.union(
  s.object({ state: s.literal("unknown") }),
  s.object({
    state: s.enum("connected", "reconnecting", "disconnected", "conflict"),
    errorCode: s.string().min(1).max(100).optional(),
    retryAt: s.number().int().min(0).optional(),
  }),
);

const channelStatusRowSchema = s.object({
  type: s.string().min(1).max(100),
  accountId: s.string().min(1).max(200).nullable(),
  installed: s.enum("installed", "not_installed", "load_failed"),
  enabled: s.boolean(),
  configured: s.boolean().nullable(),
  verification: verificationSchema,
  connection: connectionSchema,
});

const channelErrorSchema = s.object({ code: s.string().min(1).max(100), at: s.number().int().min(0) });

export const channelStatusListRpc = defineRpc(
  "plugin.channel_status.list",
  "channel-status",
  s.object({ instanceId: s.string().max(200).optional() }),
  s.object({
    generatedAt: s.number().int().min(0),
    channels: s.array(channelStatusRowSchema).max(1000),
    channelErrors: s.record(channelErrorSchema),
  }),
);

/**
 * Explicit per-account auth verification (IM-018 / IM-007 B2 first batch).
 *
 * Same plugin-namespace family as the read above — deliberately NOT a
 * CORE_RPC. The request names only a channel type and an account; it
 * carries NO credential material. The strict input schema rejects any
 * caller-supplied token/secret key, and the handler always verifies with
 * the credentials already stored on this instance (target-machine +
 * target-account bound), never with a value from the request body.
 *
 * `verified` means only "the stored credentials authenticated when probed";
 * it never implies a live connection (`connection` stays `unknown` unless a
 * runtime independently observes one). `cancelled` records nothing: the
 * account's previous verification verdict is left untouched.
 */
export type ChannelVerifyOutcomeKind =
  | "verified"
  | "auth_rejected"
  | "timeout"
  | "network_unreachable"
  | "cancelled"
  | "unsupported"
  | "disabled"
  | "not_configured"
  | "account_required";

export interface ChannelVerifyResult {
  type: string;
  accountId: string | null;
  outcome: ChannelVerifyOutcomeKind;
  /** Echoed when the caller supplied one: the module-scoped handle to cancel this probe via `plugin.channel_status.cancel`. */
  operationId?: string;
  /** Present only for `verified` / `auth_rejected` / `timeout` / `network_unreachable`: when the probe completed. */
  verifiedAt?: number;
  /** Desensitized reason code (allowlisted), present only for failure outcomes. */
  errorCode?: string;
}

const channelVerifyOutcomeSchema = s.enum(
  "verified",
  "auth_rejected",
  "timeout",
  "network_unreachable",
  "cancelled",
  "unsupported",
  "disabled",
  "not_configured",
  "account_required",
);

export const channelStatusVerifyRpc = defineRpc(
  "plugin.channel_status.verify",
  "channel-status",
  s.object({
    instanceId: s.string().max(200).optional(),
    type: s.string().min(1).max(100),
    accountId: s.string().min(1).max(200).optional(),
    /**
     * Caller-chosen handle for explicit cancellation through
     * `plugin.channel_status.cancel`. The kernel RPC dispatch carries no
     * AbortSignal, so dropping the request cannot stop a probe — only an
     * explicit cancel naming this id (plus the same type/account, on the
     * same instance) does. Optional: without it the probe still runs to
     * completion or its bounded timeout.
     */
    operationId: s.string().min(1).max(200).optional(),
  }),
  s.object({
    type: s.string().min(1).max(100),
    accountId: s.string().min(1).max(200).nullable(),
    outcome: channelVerifyOutcomeSchema,
    operationId: s.string().min(1).max(200).optional(),
    verifiedAt: s.number().int().min(0).optional(),
    errorCode: s.string().min(1).max(100).optional(),
  }),
);

/**
 * Explicit cancellation for one in-flight `plugin.channel_status.verify`
 * probe (IM-018 follow-up). Same plugin namespace, same local-instance
 * binding: `cancelled: true` only when a live probe with this exact
 * type/account/operationId existed on this instance and was aborted;
 * anything else reports `false` (already settled, unknown id, or another
 * account) and changes nothing. The cancelled probe records no verdict.
 */
export interface ChannelVerifyCancelResult {
  type: string;
  accountId: string | null;
  operationId: string;
  cancelled: boolean;
}

export const channelStatusCancelRpc = defineRpc(
  "plugin.channel_status.cancel",
  "channel-status",
  s.object({
    instanceId: s.string().max(200).optional(),
    type: s.string().min(1).max(100),
    accountId: s.string().min(1).max(200).optional(),
    operationId: s.string().min(1).max(200),
  }),
  s.object({
    type: s.string().min(1).max(100),
    accountId: s.string().min(1).max(200).nullable(),
    operationId: s.string().min(1).max(200),
    cancelled: s.boolean(),
  }),
);
