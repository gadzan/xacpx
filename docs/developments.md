# Contributor Development Guide

> For anyone who wants to fix bugs, add features, write channel plugins, or read the code to understand the architecture.
> User-facing usage docs: [README.md](../README.md).

---

## Table of Contents

- [Project Snapshot](#project-snapshot)
- [5-Minute Environment Setup](#5-minute-environment-setup)
- [Repository Structure](#repository-structure)
- [Build Pipeline](#build-pipeline)
- [Three Modes for Running Locally](#three-modes-for-running-locally)
- [Testing](#testing)
- [Architecture Map](#architecture-map)
- [Subsystem Cheat Sheet](#subsystem-cheat-sheet)
- [SDK / Agent / Plugin Resolution Order](#sdk--agent--plugin-resolution-order)
- [Config and Runtime Files](#config-and-runtime-files)
- [Code Style and Conventions](#code-style-and-conventions)
- [Finding the Entry Point by Scenario](#finding-the-entry-point-by-scenario)
- [Plan / Spec Writing Workflow](#plan--spec-writing-workflow)
- [Commits, PRs, and Releases](#commits-prs-and-releases)
- [Further Reading](#further-reading)

---

## Project Snapshot

`xacpx` is a bridging system of **"message channel ↔ command router ↔ ACP agent session driver"**:

- **Channels**: `weixin` is built in; `feishu` / `yuanbao` / `discord` / `relay` are distributed as first-party plugin packages; any npm package conforming to the `WeacpxPlugin` contract can be added.
- **Command routing**: parses slash commands such as `/ss`, `/agent`, `/group` received from WeChat/Feishu/Yuanbao/Discord/CLI; plain text is fed to the current session as a prompt.
- **Transport**: unifies session operations (`ensure`/`prompt`/`cancel`/`setMode`/…) into the `SessionTransport` interface. There is one implementation — `BridgeTransport` (`src/transport/bridge/`) talking NDJSON to a bridge subprocess that hosts the native ACP `RuntimeEngine` (`src/bridge/engine/`), which drives the agent through xacpx's own ACP base (`src/acp/`, built on `@agentclientprotocol/sdk`). Shared plumbing (streaming prompt, segment aggregation, tool-event shaping, native session history, model restore) lives in `src/transport/`.
- **Orchestration** (optional): under a coordinator session, delegates multiple workers, tracking progress, questions, human confirmation, and grouped aggregation. Can be exposed to an external MCP host via `xacpx mcp-stdio`.
- **Daemon**: `xacpx start` / `status` / `stop`, with PID + status + log landing in `~/.xacpx/runtime/`.
- **Monorepo**: `packages/` (channel plugins, the relay stack, and the docs site) ships from this repo as Bun workspaces alongside the main package; `platform-packages/` and `weacpx-compat/` live outside the workspaces.

---

## 5-Minute Environment Setup

### Required Environment

- **Node.js ≥ 22.13** or **Bun** (Bun is used for dev scripts and builds; the runtime can also use Node)
- A usable WeChat / Feishu / Yuanbao account (depending on which channel you're testing; can be skipped if you're only reading code)
- The agent CLI you want to connect (codex / claude / gemini …) available locally, or reachable through the pinned npx adapter

### Clone and Dependencies

```bash
git clone https://github.com/gadzan/xacpx
cd xacpx
bun install            # Installs deps for both the root package and packages/* (workspaces)
```

### First Build

```bash
bun run build              # Main package: dist/cli.js + dist/bridge/bridge-main.js + dist/plugin-api.{js,d.ts}
bun run build:packages     # Main package + all packages/* (required before publishing)
```

### First Run

```bash
bun run dev                # Equivalent to bun run ./src/cli.ts run, runs the daemon in the foreground
```

Or just run a dry-run (without connecting to an IM):

```bash
bun run dry-run --chat-key wx:test -- "/ss new demo --agent codex --ws backend" "/status"
```

### First Test

```bash
npm test                   # tsc --noEmit + tests/unit/**/*.test.ts
```

Once this step passes, you're welcome to start working on the code.

---

## Repository Structure

### Top Level

```
xacpx/
├── src/                # Main package source
├── packages/           # Bun workspaces: first-party plugins + relay stack + docs site
│   ├── channel-feishu/
│   ├── channel-yuanbao/
│   ├── channel-discord/
│   ├── channel-relay/  # relay hub connector plugin
│   ├── relay/          # relay hub (bin: xacpx-relay; depends on @ganglion/xacpx-web)
│   ├── relay-protocol/ # wire protocol + DTOs (zero deps)
│   ├── web/            # dashboard (@ganglion/xacpx-web; no runtime deps)
│   └── docs/           # VitePress documentation site
├── platform-packages/  # @ganglion/xacpx-rmux-bridge-* (NOT in root workspaces)
├── weacpx-compat/      # deprecated shim package (forwards weacpx/plugin-api)
├── tests/
│   ├── unit/           # Default unit tests
│   ├── smoke/          # Require real agent credentials / real accounts
│   ├── compat/         # Behaviour-compat smokes that need live infrastructure
│   ├── integration/    # cross-module tests
│   ├── helpers/        # Shared fixtures / mocks
│   └── fixtures/       # Static data
├── docs/               # User docs + this guide + design docs
│   ├── agents/         # issue tracker / triage labels / domain / skills
│   ├── design/         # Active design docs
│   ├── research/       # Benchmarks and research notes
│   ├── superpowers/    # plans/ + specs/, workflow detailed below
│   └── zh/             # Chinese translations of docs/*.md
├── scripts/            # Test runner, release automation, pre-publish checks
├── package.json        # Also the npm workspaces root
├── bun.lock
├── tsconfig.json
├── tsconfig.plugin-api.json
├── AGENTS.md           # Project conventions (CLAUDE.md is a symlink to it)
└── README.md
```

### `src/` Subdirectories

One sentence per directory to make its responsibility clear; deeper content is in the corresponding module docs.

| Directory | Responsibility | Entry / Key Files |
| --- | --- | --- |
| `src/cli.ts` | Top-level CLI entry, `xacpx <command>` dispatch | `runCli()` |
| `src/main.ts` | `buildApp()` assembles the runtime; `resolveRuntimePaths()` resolves paths | `buildApp` |
| `src/run-console.ts` | Startup sequence: build runtime → required core ownership lock → reconcile/reap → daemon ready → channel/scheduler start | `runConsole()` |
| `src/console-agent.ts` | Bridges inbound messages to the router | `ConsoleAgent` |
| `src/channels/` | Channel registry; built-in weixin; exposes `MessageChannelRuntime` to plugins | `channels/types.ts`, `channels/plugin.ts` |
| `src/commands/` | Command parsing + handlers + router | `command-router.ts`, `parse-command.ts` |
| `src/sessions/` | Logical sessions (state.json persistence) + AsyncMutex serialization | `session-service.ts` |
| `src/transport/` | one transport (`BridgeTransport`) + shared agent-facing plumbing (prompting, media, tool events, native history) | `transport/types.ts`, `bridge/`, `streaming-prompt.ts`, `native-session-history.ts` |
| `src/acp/` | native ACP base: process/JSON-RPC client, runtime contract, session store, agent launch table | `native-acp-runtime.ts`, `acp-client.ts`, `acp-session-store.ts`, `agent-registry.ts` |
| `src/bridge/` | bridge subprocess entry, JSONL protocol, and the single native ACP engine | `bridge-main.ts`, `bridge-server.ts`, `engine/runtime-engine.ts` |
| `src/orchestration/` | Multi-agent orchestration service + IPC server/client + state machine | `orchestration-service.ts`, `orchestration-server.ts` |
| `src/mcp/` | `xacpx mcp-stdio` implementation, exposing orchestration as an MCP server | `xacpx-mcp-server.ts`, `xacpx-mcp-tools.ts` |
| `src/daemon/` | daemon controller, status/PID files, runtime metadata | `daemon-controller.ts`, `daemon-runtime.ts` |
| `src/plugins/` | plugin loading, CLI, doctor, package manager abstraction, signature verification | `plugin-loader.ts`, `plugin-cli.ts`, `plugin-doctor.ts` |
| `src/plugin-api.ts` | **Public** plugin API type re-exports (build artifact `dist/plugin-api.d.ts`) | — |
| `src/state/` | `state.json` persistence + `DebouncedStateStore` (50ms write coalescing) | `state-store.ts`, `debounced-state-store.ts` |
| `src/config/` | `config.json` load/write/default template | `config-store.ts`, `load-config.ts` |
| `src/recovery/` | Auto-recovery when an optional dependency is missing (`auto-install-optional-dep.ts`) | — |
| `src/process/` | Cross-platform subprocess wrapper | — |
| `src/logging/` | bounded `app.log`, filtered by level | `app-logger.ts` |
| `src/formatting/` | Outbound text/task rendering | — |
| `src/util/` | General utilities like `writePrivateFileAtomic` + `proper-lockfile` | `private-file.ts` |
| `src/weixin/` | Built-in weixin channel + media pipeline + consumer lock | `monitor/`, `messaging/` |
| `src/weixin-sdk.ts` | WeChat SDK loader; dynamically imports the in-repo `src/weixin/` implementation (no env override) | `loadWeixinSdk()` |
| `src/dry-run.ts` | Entry for running the router without connecting to an IM | `bun run dry-run` |
| `src/login.ts` | WeChat QR code login flow | `xacpx login` |
| `src/doctor/` | `xacpx doctor` diagnostic suite | — |

### `packages/` Subpackages

Each plugin package has a consistent structure:

```
packages/channel-<name>/
├── src/
│   ├── index.ts          # Default-exports WeacpxPlugin
│   ├── channel.ts        # implements MessageChannelRuntime
│   ├── <name>-provider.ts# implements ChannelCliProvider
│   └── ...
├── dist/                  # bun build artifacts + .d.ts emitted by tsc
├── package.json           # peerDependencies.xacpx (optional)
├── tsconfig.json          # Inherits the root tsconfig, emitDeclarationOnly
└── README.md
```

To write a new channel plugin, see [docs/plugin-development.md](./plugin-development.md).

---

## Build Pipeline

Key scripts in `package.json`:

| Script | Purpose |
| --- | --- |
| `bun run build` | Main package: `bun build` produces `dist/cli.js`, `dist/bridge/bridge-main.js`, `dist/bridge/engine/runtime/runtime-worker-main.js`, the adapter shims and guards (`dist/adapters/hermes-acp-shim.js`, `antigravity-acp-shim.js`, `acp-output-guard-main.js`, `acp-read-only-guard-main.js`), `dist/conversations/default-router-main.js` and `dist/plugin-api.js`; `tsc -p tsconfig.plugin-api.json` then produces `dist/plugin-api.d.ts`. `--root ./src` is required: without it `bun build` infers a common root from the entrypoint set, so adding an entrypoint re-nests every output under `dist/src/` and breaks `bin`, `scripts/verify-publish.mjs`, the worker path in `src/sessions/session-service.ts`, and the Windows packaged-CLI smoke, all of which name `dist/…` literally |
| `bun run build:plugin-api` | Refresh `dist/plugin-api.d.ts` on its own (used when writing new public types) |
| `bun run build:channel-feishu` | Main package + feishu plugin |
| `bun run build:channel-yuanbao` | Main package + yuanbao plugin |
| `bun run build:channel-discord` | Main package + discord plugin |
| `bun run build:relay-protocol` | Wire protocol package (also a dependency of `build:plugin-api`) |
| `bun run build:web` | Dashboard package (`@ganglion/xacpx-web`); static assets only |
| `bun run build:control-bridge` | Shared control bridge (`@ganglion/xacpx-control-bridge`); builds the plugin API types first |
| `bun run build:relay` | Relay hub; builds the dashboard and the control bridge first |
| `bun run build:channel-relay` | Main package + relay connector plugin |
| `bun run build:channel-web` | Local web channel (`@ganglion/xacpx-channel-web`); builds the dashboard and control bridge first |
| `bun run build:packages` | Main package + all of the above packages |
| `bun run verify:publish` | `build:packages` + `scripts/verify-publish.mjs` (must run before publishing) |
| `bun run dev` | Run main package source in the foreground (no build needed first) |
| `bun run dry-run -- ...` | dry-run entry |
| `bun run login` | WeChat login |

Key points:

- `bun build --target node --external node-pty`: `node-pty` is not bundled; it is resolved from `node_modules` at runtime. `packages/*` likewise use `--external xacpx`.
- The main package only exports `xacpx/plugin-api` publicly; other paths (`xacpx/dist/*`, `xacpx/src/*`) are **not stable APIs** — don't depend on them externally.
- Plugin packages emit `.d.ts` separately via `tsc -p packages/<name>/tsconfig.json`, because bun build currently does not emit `.d.ts`.
- `packages/web` publishes as `@ganglion/xacpx-web` with no runtime dependencies. `bun run build:relay` no longer copies its `dist/` into the hub; the hub resolves the dashboard from that package. `verify:publish` fails if the web tarball is missing `dist/index.html` or if the hub no longer depends on `@ganglion/xacpx-web`.
- `platform-packages/*` (the `@ganglion/xacpx-rmux-bridge-*` platform binaries) are outside the root workspaces and are packed by `scripts/pack-rmux-bridge-platform.mjs`, not by `build:packages`.
- The root `bun.lock` records those platform packages as *declarations* only, with no resolved entry, so `bun install` never fetches one. A local checkout therefore serves with `terminal: false` behind a single log line. `node ./scripts/ensure-rmux-platform.mjs` installs the one for this OS/arch (it removes an incomplete copy first, since bun will not repair missing files); `scripts/dev-channel-web.mjs` runs it before linking, and `--check` fails instead of installing.

---

## Three Modes for Running Locally

### 1. `bun run dev` — Foreground Main Package

The most common. Runs `src/cli.ts run` directly, hot edits, no dist build.

```bash
bun run dev                # Run in the foreground, Ctrl-C to exit
bun run login              # Complete the WeChat QR scan separately (or in another shell)
```

Good for: debugging the router, channel, orchestration, transport.

### 2. `dist/cli.js` — Simulating the Installed-User State

```bash
bun run build
node ./dist/cli.js start
node ./dist/cli.js status
node ./dist/cli.js stop
```

Good for: reproducing the "what users get after installing" state; testing the `bin/xacpx` entry; verifying `node-pty` resolution after bundling, etc.

### 3. `bun run dry-run` — Without Connecting to an IM

```bash
bun run dry-run --chat-key wx:test -- \
  "/agent add codex" \
  "/ws new backend -d /absolute/path/to/backend" \
  "/ss new demo -a codex --ws backend" \
  "/status"
```

Reuses the same `buildApp` + router + transport, replacing IM inbound with command-line arguments and printing outbound to the terminal. Good for reproducing command-parsing and session-lifecycle bugs; complex timing that unit tests can't reproduce can also be manually exercised here.

`--chat-key` can be any value; we recommend `wx:test` / `feishu:test` / `yuanbao:test` to simulate routing for different channels.

---

## Testing

Full description: [docs/testing.md](./testing.md). In brief:

| Directory | How to Run | When to Use |
| --- | --- | --- |
| `tests/unit/` | `npm test` / `npm run test:unit` | Default; mirrors the `src/` structure; CI runs this set |
| `tests/smoke/` | `npm run test:smoke` | Real agent credentials / real IM protocol; run manually locally, not in CI |
| `tests/integration/` | (not yet enabled) | Cross-module, cross-process collaboration tests, to be expanded in the future |
| `tests/helpers/`, `tests/fixtures/` | — | Shared by tests |

Test runner: `scripts/run-tests.mjs` → `scripts/run-tests-lib.mjs::buildTestPlan`. It first runs `tsc --noEmit`, then starts a separate `bun test` for each `*.test.ts`. To change runner behavior, only touch these two files.

Conventions:

- Any test that writes to disk uses `mkdtemp` for isolation and `rm -rf` to self-clean.
- For time-related assertions, **do not** use `Bun.sleep(20)` as a synchronization barrier. Either explicitly `await someExpectedPromise`, or poll until the condition is satisfied. The reason is in the pitfalls we've hit historically.
- For test cases involving `state.json` disk writes, remember to pass `stateSaveDebounceMs: 0` when calling buildApp (the wrapper is already at the top of `tests/unit/main.test.ts`).

---

## Architecture Map

Full map: [docs/code-wiki.md](./code-wiki.md). Here we only draw a single overall flow diagram, to help build a mental model first.

```
            +------------------------------------------------------+
            | User sends a message on an IM platform / CLI input   |
            +------------------------------------------------------+
                              |
                              v
   +-----------------------------------------------------+
   | MessageChannelRuntime (weixin / feishu / yuanbao …) |
   |   - chatKey construction                            |
   |   - inbound dedup, media persistence                |
   |   - outbound quota (OutboundQuota)                  |
   +-----------------------------------------------------+
                              |  agent.handle(chatKey, text)
                              v
                    +---------------------+
                    | ConsoleAgent        |
                    +---------------------+
                              |
                              v
                    +---------------------+
                    | CommandRouter       |  ← src/commands/
                    +---------------------+
                       |              |
        slash command  |              | plain text
                       v              v
              +------------+    +-------------+
              | handlers/  |    | SessionService → transport.prompt
              +------------+    +-------------+
                                       |
                                       v
              +-----------------------------------+
              | SessionTransport (BridgeTransport) |
              +-----------------------------------+
                                       |
                                       v
                     bridge subprocess → RuntimeEngine → src/acp/
```

Side paths:

- **Orchestration** exposes multi-agent orchestration capability externally via `OrchestrationServer` (Unix socket / Named Pipe). `xacpx mcp-stdio` is its MCP-over-stdio client wrapper.
- **Daemon** wraps `runConsole` + IPC server + heartbeat into a background process; the foreground `xacpx run` skips the daemon wrapping.
- **State persistence** goes through `DebouncedStateStore` → `StateStore` → `writePrivateFileAtomic` (`proper-lockfile` for cross-process mutual exclusion + `write-file-atomic` for atomic rename + a Windows EBUSY fallback).

---

## Subsystem Cheat Sheet

| Subsystem | Entry | Doc |
| --- | --- | --- |
| Command parsing and routing | `src/commands/` | [commands-module.md](./commands-module.md), [commands.md](./commands.md) |
| Daemon CLI | `src/daemon/`, `src/cli.ts` | [daemon-module.md](./daemon-module.md) |
| Bridge protocol + engine | `src/bridge/`, `src/transport/bridge/`, `src/acp/` | [code-wiki.md](./code-wiki.md) (transport layer + native ACP runtime) |
| Orchestration | `src/orchestration/`, `src/mcp/` | [external-mcp.md](./external-mcp.md), [peer-delegation.md](./peer-delegation.md) |
| External MCP integration | `src/mcp/` | [external-mcp.md](./external-mcp.md) |
| Channel management | `src/channels/` | [channel-management.md](./channel-management.md) |
| Channel plugin SPI | `src/plugin-api.ts`, `src/plugins/` | [plugin-development.md](./plugin-development.md) |
| Config | `src/config/` | [config-reference.md](./config-reference.md), [config-command.md](./config-command.md) |
| Testing | `tests/`, `scripts/run-tests*` | [testing.md](./testing.md) |
| Releasing | `scripts/verify-publish.mjs` | [Releases section](#releases) |

---

## SDK / Agent / Plugin Resolution Order

### Agent launch

There is no external executor to resolve. `src/config/resolve-agent-command.ts` decides what to spawn for an agent:

1. `agents.<name>.command` or `agents.<name>.argv` (explicit override, fully user-managed)
2. The xacpx-managed Codex/Claude adapter pin (`npx -y --registry=<transport.adapterRegistry> <pkg>@<version>`, or a preinstalled local release under `~/.xacpx/adapters/`)
3. The agent launch table in `src/acp/agent-registry.ts` (structured argv per driver, plus the xacpx-local fallbacks `hermes`, `omp`, `reasonix`)

Version-sensitive contracts (e.g. the read-only enforcement proof) fail closed when the managed release is not the one this build ships.

### weixin SDK

`src/weixin-sdk.ts:loadWeixinSdk` dynamically imports the in-repo implementation under `src/weixin/` (re-exported through `src/weixin/index.ts`). There is no env-var override and no `weixin-agent-sdk` package resolution: the WeChat runtime is vendored in this repository.

### Plugin home

`src/plugins/plugin-home.ts:resolvePluginHome`:

1. `WEACPX_PLUGIN_HOME` environment variable
2. Default `~/.xacpx/plugins/` (a standalone `package.json`, isolated from the global / project `node_modules`)

Package manager auto-detection: if `bun --version` runs, use `bun add/remove`; otherwise fall back to `npm install/uninstall` (`src/plugins/package-manager.ts`). Plugin add/update pass `--registry=https://registry.npmjs.org` and `--@ganglion:registry=...` so optional `@ganglion/xacpx-rmux-bridge-*` packages are not resolved from a company mirror. Override with `XACPX_PLUGIN_REGISTRY`.

---

## Config and Runtime Files

By default everything is under `~/.xacpx/`:

| Path | Contents | Writer |
| --- | --- | --- |
| `~/.xacpx/config.json` | Static config: agents, workspaces, channels, plugins, transport, etc. | `ConfigStore`, CLI |
| `~/.xacpx/state.json` | sessions, chat_contexts, orchestration state | `DebouncedStateStore` (50ms coalescing) → `StateStore` |
| `~/.xacpx/runtime/daemon.pid` | Current daemon PID | `DaemonRuntime` |
| `~/.xacpx/runtime/status.json` | daemon heartbeat / start_at / log paths | Same as above |
| `~/.xacpx/runtime/app.log` | bounded application log (rotated) | `AppLogger` |
| `~/.xacpx/runtime/orchestration.sock` | Unix socket / `\\.\pipe\xacpx-orchestration-<hash>` | `OrchestrationServer` |
| `~/.xacpx/plugins/` | Plugin npm home (standalone `package.json` + `node_modules`) | `xacpx plugin add/update` |
| `~/.xacpx/bots/` | Dedicated default Bot workspace directories; registered in config, retained when a Bot is removed | Bot creation through Control API |

Field details: [docs/config-reference.md](./config-reference.md).

---

## Code Style and Conventions

The hard constraints are in `AGENTS.md` (`CLAUDE.md` is a symlink to it). Highlights:

- **First principles**: start from the raw requirement, don't copy templates; if the goal is unclear, stop and align first.
- **TypeScript strict mode**: `strict: true`; don't let `any` slide; types are documentation.
- **Don't write useless comments**: unless explaining *WHY* (implicit constraints, past incidents, deliberately avoided approaches). Delete comments that explain WHAT.
- **Don't add `try/catch` / fallbacks for scenarios that can't happen**: trust the types at internal boundaries; only validate at system boundaries (user input, external APIs).
- **Tests first**: a bug fix must include a failing test → fix → test turns green. Changing code without writing tests counts as unfinished.
- **Channels**: only `weixin` is built in; non-weixin channels **must** be plugin packages, and writing a product-specific channel runtime in `src/channels/` is categorically not accepted.
- **Avoid breaking changes**: `xacpx/plugin-api` is a public type; change it carefully, and bump `XACPX_PLUGIN_API_VERSION` when necessary.

---

## Finding the Entry Point by Scenario

Newcomers most often get stuck on "I want to add X, where do I start." This table covers the most common scenarios:

| What You Want to Do | Look Here / Change Here |
| --- | --- |
| Add a new slash command | Add a token in `src/commands/parse-command.ts`; add a handler in `src/commands/handlers/`; register in `src/commands/command-router.ts`; mirror tests to `tests/unit/commands/` |
| Change a command's reply format | The render functions in `src/formatting/`; the command calls the corresponding render in the router |
| Add a new channel (Feishu/Slack/Discord …) | **Don't** change `src/channels/`; see [docs/plugin-development.md](./plugin-development.md), start a new package under `packages/channel-<type>/` |
| Change how an agent is launched (argv, shim, timeout) | `src/acp/agent-registry.ts`, `src/config/resolve-agent-command.ts`, `src/adapters/` for shims, `src/transport/streaming-prompt.ts` / `native-model-restore.ts` for shared plumbing | [config-reference.md](./config-reference.md) |
| Add / change an orchestration capability | `src/orchestration/orchestration-service.ts` + `orchestration-ipc.ts` + `orchestration-server.ts`; tests in `tests/unit/orchestration/` |
| Change daemon start/stop behavior | `src/daemon/`; if you change status fields, also update `daemon-status.ts` and the docs |
| Change `xacpx doctor` | `src/doctor/index.ts` and the individual probes |
| Change the tools exposed by `xacpx mcp-stdio` | `src/mcp/xacpx-mcp-tools.ts` |
| Change the `state.json` schema | The parsing in `src/state/types.ts` + `state-store.ts`; consider migration |
| Add a recoverable runtime error | `src/recovery/`; wire it into the corresponding command in the router |
| Add / change a global public type | Re-export in `src/plugin-api.ts` + `bun run build:plugin-api` |
| Fix the test runner | `scripts/run-tests-lib.mjs` (`buildTestPlan`) |
| Add a pre-publish preflight | `scripts/verify-publish.mjs` |

---

## Plan / Spec Writing Workflow

`docs/superpowers/specs/` and `docs/superpowers/plans/` are a non-mandatory but **strongly recommended** workflow:

- **spec** (design doc): explains "what I want to solve / why I'm doing it this way / alternatives."
  Write one before working on complex code, named `YYYY-MM-DD-<topic>-design.md`.
- **plan** (implementation plan): breaks the spec into steps that an agent / yourself can execute one by one, named `YYYY-MM-DD-<topic>.md`.

These two are usually part of the same merge in historical PRs, which makes later archaeology easier.

---

## Commits, PRs, and Releases

### Commits

- Commit messages follow the conventional commits style (`fix:`, `feat:`, `docs:`, `chore:`, `test:`).
- One commit focuses on one thing; the smaller the diff, the easier to review.
- Try to keep test and code changes in the same commit.

### PRs

- Keep the PR title concise (< 70 chars), and in the description write:
  - Why the change (link the issue / spec)
  - How it changes
  - How it's verified (manual / automated tests)
- For changes that affect daemon behavior (channel, transport, orchestration, state), it's recommended to attach a dry-run script as evidence.

### Releases

Release flow (one-liner version):

```bash
bun run verify:publish      # build:packages + scripts/verify-publish.mjs
bun run publish:xacpx
bun run publish:plugins     # When bumping first-party plugin packages
```

Remember when releasing:

- Bump `package.json` `version`; if you changed a first-party plugin, also bump the corresponding `packages/*/package.json`.
- Write release notes into the root `CHANGELOG.md` — `node ./scripts/release.mjs notes` drafts the entry from commit subjects and `apply` splices it in. Do not hand-create files under `docs/` for this.
- Create a git tag.

### First-party channel plugin publishing (tag-driven)

First-party channel plugins under `packages/channel-*` publish through a **tag-driven GitHub Actions workflow**, not a manual `npm publish`. Each plugin has its own workflow that follows one contract:

| Plugin | Package | Tag pattern | Workflow |
| --- | --- | --- | --- |
| Feishu | `@ganglion/xacpx-channel-feishu` | `channel-feishu-v*` | `.github/workflows/publish-channel-feishu.yml` |
| Yuanbao | `@ganglion/xacpx-channel-yuanbao` | `channel-yuanbao-v*` | `.github/workflows/publish-channel-yuanbao.yml` |
| Discord | `@ganglion/xacpx-channel-discord` | `channel-discord-v*` | `.github/workflows/publish-channel-discord.yml` |

Push a matching tag (or run `workflow_dispatch` with an existing tag) and the workflow checks out that exact tag, runs `npm ci` → `npm test` → the package build → `verify:publish`, reads the version from `packages/<name>/package.json`, and **fails closed if the tag does not match `channel-<name>-v<version>`**. It then publishes to npm with dist-tag `next` for a prerelease version and `latest` for a stable one, and opens a matching GitHub Release. The workflow needs the repo `NPM_TOKEN` secret.

Because the version is the single source of truth, a release is just: bump `packages/channel-discord/package.json` `version` → merge → push the tag.

`verify:publish` only checks packages listed in `DEFAULT_PACKAGES` (`scripts/verify-publish.mjs`). A plugin missing from that list publishes completely unchecked, and the workflow step would still be green — so **register the package there when you add a first-party plugin**. `tests/unit/scripts/verify-publish.test.ts` asserts every non-private package under `packages/` is registered, which is what keeps this from silently rotting.

**Discord first-release runbook** (illustrative for version `0.8.0` — do **not** tag or publish while implementing docs; only when a release is explicitly requested):

```bash
# 1. Confirm main holds the target code after the PR merges
# 2. Confirm packages/channel-discord/package.json version (e.g. 0.8.0)
# 3. Confirm the npm package name @ganglion/xacpx-channel-discord
# 4. Create and push the exact tag
git tag channel-discord-v0.8.0
git push origin channel-discord-v0.8.0

# 5. Actions runs tests → build → verify:publish → npm → GitHub Release automatically
# 6. Verify the npm dist-tag and the GitHub Release
```

**Recovering an interrupted release** (npm has the version, the GitHub Release is missing —
the workflow died or failed between `npm publish` and `gh release create`):

- **Do not re-run the publish workflow and do not move or re-push the tag.** The npm side is
  already done: `npm publish` would fail on an existing version, and re-pointing a published
  tag makes the tag no longer name the commit that produced that artifact.
- Confirm the tag exists and names the commit that carries the version:

  ```bash
  git show-ref --verify refs/tags/channel-discord-v0.8.0
  git rev-parse refs/tags/channel-discord-v0.8.0^{commit}   # must be the commit whose
                                                           # package.json holds 0.8.0
  ```

- Create only the missing release object, and let `--verify-tag` be the guard that refuses to
  publish a release for a tag that is not actually there. Match the title the workflow would have
  used, and pass `--latest=false` so a plugin release never steals the "latest" marker from the
  repository's own core release:

  ```bash
  gh release create channel-discord-v0.8.0 --verify-tag \
    --title "@ganglion/xacpx-channel-discord v0.8.0" --latest=false --generate-notes
  ```

- When the version carries a prerelease suffix (`-rc.1`, `-beta.2`, …), replace `--latest=false`
  with `--prerelease`; the workflow derives that flag from `package.json` the same way, and its
  npm dist-tag would have been `next`, not `latest`.
- The release step is idempotent in both directions: if a release for the tag already exists it
  is skipped, so re-issuing the command after a partial success is safe.

---

## Further Reading

- User perspective: [README.md](../README.md)
- Full command reference: [commands.md](./commands.md)
- Channel management: [channel-management.md](./channel-management.md)
- Plugin development: [plugin-development.md](./plugin-development.md)
- Config fields: [config-reference.md](./config-reference.md)
- Code map: [code-wiki.md](./code-wiki.md)
- Testing conventions: [testing.md](./testing.md)
- Release process: [Releases section](#releases)
- Orchestration surface: [external-mcp.md](./external-mcp.md); peer-to-peer delegation: [peer-delegation.md](./peer-delegation.md)
- Project conventions (`AGENTS.md` / `CLAUDE.md`): [../AGENTS.md](../AGENTS.md)
