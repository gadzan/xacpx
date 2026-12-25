# CLI Commands

These commands run in a terminal on your computer (the `xacpx` executable). For the chat (slash) commands you send in the Web workbench or an optional WeChat/Feishu/Yuanbao/Discord channel, see [Commands](/reference/commands).

## Local Web quick start

```bash
npm i -g @ganglion/xacpx
xacpx start
```

Open `http://127.0.0.1:7138`, or use `xacpx run` for foreground mode. The package ships `@ganglion/xacpx-channel-web`; with `channels: []`, xacpx injects the local Web workbench in memory for `start` / `run`, and `start` / `run` / `status` print its effective address. No message channel, Relay Hub, or extra plugin command is required.

Use `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override. Set `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection, or persist `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }`. An explicit `web` channel always wins over the automatic default.

## Overview

```
xacpx run | start | status | stop | restart
xacpx update [--all | <name>]
xacpx auto-update status|enable|disable [--window HH:00+Hh]
xacpx channel | ch  list | show | add | login | logout | rm | enable | disable  [--account <id>]
xacpx plugin  list | add | install | update | remove | uninstall | enable | disable | doctor | data | known
xacpx web  status | use <dir|builtin> | preview <dir> | reset | scaffold <name> [--template minimal|blank] [--activate] [--overwrite]
xacpx doctor [--verbose] [--smoke] [--agent <a>] [--workspace <w>] [--fix]
xacpx version
xacpx agent | agents  list | add | rm | templates
xacpx adapter  list | check | update | set | reset | registry | preinstall | uninstall
xacpx workspace | ws  list | add [name] [--raw] | rm <name>
xacpx later | lt  list | cancel <id>
xacpx mcp-stdio
xacpx orphans kill --confirm
```

## Daemon lifecycle

| Command | Description |
|---|---|
| `xacpx run` | Run the workbench in the foreground (useful for debugging) |
| `xacpx start` | Start the service in the background |
| `xacpx status` | Show background status, PID, config path, and log path |
| `xacpx stop` | Stop the background instance |
| `xacpx restart` | Restart the background instance so channel/config changes take effect |
| `xacpx version` | Show the current version |

The first time you run `xacpx start` or `xacpx run` with no workspaces or plugins, the CLI asks whether to register the current directory as a workspace and lets you pick a built-in agent template. It then creates the initial Direct Thread through the normal `threads.create` path.

## Updating — `xacpx update`

`xacpx update` checks for and installs new versions of xacpx itself and your installed channel plugins.

```bash
xacpx update            # interactive: pick what to update
xacpx update --all      # update everything (core + all plugins) non-interactively
xacpx update <name>     # update a single target (the core, or a specific plugin package)
```

- When plugins are installed, the bare `xacpx update` is interactive and lets you choose which targets to update.
- In a non-interactive environment, updating the core or plugins needs explicit confirmation: use `--all`, or name the target with `xacpx update <name>`.
- To manage a single plugin's version directly, use `xacpx plugin update <name>` (see [Channels](#channels-xacpx-channel) / [Plugins](#plugins-xacpx-plugin) below).
- After updating, run `xacpx restart` so a running daemon loads the new version.
- The legacy `weacpx-compat` package has been removed. Install `@ganglion/xacpx` and the channel plugins you need directly.

## Idle auto-update — `xacpx auto-update`

`xacpx auto-update` manages the daemon's idle auto-update policy in `config.json` (`autoUpdate` section). It is off by default, and writes take effect on the daemon's next poll round — no restart needed. Other config fields in the same file are preserved.

```bash
xacpx auto-update status                          # saved policy + daemon liveness/runtime notes
xacpx auto-update enable                        # allow idle updates (still gated by runtime/busy/window policy)
xacpx auto-update enable --window 03:00+2h      # only between 03:00 and 05:00 local time (wraps past midnight)
xacpx auto-update disable                       # always available, including on unsupported runtimes
```

- `--window` takes `HH:00+Hh` (start hour 0-23, length 1-24 hours). Without it, a previously saved window/quiet period stays as-is.
- `status` always shows the saved config and daemon liveness/PID, and is read-only (it never creates a missing config). The daemon's running version, runtime kind and block reason are shown as unavailable: there is no local CLI-to-daemon channel, and they are never guessed from this CLI's own build. A failed daemon query is reported as indeterminate, not stopped.
- Enabling only flips the policy switch: the daemon still refuses to update on dev/unsupported runtimes, while busy, outside the window, or in backoff. `disable` never depends on runtime support.

## Channels — `xacpx channel`

`xacpx channel` (alias `ch`) manages the channels configured in `~/.xacpx/config.json`. Every channel type is a plugin: the local Web workbench (`web`), WeChat (`weixin`), Feishu, Yuanbao, Discord and Relay. Install the plugin first (see [Plugins](#plugins-xacpx-plugin)), then add the channel.

| Command | Description |
|---|---|
| `xacpx channel list` | List configured channels |
| `xacpx channel show <name>` | Show one channel's resolved configuration |
| `xacpx channel add <name>` | Add a channel; prompts for the required credentials |
| `xacpx channel login weixin` | Pair the optional WeChat channel by QR code. An unpaired WeChat channel fails fast at daemon start (the daemon never launches its own QR pairing); run this first, then restart |
| `xacpx channel logout weixin` | Clear the saved WeChat login |
| `xacpx channel rm <name>` | Remove a channel |
| `xacpx channel enable <name>` | Enable a configured channel |
| `xacpx channel disable <name>` | Disable a channel without removing its config |
| `... [--account <id>]` | Target a single bot when several accounts share one channel (multi-bot) |

When several bots share a channel, `--account <id>` selects which account a `show` / `enable` / `disable` / `rm` operation applies to. For full credential setup and the multi-bot model, see [Channel Management](/guide/channel-management).

## Plugins - `xacpx plugin`

`xacpx plugin` manages channel packages and workbench plugins. Registry-backed commands read and write `<xacpxHome>/plugins/registry.json` directly, so they still work when the Web UI or daemon is unusable.

| Command | Description |
|---|---|
| `xacpx plugin known` | List the official plugin packages (e.g. Feishu/Yuanbao package names) |
| `xacpx plugin list` | List registry entries with `enabled`, `disabled` or `error`, plus a `web-ui` marker |
| `xacpx plugin install <npm-spec\|local-path>` | Install through Plugin Center's market path. A path must contain `xacpx-plugin.json` |
| `xacpx plugin add <package>` | Install a channel package through the config-managed path |
| `xacpx plugin update <name>` | Update a single installed plugin |
| `xacpx plugin remove <name>` / `uninstall <name>` | Unregister a plugin. Add `--purge` to delete local source and `--purge-data` to delete private runtime data; both are opt-in |
| `xacpx plugin data <id>` | Print the private data directory, existence, file count, and bytes |
| `xacpx plugin enable <name>` | Enable an installed plugin and hot-reload it when the daemon is online |
| `xacpx plugin disable <name>` | Disable without removing it, and hot-reload when online |
| `xacpx plugin doctor` | Diagnose plugin installation/load issues |

```bash
xacpx plugin known
xacpx plugin install @ganglion/xacpx-channel-feishu
xacpx channel add feishu     # enter appId/appSecret when prompted
xacpx restart

# White-screen rescue, independent of the workbench and daemon
xacpx plugin list
xacpx plugin disable pomodoro
xacpx plugin remove pomodoro --purge
xacpx plugin data pomodoro
xacpx plugin remove pomodoro --purge --purge-data
```

Registry-backed operations try a hot sync through the local Web RPC. If the daemon is stopped, the registry change is already on disk and applies on the next start. Open `http://127.0.0.1:7138/?safe=1` to skip every plugin frontend script while keeping Plugin Center available. See [Plugin Development](/plugins/development#local-plugin-packages-and-the-market) for the manifest and market RPC contract.

The local Web workbench ships with `@ganglion/xacpx` and starts automatically when no explicit `web` channel is configured. `start` / `run` / `status` print the effective URL, defaulting to `127.0.0.1:7138`. Use `XACPX_DEFAULT_WEB_PORT=<port>` for a temporary port or `XACPX_NO_DEFAULT_WEB=1` to disable it for that process.

To persist an explicit `web` channel (which always overrides the automatic default):

```bash
xacpx channel add web --port 8080
xacpx channel add web --host 192.168.1.20 --token <secret>
xacpx restart
```

A non-loopback `--host` requires `--token` and must be the address the browser opens, not `0.0.0.0`. The explicit channel enables the terminal tab by default; `--no-terminal` turns it off. To disable Web persistently, set `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }` in `~/.xacpx/config.json`.

See [Channel Management](/guide/channel-management) for the end-to-end flow and [Channel Plugin Development](/plugins/development) for writing your own.

## Custom Web Shell - `xacpx web`

`xacpx web` manages the replaceable Web frontend directly from `<coreHome>/web-shell.json`, so it still works when the daemon or custom page is unavailable.

| Command | Description |
|---|---|
| `xacpx web status` | Print active and preview state as JSON. |
| `xacpx web use <dir>` | Activate a directory containing `index.html`. |
| `xacpx web use builtin` | Return to the built-in workbench. |
| `xacpx web preview <dir>` | Serve a directory at `/__preview/` without activating it. |
| `xacpx web reset` | Restore the built-in workbench without deleting custom files. |
| `xacpx web scaffold <name> [--template minimal\|blank] [--activate] [--overwrite]` | Create `<coreHome>/web/<name>` and set it as preview, or activate immediately with `--activate`. Existing directories require explicit `--overwrite`. |

```bash
xacpx web scaffold my-shell
xacpx web status
xacpx web preview <coreHome>/web/my-shell
xacpx web use <coreHome>/web/my-shell
xacpx web scaffold my-shell --overwrite
xacpx web reset
```

See [Custom Web Shell](/plugins/custom-web-shell) for the browser SDK, Web Components, Agent MCP tools, `/__preview/`, Relay account isolation, and the three recovery layers.

## Diagnostics — `xacpx doctor`

```bash
xacpx doctor
xacpx doctor --verbose
xacpx doctor --smoke
xacpx doctor --smoke --agent codex --workspace backend
xacpx doctor --fix
```

- `--verbose` expands the details of each check.
- `--smoke` additionally runs a minimal real transport-level prompt check.
- `--agent` / `--workspace` only affect `--smoke`.
- Without `--smoke`, the related checks show as `SKIP`.
- `--fix` applies the two safe repairs doctor exposes (runtime dir permissions, stale daemon lock) and re-runs the affected checks. Everything else is report-only.

## Workspaces — `xacpx workspace`

`xacpx workspace` (alias `ws`) maintains the `workspaces` config in `~/.xacpx/config.json`. Register frequently used project directories here, then reference them in chat with `--ws <name>`.

| Command | Description |
|---|---|
| `xacpx workspace list` | List registered workspaces and their paths |
| `xacpx workspace add` | Register the current directory (name defaults to the directory name, normalized) |
| `xacpx workspace add <name>` | Register the current directory under a specific name |
| `xacpx workspace add [name] --raw` | Keep the original name (including spaces); later commands must quote it |
| `xacpx workspace rm <name>` | Remove a workspace |

```bash
cd /absolute/path/to/backend
xacpx workspace add backend
xacpx ws list
xacpx ws rm backend
```

`workspace add` always registers the **current terminal directory**. Names with spaces/Chinese/etc. are normalized to `[a-zA-Z0-9._-]+` (e.g. `My Project` → `My-Project`), with `-2`, `-3` appended on collisions. Use `--raw` to keep the original name; then `rm` / `--ws <name>` need quoting, e.g. `xacpx workspace rm "My Project"`.

`workspace rm` refuses while the daemon is running or its state is indeterminate. Stop the daemon first, or remove the workspace through the Web workbench / `workspaces.mutate` RPC. Even with the daemon stopped, removal refuses while SQLite still has Threads or profiles referencing it.

## Agents — `xacpx agent`

`xacpx agent` (alias `agents`) maintains the `agents` config in `~/.xacpx/config.json`.

| Command | Description |
|---|---|
| `xacpx agent list` | List registered agents |
| `xacpx agent templates` | List the built-in templates you can add |
| `xacpx agent add <name>` | Add an agent from a built-in template, e.g. `kimi`, `opencode` |
| `xacpx agent rm <name>` | Remove an agent |

Most templates only set `driver`. `hermes` uses a bundled ACP shim; `antigravity` launches its built-in runtime directly, without a shim.

## Scheduled tasks — `xacpx later`

`xacpx later` (alias `lt`) lists and cancels this machine's pending scheduled tasks from the terminal. The CLI only **lists and cancels** — scheduled tasks are created from chat with `/later` (see [Scheduled Tasks](/guide/scheduled-tasks)).

| Command | Description |
|---|---|
| `xacpx later list` | List pending scheduled tasks |
| `xacpx later cancel <id>` | Cancel a pending scheduled task |

## MCP server — `xacpx mcp-stdio`

Exposes the kernel's in-process MCP tool registry to external MCP hosts (Codex / Claude Code) over stdio.

```bash
xacpx mcp-stdio
```

It takes no coordinator/source/workspace flags. Tools include `threads.list`, `threads.members`, `threads.send`, `workspaces.list`, `remote.agents.list`, `files.read`, and `files.write`. For the tool list and protocol notes, see [External MCP](/reference/external-mcp).

## Relay hub — `xacpx-relay`

A **separate** binary for [self-hosting the relay hub](/guide/relay-self-hosting) (not part of the `xacpx` CLI). Install it with `npm i -g @ganglion/xacpx-relay` — that install also pulls the dashboard package `@ganglion/xacpx-web`, so there is nothing else to install or build.

```bash
xacpx-relay start [--db <path>] [--web-root <dir>] [--host 0.0.0.0] [--http-port 8787] [--ws-port <n>] [--request-timeout-ms 120000] [--trust-proxy]
# --ws-port omitted = gateway merged onto the HTTP port; pass it only for a dedicated gateway port
xacpx-relay add token [--label <note>] [--db <path>]
xacpx-relay add invite [--label <note>] [--ttl <30m|12h|7d>] [--url <hub-base-url>] [--db <path>]
xacpx-relay ls [--db <path>]
xacpx-relay rm token <value-or-id> [--db <path>]
xacpx-relay rm invite <code-or-id> [--db <path>]
xacpx-relay push-keys generate
xacpx-relay update [--check]
```

| Command | Description |
|---|---|
| `start` | Run the hub. `--db` defaults to `~/.xacpx-relay/relay.db` (auto-creates the directory). `--web-root` defaults to the installed `@ganglion/xacpx-web` package — the dashboard is served even if omitted. `--history-retention-days` is retired (accepted but ignored); chat history is kept per-device. No `stop`/`status` — use `SIGTERM`. |
| `add token` | Create a user and mint a login token; printed **once**. The same token is used for both the web dashboard login (paste into the "Access token" field) and the connector (`--token`). |
| `add invite` | Mint a **single-use invite code** and print a redeem link (`/invite/<code>`). The recipient opens the link and clicks redeem to create their own account and receive a token. `--ttl` defaults to `7d`. See [invites](/guide/relay-self-hosting#add-invite-invite-someone-via-a-link). |
| `ls` | List tokens (short id, label, created date, connected instances) and pending/used invite codes. |
| `rm token <value-or-id>` | Remove the user behind that token (cascades all data). |
| `rm invite <code-or-id>` | Delete an invite code (does not affect accounts already redeemed from it). |
| `push-keys generate` | Print a VAPID keypair for web push. Inject it via `XACPX_RELAY_VAPID_SUBJECT` / `XACPX_RELAY_VAPID_PUBLIC_KEY` / `XACPX_RELAY_VAPID_PRIVATE_KEY` or the `start` flags; unconfigured means push is disabled (WS delivery is unaffected). |
| `update [--check]` | Self-update the hub package (`npm i -g @ganglion/xacpx-relay@latest`). `--check` only compares the running version against npm and prints the result. Restart the hub process afterwards. |

**Example — mint a token:**

```
$ xacpx-relay add token --label "my-instance"
access token: bBS9nN2W2MwdrdksoLTLrQeMLMah9M5flTOyEcBbIHc
(store it now — not shown again)
hint: use this token for web login AND: xacpx channel add relay --url ws://<host>:<ws-port> --token <token>
```

**Connector command** — attach an instance to the hub:

```bash
xacpx channel add relay --url <host> --token <token> [--name <label>]
```

`--url` is a smart shorthand for the instance gateway (port 8787 by default — the gateway is merged onto the hub's HTTP port) or a TLS proxy:

| Input | Resolved URL |
|---|---|
| `relay.example.com` | `wss://relay.example.com` |
| `1.2.3.4` | `ws://1.2.3.4:8787` |
| `1.2.3.4:9000` | `ws://1.2.3.4:9000` |
| `localhost` | `ws://localhost:8787` |
| `host:9000` | `ws://host:9000` |
| `ws://…` / `wss://…` | as-is |
| `http://…` / `https://…` | mapped to `ws://…` / `wss://…` |

Full deployment walkthrough: [Self-Hosting the Relay Hub](/guide/relay-self-hosting).

## Channel status (read-only)

`xacpx channel list` keeps its legacy `- <id> (enabled|disabled)` lines and then prints a `Channel status:` block; `xacpx channel show <type> [--account <id>]` appends the same rows after the masked summary. Each row is sampled once from `channels[]`, the loaded providers, and the plugin-home package directories (installation is directory evidence, never a config declaration) — the same snapshot the `plugin.channel_status.list` RPC returns (one row per channel/account: installed, enabled, configured, verification, connection; channel-level start failures ride in the snapshot-level `channelErrors` map instead of any account row). `configured=unknown` means the provider has no derivation; `connection=unknown` and `verified=unverified` mean nothing has been observed yet — reading status never starts a channel or plugin, opens a connection, or triggers authentication. See the RPC contract in the control-module doc (`plugin.channel_status.list` is a plugin-namespace read, deliberately outside the 59 core RPCs).
