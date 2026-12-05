# Runtime Durable Queue

Source: [`src/bridge/engine/runtime/runtime-queue.ts`](../src/bridge/engine/runtime/runtime-queue.ts), drained by [`src/bridge/engine/runtime-engine.ts`](../src/bridge/engine/runtime-engine.ts). The Thread-level scheduler is separate; see [Thread runtime](./conversation-runtime.md).

## Purpose

The runtime queue keeps a bounded FIFO of prompts for one logical session while an ACP turn is running. It is durable across a daemon process crash and is replay-safe by message id. It is not a Thread timeline: the user-visible WorkItems live in SQLite, and this journal only protects agent-facing delivery.

## Location and schema

- **Path:** `~/.xacpx/runtime/runtime-queue/<logicalSessionId>.json`.
- **Schema:** `xacpx.runtime-queue.v2` with `logicalSessionId`, `items[]`, and optional `suspended`.
- Each item has `messageId`, `text`, `acceptedAt`, `mode: "queue" | "auto"`, and per-head MCP identity fields.
- `v1` journals are readable but a head without `mcpIdentityKnown: true` fails closed with `RUNTIME_INIT_FAILED`. There is no automatic migration; clearing the journal also drops later heads because a FIFO cannot skip the head.

## Guarantees

| Property | Behavior |
|---|---|
| Depth | `RUNTIME_QUEUE_MAX_DEPTH = 20`; overflow throws `RUNTIME_QUEUE_OVERFLOW` |
| Atomic write | temp file `0600` → file `fsync` → rename → read-back validation, including the `suspended` flag |
| Corruption | unreadable or mismatched journal fails closed, never silently becomes empty |
| Idempotency | same `messageId` + same text returns the queued receipt; same id + different text throws `RUNTIME_QUEUE_CONFLICT` |
| Ack point | only after the journal is durably written |
| Concurrency | per-key lock covers enqueue, dequeue, suspend, and delete |
| Durability | process-crash durable; no directory fsync, so not power-loss durable |

## Drain

`RuntimeEngine` drains one logical session at a time:

1. `kickDrain` schedules a single-flight drain for the key.
2. The drain takes the same turn lease as a direct `prompt`, so the two paths never run concurrently.
3. A head is dequeued only on a terminal result (`completed`, `failed`, `cancelled`, `permission_denied`).
4. A crash or an unprovable outcome keeps the head. Replay is at-least-once and is fenced by the per-item message id and the Thread Attempt lease.
5. `shuttingDown` prevents a new drain from starting; the current head stays for the next process.

## Suspend

Archiving or cooling a session may suspend the queue:

- `setSuspended(key, true)` persists `suspended: true` before the runtime is cooled. If the write fails, cooling does not proceed (`RUNTIME_INIT_FAILED`).
- A suspended queue does not admit the next head. The currently completed head can still be removed.
- A direct `prompt` clears the suspend flag before enqueuing, then re-kicks the drain.
- `setSuspended(key, false)` removes an empty journal.
- Session deletion clears suspend in its cleanup path, including the error path.

## Startup recovery

`RuntimeTransport.primeRuntimeQueues()` forwards the authoritative session catalog to `RuntimeEngine.primeQueuesFromCatalog()`. The engine enumerates journals and immediately resumes draining, without waiting for the user to open the session.

On startup the Thread scheduler also calls `recoverExpired()` for Attempt leases. Those are two different recovery layers:

- Thread Attempts: SQLite, guarantees the user Turn reaches a terminal or `indeterminate` state.
- Runtime queue: filesystem journal, guarantees an accepted agent prompt is not lost between turns.

## Failure codes

| Code | Meaning |
|---|---|
| `RUNTIME_QUEUE_OVERFLOW` | More than 20 pending prompts for one logical session |
| `RUNTIME_QUEUE_CONFLICT` | Same message id reused with different text |
| `RUNTIME_INIT_FAILED` | Corrupt journal, unreadable identity, or a failed suspend write |

These are fail-closed: the daemon surfaces the error and keeps the data rather than dropping a message or inventing a new head.

## Tests

- `tests/unit/bridge/engine/runtime/runtime-queue.test.ts` — persistence, corruption, idempotency, suspend, depth.
- `tests/unit/bridge/engine/runtime/runtime-in-process.test.ts` — in-process session lifecycle and drain behavior.

## Related documents

- [Thread runtime](./conversation-runtime.md)
- [RPC surface](./control-module.md)
- [Code Wiki](./code-wiki.md)
