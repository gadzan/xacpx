import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

/**
 * How many whole conversation rounds a freshly opened timeline shows.
 *
 * A round is anchored by the human message that started it. Counting rounds
 * instead of raw events is the whole point: one agent turn emits hundreds of
 * trace frames (thoughts, tool calls, streamed chunks), so a fixed event
 * budget can overshoot a dozen turns or, the other way, stop inside the newest
 * turn and show a conversation that starts mid-sentence.
 */
export const TIMELINE_DEFAULT_ROUNDS = 3;

/** One round is normally enough per "load earlier" gesture. */
export const TIMELINE_OLDER_ROUNDS = 1;

/** The protocol caps one page at 200 events (`limitSchema` .max(200)). */
export const TIMELINE_PAGE_EVENTS = 200;

/**
 * Safety stop for pathological threads: a single turn that emits thousands of
 * frames, or a thread with no human anchors at all, must not page forever.
 *
 * Five pages is the pane's own live window (`MAX_LIVE_EVENTS`, 1 000 events),
 * so a worst-case cold load fills exactly what the store can hold and never
 * lets the window trim away a round the pager just fetched.
 */
export const TIMELINE_MAX_PAGES = 5;

function eventPayload(event: ThreadEvent): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null && !Array.isArray(event.payload)
    ? event.payload as Record<string, unknown>
    : {};
}

/**
 * Whether an event is the human message that opened a round. This is the one
 * definition of "own message" in the web client: the timeline row builder and
 * the round pager must agree, or the loaded pages and the rendered rounds
 * disagree about where a turn starts.
 */
export function isOwnUserMessage(event: ThreadEvent): boolean {
  // Only a message can open a round. The protocol reuses the same payload
  // shape for trace frames, so a `role: "user"` check alone would count a
  // user-authored trace chunk as another round boundary.
  if (event.kind !== "message") return false;
  const value = eventPayload(event);
  if (value.own === true || value.role === "user") return true;
  if ((event as { actor?: unknown }).actor === "human") return true;
  // `turns.send` persists the human message without a role, member or speaker:
  // `{ kind: "message", payload: { text, metadata } }`.
  if (event.memberId !== undefined || value.memberId !== undefined || value.speaker !== undefined || value.author !== undefined) return false;
  return !["assistant", "agent", "bot", "system"].includes(typeof value.role === "string" ? value.role : "");
}

/** Rounds anchored inside `events`, oldest to newest. */
export function roundAnchors(events: readonly ThreadEvent[]): ThreadEvent[] {
  return events.filter(isOwnUserMessage);
}

/** How many complete rounds `events` opens. */
export function countRounds(events: readonly ThreadEvent[]): number {
  let rounds = 0;
  for (const event of events) if (isOwnUserMessage(event)) rounds += 1;
  return rounds;
}

/**
 * The seq a backwards page must not go below, so it starts exactly on a round
 * boundary instead of on the tail of an older round. `undefined` means the
 * window holds fewer anchors than `rounds` and every loaded event belongs to
 * the rounds on screen.
 */
export function roundStartSeq(events: readonly ThreadEvent[], rounds: number): number | undefined {
  const anchors = roundAnchors(events);
  if (anchors.length < rounds) return undefined;
  return anchors[anchors.length - rounds]!.seq;
}

/**
 * Drop the partial round above `rounds` complete ones. Paging backwards stops
 * at an anchor, but the page that carries it also carries the tail of the round
 * before it; showing that tail would land the reader in the middle of a turn.
 */
export function trimToRounds<Event extends ThreadEvent>(events: readonly Event[], rounds: number): Event[] {
  const start = roundStartSeq(events, rounds);
  if (start === undefined) return [...events];
  return events.filter((event) => event.seq >= start);
}
