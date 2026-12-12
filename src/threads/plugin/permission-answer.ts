import { isPermissionOutcome, type PermissionOutcome } from "../../permissions/permission-types";
import type { InteractionPayload } from "./protocol";
import { recordValue } from "./store";

/** The decision the reader asked for, in the runtime's vocabulary. The Web's
 *  dismissal gesture (`{action:"cancel"}`) and the question card's refusal
 *  (`{action:"decline"}`) arrive as records; everything else is a bare code. */
function requestedOutcome(answer: unknown): PermissionOutcome | undefined {
  if (typeof answer === "string") return isPermissionOutcome(answer) ? answer : undefined;
  const record = recordValue(answer);
  if (record.action === "cancel") return "cancel";
  if (record.action === "decline") return "reject_once";
  return isPermissionOutcome(record.outcome) ? record.outcome : undefined;
}

/**
 * The canonical answer an open interaction may accept, or a refusal.
 *
 * When the interaction carries the runtime's offered set, only a decision the
 * agent actually offered is accepted: the kernel must never record a success
 * for a decision that was not offered, and never pick a narrower or wider
 * decision on the reader's behalf. A refusal keeps the question open, so the
 * reader can pick again. `cancel` is the client's own dismissal, never one of
 * the offered decisions.
 *
 * Interactions without the set (opened before the runtime reported it) keep
 * the previous permissive mapping.
 */
export function canonicalPermissionAnswer(
  payload: Pick<InteractionPayload, "kind" | "availableOutcomes">,
  answer: unknown,
): { answer: unknown } | { error: "outcome-not-offered" } {
  if (payload.kind === "question") return { answer };
  const requested = requestedOutcome(answer);
  if (!requested) return payload.availableOutcomes === undefined ? { answer } : { error: "outcome-not-offered" };
  const offered = payload.availableOutcomes;
  if (offered !== undefined && requested !== "cancel" && !offered.includes(requested)) {
    return { error: "outcome-not-offered" };
  }
  return { answer: requested };
}
