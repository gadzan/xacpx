# AGENTS.md

This file provides guidance to the AI agent when working with this repository.

## Build & Test Commands

```bash
bun run build          # Build CLI + plugin SDK to ./dist (cli.js, plugin-api.js, guards)
npx tsc --noEmit       # Run TypeScript typecheck
npm test               # Run typecheck, then all unit tests (tests/unit/**/*.test.ts)
npm run test:unit      # Alias for above
npm run test:smoke     # Run smoke tests (tests/smoke/**/*.test.ts) — needs real agent credentials + a configured channel
```

`transport.permissionMode` defaults to `approve-all` when omitted, so non-interactive prompt turns do not stop on agent permission requests unless the user explicitly configures a stricter policy.

**Local daemon CLI (before publish):**

```bash
bun run dev               # Foreground dev mode; bundled Web workbench opens at http://127.0.0.1:7138
node ./dist/cli.js start  # Start the built daemon in the background
node ./dist/cli.js status # Check daemon status and effective Web address
node ./dist/cli.js stop   # Stop daemon
```

A normal install is zero-config: `npm i -g @ganglion/xacpx` → `xacpx start`. `@ganglion/xacpx` ships `@ganglion/xacpx-channel-web`, and `channels: []` enables it automatically in memory. Use `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override, `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection, or `xacpx channel add web ...` for an explicit config that always wins.

**Local dry-run (no channel needed):**

```bash
bun run dry-run --chat-key wx:test -- "/thread new direct demo" "/status"
```

**Feature verification on the real surface (isolated daemon + hub + dashboard):**

```bash
node ./scripts/verify-stack.mjs up --router-ready   # prints dashboard URL + access token
node ./scripts/verify-stack.mjs status              # what is running, where the logs are
node ./scripts/verify-stack.mjs down                # teardown: no processes, no port, no files
node ./scripts/verify-stack.mjs doctor              # stateless leftover check
```

See [`docs/verification-stack.md`](docs/verification-stack.md). The harness redirects `HOME` and the xacpx state paths into a temp dir, so the operator's `~/.xacpx` is never read or written.

**Debugging a channel plugin from source (no beta publish per fix):**

```bash
node ./scripts/dev-channel-web.mjs --build   # build, link this checkout into the plugin home
node ./dist/cli.js restart                   # daemon now loads packages/channel-web
```

Iterate with `bun run build:channel-web && node ./dist/cli.js restart`, and go back to the published package with `node ./scripts/dev-channel-web.mjs --unlink`. Check `curl http://127.0.0.1:7138/api/instances` to confirm which build is loaded. See [`docs/local-web-plugin-dev.md`](docs/local-web-plugin-dev.md).

_*Monorepo builds (packages/* are Bun workspaces):_*

```bash
bun run build:packages       # Build root + all channel/relay packages
bun run build:web            # Build the dashboard package (@ganglion/xacpx-web)
bun run build:relay          # Build relay hub
bun run build:channel-relay  # Build relay channel plugin
```

## Architecture Overview

### Core Purpose

xacpx is an open-source, local-first AI coding workbench for multiple agents and multiple machines. The local Web workbench drives ACP agent sessions (Codex, Claude Code, and other ACP drivers) through xacpx's native ACP engine. Optional channel plugins (WeChat, Feishu, Yuanbao, Discord, Relay) and the Relay Hub connect the same workbench from elsewhere.

### Cordis Kernel

The daemon is assembled as a Cordis plugin kernel in [`src/kernel/`](src/kernel/):

- `bootXacpxKernel()` ([`bootstrap.ts`](src/kernel/bootstrap.ts)) mounts storage, the Thread engine, built-in blocks, the scheduler, MCP, optional third-party plugins, channels, and the RPC gateway.
- `Context` exposes `ctx.rpc`, `ctx.runtimeEngine`, `ctx.threads`, `ctx.channelBridge`, `ctx.plugins`, `ctx.commands`, and (when the MCP block is mounted) `ctx.mcp`. Each service is owned by a Cordis fiber, so unloading a plugin disposes its RPCs, listeners, timers, and child resources automatically.
- Kernel events: `thread/turn.before`, `thread/route` (replaceable routing decision), `thread/after-turn`, and `channel/register`.
- Public SDK: [`src/plugin-api.ts`](src/plugin-api.ts) exports `Context`, `Service`, `defineRpc`, `s`, and kernel/thread event types. Third-party blocks are registered through `BootXacpxKernelOptions.plugins`; they are Cordis components, not separate npm channel packages.

### Execution Model (one engine, in-process)

There is exactly one way a turn runs:

- `ctx.runtimeEngine` ([`src/kernel/runtime-service.ts`](src/kernel/runtime-service.ts)) owns one in-process `RuntimeEngine` ([`src/bridge/engine/runtime-engine.ts`](src/bridge/engine/runtime-engine.ts)).
- `RuntimeSessionPool` keeps one `RuntimeSession` object per logical session. There is no bridge subprocess, no per-session worker process, and no NDJSON control plane.
- Each `RuntimeSession` drives one ACP agent child process through xacpx's own ACP base ([`src/acp/`](src/acp/)), built directly on `@agentclientprotocol/sdk`. Nothing shells out to the retired `acpx` CLI.
- The durable queue journal and the in-process scheduler remain the only retry/backpressure path. A crash in an ACP agent child is contained by the owning `RuntimeSession`, not by a supervisor process.

`RuntimeEngine` exposes ensure/prompt/cancel/session lifecycle plus queue operators. There is no second execution lane.

### Thread Model

All conversations, regardless of origin, are Threads in [`src/threads/`](src/threads/):

- `ThreadKind` is `session`, `direct`, `group`, or `topic`.
- A Turn is the user-visible request. It fans out into WorkItems (one per selected member), each of which is executed by lease-bound Attempts. Events form the append-only timeline; Receipts provide request-idempotency.
- The Thread row carries the switch target (`agent`, optional `model`, `effort`, `executionInstanceId`), execution driver, workspace, `revision`, and `clearEpoch`. `threads.switch.set` changes the target without restarting the Thread.
- `DefaultRouterPlugin` handles group/direct member selection and mentions; a `thread/route` hook registered with `{ prepend: true }` can decide before it (the first non-`undefined` decision wins), and an in-tree host can replace the component.
- SQLite is the single store: `<xacpxHome>/xacpx.sqlite` (default `~/.xacpx/xacpx.sqlite`). The nine core tables are `workspaces`, `threads`, `profiles`, `members`, `turns`, `work_items`, `attempts`, `events`, and `receipts`. Channel chat bindings live in `channel_threads`; command idempotency in `channel_command_receipts`.
- Native ACP conversation history (messages, tool parts, model/effort state) remains in `<core home>/acp-sessions/`, one JSON record per session key. `~/.acpx/sessions` belongs to the retired `acpx` CLI and is never read.

`/thread new` creates a Thread; `/thread use` binds the current chat; `/thread fork` copies history through a run boundary. `/session` is an alias for `/thread`.

### RPC Surface

- The contract is schema-first in [`packages/relay-protocol/src/rpc/`](packages/relay-protocol/src/rpc/): 44 typed core RPCs named `threads.*`, `turns.*`, `interactions.*`, `runtime.*`, `remote.*`, `workspaces.*`, `participants.*`, `policies.*`, `files.*`, `terminal.*`, `desktop.*`, `plugins.*`, and `settings.*`.
- Plugins add their own `plugin.<id>.<method>` RPCs through `ctx.rpc.register(defineRpc(...), handler)`.
- Transports: `POST /api/rpc` on channel-web, `POST /api/instances/:id/rpc` on Relay Hub, and `WS /ws/rpc` for realtime events (`thread.event`, `interaction.updated`, `runtime.status`, `terminal.output`, `plugin.changed`).
- Request/response envelopes are `{ ok: true, data }` or `{ ok: false, error, code }`. The retired 158-message control protocol is not part of the product surface.

### Web Workbench

[`packages/web/`](packages/web) is the single production UI. The entry route renders `views/WorkbenchView.vue`, which mounts `thread/WorkbenchShell.vue`. `thread/store.ts` holds per-thread panes and timelines, `thread/transport.ts` owns the one RPC socket, and `thread/PluginsPanel.vue` provides visual enable/disable plus configuration for kernel plugins. Legacy dashboard stores and views were deleted in Wave 4B.

### Config & State

- Config (`~/.xacpx/config.json`) — transport policy, agents, workspaces, channels, remote execution. Written via `ConfigStore`.
- Runtime database (`~/.xacpx/xacpx.sqlite`) — Threads, Turns, WorkItems, Attempts, events, receipts, workspace registry, profiles, members, channel bindings.
- Native session history (`~/.xacpx/acp-sessions/`) and runtime queue journals (`~/.xacpx/runtime/runtime-queue/`).
- `~/.xacpx/state.json` is no longer the app state store. It survives only as a path recorded by daemon/consumer-lock metadata and legacy adapter tooling.

`transport.type` is the historical `"acpx-bridge"` config key and remains accepted for compatibility. `transport.command`, `transport.engine`, and `transport.queueOwnerTtlSeconds` no longer exist.

### Runtime Lifecycle

- Runtime sessions stay warm per logical key and cool on the engine's own idle policy, unless a durable queue has pending work.
- A rejected or unsupported permission tuple fails closed: the runtime refuses to start a session and reports `RUNTIME_ENGINE_UNSUPPORTED` rather than degrading into another execution lane.
- Orphan sweeps stay handle-bound (`src/transport/orphan-registry.ts`, `src/transport/windows-orphan-reaper.ts`) and only the daemon that owns the runtime may sweep.

### Managed ACP Adapters

- `src/adapters/` owns xacpx's exact Codex/Claude adapter defaults, the `xacpx adapter` CLI, adapter-only npm registry policy, and the ACP initialize probe used before saving a local version override.
- Runtime resolution keeps an explicit `agents.<name>.command` highest priority; otherwise Codex/Claude use the configured or release-default exact npx pin through `transport.adapterRegistry`, which defaults to the public npm registry rather than the machine npm default.

## Boundaries (where changes go)

- Kernel composition, services, ports, and third-party plugin hosting live in `src/kernel/`.
- Thread persistence, transitions, routing, scheduler, and RPC handlers live in `src/threads/`.
- Command semantics live in `src/kernel/commands-plugin.ts`; channel plugins must not re-implement slash commands.
- Anything that touches agent execution goes through `src/bridge/engine/`; new ACP behaviour belongs in `src/acp/`.
- Core channel seams and shared platform-neutral helpers live in `src/channels/` and `src/channels/kit/`. Concrete channels are plugin packages under `packages/channel-*`.
- Daemon lifecycle lives in `src/daemon/` and must remain compatible with `xacpx start/status/stop`.
- RPC schemas and DTOs live in `packages/relay-protocol/`; the Web workbench consumes them through `packages/web/src/thread/`.
- Windows process ownership and fail-closed orphan cleanup live in `src/transport/orphan-registry.ts` and `src/transport/windows-orphan-reaper.ts`; automatic kill paths must stay handle-bound.

## Docs to rely on (don't reverse-engineer from code first)

- Terminal CLI reference: [`docs/cli-reference.md`](docs/cli-reference.md)
- Configuration schema and defaults: [`docs/config-reference.md`](docs/config-reference.md)
- Feature verification stack (isolated daemon + hub + dashboard): [`docs/verification-stack.md`](docs/verification-stack.md)
- Chat command surface: [`docs/commands.md`](docs/commands.md)
- User-facing FAQ: [`docs/faq.md`](docs/faq.md)
- Daemon subsystem: [`docs/daemon-module.md`](docs/daemon-module.md)
- Commands block: [`docs/commands-module.md`](docs/commands-module.md)
- Thread runtime: [`docs/conversation-runtime.md`](docs/conversation-runtime.md)
- RPC surface: [`docs/control-module.md`](docs/control-module.md)
- Durable queue: [`docs/runtime-queue.md`](docs/runtime-queue.md)
- Plugin development (channels + kernel blocks): [`docs/plugin-development.md`](docs/plugin-development.md)
- Custom Web Shell, browser SDK, Web Components, and Relay account isolation: [`docs/custom-web-shell.md`](docs/custom-web-shell.md)
- Relay Hub deployment: [`docs/relay-deployment.md`](docs/relay-deployment.md)
- Relay Hub module: [`docs/relay-module.md`](docs/relay-module.md)
- Relay release runbook: [`docs/relay-release.md`](docs/relay-release.md)
- Relay Web workbench: [`docs/relay-web-module.md`](docs/relay-web-module.md)
- Monorepo release automation (`scripts/release.mjs`: plan / apply / check / publish, version policy, derived-metadata table): [`docs/release-automation.md`](docs/release-automation.md)
- Discord channel plugin design: [`docs/superpowers/specs/2026-08-28-discord-channel-plugin-design-from-hy4.md`](docs/superpowers/specs/2026-08-28-discord-channel-plugin-design-from-hy4.md)
- Code Wiki (architecture map): [`docs/code-wiki.md`](docs/code-wiki.md)
- Runtime permission: [`docs/runtime-permission.md`](docs/runtime-permission.md)
- Runtime MCP: [`docs/runtime-mcp.md`](docs/runtime-mcp.md)
- Instance desktop over RFB/VNC: [`docs/desktop-rfb-setup.md`](docs/desktop-rfb-setup.md)
- `xacpx doctor`: [`docs/doctor-command.md`](docs/doctor-command.md)

## Gotchas

- **Version numbers and their derived metadata are generated, never hand-edited.** One release writes the same version into ~14 files (manifests, each compatible plugin's `peerDependencies.xacpx` and `minXacpxVersion`, the `@ganglion/xacpx-relay-protocol` ranges, the rmux-bridge platform versions, version literals baked into `tests/unit/packages/**`, and both lockfiles). A miss is green locally and fails only at tag-push time, when tags already exist and some packages may already be published. Use `node ./scripts/release.mjs apply` then `publish`; confirm with `check`. See [`docs/release-automation.md`](docs/release-automation.md).
- **`node-pty` is a native module** — requires C++ build tools. If `bun install` fails on node-pty, the environment lacks a compiler toolchain.
- **`CLAUDE.md` is a symlink to `AGENTS.md`** — only edit `AGENTS.md`, never `CLAUDE.md` directly.
- **Smoke tests need real infrastructure** — `tests/smoke/` requires real agent credentials and a configured channel (for example a paired WeChat plugin). Never run them in CI or automated checks without setup.
- **Runtime logs**: `~/.xacpx/runtime/app.log` (unified app logger); perf logs: `~/.xacpx/runtime/perf.log`. No separate `/tmp/openclaw` logger.

## Package Manager

Uses **Bun** for development scripts and builds. Dependencies are in `package.json`. The lockfile is `bun.lock`.

## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the canonical triage label vocabulary. See `docs/agents/triage-labels.md`.

### Domain docs

Use the single-context domain documentation layout. See `docs/agents/domain.md`.

### Release skill

`.qoder/`, `.claude/` and `.agents/` are gitignored, so a skill kept in any of
them drifts from the others the moment one is edited. The release skill lives at
[`docs/agents/skills/xacpx-release.md`](docs/agents/skills/xacpx-release.md), and
each loader path is a symlink to it — edit that file, never a `SKILL.md` under a
dot directory.

## Maintaining AGENTS.md

- Only write long-term stable constraints and navigation; volatile implementation details go to `docs/` or Code Wiki.
- Prefer "entry file / module directory / doc link" over specific function line numbers or internal flow details.
- Links must use repo-relative paths, never machine-specific absolute paths.
- When adding/refactoring a subsystem: first update the corresponding `docs/*.md`, then add a navigation entry here.
- Keep this file short; details exceeding one screen should migrate to `docs/` or `docs/code-wiki.md`.

## Docs gates (CI-enforced)

`docs/*.md` is the source of truth; `packages/docs/` is an editorially independent VitePress site, and `docs/zh/` holds translations. Two pure-Node gates run in CI (`docs` job of `test.yml`, plus `docs.yml` before deploy):

- `node ./scripts/sync-docs-site.mjs check` — fails when a mapped source (`packages/docs/sync-manifest.json`) changed since its site page was last reconciled. After updating a site page run `node ./scripts/sync-docs-site.mjs reconcile` (or `npm run docs:reconcile`); `--source <glob>` / `--all` scope it. New `docs/<name>.md` pages must be registered in the manifest.
- `node ./scripts/check-doc-i18n.mjs` — fails on a missing zh translation (unless listed in `ZH_EXEMPT` inside the script), and on `weacpx` brand usage outside legacy/compat context. Stale translations warn only; `--strict` fails.

Editing a mapped docs page without touching the site is a CI failure by design: either port the change or reconcile with a no-impact note in the commit/PR.
