import {
  parseRealtimeEvent, type Interaction as RpcInteraction, type RealtimeEvent, type ThreadEvent as RpcEvent,
} from "@ganglion/xacpx-relay-protocol";
import type { Context } from "../../kernel/context";
declare module "cordis" {
  interface Events {
    /** Unified envelope consumed by the control-bridge realtime gateway. */
    "thread.event"(event: RealtimeEvent): void;
    "interaction.updated"(interaction: RpcInteraction): void;
  }
}
/** Emitted seq ranges per thread (inclusive, sorted, merged) for this kernel
 *  context. Concurrent writers can finish in a different order than their
 *  events were appended; the scheduler uses this to publish every missing
 *  event once instead of re-publishing one written by a sibling or a gap in
 *  between. Ranges keep memory bounded to the holes that actually exist. */
const emittedThreadEvents = new WeakMap<Context, Map<string, Array<[number, number]>>>();
function markThreadEventEmitted(ctx: Context, threadId: string, seq: number): void {
  let byThread = emittedThreadEvents.get(ctx);
  if (!byThread) {
    byThread = new Map();
    emittedThreadEvents.set(ctx, byThread);
  }
  let ranges = byThread.get(threadId);
  if (!ranges) {
    ranges = [];
    byThread.set(threadId, ranges);
  }
  let index = 0;
  while (index < ranges.length && ranges[index]![1] < seq - 1) index += 1;
  let start = seq;
  let end = seq;
  while (index < ranges.length && ranges[index]![0] <= end + 1) {
    start = Math.min(start, ranges[index]![0]);
    end = Math.max(end, ranges[index]![1]);
    ranges.splice(index, 1);
  }
  ranges.splice(index, 0, [start, end]);
}
export function threadEventWasEmitted(ctx: Context, threadId: string, seq: number): boolean {
  const ranges = emittedThreadEvents.get(ctx)?.get(threadId);
  return !!ranges?.some(([start, end]) => seq >= start && seq <= end);
}
export function emitThreadEvent(ctx: Context, instanceId: string, event: RpcEvent): void {
  markThreadEventEmitted(ctx, event.threadId, event.seq);
  const realtime = parseRealtimeEvent({ type: "thread.event", instanceId, threadId: event.threadId, seq: event.seq, event });
  ctx.emit("thread.event", realtime);
}
export function emitInteractionUpdated(ctx: Context, interaction: RpcInteraction): void {
  // Realtime frames keep the shape older Hubs and Browsers parse strictly:
  // their schema rejects unknown keys and would drop the whole frame. The
  // offered set still travels on the scoped interactions list (and in the
  // respond result), which those clients never schema-parse.
  const { availableOutcomes: _offered, ...legacy } = interaction;
  ctx.emit("interaction.updated", legacy);
}
