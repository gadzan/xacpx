# Relay Hub Module (`packages/relay`)

Relay Hub connects a Web client to daemons that may live on other machines. It is a transport and presence service: it authenticates accounts, pairs instances, forwards RPCs and streams, hosts per-account static Web Shell bundles, and never stores Threads or conversation history.

## 1. Components

| Package | Role |
|---|---|
| `packages/relay` | Hub: HTTP API, WebSocket endpoints, account/instance stores, connector tunnel, static workbench hosting, per-account Custom Web Shells |
| `packages/channel-relay` | Connector: runs beside a daemon, authenticates to the hub, reconnects, and carries RPC/remote-execution/terminal traffic |
| `packages/channel-web` | Local Web surface; can also connect through a relay |
| `packages/relay-protocol` | Shared RPC schemas, realtime events, tickets, and wire types |

There is no `control-bridge` layer. The hub forwards the same 59 core RPCs the local Web surface uses.

## 2. Storage

Relay keeps identity, transport state, and per-account static Web Shell bundles in its own SQLite/JSON store and bundle directory:

- accounts and sessions;
- invites and pairing tokens;
- instances, names, presence, and connector auth;
- web-push subscriptions;
- per-account Web Shell mode and instance selection in `account_web_shells`;
- uploaded account bundle files under the hub's `web-shells/<accountId>` directory.

Conversation rows, Threads, Turns, and messages are not stored at the hub. The legacy history/messages tables are retired at startup (`retireMessageTables`), and there is no replay or recovery of old hub-owned history.

## 3. Auth

- `POST /api/login`, `POST /api/logout`, `GET /api/me`.
- `POST /api/invites/redeem`; invitations are created by an account owner.
- Cookie or bearer-token auth, depending on the client.
- Connector auth uses an instance token; the hub validates it during `instance.auth` and binds the socket to `(accountId, instanceId)`.
- Account scope for every forwarded RPC comes from the authenticated socket, never from the request body. `sourceInstanceId` is overwritten by the hub.

## 4. Presence and pairing

- `GET /api/instances` lists visible instances.
- `POST /api/instances/pairing-token` creates a short-lived pairing token.
- `PATCH /api/instances/:id` renames or updates an instance.
- `DELETE /api/instances/:id` unpairs it.
- A connector registers with `instance.auth`, then `instance.register`; the hub publishes presence and a heartbeat.
- A disconnected instance stays in the list as offline until removed, so the workbench can show the last-known machine.

## 5. Tunnel protocol

The connector envelope is deliberately small (`packages/relay/src/gateway/protocol.ts`, mirrored in `packages/channel-relay/src/tunnel.ts`):

```ts
{ protocolVersion: 1, kind: "req" | "res" | "event", id?, type, payload? }
```

Frame types:

| Type | Purpose |
|---|---|
| `instance.auth` | Connector identity and token |
| `instance.register` | Name, version, capabilities |
| `rpc.unified` / `rpc.event` | The generic 59-RPC request and realtime event path |
| `instance.remote-exec.call` | Remote execution request |
| `instance.remote-session.open/prompt/cancel/close/set-model/set-effort` | Lease-bound remote ACP session control |
| `instance.remote-model-catalog.read` / `instance.remote-agents.list` | Capability discovery |
| `instance.remote-session.native-history` / `instance.remote-session.event` | Remote session history and streaming |
| `instance.team.open` / `instance.team.call` / `instance.team.event` / `instance.team.link.closed` | Same-account narrow team link (`team.remote.v1`): open a lead/member link, allow-listed team method calls, target-to-source outbox events, and link closure notice |

The remote-execution frame names are wire-compatible with the previous connector. New surfaces travel inside `rpc.unified`/`rpc.event`; do not add a parallel control catalog. The team narrow link is capability-gated (`team.remote.v1`), forwarded only between two instances of the same account, stamps `sourceInstanceId` on the Hub, never broadcasts to browser `/ws/rpc` sockets, rejects methods outside the `TEAM_REMOTE_METHODS` allow-list, and caps payloads at 512 KiB. Target hosts keep durable link/dispatch/outbox state; the Hub keeps only in-memory link routing.

## 6. RPC routes

### Team narrow link

Same-account cross-instance team collaboration reuses the instance socket under a separate, allow-listed frame family: `instance.team.open`, `instance.team.call`, `instance.team.event`, and `instance.team.link.closed`. The Hub validates the link owner and account, stamps `sourceInstanceId` from the authenticated socket, caps payloads at 512 KiB, and only forwards the eight `TEAM_REMOTE_METHODS`. It stores no team conversation state, never accepts a payload-supplied source identity, and never broadcasts these frames to browser `/ws/rpc`. Expired links notify both endpoints, and disconnects notify the online peer. The connector's `RemoteTeamBridge` fails closed when `teamRemote.enabled` is false or no host is mounted.

Remote team application state stays on each daemon: the A side keeps remote dispatch rows keyed by `member_instance_id`; the B side keeps links, idempotent remote dispatches, and a compressed outbox (`dispatch.status`, `member.unavailable`) that retries with backoff until the A side acks.

| Route | Behavior |
|---|---|
| `POST /api/rpc` | Account-scoped local instance RPC |
| `POST /api/instances/:id/rpc` | Forward to that instance through its connector |
| `GET /api/rpc/schema` | Return the 59 core RPC and realtime schemas; `?instanceId=<id>` adds an online instance's dynamic plugin RPCs |
| `WS /ws/rpc` | Account-scoped fan-out of `thread.event`, `interaction.updated`, `runtime.status`, `terminal.output`, `plugin.changed` |

A forwarded request has a deadline and a budget. If the instance is offline or the connector does not answer before the deadline, the hub returns a structured error instead of hanging the client.

## 7. Terminal and desktop streams

- Terminal bytes travel through the connector's tunnel runtime, with sequence numbers and replay for reconnect.
- Desktop RFB/VNC streams use `desktop.open` to mint a short-lived ticket, then a WebSocket path bound to that ticket.
- Backpressure is per stream; a slow viewer is disconnected rather than buffered without bound.
- `desktop.close` and `terminal.close` release the tunnel runtime and ticket.

## 8. Push and maintenance

- `packages/relay/src/push.ts` validates VAPID configuration, checks push endpoints, and generates VAPID keys with Node `crypto` (no `web-push` runtime dependency).
- `/api/web-push/*` stores and removes browser subscriptions.
- `maintenance.ts` garbage-collects expired sessions, pairing tokens, and invites only. It does not touch Threads or messages.

## 9. Per-account Custom Web Shell

Relay can replace the workbench for one authenticated account without changing the experience of any other account. `account_web_shells` stores `mode: builtin | instance | bundle`, the selected `instanceId`, parallel preview state, bundle counts/bytes, and `updatedAt`. Every operation derives the account from the session cookie and rechecks instance ownership against `(instanceId, accountId)`.

| Route | Behavior |
|---|---|
| `GET /api/account/web-shell` | Return the current account's Web Shell status. |
| `PUT /api/account/web-shell` | Update `mode`, `instanceId`, `previewMode`, or `previewInstanceId`. |
| `PUT /api/account/web-shell/bundle` | Replace an `active` or `preview` static bundle. |
| `DELETE /api/account/web-shell` | Reset the account to `builtin` and remove its uploaded bundles. |

Bundle files are stored under `web-shells/<accountId>` and served only after account-scoped lookup. A bundle must contain `index.html`, at most 200 files, and at most 16 MiB of decoded content. Paths are validated as relative and realpathed under the bundle root. Instance-backed assets remain on the connector and are forwarded through the authenticated instance gateway.

### Hosting and rescue boundaries

- `/sdk/*` always serves the packaged browser SDK and Web Components.
- `/login`, `/invite`, `/invite/*`, and `/__rescue` always serve the built-in workbench.
- `/api/*`, `/ws/*`, and `/desktop/*` are never handled by a custom shell.
- Unauthenticated requests receive the built-in workbench.
- Account Web Shell API and custom asset responses use `Cache-Control: private, no-store` and `Vary: Cookie`.
- `/?safe=1` and `/__rescue` bypass custom HTML and assets. Custom HTML also gets a 6-second `client.ready()` boot guard; failure redirects to `/?safe=1&webShellRollback=1&reason=...`.
- An offline or unavailable instance redirects HTML navigation to the same rollback URL with `reason=instance-offline` or `reason=instance-unavailable`.
- Missing instance assets fall back to built-in assets where possible.
- `/__preview/` serves the account's preview mode without changing the active mode. Relay rewrites preview page assets under `/__preview/` and rescue assets under `/__rescue/`.

See [Custom Web Shell](./custom-web-shell.md) for the complete SDK, Web Components, CLI, Agent MCP, and account API guide.

## 10. Deployment

```bash
npm install -g @ganglion/xacpx-relay
xacpx-relay add token
xacpx-relay start
```

On each daemon:

```bash
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url wss://relay.example.com --token <access-token> --name my-box
xacpx restart
```

TLS terminates at the hub or a reverse proxy. Static workbench files are served from the packaged web build; `GET /api/version` reports the hub version. See [Relay deployment](./relay-deployment.md) and [Relay Web](./relay-web-module.md).

## 11. Boundaries

- Hub code must not import `src/` or `packages/web`.
- Connector code must not implement Thread or command semantics; it forwards RPCs.
- The hub must not persist conversation payloads.
- Remote execution identity is validated at the hub and revalidated by the target daemon.
- Any new remote frame needs a `TUNNEL` constant in both copies, a ticket/lease rule, and a test that reconnection cannot replay it under a stale owner.
