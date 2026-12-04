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

Open **http://127.0.0.1:7138**. Register a workspace or select a project directory, choose an Agent, and create your first session. Use `xacpx run` for foreground mode; `start` / `run` / `status` print the effective Web address.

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

## What you can do next

- **Split sessions** to run multiple Agents or projects side by side.
- **Create a Direct Bot** for a persistent single-Agent conversation.
- **Create an Agent group** for routed or roundtable collaboration.
- **Inspect Trace** to understand tool calls, handoffs, and execution history.
- **Use Git Worktrees** to isolate parallel changes.
- **Open the terminal or desktop view** without leaving the workbench.

## Seamless in-session switching

Open the switch control inside a conversation and choose a different model, Agent, or execution machine. xacpx keeps the conversation boundary, parks the current engine, and hands context to the new target.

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

In a connected channel, create a session with:

```text
/ss codex -d /absolute/path/to/your/repo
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
