import { TEAM_TUNNEL } from "@ganglion/xacpx-relay-protocol";

export { TEAM_TUNNEL };

/**
 * The connector end of the hub tunnel envelope.
 *
 * Only the tiny transport envelope and the remote-execution frame names live
 * here. The old control-RPC message catalog is no longer imported by this
 * package; structured work uses `rpc.unified` / `rpc.event` above this layer.
 */
export const RELAY_PROTOCOL_VERSION = 1;

export const TUNNEL = {
  instanceAuth: "instance.auth",
  instanceRegister: "instance.register",
  rpcUnified: "rpc.unified",
  rpcEvent: "rpc.event",
  remoteExecCall: "instance.remote-exec.call",
  remoteSessionOpen: "instance.remote-session.open",
  remoteSessionPrompt: "instance.remote-session.prompt",
  remoteSessionCancel: "instance.remote-session.cancel",
  remoteSessionClose: "instance.remote-session.close",
  remoteSessionSetModel: "instance.remote-session.set-model",
  remoteSessionSetEffort: "instance.remote-session.set-effort",
  remoteModelCatalogRead: "instance.remote-model-catalog.read",
  remoteAgentsList: "instance.remote-agents.list",
  remoteSessionNativeHistory: "instance.remote-session.native-history",
  remoteSessionEvent: "instance.remote-session.event",
  desktopPrepare: "instance.desktop.prepare",
  desktopCancel: "instance.desktop.cancel",
  ...TEAM_TUNNEL,
} as const;

export type RelayEnvelopeKind = "req" | "res" | "event";

export interface RelayEnvelope {
  protocolVersion: number;
  kind: RelayEnvelopeKind;
  id?: string;
  type: string;
  payload?: unknown;
  requestDeadlineAt?: number;
  requestBudgetMs?: number;
}

export type ErrorPayload = {
  error: { code: string; message: string };
};

export function errorPayload(code: string, message: string): ErrorPayload {
  return { error: { code, message } };
}

export function isErrorPayload(value: unknown): value is ErrorPayload {
  if (!value || typeof value !== "object") return false;
  const error = (value as { error?: unknown }).error;
  return !!error
    && typeof error === "object"
    && typeof (error as { code?: unknown }).code === "string"
    && typeof (error as { message?: unknown }).message === "string";
}

export function encodeEnvelope(envelope: RelayEnvelope): string {
  return JSON.stringify(envelope);
}

export type DecodeEnvelopeResult =
  | { ok: true; envelope: RelayEnvelope }
  | { ok: false; error: "invalid-json" | "invalid-envelope" | "version-mismatch"; detail?: string };

export function decodeEnvelope(raw: string): DecodeEnvelopeResult {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: "invalid-json" };
  }
  if (!value || typeof value !== "object") return { ok: false, error: "invalid-envelope" };
  const candidate = value as Record<string, unknown>;
  if (candidate.protocolVersion !== RELAY_PROTOCOL_VERSION) {
    return {
      ok: false,
      error: "version-mismatch",
      detail: `expected protocolVersion ${RELAY_PROTOCOL_VERSION}, got ${String(candidate.protocolVersion)}`,
    };
  }
  if (candidate.kind !== "req" && candidate.kind !== "res" && candidate.kind !== "event") {
    return { ok: false, error: "invalid-envelope" };
  }
  if (typeof candidate.type !== "string" || !candidate.type.trim()) {
    return { ok: false, error: "invalid-envelope" };
  }
  if (candidate.id !== undefined && typeof candidate.id !== "string") {
    return { ok: false, error: "invalid-envelope" };
  }
  return { ok: true, envelope: candidate as unknown as RelayEnvelope };
}
