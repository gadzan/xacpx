import type { ConversationRunStateDto } from "@ganglion/xacpx-relay-protocol";
import { isActiveRunState } from "./topic-order";

/** Active page from a pager scroll offset. Clamped into range; a zero-width
 *  container (not laid out yet) reads as page 0 rather than NaN. */
export function pageIndexForScroll(
  scrollLeft: number,
  clientWidth: number,
  pageCount: number,
): number {
  if (!Number.isFinite(scrollLeft) || !Number.isFinite(clientWidth) || clientWidth <= 0 || pageCount <= 0) {
    return 0;
  }
  return Math.min(Math.max(Math.round(scrollLeft / clientWidth), 0), pageCount - 1);
}

/** Whether a Bot column is streaming: its pane scope resolved a conversation and
 *  that conversation's current topic carries a non-terminal run. Plain args so
 *  the pager, the floating pill and the pages sheet share one busy contract
 *  without each dragging the stores in. */
export function botColumnBusy(
  conversationId: string | null | undefined,
  runState: ConversationRunStateDto | null | undefined,
): boolean {
  if (!conversationId) return false;
  return isActiveRunState(runState ?? undefined);
}
