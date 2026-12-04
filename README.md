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

## Four core capabilities

| | |
|---|---|
| **Multi-Agent Workbench** | Split multiple sessions side by side, run Direct Bots, route Agent groups and roundtables, inspect Trace execution, isolate work in Git Worktrees, and use the built-in terminal and desktop views. |
| **Multi-Machine Remote Agent** | Keep source code and files on machine A while the Agent process and model quota run on machine B. Relay Hub provides an encrypted, direct connection between them. |
| **Seamless In-Session Switching** | Switch models, Agents, or execution machines inside the same conversation. xacpx parks the current engine and hands off context automatically. |
| **Native ACP + Optional Channels** | A native ACP engine at the core. WeChat, Feishu, Discord, and Yuanbao are equal, optional channel plugins — install only what you use. |

## Quick Start — local Web workbench

**Prerequisites:** Node.js 22.13+ or Bun, plus an authenticated Agent CLI such as Claude Code, Codex, OMP, Gemini, or OpenCode.

```bash
npm install -g @ganglion/xacpx --registry=https://registry.npmjs.org

# Add the local Web workbench
xacpx plugin add @ganglion/xacpx-channel-web
xacpx channel add web

# Start the background service
xacpx start
```

Open **http://127.0.0.1:7138** and start working.

The local workbench runs on your machine. No Relay Hub, chat account, or phone is required. A fresh config starts with `channels: []`; the daemon starts even before any channel is added, and the Web workbench is enabled explicitly above.

### What to do first

1. Register a project workspace or choose an existing directory.
2. Create a session with your Agent of choice.
3. Split the pane to run another Agent or project in parallel.
4. Switch model, Agent, or execution machine from the same conversation when the task changes.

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

Then use the same session commands from your channel:

```text
/ss codex -d /absolute/path/to/your/repo
/help
```

Full credentials, access policies, and troubleshooting: [Channel Management](./docs/channel-management.md). Build your own channel: [Plugin Development](./docs/plugin-development.md).

> The legacy `weacpx-compat` package has been removed. WeChat is now a standalone plugin, and the top-level `xacpx login` / `xacpx logout` commands are no longer part of the product surface.

## Built for real agent work

- **Native ACP engine** — direct `@agentclientprotocol/sdk` runtime with streaming output, tool events, permissions, model/effort control, and native session attach.
- **Conversation-first** — Direct Bot and Group conversations persist independently from any channel, with durable timelines and execution traces.
- **Remote by design** — explicit execution-machine identity, encrypted Relay routing, and context handoff across machines.
- **Local-first** — your repositories, configuration, session history, and runtime stay under your control.
- **Extensible** — channel plugins share one generic runtime boundary; the core does not special-case a messaging vendor.

## Everyday CLI

| Command | Purpose |
|---|---|
| `xacpx start` / `stop` / `restart` / `status` | Manage the background workbench |
| `xacpx channel add web` | Enable the local Web workbench |
| `xacpx plugin add <package>` | Install an optional channel or integration |
| `xacpx channel login weixin` | Pair the WeChat channel |
| `xacpx channel logout weixin` | Clear the saved WeChat login |
| `xacpx workspace add` / `agent add <name>` | Register a project or Agent |
| `xacpx adapter list` / `update <name>` | Manage native ACP adapter versions |
| `xacpx doctor` | Diagnose the local runtime |

Full reference: [CLI](./docs/cli-reference.md) · [Configuration](./docs/config-reference.md) · [Chat Commands](./docs/commands.md)

## Architecture at a glance

```text
Web Workbench / Optional Channel Plugins
                 │
                 ▼
       Commands · Conversations · Control API
                 │
                 ▼
       Native ACP Runtime Engine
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
- [CLI Reference](https://gadzan.github.io/xacpx/reference/cli)
- [Configuration](https://gadzan.github.io/xacpx/reference/configuration)
- [Relay Hub](https://gadzan.github.io/xacpx/guide/relay-self-hosting)
- [WeChat Channel](https://gadzan.github.io/xacpx/plugins/weixin)
- [Code Wiki](./docs/code-wiki.md)
- [FAQ](./docs/faq.md)

---

Released under the [MIT License](./LICENSE).
