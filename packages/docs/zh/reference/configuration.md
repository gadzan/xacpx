# 配置参考

`~/.xacpx/config.json` 是 xacpx 的主配置文件。若需从终端管理本地 Web 工作台或可选聊天频道（微信、飞书、元宝），请参阅[频道管理](/zh/guide/channel-management)。若需从聊天界面修改部分字段，请参阅 [/config 命令](/zh/reference/config-command)。

## 文件位置

| 文件 | 默认路径 | 用途 |
|------|----------|------|
| 配置文件 | `~/.xacpx/config.json` | 主配置 |
| 状态文件 | `~/.xacpx/state.json` | 会话、聊天上下文、守护进程状态 |
| 插件目录 | `~/.xacpx/plugins/` | 由 `xacpx plugin add` 安装的插件包 |
| 运行时日志 | `~/.xacpx/runtime/app.log` | 应用日志 |
| 性能日志 | `~/.xacpx/runtime/perf.log` | 性能调试日志（启用后生效） |

环境变量覆盖——规范前缀为 `XACPX_`：所有读取方优先取 `XACPX_<后缀>`，并回退到旧前缀 `WEACPX_<后缀>`：

| 变量 | 说明 |
|------|------|
| `XACPX_CONFIG`（旧 `WEACPX_CONFIG`） | 覆盖配置文件路径（默认：`~/.xacpx/config.json`） |
| `XACPX_STATE`（旧 `WEACPX_STATE`） | 覆盖状态文件路径（默认：`~/.xacpx/state.json`） |
| `XACPX_ILINK_APP_ID`（旧 `WEACPX_ILINK_APP_ID`） | 微信频道出站请求中发送的 `iLink-App-Id` 请求头；省略则不发送该头（向后兼容） |

不存在 `WEACPX_WEIXIN_SDK` 覆盖项——`weixin-agent-sdk` 入口由依赖解析，而非环境变量。

## 顶层结构

```jsonc
{
  "language": "zh",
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

**最小可用配置：** 以下内容即可启动 xacpx。`transport.type` 默认为 `"acpx-bridge"`；`agents` 和 `workspaces` 可在之后通过聊天命令填充。

```json
{
  "transport": {},
  "agents": {},
  "workspaces": {},
  "orchestration": {}
}
```

## 远程执行托管

`remoteExecution` 允许本 daemon 为同账号的另一实例托管 Relay 远程会话。默认关闭，空白允许列表会拒绝所有 agent。模型凭据保留在执行实例上；远程 agent 的文件系统和终端调用会代理回原始工作区。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `enabled` | `boolean` | 否 | 是否把本 daemon 暴露为远程执行宿主，默认 `false`。 |
| `allowedAgents` | `string[]` | 否 | 允许为对端执行的 agent 名称，默认 `[]`（全部拒绝）。 |

Session 和 Bot 可以设置 `executionInstanceId`；省略表示本机。切换实例时始终执行完整交接，绝不复用跨机停泊的 native session。

## 语言

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `language` | `"en"` \| `"zh"` | 否 | 选择 xacpx 所有运行时输出（聊天回复、CLI 输出、编排提示词、消息等）的语言；缺省时首次启动按系统 locale（`$LC_ALL`/`$LC_MESSAGES`/`$LANG`，以 `zh` 开头 → 中文，否则英文）推断并写入配置；可用 `/config set language en` 修改；改后需 `xacpx restart` 生效 |

## 传输层配置

控制 xacpx 如何运行 Agent 会话。每个回合始终经过：一个桥接子进程 → 原生 ACP 引擎 → 你的 Agent。该路径中没有外部 CLI。

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `type` | `"acpx-bridge"` | 否 | 唯一支持的拓扑（默认：`"acpx-bridge"`）。若配置仍保留已移除的 `"acpx-cli"` 值，加载时会自动迁移 |
| `sessionInitTimeoutMs` | `number` | 否 | 会话初始化超时时间（毫秒，默认：`120000`） |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | 否 | 权限模式；**省略时默认为 `"approve-all"`**，即非交互式提示词回合不会因权限请求停止，除非显式配置更严格的策略 |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | 否 | 非交互式场景的权限策略（默认：`"deny"`）。`"fail"` 会在 Agent 无法询问人工时拒绝启动和创建会话 |
| `permissionPolicy` | `string` | 否 | 内联 JSON 权限策略，由 xacpx 自身解析（不是文件路径） |
| `turnIdleTimeoutSeconds` | `number` | 否 | 针对进行中代理回合的不活跃看门狗。若某回合在指定秒数内未产生任何流式代理活动（output/tool/thought/usage/plan/command 事件），该回合将被中止并报告为 `Turn timed out due to inactivity`，同时释放其占用的槽位。计时器会在每个流式事件到来时重置，因此耗时较长但持续有活动的回合不受影响——**但若单个工具调用在整个窗口内保持静默（例如 `sleep`、无交错输出的长时间编译/克隆）仍会触发**；对于存在长时间静默操作的工作负载，请调大该值或设为 `0`。默认 `600`（10 分钟）；`0` 禁用看门狗。每次回收都会记录 `control.turn.idle_timeout`（含会话及具体阈值）以便诊断 |
| `preferLocalAgents` | `boolean` | 否 | 当 PATH 上存在本地安装的原生代理 CLI 时，优先使用它而非托管的 `npx -y <pkg>` 适配器固定版本（目前为 `opencode`、`kilocode`，以及本地回退驱动 `reasonix` 和 `omp`）。可避免每次冷启动时的 npm registry 拉取——更快，且不受网络波动影响（例如代理初始化时的 `ECONNRESET`）。默认 `true`；设为 `false` 则始终使用固定版本适配器。代理级的 `command` 覆盖仍然优先 |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | 否 | xacpx 管理的 ACP 适配器的本地精确版本覆盖。取值必须是精确的 semver 版本，不能是范围或标签。省略的条目使用 xacpx 经过测试的默认值（本版本为 `codex` `2.2.2`、`claude` `0.107.2`）。建议使用下方的 `xacpx adapter` CLI，而非手工编辑该对象 |
| `adapterRegistry` | `string` | 否 | 仅用于 xacpx 管理的 Codex/Claude 适配器的 npm registry。默认 `https://registry.npmjs.org/`，且**不会**继承机器/公司的 npm 默认设置。可通过 `xacpx adapter registry set <url>` 修改；仅接受无凭据的 HTTP(S) URL |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | 否 | 高级：覆盖 Agent → 宿主入站 ACP 消息的默认 64 MiB 上限。适用于运行时工作线程通道（宿主进程环境，绝不传给 Agent 环境）。`null`/缺省遵循默认值；`0` 禁用该限制（不推荐）。修改后需要回收预热的工作线程。 |
| `acpxTerminalMaxOutputBytes` | `number` \| `null` | 否 | 高级：对保留的终端 stdout+stderr 字节数的宿主级上限。`null`/缺省遵循默认行为。回收要求同上。 |
| `agentEnvAllow` | `string[]` | 否 | 指定 Agent 子进程可从守护进程继承的环境变量名称。设置后（包括空数组），子进程只继承进程必需项、这些名称以及 `ACPX_AUTH_*` 授权；缺省时继承全部环境变量。 |
| `agentEnvBlock` | `string[]` | 否 | 在 `agentEnvAllow` 之后应用的屏蔽名单；不设置则不屏蔽任何名称。 |

`acpx*` 字段名属于历史遗留：它们来自早期引擎，保留是为了让现有配置文件继续正常加载。它们控制的是 ACP 层，而非外部二进制文件。

### 回合的运行方式

持久的桥接子进程（`bridge-main.ts`）托管原生 ACP 引擎。每个会话都有一个运行时工作线程子进程，它通过 ACP 与 Agent 通信，并通过桥接的 stdin/stdout NDJSON 协议回流事件。工作线程崩溃不会拖垮守护进程。

预热的工作线程会复用已初始化的 ACP 会话，因此下一条消息可跳过适配器启动和 `session/load`。工作线程约一分钟没有流量就会被回收，下一条消息将重新经历冷启动。`sessionInitTimeoutMs` 限制启动时间；安装本地 Agent 二进制文件时，`preferLocalAgents` 可避免首次冷启动时的 npm 拉取。

守护进程停止后不会残留工作线程：关闭流程会释放自己拥有的工作线程进程；孤儿清理绑定进程句柄，绝不会猜测 PID。

### 已退役的 `transport` 字段

`command`、`engine` 和 `queueOwnerTtlSeconds` 已不存在。包含这些字段的配置文件仍可加载，但字段会被忽略。引擎自行启动 Agent，因此没有可覆盖的外部二进制路径——请使用 `agents.<name>.command` 或 `agents.<name>.argv` 覆盖特定 Agent。

### 编排 MCP 自动注入

当 xacpx 启动带有编排身份（`mcpCoordinatorSession`，可选 `mcpSourceHandle`）的会话时，运行时会在创建会话之前，向 ACP 会话的 `mcpServers` 添加一个名为 `xacpx` 的 MCP stdio 服务器。因此 MCP 工具前缀为 `mcp__xacpx__*`（例如 `mcp__xacpx__delegate_request`），使托管 Agent 能够访问编排工具（`delegate_request` 等）和定时任务工具。没有编排身份的会话不会注入该服务器。

由于服务器通过 ACP 会话参数传递，不会向工作目录或 Agent 自有配置写入任何内容。

注入命令解析顺序：
1. 环境变量 `XACPX_CLI_COMMAND`（仍兼容旧名 `WEACPX_CLI_COMMAND`）
2. `XACPX_DAEMON_ARG0` + 当前 Node 可执行文件（回退旧名 `WEACPX_DAEMON_ARG0`）
3. `process.argv[1]` + 当前 Node 可执行文件
4. `xacpx`

若 xacpx 不是通过标准 CLI 或守护进程方式启动，请显式设置 `XACPX_CLI_COMMAND`：

```bash
XACPX_CLI_COMMAND="node /path/to/xacpx/dist/cli.js" xacpx run
```

## 代理

已注册的代理映射表。键为代理名称，用于 `/agent add`、`/session new --agent` 等命令。

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `driver` | `string` | 是 | Agent 驱动名称；xacpx 通过自身的 Agent 启动表映射为启动方式 |
| `command` | `string` | 否 | 自定义代理的原始命令；内置驱动不推荐使用 |

内置模板（仅需设置 `driver`，启动方式由 xacpx 提供）：

| 模板 | Driver |
|------|--------|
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

通过聊天使用 `/agent add <name>` 添加模板，或在终端使用 `xacpx agent add <name>` 添加。添加配置完全相同的代理是幂等的；若名称冲突但配置不同，会提示先删除现有代理。

`hermes` 使用 xacpx 内置的 ACP shim；`antigravity` 直接使用内置 runtime 启动，交互问题由正常 elicitation 流程处理。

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

## 工作区

已注册的工作区映射表。键为工作区名称，用于 `/workspace new`、`/session new --ws` 等命令。

首次运行时会自动创建 `home` 工作区（`cwd: "~"`）；可使用 `xacpx workspace rm home` 删除。

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `cwd` | `string` | 是 | 作为工作目录传给 Agent 的工作区路径；支持 `~` 展开 |
| `description` | `string` | 否 | 在 `/workspaces` 输出中显示的描述 |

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

## 频道

`channels` 数组列出需要启动的频道运行时。空数组是默认值；当没有显式 `web` 频道时，`xacpx start` / `xacpx run` 会在内存中注入随包分发的 Web 工作台，默认地址为 `http://127.0.0.1:7138`，不会持久化。用 `XACPX_NO_DEFAULT_WEB=1` 关闭自动注入，或用 `XACPX_DEFAULT_WEB_PORT=<port>` 临时更换端口。

显式 `web` 频道始终优先，包括 `enabled: false`。如需持久禁用 Web：

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

通过终端管理显式频道：

在终端管理频道：

```bash
xacpx channel list
xacpx channel add feishu
xacpx channel disable weixin
xacpx restart
```

### `ChannelRuntimeConfig` 字段

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `id` | `string` | 是 | 唯一频道标识符；须与 `type` 匹配 |
| `type` | `string` | 是 | 已安装插件注册的频道类型：`web`、`weixin`、`feishu`、`yuanbao`、`discord` 或 `relay` |
| `enabled` | `boolean` | 否 | 频道是否激活（默认：`true`） |
| `options` | `object` | 视情况而定 | 频道专属配置（见下文） |

### 飞书频道选项

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `options.appId` | `string` | 单 Bot 模式必填 | 飞书 App ID |
| `options.appSecret` | `string` | 单 Bot 模式必填 | 飞书 App Secret |
| `options.domain` | `"feishu"` \| `"lark"` | 否 | API 域名（默认：`"feishu"`） |
| `options.requireMention` | `boolean` | 否 | 群聊中是否需要 @提及（默认：`true`） |
| `options.textMessageFormat` | `"text"` | 否 | 消息发送格式；目前仅支持 `"text"` |
| `options.dedupTtlMs` | `number` | 否 | 消息去重 TTL（毫秒，默认：`43200000`，即 12 小时） |
| `options.dedupMaxEntries` | `number` | 否 | 去重缓存最大条目数（默认：`5000`） |
| `options.defaultAccount` | `string` | 否 | 多 Bot 模式的默认账号 ID；回退顺序：`"default"` → 第一个条目 |
| `options.accounts` | `object` | 否 | 按 `accountId` 索引的账号级覆盖；每个条目可覆盖 `appId`、`appSecret`、`domain`、`requireMention`、`dmPolicy`、`groupPolicy`、`allowFrom`、`enabled`、`name` |
| `options.dmPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | 否 | 私聊准入策略（默认：`"open"`） |
| `options.groupPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | 否 | 群聊准入策略（默认：`"open"`）；`requireMention` 独立生效 |
| `options.allowFrom` | `string[]` | 否 | 发送者 `open_id` 白名单；当任一策略为 `"allowlist"` 时生效 |
| `options.replyMode` | `"static"` \| `"streaming"` \| `"auto"` | 否 | 回复渲染模式；默认 `"auto"`（私聊 → streaming，群聊 → static）。`"streaming"` 使用 CardKit v2 交互卡片实时更新（思考 → 流式 → 完成/中止/错误，含实时页脚计时器、推理折叠、详细模式下可折叠的工具调用面板、Markdown 图片 URL → image_key 解析、字符级流式传输）。需要机器人权限 `cardkit:card:write` + `im:message:send_as_bot`；首次卡片创建失败时回退到 `static` 并记录 `feishu.streaming.fallback`。可通过 `options.accounts.<id>.replyMode` 按账号覆盖 |

### 元宝频道选项

由 `@ganglion/xacpx-channel-yuanbao` 提供。使用 `xacpx plugin add @ganglion/xacpx-channel-yuanbao` 安装，然后添加频道。

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `options.appKey` | `string` | 与 `appSecret` 一起必填 | 元宝机器人 App Key |
| `options.appSecret` | `string` | 与 `appKey` 一起必填 | 元宝机器人 App Secret |
| `options.token` | `string` | 否 | 静态 token；也接受 `appKey:appSecret` 形式（加载时拆分）。真正的静态认证 token 还需要 `botId` |
| `options.botId` | `string` | 否 | 用于 @提及识别和自身消息过滤的机器人账号 ID；通常由 sign-token 返回并自动填充 |
| `options.apiDomain` | `string` | 否 | 元宝 API 域名（默认：`"bot.yuanbao.tencent.com"`） |
| `options.wsUrl` | `string` | 否 | 元宝 WebSocket URL（默认：`"wss://bot-wss.yuanbao.tencent.com/wss/connection"`） |
| `options.requireMention` | `boolean` | 否 | 群聊中是否需要 @提及（默认：`true`） |
| `options.replyToMode` | `"off"` \| `"first"` \| `"all"` | 否 | 引用回复策略（默认：`"first"`） |
| `options.overflowPolicy` | `"stop"` \| `"split"` | 否 | 长输出溢出策略（默认：`"split"`） |
| `options.maxChars` | `number` | 否 | 出站文本的字符数拆分阈值（默认：`3000`） |
| `options.mediaMaxMb` | `number` | 否 | 最大媒体文件大小（MB，默认：`20`） |
| `options.fallbackReply` | `string` | 否 | 代理无文本输出时发送的文本 |
| `options.accounts` | `object` | 否 | 账号级覆盖；条目继承顶层配置 |

### 微信扩展配置（`openclaw.json`）

可选插件 `@ganglion/xacpx-channel-weixin` 从 `~/.xacpx/state/openclaw.json` 读取附加微信字段（可通过 `OPENCLAW_CONFIG` 覆盖路径）。该文件独立于 `~/.xacpx/config.json`。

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

| 字段 | 类型 | 是否必填 | 说明 |
|------|------|----------|------|
| `routeTag` | `string` \| `number` | 否 | 写入 `SKRouteTag` 请求头，用于后端路由或 A/B 测试；账号级配置优先 |
| `botAgent` | `string` | 否 | 写入 `base_info.bot_agent` 的客户端标识；语法为 `name/version[ (comment)]`；截断至 256 字节；为空时回退为 `xacpx`；账号级配置优先 |
| `accounts.<id>` | `object` | 否 | `routeTag` 和 `botAgent` 的账号级覆盖 |

### 向后兼容性

- 旧的单频道配置 `channel.type` 仍可加载，并自动映射为单条 `channels[]` 记录。
- 旧的顶层 `feishu` 对象仍作为遗留别名被识别；新配置应使用 `options`。
- `wechat.replyMode` 在加载时仍会映射到 `channel.replyMode`。

## 权限

`/pm`（或 `/permission`）命令在聊天中暴露以下配置值：

| `/pm` 命令 | 配置值 | 效果 |
|-----------|--------|------|
| `/pm set allow` | `transport.permissionMode: "approve-all"` | 更多操作自动批准 |
| `/pm set read` | `transport.permissionMode: "approve-reads"` | 读取自动批准；写入更为谨慎 |
| `/pm set deny` | `transport.permissionMode: "deny-all"` | 拒绝需要审批的操作 |
| `/pm auto deny` | `transport.nonInteractivePermissions: "deny"` | 非交互式场景自动拒绝 |
| `/pm auto fail` | `transport.nonInteractivePermissions: "fail"` | 非交互式场景立即失败 |

## 默认值

### 日志

| 字段 | 默认值 |
|------|--------|
| `logging.level` | `"info"` |
| `logging.maxSizeBytes` | `2097152`（2 MB） |
| `logging.maxFiles` | `5` |
| `logging.retentionDays` | `7` |
| `logging.perf.enabled` | `false` |
| `logging.perf.maxSizeBytes` | `5242880`（5 MB） |
| `logging.perf.maxFiles` | `3` |
| `logging.perf.retentionDays` | `7` |

`logging.perf` 追踪器在 `buildApp()` 时绑定；修改后需重启守护进程。Channel 插件必须发出 perf 检查点，才会出现在该日志中。

### 回复模式

`channel.replyMode` 默认为 `"verbose"`。使用 `/replymode` 设置会话级覆盖；使用 `/replymode reset` 清除覆盖。

### 定时任务

`later.defaultMode` 默认为 `"temp"`（在临时会话中执行）。设置为 `"bind"` 可在创建任务的会话中执行。

### 编排

| 字段 | 默认值 |
|------|--------|
| `orchestration.maxPendingAgentRequestsPerCoordinator` | `3` |
| `orchestration.allowWorkerChainedRequests` | `false` |
| `orchestration.allowedAgentRequestTargets` | `[]`（无限制） |
| `orchestration.allowedAgentRequestRoles` | `[]`（无限制） |
| `orchestration.progressHeartbeatSeconds` | `300`（非有限值时回退为 `300`） |
| `orchestration.maxParallelTasksPerAgent` | `3` |

## 示例

### 完整示例

```json
{
  "language": "zh",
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

### 显式 Web 频道配置

```json
{
  "plugins": [{ "name": "@ganglion/xacpx-channel-web", "enabled": true }],
  "channels": [
    { "id": "web", "type": "web", "enabled": true, "options": { "host": "127.0.0.1", "port": 7138 } }
  ]
}
```

### 仅微信

```json
{
  "plugins": [{ "name": "@ganglion/xacpx-channel-weixin", "enabled": true }],
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true }
  ]
}
```

### 微信 + 飞书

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

### 元宝（需要 `@ganglion/xacpx-channel-yuanbao`）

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

### 更严格的编排限制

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
