export declare const RELAY_PROTOCOL_VERSION = 1;
export interface RelayEnvelope {
    protocolVersion: number;
    kind: "req" | "res" | "event";
    /** Correlates a response to its request; required for req/res. */
    id?: string;
    type: string;
    payload?: unknown;
    /** Hub wall-clock deadline and connector work budget, both epoch/duration ms. */
    requestDeadlineAt?: number;
    requestBudgetMs?: number;
}
export type DecodeEnvelopeResult = {
    ok: true;
    envelope: RelayEnvelope;
} | {
    ok: false;
    error: "invalid-json" | "invalid-envelope" | "version-mismatch";
    detail?: string;
};
export declare function encodeEnvelope(envelope: RelayEnvelope): string;
export declare function decodeEnvelope(line: string): DecodeEnvelopeResult;
