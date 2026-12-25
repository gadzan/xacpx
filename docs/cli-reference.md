# CLI Reference

These commands run in a terminal on the machine where xacpx is installed. For chat
commands (sent inside an optional WeChat / Feishu / Yuanbao / Discord channel), see
[commands.md](./commands.md).

## Local Web quick start

```bash
npm i -g @ganglion/xacpx
xacpx start
```

Open `http://127.0.0.1:7138`, or use `xacpx run` for foreground mode. The package ships `@ganglion/xacpx-channel-web`; with `channels: []`, xacpx injects the local Web workbench in memory for `start` / `run`, and `start` / `run` / `status` print its effective address. No chat channel, Relay Hub, or extra plugin command is required.

Use `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override. Set `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection, or persist `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }`. An explicit `web` channel always wins over the automatic default.

## All commands

| Command | Description |
|------|------|
| `xacpx run` | Run in the foreground, useful for debugging |
| `xacpx start` | Start the service in the background |
| `xacpx status` | Show background status, PID, config path, and log path |
| `xacpx stop` | Stop the background instance |
| `xacpx restart` | Restart the background instance so channel config changes take effect |
| `xacpx update [--all\|<name>]` | Check and update xacpx and installed plugins; when plugins are installed, it interactively lets you choose what to update |
| `xacpx auto-update status\|enable\|disable [--window HH:00+Hh]` | Show or change the daemon's idle auto-update policy (off by default; writes hot-reload on the daemon's next poll) |
| `xacpx channel list\|show\|add\|rm\|enable\|disable\|login\|logout [--account <id>]` | Manage channels; `--account <id>` targets one bot when several share a channel (multi-bot) |
| `xacpx channel login weixin` | Pair the optional WeChat channel by QR code. An unpaired WeChat channel fails fast at daemon start (the daemon never launches its own QR pairing); run this first, then restart |
| `xacpx channel logout weixin` | Clear the saved WeChat login |
| `xacpx plugin list\|add\|install\|update\|remove\|uninstall\|enable\|disable\|doctor\|data\|known` | Manage plugins: list/install/update/remove, inspect private data, toggle, run `doctor`, or list official packages with `known` |
| `xacpx plugin add @ganglion/xacpx-channel-weixin && xacpx channel add weixin && xacpx channel login weixin` | Install, add, and pair the optional WeChat channel |
| `xacpx plugin add @ganglion/xacpx-channel-feishu && xacpx channel add feishu` | Install and add the Feishu channel; prompts for Feishu app credentials |
| `xacpx plugin add @ganglion/xacpx-channel-yuanbao && xacpx channel add yuanbao` | Install and add the Yuanbao channel; prompts for Yuanbao appKey/appSecret |
| `xacpx channel add web --port 8080` | Persist an explicit Web channel config; accepts `--host`, `--port`, `--token`, `--no-terminal`, and overrides the automatic default |
| `xacpx web status\|use <dir\|builtin>\|preview <dir>\|reset\|scaffold <name> [--template minimal\|blank] [--activate] [--overwrite]` | Manage the replaceable Custom Web Shell directly from disk, including offline recovery |
| `xacpx doctor` | Run environment diagnostics |
| `xacpx version` | Show the current version |
| `xacpx agent list` | List agents registered on this machine |
| `xacpx agent add <name>` | Add an agent from a built-in template; an existing agent of the same name with a different config is not overwritten |
| `xacpx agent rm <name>` | Remove an agent |
| `xacpx adapter list\|check [codex\|claude]` | Inspect effective managed ACP adapter versions and optionally compare them with npm |
| `xacpx adapter update <codex\|claude>` / `xacpx adapter update --all` | Verify and save the latest published adapter version locally |
| `xacpx adapter set <codex\|claude> <version>` / `reset <codex\|claude>` | Verify an exact version override, or return to this xacpx release's tested default |
| `xacpx adapter registry [set <url>\|reset]` | Show, change, or reset the npm registry used only for managed adapters |
| `xacpx adapter preinstall <codex\|claude> [version]` | Opt in to an immutable local adapter release and atomically make it active |
| `xacpx adapter list --installed` | List immutable local adapter releases and identify the active one |
| `xacpx adapter uninstall <codex\|claude> <release-id>` | Remove one inactive, unreferenced release; refuses on uncertain state or orphan references |
| `xacpx orphans kill --confirm` | Manually attempt fail-closed cleanup of durable Windows orphan records after operator review |
| `xacpx mcp-stdio` | Serve the kernel MCP tool registry over stdio to an external MCP host |
| `xacpx workspace list` | List workspaces registered on this machine |
| `xacpx workspace add [name] [--raw]` | Register the current directory as a workspace; without `name`, uses the current directory name, and names with special characters are normalized automatically |
| `xacpx workspace rm <name>` | Remove a workspace |
| `xacpx later list` / `xacpx lt list` | List this machine's pending scheduled tasks in the terminal |
| `xacpx later cancel <id>` / `xacpx lt cancel <id>` | Cancel a pending scheduled task in the terminal |

Channel status (read-only): `xacpx channel list` keeps its legacy `- <id> (enabled|disabled)` lines and then prints a `Channel status:` block; `xacpx channel show <type> [--account <id>]` appends the same rows after the masked summary. Each row is sampled once from `channels[]` plus the loaded providers and the plugin-home package directories (installation is directory evidence, never a config declaration) — the same snapshot the `plugin.channel_status.list` RPC returns, whose channel-level start failures ride in a separate snapshot-level `channelErrors` map rather than any account row: `type [account=<id>] installed=<installed|not_installed|load_failed> enabled=<true|false> configured=<true|false|unknown> verified=<unverified|verified@<ts>|failed@<ts>:<code>> connection=<unknown|connected|reconnecting|disconnected|conflict>`. `configured=unknown` means the provider has no derivation; `connection=unknown` and `verified=unverified` mean nothing has been observed yet — reading status never starts a channel or plugin, opens a connection, or triggers authentication.

The first time you run `xacpx start` or `xacpx run`, if there are no workspaces or plugins, the CLI asks whether to register the current directory as a workspace and lets you choose a built-in agent template. It then creates the initial Direct Thread through the normal `threads.create` path.

`workspace` can also be abbreviated as `ws`:

```bash
xacpx ws add
xacpx ws list
xacpx ws rm backend
```

## Plugin install and offline recovery

`xacpx plugin` manages both channel packages and workbench plugins. The same commands work when the Web UI will not boot, because they read and write `<xacpxHome>/plugins/registry.json` directly instead of asking the daemon to list plugins.

| Command | Description |
|------|------|
| `xacpx plugin list` | List registry entries with `enabled`, `disabled` or `error`, plus a `web-ui` marker. Legacy `config.json` plugins are listed too. |
| `xacpx plugin install <npm-spec\|local-path>` | Install through the same market path as Plugin Center. A path must point to a directory containing `xacpx-plugin.json`; a package spec may include an exact `@version`. |
| `xacpx plugin disable <id>` | Keep the package and files, write `enabled: false`, and hot-reload the plugin when the daemon is running. |
| `xacpx plugin enable <id>` | Write `enabled: true` and hot-reload it. |
| `xacpx plugin remove <id>` / `xacpx plugin uninstall <id>` | Unregister the plugin and remove an npm package. A local plugin's source directory and private runtime data stay unless you explicitly purge them. |
| `xacpx plugin remove <id> --purge` | Also delete a local plugin's source directory. Private runtime data is still kept. |
| `xacpx plugin remove <id> --purge-data` | Also delete `<coreHome>/plugin-data/<id>/`. Combine with `--purge` only when discarding the plugin completely. |
| `xacpx plugin data <id>` | Print the private data directory, whether it exists, file count, and total bytes without opening the database. |

```bash
# A white-screen rescue does not depend on the workbench or daemon
xacpx plugin list
xacpx plugin disable pomodoro
xacpx plugin remove pomodoro --purge
xacpx plugin data pomodoro
xacpx plugin remove pomodoro --purge --purge-data

# Install an official package, any npm spec, or a local directory
xacpx plugin install @ganglion/xacpx-channel-feishu
xacpx plugin install ./plugins/pomodoro
```

Every registry-backed install, enable, disable and remove tries a hot sync through the local Web RPC when the daemon is running. When it is stopped, the registry change is already on disk and applies on the next start. `install`, `add`, `remove` and `uninstall` also accept `--restart` / `--no-restart` where a restart still applies.

Open `http://127.0.0.1:7138/?safe=1` to skip every plugin frontend script and stylesheet while keeping Plugin Center available. Safe mode is the browser-side companion to the offline CLI path.

## Custom Web Shell CLI

`xacpx web` manages the replaceable Web frontend. It reads and writes `<coreHome>/web-shell.json` directly, so the commands work when the daemon is stopped or the custom page cannot boot. See [Custom Web Shell](./custom-web-shell.md) for the browser SDK, Web Components, Agent MCP tools, preview sandbox, and Relay account replacement API.

| Command | Description |
|------|------|
| `xacpx web status` | Print `mode`, `activeDir`, `previewDir`, `webHome`, and `updatedAt` as JSON. |
| `xacpx web use <dir>` | Activate a directory containing `index.html`. |
| `xacpx web use builtin` | Clear the custom activation and return to the built-in workbench. |
| `xacpx web preview <dir>` | Serve a directory at `/__preview/` without activating it. |
| `xacpx web reset` | Restore the built-in workbench without deleting custom source files. |
| `xacpx web scaffold <name> [--template minimal\|blank] [--activate] [--overwrite]` | Create `<coreHome>/web/<name>`. The default template is `minimal`; the new directory becomes the preview unless `--activate` is set. Existing directories are never overwritten unless `--overwrite` is explicit. |

```bash
xacpx web scaffold my-shell
xacpx web status
xacpx web preview <coreHome>/web/my-shell
xacpx web use <coreHome>/web/my-shell

# Recreate an existing scaffold only when its files may be replaced
xacpx web scaffold my-shell --overwrite

# Offline rescue: no Web UI or running daemon is required
xacpx web reset
```

The browser rescue routes `/?safe=1` and `/__rescue` always serve the built-in workbench. Custom HTML also has a 6-second startup heartbeat: if it throws or never calls `client.ready()`, xacpx redirects to `/?safe=1&webShellRollback=1&reason=...`.

## `orphans` CLI

```bash
xacpx orphans kill --confirm
```

This attempts fail-closed cleanup of durable Windows orphan records after operator review. It does not guess from a bare PID; records without handle-stable identity evidence require explicit recovery. There is no `xacpx session inspect/recover` command in the current CLI.

## `workspace` CLI

`xacpx workspace` maintains the `workspaces` config in `~/.xacpx/config.json` on your local machine. It's good for registering frequently used project directories in the terminal first, then referencing them directly in the Web workbench or a connected channel with `--ws <name>`.

| Command | Description |
|------|------|
| `xacpx workspace list` | List registered workspaces and their paths |
| `xacpx workspace add` | Register the current directory as a workspace, defaulting the name to the current directory name (normalized automatically) |
| `xacpx workspace add <name>` | Register the current directory under a specific name (normalized if it contains special characters) |
| `xacpx workspace add [name] --raw` | Keep the original name (including spaces, etc.); later commands must quote it |
| `xacpx workspace rm <name>` | Remove a specific workspace (refused while the daemon is running) |

Common usage:

```bash
cd /absolute/path/to/backend
xacpx workspace add backend

cd /absolute/path/to/frontend
xacpx ws add frontend

xacpx ws list
xacpx ws rm frontend
```

Once registered, use it in the Web workbench, or create a Thread from a connected channel:

```text
/thread new session my-project
```

Note: `workspace add` always registers the **directory the terminal is currently in**. Without a name, it uses the current directory name as the workspace name. Names containing spaces, Chinese characters, etc. are normalized automatically to `[a-zA-Z0-9._-]+` (for example, the directory `My Project` is saved as `My-Project`), with `-2`, `-3` appended on collisions. To keep the original name, add `--raw`; afterwards `xacpx workspace rm` and `--ws <name>` need quoting, for example `xacpx workspace rm "My Project"`.

If a nonblank name loses all characters during normalization (for example, `测试项目`), its generated name is `workspace-<8hex>`, derived consistently from the trimmed original input. Different names can still collide, so the existing numeric suffix allocation also applies. Registered workspace names and directory paths are not renamed. The CLI surface is `workspace list`, `workspace add`, and `workspace rm`; renaming a workspace is a Web/`workspaces.mutate` operation.

`workspace rm` refuses while the daemon is running or its state is indeterminate: the daemon keeps its own config snapshot, and the terminal CLI has no control-IPC route to remove a live workspace. Stop the daemon first, or remove it through the Web workbench / `workspaces.mutate` RPC. Even with the daemon stopped, removal refuses while SQLite still has Threads or profiles referencing the workspace; delete or move those first.

## `agent` CLI

`xacpx agent` maintains the `agents` config in `~/.xacpx/config.json` on your local machine; `agents` is an equivalent alias.

| Command | Description |
|------|------|
| `xacpx agent list` | List registered agents |
| `xacpx agent templates` | List the built-in templates you can add |
| `xacpx agent add <name>` | Add an agent from a built-in template, e.g. `kimi`, `opencode`, `pool` |
| `xacpx agent rm <name>` | Remove a specific agent |

Common usage:

```bash
xacpx agent templates
xacpx agent add kimi
xacpx agents list
xacpx agent rm kimi
```

The current built-in templates cover every driver xacpx knows how to launch (plus `hermes`, launched via xacpx's bundled ACP shim):

```text
codex, claude, ante, pi, openclaw, gemini, cursor, copilot, droid,
deepseek-harness, factory-droid, factorydroid, goose, grok-build,
hermes, iflow, kilocode, kimi, kiro, mcode, mux, octomind, omp,
opencode, pool, qoder, qwen, reasonix, trae, zeroclaw
```

Most templates only write `driver`. xacpx supplies exact npx pins for the managed `codex` and `claude` adapters; other launch commands come from the launch table in `src/acp/agent-registry.ts`. For example, `xacpx agent add kimi` saves `{ "driver": "kimi" }`. `hermes` is not in that table, so xacpx injects a bundled ACP shim command at spawn time (nothing extra is written to config; see [config-reference.md](./config-reference.md) for details). `omp` and `reasonix` are also absent from the upstream table, but their native CLIs speak ACP via `<bin> acp`, so xacpx launches them directly. For config fields see [config-reference.md](./config-reference.md).

## `adapter` CLI

Codex and Claude adapters are downloaded through npm's exec cache at runtime, so they do not increase xacpx's installed dependency size. xacpx nevertheless owns an exact tested default for each package instead of accepting a moving upstream range.

```bash
xacpx adapter list                 # local-only; no registry request
xacpx adapter check               # compare both effective pins with npm latest
xacpx adapter check codex
xacpx adapter update codex        # opt in to latest after an ACP initialize probe
xacpx adapter update --all        # all probes must pass before one config write
xacpx adapter set codex 1.1.2     # exact semver only; verifies before saving
xacpx adapter reset codex         # remove local override; use release default
xacpx adapter registry            # show effective registry and its source
xacpx adapter registry set https://npm.company.example/repository/npm-group/
xacpx adapter registry reset      # return to the public npm registry
```

`set` and `update` use a package/bin allowlist and structured process arguments. A candidate must exist in npm and answer a real ACP protocol-version-1 `initialize` request before `transport.adapterVersions` is written. If any `update --all` probe fails, none of its candidates are saved. Changes are never applied automatically at daemon startup; after a successful mutation, run `xacpx restart`.

The adapter registry defaults to `https://registry.npmjs.org/`, independently of both the machine's generic npm registry and an existing `@agentclientprotocol:registry` scope mapping. It is used consistently for latest-version queries, exact-version checks, verification downloads, and runtime `npx` launches. Set a company registry only if it proxies or hosts `@agentclientprotocol/codex-acp` and `@agentclientprotocol/claude-agent-acp`. Registry authentication stays in npm's scoped `.npmrc`; credentials in the URL are rejected.

## `doctor`

```bash
xacpx doctor
xacpx doctor --verbose
xacpx doctor --smoke
xacpx doctor --smoke --agent codex --workspace backend
xacpx doctor --fix
```

Notes:

- `--verbose` expands the details of each check
- `--smoke` additionally runs a minimal real transport-level prompt check
- `--agent` / `--workspace` only affect `--smoke`
- Without `--smoke`, the related checks show as `SKIP`
- `--fix` applies the two safe local repairs exposed by doctor (runtime directory permissions, stale daemon lock) and re-checks; everything else is report-only — see [doctor-command.md](./doctor-command.md)

## `update`

`xacpx update` checks for and installs new versions of xacpx itself and your installed channel plugins.

```bash
xacpx update            # interactive: pick what to update
xacpx update --all      # update everything (core + all plugins) non-interactively
xacpx update <name>     # update a single target (the core, or a specific plugin package)
```

Notes:

- When plugins are installed, the bare `xacpx update` is interactive and lets you choose which targets to update.
- In a non-interactive environment, updating the core or plugins needs explicit confirmation: use `xacpx update --all`, or name the target with `xacpx update <name>`.
- `update` covers the core package and channel plugins; to manage a single plugin's version directly, see `xacpx plugin update <name>` ([plugin-development.md](./plugin-development.md)).
- After updating, run `xacpx restart` so a running daemon loads the new version.
- The legacy `weacpx-compat` package has been removed. Install `@ganglion/xacpx` and the channel plugins you need directly.

## `auto-update`

`xacpx auto-update` manages the daemon's idle auto-update policy in `config.json` (`autoUpdate` section). It is off by default, and writes take effect on the daemon's next poll round — no restart needed. Other config fields in the same file are preserved.

```bash
xacpx auto-update status                          # saved policy + daemon liveness/runtime notes
xacpx auto-update enable                        # allow idle updates (still gated by runtime/busy/window policy)
xacpx auto-update enable --window 03:00+2h      # only between 03:00 and 05:00 local time (wraps past midnight)
xacpx auto-update disable                       # always available, including on unsupported runtimes
```

Notes:

- `--window` takes `HH:00+Hh` (start hour 0-23, length 1-24 hours). Without it, a previously saved window/quiet period stays as-is.
- `status` always shows the saved config and daemon liveness/PID, and is read-only (it never creates a missing config). The daemon's running version, runtime kind and block reason are shown as unavailable: there is no local CLI-to-daemon channel, and they are never guessed from this CLI's own build. A failed daemon query is reported as indeterminate, not stopped.
- Enabling only flips the policy switch: the daemon still refuses to update on dev/unsupported runtimes, while busy, outside the window, or in backoff. `disable` never depends on runtime support.
