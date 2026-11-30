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
    "command": "acpx",
    "sessionInitTimeoutMs": 120000,
    "permissionMode": "approve-all",
    "nonInteractivePermissions": "deny",
    "queueOwnerTtlSeconds": 1800,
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

How xacpx communicates with the acpx backend.

| Field | Type | Required | Description |
|------|------|------|------|
| `type` | `"acpx-cli"` \| `"acpx-bridge"` | No | Communication method, defaults to `"acpx-bridge"`. See notes below |
| `command` | `string` | No | Explicitly specify the acpx binary path. When omitted, it is looked up automatically by priority. Custom commands remain supported for ordinary requests but cannot provide Conversation enforced read-only proof |
| `sessionInitTimeoutMs` | `number` | No | Session initialization timeout (milliseconds), defaults to `120000` (2 minutes) |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | No | Permission mode, defaults to `"approve-all"` |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | No | Permission policy for non-interactive scenarios, defaults to `"deny"` |
| `permissionPolicy` | `string` | No | Path to the acpx permission policy file (passed through as `acpx --permission-policy <value>`); not enabled when omitted |
| `queueOwnerTtlSeconds` | `number` | No | acpx queue owner idle time-to-live (seconds), passed through to the prompt command as `acpx --ttl <value>`. Defaults to `1800` (30 minutes); `0` = live forever. See the "Reducing agent cold starts" notes below |
| `turnIdleTimeoutSeconds` | `number` | No | Inactivity watchdog for in-flight agent turns. If a turn produces no streamed agent activity (output/tool/thought/usage/plan/command event) for this many seconds, it is aborted and reported as `Turn timed out due to inactivity`, reclaiming its slot. The timer resets on every streamed event, so long but actively-working turns are unaffected — **but a single tool call that stays silent for the whole window (e.g. `sleep`, a long compile/clone with no interleaved output) will still trip it**; raise this value or set `0` for workloads with long silent operations. Defaults to `600` (10 minutes); `0` disables the watchdog. Each reclaim is logged as `control.turn.idle_timeout` (with the session and the concrete threshold) for diagnosis |
| `preferLocalAgents` | `boolean` | No | Prefer a locally-installed native agent CLI over acpx's `npx -y <pkg>` fallback when one is on `PATH` (currently `opencode`, `kilocode`, plus the local-fallback drivers `reasonix` and `omp` that aren't in acpx's registry but speak ACP via `<bin> acp`). Avoids a per-cold-start npm-registry fetch — faster and immune to network blips (e.g. `ECONNRESET` during agent init). Defaults to `true`; set `false` to always use acpx's default resolution. A per-agent `command` override still takes precedence |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | No | Local exact-version overrides for xacpx-managed ACP adapters. Values must be exact semver versions, not ranges or tags. Omitted entries use xacpx's tested defaults (`codex` `2.2.2`, `claude` `0.107.2` in this release). Prefer the `xacpx adapter` CLI below over editing this object by hand |
| `adapterRegistry` | `string` | No | npm registry used only for xacpx-managed Codex/Claude adapters. Defaults to `https://registry.npmjs.org/` and does **not** inherit the machine/company npm default. Change it with `xacpx adapter registry set <url>`; only credential-free HTTP(S) URLs are accepted |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | No | Advanced: overrides acpx 0.15.1+'s default 64 MiB ceiling on agent → acpx inbound ACP messages. Applies to the CLI queue-owner lane and the Runtime worker lane (host process env, never agent env). `null`/absent follows upstream; `0` disables the limit (not recommended). Changing it requires recycling warm queue owners / Runtime workers |
| `acpxTerminalMaxOutputBytes` | `number` \| `null` | No | Advanced: host ceiling on retained terminal stdout+stderr bytes. `null`/absent follows upstream behavior. Same lane coverage and recycle requirement as above |

### Managed ACP adapter versions

Conversation enforced read-only additionally requires the bundled acpx 0.22.0
executor, managed Claude ACP 0.78.0 and the default registry. Explicit
`transport.command`, PATH fallback, and unknown or different bundled executor
versions reject read-only policy before Run acceptance. The 0.22.0 executor is
attested by the vendored native-SDK compat run
(`tests/compat/conversation-read-only.test.ts`), which CI gates on Linux and
macOS. Ordinary requests retain the existing command resolution and execution
behavior.

xacpx does not install the Codex or Claude adapter as a package dependency by default. For these two drivers it normally passes an exact `npx -y --registry=<registry> <package>@<version>` command to acpx. Users may opt in to an immutable local release with `xacpx adapter preinstall <codex|claude> [version]`; a validated active local release then replaces the generated npx command. Resolution priority is:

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

### `type` Options

#### `"acpx-cli"`

Spawns the acpx child process directly in the current process. Each operation (prompt/cancel/ensureSession) starts a new process that exits after completion. Internally uses `node-pty` to allocate a PTY.

Suitable for: local development and debugging scenarios.

#### `"acpx-bridge"` (default)

Starts a separate bridge child process (`bridge-main.ts`), inside which acpx runs persistently. All operations are sent via the stdin/stdout JSON protocol as RPCs, so the acpx process is not restarted for every command.

Suitable for: production environments, more stable long-running operation.

### `command` Resolution Priority

Resolution order (highest first):

1. `transport.command` — the explicit override wins outright.
2. The **bundled `acpx` dependency** — xacpx's own `node_modules/acpx` (pinned to an exact version, currently `0.22.0`; no caret), resolved through `require.resolve("acpx/package.json")`.
3. `acpx` in the shell `PATH` — the fallback when no bundled dependency exists.

Explicitly specifying `command` skips tiers 2 and 3 entirely. Note that tier 2 is the *bundled dependency*, not an arbitrary "current project" install: a different or unknown bundled version still fails closed where version-sensitive contracts apply (e.g. read-only enforcement).

### Reducing agent cold starts (`queueOwnerTtlSeconds`)

When acpx receives a prompt, it spins up a **queue owner** background process that holds the actual ACP agent (codex/claude and other adapters) and the model context. The `acpx prompt` that xacpx spawns for each message is just a lightweight frontend that connects to this queue owner over a Unix socket — as long as the owner is still alive, subsequent messages **skip the agent cold start** (adapter boot + `session/new`/`load`, usually a few to tens of seconds).

The queue owner's idle time-to-live is determined by acpx's `--ttl` (acpx's own default is 300 seconds). WeChat conversations naturally have pauses of a few minutes, and once 300 seconds elapse the next message has to cold start. xacpx defaults it to **1800 seconds (30 minutes)**, covering the vast majority of conversation pauses; once truly idle, the agent is automatically reclaimed within 30 minutes, and after the daemon stops it lingers for at most 30 minutes — self-healing and leak-free.

- Larger values (e.g. `3600`) → warmer, but a longer lingering window during runtime.
- `0` → live forever, zero cold starts for all subsequent messages; during runtime each session keeps a resident agent process, with the highest resource usage.
- **Cleanup on daemon stop**: when xacpx stops, it enumerates its own sessions (regular user sessions + orchestration worker sessions) and terminates the corresponding queue owner processes (it only kills the processes, it does not close the acpx session, so the next startup recovers normally from cold). Therefore, even with `ttl=0`, no owner lingers after stopping. This is best-effort: if cleanup fails or times out, owners expire naturally according to their respective TTLs (those with `ttl=0` need manual cleanup), without affecting the stop flow.
- Regular sessions: passed through as `acpx prompt --ttl <value>`; the queue owner spun up by that prompt inherits this TTL.
- Orchestration coordinator sessions (with `mcpCoordinatorSession` set): xacpx pre-starts the queue owner before the prompt, and that owner is also started with this TTL (converted to milliseconds internally), so it likewise enjoys the warm window.
- Commands like `sessions new/ensure` and `cancel` themselves do not carry `--ttl` and are not affected.
- Changing this value requires restarting the daemon to take effect.

### Automatic orchestration MCP injection

Before sending a regular prompt to an acpx session, xacpx temporarily starts acpx's queue owner and, via `ACPX_QUEUE_OWNER_PAYLOAD`, injects a stdio MCP server named `xacpx` (the tool prefix is therefore `mcp__xacpx__*`, e.g. `mcp__xacpx__delegate_request`, `mcp__xacpx__scheduled_create`). This way the agent managed by acpx can see orchestration and scheduled-task tools such as `delegate_request` and `scheduled_create`.

This compatibility path does not write to the working directory's `.acpxrc.json`, nor does it modify `~/.acpx/config.json` or replace the acpx home, so it does not affect acpx's existing sessions, stream logs, or `index.json` mapping relationships.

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
- `final` only affects whether text is sent in real time; it does not change how the acpx transport generates output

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
| `driver` | `string` | Yes | Agent driver type, passed as the first positional argument to acpx |
| `command` | `string` | No | Explicitly specify the raw command for an agent. This has highest priority, including over xacpx-managed Codex/Claude adapter pins. **Mutually exclusive with `argv`**. On Windows, new multi-token `command` values cannot be launched losslessly — use `argv` instead (see below). Historical session `transport_agent_command` values are passed through as an acpx `--agent` selector; acpx 0.13 backfills built-in argv from the session record and fail-closes unsupported custom raw history |
| `argv` | `string[]` | No | Exact executable + argument boundaries (`["C:\\Program Files\\agent.exe", "--acp", ...]`). First element must be a non-empty executable; every element is passed to acpx verbatim (spaces, backslashes, empty strings preserved). **Mutually exclusive with `command`**. This is the only lossless launch form on Windows. Mutating `argv` creates a NEW acpx session identity (content-addressed alias); old sessions keep their recorded identity |
| `model` | `string` | No | Default LLM model id for this agent's sessions (e.g. `gpt-5.2[high]`), passed to acpx as `--model`. A session-level model (`/session new --model` or `/model`) overrides it. When omitted, the agent adapter's default is used |
| `modelCandidates` | `string[]` | No | Optional model ids shown as suggestions in Relay Web. They are not adapter-verified. Changing `command`, `argv`, or the managed adapter pin invalidates the capability cache because the launch identity changed. Do not put secrets or the adapter command in this list |

Cold model enumeration goes through a single inspector seam: `src/transport/acpx-model-inspector.ts` is the sole wrapper around `acpx/runtime`'s `inspectAgentModels` (75 s timeout), which reads the adapter's model catalog **without creating a session and without a user prompt** — xacpx resolves the agent argv upstream and only maps the snapshot onto `AgentCapabilityProbeResult`. `control.agents.capabilities.get` reads an owned runtime, a saved model list, or an ordinary session, and can run that probe (an explicit refresh always re-probes). A probe that cannot authenticate or cannot enumerate models returns that state. It does not invent a Claude or Codex catalog.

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
backslashes, quotes, ...) render JSON-quoted and would re-key the acpx record,
so those configs are rejected until rewritten as `argv`.

Historical sessions that already recorded a raw `transport_agent_command` are
different: xacpx passes that string through as an acpx `--agent` selector (no
split, no guessed argv). acpx 0.13 finds the old session record, backfills
built-in `agent_argv` when the command is in its migration table, and
fail-closes custom raw history that cannot spawn. No `xacpx-managed-*` overlay
or startup state migration is required for that path.

#### xacpx-managed acpx agent aliases

Structured launches (managed Codex/Claude pins, the hermes shim, local fallbacks,
and user `argv`) are exposed to acpx as content-addressed positional aliases
(`xacpx-managed-<driver>-<sha256-prefix>`). At startup xacpx safely merges
`{ "argv": [...] }` for those aliases into `~/.acpx/config.json`'s `agents` node
under a proper-lockfile, preserving every other key and user agent entry. It never
writes `.acpxrc.json`, never overwrites an existing alias with a different argv
(conflicts fail closed), and never prunes stale aliases automatically (old sessions
or pins may still reference them). Existing sessions are never deleted or closed by
an upgrade; when a legacy session record lacks `agent_argv`, xacpx backfills it only
when the record's `agent_command` matches the target argv's canonical identity
exactly, then resumes the same record id.

### Claude third-party provider settings

acpx isolates built-in Claude sessions from Claude **user** settings by default. xacpx
adds a narrower compatibility layer for third-party providers configured only in
`~/.claude/settings.json` (or the active `CLAUDE_CONFIG_DIR`). No explicit configuration
is required: `settingsPolicy` implicitly defaults to `"provider-only"`.

`"provider-only"` activates only when xacpx finds a third-party provider marker
(`ANTHROPIC_BASE_URL` or `ANTHROPIC_AUTH_TOKEN`) in the daemon environment or in the
user settings `env` object. It then:

- imports only `ANTHROPIC_*` entries from user settings into that Claude session's
  local acpx process environment;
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

- For built-in templates, write only `driver`; xacpx pins Codex/Claude adapters, while other drivers use the normal runtime/acpx resolution path
- `agent.command` is mainly for custom agents; it is not recommended to hand-write a raw command for a built-in driver
- The legacy `codex` shim command is automatically ignored on load, falling back to xacpx's current managed Codex adapter pin

### Built-in Templates

The following built-in templates are used when you send `/agent add <name>` via WeChat, or run `xacpx agent add <name>` in the terminal; in the terminal you can also use `xacpx agent templates` to view the template list. Adding an agent that already exists with the same configuration is an idempotent operation; if an agent with the same name already has a different configuration, the command prompts you to delete it first and will not silently overwrite the custom configuration.

| Template Name | driver | command |
|--------|--------|---------|
| `codex` | `"codex"` | None (uses xacpx managed pin) |
| `claude` | `"claude"` | None (uses xacpx managed pin) |
| `ante` | `"ante"` | None (uses acpx default; experimental — needs the separate `ante-acp` adapter, and acpx does not reopen its sessions after a disconnect) |
| `pi` | `"pi"` | None (uses acpx default) |
| `openclaw` | `"openclaw"` | None (uses acpx default) |
| `gemini` | `"gemini"` | None (uses acpx default) |
| `cursor` | `"cursor"` | None (uses acpx default) |
| `copilot` | `"copilot"` | None (uses acpx default) |
| `droid` | `"droid"` | None (uses acpx default) |
| `deepseek-harness` | `"deepseek-harness"` | None (uses acpx default) |
| `factory-droid` | `"factory-droid"` | None (uses acpx default) |
| `factorydroid` | `"factorydroid"` | None (uses acpx default) |
| `grok-build` | `"grok-build"` | None (uses acpx default) |
| `goose` | `"goose"` | None (uses acpx default) |
| `hermes` | `"hermes"` | None (uses xacpx bundled shim) |
| `iflow` | `"iflow"` | None (uses acpx default) |
| `kilocode` | `"kilocode"` | None (uses acpx default) |
| `kimi` | `"kimi"` | None (uses acpx default) |
| `kiro` | `"kiro"` | None (uses acpx default) |
| `mcode` | `"mcode"` | None (uses acpx default) |
| `mux` | `"mux"` | None (uses acpx default) |
| `octomind` | `"octomind"` | None (uses acpx default) |
| `omp` | `"omp"` | None (uses `omp acp` when the `omp` binary is on PATH; acpx doesn't list this driver) |
| `opencode` | `"opencode"` | None (uses acpx default) |
| `pool` | `"pool"` | None (uses acpx default) |
| `qoder` | `"qoder"` | None (uses acpx default) |
| `qwen` | `"qwen"` | None (uses acpx default) |
| `reasonix` | `"reasonix"` | None (uses `reasonix acp` when the `reasonix` binary is on PATH; acpx doesn't list this driver) |
| `trae` | `"trae"` | None (uses acpx default) |
| `zeroclaw` | `"zeroclaw"` | None (uses acpx default) |
| `antigravity` | `"antigravity"` | None (launched through xacpx's bundled ACP shim, see below). Needs the separate Antigravity ACP runtime (`agy_acp_server.par`, `.exe` on Windows) on PATH and a signed-in profile under `GEMINI_HOME`; `xacpx doctor` reports whichever half is missing. |
| `devin` | `"devin"` | None (uses acpx default) |
| `fast-agent` | `"fast-agent"` | None (uses acpx default; launched via `uvx`, so needs `uvx` on PATH) |
| `fx` | `"fx"` | None (uses acpx default) |
| `junie` | `"junie"` | None (uses acpx default) |

`hermes` is not in acpx's builtin registry, so xacpx supplies its launch command at spawn time: a bundled stdio shim (`dist/src/adapters/hermes-acp-shim.js`) that runs `hermes acp` and strips the advertised `sessionCapabilities.resume` from the initialize response. This works around hermes-agent replaying the full transcript on every `session/resume` ([NousResearch/hermes-agent#32201](https://github.com/NousResearch/hermes-agent/issues/32201)) by forcing acpx onto its replay-guarded `session/load` path; the shim command is resolved at runtime and never written into `config.json`. It requires [Hermes Agent](https://hermes-agent.nousresearch.com/) installed locally with its ACP extra (`uv pip install -e '.[acp]'`) and provider credentials configured under `~/.hermes/`. Setting an explicit `agents.<name>.command` (other than the literal `hermes acp`, which is treated as the template default) bypasses the shim. Note that the shim command embeds the node executable and xacpx install paths, so upgrading node or relocating the install changes the command string acpx keys session records by — acpx then starts a fresh backend session record for hermes instead of reusing the old one.

`antigravity` is an acpx builtin, but xacpx still launches it through a bundled stdio shim (`dist/src/adapters/antigravity-acp-shim.js`) for one reason: Antigravity asks a fixed-choice user question ("which deployment target?") by abusing `session/request_permission` — the tool-approval channel — with an `interaction_` tool-call id whose options are ANSWERS, not approvals. acpx refuses to guess and cancels those requests before any host permission handler runs, so the turn dies. The shim rewrites exactly one field of the initialize response (`agentInfo.name`, `antigravity-acp` → `antigravity`), which is the only thing that refusal is keyed on; the request then reaches xacpx, which renders the agent's own options as a form through the normal elicitation pipeline and maps the chosen answer back onto the exact `optionId`. Everything else is raw passthrough. The shim command is resolved at runtime and never written into `config.json` — and because the launch argv is part of acpx's session identity, adding antigravity through the shim starts a fresh backend session record for it. Setting an explicit `agents.<name>.command` or `argv` bypasses the shim, which restores the turn-dies behaviour.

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
| `cwd` | `string` | Yes | Workspace path, acpx's `--cwd` argument; supports paths starting with `~`, which is expanded to the user's home directory on load |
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
| `XACPX_BRIDGE_*` (legacy `WEACPX_BRIDGE_*`) | Bridge/runtime internals: `ACPX_COMMAND`, `AGENT_OVERLAYS`, `STATE_DIR`, `RUNTIME_DURABLE_DIR`, `RUNTIME_QUEUE_DIR`, `RUNTIME_FENCE_DIR`, `SESSION_INIT_TIMEOUT_MS`, `GENERATION_FILE`, `ELICITATION_FORM_CAPABLE`, `PERMISSION_INTERACTION_CAPABLE` |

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
