<p align="center">
  <img src="./xacpx_banner.png" alt="xacpx — Local-first, multi-agent, multi-machine AI coding workbench" width="100%" />
</p>

<h1 align="center">xacpx</h1>

<p align="center">
  <strong>Local-first, Multi-Agent &amp; Multi-Machine AI Coding Workbench</strong><br />
  Open source. Native ACP. Your code stays yours.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@ganglion/xacpx"><img src="https://img.shields.io/npm/v/@ganglion/xacpx?style=flat-square" alt="npm" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/@ganglion/xacpx?style=flat-square" alt="Node.js" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/npm/l/@ganglion/xacpx?style=flat-square" alt="License" /></a>
  <a href="https://github.com/gadzan/xacpx/stargazers"><img src="https://img.shields.io/github/stars/gadzan/xacpx?style=flat-square" alt="GitHub stars" /></a>
</p>

<p align="center">
  English · <a href="./docs/zh/README_zh.md"><strong>中文</strong></a>
</p>

---

## One workbench. Every agent. Any machine.

xacpx is an open-source AI coding workbench for people who run more than one agent, more than one project, or more than one machine.

It drives **Claude Code, Codex, OMP, Gemini, OpenCode, and other ACP agents directly through a native ACP engine** — there is no external `acpx` CLI or transport dependency. Open a local Web workbench, split your work across sessions and machines, and move between agents without losing the thread.

## Nine core capabilities

| | |
|---|---|
| **Multi-Agent Workbench** | Split multiple Threads side by side, run Direct Threads, route Agent groups and roundtables, inspect Trace execution, isolate work in Git Worktrees, and use the built-in terminal and desktop views. |
| **Multi-Machine Remote Agent** | Keep source code and files on machine A while the Agent process and model quota run on machine B. Relay Hub provides an encrypted, direct connection between them. |
| **Seamless In-Thread Switching** | Switch models, Agents, or execution machines inside the same conversation. xacpx keeps one Thread and moves the execution target on the next Turn. |
| **One Thread Runtime** | Session, Direct, Group, Topic, every Turn, retry, and receipt live in one SQLite-backed Thread model with a single typed RPC surface. |
| **Native ACP + Plugin Kernel** | One in-process native ACP engine, a Cordis 4 plugin kernel, and optional channel plugins. WeChat, Feishu, Discord, and Yuanbao are equal plugins. Install only what you use. |
| **Composable Bot & Thread Blocks** | Five official Bot Lego plugins are enabled by default: router, persona bot, memory, group, and topic. Toggle them with `plugins.set`, replace routing with a higher-priority plugin, or let an Agent rewrite the behavior live. |
| **Per-Plugin Storage Space** | Every plugin gets an isolated `ctx.storage` root with SQLite, KV, and atomic files. Handles close on disable/reload, data survives until explicitly purged, and the CLI can inspect or remove it. |
| **Open Web Platform** | Light takeover with `ui.replaceApp()` or whole-site replacement with Custom Web Shell. Local CLI, Agent MCP tools, Relay account isolation, browser SDK/Web Components, schema discovery, and zero-lockout rescue are built in. |
| **Plugin Center + Agent-built UI** | Install official or npm plugins in one click, or ask an Agent to scaffold and hot-install a private plugin that grows a topbar control or drawer in the live workbench. `?safe=1`, `/__rescue`, and the offline `xacpx plugin` CLI keep a broken UI from trapping you. |

## The Lego workbench: bots, storage, and the Web

**Compose Bot behavior without forking the runtime.** `plugin-router`, `plugin-persona-bot`, `plugin-memory`, `plugin-group`, and `plugin-topic` are ordinary Plugin Host entries, enabled by default. The kernel exposes `ctx.threads.routing`, `ctx.threads.creation`, and `ctx.threads.memory`; the Web host exposes `ui.registerThreadKind()` and a `KindRegistry` that falls back to a chat-ready generic Thread when a plugin is disabled. The split keeps the existing nine core Thread tables and 44 schema-typed RPCs intact, while leases, attempt generations, and receipts fence crash recovery; existing Thread rows keep their identity and sequence history. See [Plugin Development](./docs/plugin-development.md).

**Give every plugin its own durable data space.** `ctx.storage` lives under `<stateDir>/plugin-data/<pluginId>/` and provides `openSqlite()` with WAL plus Node/Bun support, `kv`, confined paths, and atomic JSON reads/writes. Disable or reload closes every handle, including on Windows; uninstall keeps data unless you pass `--purge-data`.

**Replace the whole frontend, not just a panel.** Use `ui.replaceApp()` for plugin-owned pages inside the current lifecycle, or Custom Web Shell for a complete local or Relay-hosted site. `/sdk/xacpx-client.js`, `/sdk/xacpx-elements.js` (`<xacpx-markdown>`, `<xacpx-terminal>`, `<xacpx-desktop>`), and `/api/rpc/schema` are platform APIs. `/?safe=1`, `/__rescue`, and the 6-second boot guard automatically return to the built-in workbench. See [Custom Web Shell](./docs/custom-web-shell.md).

## Quick Start — local Web workbench

**Prerequisites:** Node.js 22.13+ or Bun, plus an authenticated Agent CLI such as Claude Code, Codex, OMP, Gemini, or OpenCode.

```bash
npm i -g @ganglion/xacpx
xacpx start
```

Open **http://127.0.0.1:7138** and start working. For foreground debugging, use `xacpx run`; `start` / `run` / `status` print the effective Web address.

The `@ganglion/xacpx` package ships `@ganglion/xacpx-channel-web`, so a fresh install with `channels: []` enables the local Web workbench automatically. No Relay Hub, chat account, phone, or extra plugin command is required.

### What to do first

1. Register a project workspace or choose an existing directory.
2. Create a Thread with your Agent of choice.
3. Split the pane to run another Agent or project in parallel.
4. Switch model, Agent, or execution machine from the same Thread when the task changes.

## Cross-machine collaboration

Run the Agent where the credentials and compute live, while keeping the repository on the machine in front of you.

```bash
# On the Relay Hub host
npm install -g @ganglion/xacpx-relay
xacpx-relay add token
xacpx-relay start

# On each machine you want to connect
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url wss://relay.example.com --token <access-token> --name my-box
xacpx restart
```

Code and files remain on the local machine. The remote machine contributes the Agent process and its model quota. Relay Hub brokers the encrypted connection and never owns your sessions.

On each machine that should execute work for another, enable `remoteExecution` in `~/.xacpx/config.json` and allow the agents it may run:

```json
{ "remoteExecution": { "enabled": true, "allowedAgents": ["codex", "claude"] } }
```

See the [Relay Hub guide](https://gadzan.github.io/xacpx/guide/relay-self-hosting) for pairing, invites, TLS, and deployment.

## Optional message channels

Channels are plugins, not the product. Install the same workbench and add only the messaging surfaces you want.

| Channel | Package | First setup |
|---|---|---|
| WeChat | `@ganglion/xacpx-channel-weixin` | `xacpx plugin add @ganglion/xacpx-channel-weixin` → `xacpx channel add weixin` → `xacpx channel login weixin` |
| Feishu | `@ganglion/xacpx-channel-feishu` | `xacpx plugin add @ganglion/xacpx-channel-feishu` → `xacpx channel add feishu` |
| Discord | `@ganglion/xacpx-channel-discord` | `xacpx plugin add @ganglion/xacpx-channel-discord` → `xacpx channel add discord` |
| Yuanbao | `@ganglion/xacpx-channel-yuanbao` | `xacpx plugin add @ganglion/xacpx-channel-yuanbao` → `xacpx channel add yuanbao` |

Restart after adding a channel:

```bash
xacpx restart
```

Use `xacpx channel logout weixin` to clear the saved WeChat login, or `xacpx channel rm weixin` to remove the channel and its credentials.

Then use the same Thread commands from your channel:

```text
/thread new session my-project
/help
```

Full credentials, access policies, and troubleshooting: [Channel Management](./docs/channel-management.md). Build your own channel: [Plugin Development](./docs/plugin-development.md).

> The legacy `weacpx-compat` package has been removed. WeChat is now a standalone plugin, and the top-level `xacpx login` / `xacpx logout` commands are no longer part of the product surface.

## Built for real agent work

- **Native ACP engine** — one in-process `RuntimeEngine` drives `@agentclientprotocol/sdk` directly, with streaming output, tool events, permissions, model/effort control, and native session attach.
- **Thread-first** — Session, Direct, Group, and Topic are one SQLite-backed Thread model; Turns, WorkItems, Attempts, events, and receipts make retries and traces durable.
- **Remote by design** — explicit execution-machine identity, encrypted Relay routing, and context handoff across machines.
- **Local-first** — your repositories, configuration, session history, and runtime stay under your control.
- **Plugin kernel** — Cordis services and blocks expose `plugin.<id>.<method>` RPCs, slash commands, MCP tools, and routing hooks; enable and configure them from the Web workbench.

## Everyday CLI

| Command | Purpose |
|---|---|
| `xacpx start` / `stop` / `restart` / `status` | Manage the background workbench |
| `xacpx channel add web --port 8080` | Persist an explicit Web channel config; explicit config overrides the automatic default |
| `xacpx plugin add <package>` | Install an optional channel or integration |
| `xacpx plugin data <id>` | Inspect a plugin's private storage directory |
| `xacpx web use <dir\|builtin>` / `scaffold <name>` / `reset` | Activate, scaffold, or restore the Custom Web Shell |
| `xacpx channel login weixin` | Pair the WeChat channel |
| `xacpx channel logout weixin` | Clear the saved WeChat login |
| `xacpx workspace add` / `agent add <name>` | Register a project or Agent |
| `xacpx adapter list` / `update <name>` | Manage native ACP adapter versions |
| `xacpx doctor` | Diagnose the local runtime |

Full reference: [CLI](./docs/cli-reference.md) · [Configuration](./docs/config-reference.md) · [Chat Commands](./docs/commands.md)

## Architecture at a glance

```text
Web Workbench · Optional Channel Plugins · Relay Hub
                 │
                 ▼  44 schema-typed RPCs
        Cordis plugin kernel
   Threads · Commands · MCP · Plugins
                 │
                 ▼
   RuntimeEngine → RuntimeSession → ACP agent
       Claude · Codex · OMP · Gemini · OpenCode
                 │
                 ▼
   Local machine or Relay-connected remote Agent
```

For the system map, see the [Code Wiki](./docs/code-wiki.md).

## Running from source

```bash
bun install
bun run dev
```

Development, verification, and contribution details: [Developer Guide](./docs/developments.md).

## Documentation

- [Getting Started](https://gadzan.github.io/xacpx/guide/getting-started)
- [Plugin Development](https://gadzan.github.io/xacpx/plugins/development)
- [Custom Web Shell](https://gadzan.github.io/xacpx/plugins/custom-web-shell)
- [CLI Reference](https://gadzan.github.io/xacpx/reference/cli)
- [Configuration](https://gadzan.github.io/xacpx/reference/configuration)
- [Relay Hub](https://gadzan.github.io/xacpx/guide/relay-self-hosting)
- [WeChat Channel](https://gadzan.github.io/xacpx/plugins/weixin)
- [Code Wiki](./docs/code-wiki.md)
- [FAQ](./docs/faq.md)

---

Released under the [MIT License](./LICENSE).
