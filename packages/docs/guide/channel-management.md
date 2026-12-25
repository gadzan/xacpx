# Channel Management

## Overview

xacpx can run the local Web workbench and multiple optional chat channels at the same time. Each channel receives incoming messages from a different surface and routes them to your agent sessions. Channel configuration is stored in `~/.xacpx/config.json` under the `channels[]` array. Use the CLI to manage channels — editing the JSON directly is supported but not recommended for day-to-day changes.

## Plugin channels

Every channel type is a plugin with the same runtime boundary:

- `web` — Local Web workbench, provided by `@ganglion/xacpx-channel-web`. The default local interface.
- `weixin` — WeChat channel, provided by `@ganglion/xacpx-channel-weixin`, authenticated via QR code scan. See [WeChat Channel](/plugins/weixin).
- `feishu` — Provided by `@ganglion/xacpx-channel-feishu`. Configured with a Feishu self-built application's App ID and App Secret. See [Feishu Channel](/plugins/feishu).
- `yuanbao` — Provided by `@ganglion/xacpx-channel-yuanbao`. Configured with `appKey` and `appSecret`; includes built-in Yuanbao request signing and WebSocket gateway. See [Yuanbao Channel](/plugins/yuanbao).
- `discord` — Provided by `@ganglion/xacpx-channel-discord`. Configured with a Discord **Bot Token** and the Gateway; the bot is installed into a server rather than QR-paired. See [Discord Channel](/plugins/discord).
- `relay` — Provided by `@ganglion/xacpx-channel-relay`, connecting this machine to a multi-machine Web workbench.

Third-party channels can be distributed as external npm plugin packages.

A fresh config starts with `channels: []`. Because `@ganglion/xacpx` ships `@ganglion/xacpx-channel-web`, `xacpx start` / `xacpx run` inject the local Web workbench automatically in memory at `http://127.0.0.1:7138`; `start` / `run` / `status` print the effective address. Add messaging plugins only when you want another entry point.

## Channel identities

xacpx currently allows one instance per channel type. The channel `id` must equal the `type` — for example `weixin`, `feishu`, `yuanbao`, or `discord`. Configuring two instances of the same type (e.g. `{ "id": "feishu-review", "type": "feishu" }`) is rejected at startup.

To run multiple bots within a single channel type, use the multi-account (`--account`) feature described in the sections below.

## Add a channel

### Local Web workbench

The Web workbench is bundled with `@ganglion/xacpx`; there is no separate plugin step:

```bash
npm i -g @ganglion/xacpx
xacpx start
```

Open `http://127.0.0.1:7138`, or use `xacpx run` for foreground mode. The automatic channel exists only when no explicit `web` channel is configured and is never persisted.

Use `XACPX_DEFAULT_WEB_PORT=<port>` for a temporary port, or `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection for one process:

```bash
XACPX_DEFAULT_WEB_PORT=8080 xacpx start
XACPX_NO_DEFAULT_WEB=1 xacpx start
```

Persist an explicit `web` channel to customize the address or enable the terminal (choose one):

```bash
# choose the explicit config that fits
xacpx channel add web --port 8080
xacpx channel add web --host 192.168.1.20 --token <secret>
xacpx channel add web --no-terminal
xacpx restart
```

A non-loopback host requires `--token` and must be the browser-reachable address, not `0.0.0.0`. Explicit `web` configuration always wins over the automatic default. To disable Web persistently:

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

### WeChat

WeChat is provided by the optional `@ganglion/xacpx-channel-weixin` plugin:

```bash
xacpx plugin add @ganglion/xacpx-channel-weixin
xacpx channel add weixin
xacpx channel login weixin
xacpx restart
```

`xacpx channel login weixin` prints a QR code; scan it with WeChat to pair. The top-level `xacpx login` / `xacpx logout` commands have been removed, along with the legacy `weacpx-compat` package. To reset pairing without removing the channel:

```bash
xacpx channel logout weixin
xacpx channel login weixin
```

To remove the channel and its credentials:

```bash
xacpx channel rm weixin
xacpx channel add weixin
xacpx channel login weixin
```

### Feishu

Feishu is provided by the plugin package `@ganglion/xacpx-channel-feishu`. Install the plugin first, then add the channel:

```bash
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx channel add feishu
```

The interactive prompt is recommended to avoid leaving `appSecret` in shell history:

```text
Feishu appId:
Feishu appSecret:
```

For scripted or non-interactive environments, pass flags directly:

```bash
xacpx channel add feishu \
  --app-id cli_xxx \
  --app-secret your_secret \
  --domain feishu \
  --require-mention true
```

Flag reference:

| Flag | Values | Default | Description |
|---|---|---|---|
| `--domain` | `feishu` \| `lark` | `feishu` | Use `feishu` for Feishu, `lark` for Lark. |
| `--require-mention` | `true` \| `false` | `true` | When `true`, group messages require an @-mention of the bot before xacpx processes them. Set `false` to process all group messages (use carefully). |

**Prerequisites for the Feishu app:**
- Enable bot capability.
- Add the bot to the target DM or group.
- Grant the app permission to send and receive messages, then publish it to the applicable audience.

### Yuanbao

Yuanbao is provided by the plugin package `@ganglion/xacpx-channel-yuanbao`:

```bash
xacpx plugin add @ganglion/xacpx-channel-yuanbao
xacpx channel add yuanbao --app-key <key> --app-secret <secret>
xacpx restart
```

Optional flags:

```bash
xacpx channel add yuanbao \
  --app-key yb_xxx \
  --app-secret your_secret \
  --bot-id bot_123 \
  --require-mention true \
  --ws-url wss://bot-wss.yuanbao.tencent.com/wss/connection \
  --api-domain bot.yuanbao.tencent.com
```

If a `type: "yuanbao"` entry is in config but the plugin is not installed, the daemon prints:

```text
Channel yuanbao requires a plugin: xacpx plugin add @ganglion/xacpx-channel-yuanbao
```

### Discord

Discord is provided by the plugin package `@ganglion/xacpx-channel-discord`. Unlike WeChat (QR login) or Feishu/Yuanbao (platform credentials), Discord has **no login/pairing flow**: create a bot in the Discord Developer Portal, put its **Bot Token** into xacpx, and install the bot into a server. The plugin keeps one Gateway connection per token.

```bash
xacpx plugin add @ganglion/xacpx-channel-discord
xacpx channel add discord        # the token is read from a secret prompt
xacpx restart
```

Two things people miss: **Message Content Intent** must be enabled in the Portal (otherwise Discord closes the Gateway with `4014`), and access control compares **snowflake IDs**, so enable Developer Mode and copy your User ID before setting `--dm-policy` / `--guild-policy`. Do not grant the bot Administrator. The full behavior reference is the package README (`packages/channel-discord/README.md`), and the end-to-end walkthrough is `docs/channel-management.md` in the repository.

## List channels

```bash
xacpx channel list
```

Inspect a specific channel (secrets are always redacted as `***`):

```bash
xacpx channel show feishu
```

The `channel` command can be abbreviated as `ch`:

```bash
xacpx ch list
xacpx ch show feishu
```

## Update channel settings

To change a channel's credentials or options, remove and re-add the channel:

```bash
xacpx channel rm feishu
xacpx channel add feishu --app-id cli_new --app-secret new_secret
xacpx restart
```

### Multi-account (Feishu)

A single `feishu` channel can host multiple bots, each with its own App ID and App Secret. Incoming messages are routed per-bot. ChatKeys take the form `feishu:<accountId>:<chatId>`.

```bash
# Add the first bot (creates the feishu channel automatically)
xacpx channel add feishu --account main \
    --app-id cli_main --app-secret secret_main

# Add a second bot
xacpx channel add feishu --account ops \
    --app-id cli_ops --app-secret secret_ops --require-mention false

# Inspect one account (appSecret redacted)
xacpx channel show feishu --account ops

# Temporarily take a bot offline without removing it
xacpx channel disable feishu --account ops
xacpx channel enable  feishu --account ops

# Remove a bot; when the last enabled account is removed the whole feishu channel is deleted
# (only allowed if another enabled channel remains)
xacpx channel rm feishu --account ops
```

**Migration from single-bot config:** The first `xacpx channel add feishu --account <id>` automatically migrates a flat `appId/appSecret` config into `accounts.default = {...old per-bot fields}` and adds the new account alongside it.

Fields that stay at the top level (shared across accounts): `textMessageFormat`, `dedupTtlMs`, `dedupMaxEntries`, `defaultAccount`.

Fields moved into `accounts.default`: `appId`, `appSecret`, `domain`, `requireMention`, `dmPolicy`, `groupPolicy`, `allowFrom`, and any unrecognized fields.

> **Changing `defaultAccount` breaks existing chatKeys.** `channel_threads` rows keep chatKey prefixes like `feishu:default:oc_xxx`. If you rename the default account without keeping an `accounts.default` alias, existing Threads fail with "feishu account 'default' is not started". Recommended: always keep `accounts.default` as a stable alias, or delete the old binding and bind the chat to a new Thread.

**Manual JSON equivalent:**

```jsonc
{
  "channels": [{
    "id": "feishu",
    "type": "feishu",
    "enabled": true,
    "options": {
      "defaultAccount": "main",
      "domain": "feishu",
      "requireMention": true,
      "accounts": {
        "main":   { "appId": "cli_main",   "appSecret": "secret_main" },
        "review": { "appId": "cli_review", "appSecret": "secret_review", "requireMention": false }
      }
    }
  }]
}
```

**DM/Group admission policy (Feishu):**

To restrict which senders a bot accepts, configure `dmPolicy` and `groupPolicy` per account. The default (`open`) matches historical behavior — any sender is accepted.

```jsonc
{
  "accounts": {
    "main": {
      "appId": "cli_main",
      "appSecret": "secret_main",
      "dmPolicy": "open",
      "groupPolicy": "open"
    },
    "ops": {
      "appId": "cli_ops",
      "appSecret": "secret_ops",
      "dmPolicy": "allowlist",
      "groupPolicy": "allowlist",
      "allowFrom": ["ou_admin1", "ou_admin2"]
    }
  }
}
```

| Field | Values | Description |
|---|---|---|
| `dmPolicy` | `open` (default), `allowlist`, `disabled` | DM admission. `allowlist` only accepts senders in `allowFrom`. `disabled` drops all DMs. |
| `groupPolicy` | `open` (default), `allowlist`, `disabled` | Group admission. `requireMention` still applies independently after policy passes. |
| `allowFrom` | array of `open_id` strings | Active when policy is `allowlist`. `"*"` accepts any sender with an `open_id`. Must not be empty when policy is `allowlist`. |

Rejected messages are silently dropped (no reply is sent). They are logged at `~/.xacpx/runtime/app.log` under `feishu.message.policy_denied` with fields `accountId`, `messageId`, `chatType`, `senderOpenId`, and `reason` (`dm_disabled`, `group_disabled`, `sender_not_allowlisted`, `missing_sender_id`).

### Multi-account (Yuanbao)

Yuanbao supports multiple bots in the same channel, with CLI usage identical to Feishu's `--account` flag:

```bash
# Add the first bot
xacpx channel add yuanbao --account main \
    --app-key yb_main --app-secret secret_main

# Add a second bot
xacpx channel add yuanbao --account ops \
    --app-key yb_ops --app-secret secret_ops --require-mention false

xacpx channel show yuanbao --account main
xacpx channel disable yuanbao --account ops
xacpx channel enable  yuanbao --account ops
xacpx channel rm yuanbao --account ops
```

ChatKeys take the form `yuanbao:<accountId>:<chatType>:<target>` where `chatType` is `direct` or `group`.

> **Changing `defaultAccount`** carries the same chatKey-routing caveat as Feishu. Keep `accounts.default` as an alias to avoid breaking existing Threads.

## Remove a channel

```bash
xacpx channel rm feishu
xacpx restart
```

xacpx will refuse to remove or disable the last enabled channel — the daemon must always have at least one message entry point.

## Restart after changes

Channel configuration changes take effect only after a daemon restart:

```bash
xacpx restart
```

Some subcommands accept `--restart` or `--no-restart` to control this behavior at the time of the change:

```bash
xacpx channel add feishu --restart      # add and restart immediately
xacpx channel add feishu --no-restart   # add now, restart manually later
```

If you want to run Feishu only (without waiting for a WeChat QR scan on each startup):

```bash
xacpx channel disable weixin
xacpx restart
```

## Common patterns

**Switch from WeChat-only to Feishu-only:**

```bash
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx channel add feishu --app-id cli_xxx --app-secret your_secret
xacpx channel disable weixin
xacpx restart
```

**Run WeChat and Feishu simultaneously:**

```bash
xacpx channel login weixin             # authenticate WeChat first
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx channel add feishu --app-id cli_xxx --app-secret your_secret
xacpx restart
```

**Full plugin lifecycle (install → upgrade → uninstall):**

```bash
# Install
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx plugin doctor
xacpx channel add feishu
xacpx restart

# Upgrade
xacpx plugin update @ganglion/xacpx-channel-feishu
xacpx plugin doctor
xacpx restart

# Temporarily disable without uninstalling
xacpx plugin disable @ganglion/xacpx-channel-feishu
xacpx restart

# Uninstall
xacpx channel rm feishu
xacpx plugin remove @ganglion/xacpx-channel-feishu
xacpx restart
```

**Troubleshoot a channel not activating after being added:**

```bash
xacpx restart
xacpx status
xacpx channel list
xacpx channel show feishu
```

**Group messages not getting a response (Feishu):**

If `requireMention` is `true`, group messages must @-mention the bot. Confirm the setting:

```bash
xacpx channel show feishu
```

To remove the @-mention requirement:

```bash
xacpx channel rm feishu --no-restart
xacpx channel add feishu --require-mention false
xacpx restart
```

**Plugin management commands:**

```bash
xacpx plugin list
xacpx plugin update @ganglion/xacpx-channel-feishu --version 0.3.0
xacpx plugin update --all
xacpx plugin disable @ganglion/xacpx-channel-feishu
xacpx plugin enable  @ganglion/xacpx-channel-feishu
xacpx plugin remove  @ganglion/xacpx-channel-feishu
xacpx plugin doctor
xacpx plugin doctor @ganglion/xacpx-channel-feishu
```

Run `xacpx plugin doctor` after every install or upgrade before restarting the daemon. It validates API version compatibility, detects type conflicts between plugins, and flags missing or broken packages.

**Stored-token verification (IM-018):** the daemon exposes `plugin.channel_status.verify`, an explicit per-account auth check answering "do the credentials stored on this machine still authenticate?" — Discord via the REST bot-identity read, Feishu via its bot ping. It sends nothing, opens no extra Gateway session, and changes no start/stop state; outcomes are `verified` / `auth_rejected` / `timeout` / `network_unreachable` / `cancelled`, and a cancelled check never overwrites the previous verdict. Dropping the request does not stop a probe — pass an `operationId` and cancel it explicitly with `plugin.channel_status.cancel` on the same instance. `verified` proves credentials only: Discord shows `connected` solely from its live client's readiness, and Feishu stays `unknown` (no observable ready event); channel startup itself never records a verification verdict.

**Credential save (IM-043):** `plugin.channel_status.save_credentials` writes a sparse credential patch (`{ type, accountId?, credentials }`; null/empty values keep the stored value) to this machine's config through the same locked store as the CLI — new channels/accounts land disabled, existing enable flags are preserved, and validation failures persist nothing. The response echoes no credential value (booleans or a desensitized error code only), and Hub/local transports plus their logs have been verified to carry none either. Saving never starts or enables a channel and never network-verifies; a save is immediately visible to status/verify reads in the same runtime. Weixin (login-based) and web/relay boundaries report `unsupported-channel`.

**Enable/disable switch (IM-051):** `plugin.channel_status.set_enabled` (`{ type, enabled, accountId? }`) flips the channel-level or per-account config switch through the same locked store — atomically, with no daemon restart, no network start/stop, and no deletion of stored credentials or Weixin account files. The last enabled channel/account cannot be switched off; enabling an unconfigured or invalid-config entry is refused without writing. The toggle is immediately visible to status and verify in the same runtime, so save → enable → list/verify works end to end without a restart. Weixin enable requires a paired account file; web/relay report `unsupported-channel`.

**Secret storage note:** `appSecret` values are stored in `~/.xacpx/config.json`. Prefer the interactive `xacpx channel add` prompt, avoid passing `--app-secret` on shared terminals or in CI logs, and never commit a real `config.json` to git.

For the full configuration schema, see [Configuration](/reference/configuration).
