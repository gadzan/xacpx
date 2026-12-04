# Configuration Reference

`~/.xacpx/config.json` is the main configuration file for xacpx. To manage the local Web workbench or optional chat channels (WeChat, Feishu, Yuanbao) from the terminal, see [Channel Management](/guide/channel-management). To modify a subset of fields from within the chat interface, see the [/config Command](/reference/config-command).

## File locations

| File | Default path | Purpose |
|------|-------------|---------|
| Config | `~/.xacpx/config.json` | Main configuration |
| State | `~/.xacpx/state.json` | Sessions, chat contexts, daemon state |
| Plugins | `~/.xacpx/plugins/` | Plugin packages installed by `xacpx plugin add` |
| Runtime logs | `~/.xacpx/runtime/app.log` | Application log |
| Performance log | `~/.xacpx/runtime/perf.log` | Performance debug log (when enabled) |

Environment variable overrides — the canonical prefix is `XACPX_`; every reader prefers `XACPX_<SUFFIX>` and falls back to the legacy `WEACPX_<SUFFIX>`:

| Variable | Description |
|----------|-------------|
| `XACPX_CONFIG` (legacy `WEACPX_CONFIG`) | Override the config file path (default: `~/.xacpx/config.json`) |
| `XACPX_STATE` (legacy `WEACPX_STATE`) | Override the state file path (default: `~/.xacpx/state.json`) |
| `XACPX_ILINK_APP_ID` (legacy `WEACPX_ILINK_APP_ID`) | `iLink-App-Id` header sent with WeChat channel outbound requests; omit to suppress the header (backward-compatible) |

There is no `WEACPX_WEIXIN_SDK` override — the `weixin-agent-sdk` entry is resolved from the dependency, not from an env var.

## Top-level schema

```jsonc
{
  "language": "en",
  "transport": { ... },
  "logging": { ... },
  "channel": { ... },
  "channels": [ ... ],
  "plugins": [ ... ],
  "agents": { ... },
  "workspaces": { ... },
  "orchestration": { ... },
  "remoteExecution": { ... },
  "later": { ... }
}
```

**Minimal working config:** the following is enough to start xacpx. `transport.type` defaults to `"acpx-bridge"`; `agents` and `workspaces` can be populated later via chat commands.

```json
{
  "transport": {},
  "agents": {},
  "workspaces": {},
  "orchestration": {}
}
```

## Remote execution hosting

`remoteExecution` lets this daemon host same-account Relay sessions for another instance. It is disabled by default, and an empty allowlist denies every agent. Model credentials stay on the executing instance; filesystem and terminal calls from the remote agent are proxied back to the originating workspace.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `enabled` | `boolean` | No | Expose this daemon as a remote execution host. Defaults to `false`. |
| `allowedAgents` | `string[]` | No | Agent names this daemon may execute for peers. Defaults to `[]` (deny all). |

Sessions and Bots may set `executionInstanceId`; omitted means local. Switching instances always performs a full handoff and never resumes a parked native session across machines.

## Language

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `language` | `"en"` \| `"zh"` | No | Selects the language for all xacpx runtime output (chat replies, CLI output, orchestration prompts, messages). When absent, the language is inferred from the system locale on first run (`$LC_ALL`/`$LC_MESSAGES`/`$LANG`: starts with `zh` → Chinese, otherwise English) and persisted to config. Changeable in chat with `/config set language en`. Takes full effect after `xacpx restart`. |

## Transport configuration

Controls how xacpx runs agent sessions. A turn always goes: one bridge subprocess → the native ACP engine → your agent. There is no external CLI in that path.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"acpx-bridge"` | No | The only supported topology (default: `"acpx-bridge"`). A config still holding the removed `"acpx-cli"` value is migrated on load |
| `sessionInitTimeoutMs` | `number` | No | Session initialization timeout in milliseconds (default: `120000`) |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | No | Permission mode; **defaults to `"approve-all"` when omitted**, so non-interactive prompt turns do not stop on permission requests unless a stricter policy is explicitly configured |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | No | Policy for non-interactive scenarios (default: `"deny"`). `"fail"` refuses startup and session creation when the agent cannot ask a human |
| `permissionPolicy` | `string` | No | Inline JSON permission policy, parsed by xacpx itself (not a file path) |
| `turnIdleTimeoutSeconds` | `number` | No | Inactivity watchdog for in-flight agent turns. If a turn produces no streamed agent activity (output/tool/thought/usage/plan/command event) for this many seconds, it is aborted and reported as `Turn timed out due to inactivity`, reclaiming its slot. The timer resets on every streamed event, so long but actively-working turns are unaffected — **but a single tool call that stays silent for the whole window (e.g. `sleep`, a long compile/clone with no interleaved output) will still trip it**; raise this value or set `0` for workloads with long silent operations. Defaults to `600` (10 minutes); `0` disables the watchdog. Each reclaim is logged as `control.turn.idle_timeout` (with the session and the concrete threshold) for diagnosis |
| `preferLocalAgents` | `boolean` | No | Prefer a locally-installed native agent CLI over the managed `npx -y <pkg>` adapter pin when one is on `PATH` (currently `opencode`, `kilocode`, plus the local-fallback drivers `reasonix` and `omp`). Avoids a per-cold-start npm-registry fetch — faster and immune to network blips (e.g. `ECONNRESET` during agent init). Defaults to `true`; set `false` to always use the pinned adapter. A per-agent `command` override still takes precedence |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | No | Local exact-version overrides for xacpx-managed ACP adapters. Values must be exact semver versions, not ranges or tags. Omitted entries use xacpx's tested defaults (`codex` `2.2.2`, `claude` `0.107.2` in this release). Prefer the `xacpx adapter` CLI below over editing this object by hand |
| `adapterRegistry` | `string` | No | npm registry used only for xacpx-managed Codex/Claude adapters. Defaults to `https://registry.npmjs.org/` and does **not** inherit the machine/company npm default. Change it with `xacpx adapter registry set <url>`; only credential-free HTTP(S) URLs are accepted |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | No | Advanced: overrides the 64 MiB ceiling on agent → host inbound ACP messages. Applies to the runtime worker lane (host process env, never agent env). `null`/absent follows the default; `0` disables the limit (not recommended). Changing it requires recycling warm workers. |
| `acpxTerminalMaxOutputBytes` | `number` \| `null` | No | Advanced: host ceiling on retained terminal stdout+stderr bytes. `null`/absent follows the default behavior. Same recycle requirement as above. |
| `agentEnvAllow` | `string[]` | No | Names an agent child process may inherit from the daemon. When set — including an empty array — children inherit only process essentials, these names and `ACPX_AUTH_*` grants; absent inherits everything. |
| `agentEnvBlock` | `string[]` | No | Names withheld from agent children, applied after `agentEnvAllow`; absent withholds nothing. |

The `acpx*` field names are historical: they came from an earlier engine and are kept so existing config files keep loading unchanged. They control the ACP layer, not an external binary.

### How a turn runs

A persistent bridge subprocess (`bridge-main.ts`) hosts the native ACP engine. Each session gets a runtime worker child process that speaks ACP to the agent and streams events back over the bridge's stdin/stdout NDJSON protocol. A crashing worker cannot take the daemon down with it.

Warm workers reuse the already-initialized ACP session, so the next message skips adapter boot and `session/load`. A worker that sees no traffic for roughly a minute is recycled, and the next message pays a cold start again. `sessionInitTimeoutMs` bounds startup; `preferLocalAgents` avoids an npm fetch on the first cold start when a local agent binary is installed.

After the daemon stops, no worker lingers: shutdown releases the worker processes it owns, and orphan sweeps are handle-bound so they never guess at a PID.

### Retired `transport` fields

`command`, `engine` and `queueOwnerTtlSeconds` no longer exist. A config file containing them still loads; they are ignored. The engine launches agents itself, so there is no external binary path to override — use `agents.<name>.command` or `agents.<name>.argv` to override a specific agent.

### Orchestration MCP auto-injection

When xacpx starts a session that carries orchestration identity (`mcpCoordinatorSession`, optionally `mcpSourceHandle`), the runtime adds an MCP stdio server named `xacpx` to the ACP session's `mcpServers` before the session is created. The MCP tool prefix is therefore `mcp__xacpx__*` (for example `mcp__xacpx__delegate_request`). This gives the managed agent access to orchestration tools (`delegate_request`, etc.) and scheduled-task tools. Sessions without orchestration identity get no injected server.

Because the server is passed through the ACP session parameters, nothing is written into the working directory or into any agent-owned config.

Injection command resolution order:
1. `XACPX_CLI_COMMAND` environment variable (legacy `WEACPX_CLI_COMMAND` still honored)
2. `XACPX_DAEMON_ARG0` + current Node executable (legacy `WEACPX_DAEMON_ARG0` fallback)
3. `process.argv[1]` + current Node executable
4. `xacpx`

If xacpx is not launched via the standard CLI or daemon, set `XACPX_CLI_COMMAND` explicitly:

```bash
XACPX_CLI_COMMAND="node /path/to/xacpx/dist/cli.js" xacpx run
```

## Agents

Registered agent map. Keys are agent names used by `/agent add`, `/session new --agent`, etc.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `driver` | `string` | Yes | Agent driver name; xacpx maps it to a launch through its own agent launch table |
| `command` | `string` | No | Raw command for a custom agent; not recommended for built-in drivers |

Built-in templates (use `driver` only; xacpx supplies the launch):

| Template | Driver |
|----------|--------|
| `codex` | `"codex"` |
| `claude` | `"claude"` |
| `ante` | `"ante"` |
| `pi` | `"pi"` |
| `openclaw` | `"openclaw"` |
| `gemini` | `"gemini"` |
| `cursor` | `"cursor"` |
| `copilot` | `"copilot"` |
| `droid` | `"droid"` |
| `deepseek-harness` | `"deepseek-harness"` |
| `factory-droid` | `"factory-droid"` |
| `factorydroid` | `"factorydroid"` |
| `goose` | `"goose"` |
| `grok-build` | `"grok-build"` |
| `hermes` | `"hermes"` |
| `iflow` | `"iflow"` |
| `kilocode` | `"kilocode"` |
| `kimi` | `"kimi"` |
| `kiro` | `"kiro"` |
| `mcode` | `"mcode"` |
| `mux` | `"mux"` |
| `octomind` | `"octomind"` |
| `omp` | `"omp"` |
| `opencode` | `"opencode"` |
| `pool` | `"pool"` |
| `qoder` | `"qoder"` |
| `qwen` | `"qwen"` |
| `reasonix` | `"reasonix"` |
| `trae` | `"trae"` |
| `zeroclaw` | `"zeroclaw"` |
| `antigravity` | `"antigravity"` |
| `devin` | `"devin"` |
| `fast-agent` | `"fast-agent"` |
| `fx` | `"fx"` |
| `junie` | `"junie"` |

Add templates via chat with `/agent add <name>` or from the terminal with `xacpx agent add <name>`. Adding an agent that already has the same configuration is idempotent; a name conflict with different settings prompts you to delete first.

`hermes` uses xacpx's bundled ACP shim; `antigravity` uses its built-in runtime launch directly, with interaction questions handled by the normal elicitation pipeline.

```json
{
  "agents": {
    "codex": { "driver": "codex" },
    "claude": { "driver": "claude" },
    "kimi": { "driver": "kimi" },
    "my-agent": { "driver": "custom", "command": "/usr/local/bin/my-agent" }
  }
}
```

## Workspaces

Registered workspace map. Keys are workspace names used by `/workspace new`, `/session new --ws`, etc.

A `home` workspace (`cwd: "~"`) is seeded automatically on first run; remove it with `xacpx workspace rm home`.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `cwd` | `string` | Yes | Workspace path passed to the agent as its working directory; supports `~` expansion |
| `description` | `string` | No | Description shown in `/workspaces` output |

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

## Channels

The `channels` array lists which channel runtimes to start. An empty array is the default. When no explicit `web` channel exists, `xacpx start` / `xacpx run` inject the bundled Web workbench in memory at `http://127.0.0.1:7138`; nothing is persisted. Use `XACPX_NO_DEFAULT_WEB=1` to disable automatic injection or `XACPX_DEFAULT_WEB_PORT=<port>` for a one-process port override.

An explicit `web` channel always wins, including `enabled: false`. To disable Web persistently:

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

Manage explicit channels from the terminal:

```bash
xacpx channel list
xacpx channel add feishu
xacpx channel disable weixin
xacpx restart
```

### `ChannelRuntimeConfig` fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | `string` | Yes | Unique channel identifier; must match `type` |
| `type` | `string` | Yes | Channel type registered by an installed plugin: `web`, `weixin`, `feishu`, `yuanbao`, `discord`, or `relay` |
| `enabled` | `boolean` | No | Whether the channel is active (default: `true`) |
| `options` | `object` | Varies | Channel-specific configuration (see below) |

### Feishu channel options

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `options.appId` | `string` | Required in single-bot mode | Feishu App ID |
| `options.appSecret` | `string` | Required in single-bot mode | Feishu App Secret |
| `options.domain` | `"feishu"` \| `"lark"` | No | API domain (default: `"feishu"`) |
| `options.requireMention` | `boolean` | No | Require @mention in group chats (default: `true`) |
| `options.textMessageFormat` | `"text"` | No | Message send format; currently only `"text"` |
| `options.dedupTtlMs` | `number` | No | Message deduplication TTL in milliseconds (default: `43200000` — 12 hours) |
| `options.dedupMaxEntries` | `number` | No | Maximum deduplication cache entries (default: `5000`) |
| `options.defaultAccount` | `string` | No | Default account ID for multi-bot mode; falls back to `"default"` then the first entry |
| `options.accounts` | `object` | No | Per-account overrides indexed by `accountId`; each entry can override `appId`, `appSecret`, `domain`, `requireMention`, `dmPolicy`, `groupPolicy`, `allowFrom`, `enabled`, `name` |
| `options.dmPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | No | Direct-message admission policy (default: `"open"`) |
| `options.groupPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | No | Group-chat admission policy (default: `"open"`); `requireMention` still applies independently |
| `options.allowFrom` | `string[]` | No | Sender `open_id` allowlist; active when either policy is `"allowlist"` |
| `options.replyMode` | `"static"` \| `"streaming"` \| `"auto"` | No | Reply rendering mode; default `"auto"` (DM → streaming, group → static). `"streaming"` uses a CardKit v2 interactive card that updates in place (thinking → streaming → complete/aborted/error, with realtime footer timer, reasoning folding, collapsible tool-call panels in verbose mode, markdown image URL → image_key resolution, character-level streaming). Requires `cardkit:card:write` + `im:message:send_as_bot` bot permissions; falls back to `static` on first-card failure and logs `feishu.streaming.fallback`. Can be overridden per account with `options.accounts.<id>.replyMode` |

### Yuanbao channel options

Provided by `@ganglion/xacpx-channel-yuanbao`. Install with `xacpx plugin add @ganglion/xacpx-channel-yuanbao`, then add the channel.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `options.appKey` | `string` | Yes (with `appSecret`) | Yuanbao bot App Key |
| `options.appSecret` | `string` | Yes (with `appKey`) | Yuanbao bot App Secret |
| `options.token` | `string` | No | Static token; also accepts `appKey:appSecret` form (split on load). True static auth token requires `botId` too |
| `options.botId` | `string` | No | Bot account ID for @-mention recognition and self-message filtering; usually returned by sign-token and filled automatically |
| `options.apiDomain` | `string` | No | Yuanbao API domain (default: `"bot.yuanbao.tencent.com"`) |
| `options.wsUrl` | `string` | No | Yuanbao WebSocket URL (default: `"wss://bot-wss.yuanbao.tencent.com/wss/connection"`) |
| `options.requireMention` | `boolean` | No | Require @mention in group chats (default: `true`) |
| `options.replyToMode` | `"off"` \| `"first"` \| `"all"` | No | Quote-reply strategy (default: `"first"`) |
| `options.overflowPolicy` | `"stop"` \| `"split"` | No | Overflow strategy for long output (default: `"split"`) |
| `options.maxChars` | `number` | No | Character count threshold for splitting outbound text (default: `3000`) |
| `options.mediaMaxMb` | `number` | No | Maximum media size in MB (default: `20`) |
| `options.fallbackReply` | `string` | No | Text sent when the agent returns no text output |
| `options.accounts` | `object` | No | Per-account overrides; entries inherit top-level config |

### WeChat extended configuration (`openclaw.json`)

The optional `@ganglion/xacpx-channel-weixin` plugin reads additional WeChat fields from `~/.xacpx/state/openclaw.json` (override path via `OPENCLAW_CONFIG`). This is separate from `~/.xacpx/config.json`.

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
|-------|------|----------|-------------|
| `routeTag` | `string` \| `number` | No | Written to the `SKRouteTag` request header for backend routing or A/B testing; account-level takes precedence |
| `botAgent` | `string` | No | Client identifier written to `base_info.bot_agent`; syntax `name/version[ (comment)]`; truncated at 256 bytes; falls back to `xacpx` when empty; account-level takes precedence |
| `accounts.<id>` | `object` | No | Per-account overrides for `routeTag` and `botAgent` |

### Legacy compatibility

- `channel.type` (old single-channel config) is still loaded and mapped to a single-entry `channels[]` automatically.
- The old `feishu` top-level object is still recognized as a legacy alias; new configs should use `options`.
- `wechat.replyMode` is still mapped to `channel.replyMode` on load.

## Permissions

The `/pm` (or `/permission`) command exposes these configuration values in chat:

| `/pm` command | Config value | Effect |
|--------------|-------------|--------|
| `/pm set allow` | `transport.permissionMode: "approve-all"` | More operations auto-approved |
| `/pm set read` | `transport.permissionMode: "approve-reads"` | Reads auto-approved; writes more cautious |
| `/pm set deny` | `transport.permissionMode: "deny-all"` | Deny operations requiring approval |
| `/pm auto deny` | `transport.nonInteractivePermissions: "deny"` | Auto-deny in non-interactive contexts |
| `/pm auto fail` | `transport.nonInteractivePermissions: "fail"` | Fail immediately in non-interactive contexts |

## Defaults

### Logging

| Field | Default |
|-------|---------|
| `logging.level` | `"info"` |
| `logging.maxSizeBytes` | `2097152` (2 MB) |
| `logging.maxFiles` | `5` |
| `logging.retentionDays` | `7` |
| `logging.perf.enabled` | `false` |
| `logging.perf.maxSizeBytes` | `5242880` (5 MB) |
| `logging.perf.maxFiles` | `3` |
| `logging.perf.retentionDays` | `7` |

The `logging.perf` tracer is bound at `buildApp()` time; changing it requires a daemon restart. Channel plugins must emit perf checkpoints to appear in this log.

### Reply mode

`channel.replyMode` defaults to `"verbose"`. Set a per-session override with `/replymode`; clear it with `/replymode reset`.

### Scheduled tasks

`later.defaultMode` defaults to `"temp"` (execute in a temporary session). Set to `"bind"` to execute in the session that created the task.

### Orchestration

| Field | Default |
|-------|---------|
| `orchestration.maxPendingAgentRequestsPerCoordinator` | `3` |
| `orchestration.allowWorkerChainedRequests` | `false` |
| `orchestration.allowedAgentRequestTargets` | `[]` (no restriction) |
| `orchestration.allowedAgentRequestRoles` | `[]` (no restriction) |
| `orchestration.progressHeartbeatSeconds` | `300` (falls back to `300` when omitted or non-finite) |
| `orchestration.maxParallelTasksPerAgent` | `3` |

## Examples

### Full example

```json
{
  "language": "en",
  "transport": {
    "type": "acpx-bridge",
    "sessionInitTimeoutMs": 120000,
    "permissionMode": "approve-all",
    "nonInteractivePermissions": "deny"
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
    "codex": { "driver": "codex" },
    "claude": { "driver": "claude" }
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

### Explicit Web channel configuration

```json
{
  "plugins": [{ "name": "@ganglion/xacpx-channel-web", "enabled": true }],
  "channels": [
    { "id": "web", "type": "web", "enabled": true, "options": { "host": "127.0.0.1", "port": 7138 } }
  ]
}
```

### WeChat only

```json
{
  "plugins": [{ "name": "@ganglion/xacpx-channel-weixin", "enabled": true }],
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true }
  ]
}
```

### WeChat + Feishu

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

### Yuanbao (requires `@ganglion/xacpx-channel-yuanbao`)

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

### Tighter orchestration limits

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
