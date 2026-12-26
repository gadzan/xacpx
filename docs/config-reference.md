# xacpx Configuration Reference

`~/.xacpx/config.json` is xacpx's main configuration file.

Conversation state is not stored here. Threads, Turns, members, events, and receipts live in `~/.xacpx/xacpx.sqlite`; this file keeps process, agent, workspace, channel, plugin, and remote-execution settings. Group routing and collaboration are Thread policy (`policies.update`), not daemon-wide config.

If you want to manage the local Web workbench or optional message channels, see [`docs/channel-management.md`](./channel-management.md). Change settings in the Web workbench or edit this file and restart the daemon.

## Full Example

```json
{
  "language": "zh",
  "transport": {
    "type": "acpx-bridge",
    "permissionMode": "approve-all",
    "nonInteractivePermissions": "deny",
    "adapterRegistry": "https://registry.npmjs.org/",
    "adapterVersions": {
      "codex": "2.2.2",
      "claude": "0.107.2"
    }
  },
  "logging": {
    "level": "info",
    "maxSizeBytes": 2097152,
    "maxFiles": 5,
    "retentionDays": 7,
    "perf": {
      "enabled": false,
      "maxSizeBytes": 5242880,
      "maxFiles": 3,
      "retentionDays": 7
    }
  },
  "channel": {
    "replyMode": "verbose"
  },
  "channels": [],
  "plugins": [],
  "agents": {
    "codex": {
      "driver": "codex"
    },
    "claude": {
      "driver": "claude"
    }
  },
  "workspaces": {
    "backend": {
      "cwd": "/absolute/path/to/backend",
      "description": "backend repo"
    }
  }
}
```

---

## `language`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `language` | `"en"` \| `"zh"` | 否 | 选择 xacpx 运行时输出（聊天回复、CLI 输出、内核提示词等）的语言；缺省时按系统 locale 推断：先看 `$LC_ALL`/`$LC_MESSAGES`/`$LANG`，再回退到系统 locale（`zh*` → 中文，否则英文）；没有聊天命令可改，需编辑配置并重启 daemon |

> **Windows 提示**：`cmd.exe`/PowerShell 默认不设置 `LANG` 等 POSIX 环境变量，自动探测改为读取系统 locale（经 `Intl`，可识别中文 Windows）。若自动结果不准，直接在 `config.json` 中写 `"language": "zh"` 并重启 daemon。

---

## `transport`

How xacpx runs agent sessions. A turn always goes through the in-process native ACP runtime: `RuntimeEngine` → `RuntimeSession` → your ACP Agent. The `acpx-bridge` config key is a historical name; there is no bridge subprocess, runtime worker, external `acpx` CLI, or dependency in the execution path.

| Field | Type | Required | Description |
|------|------|------|------|
| `type` | `"acpx-bridge"` | No | The only supported topology; defaults to `"acpx-bridge"`. A config still holding the removed `"acpx-cli"` value is migrated on load, not rejected |
| `sessionInitTimeoutMs` | `number` | No | Maximum time for one ACP session ensure, in milliseconds. On expiry the attempt fails with `RUNTIME_SESSION_INIT_TIMEOUT` and the half-started session is shut down. Defaults to `120000` (2 minutes) |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | No | Host permission baseline, defaults to `"approve-all"`. New chat threads persist the per-thread `auto` gear instead (see the Runtime Permission doc, thread gears section); this host tuple only baselines sessions without a thread gear (headless, smoke, direct tool surfaces) and is never rewritten for existing threads |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | No | Permission policy for non-interactive scenarios, defaults to `"deny"`. `"fail"` makes the runtime refuse to start a session rather than answering a permission request without a human |
| `permissionPolicy` | `string` | No | Permission policy as inline JSON or a readable file path; parsed by xacpx itself. Omit to disable |
| `turnIdleTimeoutSeconds` | `number` | No | Inactivity watchdog for in-flight Turns. When no streamed agent activity arrives for this many seconds, the runtime cancels the Turn and fails it with `RUNTIME_TURN_IDLE_TIMEOUT` (`turn idle timeout after Ns`). The timer resets on every streamed event, so a long but active Turn is unaffected; a single silent tool call can still trip it. Defaults to `600`; `0` disables the watchdog |
| `preferLocalAgents` | `boolean` | No | Prefer a locally-installed native agent CLI over the managed `npx -y <pkg>` adapter pin when one is on `PATH` (currently `opencode`, `kilocode`, plus the local-fallback drivers `reasonix` and `omp`). Avoids a per-cold-start npm-registry fetch — faster and immune to network blips (e.g. `ECONNRESET` during agent init). Defaults to `true`; set `false` to always use the pinned adapter. A per-agent `command` override still takes precedence |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | No | Local exact-version overrides for xacpx-managed ACP adapters. Values must be exact semver versions, not ranges or tags. Omitted entries use xacpx's tested defaults (`codex` `2.2.2`, `claude` `0.107.2` in this release). Prefer the `xacpx adapter` CLI below over editing this object by hand |
| `adapterRegistry` | `string` | No | npm registry used only for xacpx-managed Codex/Claude adapters. Defaults to `https://registry.npmjs.org/` and does **not** inherit the machine/company npm default. Change it with `xacpx adapter registry set <url>`; only credential-free HTTP(S) URLs are accepted |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | No | Advanced: overrides the 64 MiB ceiling on agent → host inbound ACP messages. Applies to the ACP session in the daemon process (host env, never agent env). `null`/absent follows the default; `0` disables the limit (not recommended). Changing it requires a restart |
| `acpxTerminalMaxOutputBytes` | `number` \| `null` | No | Advanced: host ceiling on retained terminal stdout+stderr bytes. `null`/absent follows the default behavior. Same lane coverage and recycle requirement as above |
| `agentEnvAllow` | `string[]` | No | Names an agent child process may inherit from the daemon. When set — including an empty array — children inherit only process essentials, these names and `ACPX_AUTH_*` grants; absent inherits everything |
| `agentEnvBlock` | `string[]` | No | Names withheld from agent children, applied after `agentEnvAllow`; absent withholds nothing |

The `acpx*` field names are historical: they were introduced by an earlier engine and are kept so existing config files keep loading unchanged. They control the ACP layer, not an external binary.

### Managed ACP adapter versions

Conversation enforced read-only requires the executor xacpx builds and ships itself, managed Claude ACP at the release default, and the default registry. A different bundled executor version, PATH fallback, or unknown managed release rejects read-only policy before Run acceptance. The executor is attested by the native-SDK compat run (`tests/compat/conversation-read-only.test.ts`), which CI gates on Linux and macOS. Ordinary requests retain the existing resolution and execution behavior.

xacpx does not install the Codex or Claude adapter as a package dependency by default. For these two drivers it normally launches an exact `npx -y --registry=<registry> <package>@<version>` command. Users may opt in to an immutable local release with `xacpx adapter preinstall <codex|claude> [version]`; a validated active local release then replaces the generated npx command. Resolution priority is:

1. Explicit `agents.<name>.command` (fully user-managed)
2. `transport.adapterVersions.<driver>`
3. The exact version tested and shipped by this xacpx release

Use `xacpx adapter list` to inspect local effective versions, `xacpx adapter check` to compare with npm, and `xacpx adapter update <name>` (or `--all`) to opt in to a newer version. `set` and `update` first confirm the exact package version is published and complete a real ACP `initialize` probe; the config is changed only if that probe succeeds. Adapter version changes require `xacpx restart`. xacpx never updates these pins automatically during daemon startup.

Preinstalled releases live below `~/.xacpx/adapters/<driver>/releases/`; `active.json` is atomically published only after install, containment checks, static validation, and the ACP initialize probe succeed. `xacpx adapter list --installed` shows them. `xacpx adapter uninstall <driver> <release-id>` refuses to remove the active release or any release referenced by state or, on Windows, durable intent/owner/residual records. Reference reads are fail-closed and are repeated immediately before deletion.

All adapter version lookups, publication checks, verification downloads, and runtime `npx` launches use the effective `adapterRegistry`. The default is always the public npm registry; xacpx explicitly overrides both npm's generic registry and any `.npmrc` mapping for the `@agentclientprotocol` scope. A company registry can be selected explicitly when it proxies that scope:

```bash
xacpx adapter registry
xacpx adapter registry set https://npm.company.example/repository/npm-group/
xacpx adapter registry reset   # return to https://registry.npmjs.org/
```

Registry URLs must not include credentials; configure registry-scoped authentication in npm's normal `.npmrc` instead. Restart the daemon after changing the registry.

### `type` (`"acpx-bridge"`)

The historical key selects the only remaining topology: one in-process `RuntimeEngine` owns a `RuntimeSessionPool`, and each session keeps one ACP agent child process. There is no bridge process and no per-session worker process; a crash in an agent child is contained by its owning `RuntimeSession`.

Earlier releases offered a second `"acpx-cli"` topology that spawned an external CLI per operation. It is gone: configs that still carry `"acpx-cli"` are migrated to `"acpx-bridge"` on load.

### Retired `transport` fields

| Field | Status |
|------|------|
| `command` | Removed. The engine launches agents itself, so there is no external binary path to override. Per-agent `agents.<name>.command` still overrides a specific agent |
| `engine` | Removed. There is one engine |
| `queueOwnerTtlSeconds` | Removed. Runtime sessions cool on the engine's own idle policy |

A config file containing these keys still loads; they are ignored.

### Warm sessions and cold starts

Agent conversation state lives in the in-process `RuntimeSession`. A session that has served a turn stays warm and reuses the already-initialized ACP session, so the next message skips adapter boot and `session/load` (usually a few to tens of seconds). A session that sees no traffic for roughly a minute is cooled, and the next message pays a cold start again. `preferLocalAgents` matters here: with `true` (default), even the first cold start skips the npm fetch when a local agent binary is installed.

After the daemon stops, no agent child lingers: shutdown disposes the kernel, which disposes the runtime and its sessions, and orphan sweeps are handle-bound so they never guess at a PID.

### Kernel MCP tools

xacpx no longer injects an orchestration MCP server into ACP sessions. Kernel MCP tools are registered in `ctx.mcp` and exposed through the `plugin.mcp.list` / `plugin.mcp.call` RPCs; the Web workbench and channel surfaces use those RPCs directly. Any `mcpServers` an agent receives come from its own adapter/session configuration, not from xacpx rewriting the session request.

A kernel block can add a tool with `ctx.mcp.registerTool(spec, handler)`. See [Plugin Development](./plugin-development.md#kernel-blocks-compose-the-workbench).

---

## Tool-event routing

### Tool-event mode (`toolEventMode`)

`PromptOptions.toolEventMode` controls how `tool_call` / `tool_call_update`
events are surfaced for a single prompt:

- `"text"` — legacy emoji-prefixed segments folded into the reply text stream.
- `"structured"` — events go to the `onToolEvent` callback only.
- `"both"` — events go to `onToolEvent` AND legacy text segments. Useful for
  migration or debugging.

If omitted, the transport infers the mode at the boundary: `"structured"`
when an `onToolEvent` handler is provided, `"text"` otherwise. This
preserves the behavior every existing channel (Weixin, Yuanbao, Feishu
static, Feishu streaming card) relies on today.

**Async semantics for `onToolEvent`:** transports invoke the callback in
event order and await each invocation before dispatching the next. Prompt
completion waits for all in-flight callbacks to settle. A handler error
rejects the prompt with the first observed error.


---

## `logging`

Runtime logging configuration. Regular application logs are written to `~/.xacpx/runtime/app.log`.

| Field | Type | Required | Description |
|------|------|------|------|
| `level` | `"error"` \| `"info"` \| `"debug"` | No | Application log level, defaults to `"info"` |
| `maxSizeBytes` | `number` | No | Maximum size of a single app.log file, defaults to `2097152` |
| `maxFiles` | `number` | No | Number of rotated app.log files to retain, defaults to `5`; `0` means the current file is deleted directly once it exceeds the size |
| `retentionDays` | `number` | No | Number of days after which expired rotated app.log files are cleaned up, defaults to `7` |
| `perf` | `object` | No | Performance debug logging configuration, see below |

### `logging.perf`

When enabled, xacpx writes key latencies for instrumented channel traffic into a separate `~/.xacpx/runtime/perf.log`. Channel plugins can opt into the same tracing boundary; there is one line per checkpoint and a final `turn.done` summary.

| Field | Type | Required | Description |
|------|------|------|------|
| `enabled` | `boolean` | No | Whether to enable perf debug logging, defaults to `false` |
| `maxSizeBytes` | `number` | No | Maximum size of a single perf.log file, defaults to `5242880` |
| `maxFiles` | `number` | No | Number of rotated perf.log files to retain, defaults to `3`; `0` means the current file is deleted directly once it exceeds the size |
| `retentionDays` | `number` | No | Number of days after which expired rotated perf.log files are cleaned up, defaults to `7` |

Note: `logging.perf.enabled` is bound at `buildApp()` time; changing this configuration requires restarting the daemon. A channel must explicitly emit perf checkpoints to appear in this log.

---

## `channel`

Global default configuration for messaging platforms.

### `channel.replyMode`

| Field | Type | Required | Description |
|------|------|------|------|
| `replyMode` | `"stream"` \| `"final"` \| `"verbose"` | No | Reply mode. Defaults to `"verbose"` |

Notes:

- `stream`: when there are intermediate text segments, send them in streaming fashion preferentially
- `final`: suppress intermediate text segments, sending the final text only once at the end
- `verbose`: on top of stream, additionally send real-time events such as tool calls
- This configuration is the **global default value**; a channel may override it via `channels[].replyMode`. Precedence: `channels[].replyMode` → `channel.replyMode` → `verbose`. There is no per-Thread override and no `/replymode` command.
- Change it with `xacpx channel set-reply-mode` (or edit config) and restart the daemon
- `final` only affects whether text is sent in real time; it does not change how the transport generates output

### `channel.ownerIds`

| Field | Type | Required | Description |
|------|------|------|------|
| `ownerIds` | `string[]` | No | When non-empty, enables owner checks for the owner-only commands `/plugins`, `/ws`, and `/thread delete`. A caller whose `senderId` is not in the list receives `forbidden`; omitted or empty keeps the historical allow-all behavior. |

Notes:

- The check applies only while the list is non-empty. Adding one id does not implicitly deny every other command; it protects only the owner-only operations above.
- `channel.ownerIds` and every `channels[].ownerIds` are merged into one set at kernel boot. Use each platform's sender-id format (WeChat `from_user_id`, Feishu `open_id`, Yuanbao account id).
- An empty array (`[]`) is not a revocation: it behaves like an omitted field and leaves commands unrestricted.
- The Web command RPC (`plugin.commands.exec`) is an in-process trusted caller, so Web slash commands are not filtered by `ownerIds`.
- Feishu `trustGroupOwner` records owner metadata but is not consulted by this command check.
### Backward Compatibility

The `wechat.replyMode` in old configuration files still works; it is automatically mapped to `channel.replyMode` on load. After saving, it is written in the `channel` format.

---

## `channels`

Multi-channel runtime configuration. Defines the local Web workbench and optional channel plugins to start. An empty array is the default. When no explicit `web` channel exists, `xacpx start` / `xacpx run` inject the bundled Web workbench in memory at `http://127.0.0.1:7138`; nothing is persisted. Set `XACPX_NO_DEFAULT_WEB=1` to disable that injection, or use `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override.

An explicit `web` channel always wins, including `enabled: false`. For example, this disables the workbench persistently:

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

New configurations should manage explicit channels through the channel CLI:

```bash
xacpx channel list
xacpx channel add feishu
xacpx channel disable weixin
xacpx restart
```

See full operation instructions in: [docs/channel-management.md](./channel-management.md).

### `ChannelRuntimeConfig`

| Field | Type | Required | Description |
|------|------|------|------|
| `id` | `string` | Yes | Unique channel identifier. Core currently requires `id === type`; multiple bots of one type are configured through the plugin's `accounts` options, not through extra `channels[]` entries. |
| `type` | `string` | Yes | Channel type registered by an installed plugin, such as `web`, `weixin`, `feishu`, `yuanbao`, `discord`, or `relay`. |
| `enabled` | `boolean` | No | Whether to enable. Defaults to `true` |
| `replyMode` | `"stream"` \| `"final"` \| `"verbose"` | No | Per-channel default reply mode. When set, it overrides the global `channel.replyMode` for this channel; when omitted, the channel falls back to `channel.replyMode`. There is no per-Thread override. |
| `ownerIds` | `string[]` | No | Sender ids added to the merged owner set used by owner-only commands. See [`channel.ownerIds`](#channelownerids). |
| `options` | `object` | Depends on the channel | Channel configuration (see Feishu/Yuanbao fields below) |

### Feishu Channel Configuration (`options`)

| Field | Type | Required | Description |
|------|------|------|------|
| `options.appId` | `string` | Required for a single bot; optional for multiple bots | Feishu app App ID. Filling one at the top level is equivalent to "the default account for a single bot"; for multiple bots, write each bot's `appId` under `accounts.<id>.appId`, and the top level may be left empty |
| `options.appSecret` | `string` | Required for a single bot; optional for multiple bots | Feishu app App Secret. Same rule as `appId` |
| `options.domain` | `"feishu"` \| `"lark"` | No | API domain. Defaults to `"feishu"` |
| `options.requireMention` | `boolean` | No | Whether group chats require @-mentioning the bot. Defaults to `true` |
| `options.textMessageFormat` | `"text"` | No | Send format. Currently only `"text"` is supported |
| `options.dedupTtlMs` | `number` | No | Message deduplication TTL (milliseconds). Defaults to `43200000` (12 hours) |
| `options.dedupMaxEntries` | `number` | No | Maximum entries in the dedup cache. Defaults to `5000` |
| `options.defaultAccount` | `string` | No | The default account id in multi-bot mode; when omitted, `default` is preferred, otherwise the first `accounts.<id>` is taken |
| `options.accounts` | `object` | No | Multi-account override configuration indexed by `accountId`; each sub-item may override `appId/appSecret/domain/requireMention/dmPolicy/groupPolicy/allowFrom/enabled/name`. The chatKey looks like `feishu:<accountId>:<chatId>`. See [docs/channel-management.md](./channel-management.md#feishu-multi-bot-multiple-accounts-in-one-channel) |
| `options.dmPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | No | Direct-message admission policy, defaults to `"open"` (preserves old behavior, accepting direct messages from anyone). With `"allowlist"`, only senders in the `allowFrom` list are accepted; with `"disabled"`, all are discarded |
| `options.groupPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | No | Group-chat admission policy, defaults to `"open"`. Same semantics as `dmPolicy`; `requireMention` still applies independently |
| `options.allowFrom` | `string[]` | No | Sender `open_id` allowlist; only effective when either policy is `"allowlist"`. Including `"*"` is equivalent to "any sender with an open_id". Cannot be empty in `allowlist` mode |
| `options.replyMode` | `"static"` \| `"streaming"` \| `"auto"` | No | Reply presentation method. Defaults to `"auto"` (direct messages use streaming, group chats use static); `"static"` is multiple independent text messages; `"streaming"` switches to a single CardKit v2 interactive card updated in place within one message (thinking → streaming → complete/aborted/error, with a latency footer that ticks in real time, automatic reasoning collapsing, tool calls rendered in verbose mode as a collapsible **🔧 工具调用** panel rather than inline text, markdown image URL → image_key resolution, character-level streaming updates, and the card automatically driven to a "stopped" state when the daemon exits). The bot needs the `cardkit:card:write` + `im:message:send_as_bot` permissions; if card creation fails the first time, it automatically falls back to static and prints a `feishu.streaming.fallback` log (when permissions are missing, it also sends the authorization link to the user once). You can also override at the account level on `options.accounts.<id>.replyMode` |
| `options.trustGroupOwner` | `boolean` | No | When `true`, the Feishu plugin queries the chat owner (GET `/im/v1/chats/{chat_id}`, cached 5 minutes, 10 s timeout; needs `im:chat:readonly`) and records `isOwner` metadata on group Turns. The kernel does not use that metadata for owner-only command checks; use `ownerIds` for that. Defaults to `false`. |

For Thread-bound Feishu group messages, `trustGroupOwner` may use a cached owner result for `isOwner` metadata. It does not grant command authority; owner-only commands are controlled by `ownerIds`. Restrict bot access at the platform and channel admission layer.

### Yuanbao Channel Configuration (`options`, provided by `@ganglion/xacpx-channel-yuanbao`)

The Yuanbao channel is provided by the plugin `@ganglion/xacpx-channel-yuanbao`: the plugin has built-in Yuanbao signing, WebSocket, message send/receive, chatKey routing, inbound → agent, deduplication, per-session serialization, and a basic outbound policy. First run `xacpx plugin add @ganglion/xacpx-channel-yuanbao`, then add the channel; normal users do not need to configure the gateway module.

| Field | Type | Required | Description |
|------|------|------|------|
| `options.appKey` | `string` | Required together with `appSecret` | Yuanbao bot App Key |
| `options.appSecret` | `string` | Required together with `appKey` | Yuanbao bot App Secret |
| `options.token` | `string` | No | Static token; compatible with the `appKey:appSecret` form, which is split into appKey/appSecret on load. A real static auth token requires `botId` to be configured as well |
| `options.gatewayModule` | `string` | No | External gateway override for backward compatibility / development debugging; normal users should not configure it |
| `options.botId` | `string` | No | Bot account ID, used to locally recognize @-mentions and filter self-messages; usually sign-token returns it and it is filled in automatically |
| `options.apiDomain` | `string` | No | Yuanbao API domain, defaults to `"bot.yuanbao.tencent.com"` |
| `options.wsUrl` | `string` | No | Yuanbao WebSocket address, defaults to `"wss://bot-wss.yuanbao.tencent.com/wss/connection"` |
| `options.requireMention` | `boolean` | No | Whether group chats require @-mentioning the bot. Defaults to `true` |
| `options.replyToMode` | `"off"` \| `"first"` \| `"all"` | No | Quote-reply policy, defaults to `"first"` |
| `options.overflowPolicy` | `"stop"` \| `"split"` | No | Overlong-text policy, defaults to `"split"` |
| `options.maxChars` | `number` | No | xacpx outbound text splitting threshold, defaults to `3000` |
| `options.outboundQueueStrategy` | `"immediate"` \| `"merge-text"` | No | Reserved field available to the gateway; xacpx currently does not perform queue merging |
| `options.minChars` / `options.idleMs` | `number` | No | Reserved fields available to the gateway; xacpx currently does not perform idle-time-based merging |
| `options.mediaMaxMb` | `number` | No | Media size limit, defaults to `20` |
| `options.historyLimit` | `number` | No | Reserved field available to the gateway, defaults to `100` |
| `options.disableBlockStreaming` | `boolean` | No | Whether to disable block-style streaming replies, defaults to `false` |
| `options.fallbackReply` | `string` | No | Fallback text sent when the agent returns no text |
| `options.markdownHintEnabled` | `boolean` | No | Reserved field available to the gateway, defaults to `true` |
| `options.accounts` | `object` | No | Multi-account override configuration; sub-items inherit the top-level configuration |

### Relay Channel Configuration (`options`, provided by `@ganglion/xacpx-channel-relay`)

The Relay connector is provided by `@ganglion/xacpx-channel-relay`. Install the plugin, then add the channel:

```bash
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url <hub-host> --token <access-token>
xacpx restart
```

Long-lived instance credentials live at `<xacpx-home>/relay/credential.json` (mode `0600`), **not** in `config.json`.

| Field | Type | Required | Description |
|------|------|------|------|
| `options.url` | `string` | Yes | Hub URL. Bare domain → `wss://`; IPv4/`localhost`/bracketed IPv6 without port → `ws://…:8787`; `http(s)://` is rewritten to `ws(s)://`. |
| `options.pairingToken` | `string` | Yes (first pair) | Access / pairing token used on first connect. After credential exchange it may remain in config but is not re-sent while `credential.json` is valid. |
| `options.name` | `string` | No | Instance display name shown on the hub. |
| `options.terminal` | `object` | No | Opt-in RMUX terminal backend. **Omitted / disabled by default** — enabling allows hub login holders to open an interactive shell in the session workspace. |
| `options.desktop` | `object` | No | Opt-in instance desktop (RFB/VNC) backend. **Omitted / disabled by default** — enabling advertises `desktop.rfb.v1` and allows hub login holders to watch/control the instance's local graphical desktop through relay-web. |

#### `options.terminal` (defaults apply when the object is present or parsed)

| Field | Type | Default | Range / notes |
|------|------|------|------|
| `enabled` | `boolean` | `false` | Master switch. When `false`, capabilities are omitted and leftover registry records are still retired on bootstrap / channel disable-remove. |
| `backend` | `"rmux"` | `"rmux"` | Only `"rmux"` is accepted. |
| `idleTimeoutSeconds` | `number` | `900` | `60..86400`. No viewer input for this long → durable reaping. Independent of owner lease / attachment TTL. |
| `ownerLeaseTtlSeconds` | `number` | `90` | `15..600`. Hard-crash cleanup TTL for RMUX `KillOnOwnerExit` orphans after connector/sidecar death. **Not** a restart-adoption window — graceful stop kills sessions; a new process never adopts. |
| `reconcileIntervalSeconds` | `number` | `30` | `5..300`. Periodic mark-and-sweep interval. |
| `orphanGraceSeconds` | `number` | `max(120, ownerLeaseTtlSeconds)` | `ownerLeaseTtlSeconds..3600`. Inventory-only quarantine aging before kill. |
| `attachmentTtlSeconds` | `number` | `45` | `15..300`. Hub/browser attachment liveness (heartbeat); expiry detaches viewers, does **not** kill the shell. |
| `maxSessions` | `number` | `16` | `1..128` concurrent live/creating terminal resources. |
| `maxViewersPerTerminal` | `number` | `4` | `1..16` attachments per shared terminal. |
| `historyLimit` | `number` | `10000` | `0..100000` RMUX scrollback / recovery keyframe budget (lines). |
| `bridgeCommand` / `rmuxCommand` | absolute path | unset | Optional explicit binaries (both always win when set). When unset, the bridge resolves via `@ganglion/xacpx-rmux-bridge-<os>-<arch>` optional packages then `PATH`. The platform packages ship **both** the bridge and the pinned RMUX runtime (`bin/rmux[.exe]` + `libexec/rmux/rmux[.exe]`, `RMUX_VERSION=0.10.0` matching the bridge's `rmux-sdk` pin), so production resolution is: bundled RMUX beside the selected bridge (source `platform-package`) → legacy managed helper `~/.local/libexec/rmux/rmux[.exe]` (source `managed-helper`) → `PATH` `rmux-daemon` / `rmux` (source `path`). A machine-local stale RMUX on PATH or in `~/.local/libexec/rmux` never shadows the bundled one (Windows field bug: WinGet rmux 0.9.0 vs bridge rmux-sdk 0.10.0); `xacpx doctor` reports the chosen source and the expected vs actual version. |

**Security:** enabling terminal is equivalent to granting every hub account that can open the instance an interactive shell in that workspace. Terminal bytes are never written to the messages DB or app logs (IDs / sizes / error class only).

#### `options.desktop` (defaults apply when the object is present or parsed)

| Field | Type | Default | Range / notes |
|------|------|------|------|
| `enabled` | `boolean` | `false` | Master switch. When `false`, no desktop capability is advertised and no stream state is created. |
| `backend` | `"rfb"` | `"rfb"` | Only `"rfb"` is accepted (Phase A). Windows RDP is not a backend. |
| `port` | `number` | `5900` | `1..65535`. Loopback RFB port the connector dials. The target host is fixed to `127.0.0.1` and never configurable — `host`/`hostname`/`target` keys are rejected. |
| `connectTimeoutMs` | `number` | `1500` | `250..10000`. Loopback RFB probe/connect timeout. |
| `maxStreams` | `number` | `1` | Must be `1` (v1 single-viewer per instance). |
| `diagnostics` | `boolean` | `false` | Opt-in per-tunnel forwarding stats: one `relay.desktop.tunnel_stats` info line on tunnel close (bytes each way, peak ws `bufferedAmount`, TCP/ws pause count and cumulative paused ms). Numbers + streamId only; never payload, ticket or credentials. |

**Security:** enabling desktop exposes the instance's graphical desktop (keyboard + mouse) to hub login holders. The VNC server must be reachable on `127.0.0.1:<port>`. Outer VncAuth and macOS Screen Sharing (Apple Remote Desktop, terminated by the connector) are accepted. Unauthenticated (`None`), Tight-only, VeNCrypt/TLS-only, and proprietary auth are rejected. The loopback target is one-sided: it fixes where the connector dials, not what the server binds. External reachability is a deployment requirement — for Windows TightVNC that means loopback-only access control plus firewall, since a `0.0.0.0` bind with loopback-only access control still refuses external connections. See `docs/desktop-rfb-setup.md` §3 and design §5.1. The VNC password is entered in relay-web per tab and kept in tab memory only — it never enters RelayEnvelope, tickets, logs, or storage. Tickets are single-use with a 60s TTL and bound to account + instance + side; framebuffer bytes travel on an independent binary WebSocket (`/desktop/observe` + `/desktop/instance`), never through the control plane.

**Setup / troubleshooting:** [`desktop-rfb-setup.md`](desktop-rfb-setup.md) — per-platform VNC server setup (TightVNC / TigerVNC / x11vnc / WayVNC), lock-and-UAC limits, and the open-time error-code table.

### WeChat Plugin Extended Configuration (`openclaw.json`)

The optional `@ganglion/xacpx-channel-weixin` plugin reads extended provider settings from a separate `openclaw.json` file (default `~/.xacpx/state/openclaw.json`, override with `OPENCLAW_CONFIG`). This is not the main `~/.xacpx/config.json`.

The file root looks like:
```json
{
  "channels": {
    "openclaw-weixin": {
      "routeTag": "...",
      "botAgent": "MyApp/1.0",
      "accounts": {
        "<accountId>": {
          "routeTag": "...",
          "botAgent": "MyApp/1.0 (account-A)"
        }
      }
    }
  }
}
```

| Field | Type | Required | Description |
|------|------|------|------|
| `routeTag` | `string` \| `number` | No | Written into the `SKRouteTag` request header, used by the backend for gray release / traffic splitting; the account-level `accounts.<id>.routeTag` takes precedence over the top level |
| `botAgent` | `string` | No | UA-style client identifier, written into `base_info.bot_agent`. Syntax `name/version[ (comment)]`, multiple tokens separated by spaces; truncated if overlong (>256 bytes); illegal tokens are silently dropped; falls back to `xacpx` when empty. The account-level `accounts.<id>.botAgent` takes precedence over the top level |
| `accounts.<id>` | `object` | No | Override top-level fields by weixin account id; currently `routeTag` and `botAgent` can be overridden |

### Examples

Explicit Web channel configuration (overrides the automatic default):

```json
{
  "plugins": [{ "name": "@ganglion/xacpx-channel-web", "enabled": true }],
  "channels": [
    { "id": "web", "type": "web", "enabled": true, "options": { "host": "127.0.0.1", "port": 7138 } }
  ]
}
```

WeChat + Feishu (both plugins must be installed):

```json
{
  "plugins": [
    { "name": "@ganglion/xacpx-channel-weixin", "enabled": true },
    { "name": "@ganglion/xacpx-channel-feishu", "enabled": true }
  ],
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true },
    {
      "id": "feishu",
      "type": "feishu",
      "enabled": true,
      "options": {
        "appId": "cli_xxx",
        "appSecret": "...",
        "domain": "feishu"
      }
    }
  ]
}
```

Yuanbao (requires installing `@ganglion/xacpx-channel-yuanbao` first):

```json
{
  "plugins": [
    { "name": "@ganglion/xacpx-channel-yuanbao", "enabled": true }
  ],
  "channels": [
    {
      "id": "yuanbao",
      "type": "yuanbao",
      "enabled": true,
      "options": {
        "appKey": "yb_xxx",
        "appSecret": "...",
        "requireMention": true
      }
    }
  ]
}
```

### Backward Compatibility

The `channel.type` in old configuration files still works; a single-channel `channels[]` is generated automatically on load. The new multi-channel configuration is recommended to be managed with `xacpx channel ...`.

The `feishu` object in old Feishu configurations is still read for backward compatibility as a legacy alias; new configurations should uniformly be written into `options`.

---

## `plugins`

External plugin packages installed via `xacpx plugin add <npm-package>`.

| Field | Type | Required | Description |
|------|------|------|------|
| `name` | `string` | Yes | npm package name |
| `version` | `string` | No | The version range or version number recorded at install time |
| `enabled` | `boolean` | No | Whether to load this plugin, defaults to `true` |

`plugins[]` is lifecycle metadata for packages installed under `~/.xacpx/plugins`. It does not enable a channel by itself; `channels[]` still controls which channel runtimes start. After changing plugin install, update, enable, disable, or remove state while the daemon is running, restart the daemon so plugin registration is reloaded.

Installing a plugin only means the channel type is available; it does not automatically enable the channel. Enabling a channel still requires:

```bash
xacpx channel add <channel-type>
```

See [`docs/plugin-development.md`](./plugin-development.md).

---

## `agents`

The registered agent mapping, keyed by agent name (managed by `xacpx agent add` and the Web workbench).

### Agent Configuration

| Field | Type | Required | Description |
|------|------|------|------|
| `driver` | `string` | Yes | Agent driver name. xacpx maps it to a launch through [src/acp/agent-registry.ts](../src/acp/agent-registry.ts) |
| `command` | `string` | No | Explicitly specify the raw command for an agent. This has highest priority, including over xacpx-managed Codex/Claude adapter pins. **Mutually exclusive with `argv`**. On Windows, new multi-token `command` values cannot be launched losslessly — use `argv` instead (see below). A historical session `transport_agent_command` is still launched as recorded when it round-trips losslessly; otherwise the session fails closed until it is rewritten |
| `argv` | `string[]` | No | Exact executable + argument boundaries (`["C:\\Program Files\\agent.exe", "--acp", ...]`). First element must be a non-empty executable; every element reaches the agent verbatim (spaces, backslashes, empty strings preserved). **Mutually exclusive with `command`**. This is the only lossless launch form on Windows. Mutating `argv` creates a NEW session identity (content-addressed alias); old sessions keep their recorded identity |
| `model` | `string` | No | Default LLM model id for this agent's Threads (e.g. `gpt-5.2[high]`), applied as the initial model. A Thread-level model (`/model`) overrides it. When omitted, the agent adapter's default is used |
| `modelCandidates` | `string[]` | No | Optional model ids shown as suggestions in Relay Web. They are not adapter-verified. Changing `command`, `argv`, or the managed adapter pin invalidates the capability cache because the launch identity changed. Do not put secrets or the adapter command in this list |

Cold model enumeration goes through a single inspector seam: `src/transport/acpx-model-inspector.ts` is the sole wrapper around the native ACP model inspector (`inspectNativeAcpModels`, 75 s timeout; 120 s when the launch is an npx cold start), which reads the adapter's model catalog **without creating a session and without a user prompt**. xacpx resolves the agent argv upstream and maps the snapshot onto the runtime capability result. A probe that cannot authenticate or cannot enumerate models returns that state; it does not invent a Claude or Codex catalog.

Verified model and capability lists are probed live by `runtime.models.get` and `runtime.capabilities.get`; there is no `capability_lists` cache in `state.json`. The probe runs in the workspace that requested it and returns `runtime-probe-unavailable` when the adapter cannot be inspected. A model id is re-validated when a session starts, so a stale UI selection cannot outlive an adapter or registry change.
| `settingsPolicy` | `"provider-only"` \| `"isolated"` \| `"full-user"` | No | Claude user-settings policy. The implicit default is `"provider-only"`; other drivers ignore this field. See below |

#### Windows raw command migration

New multi-token `agents.<name>.command` values still cannot be configured on
Windows (xacpx refuses them at config resolution so new sessions always get
structured `argv`). Convert those agents to structured argv:

```json
{
  "agents": {
    "my-agent": {
      "driver": "custom",
      "argv": ["C:\\Program Files\\agent\\agent.exe", "--acp", "--flag", "two words"]
    }
  }
}
```

A single-token command (no whitespace, e.g. `"myagent.exe"`) is converted to
`["myagent.exe"]` automatically **only when the conversion is lossless** — the
single element must re-render to exactly the original command via the canonical
identity renderer. Tokens outside the identity-safe charset (Windows paths with
backslashes, quotes, ...) render JSON-quoted and would re-key the session
identity, so those configs are rejected until rewritten as `argv`.

Historical sessions that already recorded a raw `transport_agent_command` keep
that recorded launch: xacpx uses it as-is (no split, no guessed argv), and a
value that cannot spawn fails closed instead of being silently replaced. No
`xacpx-managed-*` overlay or startup state migration is involved.

#### xacpx-managed launch aliases

Structured launches (managed Codex/Claude pins, the hermes shim, local fallbacks,
and user `argv`) are labelled with content-addressed identities
(`xacpx-managed-<driver>-<sha256-prefix>`). The label is xacpx's own: it keys the
session record, so changing the argv starts a new session while old records keep
working. xacpx writes no agent configuration for them — nothing is merged into an
agent home, no `agents` node is edited in place, and no alias is pruned
automatically. Existing sessions are never deleted or closed by an upgrade.

### Claude third-party provider settings

xacpx isolates built-in Claude sessions from Claude **user** settings by default. xacpx
adds a narrower compatibility layer for third-party providers configured only in
`~/.claude/settings.json` (or the active `CLAUDE_CONFIG_DIR`). No explicit configuration
is required: `settingsPolicy` implicitly defaults to `"provider-only"`.

`"provider-only"` activates only when xacpx finds a third-party provider marker
(`ANTHROPIC_BASE_URL` or `ANTHROPIC_AUTH_TOKEN`) in the daemon environment or in the
user settings `env` object. It then:

- imports only `ANTHROPIC_*` entries from user settings into that Claude session's
  local agent process environment;
- maps `model` to `ANTHROPIC_MODEL` and passes only `modelOverrides` and
  `availableModels` through the managed adapter's `CLAUDE_MODEL_CONFIG` seam;
- keeps project/local Claude settings enabled, so their normal precedence is preserved;
- excludes user hooks, plugins, skills, MCP servers, and permissions;
- gives the adapter a filtered settings profile while linking Claude's durable session-state
  directories back to the original profile, so native list/resume and transcript persistence
  continue to use the existing history; Claude-managed runtime directories such as
  `session-env` and `shell-snapshots` remain local to the filtered profile because Claude
  may recreate them during a turn;
- never writes provider credentials to xacpx config/state, disk, or the bridge protocol.

Normal first-party Claude OAuth and `ANTHROPIC_API_KEY`-only setups do not trigger the
compatibility layer and retain the existing behavior.

Two explicit overrides are available per Claude agent:

```json
{
  "agents": {
    "claude": {
      "driver": "claude",
      "settingsPolicy": "isolated"
    }
  }
}
```

- `"isolated"`: hide user settings completely, including provider/model fields.
- `"full-user"`: opt into the original complete user settings. This can execute globally
  configured hooks/plugins in the daemon context, so use it only when that is intentional.

Daemon-level `ANTHROPIC_*` values override values extracted from user settings. An
explicit session model still overrides the agent model, which overrides provider/default
model selection. Do not use the literal model id `default` as a substitute for missing
provider settings; it is a model choice, not a provider configuration source.

Verify the same agent/workspace path that the daemon will use:

```bash
xacpx doctor --smoke --agent claude --workspace <workspace> --verbose
```

Notes:

- For built-in templates, write only `driver`; xacpx pins Codex/Claude adapters, while other drivers use the built-in launch table
- `agent.command` is mainly for custom agents; it is not recommended to hand-write a raw command for a built-in driver
- The legacy `codex` shim command is automatically ignored on load, falling back to xacpx's current managed Codex adapter pin

### Built-in Templates

The following built-in templates are used by `xacpx agent add <name>` in the terminal; `xacpx agent templates` lists them. Adding an agent that already exists with the same configuration is idempotent; if an agent with the same name already has a different configuration, the command prompts you to delete it first and will not silently overwrite the custom configuration.

| Template Name | driver | command |
|--------|--------|---------|
| `codex` | `"codex"` | None (uses xacpx managed pin) |
| `claude` | `"claude"` | None (uses xacpx managed pin) |
| `ante` | `"ante"` | None (uses the built-in launch table; experimental — needs the separate `ante-acp` adapter) |
| `pi` | `"pi"` | None (uses the built-in launch table) |
| `openclaw` | `"openclaw"` | None (uses the built-in launch table) |
| `gemini` | `"gemini"` | None (uses the built-in launch table) |
| `cursor` | `"cursor"` | None (uses the built-in launch table) |
| `copilot` | `"copilot"` | None (uses the built-in launch table) |
| `droid` | `"droid"` | None (uses the built-in launch table) |
| `deepseek-harness` | `"deepseek-harness"` | None (uses the built-in launch table) |
| `factory-droid` | `"factory-droid"` | None (uses the built-in launch table) |
| `factorydroid` | `"factorydroid"` | None (uses the built-in launch table) |
| `grok-build` | `"grok-build"` | None (uses the built-in launch table) |
| `goose` | `"goose"` | None (uses the built-in launch table) |
| `hermes` | `"hermes"` | None (uses xacpx bundled shim) |
| `iflow` | `"iflow"` | None (uses the built-in launch table) |
| `kilocode` | `"kilocode"` | None (uses the built-in launch table) |
| `kimi` | `"kimi"` | None (uses the built-in launch table) |
| `kiro` | `"kiro"` | None (uses the built-in launch table) |
| `mcode` | `"mcode"` | None (uses the built-in launch table) |
| `mux` | `"mux"` | None (uses the built-in launch table) |
| `octomind` | `"octomind"` | None (uses the built-in launch table) |
| `omp` | `"omp"` | None (uses `omp acp`; `omp` is an xacpx-local fallback, not in the built-in table) |
| `opencode` | `"opencode"` | None (uses the built-in launch table) |
| `pool` | `"pool"` | None (uses the built-in launch table) |
| `qoder` | `"qoder"` | None (uses the built-in launch table) |
| `qwen` | `"qwen"` | None (uses the built-in launch table) |
| `reasonix` | `"reasonix"` | None (uses `reasonix acp`; `reasonix` is an xacpx-local fallback, not in the built-in table) |
| `trae` | `"trae"` | None (uses the built-in launch table) |
| `zeroclaw` | `"zeroclaw"` | None (uses the built-in launch table) |
| `antigravity` | `"antigravity"` | None (uses the built-in launch table, see below). Needs the separate Antigravity ACP runtime (`agy_acp_server.par`, `.exe` on Windows) on PATH and a signed-in profile under `GEMINI_HOME`; `xacpx doctor` reports whichever half is missing. |
| `devin` | `"devin"` | None (uses the built-in launch table) |
| `fast-agent` | `"fast-agent"` | None (uses the built-in launch table; launched via `uvx`, so needs `uvx` on PATH) |
| `fx` | `"fx"` | None (uses the built-in launch table) |
| `junie` | `"junie"` | None (uses the built-in launch table) |

`hermes` is not in the built-in launch table xacpx copies, so xacpx supplies its launch command at spawn time: a bundled stdio shim (`dist/adapters/hermes-acp-shim.js`) that runs `hermes acp` and strips the advertised `sessionCapabilities.resume` from the initialize response. This works around hermes-agent replaying the full transcript on every `session/resume` ([NousResearch/hermes-agent#32201](https://github.com/NousResearch/hermes-agent/issues/32201)) by making the capability-gated attach fall back to `session/load` — the replay-guarded path — instead of `session/resume`; the shim command is resolved at runtime and never written into `config.json`. It requires [Hermes Agent](https://hermes-agent.nousresearch.com/) installed locally with its ACP extra (`uv pip install -e '.[acp]'`) and provider credentials configured under `~/.hermes/`. Setting an explicit `agents.<name>.command` (other than the literal `hermes acp`, which is treated as the template default) bypasses the shim. Note that the shim command embeds the node executable and xacpx install paths, so upgrading node or relocating the install changes the command string the session record is keyed by — xacpx then starts a fresh session for hermes instead of reusing the old one.

`antigravity` uses the built-in launch table directly; no bundled shim or agent-name rewrite is involved. Interaction questions are recognised by their `interaction_` tool-call id, rendered as a form through the normal elicitation pipeline, and the chosen answer is mapped back onto the exact `optionId`. An explicit `agents.<name>.command` or `argv` still overrides the built-in launch.

Antigravity also needs two things xacpx cannot create, both reported by `xacpx doctor`: the ACP runtime executable on `PATH` (a separate download from the Antigravity IDE/CLI), and a signed-in profile under `GEMINI_HOME` (default `~/.gemini`) selecting an auth type that can start unattended (`oauth-personal`, an API key, or a cached token). The first sign-in must be completed once through an interactive ACP client.

### Example

```json
{
  "agents": {
    "codex": {
      "driver": "codex"
    },
    "claude": {
      "driver": "claude"
    },
    "kimi": {
      "driver": "kimi"
    },
    "my-agent": {
      "driver": "custom",
      "command": "/usr/local/bin/my-agent"
    }
  }
}
```

---

## `workspaces`

The registered workspace mapping, keyed by workspace name (managed by `xacpx workspace add` / `/ws create`).

When the configuration is first created, a `home` workspace is automatically seeded (with `cwd` as `~`) so it works out of the box; if you do not need it, you can delete it with `xacpx workspace rm home`.

A workspace may be reserved with `dedicated: true`. A dedicated workspace is hidden from workspace pickers and rejected as an explicit target elsewhere; tooling writes the flag, so do not set it by hand. The kernel no longer creates `~/.xacpx/bots/<name>/` directories or Bot profiles.

Workspace names derived automatically from nonblank input that contains no usable ASCII characters use a stable `workspace-<8hex>` fallback. For example, Chinese directory basenames no longer all become `workspace`, and the workbench can create Threads from Chinese paths. Existing ASCII normalization is preserved; occupied names receive `-2`, `-3`, and subsequent suffixes. Directory paths retain their original characters, and existing registered names are not migrated.

### Workspace Configuration

| Field | Type | Required | Description |
|------|------|------|------|
| `cwd` | `string` | Yes | Workspace path passed to the agent as its working directory; supports paths starting with `~`, which is expanded to the user's home directory on load |
| `description` | `string` | No | Workspace description metadata for the workbench and workspace-aware UIs; `/ws list` prints id and cwd |
| `dedicated` | `boolean` | No | Written by tooling only: `true` marks a reserved workspace, hidden from pickers and rejected as an explicit target elsewhere. Do not set this by hand. |

### Example

```json
{
  "workspaces": {
    "backend": {
      "cwd": "/Users/name/Projects/backend",
      "description": "backend repo"
    },
    "frontend": {
      "cwd": "/Users/name/Projects/frontend"
    }
  }
}
```

---

## `orchestration` (legacy, ignored)

The orchestration service and its delegate/worker policy no longer exist. The `orchestration` config object is still parsed for backward-compatible loading, but no kernel block reads its fields; changing them has no effect. Group routing and collaboration are Thread policy (`policies.update`), not config-level quotas.

Use `policies.get` / `policies.update` for `routing`, `collaboration`, `memory`, and `isolation`, and `participants.*` for membership.

---

## `later` (removed)

The old `/later` / `/lt` scheduled-task command and `later.defaultMode` config are gone. Durable scheduling is `/schedule` backed by the scheduler block's `scheduled_jobs` table; there is no temporary-session mode and no config default to choose.

---

## `files`

### `files.writeEnabled`

| Field | Type | Required | Description |
|------|------|------|------|
| `writeEnabled` | `boolean` | No | Enables the `files.write` RPC. Defaults to enabled when omitted. Setting `false` makes `files.write` fail with `files-write-disabled`; `files.read` and `files.diff` remain available |

### Example

```json
{
  "files": {
    "writeEnabled": true
  }
}
```

## `remoteExecution`

Controlled B-side hosting for same-account Relay remote sessions. Disabled by default; an empty `allowedAgents` list denies every agent even when enabled. Model credentials and agent environments stay on the executing instance. A-side workspaces keep ownership of their files: remote filesystem and terminal calls are proxied back to the originating workspace.

| Field | Type | Required | Description |
|------|------|------|------|
| `enabled` | `boolean` | No | Expose this daemon as a remote execution host. Defaults to `false`. |
| `allowedAgents` | `string[]` | No | Explicit agent names this daemon may execute for peers. Defaults to `[]` (deny all). |

```json
{
  "remoteExecution": {
    "enabled": true,
    "allowedAgents": ["codex", "claude"]
  }
}
```

Threads may set an optional `executionInstanceId`. Omitting it keeps execution on the local instance. A switch to a different instance always performs a full handoff and never reuses a parked native session.

## `teamRemote`

Explicit opt-in for the same-account remote team narrow link (Relay capability `team.remote.v1`). Disabled by default; local team membership and local dispatch are unchanged. When enabled, a Lead can create a worker on another paired instance or attach one of that instance's existing conversations by passing `memberInstanceId` (and optionally `workspaceId` for remote creation). The target instance validates ownership, runs the member's stored role snapshot (including read-only permission), and reports dispatch status through a durable outbox. Remote targets fail closed when the link is unavailable and never degrade into local execution.

| Field | Type | Required | Description |
|------|------|------|------|
| `enabled` | `boolean` | No | Accept same-account remote team requests and announce the `team.remote.v1` capability over Relay. Defaults to `false`. |
| `linkTtlDays` | `number` | No | Positive retention window in days for an idle remote team link before the target emits `member.unavailable` and cleans it up. Defaults to `7`. |

```json
{
  "teamRemote": {
    "enabled": true,
    "linkTtlDays": 7
  }
}
```

## `conversations` (legacy, ignored)

The automatic-collaboration router and `followupRedispatch` policy no longer exist. `conversations` is still parsed so old config files load, but no kernel block reads it. Group routing and collaboration are Thread policy (`policies.update`); member selection is `DefaultRouterPlugin` plus a `thread/route` hook.

The former Jev settings (`~/.xacpx/jev.json`) and `control.conversations.*` / `control.jev.*` RPCs are also gone.

---
## Environment Variable Overrides

**Prefix rule:** the canonical prefix is `XACPX_`. Every reader below prefers `XACPX_<SUFFIX>` and falls
back to the legacy `WEACPX_<SUFFIX>` (same suffix), so old setups keep working; new setups should use
`XACPX_`. There is no `WEACPX_WEIXIN_SDK` override — the weixin-agent-sdk entry is resolved from the
dependency, not from an env var.

| Environment Variable | Description |
|----------|------|
| `XACPX_CONFIG` (legacy `WEACPX_CONFIG`) | Configuration file path (defaults to `~/.xacpx/config.json`) |
| `XACPX_STATE` (legacy `WEACPX_STATE`) | Runtime metadata path recorded by daemon/consumer-lock code (defaults to `~/.xacpx/state.json`). Conversation state lives in `~/.xacpx/xacpx.sqlite` |
| `XACPX_ILINK_APP_ID` (legacy `WEACPX_ILINK_APP_ID`) | The `iLink-App-Id` header carried by the WeChat channel's outbound requests. When left empty, this header is not sent (backward compatible) |
| `XACPX_PLUGIN_HOME` (legacy `WEACPX_PLUGIN_HOME`) | Plugin install root (defaults to `~/.xacpx/plugins`) |
| `XACPX_PLUGIN_REGISTRY` (legacy `WEACPX_PLUGIN_REGISTRY`) | npm registry used by `xacpx plugin add/update` (defaults to public npm so bun/npm don't inherit a company mirror that 404s `@ganglion/*` optionals; must be a valid http(s) URL) |
| `XACPX_DAEMON_ARG0` (legacy `WEACPX_DAEMON_ARG0`) | Daemon argv[0] written by the daemon controller for POSIX restart/stop scripts. `XACPX_CLI_COMMAND` is no longer read |
| `XACPX_ORCHESTRATION_SOCKET` (legacy `WEACPX_ORCHESTRATION_SOCKET`) | Removed. There is no orchestration IPC socket; requests use `POST /api/rpc`, `WS /ws/rpc`, and the Relay tunnel |
| `XACPX_BRIDGE_*` (legacy `WEACPX_BRIDGE_*`) | Removed. No in-process runtime reads these names; configure permissions, limits, and env policy in `config.json` (`transport.*`) |

The core also writes its own child env under the canonical name (`XACPX_DAEMON_RUN`, …); readers still
resolve either prefix.

---

## Minimal Configuration

The following configuration is enough to start normally:

```json
{
  "transport": {},
  "agents": {},
  "workspaces": {}
}
```

`transport.type` defaults to `"acpx-bridge"`, and other fields can be left empty or omitted. `agents` and `workspaces` can be left empty and created later via commands in chat.

---

## Automatic-approval direct reviewer (`autoReview.direct` settings key)

The `auto` thread gear's Tier-2 reviewer can call a user-configured model directly over HTTPS. It is configured through the scoped settings store (not `config.json`) under the instance-scoped key `autoReview.direct`, written with `settings.update` and read with `settings.get`:

- Stored shape: `{enabled, transport, baseUrl?, model?, apiKey?, timeoutMs?}` where `transport` is `"openai-chat"` or `"anthropic"`. `baseUrl` defaults per transport (`https://api.openai.com` / `https://api.anthropic.com`) and must use `https://` (plain `http://` is accepted only for loopback hosts when an explicit host test switch is on). `timeoutMs` is clamped to `[1000, 30000]` (default `12000`). Unknown keys are rejected.
- Read view: `settings.get` never returns `apiKey` — the field is physically absent and replaced by `hasApiKey: boolean` (a full-record read replaces the nested value with the same view). The stored value does carry the key on this host so sparse updates can keep it: an empty string or an omitted `apiKey` keeps the previous key, `apiKey: null` or `clearApiKey: true` clears it, and a `null` overall value restores defaults. Errors never echo key material.
- Runnable only when `enabled` is true and both `model` and `apiKey` are present; otherwise Tier-2 falls back to the pooled local ACP read-only reviewer, then to a human confirmation.
- Connectivity check: the plugin-namespace RPC `plugin.auto_review.probe` (not a core RPC) resolves stored + request values sparsely and returns exactly one outcome: `"ok"`, `"auth_failed"`, `"network_error"`, or `"model_unavailable"`. It never returns upstream bodies or credential material.

## Changing configuration

Edit `config.json` and restart the daemon, or use the Web workbench **Settings** panel. Settings are stored as scoped key/value pairs through `settings.get` and `settings.update`; instance-scoped writes require `instanceId`. Conversation, member, policy, and workspace settings are changed through Thread RPCs, not this file.

[`docs/config-command.md`](./config-command.md) records the removed `/config` command for older links.
