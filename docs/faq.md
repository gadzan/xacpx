# FAQ

## Do I need WeChat or another message channel?

No. The local Web workbench is bundled and starts automatically — no channel or Relay Hub is required:

```bash
npm i -g @ganglion/xacpx
xacpx start
```

Open `http://127.0.0.1:7138`. WeChat, Feishu, Yuanbao and Discord are optional plugins; see [channel-management.md](./channel-management.md).

## How do I change the Web port or disable the default UI?

Use `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override. Set `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection, or persist an explicit `web` channel with `xacpx channel add web --port ...`. Explicit `web` configuration always wins; `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }` disables it persistently.

## Do I need to install `acpx`?

No. xacpx drives agents directly through its own native ACP runtime. Some historical config keys and paths still carry the `acpx` name, but there is no external `acpx` CLI or dependency in the execution path.

## How do I use agents on another machine?

Run a Relay Hub, connect each machine with the Relay channel plugin, and open the Web workbench. It lists every connected instance and lets a Thread run on the machine you choose. See [relay-module.md](./relay-module.md) and [channel-management.md](./channel-management.md).

## What if Thread creation fails?

If creating a Thread fails in the Web workbench or a connected channel, the most common cause is not a wrong `xacpx` command format, but that the agent itself could not start in that directory.

Run the doctor probe, which reports the real cause (missing binary, missing credentials, wrong cwd, permission policy):

```bash
xacpx doctor --smoke --agent codex --workspace backend --verbose
```

It also helps to confirm that the agent works on its own in that directory — start it once from a terminal (for example `codex`) and sign in. Then create a Thread with `/thread new session <title>` or from the Web sidebar.

## How do I change the model, effort, or machine?

In the Web workbench use the Thread switch control. From chat:

```text
/model <modelId>
/effort <level>
/switch <agent> [model] [effort]
/switch cancel
```

A model or effort change keeps the current execution machine. Moving to another machine uses the machine field in the Web switch control (`threads.switch.set` with an explicit `executionInstanceId`).

## What happened to `/mode`, `/permission`, and `/later`?

The current kernel does not register those commands. Model and effort control are `/model` and `/effort`; permissions are configured with `transport.permissionMode` / `transport.permissionPolicy` or answered through Thread interactions; `/later` is replaced by `/schedule` (`list`, `once`, `every`, `cron`, `delete`, `toggle`).

## Why does an adapter download fail with npm E404?

`E404` usually means the selected registry does not contain or proxy the `@agentclientprotocol` adapter packages. New xacpx releases default managed adapter operations to the public npm registry, independently of the machine's generic or scope-specific company npm registry. Inspect the effective value with:

```bash
xacpx adapter registry
```

To use the public registry explicitly:

```bash
xacpx adapter registry set https://registry.npmjs.org/
xacpx restart
```

If company policy requires a private registry, ask its administrator to proxy or allowlist the `@agentclientprotocol` scope, then configure that registry with `xacpx adapter registry set <url>`. Put any registry-scoped token in `.npmrc`; xacpx rejects credentials embedded in the URL. `xacpx adapter check` is a quick way to verify that both managed packages are visible before creating another Thread.
