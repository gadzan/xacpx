export interface SidebarAttentionSignals {
  running: boolean;
  needsYou: number;
  queued: boolean;
  unread: number;
}

/**
 * The single attention predicate shared by the sidebar filter and its badge.
 * It mirrors ThreadSidebarRow's status priority inputs exactly: a thread
 * needs attention when it is running, waiting on the user, holding queued
 * work, or carrying unread events.
 */
export function needsAttention(signals: SidebarAttentionSignals): boolean {
  return signals.running || signals.needsYou > 0 || signals.queued || signals.unread > 0;
}

export function countAttention<T>(items: readonly T[], signalsFor: (item: T) => SidebarAttentionSignals): number {
  let count = 0;
  for (const item of items) {
    if (needsAttention(signalsFor(item))) count += 1;
  }
  return count;
}
