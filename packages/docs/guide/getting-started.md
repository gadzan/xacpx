# Getting Started

xacpx is a local-first, multi-agent, multi-machine AI coding workbench. This guide gets the local Web workbench running in about a minute, then shows where to add remote machines and optional message channels.

## Prerequisites

- Node.js 22.13+ or Bun
- An authenticated Agent CLI: Claude Code, Codex, OMP, Gemini, OpenCode, or another supported ACP Agent

xacpx drives agents through its native ACP engine. You do not need to install an external `acpx` binary.

## 1. Install xacpx

```bash
npm install -g @ganglion/xacpx --registry=https://registry.npmjs.org
```

Bun is also supported:

```bash
bun add -g @ganglion/xacpx
```

## 2. Start the workbench

```bash
xacpx start
xacpx status
```

Open **http://127.0.0.1:7138**. Register a workspace or select a project directory, choose an Agent, and create your first Thread. Use `xacpx run` for foreground mode; `start` / `run` / `status` print the effective Web address.

`@ganglion/xacpx` ships `@ganglion/xacpx-channel-web`. When `channels` is empty, xacpx enables the local Web workbench automatically in memory for that process; nothing is written to `config.json`. No Relay Hub, messaging account, phone, or extra plugin command is required.

### Customize or disable the default Web workbench

Use a one-process port override:

```bash
XACPX_DEFAULT_WEB_PORT=8080 xacpx start
```

Or persist an explicit `web` channel with `xacpx channel add web`:

```bash
xacpx channel add web --port 8080
xacpx channel add web --host 192.168.1.20 --token <secret>
```

Use the browser-reachable address, not `0.0.0.0`. A non-loopback host requires a token. Explicit `web` configuration always wins over the automatic default; the explicit channel also enables the local terminal unless you pass `--no-terminal`.

Disable the automatic Web workbench for one process:

```bash
XACPX_NO_DEFAULT_WEB=1 xacpx start
```

Or persist a disabled channel in `~/.xacpx/config.json`:

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

## Three blocks that make xacpx extensible

### Composable Bot and Thread blocks

Five official plugins are enabled by default: `plugin-router`, `plugin-persona-bot`, `plugin-memory`, `plugin-group`, and `plugin-topic`. They are ordinary Plugin Host entries, not hardcoded branches. Toggle one with `plugins.set`, replace routing with a higher-priority plugin, or ask an Agent to rewrite the behavior live. The kernel keeps the existing nine core Thread tables and 44 schema-typed RPCs; leases, attempt generations, and receipts fence crash recovery. On the frontend, `ui.registerThreadKind()` can override a kind's presentation or hide its creation entry, and a disabled plugin automatically falls back to a chat-ready generic Thread. [Plugin Development →](/plugins/development)

### A private data space for every plugin

`ctx.storage` is injected into each plugin and rooted at `<stateDir>/plugin-data/<pluginId>/`. It provides `openSqlite()` with WAL and Node/Bun support, a small `kv` store, confined paths, and atomic JSON reads/writes. Disabling, reloading, replacing, or unloading a plugin closes every database handle, including on Windows; persistent data is kept unless you explicitly remove it. Inspect a plugin with `xacpx plugin data <id>`, or delete both source and runtime data with `xacpx plugin remove <id> --purge --purge-data`. [Storage API →](/plugins/development#plugin-storage-isolated-sqlite-kv-and-files)

### Replace the whole Web surface

For a plugin-owned page inside the current lifecycle, call `ui.replaceApp()`. For a complete site, use Custom Web Shell locally through `xacpx web`, from an Agent through the authoring MCP tools, or per account on a Relay Hub. Every shell gets `/sdk/xacpx-client.js`, `/sdk/xacpx-elements.js` (`<xacpx-markdown>`, `<xacpx-terminal>`, `<xacpx-desktop>`), and `/api/rpc/schema` for discovery. If a shell fails to boot, `/?safe=1`, `/__rescue`, and the 6-second boot guard return to the built-in workbench automatically. [Custom Web Shell →](/plugins/custom-web-shell)

## What you can do next

- **Split Threads** to run multiple Agents or projects side by side.
- **Create a Direct Thread** for a persistent single-Agent Thread.
- **Create an Agent group** for routed or roundtable collaboration.
- **Inspect Trace** to understand tool calls, handoffs, and execution history.
- **Register a Git worktree** as a workspace when you want isolated parallel changes.
- **Open the terminal or desktop view** without leaving the workbench.

## Seamless in-Thread switching

Open the switch control inside a Thread and choose a different model, Agent, or execution machine. The Thread keeps its history; xacpx moves the execution target for the next Turn.

Typical switches:

- Claude Code → Codex for a different reasoning style
- OMP → Gemini for a different model or quota
- Local machine A → remote machine B for heavier work

The repository can stay on machine A while machine B runs the Agent.

## Cross-machine collaboration with Relay Hub

Install and start the hub:

```bash
npm install -g @ganglion/xacpx-relay
xacpx-relay add token
xacpx-relay start
```

Connect each machine:

```bash
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url wss://relay.example.com --token <access-token> --name my-box
xacpx restart
```

See [Self-Hosting the Relay Hub](/guide/relay-self-hosting) for tokens, invites, TLS, and operations.

On any machine that should execute sessions for another machine, enable remote execution and allow the agents it may run:

```json
{
  "remoteExecution": {
    "enabled": true,
    "allowedAgents": ["codex", "claude"]
  }
}
```

Save this in `~/.xacpx/config.json` and run `xacpx restart` on that machine. See [Remote execution hosting](/reference/configuration#remote-execution-hosting).

## Optional message channels

The Web workbench is the default path. Messaging channels are equal, optional plugins:

| Channel | Install | Configure |
|---|---|---|
| WeChat | `xacpx plugin add @ganglion/xacpx-channel-weixin` | `xacpx channel add weixin` then `xacpx channel login weixin` |
| Feishu | `xacpx plugin add @ganglion/xacpx-channel-feishu` | `xacpx channel add feishu` |
| Discord | `xacpx plugin add @ganglion/xacpx-channel-discord` | `xacpx channel add discord` |
| Yuanbao | `xacpx plugin add @ganglion/xacpx-channel-yuanbao` | `xacpx channel add yuanbao` |

Restart after configuration:

```bash
xacpx restart
```

To clear a saved WeChat login without removing the channel, run `xacpx channel logout weixin`.

In a connected channel, create a Thread with:

```text
/thread new session my-project
/help
```

The legacy `weacpx-compat` package is no longer used. WeChat is a standalone plugin, and top-level `xacpx login` / `xacpx logout` are not part of the current command surface.

## Troubleshooting

```bash
xacpx status
xacpx doctor --verbose
xacpx doctor --smoke --agent codex --workspace backend
```

- Agent cannot start: verify the Agent CLI works in the same directory and is authenticated.
- Adapter download fails: inspect `xacpx adapter registry` and `xacpx adapter check`.
- Web UI does not open: confirm `web` is enabled with `xacpx channel show web` and check `~/.xacpx/runtime/app.log`.

More help: [CLI Reference](/reference/cli) · [Configuration](/reference/configuration) · [FAQ](https://github.com/gadzan/xacpx/blob/main/docs/faq.md)
