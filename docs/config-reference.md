# xacpx Configuration Reference

`~/.xacpx/config.json` is xacpx's main configuration file.

Conversation member concurrency is Topic metadata, not a daemon-wide setting in
this file. Create a Topic through Control/Relay with optional
`maxConcurrentMemberTurns` (integer 1–64); omission preserves existing scheduling.
The limit is creation-only in Phase 10A. It caps physical member execution without
granting filesystem parallelism. See [Conversation runtime](conversation-runtime.md#topic-execution-concurrency-phase-10a).

Phase 10C `worktree-per-member` is also Topic metadata. It requires a clean registered
Git root and uses managed member directories; there is no arbitrary path override.
Explicit preview/integration/recovery/cleanup through Control/Relay requires
`files.writeEnabled: true`. Agent permissions and Phase 10B effect policies remain
separate. See [Managed worktrees](conversation-runtime.md#managed-worktrees-and-explicit-integration-phase-10c).

If you want to manage WeChat/Feishu message channels, see [`docs/channel-management.md`](./channel-management.md). If you want to modify part of the configuration directly from chat instead of hand-editing JSON, see [`docs/config-command.md`](./config-command.md).

## Full Example

```json
{
  "language": "zh",
  "transport": {
    "type": "acpx-bridge",
    "sessionInitTimeoutMs": 120000,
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
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true }
  ],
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
  },
  "orchestration": {
    "maxPendingAgentRequestsPerCoordinator": 3,
    "allowWorkerChainedRequests": false,
    "allowedAgentRequestTargets": [],
    "allowedAgentRequestRoles": [],
    "maxParallelTasksPerAgent": 3
  },
  "later": {
    "defaultMode": "temp"
  }
}
```

---

## `language`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `language` | `"en"` \| `"zh"` | 否 | 选择 xacpx 运行时输出（聊天回复、CLI 输出、编排提示词等）的语言；缺省时按系统 locale 推断：先看 `$LC_ALL`/`$LC_MESSAGES`/`$LANG`，再回退到系统 locale（`zh*` → 中文，否则英文）；可用 `/config set language en` 修改；改后需 `xacpx restart` 生效 |

> **Windows 提示**：`cmd.exe`/PowerShell 默认不设置 `LANG` 等 POSIX 环境变量，自动探测改为读取系统 locale（经 `Intl`，可识别中文 Windows）。若自动结果不准，显式设置最可靠：`/config set language zh`。

---

## `transport`

How xacpx runs agent sessions. A turn always goes: `BridgeTransport` → bridge subprocess → the native ACP `RuntimeEngine` → your agent. There is no external CLI in that path.

| Field | Type | Required | Description |
|------|------|------|------|
| `type` | `"acpx-bridge"` | No | The only supported topology; defaults to `"acpx-bridge"`. A config still holding the removed `"acpx-cli"` value is migrated on load, not rejected |
| `sessionInitTimeoutMs` | `number` | No | Session initialization timeout (milliseconds), defaults to `120000` (2 minutes) |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | No | Permission mode, defaults to `"approve-all"` |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | No | Permission policy for non-interactive scenarios, defaults to `"deny"`. `"fail"` refuses startup and session creation when the agent cannot ask a human |
| `permissionPolicy` | `string` | No | Inline JSON permission policy, parsed by xacpx itself (not a file path); not enabled when omitted |
| `turnIdleTimeoutSeconds` | `number` | No | Inactivity watchdog for in-flight agent turns. If a turn produces no streamed agent activity (output/tool/thought/usage/plan/command event) for this many seconds, it is aborted and reported as `Turn timed out due to inactivity`, reclaiming its slot. The timer resets on every streamed event, so long but actively-working turns are unaffected — **but a single tool call that stays silent for the whole window (e.g. `sleep`, a long compile/clone with no interleaved output) will still trip it**; raise this value or set `0` for workloads with long silent operations. Defaults to `600` (10 minutes); `0` disables the watchdog. Each reclaim is logged as `control.turn.idle_timeout` (with the session and the concrete threshold) for diagnosis |
| `preferLocalAgents` | `boolean` | No | Prefer a locally-installed native agent CLI over the managed `npx -y <pkg>` adapter pin when one is on `PATH` (currently `opencode`, `kilocode`, plus the local-fallback drivers `reasonix` and `omp`). Avoids a per-cold-start npm-registry fetch — faster and immune to network blips (e.g. `ECONNRESET` during agent init). Defaults to `true`; set `false` to always use the pinned adapter. A per-agent `command` override still takes precedence |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | No | Local exact-version overrides for xacpx-managed ACP adapters. Values must be exact semver versions, not ranges or tags. Omitted entries use xacpx's tested defaults (`codex` `2.2.2`, `claude` `0.107.2` in this release). Prefer the `xacpx adapter` CLI below over editing this object by hand |
| `adapterRegistry` | `string` | No | npm registry used only for xacpx-managed Codex/Claude adapters. Defaults to `https://registry.npmjs.org/` and does **not** inherit the machine/company npm default. Change it with `xacpx adapter registry set <url>`; only credential-free HTTP(S) URLs are accepted |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | No | Advanced: overrides the 64 MiB ceiling on agent → host inbound ACP messages. Applies to the runtime worker lane (host process env, never agent env). `null`/absent follows the default; `0` disables the limit (not recommended). Changing it requires recycling warm workers |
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

Starts a bridge child process (`src/bridge/bridge-main.ts`) that hosts the native ACP `RuntimeEngine`. Every session gets a runtime worker child process that speaks ACP to the agent and streams events back over the bridge's stdin/stdout NDJSON protocol. The daemon never drives an agent itself, and a crash in one worker cannot take the daemon down with it.

Earlier releases offered a second `"acpx-cli"` topology that spawned an external CLI per operation. It is gone: configs that still carry `"acpx-cli"` are migrated to `"acpx-bridge"` on load.

### Retired `transport` fields

| Field | Status |
|------|------|
| `command` | Removed. The engine launches agents itself, so there is no external binary path to override. Per-agent `agents.<name>.command` still overrides a specific agent |
| `engine` | Removed. There is one engine |
| `queueOwnerTtlSeconds` | Removed. Warm runtime workers recycle on their own idle policy instead of an external owner TTL |

A config file containing these keys still loads; they are ignored.

### Warm workers and cold starts

Agent conversation state lives in the runtime worker, not in the daemon. A worker that has served a turn stays warm and reuses the already-initialized ACP session, so the next message skips adapter boot and `session/load` (usually a few to tens of seconds). A worker that sees no traffic for roughly a minute is recycled, and the next message pays a cold start again. Two levers matter here:

- `sessionInitTimeoutMs` — how long startup may take before it is reported as a failed init.
- `preferLocalAgents` — with `true` (default), even the first cold start skips the npm fetch when a local agent binary is installed.

After the daemon stops, no worker lingers: shutdown releases worker processes it owns, and orphan sweeps are handle-bound so they never guess at a PID.

### Automatic orchestration MCP injection

When xacpx starts a session that carries orchestration identity (`mcpCoordinatorSession`, optionally `mcpSourceHandle`), the runtime adds a stdio MCP server named `xacpx` to the ACP session's `mcpServers` before the session is created. The tool prefix is therefore `mcp__xacpx__*` (e.g. `mcp__xacpx__delegate_request`, `mcp__xacpx__scheduled_create`), so the agent sees orchestration and scheduled-task tools. Sessions without orchestration identity get no injected server.

Because the server is passed through the ACP session parameters, xacpx writes nothing into the working directory or into any agent-owned config: no `.acpxrc.json`, no `~/.acpx/config.json`, no replaced agent home.

The default injection command is resolved in the following order:

1. `XACPX_CLI_COMMAND` (legacy `WEACPX_CLI_COMMAND` still honored as fallback)
2. `XACPX_DAEMON_ARG0` + the current Node executable (legacy `WEACPX_DAEMON_ARG0` fallback)
3. The current process entry `process.argv[1]` + the current Node executable
4. `xacpx`

If xacpx is not launched through the standard CLI/daemon, or the path needs special wrapping, you can explicitly set `XACPX_CLI_COMMAND`, for example:

```bash
XACPX_CLI_COMMAND="node /path/to/xacpx/dist/cli.js" xacpx run
```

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

When enabled, xacpx writes the key latencies of a Weixin inbound message from receipt to final outbound completion (the text final; including media send completion if media is present) into a separate file `~/.xacpx/runtime/perf.log`. There is one line per checkpoint, with a final `turn.done` summary line.

| Field | Type | Required | Description |
|------|------|------|------|
| `enabled` | `boolean` | No | Whether to enable perf debug logging, defaults to `false` |
| `maxSizeBytes` | `number` | No | Maximum size of a single perf.log file, defaults to `5242880` |
| `maxFiles` | `number` | No | Number of rotated perf.log files to retain, defaults to `3`; `0` means the current file is deleted directly once it exceeds the size |
| `retentionDays` | `number` | No | Number of days after which expired rotated perf.log files are cleaned up, defaults to `7` |

Note: `logging.perf.enabled` is bound at `buildApp()` time; changing this configuration requires restarting the daemon to take effect. Currently only the built-in Weixin channel is wired into perf tracing; other plugin channels do not write their own turns even with this switch enabled. Weixin outbound media records `reply.media_sent` / `reply.media_done`, and the latency includes the total time for local safety checks, uploading to the Weixin CDN, and sending the media message; it does not break down the upload and send phases separately.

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
- This configuration is the **global default value**; a channel may override it via `channels[].replyMode`, and a session may override both via `/replymode`. Precedence: session override → `channels[].replyMode` → `channel.replyMode` → `verbose`.
- You can use `/replymode` to set an override for the **current logical session**
- `/replymode reset` clears the current session override, falling back to the channel default (`channels[].replyMode`) if set, otherwise `channel.replyMode`
- `final` only affects whether text is sent in real time; it does not change how the transport generates output

### `channel.ownerIds`

| Field | Type | Required | Description |
|------|------|------|------|
| `ownerIds` | `string[]` | No | Sender ids the operator trusts as channel owners. Group turns from these senders pass owner-gated command authorization (control commands, `/later`, in-session `scheduled_*` tools) even when the channel protocol carries no group-role information. |

Notes:

- WeChat carries **no group-role information** at the protocol level, so without `ownerIds` every privileged command in a WeChat group is denied for everyone — including the operator. Add your own sender id here to authorize yourself.
- The same field is available per channel as `channels[].ownerIds` (use the sender id format of that channel: WeChat `from_user_id`, Feishu `open_id`, Yuanbao account id).
- A sender in `ownerIds` is treated as owner in addition to whatever the channel itself reports (e.g. Yuanbao's `bot_owner_id` detection still works).
- Setting `ownerIds` to an empty array (`[]`) is an explicit revocation: turns on this channel are recorded with owner = false (unless the channel itself reports an owner), which also clears any previously recorded owner state. Removing the field entirely means "not configured" and leaves channel-reported ownership untouched.
- **How to find your sender id**: send any privileged command (e.g. `/clear`) in the group; the denial is logged to `~/.xacpx/runtime/app.log` as a `command.blocked` entry whose `senderId` field is the id to put into `ownerIds`.

```json
{
  "channel": {
    "type": "weixin",
    "ownerIds": ["wxid_xxxxxxxx"]
  }
}
```

### Backward Compatibility

The `wechat.replyMode` in old configuration files still works; it is automatically mapped to `channel.replyMode` on load. After saving, it is written in the `channel` format.

---

## `channels`

Multi-channel runtime configuration. Defines the list of message channels to start. When omitted, it is generated automatically based on `channel.type` (the old single-channel configuration).

It is recommended to manage this section of configuration through the channel CLI:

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
| `id` | `string` | Yes | Unique channel identifier (must be non-empty and unique across `channels[]`; the only built-in channel is `"weixin"`; plugins register types like `"feishu"`, `"yuanbao"`, `"discord"`, `"relay"`). Core does not require `id === type` — that equality is a per-plugin convention (the Yuanbao provider enforces it for itself); multi-account plugins such as Feishu/Discord use distinct ids per account |
| `type` | `string` | Yes | Channel type. The only built-in channel type is `"weixin"`. `"feishu"` is provided by `@ganglion/xacpx-channel-feishu`, `"yuanbao"` is provided by `@ganglion/xacpx-channel-yuanbao`; other types are provided by installed plugins |
| `enabled` | `boolean` | No | Whether to enable. Defaults to `true` |
| `replyMode` | `"stream"` \| `"final"` \| `"verbose"` | No | Per-channel default reply mode. When set, it overrides the global `channel.replyMode` for this channel; when omitted, the channel falls back to `channel.replyMode`. The per-session `/replymode` override still takes precedence over this. |
| `ownerIds` | `string[]` | No | Per-channel trusted owner sender ids; see [`channel.ownerIds`](#channelownerids). Group turns from these senders pass owner-gated command authorization. |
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
| `options.trustGroupOwner` | `boolean` | No | Opt-in group-owner command authorization. When `true`, the plugin queries the Feishu chat owner (GET `/im/v1/chats/{chat_id}`, cached 5 minutes, 10 s timeout; needs the `im:chat:readonly` scope) and asserts `isOwner` on group turns whose sender is that owner, letting owner-gated control commands (`/use`, `/session new`, in-session `scheduled_*` tools, ...) work without listing senders in [`channel.ownerIds`](#channelownerids). Every group turn records an explicit owner boolean (non-owner, feature-off, and failed lookups all record `isOwner: false`), so a member turn overwrites a previous owner turn's state on the persistent route instead of inheriting it. **Only enable when you control who can add this bot to groups**: anyone who creates a group and adds the bot is its owner, and control commands execute with the operator's authority; a transferred-away owner keeps command authority until the 5-minute cache expires. Failed or ownerless lookups are short-circuit cached for 30 seconds so a misconfigured scope cannot cost one REST request per group message. Defaults to `false` |

For Conversation-bound Feishu group messages, `trustGroupOwner` uses only an
unexpired owner cache entry at admission. A cache miss supplies `isOwner: false`
from the adapter; the shared `channel.ownerIds` / `channels[].ownerIds` policy
still contributes to the final durable owner flag. Ingress is accepted without
waiting for REST; a background refresh after
acceptance can authorize later turns, never the accepted turn. Ordinary Session
and control-command paths retain the awaited lookup described above.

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

### WeChat Channel Extended Configuration (`openclaw.json`)

The `options` of the built-in weixin channel is currently an empty object; the following fields are read from a separate `openclaw.json` file (the path defaults to `~/.xacpx/state/openclaw.json` and can be overridden with the environment variable `OPENCLAW_CONFIG`). This is an extension point xacpx carried over from openclaw, and **it is not the same file as the main `~/.xacpx/config.json`**.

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

WeChat only:

```json
{
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true }
  ]
}
```

WeChat + Feishu:

```json
{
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

The registered agent mapping, keyed by agent name (used by `/agent add`, `/session new --agent`).

### Agent Configuration

| Field | Type | Required | Description |
|------|------|------|------|
| `driver` | `string` | Yes | Agent driver name. xacpx maps it to a launch through [src/acp/agent-registry.ts](../src/acp/agent-registry.ts) |
| `command` | `string` | No | Explicitly specify the raw command for an agent. This has highest priority, including over xacpx-managed Codex/Claude adapter pins. **Mutually exclusive with `argv`**. On Windows, new multi-token `command` values cannot be launched losslessly — use `argv` instead (see below). A historical session `transport_agent_command` is still launched as recorded when it round-trips losslessly; otherwise the session fails closed until it is rewritten |
| `argv` | `string[]` | No | Exact executable + argument boundaries (`["C:\\Program Files\\agent.exe", "--acp", ...]`). First element must be a non-empty executable; every element reaches the agent verbatim (spaces, backslashes, empty strings preserved). **Mutually exclusive with `command`**. This is the only lossless launch form on Windows. Mutating `argv` creates a NEW session identity (content-addressed alias); old sessions keep their recorded identity |
| `model` | `string` | No | Default LLM model id for this agent's sessions (e.g. `gpt-5.2[high]`), applied as the session's initial model. A session-level model (`/session new --model` or `/model`) overrides it. When omitted, the agent adapter's default is used |
| `modelCandidates` | `string[]` | No | Optional model ids shown as suggestions in Relay Web. They are not adapter-verified. Changing `command`, `argv`, or the managed adapter pin invalidates the capability cache because the launch identity changed. Do not put secrets or the adapter command in this list |

Cold model enumeration goes through a single inspector seam: `src/transport/acpx-model-inspector.ts` is the sole wrapper around the native ACP model inspector (`inspectNativeAcpModels`, 75 s timeout; 120 s when the launch is an npx cold start), which reads the adapter's model catalog **without creating a session and without a user prompt** — xacpx resolves the agent argv upstream and only maps the snapshot onto `AgentCapabilityProbeResult`. `control.agents.capabilities.get` reads an owned runtime, a saved model list, or an ordinary session, and can run that probe (an explicit refresh always re-probes). A probe that cannot authenticate or cannot enumerate models returns that state. It does not invent a Claude or Codex catalog.

A verified model list is persisted in the regenerable `capability_lists` section of `state.json`, keyed by agent + launch identity (driver, settings policy, adapter pin/command/argv, registry) + auth material, so a daemon restart keeps showing the list. Workspace cwd is not part of the key: every workspace of that agent on this daemon reuses the same list. The daemon process is the instance boundary; another instance has its own `state.json`. Changing any of the remaining keys yields a different key: an old list is never reused for a new adapter pin, and lists saved under the previous workspace-scoped key are left unread until retention pruning. A refresh still probes in the workspace that requested it, so a workspace whose project-level configuration publishes a different catalog replaces the shared list for the other workspaces until the next refresh; the adapter re-validates the model id when a session starts. An explicit "Fetch model list" (`probe: true`) always re-probes instead of replaying the saved list; when that refresh fails, the saved list is still returned but the state carries a `reason` marking it as not freshly verified. A corrupt or malformed cache entry is dropped on load, never blocking startup.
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

The following built-in templates are used when you send `/agent add <name>` via WeChat, or run `xacpx agent add <name>` in the terminal; in the terminal you can also use `xacpx agent templates` to view the template list. Adding an agent that already exists with the same configuration is an idempotent operation; if an agent with the same name already has a different configuration, the command prompts you to delete it first and will not silently overwrite the custom configuration.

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

The registered workspace mapping, keyed by workspace name (used by `/workspace new`, `/session new --ws`).

When the configuration is first created, a `home` workspace is automatically seeded (with `cwd` as `~`) so it works out of the box; if you do not need it, you can delete it with `xacpx workspace rm home`.

New Bots default to a dedicated workspace created by their daemon under `~/.xacpx/bots/<workspace-name>/`. Selecting an existing workspace uses that workspace instead. Each generated directory is registered in `workspaces` with its path, a description containing the original Bot name, and `dedicated: true`. A dedicated workspace is private to its Bot: it never appears in workspace pickers or lists (dashboard, `/workspaces`, `xacpx workspace list`), and other Bots, sessions, or Group Topics cannot select it. Deleting the Bot (with the workspace-deletion option) removes the directory and its registration.

Editing a Bot's workspace can also allocate one: the dashboard's "New workspace" choice on an existing Bot makes the daemon create and register a dedicated directory (named after the Bot) and update the profile. That is offered only when the instance advertises `bots.dedicated-workspace-update.v1` and the Bot does not already own a dedicated workspace — replacing an owned directory would leave its registration with no owner — and the request is refused with `dedicated_workspace_exists` otherwise.

Workspace names derived automatically from nonblank input that contains no usable ASCII characters use a stable `workspace-<8hex>` fallback. For example, Chinese directory basenames no longer all become `workspace`, and the dashboard can create sessions from Chinese paths. Existing ASCII normalization is preserved; occupied names receive `-2`, `-3`, and subsequent suffixes. Directory paths retain their original characters, and existing registered names are not migrated.

### Workspace Configuration

| Field | Type | Required | Description |
|------|------|------|------|
| `cwd` | `string` | Yes | Workspace path passed to the agent as its working directory; supports paths starting with `~`, which is expanded to the user's home directory on load |
| `description` | `string` | No | Description information, used for display by the `/workspaces` command |
| `dedicated` | `boolean` | No | Written by the daemon only: `true` marks a Bot's private workspace, hidden from pickers and rejected as an explicit target elsewhere. Do not set this by hand. |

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

## `orchestration`

Controls the default guard policy for when an agent initiates a delegate request.

### `orchestration.*`

| Field | Type | Required | Default | Description |
|------|------|------|--------|------|
| `maxPendingAgentRequestsPerCoordinator` | `number` | No | `3` | The upper limit of agent-initiated delegate tasks simultaneously in `needs_confirmation` / `running` state under a single coordinator |
| `allowWorkerChainedRequests` | `boolean` | No | `false` | Whether to allow worker sessions to initiate further delegate requests. Denied by default to avoid multi-hop fan-out |
| `allowedAgentRequestTargets` | `string[]` | No | `[]` | Allowlist of target agents that an agent may specify when initiating a delegate. An empty array means no additional restriction |
| `allowedAgentRequestRoles` | `string[]` | No | `[]` | Allowlist of roles that an agent may use when initiating a delegate. An empty array means no additional restriction |
| `maxParallelTasksPerAgent` | `number` | No | `3` | The upper limit of parallel delegate tasks each agent may run simultaneously (integer ≥ 1), counted globally across all coordinators and workspaces. `parallel: true` tasks exceeding the limit are created in `queued` state and do not occupy an acpx session; when a slot is freed, they are automatically promoted to `running` in creation-time order and begin execution. `queued` tasks still count toward the `maxPendingAgentRequestsPerCoordinator` quota |
| `progressHeartbeatSeconds` | `number` | No | `300` | Interval (seconds) for emitting progress heartbeats on long-running delegate tasks. Accepts any finite number; falls back to `300` when omitted or non-finite |

### Example

```json
{
  "orchestration": {
    "maxPendingAgentRequestsPerCoordinator": 5,
    "allowWorkerChainedRequests": false,
    "allowedAgentRequestTargets": ["claude", "codex"],
    "allowedAgentRequestRoles": ["reviewer", "planner"],
    "maxParallelTasksPerAgent": 5
  }
}
```

---

## `later`

### `later.defaultMode`

The default execution session mode for scheduled tasks (`/lt`).

- `"temp"` (default): at the scheduled time, create a temporary session to execute, which is destroyed once finished.
- `"bind"`: at the scheduled time, send to the current session that was bound at creation.
- A single task can use `--temp` / `--bind` to override the default value.

---

## `files`

File tree operations configuration for relay-web file browser.

### `files.writeEnabled`

| Field | Type | Required | Description |
|------|------|------|------|
| `writeEnabled` | `boolean` | No | Enable or disable file writes and structured Git mutations in relay-web. Git mutations include stage/unstage/commit, fetch, fast-forward-only pull, push, branch switch/create, managed worktree creation, and Conversation worktree preview/integration/recovery/cleanup. Read-only file browsing/download and Git status remain available. Defaults to `false` (write disabled). Writing this file hot-applies on the config watcher, and the instance dialog's file-write switch (`control.files.settings.update`) applies it immediately without a restart |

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

Sessions and Bots may set an optional `executionInstanceId`. Omitting it keeps execution on the local instance. A switch to a different instance always performs a full handoff and never reuses a parked native session.

## `conversations.followupRedispatch`

Multi-round Group handoff, on by default. A followup wake may dispatch new assignments, a Run's work window renews by `max(8, shortage)` (audited once per `budgetEpoch`) instead of failing on budget, the sender's returning wake is reserved when it dispatches, and an explicit Run completes only when the whole-Run waiting graph owes nothing. Set `false` to restore the pre-V2 batch-scoped behavior byte for byte.

```json
{
  "conversations": {
    "followupRedispatch": true
  }
}
```

---

## `conversations.router`

Automatic collaboration for a Group Run. The section is optional. Omitted, or `enabled` other than `true`, leaves the feature off. Relay Web's instance-management dialog (the gear on the session tab) is the control surface: it flips `enabled` through `control.conversations.router.set`, and the daemon fills in `command` itself when there is none, so a fresh install needs no operator-supplied router. `control.conversations.router.update` patches any of the three fields for operators who bring their own router. Every patch touches only the keys it names, re-resolves availability, and hot-applies without a restart, so a hand-edited config.json keeps every unrelated field. Editing the file by hand keeps working and is picked up on the next daemon start (or the next write).

| Field | Type | Required | Description |
|------|------|------|------|
| `enabled` | `boolean` | No | `true` runs the capability probe when availability is resolved — at daemon start and whenever the switch is flipped. Any other value leaves automatic collaboration off |
| `command` | `string` | No | Executable. It must answer `--capabilities` and exit before any `--decide` process starts. When it is absent and the switch is turned on, the daemon writes the bundled default router (below) |
| `authEnv` | `string` | No | Name of an environment variable. The variable must be non-empty before the probe runs. The value is not written to logs |

`--capabilities` prints one JSON object. Every field below must be `true`.

- `toolsDisabled`
- `filesystemDisabled`
- `terminalDisabled`
- `permissionInteractionDisabled`
- `messagingDisabled`
- `orchestrationDisabled`
- `structuredOutputOnly`

A prompt that tells a model not to use tools is not this proof. The startup status is one of `disabled-by-config`, `unsupported`, `ready`, or `failed`. `unsupported` means the report did not prove the limit. `failed` means the command is missing, auth is empty, the probe failed, the probe timed out, or the report could not be read. `xacpx doctor` reports the same status. `ready` and the default off state pass. `unsupported` warns. `failed` fails the check.

`control.conversations.router.get` returns that availability to Relay Web. `control.conversations.router.set` flips `enabled` and re-resolves it in place. `control.conversations.router.update` patches any of the three fields and answers with the availability plus the persisted section, which is how the dialog can show what is configured instead of offering a blank field.

### The bundled default router

With a Jev key configured, the bundled router makes at most two finite-choice calls per decision: choose the next action from durable results, then choose an enabled member. It can investigate, produce, verify, revise, answer, complete or ask for human input across task domains. Produced work requires verification of the latest deliverable before completion is available; a simple answer does not force extra members to speak. Action confidence below 0.6, unknown actions or failed action calls fall back to lead analysis only before any member result; later action uncertainty pauses as waiting-human. Member-selection uncertainty retains a confident action and uses the eligible lead or first candidate, preserving independent verification. Repeated identical member results also pause. See [automatic collaboration](conversation-runtime.md#bundled-adaptive-collaboration).

Without a key, automatic collaboration resolves to failed / jev-not-configured and the composer hides it. The daemon passes Jev settings to --decide only through the environment (XACPX_JEV_ENDPOINT, XACPX_JEV_API_KEY, XACPX_JEV_PROXY, XACPX_JEV_MODEL), never argv. The fan-out described below is kept only as the no-key code path.

### Jev settings (`~/.xacpx/jev.json`)

Not part of config.json. Written atomically at mode 0600 next to the config and edited through `control.jev.update` (Relay Web instance dialog). Keys: `endpoint` (default `https://api.typesafe.ai/v1/systemone`), `apiKey` (reported only as `keyMasked`), `proxyUrl` (optional; empty uses the daemon's `HTTPS_PROXY`/`https_proxy`), `model` (pinned `jev-1.13.0`). `control.jev.test` makes a live call and maps 451 to `region-blocked` and 401/403 to `bad-key`.

- **Proxy selection.** The explicit `proxyUrl` wins over `HTTPS_PROXY`/`https_proxy`; either way, `NO_PROXY`/`no_proxy` (daemon environment) is honored for the endpoint host, so a matching entry sends the call direct even with an explicit Jev proxy. Matching follows the curl convention: `*` alone exempts everything; a host name matches itself and its subdomains on label boundaries (`example.com`, `.example.com` and `*.example.com` all match `example.com` and `api.example.com`, never `badexample.com`); IP literals (`10.0.0.1`, `::1`, `[::1]`) match only that address, and IP CIDRs (`10.0.0.0/8`, `fd00::/8`) match addresses inside them; an optional `:port` (`example.com:8443`, `[::1]:8443`) restricts an entry to the target's effective port. Entries are comma- and/or whitespace-separated; unreadable entries are ignored.
- **Secrets on the wire.** `proxyUrl` is reported with any `user:pass@` replaced by `***@`, and saving that masked value back keeps the stored credentials; saving the `keyMasked` preview back as `apiKey` likewise keeps the stored key (any other masked-looking value is rejected). Every Jev failure message (network errors, proxy CONNECT refusals, `http-error` response excerpts, `control.jev.test` results, router fallback reasons) has proxy credentials and the API key redacted to `***`.


Turning the switch on with no `command` configured writes this repository's own router, `dist/conversations/default-router-main.js`, and probes it. It is a real decision process held to the same contract as any operator's: it reports all seven restrictions above, and `production-router.ts` installs the engine only after that report is proven, so the default earns `ready` through the identical proof rather than a special case.

The legacy no-key policy fans the request out to every enabled member once, in parallel, then completes. Production automatic mode uses the adaptive Jev policy above. A configured custom command always wins, and the daemon only writes the default when none is present. The restricted router never accesses the filesystem or tools; members perform concrete work through the ordinary durable executor.

The `unsupported` status still means the report did not prove the limit, and `failed` still means the command is missing, auth is empty, the probe failed, the probe timed out, or the report could not be read.

### Example

```json
{
  "conversations": {
    "router": {
      "enabled": false
    }
  }
}
```

---

## Environment Variable Overrides

**Prefix rule:** the canonical prefix is `XACPX_`. Every reader below prefers `XACPX_<SUFFIX>` and falls
back to the legacy `WEACPX_<SUFFIX>` (same suffix), so old setups keep working; new setups should use
`XACPX_`. There is no `WEACPX_WEIXIN_SDK` override — the weixin-agent-sdk entry is resolved from the
dependency, not from an env var.

| Environment Variable | Description |
|----------|------|
| `XACPX_CONFIG` (legacy `WEACPX_CONFIG`) | Configuration file path (defaults to `~/.xacpx/config.json`) |
| `XACPX_STATE` (legacy `WEACPX_STATE`) | State file path (defaults to `~/.xacpx/state.json`) |
| `XACPX_ILINK_APP_ID` (legacy `WEACPX_ILINK_APP_ID`) | The `iLink-App-Id` header carried by the WeChat channel's outbound requests. When left empty, this header is not sent (backward compatible) |
| `XACPX_PLUGIN_HOME` (legacy `WEACPX_PLUGIN_HOME`) | Plugin install root (defaults to `~/.xacpx/plugins`) |
| `XACPX_PLUGIN_REGISTRY` (legacy `WEACPX_PLUGIN_REGISTRY`) | npm registry used by `xacpx plugin add/update` (defaults to public npm so bun/npm don't inherit a company mirror that 404s `@ganglion/*` optionals; must be a valid http(s) URL) |
| `XACPX_CLI_COMMAND` / `XACPX_DAEMON_ARG0` (legacy `WEACPX_*`) | Explicit xacpx command used for orchestration MCP injection (see [transport](#automatic-orchestration-mcp-injection)) |
| `XACPX_ORCHESTRATION_SOCKET` (legacy `WEACPX_ORCHESTRATION_SOCKET`) | Orchestration IPC socket path override |
| `XACPX_BRIDGE_*` (legacy `WEACPX_BRIDGE_*`) | Set by the daemon for its bridge child process: `PERMISSION_MODE`, `NON_INTERACTIVE_PERMISSIONS`, `PERMISSION_POLICY`, `ACPX_MAX_MESSAGE_BYTES`, `ACPX_TERMINAL_MAX_OUTPUT_BYTES`, `AGENT_ENV_ALLOW`, `AGENT_ENV_BLOCK`, `SESSION_INIT_TIMEOUT_MS`, `GENERATION_FILE`, `ELICITATION_FORM_CAPABLE`, `PERMISSION_INTERACTION_CAPABLE` |

The core also writes its own child env under the canonical name (`XACPX_DAEMON_RUN`, …); readers still
resolve either prefix.

---

## Minimal Configuration

The following configuration is enough to start normally:

```json
{
  "transport": {},
  "agents": {},
  "workspaces": {},
  "orchestration": {}
}
```

`transport.type` defaults to `"acpx-bridge"`, and other fields can be left empty or omitted. agents and workspaces can be left empty for now and created later via commands in chat.

---

## Modifying Configuration via Chat Commands

xacpx supports modifying **some supported fields** via `/config` and `/config set <path> <value>`.

Note:

- `/config` is not an arbitrary JSON editor
- Only paths in the allowlist may be modified
- `agents.<name>.*` / `workspaces.<name>.*` may only be modified when the target already exists

See [`docs/config-command.md`](./config-command.md).
