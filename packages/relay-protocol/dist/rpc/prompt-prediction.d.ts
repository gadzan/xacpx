/**
 * Prompt-prediction plugin RPCs (PRED-004 PR-1).
 *
 * Plugin namespace — deliberately NOT part of CORE_RPCS (59 unchanged).
 * The three generation RPCs register with the 12th official domain
 * plugin (`plugin-prompt-prediction`), so the official assembly snapshot
 * grows additively 217 -> 220. The fourth RPC, `probe`, follows the
 * AUTO-013 R2 capability gate: it registers only when the host supplies
 * the `promptPredictionProbe` capability, so an isolated boot without
 * the capability exposes exactly the 220 snapshot names.
 *
 * `get` is a version-fenced read/generate: the caller presents the
 * thread's `(threadId, revision, clearEpoch, agent, workspaceId?)`
 * fingerprint; any drift answers `{prediction: null}` without calling
 * a model. `cancel`/`dismiss` raise the stop-ledger watermark for one
 * revision. `probe` answers only the four-state outcome, never any
 * credential material or upstream body text.
 */
export type PromptPredictionProbeOutcome = "ok" | "auth_failed" | "network_error" | "model_unavailable";
export declare const promptPredictionGetRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    agent: string;
    clearEpoch: number;
    revision: number;
    threadId: string;
} & {
    instanceId?: string | undefined;
    workspaceId?: string | undefined;
    turnGen?: number | undefined;
    cacheOnly?: boolean | undefined;
}>, import("./schema.js").Schema<{
    revision: number;
    prediction: string | null;
} & {
    retryable?: boolean | undefined;
}>>;
export declare const promptPredictionCancelRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    clearEpoch: number;
    revision: number;
    threadId: string;
} & {
    instanceId?: string | undefined;
}>, import("./schema.js").Schema<{
    ok: true;
} & {}>>;
export declare const promptPredictionDismissRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{
    clearEpoch: number;
    revision: number;
    threadId: string;
} & {
    instanceId?: string | undefined;
}>, import("./schema.js").Schema<{
    ok: true;
} & {}>>;
export declare const promptPredictionProbeRpc: import("./definitions.js").RpcDefinition<import("./schema.js").Schema<{} & {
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
