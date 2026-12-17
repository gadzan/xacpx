/** View model shared by the context popover and the pane's composer feedback. */
export type CompactAvailability = "idle" | "loading" | "available" | "unavailable";
export type CompactOutcome = "success" | "error" | null;

/** Status reasons returned by `turns.compact.status`. */
export type CompactUnavailableReason =
  | "thread-unavailable"
  | "remote-unavailable"
  | "runtime-busy"
  | "pending-switch"
  | "ambiguous-target"
  | "no-warm-session"
  | "compact-unsupported";

export function compactStatusMessageKey(reason: string | null | undefined): string {
  switch (reason) {
    case "runtime-busy": return "chat.usage.compactBusyUnavailable";
    case "no-warm-session": return "chat.usage.compactNoWarmSession";
    case "compact-unsupported": return "chat.usage.compactUnsupported";
    case "remote-unavailable": return "chat.usage.compactRemoteUnavailable";
    case "pending-switch": return "chat.usage.compactPendingSwitch";
    case "ambiguous-target": return "chat.usage.compactAmbiguousTarget";
    case "thread-unavailable": return "chat.usage.compactThreadUnavailable";
    default: return "chat.usage.compactUnavailable";
  }
}

export function compactErrorMessageKey(code: string | null | undefined): string {
  switch (code) {
    case "runtime-busy": return "chat.usage.compactBusyUnavailable";
    case "compact-unsupported": return "chat.usage.compactUnsupported";
    case "remote-unavailable": return "chat.usage.compactRemoteUnavailable";
    case "thread-unavailable": return "chat.usage.compactThreadChanged";
    case "no-warm-session": return "chat.usage.compactNoWarmSession";
    case "pending-switch": return "chat.usage.compactPendingSwitch";
    case "ambiguous-target": return "chat.usage.compactAmbiguousTarget";
    default: return "chat.usage.compactFailed";
  }
}
