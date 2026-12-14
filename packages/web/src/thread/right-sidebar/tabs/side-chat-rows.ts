/**
 * Turn the flattened pane timeline into compact chat rows for the
 * right-sidebar side chat.
 *
 * Only the kernel's real event shapes are read:
 *  - `kind: "message"` — the writer is the human prompt (`payload.text`),
 *  - `kind: "trace"` with `payload.stream.type === "prompt.segment"` —
 *    streaming assistant text shards,
 *  - `kind: "lifecycle"` with `payload.action === "turn.settled"` —
 *    authoritative assistant text in `payload.result.text`.
 *
 * A settled text replaces the streamed shards for the same turn, so a
 * reconnecting reader never sees the whole answer twice.
 */
import type { CoreRpcInput, ThreadEvent } from "@ganglion/xacpx-relay-protocol";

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

  for (const event of events) {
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

/**
 * Request shape for a side conversation: an ordinary independent session
 * (never a `parentThreadId` child, so parent archive/delete cannot disable or
 * cascade-delete it). It keeps the main thread's instance, workspace and
 * agent while owning its own lifecycle, history and sidebar/session identity.
 */
export function sideChatCreateRequest(input: {
  instanceId: string;
  workspaceId?: string;
  agent?: string;
  title: string;
}): CoreRpcInput<"threads.create"> {
  return {
    instanceId: input.instanceId,
    kind: "session",
    ...(input.workspaceId ? { workspace: input.workspaceId } : {}),
    ...(input.agent ? { agent: input.agent } : {}),
    title: input.title,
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
