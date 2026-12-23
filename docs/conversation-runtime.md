# Thread Runtime (`src/threads`)

This document describes the durable conversation model behind the workbench. It replaces the former Session/Bot/Conversation/Topic split; those names are now projections of one Thread.

Source: [`src/threads/thread-service.ts`](../src/threads/thread-service.ts), [`schema.ts`](../src/threads/schema.ts), [`transitions.ts`](../src/threads/transitions.ts), [`plugin/turn-scheduler.ts`](../src/threads/plugin/turn-scheduler.ts).

## 1. Why one model

Every entry point — Web, WeChat, Feishu, Discord, Yuanbao, Relay, scheduler, group dispatch — produces the same rows:

```text
Thread
  └── Turn            one accepted request
        ├── WorkItem  one selected member / execution slice
        │     └── Attempt   one lease-bound execution try
        └── Event     append-only timeline
```

A separate “direct bot conversation” or “logical session” store does not exist. A channel chat is a binding to a Thread, not another conversation type.

## 2. Tables

| Table | Purpose |
|---|---|
| `workspaces` | Registered project directories; `kind` is `registered`, `dedicated`, or `worktree`; optional `parent_workspace_id`, `branch`, `execution_instance_id` |
| `threads` | Thread identity, kind, parent, title, workspace, archive flag, `clear_epoch`, `next_seq`, `revision`, policy JSON, execution instance/driver, switch target |
| `profiles` | Agent persona: name, agent, driver, model, effort, persona/instructions, avatar, workspace, removal phase |
| `members` | Profile bound to a Thread with a role (`lead`, `member`, `observer`), enabled flag, memory cursor, runtime binding JSON |
| `turns` | Request, kind, status, `request_id`, `clear_epoch`, revision, optional budget |
| `work_items` | One row per selected member, status, dependencies JSON, round |
| `attempts` | Lease owner, expiry, generation, side-effect class, result JSON; a partial unique index allows one live attempt per item |
| `events` | `thread_id`, `thread_seq` (`UNIQUE(thread_id, seq)`), optional turn/work item, kind, actor, payload JSON |
| `receipts` | `(scope, source, request_id)` fingerprint and result reference |

`threads.revision` increments on accepted mutations; `turns.revision` does the same for the run. `clearEpoch` invalidates earlier timeline positions without deleting rows.

## 3. Turn lifecycle

```text
accepted → routing → running → completed
    │         │         ├──→ failed
    │         │         ├──→ cancelled
    │         │         └──→ waiting-human → running
    │         └──→ paused
    └──→ indeterminate (lease lost / state cannot be proven)
```

`transitions.ts` is the authority; invalid transitions throw rather than writing a half-state.

1. **Accept** — `turns.send` computes a content fingerprint, checks `receipts`, creates the Turn, first WorkItem, pending Attempt, user `message` event, and receipt in one SQLite transaction.
2. **Before/route** — `thread/turn.before` runs, then routing selects member ids. `thread/route` hooks and `DefaultRouterPlugin` participate. Existing pending WorkItems are cancelled if the new route drops a member; terminal work is never silently re-opened.
3. **Queue** — routed WorkItems are `queued`. `TurnScheduler` calls `route()` for accepted turns, then `claim()` and `start()`.
4. **Claim** — `claim(ownerId, leaseMs)` selects a pending Attempt, marks it `claimed`, and fences it with owner + generation + expiry.
5. **Execute** — `start()` transitions the WorkItem to `running`, creates a `RuntimeSession`, and runs the ACP turn.
6. **Settle** — `settle()` writes the result, the terminal event, and the terminal statuses in one transaction. A crashed owner leaves a lease that `recoverExpired()` requeues or marks `indeterminate`.

## 4. Routing

`DefaultRouterPlugin` is a replaceable block:

- Direct/session Thread: current switch-target agent, otherwise the lead.
- Group Thread: `@mentions` first; then `roundtable` selects all enabled members; then the switch-target agent; then the lead.
- A `thread/route` hook registered with `{ prepend: true }` can return a decision before the default router; an in-tree host can replace the component entirely.

A route decision is a set of member ids. `ThreadService.route()` validates that every member belongs to the Thread and is usable, then creates or reuses WorkItems.

## 5. Switching

`threads.switch.set` writes `switch_target_json`; it does not touch the current run.

```ts
{ agent: "codex", model: "gpt-5.2-codex", effort: "high", executionInstanceId: "box-b" }
```

- Model/effort changes keep the current `executionInstanceId`.
- Explicitly moving back to the owner sets `executionInstanceId` to the owner instance.
- Omitting `executionInstanceId` on creation means the owner.
- A pending switch can be cleared with `threads.switch.cancel`; `expectedRevision` guards concurrent writers.

The next accepted Turn reads the target. A running Turn is never mutated underneath its execution.

## 6. Direct, Group, Topic

| Kind | Creation | Behavior |
|---|---|---|
| `session` | `/thread new session`, Web New Session | Single lead member; ordinary agent conversation |
| `direct` | `/thread new direct`, New Bot | One human + one Bot/profile; durable independently of any channel |
| `group` | `/thread new group` | Multiple members; lead/mentions/roundtable routing |
| `topic` | Child of a parent Thread (`parentThreadId` required) | Bounded fork or split; inherits workspace and can carry a handoff summary |

`threads.fork` copies events through a message or run boundary, copies enabled members (or only the source lead when `targetKind: "session"` forces a standalone session, never a group roster), and preserves the source `switchTarget` (agent/model/effort) into a new Thread, recording `policy.forkedFrom = { threadId, throughSeq }` and a `handoff` lifecycle event. Topic targets additionally require a parent Thread. `targetAgent` creates or selects a profile for that agent in the source workspace and makes it the fork lead; when it differs from the source switch-target agent the fork keeps only `{ agent }` (no stale `model`/`effort` from the old agent), while same-agent or omitted targets keep the source model/effort. `executionInstanceId` sets the execution machine and clears a driver that belonged to the old target. `title` sets a non-blank 1–500 character fork title (default `${source.title} (fork)`), and `detachParent` drops an inherited parent edge so non-topic targets survive their parent's archive/delete; topic targets remain attached because topics require a parent. `handoffMode` is `none` (default), `summary` (inject the last three entries), or `full` (inject every entry through the boundary) into the fork's first Turn. Entries are ordered role-labelled user prompts (`User: ...`) and settled assistant replies (`Assistant: ...`); when the selected entries exceed 32,000 characters, whole entries are kept newest-first from the back and a short truncation note is placed at the head instead of cutting a `User:`/`Assistant:` prefix or a UTF-16 surrogate pair. An empty source produces no handoff prefix. Summary and full are consumed only after the first Turn reaches `completed`; a `failed`, `cancelled`, or `indeterminate` first Turn clears `deliveredTurnId` and leaves the handoff unconsumed so retrying in the same fork still receives the full main history. Fork is a data copy, not a runtime session clone; the first Turn starts a fresh ACP session. In the Web workbench, the side-chat panel forks with `targetKind: "session"` and renders only events after the latest `handoff` event, so copied main history stays hidden while the first follow-up prompt carries it in full; promoting a side chat opens its forked thread in the main pane with the default three-round fold skipped, loading up to the live timeline window cap (five 200-event pages / 1,000 events). A longer conversation keeps its load-earlier control for reaching older rounds.

`policy.isolation` is stored (`shared`, `dedicated`, `worktree`). The kernel currently executes in the Thread's workspace `cwd`; there is no managed worktree lifecycle hidden behind this flag.

## 7. External channel bindings

`ChannelBridge` creates two auxiliary tables next to the core nine:

- `channel_threads(channel_id, account_id, chat_key, thread_id)` — one chat maps to one Thread.
- `channel_command_receipts(request_id, result_json)` — command idempotency across restarts.

Inbound text is offered to the kernel command registry first; otherwise it becomes `turns.send`. Outbound text/interaction envelopes carry `threadId` and the Turn id. A channel cannot address another account's Thread: the bridge resolves the binding from the authenticated `(channelId, accountId, chatKey)` tuple.

## 8. Isolation and concurrency

- One SQLite connection per kernel (`DbService`), with synchronous transactions for state transitions.
- Async routing/execution happens outside the transaction; the re-entered transaction re-checks Thread epoch, revision, and live attempts.
- `routingTurns` prevents two concurrent routes for the same Turn.
- Attempt leases make at-least-once delivery safe: a stale owner cannot settle after its lease is stolen.
- `clear()` bumps `clearEpoch`, cancels non-terminal Turns/WorkItems/Attempts, clears the switch target, and hides earlier timeline visibility; it does not delete the Thread row or its native session.

## 9. Shutdown and recovery

- `ThreadService.close()` closes the database after in-flight work settles.
- `recoverExpired()` runs on startup: expired attempts are requeued when safe, otherwise marked `indeterminate`.
- The scheduler stops before the runtime engine; the runtime engine stops before SQLite.
- A Turn that cannot prove its outcome stays `indeterminate` rather than pretending success or failure.

## 10. Related documents

- [RPC surface](./control-module.md)
- [Runtime queue](./runtime-queue.md)
- [Code Wiki](./code-wiki.md)
- [Plugin development](./plugin-development.md)

## Transparent team dispatch

Team collaboration uses the core `team` Cordis service (`src/kernel/team/team-service.ts`) and nine schema-typed RPCs (part of the 59 core RPCs), without a team plugin, plan/role DAG, or hidden internal execution threads. A local Lead thread owns a membership list of real visible threads: `team.members.create` creates a worker `session` thread in the Lead workspace, while `team.members.attach` links an existing local `session` or `direct` conversation that is not already bound to another Lead; `team.members.detach` removes only the membership and never deletes the conversation or history. `team.members.create` and `team.members.attach` accept optional role inputs (`roleTemplateId`, `roleName`, `rolePrompt`, `readOnly`), resolve built-in or custom templates into a member snapshot (`team_role_templates`, `team_presets`, and the `role_*` columns on `team_members`), and `team.members.create` is idempotent per `(leadThreadId, requestId)`. `team.templates.list`, `team.templates.mutate`, and `team.templates.remove` expose the five immutable built-in roles plus up to 200 custom roles and 200 presets; preset slots are validated and snapshotted on the server.

`team.members.dispatch` sends one directed message to one or more member threads (idempotent per `requestId`) and writes a single annotated Lead `message` event (`metadata.source = "team-dispatch"`, `metadata.teamDispatchIds`) so the timeline can anchor inline dispatch receipts. Members may live on another paired instance: `team.members.create`/`team.members.attach` accept optional `memberInstanceId` (creation also accepts remote-only `workspaceId`), and `team_members`/`team_dispatches` rows carry `member_instance_id` while `instance_id` remains the Lead/team owner. A remote dispatch writes the Lead receipt and calls the target's `dispatch` over the same-account narrow link; the target materializes/executes the member thread with its stored role snapshot and reports state changes through `team_remote_outbox` (`dispatch.status`, `member.unavailable`) with monotonic `revision`. `team.dispatches.list` and `team.members.list` return promptly and reconcile pending remote rows in the background. Remote targets require `teamRemote.enabled` and a connected `team.remote.v1` link; disabled, unavailable, archived or deleted targets fail closed (no local fallback) and explicit rejections roll back the local receipt. Deleting a Lead snapshots remote members into `team_remote_cleanup` before the local cascade, and the target retires expired links from `team_remote_links` after `teamRemote.linkTtlDays`. Member replies carry `metadata.speaker` and render as speaker-attributed member messages rather than the user's own bubble. Dispatch receipts use the `delivered`, `running`, `needs_approval`, `completed`, `failed`, and `stopped` statuses per member and turn, update in place, and are emitted on the Lead thread as `thread.event` lifecycle events whose `payload.action` is `team.dispatch.updated`; they are also read through `team.dispatches.list`. A local Lead ACP session with unrestricted `approve-all` permission and advertised HTTP MCP support receives the host-owned loopback `team` MCP server exposing `list_members`, `create_worker`, `attach_partner`, `send_to_member`, and `read_member`; caller identity comes only from the host binding. `thread/turn.before` injects the member's stored role prompt as a bounded `[TEAM ROLE — <name> (read-only)]` block without editing the visible `message` event, re-injecting after clear or restart and stopping after detach. Read-only roles force the exact `approve-reads` / read+search tuple on local, remote, and reverse-call permission paths, and never widen an existing or runtime `deny-all`.
