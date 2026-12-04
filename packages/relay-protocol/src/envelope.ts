export const RELAY_PROTOCOL_VERSION = 1;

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

export type DecodeEnvelopeResult =
  | { ok: true; envelope: RelayEnvelope }
  | { ok: false; error: "invalid-json" | "invalid-envelope" | "version-mismatch"; detail?: string };

export function encodeEnvelope(envelope: RelayEnvelope): string {
  return JSON.stringify(envelope);
}

export function decodeEnvelope(line: string): DecodeEnvelopeResult {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: "invalid-json" };
  }
  if (!isEnvelopeShape(raw)) return { ok: false, error: "invalid-envelope" };
  if (raw.protocolVersion !== RELAY_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: "version-mismatch",
      detail: `expected protocolVersion ${RELAY_PROTOCOL_VERSION}, got ${raw.protocolVersion}`,
    };
  }
  return { ok: true, envelope: raw };
}

function isEnvelopeShape(value: unknown): value is RelayEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.protocolVersion !== "number" || !Number.isInteger(candidate.protocolVersion)) return false;
  if (candidate.kind !== "req" && candidate.kind !== "res" && candidate.kind !== "event") return false;
  if (typeof candidate.type !== "string" || candidate.type.trim().length === 0) return false;
  if (candidate.id !== undefined && typeof candidate.id !== "string") return false;
  for (const key of ["requestDeadlineAt", "requestBudgetMs"] as const) {
    const bound = candidate[key];
    if (bound !== undefined && (typeof bound !== "number" || !Number.isFinite(bound) || bound <= 0)) return false;
  }
  return candidate.kind === "event" || (typeof candidate.id === "string" && candidate.id.length > 0);
}
