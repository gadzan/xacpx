# Native ACP Sessions

xacpx keeps two related but distinct layers:

| Layer | Owner | What it tracks |
|---|---|---|
| **Thread** | xacpx (`src/threads/`) | Conversation identity, workspace, members, Turns, WorkItems, events, switch target |
| **Native ACP session** | The ACP agent, coordinated by `RuntimeSession` | The agent-side session id and its conversation state |

A Thread is durable product state in SQLite. A native ACP session is the agent's own execution context. One Thread uses one native session per execution target; changing agent, model, effort, or machine may start a new native session without changing the Thread.

## How they connect

1. `turns.send` accepts a Turn and routes it to a member.
2. `TurnScheduler` leases the WorkItem and opens a `RuntimeSession`.
3. `RuntimeSession` calls `session/new`, or `session/load` / `session/resume` when the adapter supports reusing an existing native session.
4. Streaming output becomes Thread events; the native session id and history are recorded per session key.
5. A later Turn on the same Thread reuses the warm runtime session when the target is unchanged.

## Commands

Use the Thread commands. `/session` is still an alias for `/thread`; the retired `/ss` and `/ssn` commands are not available:

```text
/thread new session my-project
/thread list
/thread use <threadId>
/thread fork [runId]
/thread clear
/thread archive
```

`/session` is an alias for `/thread`. `/thread clear` bumps `clearEpoch`, cancels active work, and clears the switch target, which hides earlier timeline positions without deleting the Thread row; it does not delete the agent's native session. `/thread delete confirm` removes the Thread and detaches its binding.

There is no `/ssn` attach flow in the current product. Attaching an arbitrary external agent session is not part of the Thread contract.

## History

Native conversation records live under `<core home>/acp-sessions/` (default `~/.xacpx/acp-sessions/`). They are regenerable metadata for the ACP layer, not the product timeline. The product timeline is the `events` table.

`~/.acpx/sessions` belongs to the retired `acpx` CLI and is never read.

## Troubleshooting

| Symptom | Check |
|---|---|
| Thread opens but has no history | `threads.timeline.get`, `clearEpoch`, browser cache |
| Agent starts a new conversation each Turn | adapter does not support `session/load`/`resume`, or the switch target changed |
| Model/effort not applied | `threads.switch.set` target, adapter capability probe |
| Native session id changes unexpectedly | inspect the runtime log for session init/resume and the current execution target |
| Thread cannot be deleted | active WorkItem/Attempt; wait for terminal state or cancel the Turn |

## Related documents

- [Thread runtime](./conversation-runtime.md)
- [RPC surface](./control-module.md)
- [Code Wiki](./code-wiki.md)
