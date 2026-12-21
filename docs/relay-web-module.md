# Relay Web Workbench (`packages/web` + Relay Hub)

The Relay Web workbench is the same `@ganglion/xacpx-web` build served by a Relay Hub. It is not a separate dashboard and it does not use an older RPC protocol.

## 1. One build, two hosts

| Host | API base |
|---|---|
| Local daemon (`channel-web`) | same origin: `POST /api/rpc`, `WS /ws/rpc` |
| Relay Hub | same origin: `POST /api/rpc` for the hub's local instance, `POST /api/instances/:id/rpc` for a paired machine, `WS /ws/rpc` for events |

`packages/web/src/thread/transport.ts` selects the endpoint and attaches auth. It keeps exactly one WebSocket per workbench, reconnects with backoff, and resubscribes all active panes after a reconnect.

## 2. Routes

| Route | View |
|---|---|
| `/` | `views/WorkbenchView.vue` → `thread/WorkbenchShell.vue` |
| `/login` | `views/LoginView.vue` |
| `/invite/:code` | invite redemption |
| `/settings` | theme, language, relay version, notifications, account |

Legacy dashboard routes and views were deleted. There is no `/sessions`, `/conversations`, or `/bots` page.

## 3. Workbench layout

- **Sidebar** — Thread list, archive filter, instance grouping, New Thread dialog, Plugins panel entry.
- **Pane** — one Thread per pane; multiple panes can be open, with the active pane owning the composer.
- **Header** — title, workspace, `ThreadSwitchControl` for machine/agent/model/effort, archive/delete.
- **Timeline** — turns, messages, tool events, route/handoff markers, interaction cards, Trace drawer.
- **Composer** — text, attachments, mentions, queue/send state, per-Thread draft.
- **Terminal** — xterm.js panel with resize, replay, reconnect.
- **Desktop** — RFB canvas with fit/fullscreen, password/ticket handling, retry.
- **Transparent team** — `team.members.*` / `team.dispatches.list`; the Lead topbar/mobile bar aggregates member status, the desktop right sidebar hosts real member tabs beside the Lead (with a `team-host` tab parking the Lead during member swap), and mobile opens a full-screen member layer with its own switcher. No team plugin mode or legacy black-box team panel remains.
- **Plugins panel** — `plugins.list` / `plugins.set`, schema-driven config forms, enable/disable.

Nested per-Thread state is stored in shallow-reactive maps so creating a pane after render is reactive.

## 4. Auth

The client bootstraps `GET /api/config`, then either reuses a session cookie or shows `LoginView`. A 401 from any request clears the session and returns to login. Invite links redeem once and then continue to the workbench.

On Relay, the account is derived from the server session. The client never sends an `accountId` it expects the hub to trust.

## 5. Thread data flow

1. `WorkbenchShell` authenticate → `threads.list`.
2. Selecting a Thread → `threads.get` + `threads.timeline.get` (bounded tail).
3. Sending → `turns.send` (with `requestId`) and immediate optimistic placeholder; the returned event reconciles it.
4. Realtime `thread.event` appends or patches by `threadSeq`; a gap triggers `threads.timeline.get` with `afterSeq`.
5. Switch control → `threads.switch.set`; the updated Thread replaces the header state.
6. Archive/delete → `threads.archive` / `threads.delete`, then list refresh.

There is no client-side conversation model beyond the Thread store.

## 6. Terminal and desktop

- `ThreadTerminal.vue` opens with `terminal.open`, sends base64 input, resizes on `ResizeObserver`, and replays from `terminal.output` after reconnect.
- `ThreadDesktop.vue` opens with `desktop.open`, connects to the returned `wsPath`, handles `security: none | password | token`, and retries with a fresh ticket on expiry.
- Both panels are per-pane and close on unmount, sending the matching `close` RPC.

## 7. Remote machines

The instance picker is driven by `remote.instances.list`. Selecting a remote instance sets `executionInstanceId` on New Thread or on `threads.switch.set`. The workbench does not proxy files or terminal itself; the Relay Hub forwards the same RPCs to the connector.

If an instance is offline, the UI keeps it visible but disabled. A failed remote request surfaces a retry action rather than silently falling back to the local machine.

## 8. PWA and notifications

The Web build ships a manifest and service worker. Push subscription uses `/api/web-push/vapid-public-key` and `/api/web-push/subscriptions`; notifications are opt-in in Settings. A push is a hint to refresh, not a source of truth for Thread state.

## 9. Local development

```bash
bun run build:web
bun run dev
# or serve the built dashboard through a relay
node ./scripts/verify-stack.mjs up --router-ready
```

E2E mocks only `/api/*` and `/ws/rpc` (`packages/web/e2e/fixtures.ts`), so tests exercise the real 44-RPC client path.

## 10. Troubleshooting

| Symptom | Check |
|---|---|
| Blank workbench after login | `/api/config`, JS bundle, `WS /ws/rpc` upgrade |
| Thread list empty for a remote instance | `remote.instances.list`, connector presence, account visibility |
| Timeline stops updating | socket state, `afterSeq` resync, `thread.event` filter |
| Terminal never connects | `terminal.open` response, ticket/lease, connector stream |
| Desktop stays black | VNC server on host, `desktop.open` security mode, RFB path |
| Plugin panel is empty | host registered no blocks; `plugins.list` is host-scoped |

## 11. Related documents

- [Relay module](./relay-module.md)
- [RPC surface](./control-module.md)
- [Thread runtime](./conversation-runtime.md)
- [Code Wiki](./code-wiki.md)
