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
export function emitThreadEvent(ctx: Context, instanceId: string, event: RpcEvent): void {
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
