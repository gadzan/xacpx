import type { WsClientState } from "./access/ws/types.js";
import type { YuanbaoConnectionFact } from "./types.js";

/** Same-user connection conflict: the client never reconnects after this close code. */
const CONFLICT_CLOSE_CODE = 4014;
/** Agreed desensitized codes (IM-008 allowlist); raw server text never surfaces. */
const CONFLICT_ERROR_CODE = "conflict_duplicate";
const DISCONNECTED_ERROR_CODE = "disconnected";

/**
 * Per-account observed-connection facts (IM-022), fed by the builtin
 * gateway's existing WS lifecycle callbacks. Only facts the client actually
 * observed are recorded: a handshake in progress (`connecting` /
 * `authenticating`) is not a connection outcome, so it keeps the previous
 * fact — and stays absent (status `unknown`) before the first outcome.
 * A kickout push or a 4014 close is a sticky `conflict` until the account
 * next reaches `connected`; the ordinary close/reconnect that may follow
 * must not downgrade it. `retryAt` is never invented — the client does not
 * expose its next-attempt time, so it is omitted.
 */
export class YuanbaoConnectionFactTracker {
  private readonly facts = new Map<string, YuanbaoConnectionFact>();
  private readonly conflicted = new Set<string>();

  onState(accountId: string, state: WsClientState): void {
    switch (state) {
      case "connected":
        this.conflicted.delete(accountId);
        this.facts.set(accountId, { state: "connected" });
        break;
      case "reconnecting":
        if (!this.conflicted.has(accountId)) {
          this.facts.set(accountId, { state: "reconnecting" });
        }
        break;
      case "disconnected":
        this.facts.set(
          accountId,
          this.conflicted.has(accountId)
            ? { state: "conflict", errorCode: CONFLICT_ERROR_CODE }
            : { state: "disconnected", errorCode: DISCONNECTED_ERROR_CODE },
        );
        break;
      case "connecting":
      case "authenticating":
        break;
    }
  }

  onClose(accountId: string, code: number): void {
    if (code !== CONFLICT_CLOSE_CODE) return;
    this.conflicted.add(accountId);
    this.facts.set(accountId, { state: "conflict", errorCode: CONFLICT_ERROR_CODE });
  }

  onKickout(accountId: string): void {
    this.conflicted.add(accountId);
    this.facts.set(accountId, { state: "conflict", errorCode: CONFLICT_ERROR_CODE });
  }

  get(accountId: string): YuanbaoConnectionFact | undefined {
    return this.facts.get(accountId);
  }

  clearAccount(accountId: string): void {
    this.facts.delete(accountId);
    this.conflicted.delete(accountId);
  }

  clear(): void {
    this.facts.clear();
    this.conflicted.clear();
  }
}
