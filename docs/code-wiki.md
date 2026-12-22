# xacpx Code Wiki

This wiki is for reading and maintaining the codebase: system boundaries, startup path, module ownership, key types, protocols, storage, and how to run things. For the user perspective start with [README.md](./README.md) and the guides under `docs/`.

## Contents

- 1. System overview
- 2. Thread model
- 3. Cordis kernel
- 4. Startup and execution
- 5. Module map
- 6. RPC and Web workbench
- 7. Channels and remote execution
- 8. Storage, configuration, and runtime files
- 9. Build, test, and debugging

---

## 1. System overview

`xacpx` is a local-first AI coding workbench. One daemon exposes one workbench:

- **Inbound**: the bundled Web workbench (`packages/channel-web`) or an optional channel plugin (WeChat, Feishu, Yuanbao, Discord, Relay).
- **Kernel**: a Cordis service graph that owns Threads, commands, MCP tools, plugins, settings, and the runtime engine.
- **Threads**: every conversation is a Thread backed by one SQLite database. Session aliases, Direct Threads, Groups, and Topics are projections of the same rows.
- **Runtime**: one in-process `RuntimeEngine` creates a `RuntimeSession` object per logical session; each session owns one ACP agent child process and talks to it through `@agentclientprotocol/sdk`.
- **Surfaces**: 59 schema-typed core RPCs over HTTP and WebSocket, consumed by the Web workbench and by the Relay Hub.

Key entry points:

- CLI: [`src/cli.ts`](../src/cli.ts)
- App assembly: [`buildApp()`](../src/main.ts)
- Foreground loop: [`runConsole()`](../src/run-console.ts)
- Kernel assembly: [`bootXacpxKernel()`](../src/kernel/bootstrap.ts)
- Public plugin SDK: [`src/plugin-api.ts`](../src/plugin-api.ts)
- RPC contract: [`packages/relay-protocol/src/rpc/`](../packages/relay-protocol/src/rpc/)
- Web workbench: [`packages/web/src/thread/`](../packages/web/src/thread/)

---

## 2. Thread model

### 2.1 Four kinds, one shape

`ThreadKind` is `session`, `direct`, `group`, or `topic`. They differ in routing and presentation, not in storage:

- **session** — a conventional single-agent conversation, including `/thread new session`.
- **direct** — one human and one Bot/profile.
- **group** — several members with a lead, mentions, or roundtable collaboration.
- **topic** — a child Thread used to split or fork a conversation.

A Thread carries `workspaceId`, `title`, `archived`, `clearEpoch`, `nextSeq`, `revision`, `switchTarget`, `executionInstanceId`, and `executionDriver`. Types live in [`src/threads/types.ts`](../src/threads/types.ts).

### 2.2 Turn → WorkItem → Attempt

- A **Turn** is one accepted user request. Statuses: `accepted`, `routing`, `running`, `waiting-human`, `paused`, `completed`, `failed`, `cancelled`, `indeterminate`.
- A Turn fans out into one **WorkItem** per selected member. Items may depend on each other and carry a round number.
- An **Attempt** is a lease-bound execution of one WorkItem. A partial unique index permits one live attempt per item; `generation`, `owner_id`, and `lease_expires_at` fence stale workers.
- **Events** are the append-only timeline (`thread/threadSeq`, event `kind`, actor, payload). `clearEpoch` invalidates earlier seq ranges without deleting history.
- **Receipts** make `requestId` idempotent per scope and source.

### 2.3 Switching and forking

`threads.switch.set` stores a structured target (`agent`, optional `model`, `effort`, `executionInstanceId`) for the next Turn. A model or effort change keeps the current execution machine; an explicit switch back to the owner sets the owner instance. `expectedRevision` rejects stale writers.

`threads.fork` copies history through a run boundary into a new Thread and records `policy.forkedFrom`. Context handoff is part of the Turn boundary, not a separate message type.

### 2.4 Routing

`DefaultRouterPlugin` ([`src/threads/plugin/default-router-plugin.ts`](../src/threads/plugin/default-router-plugin.ts)) selects members:

- A direct/session Thread picks the current `switchTarget` agent or the lead.
- A group Thread honors `@mentions`, then roundtable policy (all members), then the current agent, then the lead.

A plugin can return its own member selection from a `thread/route` hook (register with `{ prepend: true }` to run before the default router), or an in-tree host can replace the router component entirely. Model, effort, and machine stay on the Thread switch target.

---

## 3. Cordis kernel

[`src/kernel/`](../src/kernel/) mounts a Cordis context. Every service and block is a fiber; disposing the fiber disposes its RPCs, listeners, timers, and child resources.

### 3.1 Core services

| Service | Responsibility |
|---|---|
| `ctx.db` | SQLite connection, migrations, transactions (`src/threads/db.ts`) |
| `ctx.threads` | Thread/Turn/WorkItem/Attempt state machine and routing (`src/threads/thread-service.ts`) |
| `ctx.rpc` | Scoped RPC registry (`src/kernel/rpc-service.ts`) |
| `ctx.runtimeEngine` | Single in-process ACP engine (`src/kernel/runtime-service.ts`) |
| `ctx.plugins` | Plugin host: list/enable/disable/replace (`src/kernel/plugin-host.ts`) |
| `ctx.commands` | Slash-command registry and built-ins (`src/kernel/commands-plugin.ts`) |
| `ctx.channelBridge` | Channel I/O bridge (`src/kernel/channel-bridge.ts`) |
| `ctx.mcp` | In-process MCP tool registry, when `McpPlugin` is mounted (`src/kernel/plugins/mcp-plugin.ts`) |

`ctx.rpc.register()` binds the registration to the calling fiber. A plugin never needs a teardown list.

### 3.2 Built-in blocks

`src/kernel/plugins/` contains desktop, files, MCP, remote, runtime, scheduler, settings, terminal, and workspace blocks. Each contributes RPCs and/or ports; `installBuiltinBlocks()` wires them into the boot sequence.

`src/kernel/ports/` adapts external surfaces to kernel services:

- `rpc-gateway` — HTTP/WS request dispatch.
- `workspace`/`workspace-fs` — workspace registry and file access.
- `terminal`/`terminal-service` — PTY sessions and replay.
- `desktop` — RFB/VNC streams.
- `remote` — Relay connector presence and remote agent discovery.
- `settings` — config-backed settings store.

### 3.3 Kernel events

| Event | Contract |
|---|---|
| `thread/turn.before` | Observe or annotate an accepted Turn before routing |
| `thread/route` | Select members (`memberIds` or `agent`); `ctx.bail` stops at the first non-`undefined` decision (register with `{ prepend: true }` to beat `DefaultRouterPlugin`) |
| `thread/after-turn` | Observe terminal status and optional text |
| `channel/register` | Bridge for channel-shaped plugins |

### 3.4 Third-party blocks

`BootXacpxKernelOptions.plugins` accepts `KernelPluginDefinition` objects. `ctx.plugins.register()` makes them visible in `plugins.list`, and the Web `PluginsPanel` can enable/disable/configure them at runtime. A plugin registers its own RPC namespace (`plugin.<id>.<method>`), commands, MCP tools, and event hooks. See [Plugin Development](./plugin-development.md).

---

## 4. Startup and execution

### 4.1 Daemon startup

1. `src/cli.ts` resolves the runtime paths and starts or attaches to the daemon.
2. `runConsole()` calls `buildApp()`: load config, construct the runtime engine, call `bootXacpxKernel()`, and attach the RPC gateway to each channel.
3. After the kernel is up, `runConsole()` acquires the runtime consumer lock and reconciles orphans.
4. Channel plugins start with `rpcGateway`; the kernel publishes `runtime.status` to connected clients.
5. Shutdown disposes the kernel, which stops the engine, channels, Web server, and SQLite in dependency order.

### 4.2 One turn

```text
RPC turns.send
   │
   ▼
ThreadService.acceptTurn ──► Turn(status=accepted)
   │
   ▼
thread/turn.before ──► thread/route ──► WorkItems
   │
   ▼
TurnScheduler claims a leased Attempt
   │
   ▼
RuntimeSession (in-process) ──► ACP agent child process
   │
   ▼
events + status transitions ──► WS /ws/rpc ──► Workbench timeline
```

There is no bridge subprocess and no per-session worker process. `RuntimeEngine` owns the pool; `RuntimeSessionPool` owns the plain in-process session objects; only the ACP agent is a child process. Removing the supervisor is what lets a plugin replace routing or execution policy without crossing a process protocol.

### 4.3 Queue and recovery

- The durable journal lives under `~/.xacpx/runtime/runtime-queue/`.
- `TurnScheduler` leases attempts and drains the physical queue; `RuntimeEngine` keeps the agent-facing queue.
- At least-once semantics: a crash keeps the head item; replay is fenced by attempt generation and request receipts.
- See [Runtime queue](./runtime-queue.md) and [Thread runtime](./conversation-runtime.md).

---

## 5. Module map

| Path | Responsibility | Entry points |
|---|---|---|
| `src/kernel/` | Cordis context, services, blocks, ports, plugin host | `bootstrap.ts`, `context.ts`, `plugin-host.ts` |
| `src/threads/` | Thread/Turn state machine, SQLite schema, router, scheduler, RPC handlers | `thread-service.ts`, `schema.ts`, `plugin/rpc-handlers.ts` |
| `src/bridge/engine/` | In-process runtime engine, session pool, queue, permission and MCP handling | `runtime-engine.ts`, `runtime/runtime-session-pool.ts` |
| `src/acp/` | Native ACP client, process launch, session store, model inspection | `native-acp-runtime.ts`, `acp-client.ts` |
| `src/channels/` | Generic channel seams, registry, outbound quota, CLI provider | `types.ts`, `channel-registry.ts` |
| `src/channels/kit/` | Shared platform-neutral channel helpers (dedup, abort, media, elicitation, locale) | `dedup.ts`, `media.ts`, `elicitation.ts` |
| `src/remote-agent/` | Remote execution host, tunnel protocol, workspace projection | `remote-execution-host.ts`, `tunnel-protocol.ts` |
| `src/adapters/` | Managed ACP adapter resolution, install, version probing | `agent-registry.ts`, `adapter-gc.ts` |
| `src/daemon/` | Daemon controller, runtime files, consumer lock, platform recovery | `daemon-controller.ts`, `runtime-consumer-lock.ts` |
| `src/config/` | Config schema, load, normalize, config store | `load-config.ts`, `config-store.ts` |
| `src/plugins/` | npm plugin discovery and load/install lifecycle | `plugin-manager.ts` |
| `packages/relay-protocol/` | RPC schemas, DTOs, registry, client, realtime events | `src/rpc/`, `src/index.ts` |
| `packages/web/` | Vue workbench: shell, sidebar, pane, timeline, terminal, desktop, plugins | `src/thread/`, `src/views/WorkbenchView.vue` |
| `packages/relay/` | Relay Hub: auth, presence, pairing, RPC fan-out, tunnel streams | `src/server.ts`, `src/http/app.ts` |
| `packages/channel-*` | Concrete messaging surfaces | `src/index.ts` per package |

---

## 6. RPC and Web workbench

### 6.1 The contract

[`packages/relay-protocol/src/rpc/definitions.ts`](../packages/relay-protocol/src/rpc/definitions.ts) defines 59 core RPCs with `s` schema combinators and `defineRpc`. `CORE_RPC_NAMES` is the authoritative list. Categories:

`threads.*` · `turns.*` · `interactions.*` · `runtime.*` · `remote.*` · `workspaces.*` · `participants.*` · `policies.*` · `files.*` · `terminal.*` · `desktop.*` · `team.*` · `plugins.*` · `settings.*`

Every response is `{ ok: true, data }` or `{ ok: false, error, code }`. The old 158-message control envelope is gone. Plugin RPCs use `plugin.<id>.<method>`.

Realtime events: `thread.event`, `interaction.updated`, `runtime.status`, `terminal.output`, `plugin.changed`. Team dispatch receipt changes travel as `thread.event` lifecycle events with `payload.action = "team.dispatch.updated"`. The team service also owns role templates/presets (`team.templates.*`), member role snapshots, bounded `thread/turn.before` role-prompt injection, and read-only role permission gating.

### 6.2 Transports

- Local Web: `POST /api/rpc`, `WS /ws/rpc`, plus auth/config/instance routes in `packages/channel-web/src/app.ts`.
- Relay Hub: `POST /api/rpc`, `POST /api/instances/:id/rpc`, `WS /ws/rpc`; account-scoped fan-out in `packages/relay/src/gateway/rpc-web-gateway.ts`.
- Remote execution uses tunnel frames defined in `packages/relay/src/gateway/protocol.ts` and `packages/channel-relay/src/tunnel.ts`; identity is socket-derived and validated at the hub.

### 6.3 Web workbench

`packages/web/src/thread/` is the production UI:

- `WorkbenchShell.vue` — layout, routing, panes, dialogs, theme/locale.
- `store.ts` — nested shallow-reactive per-thread pane/timeline state and RPC mutations.
- `transport.ts` — the single RPC socket, auth, reconnect/resync, realtime filtering.
- `ThreadSidebar.vue` / `ThreadPane.vue` / `ThreadTimeline.vue` / `ThreadComposer.vue` — navigation and conversation.
- `ThreadTerminal.vue` / `ThreadDesktop.vue` — terminal and RFB streams.
- `ThreadSwitchControl.vue` — machine/agent/model/effort hot-switch.
- `team-client.ts` / transparent team UI — core team RPCs, `@` member completion and dispatch receipts, member tabs (desktop right sidebar) and full-screen member layer (mobile); no team plugin mode or hidden internal workers.
- `PluginsPanel.vue` / `plugin-config.ts` — plugin enable/disable and config forms.

The router sends `/` to `WorkbenchView.vue`; `/login`, `/invite/:code`, and `/settings` remain separate.

---

## 7. Channels and remote execution

### 7.1 Channel plugins

A channel package exports `XacpxPlugin` metadata and a `ChannelPluginDefinition`. The kernel `ChannelBridge` binds `(channelId, accountId, chatKey)` to a Thread, routes inbound text through commands and `turns.send`, and delivers outbound text/interaction envelopes. Channel packages keep their own protocol renderers and limits; `src/channels/kit/` holds only genuinely shared, platform-neutral rules.

### 7.2 Relay Hub and remote agents

- The owner machine runs the daemon and keeps the workspace and files.
- A remote machine enables `remoteExecution` and advertises allowed agents.
- Relay Hub authenticates accounts, keeps instance presence, forwards RPC and terminal/desktop streams, and never owns Threads.
- `EffectiveExecutionTarget.executionInstanceId` is required; driver resolution is bound to `(executionInstanceId, agent)` and an unconfirmed remote driver is cleared rather than falling back to the owner.

See [Relay module](./relay-module.md), [Relay Web](./relay-web-module.md), and [Relay deployment](./relay-deployment.md).

---

## 8. Storage, configuration, and runtime files

| Path | Contents |
|---|---|
| `~/.xacpx/config.json` | Config: transport policy, agents, workspaces, channels, remote execution |
| `~/.xacpx/xacpx.sqlite` | Threads, Turns, WorkItems, Attempts, events, receipts, workspaces, profiles, members, channel bindings |
| `~/.xacpx/acp-sessions/` | Native ACP conversation history, one JSON record per session key |
| `~/.xacpx/runtime/runtime-queue/` | Durable queue journals |
| `~/.xacpx/runtime/app.log` | Unified application log |
| `~/.xacpx/runtime/perf.log` | Performance log |
| `~/.xacpx/adapters/` | Preinstalled managed ACP adapter releases |

The SQLite schema is created by [`src/threads/schema.ts`](../src/threads/schema.ts) and opened by [`src/threads/db.ts`](../src/threads/db.ts). There is no app-state JSON document to migrate; `state.json` survives only in daemon lock metadata and legacy adapter tooling.

`transport.type` remains a compatibility key with the value `"acpx-bridge"`. `transport.command`, `transport.engine`, and `transport.queueOwnerTtlSeconds` are retired.

---

## 9. Build, test, and debugging

```bash
bun install
bun run build          # dist/cli.js, dist/plugin-api.js, guards
bunx tsc --noEmit
npm test               # typecheck + tests/unit
npm run test:web       # packages/web unit tests
bun run --cwd packages/web test:e2e   # Playwright
```

- `bun run dev` runs the daemon in the foreground with the Web workbench at `http://127.0.0.1:7138`.
- `node ./scripts/verify-stack.mjs up --router-ready` starts an isolated daemon + Relay Hub + dashboard with a temp home.
- `xacpx doctor` reports config, runtime paths, daemon metadata, plugins, SQLite, and optional agent smoke.
- Logs: `~/.xacpx/runtime/app.log`; perf: `~/.xacpx/runtime/perf.log`.
- Docs gates: `npm run docs:check`, `npm run docs:reconcile`, `node ./scripts/check-doc-i18n.mjs --strict`.

Common debugging entry points:

| Symptom | Start here |
|---|---|
| Turn stuck before running | `ThreadService.acceptTurn`, `thread/route`, `TurnScheduler` |
| Agent never starts | `RuntimeSessionPool.acquire`, `RuntimeSession.start`, adapter resolution |
| RPC 404 / unknown method | `CORE_RPC_NAMES`, `RpcService` registrations, channel gateway route |
| Timeline missing events | `events` table, `clearEpoch`, transport resync |
| Plugin does nothing after enable | `PluginHostService.set`, fiber error, plugin RPC manifest |
| Remote machine not selectable | Relay presence, `remote.instances.list`, `executionInstanceId` |
