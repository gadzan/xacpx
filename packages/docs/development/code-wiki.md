# Architecture map

This page is the condensed architecture map for the xacpx repository. The full source-of-truth version with module-level detail is [`docs/code-wiki.md`](https://github.com/gadzan/xacpx/blob/main/docs/code-wiki.md).

## One workbench, one kernel

```text
Web Workbench ─┐
Channel plugins ├─► 59 RPCs ─► Cordis kernel ─► Threads (SQLite) ─► RuntimeEngine ─► ACP agent
Relay Hub ─────┘
```

The daemon is a Cordis service graph. `bootXacpxKernel()` mounts storage, the Thread engine, built-in blocks, commands, MCP tools, plugins, channels, and the RPC gateway. Every service owns a fiber, so unloading a plugin disposes its RPCs, listeners, timers, and child resources with no manual teardown.

Key services:

| Service | Responsibility |
|---|---|
| `ctx.db` | SQLite connection and transactions |
| `ctx.threads` | Thread, Turn, WorkItem, Attempt state machine |
| `ctx.rpc` | Scoped RPC registry |
| `ctx.runtimeEngine` | The single in-process ACP runtime |
| `ctx.plugins` | Plugin host: list, enable, disable, replace |
| `ctx.commands` | Slash commands |
| `ctx.channelBridge` | Channel I/O bridge |
| `ctx.mcp` | In-process MCP tools, when the MCP block is mounted |
| `ctx.team` | Transparent team membership and dispatch receipts; worker members are visible session threads and attached partners are existing session/direct conversations |

Kernel hooks: `thread/turn.before`, `thread/route`, `thread/after-turn`, `channel/register`. `thread/route` uses `ctx.bail`, so register with `{ prepend: true }` to decide before `DefaultRouterPlugin`.

## Thread, not Session

Every conversation is a Thread of kind `session`, `direct`, `group`, or `topic`. A user Turn fans out into WorkItems, each executed by a lease-bound Attempt; Events form the timeline and Receipts make requests idempotent.

One SQLite database (`~/.xacpx/xacpx.sqlite`) holds nine core tables: `workspaces`, `threads`, `profiles`, `members`, `turns`, `work_items`, `attempts`, `events`, `receipts`. Channel chat bindings live beside them.

Switching model, Agent, or execution machine updates the Thread's switch target. It does not restart the Thread or create a second conversation concept. `/session` remains an alias for `/thread`.

## Execution

There is exactly one execution path:

```text
Daemon → RuntimeEngine (in-process) → RuntimeSession → ACP agent child process
```

There is no bridge subprocess and no per-session worker process. Native ACP support lives in `src/acp/` and is built directly on `@agentclientprotocol/sdk`. The durable queue journal and the in-process scheduler are the only retry path.

## RPC surface

The contract is schema-first in `packages/relay-protocol/src/rpc/`. There are 59 typed core RPCs:

`threads.*` · `turns.*` · `interactions.*` · `runtime.*` · `remote.*` · `workspaces.*` · `participants.*` · `policies.*` · `files.*` · `terminal.*` · `desktop.*` · `team.*` · `plugins.*` · `settings.*`

Plugins add `plugin.<id>.<method>`. Responses are `{ ok: true, data }` or `{ ok: false, error, code }`.

Transports:

- Local Web: `POST /api/rpc`, `WS /ws/rpc`.
- Relay Hub: `POST /api/rpc`, `POST /api/instances/:id/rpc`, `WS /ws/rpc`.
- Realtime events: `thread.event`, `interaction.updated`, `runtime.status`, `terminal.output`, `plugin.changed`. Team dispatch receipt changes travel as `thread.event` lifecycle events with `payload.action = "team.dispatch.updated"`. The team service also owns role templates and presets (`team.templates.*`), member role snapshots, bounded `thread/turn.before` role-prompt injection, and read-only role permission gating.

## Web workbench

`packages/web/src/thread/` is the production UI: `WorkbenchShell.vue`, `store.ts`, `transport.ts`, sidebar/pane/timeline/composer, terminal and desktop panels, the switch control, and `PluginsPanel.vue`. One RPC socket serves HTTP requests and realtime events with reconnect and resync.

## Remote execution

The owner machine keeps the workspace and files; a paired machine contributes the Agent process and model quota. Relay Hub authenticates accounts, tracks presence, forwards RPC and terminal/desktop streams, and never owns Threads. `executionInstanceId` is required, and driver resolution is bound to `(executionInstanceId, agent)`.

## Storage

| Path | Contents |
|---|---|
| `~/.xacpx/config.json` | Agents, workspaces, channels, transport policy, remote execution |
| `~/.xacpx/xacpx.sqlite` | Threads, Turns, WorkItems, Attempts, events, receipts, bindings |
| `~/.xacpx/acp-sessions/` | Native ACP conversation history |
| `~/.xacpx/runtime/runtime-queue/` | Durable queue journals |
| `~/.xacpx/adapters/` | Managed ACP adapter releases |

## Where to change what

| Change | Location |
|---|---|
| Kernel service, block, or port | `src/kernel/` |
| Thread state, routing, scheduler, RPC handlers | `src/threads/` |
| Agent execution, permissions, queue | `src/bridge/engine/` |
| ACP transport | `src/acp/` |
| RPC schema and DTOs | `packages/relay-protocol/src/rpc/` |
| Workbench UI | `packages/web/src/thread/` |
| Relay Hub | `packages/relay/` |
| A messaging channel | `packages/channel-*` |
