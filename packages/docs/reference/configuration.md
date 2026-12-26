# Configuration Reference

`~/.xacpx/config.json` is the main configuration file for xacpx. To manage the local Web workbench or optional chat channels (WeChat, Feishu, Yuanbao) from the terminal, see [Channel Management](/guide/channel-management). Settings can also be changed in the Web workbench; the old `/config` command is [removed](/reference/config-command).

## File locations

| File | Default path | Purpose |
|------|-------------|---------|
| Config | `~/.xacpx/config.json` | Main configuration |
| Runtime database | `~/.xacpx/xacpx.sqlite` | Threads, Turns, WorkItems, Attempts, events, receipts, bindings |
| Native session history | `~/.xacpx/acp-sessions/` | ACP conversation records |
| Plugins | `~/.xacpx/plugins/` | Plugin packages installed by `xacpx plugin add` |
| Runtime logs | `~/.xacpx/runtime/app.log` | Application log |
| Performance log | `~/.xacpx/runtime/perf.log` | Performance debug log (when enabled) |

Environment variable overrides — the canonical prefix is `XACPX_`; every reader prefers `XACPX_<SUFFIX>` and falls back to the legacy `WEACPX_<SUFFIX>`:

| Variable | Description |
|----------|-------------|
| `XACPX_CONFIG` (legacy `WEACPX_CONFIG`) | Override the config file path (default: `~/.xacpx/config.json`) |
| `XACPX_STATE` (legacy `WEACPX_STATE`) | Override the runtime metadata path recorded by daemon/consumer-lock code (default: `~/.xacpx/state.json`); conversation state is in `~/.xacpx/xacpx.sqlite` |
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
  "remoteExecution": { ... }
}
```

**Minimal working config:** the following is enough to start xacpx. `transport.type` defaults to `"acpx-bridge"`; `agents` and `workspaces` can be created in the Web workbench or the terminal.

```json
{
  "transport": {},
  "agents": {},
  "workspaces": {}
}
```

## Remote execution hosting

`remoteExecution` lets this daemon host same-account Relay sessions for another instance. It is disabled by default, and an empty allowlist denies every agent. Model credentials stay on the executing instance; filesystem and terminal calls from the remote agent are proxied back to the originating workspace.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `enabled` | `boolean` | No | Expose this daemon as a remote execution host. Defaults to `false`. |
| `allowedAgents` | `string[]` | No | Agent names this daemon may execute for peers. Defaults to `[]` (deny all). |

Threads may set `executionInstanceId`; omitted means local. Switching instances always performs a full handoff and never resumes a parked native session across machines.

## Remote team links

`teamRemote` explicitly enables the same-account remote team narrow link (Relay capability `team.remote.v1`). It is disabled by default and leaves local teams unchanged. With it enabled, a Lead can create a worker on a paired instance or attach an existing conversation there by passing `memberInstanceId` (plus an optional `workspaceId` for creation). The target validates ownership, applies the stored role snapshot and read-only permission, and reports dispatch status through a durable outbox. Unavailable targets fail closed and never fall back to local execution.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `enabled` | `boolean` | No | Accept same-account remote team requests and announce `team.remote.v1` over Relay. Defaults to `false`. |
| `linkTtlDays` | `number` | No | Positive idle-link retention window in days before the target emits `member.unavailable` and cleans up the link. Defaults to `7`. |

```json
{
  "teamRemote": {
    "enabled": true,
    "linkTtlDays": 7
  }
}
```

## Language

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `language` | `"en"` \| `"zh"` | No | Selects the language for all xacpx runtime output (chat replies, CLI output, kernel prompts, messages). When absent, the language is inferred from the system locale on first run (`$LC_ALL`/`$LC_MESSAGES`/`$LANG`: starts with `zh` → Chinese, otherwise English) and persisted to config. There is no chat command; edit `config.json` and restart the daemon. |

## Transport configuration

Controls how xacpx runs agent sessions. A turn always goes: one in-process native ACP engine → one ACP agent child process → your agent. There is no bridge subprocess, worker process, or external CLI in that path.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"acpx-bridge"` | No | The only supported topology (default: `"acpx-bridge"`). A config still holding the removed `"acpx-cli"` value is migrated on load |
| `sessionInitTimeoutMs` | `number` | No | Maximum ACP session ensure time before `RUNTIME_SESSION_INIT_TIMEOUT` (default `120000`) |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | No | Permission mode; **defaults to `"approve-all"` when omitted**, so non-interactive prompt turns do not stop on permission requests unless a stricter policy is explicitly configured |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | No | Policy for non-interactive scenarios (default: `"deny"`). `"fail"` makes the runtime refuse to start a session instead of answering without a human |
| `permissionPolicy` | `string` | No | Permission policy as inline JSON or a readable file path; parsed by xacpx itself |
| `turnIdleTimeoutSeconds` | `number` | No | Inactivity watchdog for in-flight Turns; no streamed agent activity for this many seconds fails the Turn with `RUNTIME_TURN_IDLE_TIMEOUT`. Resets on every streamed event; `0` disables. Default `600` |
| `preferLocalAgents` | `boolean` | No | Prefer a locally-installed native agent CLI over the managed `npx -y <pkg>` adapter pin when one is on `PATH` (currently `opencode`, `kilocode`, plus the local-fallback drivers `reasonix` and `omp`). Avoids a per-cold-start npm-registry fetch — faster and immune to network blips (e.g. `ECONNRESET` during agent init). Defaults to `true`; set `false` to always use the pinned adapter. A per-agent `command` override still takes precedence |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | No | Local exact-version overrides for xacpx-managed ACP adapters. Values must be exact semver versions, not ranges or tags. Omitted entries use xacpx's tested defaults (`codex` `2.2.2`, `claude` `0.107.2` in this release). Prefer the `xacpx adapter` CLI below over editing this object by hand |
| `adapterRegistry` | `string` | No | npm registry used only for xacpx-managed Codex/Claude adapters. Defaults to `https://registry.npmjs.org/` and does **not** inherit the machine/company npm default. Change it with `xacpx adapter registry set <url>`; only credential-free HTTP(S) URLs are accepted |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | No | Advanced: overrides the 64 MiB ceiling on agent → host inbound ACP messages. Applies to the ACP session in the daemon process (host env, never agent env). `null`/absent follows the default; `0` disables the limit (not recommended). Changing it requires a restart. |
| `acpxTerminalMaxOutputBytes` | `number` \| `null` | No | Advanced: host ceiling on retained terminal stdout+stderr bytes. `null`/absent follows the default behavior. Same recycle requirement as above. |
| `agentEnvAllow` | `string[]` | No | Names an agent child process may inherit from the daemon. When set — including an empty array — children inherit only process essentials, these names and `ACPX_AUTH_*` grants; absent inherits everything. |
| `agentEnvBlock` | `string[]` | No | Names withheld from agent children, applied after `agentEnvAllow`; absent withholds nothing. |

The `acpx*` field names are historical: they came from an earlier engine and are kept so existing config files keep loading unchanged. They control the ACP layer, not an external binary.

### How a turn runs

A single in-process `RuntimeEngine` owns a `RuntimeSessionPool`. Each session keeps one ACP agent child process and streams events back through the native ACP client. A crashing agent child is contained by its owning `RuntimeSession`; the daemon does not go down with it.

Warm sessions reuse the already-initialized ACP session, so the next message skips adapter boot and `session/load`. A session that sees no traffic for roughly a minute is cooled, and the next message pays a cold start again. `preferLocalAgents` avoids an npm fetch on the first cold start when a local agent binary is installed.

After the daemon stops, no agent child lingers: shutdown disposes the kernel, which disposes the runtime and its sessions, and orphan sweeps are handle-bound so they never guess at a PID.

### Retired `transport` fields

`command`, `engine` and `queueOwnerTtlSeconds` no longer exist. A config file containing them still loads; they are ignored. The engine launches agents itself, so there is no external binary path to override — use `agents.<name>.command` or `agents.<name>.argv` to override a specific agent.

### Kernel MCP tools

xacpx does not inject an orchestration MCP server into ACP sessions. Kernel MCP tools are registered in `ctx.mcp` and exposed through `plugin.mcp.list` / `plugin.mcp.call`; the workbench and channel surfaces use those RPCs directly. Any `mcpServers` an agent receives come from its adapter/session configuration.

A kernel block adds a tool with `ctx.mcp.registerTool(spec, handler)`; see [Plugin Development](/plugins/development).

## Agents

Registered agent map. Keys are agent names managed by `xacpx agent add` and the Web workbench.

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

Add templates from the terminal with `xacpx agent add <name>`. Adding an agent that already has the same configuration is idempotent; a name conflict with different settings prompts you to delete first.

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

Registered workspace map. Keys are workspace names managed by `xacpx workspace add` / `/ws create`.

A `home` workspace (`cwd: "~"`) is seeded automatically on first run; remove it with `xacpx workspace rm home`.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `cwd` | `string` | Yes | Workspace path passed to the agent as its working directory; supports `~` expansion |
| `description` | `string` | No | Workspace description metadata for the workbench; `/ws list` prints id and cwd |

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

The `/pm` and `/permission` chat commands were removed. Configure permissions in `config.json` (restart required) or through the runtime permission policy; interactive approvals happen in Thread interactions.

| Config value | Effect |
|--------------|--------|
| `transport.permissionMode: "approve-all"` | More operations auto-approved |
| `transport.permissionMode: "approve-reads"` | Reads auto-approved; writes more cautious |
| `transport.permissionMode: "deny-all"` | Deny operations requiring approval |
| `transport.nonInteractivePermissions: "deny"` | Auto-deny in non-interactive contexts |
| `transport.nonInteractivePermissions: "fail"` | Runtime refuses to start a session in non-interactive contexts |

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

`channel.replyMode` (or a per-channel `replyMode`) controls text delivery: `stream`, `final`, or `verbose`. It is a config field; the old `/replymode` chat command is not registered by the current kernel.

### Scheduling and orchestration

The old `/later` configuration and the `orchestration` limits are gone from the runtime. Durable scheduling is `/schedule` backed by the scheduler block; group routing/collaboration is Thread policy (`policies.update`). The `orchestration` object still parses for compatibility but no kernel block reads it.

## Examples

### Full example

```json
{
  "language": "en",
  "transport": {
    "type": "acpx-bridge",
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

### Automatic-approval direct reviewer (`autoReview.direct`)

The `auto` thread gear's Tier-2 reviewer can call a user-configured model directly over HTTPS. Configure it through the scoped settings store (not `config.json`) under the instance-scoped key `autoReview.direct` via `settings.update` / `settings.get`:

- Stored shape: `{enabled, transport, baseUrl?, model?, apiKey?, timeoutMs?}` (`transport`: `"openai-chat"` | `"anthropic"`). `baseUrl` defaults per transport and must be `https://` (plain `http://` only for loopback with an explicit host test switch). `timeoutMs` clamps to `[1000, 30000]` (default `12000`). Unknown keys are rejected.
- Read view: `settings.get` never returns `apiKey` — it is physically absent, replaced by `hasApiKey: boolean`. Sparse updates: empty/omitted `apiKey` keeps the previous key, `null` / `clearApiKey: true` clears it, a `null` overall value restores defaults. Errors never echo key material.
- The plugin-namespace RPC `plugin.auto_review.probe` returns exactly `"ok"` | `"auth_failed"` | `"network_error"` | `"model_unavailable"` for a connectivity test; it never returns upstream bodies or credentials.

### Thread policy

Group routing and collaboration are Thread state, not global config:

```json
{
  "routing": "lead",
  "collaboration": "roundtable",
  "memory": "on",
  "isolation": "shared"
}
```

Apply with `policies.update` (`expectedRevision` guards concurrent writers).
