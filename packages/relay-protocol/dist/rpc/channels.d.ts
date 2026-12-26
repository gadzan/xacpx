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
export type ChannelVerificationState = {
    state: "unverified";
} | {
    state: "verified";
    verifiedAt: number;
} | {
    state: "failed";
    verifiedAt: number;
    errorCode: string;
};
export type ChannelConnectionState = {
    state: "unknown";
} | {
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
    channelErrors: Record<string, {
        code: string;
        at: number;
    }>;
}
export declare const channelStatusListRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{} & {
    instanceId?: string | undefined;
}>, import("./schema.js").Schema<{
    generatedAt: number;
    channels: ({
        type: string;
        enabled: boolean;
        configured: boolean | null;
        installed: "installed" | "not_installed" | "load_failed";
        accountId: string | null;
        verification: ({
            state: "unverified";
        } & {}) | ({
            state: "verified";
            verifiedAt: number;
        } & {}) | ({
            state: "failed";
            verifiedAt: number;
            errorCode: string;
        } & {});
        connection: ({
            state: "unknown";
        } & {}) | ({
            state: "connected" | "reconnecting" | "disconnected" | "conflict";
        } & {
            errorCode?: string | undefined;
            retryAt?: number | undefined;
        });
    } & {})[];
    channelErrors: Record<string, {
        at: number;
        code: string;
    } & {}>;
} & {}>>;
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
export type ChannelVerifyOutcomeKind = "verified" | "auth_rejected" | "timeout" | "network_unreachable" | "cancelled" | "unsupported" | "disabled" | "not_configured" | "account_required";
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
export declare const channelStatusVerifyRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    type: string;
} & {
    instanceId?: string | undefined;
    accountId?: string | undefined;
    operationId?: string | undefined;
}>, import("./schema.js").Schema<{
    type: string;
    accountId: string | null;
    outcome: "unsupported" | "disabled" | "cancelled" | "timeout" | "verified" | "auth_rejected" | "network_unreachable" | "not_configured" | "account_required";
} & {
    verifiedAt?: number | undefined;
    errorCode?: string | undefined;
    operationId?: string | undefined;
}>>;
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
export declare const channelStatusCancelRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    type: string;
    operationId: string;
} & {
    instanceId?: string | undefined;
    accountId?: string | undefined;
}>, import("./schema.js").Schema<{
    type: string;
    cancelled: boolean;
    accountId: string | null;
    operationId: string;
} & {}>>;
/**
 * Sparse credential save for one channel account (IM-043 / IM-007 B2).
 *
 * Same plugin namespace, still not a CORE_RPC (59 and the official 217
 * snapshot are untouched). Unlike verify, this write DOES carry credential
 * values — that is its whole purpose — but the output echoes none of them:
 * only booleans on success and a desensitized error code on failure, never
 * a raw exception text. The handler is bound to the local instance exactly
 * like the reads/probes above; a caller-supplied `instanceId` naming
 * another machine is rejected before anything is written.
 *
 * `credentials` is a sparse patch: null or empty values keep the stored
 * value. Bounds are enforced here so an oversized or malformed patch is
 * rejected by the schema (before the host service runs) rather than after
 * a partial write attempt — at most 32 entries, keys 1..100 chars, values
 * at most 4096 chars. Field-level legitimacy (which keys a provider
 * accepts) stays with the host save service, which validates the whole
 * candidate before persisting anything.
 */
export type ChannelSaveCredentialsErrorCode = "unsupported-channel" | "invalid-account" | "invalid-credentials" | "invalid-config" | "write-failed";
export interface ChannelSaveCredentialsInput {
    instanceId?: string;
    type: string;
    accountId?: string;
    credentials: Record<string, string | null>;
}
export type ChannelSaveCredentialsResult = {
    ok: true;
    changed: boolean;
    channelCreated: boolean;
    accountCreated: boolean;
} | {
    ok: false;
    errorCode: ChannelSaveCredentialsErrorCode;
};
export declare const channelStatusSaveCredentialsRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    type: string;
    credentials: Record<string, string | null>;
} & {
    instanceId?: string | undefined;
    accountId?: string | undefined;
}>, import("./schema.js").Schema<({
    ok: true;
    changed: boolean;
    channelCreated: boolean;
    accountCreated: boolean;
} & {}) | ({
    ok: false;
    errorCode: "unsupported-channel" | "invalid-account" | "invalid-credentials" | "invalid-config" | "write-failed";
} & {})>>;
/**
 * Channel/account enable-disable switch (IM-051 / IM-007 B2).
 *
 * Same plugin namespace, still not a CORE_RPC (59 and the official 217
 * snapshot are untouched). The request names only a channel type, an
 * optional account, and the target switch — it carries no credential
 * material, and the output echoes none: only booleans on success and a
 * desensitized error code on failure. The handler is bound to the local
 * instance exactly like the reads/probes/writes above; a caller-supplied
 * `instanceId` naming another machine is rejected before anything is
 * written. Toggling is a config-only switch: it never restarts the
 * daemon, never starts or stops a runtime/network session, and never
 * deletes stored credentials or account files.
 *
 * Guards (enforced by the host lifecycle service): the last enabled
 * channel and the last enabled account cannot be switched off, and an
 * enable is refused when the channel/account is not configured or its
 * stored config is invalid. Login-based `weixin` requires a paired
 * account file; `web`/`relay` are not IM channels here at all.
 */
export type ChannelSetEnabledErrorCode = "unsupported-channel" | "channel-not-found" | "invalid-account" | "account-not-found" | "not-configured" | "invalid-config" | "last-enabled-channel" | "last-enabled-account" | "write-failed";
export interface ChannelSetEnabledInput {
    instanceId?: string;
    type: string;
    enabled: boolean;
    accountId?: string;
}
export type ChannelSetEnabledResult = {
    ok: true;
    changed: boolean;
} | {
    ok: false;
    errorCode: ChannelSetEnabledErrorCode;
};
/**
 * PR-2 connectivity self-check for the direct auto-review model
 * (`plugin.auto_review.probe`). Plugin namespace — deliberately NOT a
 * CORE_RPC. The request may carry unsaved form values (baseUrl/model and,
 * for a first-save test, an apiKey) so what the settings page tests is
 * what it would save; the response is only the four-state outcome, never
 * any credential material or upstream body text.
 */
export type AutoReviewProbeOutcome = "ok" | "auth_failed" | "network_error" | "model_unavailable";
export declare const autoReviewProbeRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{} & {
    model?: string | undefined;
    instanceId?: string | undefined;
    transport?: "openai-chat" | "anthropic" | undefined;
    baseUrl?: string | undefined;
    apiKey?: string | undefined;
    timeoutMs?: number | undefined;
    allowLoopbackHttp?: true | undefined;
}>, import("./schema.js").Schema<{
    outcome: "ok" | "auth_failed" | "network_error" | "model_unavailable";
} & {}>>;
export declare const channelStatusSetEnabledRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    type: string;
    enabled: boolean;
} & {
    instanceId?: string | undefined;
    accountId?: string | undefined;
}>, import("./schema.js").Schema<({
    ok: true;
    changed: boolean;
} & {}) | ({
    ok: false;
    errorCode: "unsupported-channel" | "invalid-account" | "invalid-config" | "write-failed" | "channel-not-found" | "account-not-found" | "not-configured" | "last-enabled-channel" | "last-enabled-account";
} & {})>>;
