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
| `xacpx channel list\|show\|add\|rm\|enable\|disable\|login\|logout [--account <id>]` | Manage channels; `--account <id>` targets one bot when several share a channel (multi-bot) |
| `xacpx channel login weixin` | Pair the optional WeChat channel by QR code |
| `xacpx channel logout weixin` | Clear the saved WeChat login |
| `xacpx plugin list\|add\|update\|remove\|enable\|disable\|doctor\|known` | Manage plugins: list/install/update/remove, toggle, run `doctor`, or list official packages with `known` |
| `xacpx plugin add @ganglion/xacpx-channel-weixin && xacpx channel add weixin && xacpx channel login weixin` | Install, add, and pair the optional WeChat channel |
| `xacpx plugin add @ganglion/xacpx-channel-feishu && xacpx channel add feishu` | Install and add the Feishu channel; prompts for Feishu app credentials |
| `xacpx plugin add @ganglion/xacpx-channel-yuanbao && xacpx channel add yuanbao` | Install and add the Yuanbao channel; prompts for Yuanbao appKey/appSecret |
| `xacpx channel add web --port 8080` | Persist an explicit Web channel config; accepts `--host`, `--port`, `--token`, `--no-terminal`, and overrides the automatic default |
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
| `xacpx session inspect <alias>` | Inspect the physical worker fence, generation, containment, and aliases sharing it |
| `xacpx session recover <alias> --expected-generation <generation> [--accept-legacy-orphan-risk]` | Recover an offline worker fence after checking ownership evidence |
| `xacpx workspace list` | List workspaces registered on this machine |
| `xacpx workspace add [name] [--raw]` | Register the current directory as a workspace; without `name`, uses the current directory name, and names with special characters are normalized automatically |
| `xacpx workspace rm <name>` | Remove a workspace |
| `xacpx later list` / `xacpx lt list` | List this machine's pending scheduled tasks in the terminal |
| `xacpx later cancel <id>` / `xacpx lt cancel <id>` | Cancel a pending scheduled task in the terminal |

The first time you run `xacpx start` or `xacpx run`, if there are no sessions, workspaces, or plugins, the CLI asks whether to register the current directory as a workspace and lets you choose a built-in agent template; after the service starts, it creates the initial session through the normal session-creation flow.

`workspace` can also be abbreviated as `ws`:

```bash
xacpx ws add
xacpx ws list
xacpx ws rm backend
```

## `session` recovery CLI

```bash
xacpx session inspect backend
xacpx session recover backend --expected-generation <generation-from-inspect>
xacpx session recover backend --expected-generation <generation-from-inspect> --accept-legacy-orphan-risk
```

Stop the running foreground or background runtime before recovery. `recover` holds the runtime consumer lock and refuses while another runtime owns it. `inspect` is a point-in-time read. Both commands resolve the alias through the configured session transport and display the physical fence key and any other aliases sharing that fence; recovery affects that shared physical target.

Recovery requires the exact inspected generation and a proven-gone worker identity, including discharged and spooled fences. Spooled fences also require readable residual records with none pending for that generation. Any Windows fence carrying Job evidence requires the canonical generation Job to be empty or absent and the supervisor to be provably gone; an attested admitted fence also requires its worker gone. A supervisor is only authorized to create its Job after the host has persisted its birth, so a claim with no recorded supervisor can never have acted, while a recorded supervisor that is still alive blocks recovery even if the Job is absent. Active or unknown evidence refuses recovery. Recovery is Windows-only: POSIX runtimes discharge their fences through the process-group gate. Claims without a Job name remain automatic-only.

This CLI is not needed while the runtime is up: the online delete/close path applies the same proof from the quiescence probe and discharges the fence itself — a stale `claiming`/`owned` fence on a proven-gone owner, and a stale `admitted` fence once the supervisor is provably gone and the generation's Job is empty or absent (an attested record also needs its worker birth gone). Live, unknown, or Job-evidence-free records keep refusing there, which is when `recover` applies.

Legacy admitted fences without Job evidence require `--accept-legacy-orphan-risk`, a proven-gone worker identity, and readable residual records with none pending. This explicitly accepts the risk that descendants outlived the recorded worker. The flag does not override live workers, unknown identities, malformed residual evidence, or incomplete Job containment proof.

The commands use the runtime's normal fence directory settings. `--fence-dir <path>` overrides the fence directory; `--durable-dir <path>` selects its `worker-fences` child. Recovery writes an exclusive backup preserving the fence bytes and a separate JSON audit file before changing the fence. The audit records an attempt first and records `applied` only after retirement succeeds. Keep both files for diagnosis.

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

Once registered, you can use it directly in the Web workbench or a connected channel:

```text
/ss codex --ws backend
/ss new claude --ws frontend
```

Note: `workspace add` always registers the **directory the terminal is currently in**. Without a name, it uses the current directory name as the workspace name. Names containing spaces, Chinese characters, etc. are normalized automatically to `[a-zA-Z0-9._-]+` (for example, the directory `My Project` is saved as `My-Project`), with `-2`, `-3` appended on collisions. To keep the original name, add `--raw`; afterwards `xacpx workspace rm`, `/ws rm`, and `--ws <name>` all need quoting, for example `xacpx workspace rm "My Project"`.

If a nonblank name loses all characters during normalization (for example, `测试项目`), its generated name is `workspace-<8hex>`, derived consistently from the trimmed original input. Different names can still collide, so the existing numeric suffix allocation also applies. Registered workspace names and directory paths are not renamed.

`workspace rm` refuses to run while the xacpx daemon is running (or its state is indeterminate). The daemon keeps its own config snapshot and session bindings, and this terminal CLI has no control-IPC route to remove a workspace, so writing `config.json` behind it can race a live delegation. Use `/workspace rm` in the console or the Control API, or run `xacpx stop` first. Even with the daemon stopped, it refuses if `state.json` still contains sessions or worker bindings that reference the workspace; remove those through the daemon first.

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

Most templates only write `driver`. xacpx supplies exact npx pins for the managed `codex` and `claude` adapters; other launch commands come from the launch table in `src/acp/agent-registry.ts`. For example, `/agent add kimi` saves `{ "driver": "kimi" }`. `hermes` is not in that table, so xacpx injects a bundled ACP shim command at spawn time (nothing extra is written to config; see [config-reference.md](./config-reference.md) for details). `omp` and `reasonix` are also absent from the upstream table, but their native CLIs speak ACP via `<bin> acp`, so xacpx launches them directly. For config fields see [config-reference.md](./config-reference.md).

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
- `--fix` applies safe local repairs (runtime dir permissions, stale locks, invalid state records) and re-checks; state-mutating repairs are withheld while the daemon runs — see [doctor-command.md](./doctor-command.md)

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
