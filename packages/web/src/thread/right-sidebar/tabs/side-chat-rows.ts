/**
 * Turn the flattened pane timeline into compact chat rows for the
 * right-sidebar side chat.
 *
 * Only the kernel's real event shapes are read:
 *  - `kind: "handoff"` — the fork boundary; rows before the last boundary
 *    belong to the main conversation and stay out of the side panel,
 *  - `kind: "message"` — the writer is the human prompt (`payload.text`),
 *  - `kind: "trace"` with `payload.stream.type === "prompt.segment"` —
 *    streaming assistant text shards,
 *  - `kind: "lifecycle"` with `payload.action === "turn.settled"` —
 *    authoritative assistant text in `payload.result.text`.
 *
 * A settled text replaces the streamed shards for the same turn, so a
 * reconnecting reader never sees the whole answer twice. Legacy side threads
 * without a `handoff` event keep rendering every row.
 */
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

export interface SideChatRow {
  id: string;
  turnId: string;
  role: "user" | "assistant";
  text: string;
  streaming: boolean;
  failed: boolean;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const FAILED_STATUSES = new Set(["failed", "cancelled", "canceled", "indeterminate", "error"]);

export function sideChatRows(events: readonly ThreadEvent[]): SideChatRow[] {
  const rows: SideChatRow[] = [];
  const assistantByTurn = new Map<string, SideChatRow>();
  let start = 0;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]!.kind === "handoff") {
      start = index + 1;
      break;
    }
  }

  for (const event of events.slice(start)) {
    const payload = record(event.payload);
    if (event.kind === "message") {
      const text = textOf(payload.text);
      if (!text.trim()) continue;
      rows.push({
        id: event.id,
        turnId: event.turnId ?? "",
        role: "user",
        text,
        streaming: false,
        failed: false,
      });
      continue;
    }
    if (event.kind === "trace") {
      const stream = record(payload.stream);
      if (stream.type !== "prompt.segment") continue;
      const text = textOf(stream.text);
      if (!text) continue;
      const turnId = event.turnId ?? "";
      let row = assistantByTurn.get(turnId);
      if (!row) {
        row = {
          id: `assistant:${turnId || event.id}`,
          turnId,
          role: "assistant",
          text: "",
          streaming: true,
          failed: false,
        };
        assistantByTurn.set(turnId, row);
        rows.push(row);
      }
      row.text += text;
      row.streaming = true;
      continue;
    }
    if (event.kind !== "lifecycle" || payload.action !== "turn.settled") continue;
    const turnId = event.turnId ?? "";
    const result = record(payload.result);
    const text = textOf(result.text);
    const status = textOf(payload.status) || textOf(payload.turnStatus);
    const failed = FAILED_STATUSES.has(status.toLowerCase());
    let row = assistantByTurn.get(turnId);
    if (!row && text.trim()) {
      row = {
        id: `assistant:${turnId || event.id}`,
        turnId,
        role: "assistant",
        text: "",
        streaming: false,
        failed: false,
      };
      assistantByTurn.set(turnId, row);
      rows.push(row);
    }
    if (row) {
      if (text) row.text = text;
      row.streaming = false;
      row.failed = failed;
    }
    assistantByTurn.delete(turnId);
  }

  return rows.filter((row) => row.text.trim().length > 0);
}

export interface SideChatForkDraft {
  handoffMode: "full";
  title: string;
  detachParent: true;
  targetKind: "session";
}

/**
 * Fork draft for a side conversation: copy the main conversation's history
 * through its latest event and inject the labelled Q&A context into the first
 * side turn only. `targetKind: "session"` keeps the fork a standalone session
 * so it never appears in the Bot grid, partner picker or group routing, and
 * `detachParent` drops any inherited parent edge so archiving or deleting the
 * main thread cannot disable or cascade-delete the follow-up.
 */
export function sideChatForkRequest(input: { title: string }): SideChatForkDraft {
  return {
    handoffMode: "full",
    title: input.title.trim().slice(0, 500) || "Side chat",
    detachParent: true,
    targetKind: "session",
  };
}

/** Composer enter/shift-enter split, kept pure so the component test can
 *  assert the IME guard without synthesising a real composition session. */
export function sideChatSubmitIntent(event: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean }): "send" | "newline" | "ignore" {
  if (event.isComposing) return "ignore";
  if (event.key !== "Enter") return "ignore";
  if (event.ctrlKey || event.metaKey || event.altKey) return "ignore";
  return event.shiftKey ? "newline" : "send";
}
