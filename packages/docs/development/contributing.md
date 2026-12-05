# Contributing

The complete contributor guide lives in [`docs/developments.md`](https://github.com/gadzan/xacpx/blob/main/docs/developments.md). This page is the short version.

## Setup

```bash
bun install
bun run build          # dist/cli.js, dist/plugin-api.js, adapter guards
bunx tsc --noEmit
```

Requires Node.js 22.13+ or Bun, and an authenticated ACP agent CLI for real turns. On Windows use PowerShell.

## Run

```bash
bun run dev                  # foreground, Web workbench at http://127.0.0.1:7138
node ./dist/cli.js start     # background daemon
node ./dist/cli.js status
node ./dist/cli.js stop
```

`channels: []` injects the bundled local Web channel. For an isolated daemon + Relay Hub + dashboard:

```bash
node ./scripts/verify-stack.mjs up --router-ready
node ./scripts/verify-stack.mjs status
node ./scripts/verify-stack.mjs down
```

## Where things live

| Path | Contents |
|---|---|
| `src/kernel/` | Cordis context, services, blocks, ports, plugin host |
| `src/threads/` | Thread/Turn/WorkItem/Attempt state, SQLite, router, scheduler, RPC handlers |
| `src/bridge/engine/` | In-process runtime engine, session pool, queue |
| `src/acp/` | Native ACP client and process launch |
| `src/channels/`, `src/channels/kit/` | Channel seams and shared helpers |
| `src/remote-agent/` | Remote execution and tunnel protocol |
| `packages/relay-protocol/` | RPC schemas, DTOs, registry, realtime events |
| `packages/web/src/thread/` | The production workbench |
| `packages/relay/`, `packages/channel-*` | Relay Hub and channel plugins |

Architecture details: [Code Wiki](./code-wiki.md). Extension contracts: [Plugin Development](../plugins/development.md).

## Change map

| Change | Location |
|---|---|
| New RPC | `packages/relay-protocol/src/rpc/definitions.ts` + owning handler |
| Thread/Turn state | `src/threads/thread-service.ts`, `transitions.ts` |
| Routing | `src/threads/plugin/default-router-plugin.ts` or a `thread/route` hook (register with `{ prepend: true }`) |
| Queue | `src/bridge/engine/runtime/runtime-queue.ts`, `runtime-engine.ts` |
| Agent execution | `src/bridge/engine/runtime/`, `src/acp/` |
| Slash command | `src/kernel/commands-plugin.ts` or `ctx.commands.register` |
| Web UI | `packages/web/src/thread/` |
| Relay | `packages/relay/`, `packages/channel-relay/` |

## Tests

```bash
npm test
npm run test:web
bun run --cwd packages/web test:e2e
bun run lint:acpx-imports
```

- Cross-package `bun test` runs need `--isolate` (locale globals).
- `tests/smoke/` needs real credentials and a configured channel.
- Web E2E mocks only `/api/*` and `/ws/rpc`.
- RPC schema changes regenerate `packages/relay-protocol/dist` and pass `assert:relay-protocol`.

## Runtime files

| Path | Contents |
|---|---|
| `~/.xacpx/config.json` | Config |
| `~/.xacpx/xacpx.sqlite` | Threads, Turns, WorkItems, Attempts, events, receipts, bindings |
| `~/.xacpx/acp-sessions/` | Native ACP history |
| `~/.xacpx/runtime/runtime-queue/` | Durable queue journals |
| `~/.xacpx/runtime/app.log` | Application log |

`state.json` is no longer the app state store.

## Docs

```bash
npm run docs:check
npm run docs:reconcile
node ./scripts/check-doc-i18n.mjs --strict
bun run docs:build
```

A mapped `docs/*.md` change requires reviewing the site page, then reconcile. Every non-exempt English page needs `docs/zh/<name>_zh.md`. `weacpx` is allowed only in legacy/compat context.

## Pull requests

- Keep a PR within its assigned boundary; do not mix unrelated refactors.
- Run the checks above and include the exact commands in the description.
- Explain user-visible behavior changes and any migration/compatibility impact.
- Do not commit generated caches, logs, or machine-specific paths.
