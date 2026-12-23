# xacpx 配置参考

`~/.xacpx/config.json` 是 xacpx 的主配置文件。

对话状态不在这里。Thread、Turn、成员、事件与回执位于 `~/.xacpx/xacpx.sqlite`；本文件保存进程、Agent、workspace、频道、插件与远程执行设置。群组路由与协作是 Thread 策略（`policies.update`），不是 daemon 级配置。

如果只想管理本地 Web 工作台或可选消息频道，见 [`docs/channel-management.md`](./channel-management_zh.md)。设置可在 Web 工作台修改，或编辑本文件后重启 daemon。

## 完整示例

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

xacpx 如何运行 agent 会话。一个回合始终经过进程内原生 ACP 运行时：`RuntimeEngine` → `RuntimeSession` → 你的 ACP Agent。`acpx-bridge` 是历史配置键名，执行路径中没有 bridge 子进程、runtime worker、外部 `acpx` CLI 或依赖。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | `"acpx-bridge"` | 否 | 唯一支持的拓扑，默认 `"acpx-bridge"`。配置中若仍保留已移除的 `"acpx-cli"` 值，会在加载时迁移，而不是被拒绝 |
| `sessionInitTimeoutMs` | `number` | 否 | 单次 ACP 会话初始化的最长时长（毫秒）。超时后该次尝试以 `RUNTIME_SESSION_INIT_TIMEOUT` 失败，并关闭半初始化的会话。默认 `120000`（2 分钟） |
| `permissionMode` | `"approve-all"` \| `"approve-reads"` \| `"deny-all"` | 否 | 权限模式，默认 `"approve-all"` |
| `nonInteractivePermissions` | `"deny"` \| `"fail"` | 否 | 非交互场景权限策略，默认 `"deny"`。`"fail"` 会让运行时拒绝启动会话，而不是在没有人可询问时直接作答 |
| `permissionPolicy` | `string` | 否 | 权限策略，可写内联 JSON 或可读文件路径；由 xacpx 自身解析。不填则不启用 |
| `turnIdleTimeoutSeconds` | `number` | 否 | 运行中 Turn 的空闲看门狗。连续这么多秒没有流式 agent 活动时，运行时取消该 Turn 并以 `RUNTIME_TURN_IDLE_TIMEOUT`（`turn idle timeout after Ns`）失败。每个流式事件都会重置计时，因此长时间但持续有活动的 Turn 不受影响；单个静默的工具调用仍可能触发。默认 `600`；设为 `0` 可关闭 |
| `preferLocalAgents` | `boolean` | 否 | 当 PATH 上存在本地安装的原生 agent CLI 时，优先用它而不是受管的 `npx -y <pkg>` adapter pin（当前为 `opencode`、`kilocode`，以及本地回退 driver `reasonix` 和 `omp`）。避免每次冷启动时去 npm registry 拉取——更快，也不受网络抖动影响（例如 agent 初始化时的 `ECONNRESET`）。默认 `true`；设为 `false` 则始终使用 pin 住的 adapter。单个 agent 的 `command` 覆盖仍然优先 |
| `adapterVersions` | `{ "codex"?: string, "claude"?: string }` | 否 | xacpx 托管的 ACP adapter 的本地精确版本覆盖。取值必须是精确 semver 版本，不能是范围或 tag。未填的条目使用 xacpx 测试过的默认值（本版本为 `codex` `2.2.2`、`claude` `0.107.2`）。建议用下方的 `xacpx adapter` CLI，而不是手改这个对象 |
| `adapterRegistry` | `string` | 否 | 仅用于 xacpx 托管的 Codex/Claude adapter 的 npm registry。默认 `https://registry.npmjs.org/`，且**不**继承机器/公司的 npm 默认值。用 `xacpx adapter registry set <url>` 修改；只接受不带凭据的 HTTP(S) URL |
| `acpxMaxIncomingMessageBytes` | `number` \| `null` | 否 | 高级：覆盖 agent → 宿主的入站 ACP 消息的默认 64 MiB 上限。适用于 daemon 进程内的 ACP 会话（宿主进程 env，绝不是 agent env）。`null`/不填遵循默认值；`0` 禁用该限制（不推荐）。修改后需要重启 |
| `acpxTerminalMaxOutputBytes` | `number` \| `null` | 否 | 高级：对保留的终端 stdout+stderr 字节数的宿主上限。`null`/不填遵循默认行为。通道覆盖范围与回收要求同上 |
| `agentEnvAllow` | `string[]` | 否 | 指定 agent 子进程可以从 daemon 继承的环境变量名。设置后（包括空数组），子进程只继承进程必需项、这些名称和 `ACPX_AUTH_*` 授权；不设置则继承全部 |
| `agentEnvBlock` | `string[]` | 否 | 在 `agentEnvAllow` 之后应用的屏蔽名单；不设置则不屏蔽任何名称 |

`acpx*` 字段名是历史名称：它们由早期引擎引入，为让既有配置文件继续无需修改地加载而保留。它们控制 ACP 层，而不是外部二进制。

### 托管 ACP adapter 版本

Conversation 强制只读要求 xacpx 构建并随附的执行器、默认 registry 的托管 Claude ACP，以及默认 registry。不同的内置执行器版本、PATH 回退或未知的托管 release 都会在 Run 被接受前拒绝只读策略。执行器由 native-SDK 兼容运行（`tests/compat/conversation-read-only.test.ts`）背书，CI 在 Linux 和 macOS 上把关。普通请求保留现有的解析与执行行为。

xacpx 默认不把 Codex 或 Claude adapter 作为包依赖安装。对这两个 driver，它通常会启动一条精确的 `npx -y --registry=<registry> <package>@<version>` 命令。用户可以用 `xacpx adapter preinstall <codex|claude> [version]` 选择启用一个不可变的本地 release；验证通过的 active 本地 release 会取代生成的 npx 命令。解析优先级为：

1. 显式的 `agents.<name>.command`（完全由用户管理）
2. `transport.adapterVersions.<driver>`
3. 本 xacpx 版本测试并随附的精确版本

用 `xacpx adapter list` 查看本地生效版本，`xacpx adapter check` 与 npm 比对，`xacpx adapter update <name>`（或 `--all`）选择启用更新的版本。`set` 和 `update` 会先确认精确包版本已发布并完成一次真实的 ACP `initialize` 探测；只有探测成功才会改配置。adapter 版本变更需要 `xacpx restart`。xacpx 绝不会在 daemon 启动时自动更新这些 pin。

预安装的 release 位于 `~/.xacpx/adapters/<driver>/releases/` 下；`active.json` 只有在安装、包含性检查、静态校验和 ACP initialize 探测全部成功后才会原子发布。`xacpx adapter list --installed` 可以查看它们。`xacpx adapter uninstall <driver> <release-id>` 拒绝删除 active release 或被 state 引用的 release，在 Windows 上还包括持久的 intent/owner/residual 记录。引用读取是 fail-closed 的，并在删除前紧邻重复执行。

所有 adapter 版本查询、发布检查、校验下载和运行时 `npx` 启动都使用生效的 `adapterRegistry`。默认始终是公共 npm registry；xacpx 会显式覆盖 npm 的通用 registry 以及任何针对 `@agentclientprotocol` scope 的 `.npmrc` 映射。当公司 registry 代理该 scope 时，可以显式选用它：

```bash
xacpx adapter registry
xacpx adapter registry set https://npm.company.example/repository/npm-group/
xacpx adapter registry reset   # return to https://registry.npmjs.org/
```

registry URL 不得包含凭据；registry 范围的认证请在 npm 常规的 `.npmrc` 里配置。修改 registry 后重启 daemon。

### `type`（`"acpx-bridge"`）

这个历史键选择唯一剩下的拓扑：一个进程内 `RuntimeEngine` 持有 `RuntimeSessionPool`，每个会话持有一个 ACP agent 子进程。没有 bridge 进程，也没有 per-session worker 进程；agent 子进程崩溃由所属 `RuntimeSession` 隔离。

早期版本曾提供第二种 `"acpx-cli"` 拓扑，每次操作都会 spawn 一个外部 CLI。它已经移除：配置中若仍带有 `"acpx-cli"`，会在加载时迁移为 `"acpx-bridge"`。

### 已退役的 `transport` 字段

| 字段 | 状态 |
|------|------|
| `command` | 已移除。引擎自行启动 agent，因此没有可覆盖的外部二进制路径。单个 agent 仍可用 `agents.<name>.command` 覆盖 |
| `engine` | 已移除。只有一个引擎 |
| `queueOwnerTtlSeconds` | 已移除。Runtime 会话按引擎自身的空闲策略冷却 |

包含这些键的配置文件仍然可以加载；这些键会被忽略。

### 热会话与冷启动

agent 会话状态保存在进程内 `RuntimeSession`。处理过回合的会话会保持热度，复用已初始化的 ACP 会话，因此下一条消息会跳过 adapter 启动和 `session/load`（通常数秒到数十秒）。会话大约一分钟没有流量就会被冷却，之后的下一条消息会再次付出冷启动成本。`preferLocalAgents` 在这里起作用：为 `true`（默认）时，即使首次冷启动，只要装有本地 agent 二进制，也会跳过 npm 拉取。

daemon 停止后不会留下 agent 子进程：关闭会销毁内核，由内核销毁运行时及其会话；orphan sweep 基于句柄，绝不靠 PID 猜。

### 内核 MCP 工具

xacpx 不再向 ACP 会话注入 orchestration MCP server。内核 MCP 工具注册在 `ctx.mcp`，通过 `plugin.mcp.list` / `plugin.mcp.call` RPC 暴露；Web 工作台与频道直接使用这些 RPC。agent 收到的 `mcpServers` 来自自己的 adapter/会话配置，不由 xacpx 改写会话请求。

内核 block 可用 `ctx.mcp.registerTool(spec, handler)` 增加工具。见 [插件开发](./plugin-development_zh.md#内核-block组合工作台)。

---

## Tool-event 路由

### Tool-event 模式（`toolEventMode`）

`PromptOptions.toolEventMode` 控制单次 prompt 如何呈现 `tool_call` / `tool_call_update` 事件：

- `"text"` —— 传统的 emoji 前缀分段，折叠进回复文本流。
- `"structured"` —— 事件只进入 `onToolEvent` 回调。
- `"both"` —— 事件同时进入 `onToolEvent` 和传统文本分段。便于迁移或调试。

不填时，传输层会在边界处推断模式：提供了 `onToolEvent` 处理函数时为 `"structured"`，否则为 `"text"`。这保留了现有每个频道（微信、元宝、飞书 static、飞书 streaming card）当前依赖的行为。

**`onToolEvent` 的异步语义：** 传输层按事件顺序调用回调，并在派发下一个事件前 await 每次调用。prompt 完成会等待所有在途回调 settle。处理函数出错会使 prompt 以第一个观察到的错误 reject。

---

## `logging`

运行日志配置。普通应用日志写入 `~/.xacpx/runtime/app.log`。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `level` | `"error"` \| `"info"` \| `"debug"` | 否 | 应用日志级别，默认 `"info"` |
| `maxSizeBytes` | `number` | 否 | 单个 app.log 文件大小上限，默认 `2097152` |
| `maxFiles` | `number` | 否 | 保留的滚动 app.log 文件数，默认 `5`；`0` 表示超过大小后直接删除当前文件 |
| `retentionDays` | `number` | 否 | 过期滚动 app.log 清理天数，默认 `7` |
| `perf` | `object` | 否 | 性能 debug 日志配置，见下方 |

### `logging.perf`

开启后，xacpx 会把已接入 channel 的关键耗时写入独立文件 `~/.xacpx/runtime/perf.log`。Channel 插件可以接入同一条 trace 边界；每个 checkpoint 一行，最后有 `turn.done` 汇总行。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `enabled` | `boolean` | 否 | 是否启用 perf debug 日志，默认 `false` |
| `maxSizeBytes` | `number` | 否 | 单个 perf.log 文件大小上限，默认 `5242880` |
| `maxFiles` | `number` | 否 | 保留的滚动 perf.log 文件数，默认 `3`；`0` 表示超过大小后直接删除当前文件 |
| `retentionDays` | `number` | 否 | 过期滚动 perf.log 清理天数，默认 `7` |

注意：`logging.perf.enabled` 在 `buildApp()` 时绑定，修改该配置后需要重启 daemon。Channel 必须显式发出 perf 检查点，才会出现在该日志中。

---

## `channel`

全局消息平台默认配置。

### `channel.replyMode`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `replyMode` | `"stream"` \| `"final"` \| `"verbose"` | 否 | 回复模式。默认 `"verbose"` |

说明：

- `stream`：有中间文本分段时，优先流式发送
- `final`：抑制中间文本分段，只在最后发送一次最终文本
- `verbose`：在 stream 基础上额外发送工具调用等实时事件
- 这个配置是**全局默认值**；频道可以通过 `channels[].replyMode` 覆盖它。优先级：`channels[].replyMode` → `channel.replyMode` → `verbose`。没有 Thread 级覆盖，也没有 `/replymode` 命令。
- 用 `xacpx channel set-reply-mode`（或直接改配置）修改，然后重启 daemon
- `final` 只影响文本是否实时发送，不改变 transport 的输出生成方式

### `channel.ownerIds`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `ownerIds` | `string[]` | 否 | 非空时启用 owner-only 命令检查：`/plugins`、`/ws`、`/thread delete`。`senderId` 不在列表中的调用者会收到 `forbidden`；省略或空数组保持历史上的全部允许行为。 |

说明：

- 只有列表非空时才启用检查。加入一个 id 不会默认拒绝其他命令，只保护上面的 owner-only 操作。
- `channel.ownerIds` 与所有 `channels[].ownerIds` 会在内核启动时合并为一个集合。使用各平台的发送者 id 格式（微信 `from_user_id`、飞书 `open_id`、元宝账号 id）。
- 空数组（`[]`）不是撤销：行为与省略字段相同，命令不受限制。
- Web 命令 RPC（`plugin.commands.exec`）是进程内受信任调用，因此 Web 斜杠命令不受 `ownerIds` 过滤。
- 飞书 `trustGroupOwner` 会记录 owner 元数据，但该命令检查不读取它。
### 兼容旧配置

旧配置文件中的 `wechat.replyMode` 仍然可以正常使用，加载时会自动映射到 `channel.replyMode`。保存后会写入 `channel` 格式。

---

## `channels`

多频道运行时配置。定义要启动的本地 Web 工作台与可选频道插件。空数组是默认值；当没有显式 `web` 频道时，`xacpx start` / `xacpx run` 会在内存中注入随包分发的 Web 工作台，默认地址为 `http://127.0.0.1:7138`，不会持久化。设置 `XACPX_NO_DEFAULT_WEB=1` 可关闭该注入，或用 `XACPX_DEFAULT_WEB_PORT=<port>` 临时更换端口。

显式 `web` 频道始终优先，包括 `enabled: false`。例如，下面会持久关闭工作台：

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

新配置建议通过频道 CLI 管理显式频道：

```bash
xacpx channel list
xacpx channel add feishu
xacpx channel disable weixin
xacpx restart
```

完整操作说明见：[docs/channel-management.md](./channel-management_zh.md)。

### `ChannelRuntimeConfig`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | 是 | 频道唯一标识。核心当前要求 `id === type`；同类型的多个 bot 通过插件的 `accounts` 配置，而不是额外的 `channels[]` 条目。 |
| `type` | `string` | 是 | 已安装插件注册的频道类型，例如 `web`、`weixin`、`feishu`、`yuanbao`、`discord` 或 `relay`。 |
| `enabled` | `boolean` | 否 | 是否启用。默认 `true` |
| `replyMode` | `"stream"` \| `"final"` \| `"verbose"` | 否 | 按频道的默认回复模式。设置后会覆盖该频道的全局 `channel.replyMode`；不填时该频道回退到 `channel.replyMode`。没有 Thread 级覆盖。 |
| `ownerIds` | `string[]` | 否 | 添加到统一 owner 集合的发送者 id，供 owner-only 命令使用。见 [`channel.ownerIds`](#channelownerids)。 |
| `options` | `object` | 视频道而定 | 频道配置（飞书/元宝字段见下方） |

### 飞书频道配置（`options`）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `options.appId` | `string` | 单 bot 时必填；多 bot 可省 | 飞书应用 App ID。顶层填一份等价于"单 bot 默认账号"；多 bot 时把每个 bot 的 `appId` 写在 `accounts.<id>.appId`，顶层可留空 |
| `options.appSecret` | `string` | 单 bot 时必填；多 bot 可省 | 飞书应用 App Secret。规则同 `appId` |
| `options.domain` | `"feishu"` \| `"lark"` | 否 | API 域名。默认 `"feishu"` |
| `options.requireMention` | `boolean` | 否 | 群聊是否需要 @机器人。默认 `true` |
| `options.textMessageFormat` | `"text"` | 否 | 发送格式。当前仅支持 `"text"` |
| `options.dedupTtlMs` | `number` | 否 | 消息去重 TTL（毫秒）。默认 `43200000`（12 小时） |
| `options.dedupMaxEntries` | `number` | 否 | 去重缓存最大条目。默认 `5000` |
| `options.defaultAccount` | `string` | 否 | 多 bot 模式下的默认账号 id；省略时优先 `default`，否则取第一个 `accounts.<id>` |
| `options.accounts` | `object` | 否 | 按 `accountId` 索引的多账号覆盖配置；每个子项可覆盖 `appId/appSecret/domain/requireMention/dmPolicy/groupPolicy/allowFrom/enabled/name`。chatKey 形如 `feishu:<accountId>:<chatId>`。详见 [docs/channel-management.md](./channel-management_zh.md#飞书多-bot同一频道多个账号) |
| `options.dmPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | 否 | 私聊准入策略，默认 `"open"`（保持旧行为，任何人发起私聊都接收）。`"allowlist"` 时只接受 `allowFrom` 列表中的发送者；`"disabled"` 时全部丢弃 |
| `options.groupPolicy` | `"open"` \| `"allowlist"` \| `"disabled"` | 否 | 群聊准入策略，默认 `"open"`。语义同 `dmPolicy`，`requireMention` 仍然独立生效 |
| `options.allowFrom` | `string[]` | 否 | 发送者 `open_id` 白名单；只在任一 policy 为 `"allowlist"` 时生效。包含 `"*"` 等价于"任何带 open_id 的发送者"。`allowlist` 模式下不能为空 |
| `options.replyMode` | `"static"` \| `"streaming"` \| `"auto"` | 否 | 回复呈现方式。默认 `"auto"`(私聊走 streaming、群聊走 static);`"static"` 为多条独立文本消息;`"streaming"` 改为一张 CardKit v2 交互卡片在一条消息里原地更新(thinking → streaming → complete/aborted/error,带耗时 footer 实时跳动、自动 reasoning 折叠、verbose 模式下工具调用渲染为可折叠 **🔧 工具调用** 面板而非内联文本、markdown 图片 URL → image_key 解析、字符级流式更新、daemon 退出时自动把卡片驱动到"已停止"状态)。机器人需具有 `cardkit:card:write` + `im:message:send_as_bot` 权限;首次创建卡片失败时会自动回退到 static 并打印 `feishu.streaming.fallback` 日志(权限缺失还会一次性把授权链接发给用户)。也可在 `options.accounts.<id>.replyMode` 上做账号级覆盖 |
| `options.trustGroupOwner` | `boolean` | 否 | 为 `true` 时飞书插件会查询群主（GET `/im/v1/chats/{chat_id}`，缓存 5 分钟，10 秒超时；需要 `im:chat:readonly`）并在群聊 Turn 记录 `isOwner` 元数据。内核不会用该元数据做 owner-only 命令检查；请使用 `ownerIds`。默认 `false`。 |

对于绑定 Thread 的飞书群消息，`trustGroupOwner` 可能使用缓存的群主结果记录 `isOwner` 元数据，但不会授予命令权限；owner-only 命令由 `ownerIds` 控制。限制 bot 可达范围仍应在平台与频道准入层完成。

### 元宝频道配置（`options`，由 `@ganglion/xacpx-channel-yuanbao` 提供）

元宝频道由插件 `@ganglion/xacpx-channel-yuanbao` 提供：插件内置元宝签名、WebSocket、消息收发、chatKey 路由、inbound → agent、去重、同会话串行和基础 outbound 策略。先 `xacpx plugin add @ganglion/xacpx-channel-yuanbao`，再添加频道；正常用户不需要配置 gateway module。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `options.appKey` | `string` | 与 `appSecret` 成对必填 | 元宝机器人 App Key |
| `options.appSecret` | `string` | 与 `appKey` 成对必填 | 元宝机器人 App Secret |
| `options.token` | `string` | 否 | 静态 token；兼容 `appKey:appSecret` 形式，加载时会拆成 appKey/appSecret。真正的静态 auth token 需要同时配置 `botId` |
| `options.gatewayModule` | `string` | 否 | 兼容旧配置/开发调试用的外部 gateway 覆盖；普通用户不要配置 |
| `options.botId` | `string` | 否 | 机器人账号 ID，用于本地识别 @机器人 与过滤自消息；通常 sign-token 会返回并自动补齐 |
| `options.apiDomain` | `string` | 否 | 元宝 API 域名，默认 `"bot.yuanbao.tencent.com"` |
| `options.wsUrl` | `string` | 否 | 元宝 WebSocket 地址，默认 `"wss://bot-wss.yuanbao.tencent.com/wss/connection"` |
| `options.requireMention` | `boolean` | 否 | 群聊是否需要 @机器人。默认 `true` |
| `options.replyToMode` | `"off"` \| `"first"` \| `"all"` | 否 | 引用回复策略，默认 `"first"` |
| `options.overflowPolicy` | `"stop"` \| `"split"` | 否 | 超长文本策略，默认 `"split"` |
| `options.maxChars` | `number` | 否 | xacpx 出站文本拆分阈值，默认 `3000` |
| `options.outboundQueueStrategy` | `"immediate"` \| `"merge-text"` | 否 | gateway 可用的预留字段；xacpx 当前不执行合并队列 |
| `options.minChars` / `options.idleMs` | `number` | 否 | gateway 可用的预留字段；xacpx 当前不执行基于空闲时间的合并 |
| `options.mediaMaxMb` | `number` | 否 | 媒体大小上限，默认 `20` |
| `options.historyLimit` | `number` | 否 | gateway 可用的预留字段，默认 `100` |
| `options.disableBlockStreaming` | `boolean` | 否 | 是否禁用块状流式回复，默认 `false` |
| `options.fallbackReply` | `string` | 否 | agent 无文本返回时发送的兜底文案 |
| `options.markdownHintEnabled` | `boolean` | 否 | gateway 可用的预留字段，默认 `true` |
| `options.accounts` | `object` | 否 | 多账号覆盖配置；子项会继承顶层配置 |

### Relay 频道配置（`options`，由 `@ganglion/xacpx-channel-relay` 提供）

Relay 连接器由 `@ganglion/xacpx-channel-relay` 提供。安装插件，然后添加频道：

```bash
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url <hub-host> --token <access-token>
xacpx restart
```

长期实例凭据存放在 `<xacpx-home>/relay/credential.json`（模式 `0600`），**不**在 `config.json` 里。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `options.url` | `string` | 是 | Hub URL。裸域名 → `wss://`；不带端口的 IPv4/`localhost`/方括号 IPv6 → `ws://…:8787`；`http(s)://` 会被改写为 `ws(s)://`。 |
| `options.pairingToken` | `string` | 是（首次配对） | 首次连接时使用的 access / pairing token。凭据交换后它可以留在配置里，但只要 `credential.json` 有效就不会再发送。 |
| `options.name` | `string` | 否 | 在 hub 上显示的实例显示名。 |
| `options.terminal` | `object` | 否 | 可选的 RMUX 终端后端。**缺省不填 / 默认关闭** —— 启用后允许能登录 hub 的人在会话工作区里打开交互式 shell。 |
| `options.desktop` | `object` | 否 | 可选的实例桌面（RFB/VNC）后端。**缺省不填 / 默认关闭** —— 启用后会对外 advertise `desktop.rfb.v1`，并允许能登录 hub 的人通过 relay-web 观看/控制实例的本地图形桌面。 |

#### `options.terminal`（对象存在或被解析时即应用默认值）

| 字段 | 类型 | 默认 | 范围 / 说明 |
|------|------|------|------|
| `enabled` | `boolean` | `false` | 总开关。为 `false` 时不 advertise 能力，残留的 registry 记录仍会在 bootstrap / 频道 disable-remove 时退役。 |
| `backend` | `"rmux"` | `"rmux"` | 只接受 `"rmux"`。 |
| `idleTimeoutSeconds` | `number` | `900` | `60..86400`。这么久没有查看者输入 → 持久化回收。独立于 owner lease / attachment TTL。 |
| `ownerLeaseTtlSeconds` | `number` | `90` | `15..600`。连接器/sidecar 死亡后 RMUX `KillOnOwnerExit` 孤儿的硬崩溃清理 TTL。**不是**重启收养窗口 —— 优雅停止会杀掉会话；新进程从不收养。 |
| `reconcileIntervalSeconds` | `number` | `30` | `5..300`。周期性 mark-and-sweep 间隔。 |
| `orphanGraceSeconds` | `number` | `max(120, ownerLeaseTtlSeconds)` | `ownerLeaseTtlSeconds..3600`。仅清点式的隔离老化，之后才 kill。 |
| `attachmentTtlSeconds` | `number` | `45` | `15..300`。hub/浏览器附着的存活（心跳）；过期只会 detach 查看者，**不会**杀掉 shell。 |
| `maxSessions` | `number` | `16` | `1..128` 并发存活/创建中的终端资源数。 |
| `maxViewersPerTerminal` | `number` | `4` | `1..16` 每个共享终端的附着数。 |
| `historyLimit` | `number` | `10000` | `0..100000` RMUX 回滚 / 恢复关键帧预算（行）。 |
| `bridgeCommand` / `rmuxCommand` | 绝对路径 | 未设置 | 可选的显式二进制（设置后两者始终优先）。未设置时，bridge 先通过 `@ganglion/xacpx-rmux-bridge-<os>-<arch>` 可选包、再通过 `PATH` 解析。平台包同时 ship **bridge 和 pin 住的 RMUX 运行时**（`bin/rmux[.exe]` + `libexec/rmux/rmux[.exe]`，`RMUX_VERSION=0.10.0` 与 bridge 的 `rmux-sdk` pin 匹配），因此生产解析顺序是：所选 bridge 旁边的内置 RMUX（source `platform-package`）→ 遗留的托管 helper `~/.local/libexec/rmux/rmux[.exe]`（source `managed-helper`）→ `PATH` 上的 `rmux-daemon` / `rmux`（source `path`）。机器本地 PATH 或 `~/.local/libexec/rmux` 里过时的 RMUX 永远不会盖过内置的那个（Windows 现场 bug：WinGet rmux 0.9.0 vs bridge rmux-sdk 0.10.0）；`xacpx doctor` 会报告选中的 source 以及期望版本与实际版本。 |

**安全**：启用终端等同于授予每个能打开该实例的 hub 账号在工作区里一个交互式 shell。终端字节从不写入消息 DB 或应用日志（只记录 ID / 大小 / 错误类别）。

#### `options.desktop`（对象存在或被解析时即应用默认值）

| 字段 | 类型 | 默认 | 范围 / 说明 |
|------|------|------|------|
| `enabled` | `boolean` | `false` | 总开关。为 `false` 时不 advertise 任何桌面能力，也不创建流状态。 |
| `backend` | `"rfb"` | `"rfb"` | 只接受 `"rfb"`（Phase A）。Windows RDP 不是后端。 |
| `port` | `number` | `5900` | `1..65535`。连接器拨号的 loopback RFB 端口。目标主机固定为 `127.0.0.1` 且不可配置 —— `host`/`hostname`/`target` 键会被拒绝。 |
| `connectTimeoutMs` | `number` | `1500` | `250..10000`。loopback RFB 探测/连接超时。 |
| `maxStreams` | `number` | `1` | 必须为 `1`（v1 每实例单查看者）。 |
| `diagnostics` | `boolean` | `false` | 可选的按隧道转发统计：隧道关闭时输出一行 `relay.desktop.tunnel_stats` info 日志（双向字节数、ws `bufferedAmount` 峰值、TCP/ws 暂停次数与累计暂停毫秒数）。只有数字和 streamId；绝不包含 payload、ticket 或凭据。 |

**安全**：启用桌面会把实例的图形桌面（键盘 + 鼠标）暴露给能登录 hub 的人。VNC server 必须在 `127.0.0.1:<port>` 上可达。外层 VncAuth 和 macOS Screen Sharing（Apple Remote Desktop，由连接器终止）被接受。未认证（`None`）、仅 Tight、仅 VeNCrypt/TLS 和专有认证都被拒绝。loopback 目标是单边的：它固定连接器拨号的位置，而不固定 server 绑定的位置。外部可达性是部署要求 —— 对 Windows TightVNC 而言，这意味着 loopback-only 访问控制加防火墙，因为 `0.0.0.0` 绑定配 loopback-only 访问控制仍然会拒绝外部连接。见 `docs/desktop-rfb-setup.md` §3 和设计文档 §5.1。VNC 密码在 relay-web 里按标签页输入，只保存在标签页内存中 —— 绝不进入 RelayEnvelope、ticket、日志或存储。ticket 一次性使用，TTL 60 秒，并绑定账号 + 实例 + 侧别；帧缓冲字节走独立的二进制 WebSocket（`/desktop/observe` + `/desktop/instance`），绝不经过控制平面。

**安装 / 排查**：[`desktop-rfb-setup.md`](../desktop-rfb-setup.md) —— 各平台 VNC server 配置（TightVNC / TigerVNC / x11vnc / WayVNC）、锁屏与 UAC 限制，以及打开时的错误码表。

### 微信插件扩展配置（`openclaw.json`）

可选插件 `@ganglion/xacpx-channel-weixin` 从单独的 `openclaw.json` 读取 provider 扩展设置（默认 `~/.xacpx/state/openclaw.json`，可用 `OPENCLAW_CONFIG` 覆盖）。这不是主 `~/.xacpx/config.json`。

文件根形如：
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

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `routeTag` | `string` \| `number` | 否 | 写入 `SKRouteTag` 请求头，由后端用于灰度/分流；账号级 `accounts.<id>.routeTag` 优先于顶层 |
| `botAgent` | `string` | 否 | UA 风格客户端标识，写入 `base_info.bot_agent`。语法 `name/version[ (comment)]`，多 token 用空格分隔；超长（>256 字节）截断；非法 token 静默丢弃；空时回退到 `xacpx`。账号级 `accounts.<id>.botAgent` 优先于顶层 |
| `accounts.<id>` | `object` | 否 | 按 weixin 账号 id 覆盖顶层字段；目前可覆盖 `routeTag` 和 `botAgent` |

### 示例

显式 Web 频道配置（覆盖自动默认值）：

```json
{
  "plugins": [{ "name": "@ganglion/xacpx-channel-web", "enabled": true }],
  "channels": [
    { "id": "web", "type": "web", "enabled": true, "options": { "host": "127.0.0.1", "port": 7138 } }
  ]
}
```

微信 + 飞书（两个插件都必须先安装）：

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

元宝（需先安装 `@ganglion/xacpx-channel-yuanbao`）：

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

### 兼容旧配置

旧配置文件中的 `channel.type` 仍然可以正常使用，加载时会自动生成单频道的 `channels[]`。新的多频道配置推荐使用 `xacpx channel ...` 管理。

旧版飞书配置中的 `feishu` 对象仍作为 legacy alias 兼容读取；新配置请统一写入 `options`。

---

## `plugins`

通过 `xacpx plugin add <npm-package>` 安装的外部插件包。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | `string` | 是 | npm 包名 |
| `version` | `string` | 否 | 安装时记录的版本范围或版本号 |
| `enabled` | `boolean` | 否 | 是否加载该插件，默认 `true` |

`plugins[]` 是安装在 `~/.xacpx/plugins` 下的包的生命周期元数据。它本身不会启用频道；`channels[]` 仍然控制启动哪些频道运行时。在 daemon 运行期间更改插件的安装、更新、启用、禁用或移除状态后，请重启 daemon 以重新加载插件注册。

安装插件只表示频道类型可用，不会自动启用频道。启用频道仍然需要：

```bash
xacpx channel add <channel-type>
```

详见 [`docs/plugin-development.md`](./plugin-development_zh.md)。

---

## `agents`

注册的 agent 映射表，key 为 agent 名称（由 `xacpx agent add` 与 Web 工作台管理）。

### Agent 配置

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `driver` | `string` | 是 | agent 驱动类型。xacpx 通过 [src/acp/agent-registry.ts](../../src/acp/agent-registry.ts) 中的表将其映射为启动方式 |
| `command` | `string` | 否 | 显式指定 agent 的原始命令。优先级最高，包括高于 xacpx 托管的 Codex/Claude adapter pin。**与 `argv` 互斥**。Windows 上新建的多 token `command` 无法无损启动 —— 请改用 `argv`（见下）。历史 session 的 `transport_agent_command` 在能无损往返时仍按记录启动；否则会话 fail closed，直到被重写 |
| `argv` | `string[]` | 否 | 精确的可执行文件 + 参数边界（如 `["C:\\Program Files\\agent.exe", "--acp", ...]`）。首元素必须是非空可执行文件；每个元素原样传给 agent（空格、反斜杠、空字符串均保留）。**与 `command` 互斥**。这是 Windows 上唯一无损的启动形式。修改 `argv` 会产生新的会话 identity（内容寻址 alias）；旧 session 保留其记录的 identity |
| `model` | `string` | 否 | 该 agent 的 Thread 默认 LLM 模型 id（如 `gpt-5.2[high]`），作为初始模型应用。Thread 级模型（`/model`）会覆盖它。不填时使用 agent adapter 的默认值 |
| `modelCandidates` | `string[]` | 否 | 在 Relay Web 中作为建议展示的可选模型 id。它们未经 adapter 验证。修改 `command`、`argv` 或托管 adapter pin 会使能力缓存失效，因为启动 identity 变了。不要在这个列表里放 secret 或 adapter 命令 |
| `settingsPolicy` | `"provider-only"` \| `"isolated"` \| `"full-user"` | 否 | Claude 用户设置策略。隐式默认值为 `"provider-only"`；其它 driver 忽略该字段。详见下方 |

冷模型枚举走单一的 inspector 接缝：`src/transport/acpx-model-inspector.ts` 是原生 ACP 模型 inspector（`inspectNativeAcpModels`，75 秒超时；启动为 npx 冷启动时 120 秒）的唯一封装，它**不创建 session、也不需要用户 prompt** 就能读取 adapter 的模型目录。xacpx 在上游解析 agent argv，并把快照映射到运行时能力结果。无法认证或无法枚举模型的探测会返回该状态；它不会凭空编造 Claude 或 Codex 的目录。

已验证的模型与能力列表由 `runtime.models.get`、`runtime.capabilities.get` 实时探测；`state.json` 中不再有 `capability_lists` 缓存。探测在请求它的工作区执行，adapter 无法检查时返回 `runtime-probe-unavailable`。会话启动时会重新校验 model id，过期 UI 选择无法跨越 adapter 或 registry 变更生效。

#### Windows raw command 迁移

新建多 token 的 `agents.<name>.command` 在 Windows 上仍会被拒绝（xacpx 在配置解析阶段就拒绝，使新会话总是拿到结构化的 `argv`）。请把这些 agent 改成结构化 argv：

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

单 token 的配置 `command`（无空格，如 `"myagent.exe"`）只有**无损**时才会自动转换为 `["myagent.exe"]` —— 单个元素必须能用 canonical identity renderer 精确还原为原始命令。identity-safe charset 之外的 token（带反斜杠的 Windows 路径、引号等）会渲染成 JSON-quoted，写下去会给会话 identity 重新生成 key，所以这类配置会被拒绝，直到改成 `argv`。

已记录原始 `transport_agent_command` 的历史 session 会保留该启动记录：xacpx 按原样使用它（不拆分、不猜测 argv），无法 spawn 的值会 fail closed，而不是被静默替换。这条路径不涉及任何 `xacpx-managed-*` overlay 或启动状态迁移。

#### xacpx 托管启动 alias

结构化启动（托管 Codex/Claude pin、hermes shim、本地 fallback、用户 `argv`）使用内容寻址 identity（`xacpx-managed-<driver>-<sha256-prefix>`）标记。这个标签属于 xacpx 自己：它用作会话记录的 key，因此修改 argv 会开始一个新会话，而旧记录仍可继续使用。xacpx 不会为它们写 agent 配置 —— 不会向 agent home 合并任何内容，不会原地修改 `agents` 节点，也不会自动清理 alias。升级绝不会删除或关闭已有会话。

### Claude 第三方 provider 设置

xacpx 默认把内置 Claude 会话与 Claude **用户**设置隔离。xacpx 为只配置在 `~/.claude/settings.json`（或当前生效的 `CLAUDE_CONFIG_DIR`）中的第三方 provider 增加了一个更窄的兼容层。无需显式配置：`settingsPolicy` 隐式默认为 `"provider-only"`。

`"provider-only"` 只在 xacpx 于 daemon 环境或用户设置的 `env` 对象中发现第三方 provider 标记（`ANTHROPIC_BASE_URL` 或 `ANTHROPIC_AUTH_TOKEN`）时才会激活。此时它会：

- 只把用户设置中的 `ANTHROPIC_*` 条目导入该 Claude 会话的本地 agent 进程环境；
- 把 `model` 映射为 `ANTHROPIC_MODEL`，并只通过托管 adapter 的 `CLAUDE_MODEL_CONFIG` 接缝传递 `modelOverrides` 和 `availableModels`；
- 保持 project/local Claude 设置启用，从而保留它们正常的优先级；
- 排除用户 hooks、plugins、skills、MCP servers 和 permissions；
- 给 adapter 一个过滤后的 settings profile，同时把 Claude 的持久 session-state 目录链回原 profile，使原生 list/resume 和 transcript 持久化继续使用既有历史；Claude 自管的运行时目录（如 `session-env` 和 `shell-snapshots`）保留在过滤后的 profile 本地，因为 Claude 可能在回合中重新创建它们；
- 绝不把 provider 凭据写入 xacpx 配置/state、磁盘或 bridge 协议。

普通的一方 Claude OAuth 和仅 `ANTHROPIC_API_KEY` 的设置不会触发该兼容层，保留现有行为。

每个 Claude agent 有两个显式覆盖可用：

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

- `"isolated"`：完全隐藏用户设置，包括 provider/model 字段。
- `"full-user"`：选择使用原始的完整用户设置。这可以在 daemon 上下文中执行全局配置的 hooks/plugins，因此只在有意如此时使用。

daemon 级的 `ANTHROPIC_*` 值覆盖从用户设置提取的值。显式的会话模型仍然覆盖 agent 模型，后者再覆盖 provider/默认模型选择。不要用字面模型 id `default` 代替缺失的 provider 设置；它是一个模型选择，不是 provider 配置来源。

用 daemon 将要使用的同一 agent/workspace 路径验证：

```bash
xacpx doctor --smoke --agent claude --workspace <workspace> --verbose
```

说明：

- 内置模板只写 `driver` 即可；xacpx 会 pin Codex/Claude adapter，其它 driver 使用内置启动表
- `agent.command` 主要用于自定义 agent，不建议给内置 driver 手写原始命令
- 旧版 `codex` shim 命令在加载时会被自动忽略，回退为 xacpx 当前的托管 Codex adapter pin

### 内置模板

在终端运行 `xacpx agent add <name>` 时使用以下内置模板；`xacpx agent templates` 可查看模板列表。添加已存在且配置相同的 agent 是幂等操作；如果同名 agent 已有不同配置，命令会提示先删除，不会静默覆盖自定义配置。

| 模板名 | driver | command |
|--------|--------|---------|
| `codex` | `"codex"` | 无（使用 xacpx 托管 pin） |
| `claude` | `"claude"` | 无（使用 xacpx 托管 pin） |
| `ante` | `"ante"` | 无（使用内置启动表；实验性 —— 需要单独的 `ante-acp` adapter） |
| `pi` | `"pi"` | 无（使用内置启动表） |
| `openclaw` | `"openclaw"` | 无（使用内置启动表） |
| `gemini` | `"gemini"` | 无（使用内置启动表） |
| `cursor` | `"cursor"` | 无（使用内置启动表） |
| `copilot` | `"copilot"` | 无（使用内置启动表） |
| `droid` | `"droid"` | 无（使用内置启动表） |
| `deepseek-harness` | `"deepseek-harness"` | 无（使用内置启动表） |
| `factory-droid` | `"factory-droid"` | 无（使用内置启动表） |
| `factorydroid` | `"factorydroid"` | 无（使用内置启动表） |
| `grok-build` | `"grok-build"` | 无（使用内置启动表） |
| `goose` | `"goose"` | 无（使用内置启动表） |
| `hermes` | `"hermes"` | 无（使用 xacpx 内置 shim） |
| `iflow` | `"iflow"` | 无（使用内置启动表） |
| `kilocode` | `"kilocode"` | 无（使用内置启动表） |
| `kimi` | `"kimi"` | 无（使用内置启动表） |
| `kiro` | `"kiro"` | 无（使用内置启动表） |
| `mcode` | `"mcode"` | 无（使用内置启动表） |
| `mux` | `"mux"` | 无（使用内置启动表） |
| `octomind` | `"octomind"` | 无（使用内置启动表） |
| `omp` | `"omp"` | 无（使用 `omp acp`；`omp` 是 xacpx 本地 fallback，不在内置表中） |
| `opencode` | `"opencode"` | 无（使用内置启动表） |
| `pool` | `"pool"` | 无（使用内置启动表） |
| `qoder` | `"qoder"` | 无（使用内置启动表） |
| `qwen` | `"qwen"` | 无（使用内置启动表） |
| `reasonix` | `"reasonix"` | 无（使用 `reasonix acp`；`reasonix` 是 xacpx 本地 fallback，不在内置表中） |
| `trae` | `"trae"` | 无（使用内置启动表） |
| `zeroclaw` | `"zeroclaw"` | 无（使用内置启动表） |
| `antigravity` | `"antigravity"` | 无（使用内置启动表，见下方）。需要在 PATH 上安装独立的 Antigravity ACP runtime（Windows 上为 `agy_acp_server.par`/`.exe`），并在 `GEMINI_HOME` 下有已登录 profile；`xacpx doctor` 会报告缺少哪一半 |
| `devin` | `"devin"` | 无（使用内置启动表） |
| `fast-agent` | `"fast-agent"` | 无（使用内置启动表；通过 `uvx` 启动，因此 PATH 上需要有 `uvx`） |
| `fx` | `"fx"` | 无（使用内置启动表） |
| `junie` | `"junie"` | 无（使用内置启动表） |

`hermes` 不在 xacpx 复制的内置启动表中，因此 xacpx 会在 spawn 时提供其启动命令：一个随包分发的 stdio shim（`dist/adapters/hermes-acp-shim.js`），它运行 `hermes acp`，并从 initialize 响应中剥离 advertise 的 `sessionCapabilities.resume`。这绕过了 hermes-agent 每次 `session/resume` 都重放完整 transcript 的缺陷（[NousResearch/hermes-agent#32201](https://github.com/NousResearch/hermes-agent/issues/32201)），让受能力门控的 attach 回退到带重放保护的 `session/load`，而不是 `session/resume`；shim 命令在运行时解析，绝不写入 `config.json`。它需要本机安装 [Hermes Agent](https://hermes-agent.nousresearch.com/) 及其 ACP 额外组件（`uv pip install -e '.[acp]'`），并在 `~/.hermes/` 下配置好 provider 凭据。显式设置 `agents.<name>.command`（字面值 `hermes acp` 除外，它被视为模板默认值）会绕过 shim。注意 shim 命令内嵌了 node 可执行文件和 xacpx 安装路径，因此升级 node 或移动安装位置会改变会话记录所用的命令字符串 —— 此时 xacpx 会为 hermes 新建会话，而不是复用旧会话。

`antigravity` 直接使用内置启动表，不涉及随包 shim 或 agent 名称改写。交互问题按 `interaction_` tool-call id 识别，通过正常 elicitation 流程渲染为表单，所选答案再映射回精确的 `optionId`。显式设置 `agents.<name>.command` 或 `argv` 仍会覆盖内置启动方式。

Antigravity 还需要两项 xacpx 无法创建的东西，`xacpx doctor` 会报告这两项：PATH 上的 ACP runtime 可执行文件（需单独下载，不来自 Antigravity IDE/CLI），以及 `GEMINI_HOME`（默认 `~/.gemini`）下已登录、选择了可无人值守启动的认证类型（`oauth-personal`、API key 或缓存 token）的 profile。首次登录必须通过交互式 ACP 客户端完成一次。

### 示例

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

注册的工作区映射表，key 为工作区名称（由 `xacpx workspace add` / `/ws create` 管理）。

首次创建配置时会自动种入一个 `home` 工作区（`cwd` 为 `~`），让你开箱即用；不需要可用 `xacpx workspace rm home` 删除。

工作区可以用 `dedicated: true` 标记为保留。保留工作区会对工作区选择器隐藏，并在别处被显式指定为目标时拒绝；该标记由工具写入，不要手写。内核不再创建 `~/.xacpx/bots/<name>/` 目录或 Bot profile。

工作区名从非空输入自动派生且不含可用 ASCII 字符时，使用稳定的 `workspace-<8hex>` 回退。例如，中文目录基名不再统统变成 `workspace`，工作台也能从中文路径创建 Thread。既有的 ASCII 规范化保留；已占用的名字会收到 `-2`、`-3` 等后缀。目录路径保留其原始字符，既有注册名不迁移。

### Workspace 配置

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `cwd` | `string` | 是 | 作为工作目录传给 agent 的工作区路径；支持以 `~` 开头，加载时展开为用户主目录 |
| `description` | `string` | 否 | 供工作台与支持 workspace 的 UI 展示的元数据；`/ws list` 只打印 id 与 cwd |
| `dedicated` | `boolean` | 否 | 仅由工具写入：`true` 标记保留工作区，对选择器隐藏，并在别处被显式指定为目标时拒绝。不要手写该字段。 |

### 示例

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

## `orchestration`（旧键，已忽略）

orchestration 服务及其委派/worker 策略已不存在。`orchestration` 配置对象仍会为兼容加载而解析，但没有任何内核 block 读取其字段；修改它们不会生效。群组路由与协作属于 Thread 策略（`policies.update`），不是配置级配额。

用 `policies.get` / `policies.update` 管理 `routing`、`collaboration`、`memory`、`isolation`，用 `participants.*` 管理成员。

---

## `later`（已移除）

旧的 `/later` / `/lt` 定时任务命令与 `later.defaultMode` 配置已不存在。持久调度是 `/schedule`，由调度 block 的 `scheduled_jobs` 表支撑；没有临时会话模式，也没有可选的配置默认值。

---

## `files`

### `files.writeEnabled`

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `writeEnabled` | `boolean` | 否 | 启用 `files.write` RPC。省略时默认启用；设为 `false` 时 `files.write` 以 `files-write-disabled` 失败，`files.read` 与 `files.diff` 仍可用 |

### 示例

```json
{
  "files": {
    "writeEnabled": true
  }
}
```

## `remoteExecution`

同账号 Relay 远程会话的受控 B 端托管配置。默认关闭；即使启用，空的 `allowedAgents` 也会拒绝所有代理。模型凭据和 agent 环境始终留在执行实例上。A 端工作区继续拥有自己的文件：远程文件系统和终端调用会代理回原始工作区。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `enabled` | `boolean` | 否 | 是否把本 daemon 暴露为远程执行宿主，默认 `false`。 |
| `allowedAgents` | `string[]` | 否 | 明确允许为对端执行的 agent 名称，默认 `[]`（全部拒绝）。 |

```json
{
  "remoteExecution": {
    "enabled": true,
    "allowedAgents": ["codex", "claude"]
  }
}
```


## `teamRemote`

同账号跨实例团队协作的 Relay 窄链路配置。默认关闭；关闭时本实例既不声明 `team.remote.v1`，也不挂载 B 端远程团队宿主。远程成员始终是目标实例上的真实会话，绝不会回退成本地创建或本地执行。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `enabled` | `boolean` | 否 | 是否启用远程团队宿主和能力声明，默认 `false`。 |
| `linkTtlDays` | `number` | 否 | B 端链路无流量超过该天数后清理，默认 `7`。 |

```json
{
  "teamRemote": {
    "enabled": true,
    "linkTtlDays": 7
  }
}
```

A 端 `team.members.create` / `team.members.attach` 支持可选的 `memberInstanceId`；`workspaceId` 仅对远程成员生效。`enabled: false` 时远端目标以 `team-remote-disabled` 失败关闭，不会静默改写成本地创建。

Thread 可以设置可选的 `executionInstanceId`；省略表示在本机执行。切换到不同实例时始终执行完整交接，绝不复用停泊的 native session。

## `teamRemote`

显式开启同账号远端团队窄链路（Relay 能力 `team.remote.v1`）。默认关闭；本地团队成员与本地派发不受影响。开启后，Lead 可以通过 `memberInstanceId` 在另一台已配对实例上创建 worker 或挂载已有会话（远端创建时还可传 `workspaceId`）。目标实例会校验归属、按已存储的角色快照执行（含只读权限），并通过持久 outbox 回报派发状态。链路不可用时远端目标会 fail-closed，绝不会降级为本地执行。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `enabled` | `boolean` | 否 | 通过 Relay 接受同账号远端团队请求并声明 `team.remote.v1` 能力。默认 `false`。 |
| `linkTtlDays` | `number` | 否 | 远端团队链路空闲保留天数，超过后目标实例发出 `member.unavailable` 并清理链接。默认 `7`。 |

```json
{
  "teamRemote": {
    "enabled": true,
    "linkTtlDays": 7
  }
}
```

## `conversations`（旧键，已忽略）

自动协作 router 与 `followupRedispatch` 策略已不存在。`conversations` 仍会被解析以便旧配置加载，但没有任何内核 block 读取它。群组路由与协作属于 Thread 策略（`policies.update`）；成员选择由 `DefaultRouterPlugin` 与 `thread/route` 钩子完成。

旧的 Jev 设置（`~/.xacpx/jev.json`）以及 `control.conversations.*` / `control.jev.*` RPC 也已移除。

---
## 环境变量覆盖

**前缀规则：**规范前缀是 `XACPX_`。下面每个读取方都优先 `XACPX_<SUFFIX>`，并回退到旧前缀 `WEACPX_<SUFFIX>`（后缀相同），因此旧设置继续可用；新设置应使用 `XACPX_`。没有 `WEACPX_WEIXIN_SDK` 覆盖 —— weixin-agent-sdk 入口从依赖解析，而不是从环境变量。

| 环境变量 | 说明 |
|----------|------|
| `XACPX_CONFIG`（旧名 `WEACPX_CONFIG`） | 配置文件路径（默认 `~/.xacpx/config.json`） |
| `XACPX_STATE`（旧名 `WEACPX_STATE`） | daemon/consumer-lock 记录的运行时元数据路径（默认 `~/.xacpx/state.json`）。对话状态在 `~/.xacpx/xacpx.sqlite` |
| `XACPX_ILINK_APP_ID`（旧名 `WEACPX_ILINK_APP_ID`） | 微信频道出网请求所携带的 `iLink-App-Id` 头。留空时不发送该头（向后兼容） |
| `XACPX_PLUGIN_HOME`（旧名 `WEACPX_PLUGIN_HOME`） | 插件安装根目录（默认 `~/.xacpx/plugins`） |
| `XACPX_PLUGIN_REGISTRY`（旧名 `WEACPX_PLUGIN_REGISTRY`） | `xacpx plugin add/update` 使用的 npm registry（默认公共 npm，以免 bun/npm 继承会 404 `@ganglion/*` 可选包的公司镜像；必须是合法的 http(s) URL） |
| `XACPX_DAEMON_ARG0`（旧名 `WEACPX_DAEMON_ARG0`） | daemon controller 写入的 argv[0]，供 POSIX 重启/停止脚本使用。`XACPX_CLI_COMMAND` 已不再读取 |
| `XACPX_ORCHESTRATION_SOCKET`（旧名 `WEACPX_ORCHESTRATION_SOCKET`） | 已移除。不存在 orchestration IPC socket；请求走 `POST /api/rpc`、`WS /ws/rpc` 与 Relay 隧道 |
| `XACPX_BRIDGE_*`（旧名 `WEACPX_BRIDGE_*`） | 已移除。没有进程内运行时会读取这些名字；权限、限制与环境策略请在 `config.json` 的 `transport.*` 中配置 |

核心也会用规范名（`XACPX_DAEMON_RUN` 等）写自己的子进程 env；读取方仍然两种前缀都能解析。

---

## 最小配置

以下配置即可正常启动：

```json
{
  "transport": {},
  "agents": {},
  "workspaces": {}
}
```

`transport.type` 默认为 `"acpx-bridge"`，其他字段留空或省略即可。`agents` 和 `workspaces` 可以先留空，后续在聊天里通过命令创建。

---

## 修改配置

编辑 `config.json` 后重启 daemon，或使用 Web 工作台的 **Settings** 面板。设置以带作用域的键值对通过 `settings.get` / `settings.update` 保存；实例级写入需要 `instanceId`。对话、成员、策略与 workspace 设置通过 Thread RPC 修改，不走本文件。

[`docs/config-command.md`](./config-command_zh.md) 保留已移除的 `/config` 命令，供旧链接查阅。
