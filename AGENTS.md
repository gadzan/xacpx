# AGENTS.md

This file provides guidance to the AI agent when working with code in this repository.

## Build & Test Commands

```bash
bun run build          # Build CLI to ./dist (outputs cli.js and bridge/bridge-main.js)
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
bun run dry-run --chat-key wx:test -- "/session new demo --agent codex --ws backend" "/status"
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

Iterate with `bun run build:channel-web && node ./dist/cli.js restart`, and go back to the published package with `node ./scripts/dev-channel-web.mjs --unlink`. Check `curl http://127.0.0.1:7138/api/instances` to confirm which build is loaded — the local instance reports `conversations.timeline.v1` only when the running code has the timeline probe, and without it the dashboard hides every conversation.

See [`docs/local-web-plugin-dev.md`](docs/local-web-plugin-dev.md). Linking a plugin makes Node resolve `xacpx/plugin-api` from this checkout, so the script writes a shim into both trees; a missing shim makes every plugin fail to load and the daemon refuse to start.

_*Monorepo builds (packages/* are Bun workspaces):_*

```bash
bun run build:packages       # Build root + all channel/relay packages
bun run build:web            # Build the dashboard package (@ganglion/xacpx-web)
bun run build:relay          # Build relay hub (depends on the dashboard and control-bridge packages)
bun run build:channel-relay  # Build relay channel plugin
```

## Architecture Overview

### Core Purpose

xacpx is an open-source, local-first AI coding workbench for multiple agents and multiple machines. The local Web workbench drives ACP agent sessions (Codex, Claude Code, and other ACP drivers) directly through xacpx's own native ACP runtime; optional channel plugins such as WeChat, Feishu, Yuanbao, Discord and Relay connect the same sessions from elsewhere.

### Execution Model (one engine, one transport)

There is exactly one way a turn runs:

- **`BridgeTransport`** (`src/transport/bridge/`) is the only `SessionTransport`. It speaks a strict NDJSON request/response protocol to a bridge subprocess.
- **`src/bridge/bridge-main.ts`** hosts **`RuntimeEngine`** (`src/bridge/engine/runtime-engine.ts`) and serves it through `BridgeServer`.
- **`RuntimeEngine`** spawns a per-session **runtime worker** child process, which drives one ACP agent over **`src/acp/`** — xacpx's own ACP base built directly on `@agentclientprotocol/sdk`. Nothing shells out to a third-party CLI.
- Sessions, bots, orchestration workers and chat commands all take this path; there is no second lane and no fallback.

`SessionTransport` exposes: `ensureSession`, `prompt`, `setMode`, `cancel`, `hasSession`, plus the lifecycle operations `releaseLogicalSession` / `deleteSession` / `removeSession`.

### Session Model

There are two session concepts:

1. **Logical session** (managed by `SessionService`) - tracks alias, agent, workspace, and chat context per user.
2. **Transport session** - the named session the runtime worker drives; its ACP conversation (messages, tool parts, model/effort) is persisted in the native session store.

`/session new` creates both. `/session attach` only creates the logical session and binds to an existing transport session. **Most bugs are mismatches between these two.**

### Config & State

- Config (`~/.xacpx/config.json`) - transport, agents, workspaces. Written via `ConfigStore`.
- State (`~/.xacpx/state.json`) - sessions, chat contexts. Written via `StateStore`.
- Native session history - `<core home>/acp-sessions/` (`src/acp/acp-session-store.ts`, `<core home>` defaults to `~/.xacpx`), one JSON record per session key. `~/.acpx/sessions` belongs to the retired `acpx` CLI and is never read.

`transport.type` is `"acpx-bridge"` only; a config file still holding the removed `"acpx-cli"` value is migrated on load rather than rejected. `transport.command`, `transport.engine` and `transport.queueOwnerTtlSeconds` no longer exist.

### Runtime Lifecycle

- Warm workers are kept per logical session; idle expiry is the runtime's own policy, not a third-party TTL setting.
- Durable queue journals live under `~/.xacpx/runtime/runtime-queue/<logicalSessionId>.json` (see [`docs/runtime-queue.md`](docs/runtime-queue.md)).
- A rejected or unsupported permission tuple fails closed: startup and session creation refuse rather than degrading into another execution lane.
- Orphan sweeps stay handle-bound (`src/transport/orphan-registry.ts`, `src/transport/windows-orphan-reaper.ts`) and only the daemon that owns the runtime may sweep.

### Managed ACP Adapters

- `src/adapters/` owns xacpx's exact Codex/Claude adapter defaults, the `xacpx adapter` CLI, adapter-only npm registry policy, and the ACP initialize probe used before saving a local version override.
- Runtime resolution keeps an explicit `agents.<name>.command` highest priority; otherwise Codex/Claude use the configured or release-default exact npx pin through `transport.adapterRegistry`, which defaults to the public npm registry rather than the machine npm default.

## Boundaries (where changes go)

- Core channel infrastructure stays inside `src/channels/` — generic channel/plugin seams only. Every concrete channel, including WeChat, is a plugin package under `packages/channel-*` or an external npm plugin.
- Command semantics live in `src/commands/` (parse + handlers + router).
- Anything that touches the runtime engine goes through `src/transport/bridge/` and `src/bridge/engine/`; new ACP behaviour belongs in `src/acp/`.
- Daemon lifecycle lives in `src/daemon/` and should remain compatible with `xacpx start/status/stop`.
- Windows process ownership and fail-closed orphan cleanup live in `src/transport/orphan-registry.ts` and `src/transport/windows-orphan-reaper.ts`; automatic kill paths must stay handle-bound.

## Docs to rely on (don't reverse-engineer from code first)

- Terminal CLI reference: [`docs/cli-reference.md`](docs/cli-reference.md)
- Configuration schema and defaults: [`docs/config-reference.md`](docs/config-reference.md)
- Feature verification stack (isolated daemon + hub + dashboard): [`docs/verification-stack.md`](docs/verification-stack.md)
- WeChat command surface: [`docs/commands.md`](docs/commands.md)
- User-facing FAQ: [`docs/faq.md`](docs/faq.md)
- Daemon subsystem: [`docs/daemon-module.md`](docs/daemon-module.md)
- Commands module: [`docs/commands-module.md`](docs/commands-module.md)
- MCP integration: [`docs/external-mcp.md`](docs/external-mcp.md)
- Agent Messaging proposal: [`docs/superpowers/specs/2026-08-11-agent-messaging-design.md`](docs/superpowers/specs/2026-08-11-agent-messaging-design.md)
- `xacpx doctor`: [`docs/doctor-command.md`](docs/doctor-command.md)
- Control API: [`docs/control-module.md`](docs/control-module.md)
- Relay Hub deployment: [`docs/relay-deployment.md`](docs/relay-deployment.md)
- Relay Hub module: [`docs/relay-module.md`](docs/relay-module.md)
- Relay release runbook: [`docs/relay-release.md`](docs/relay-release.md)
- Monorepo release automation (`scripts/release.mjs`: plan / apply / check / publish, version policy, derived-metadata table): [`docs/release-automation.md`](docs/release-automation.md)
- Relay Web dashboard: [`docs/relay-web-module.md`](docs/relay-web-module.md)
- Relay Hub RMUX terminal (process-owned): [`docs/superpowers/specs/2026-08-12-relay-web-rmux-process-owned-design.md`](docs/superpowers/specs/2026-08-12-relay-web-rmux-process-owned-design.md)
- Relay RMUX terminal design (original lease-adopt): [`docs/superpowers/specs/2026-08-10-relay-web-rmux-terminal-design.md`](docs/superpowers/specs/2026-08-10-relay-web-rmux-terminal-design.md)
- Discord channel plugin design (multi-account gateway, preview stream, table rendering): [`docs/superpowers/specs/2026-08-28-discord-channel-plugin-design-from-hy4.md`](docs/superpowers/specs/2026-08-28-discord-channel-plugin-design-from-hy4.md)
- Code Wiki (architecture map): [`docs/code-wiki.md`](docs/code-wiki.md)
- Runtime durable queue: [`docs/runtime-queue.md`](docs/runtime-queue.md)
- Runtime permission: [`docs/runtime-permission.md`](docs/runtime-permission.md)
- Runtime MCP: [`docs/runtime-mcp.md`](docs/runtime-mcp.md)
- Instance desktop over RFB/VNC (setup, per-platform VNC servers, open-time errors): [`docs/desktop-rfb-setup.md`](docs/desktop-rfb-setup.md)
- Conversation persistence + lifecycle: [`docs/conversation-runtime.md`](docs/conversation-runtime.md) (Direct, Group routing/handoff, and external channel bindings)
- Automatic collaboration policy: [docs/conversation-runtime.md#bundled-adaptive-collaboration](docs/conversation-runtime.md#bundled-adaptive-collaboration)
- Managed Conversation worktrees/integration: [`docs/conversation-runtime.md#managed-worktrees-and-explicit-integration-phase-10c`](docs/conversation-runtime.md#managed-worktrees-and-explicit-integration-phase-10c)
- External Conversation channel binding/admission seam: [`docs/conversation-runtime.md#external-channel-bindings-pr10`](docs/conversation-runtime.md#external-channel-bindings-pr10)
- Control / Relay Bot + Conversation public API: [`docs/control-module.md`](docs/control-module.md), [`docs/relay-module.md`](docs/relay-module.md)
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
