# Developer Guide

This guide covers building, running, testing, and extending xacpx. For the architecture map read [Code Wiki](./code-wiki.md); for user setup read [README](./../README.md).

## Prerequisites

- Node.js 22.13+ or Bun.
- An authenticated ACP agent CLI for real turns (Claude Code, Codex, OMP, Gemini, OpenCode).
- C++ build tools if `node-pty` needs to compile.
- Windows: PowerShell is the supported shell for the scripts in this repo.

## Install and build

```bash
bun install
bun run build          # dist/cli.js, dist/plugin-api.js, adapter guards
bunx tsc --noEmit
```

`bun run build` uses `--root ./src`, so output paths stay stable (`dist/cli.js`, not `dist/src/cli.js`). It builds only the CLI, plugin SDK, and adapter shims; there is no bridge entry and no runtime-worker entry.

Package builds:

```bash
bun run build:packages       # root + channels + relay
bun run build:web            # @ganglion/xacpx-web
bun run build:relay          # Relay Hub
bun run build:channel-relay  # connector
bun run build:channel-web    # local Web channel
```

## Run

```bash
bun run dev                  # foreground; Web workbench at http://127.0.0.1:7138
node ./dist/cli.js start     # background daemon
node ./dist/cli.js status
node ./dist/cli.js stop
```

A normal install is zero-config (`npm i -g @ganglion/xacpx` → `xacpx start`). `channels: []` injects the bundled local Web channel. Use `XACPX_DEFAULT_WEB_PORT` for a port override, `XACPX_NO_DEFAULT_WEB=1` to disable injection, or `xacpx channel add web` for an explicit config.

For an isolated daemon + Relay Hub + dashboard:

```bash
node ./scripts/verify-stack.mjs up --router-ready
node ./scripts/verify-stack.mjs status
node ./scripts/verify-stack.mjs down
```

The harness redirects `HOME` and xacpx state into a temp directory.

## Repository layout

| Path | Contents |
|---|---|
| `src/kernel/` | Cordis context, services, blocks, ports, plugin host |
| `src/threads/` | Thread/Turn/WorkItem/Attempt state, SQLite schema, router, scheduler, RPC handlers |
| `src/bridge/engine/` | In-process `RuntimeEngine`, `RuntimeSessionPool`, queue, permission/MCP |
| `src/acp/` | Native ACP client, process launch, session store, model inspection |
| `src/channels/` | Generic channel seams and shared kit helpers |
| `src/remote-agent/` | Remote execution host and tunnel protocol |
| `src/adapters/` | Managed ACP adapter resolution and installation |
| `src/daemon/` | Daemon lifecycle, runtime files, consumer lock |
| `src/cli/` | CLI startup helpers |
| `packages/relay-protocol/` | RPC schemas, DTOs, registry, client, realtime events |
| `packages/web/` | Vue workbench (`src/thread/` is the production UI) |
| `packages/relay/` | Relay Hub |
| `packages/channel-*/` | Concrete messaging channels |
| `packages/docs/` | VitePress site |

## Where a change goes

| Change | Location |
|---|---|
| New RPC | `packages/relay-protocol/src/rpc/definitions.ts` + the owning handler (`src/threads/plugin/rpc-handlers.ts` or a kernel block) |
| Thread/Turn state | `src/threads/thread-service.ts` and `transitions.ts` |
| Routing policy | `src/threads/plugin/default-router-plugin.ts` or a `thread/route` hook registered with `{ prepend: true }` |
| Queue behavior | `src/bridge/engine/runtime/runtime-queue.ts`, `runtime-engine.ts` |
| Agent execution | `src/bridge/engine/runtime/`, `src/acp/` |
| Slash command | `src/kernel/commands-plugin.ts` (built-in) or `ctx.commands.register` (block) |
| Kernel service or block | `src/kernel/` |
| Web UI | `packages/web/src/thread/` |
| Relay transport | `packages/relay/`, `packages/channel-relay/` |
| Channel platform | `packages/channel-*` |

## Testing

```bash
npm test                     # typecheck + tests/unit
npm run test:web             # packages/web vitest
bun run --cwd packages/web test:e2e
bun run lint:acpx-imports
```

- `bun test` needs `--isolate` for cross-package runs because locale globals are mutated.
- `tests/smoke/` needs real agent credentials and a configured channel; never run it in automated checks without setup.
- Web E2E mocks only `/api/*` and `/ws/rpc`; do not reintroduce mocks for deleted socket planes.
- RPC schema changes must regenerate `packages/relay-protocol/dist` and pass `assert:relay-protocol`.
- A Linux CI failure in `tests/unit/cli.test.ts` about an unexpected Web URL is a real assertion; fix the output rather than skipping.

## Adding an RPC

1. Add a schema and `defineRpc` entry in `packages/relay-protocol/src/rpc/definitions.ts`.
2. Register the handler in the owning service (`ctx.rpc.register`).
3. Add the type to the Web client only if the UI consumes it.
4. Add a registry test and a handler test.
5. Run `bun run build:relay-protocol` and commit the regenerated `dist`.

Plugin RPCs use `plugin.<id>.<method>` and are owned by the plugin's fiber.

## Adding a kernel block

```ts
class MyBlock extends Service {
  static inject = ["rpc", "threads"] as const;
  constructor(ctx: Context, config: MyConfig = {}) {
    super(ctx, "my-block");
    ctx.rpc.register(defineRpc(...), handler);
  }
}
```

Pass a `KernelPluginDefinition` through `BootXacpxKernelOptions.plugins`. The Web `PluginsPanel` reads `plugins.list`; disabling the block disposes every registration.

## Adding a channel

Follow [Plugin Development](./plugin-development.md). A channel package implements `MessageChannelRuntime`, declares a CLI provider, and lets the kernel `ChannelBridge` bind chats to Threads. Do not add a second conversation store or a platform-specific RPC catalog.

## Runtime files

| Path | Contents |
|---|---|
| `~/.xacpx/config.json` | Config |
| `~/.xacpx/xacpx.sqlite` | Threads, Turns, WorkItems, Attempts, events, receipts, bindings |
| `~/.xacpx/acp-sessions/` | Native ACP history |
| `~/.xacpx/runtime/runtime-queue/` | Durable queue journals |
| `~/.xacpx/runtime/app.log` | App log |
| `~/.xacpx/runtime/perf.log` | Perf log |

`~/.xacpx/state.json` is no longer the app state store; it survives only in daemon lock metadata and legacy adapter tooling.

## Docs gates

```bash
npm run docs:check
npm run docs:reconcile
node ./scripts/check-doc-i18n.mjs --strict
bun run docs:build
```

- A mapped `docs/*.md` change requires reviewing the VitePress page in `packages/docs/`, then `npm run docs:reconcile`.
- Every non-exempt English page needs `docs/zh/<name>_zh.md`.
- `weacpx` is allowed only in legacy/compat context.

## Debugging

| Symptom | Start here |
|---|---|
| Turn never runs | `acceptTurn`, `thread/route`, `TurnScheduler` |
| Agent fails to start | `RuntimeSessionPool.acquire`, adapter resolution, `~/.xacpx/runtime/app.log` |
| RPC unknown | `CORE_RPC_NAMES`, service registration, gateway route |
| Timeline gap | `events`, `clearEpoch`, transport resync |
| Plugin has no effect | `PluginHostService.set`, fiber error, manifest |
| Remote machine missing | `remote.instances.list`, relay presence, connector logs |
| Daemon will not start | consumer lock, `status.json`, orphan sweep, `xacpx doctor` |
