# 消息频道管理

xacpx 可以同时运行本地 Web 工作台和多个可选消息频道。所有频道都是插件，共享同一条运行时边界：

- `web`：本地 Web 工作台，由 `@ganglion/xacpx-channel-web` 提供。
- `weixin`：微信频道，由 `@ganglion/xacpx-channel-weixin` 提供，使用扫码配对。
- `feishu`：飞书频道，由 `@ganglion/xacpx-channel-feishu` 提供，使用飞书自建应用的 `App ID` / `App Secret`。
- `yuanbao`：元宝频道，由 `@ganglion/xacpx-channel-yuanbao` 提供，使用 `appKey` / `appSecret`，内置元宝签名与 WebSocket gateway。
- `discord`：Discord 频道，由 `@ganglion/xacpx-channel-discord` 提供，使用 Discord **Bot Token** 与 Gateway；机器人是「安装进服务器」，不是扫码配对。
- `relay`：Relay Hub 连接器，由 `@ganglion/xacpx-channel-relay` 提供，把本机接入多机器 Web 工作台。

日常用户可以从 README 的本地 Web 工作台开始。本文记录频道配置、配对、多账号管理与排错。

全新配置从 `channels: []` 开始。由于 `@ganglion/xacpx` 已内置随包分发 `@ganglion/xacpx-channel-web`，`xacpx start` / `xacpx run` 会在内存中自动启用本地 Web 工作台，默认地址为 `http://127.0.0.1:7138`；`start` / `run` / `status` 都会打印实际生效的地址。只有需要其他入口时再添加消息插件。

---

## 基本概念

频道配置写在 `~/.xacpx/config.json` 的 `channels[]` 里。推荐用 CLI 管理，不手改 JSON：

```bash
xacpx channel list
xacpx channel show <type>
xacpx channel add <type>
xacpx channel login weixin
xacpx channel logout weixin
xacpx channel rm <type>
xacpx channel enable <type>
xacpx channel disable <type>
```

`channel` 可以简写为 `ch`：

```bash
xacpx ch list
xacpx ch show feishu
```

当前核心仍要求每种频道类型只配置一个实例，所以频道 `id` 必须等于 `type`（例如 `weixin`、`feishu`、`yuanbao`、`discord`）。飞书、元宝、Discord 的多 bot 是通过该频道的 `--account <id>` 实现的，不是额外增加 `channels[]` 条目。

`channel rm <type>` 在删除频道的同时会**清除该频道的存储凭证**（例如 relay 实例凭证 `~/.xacpx/relay/credential.json`，或微信登录态），这样以后重新添加会干净地重新配对/登录，而不是悄悄复用一份遗留的旧凭证。若只想删配置、保留已存凭证（例如临时禁用某频道又不想重新认证），加 `--keep-credentials`。

---

## 本地 Web 工作台（内置默认）

安装并启动，无需单独的 Web 插件步骤：

```bash
npm i -g @ganglion/xacpx
xacpx start
```

前台运行用 `xacpx run`。只有未配置显式 `web` 频道时才会启用默认值，且合成的频道不会写入 `config.json`。

用 `XACPX_DEFAULT_WEB_PORT=<port>` 临时更换端口，或用 `XACPX_NO_DEFAULT_WEB=1` 临时关闭自动注入：

```bash
XACPX_DEFAULT_WEB_PORT=8080 xacpx start
XACPX_NO_DEFAULT_WEB=1 xacpx start
```

如需持久化显式 `web` 频道、自定义地址或启用本地终端：

```bash
# 以下命令按需任选其一
xacpx channel add web --port 8080
xacpx channel add web --host 192.168.1.20 --token <secret>
xacpx channel add web --no-terminal
xacpx restart
```

非回环主机必须设置 `--token`，且要填写浏览器实际可访问的地址，不能使用 `0.0.0.0`。显式 `web` 配置始终优先于自动默认值。如需持久禁用 Web，写入：

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

---

## 微信频道插件

微信由可选插件 `@ganglion/xacpx-channel-weixin` 提供。它不是核心内置频道，也不会被自动添加。

```bash
xacpx plugin add @ganglion/xacpx-channel-weixin
xacpx channel add weixin
xacpx channel login weixin
xacpx restart
```

`xacpx channel login weixin` 会输出二维码，使用微信扫码即可配对。

顶层 `xacpx login` / `xacpx logout` 命令已移除，旧包 `weacpx-compat` 也已移除。需要在不删除频道的情况下重置配对：

```bash
xacpx channel logout weixin
xacpx channel login weixin
```

需要删除频道及其存储凭据：

```bash
xacpx channel rm weixin
xacpx channel add weixin
xacpx channel login weixin
```

如果微信和飞书同时使用，请保持 `weixin` 启用，并在重启前完成 `xacpx channel login weixin`。

---

## 飞书频道

### 1. 准备飞书应用

你需要一个飞书自建应用，并拿到：

- `App ID`
- `App Secret`

通常还需要：

- 启用机器人能力。
- 把机器人添加到你要使用的单聊或群聊。
- 让应用具备接收消息、发送消息所需权限，并发布到可用范围。

飞书平台页面和权限名称可能会变化，以飞书开放平台当前界面为准。

### 2. 添加飞书频道

Feishu is provided by the first-party plugin package `@ganglion/xacpx-channel-feishu`. Install the plugin before adding the channel:

```bash
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx channel add feishu
```

推荐交互式输入，避免把 `appSecret` 留在 shell 历史里：

```bash
xacpx channel add feishu
```

按提示输入：

```text
Feishu appId:
Feishu appSecret:
```

也可以用参数一次性添加，适合脚本或临时环境：

```bash
xacpx channel add feishu \
  --app-id cli_xxx \
  --app-secret your_secret
```

可选参数：

```bash
xacpx channel add feishu \
  --app-id cli_xxx \
  --app-secret your_secret \
  --domain feishu \
  --require-mention true
```

说明：

- `--domain feishu`：默认值，适合飞书。
- `--domain lark`：适合 Lark。
- `--require-mention true`：群聊里默认需要 @机器人 才处理消息。
- `--require-mention false`：群聊中不要求 @机器人，谨慎使用。

### 3. 重启 daemon

频道配置变更后需要让后台进程重新加载配置：

```bash
xacpx restart
```

如果你只想使用飞书，可以删除或禁用不再需要的微信频道：

```bash
xacpx channel disable weixin
xacpx restart
```

如果你想微信和飞书同时使用，请保留 `weixin` 启用，并先完成：

```bash
xacpx channel login weixin
```

也可以在变更频道时直接加：

```bash
xacpx channel add feishu --restart
```

如果不想立即重启：

```bash
xacpx channel add feishu --no-restart
```

### 4. 在飞书里使用

把机器人加入会话后，在飞书里发送和微信相同的 xacpx 命令：

```text
/thread new session my-project
/help
/help
```

之后直接发送普通文本即可进入当前 Thread。

---

## 元宝频道插件

元宝由一方插件包 `@ganglion/xacpx-channel-yuanbao` 提供（配置解析、元宝签名、WebSocket、消息收发、chatKey 路由、agent 调用、任务通知）。

```bash
xacpx plugin add @ganglion/xacpx-channel-yuanbao
xacpx channel add yuanbao --app-key <key> --app-secret <secret>
xacpx restart
```

如果已有配置里启用了 `type: "yuanbao"`，但还没安装插件，启动会提示：

```text
频道 yuanbao 需要安装插件：xacpx plugin add @ganglion/xacpx-channel-yuanbao
```

可选参数：

```bash
xacpx channel add yuanbao \
  --app-key yb_xxx \
  --app-secret your_secret \
  --bot-id bot_123 \
  --require-mention true \
  --ws-url wss://bot-wss.yuanbao.tencent.com/wss/connection \
  --api-domain bot.yuanbao.tencent.com
```

### 元宝多 bot（同一频道多个账号）

元宝同样支持单频道多账号，CLI 用法和飞书完全对齐：

```bash
# 第一次添加 bot：会自动创建 yuanbao channel
xacpx channel add yuanbao --account main \
    --app-key yb_main --app-secret secret_main

# 再加一个 bot
xacpx channel add yuanbao --account ops \
    --app-key yb_ops --app-secret secret_ops --require-mention false

# 查看某个账号的解析后摘要（appSecret 始终脱敏）
xacpx channel show yuanbao --account main

# 临时下线 / 重新启用
xacpx channel disable yuanbao --account ops
xacpx channel enable  yuanbao --account ops

# 移除某个 bot；最后一个 *enabled* 账号被移除时整个 yuanbao channel 也会被删，
# 但只有"还有别的启用频道"时才会放行；剩余账号全 disabled 同样会被拦下。
xacpx channel rm yuanbao --account ops
```

升级路径与飞书一致：旧的扁平单 bot 配置在第一次 `xacpx channel add yuanbao --account <id> ...` 时会被自动迁移成 `accounts.default = {...旧的 per-bot 字段}` + 新账号。具体规则：

- **保留在顶层**（跨账号字段）：`gatewayModule` / `defaultAccount`。
- **会被嵌入 `accounts.default`**（per-bot 字段）：`appKey` / `appSecret` / `token` / `botId` / `apiDomain` / `wsUrl` / `requireMention` / `replyToMode` / `overflowPolicy` / `outboundQueueStrategy` / `minChars` / `maxChars` / `idleMs` / `mediaMaxMb` / `historyLimit` / `disableBlockStreaming` / `fallbackReply` / `markdownHintEnabled` / `debugBotIds`，以及任何不在顶层白名单里的其它字段。
- 同样会自动重新启用 `enabled: false` 的 channel。

chatKey 形如 `yuanbao:<accountId>:<chatType>:<target>`，其中 `chatType` 为 `direct` 或 `group`，`target` 是元宝侧的账号 / 群标识（例如 `yuanbao:main:direct:<peer>` 或 `yuanbao:ops:group:<groupId>`）。

> 当前限制：`channel add yuanbao --account <id>` 只暴露 `--app-key / --app-secret / --token / --bot-id / --api-domain / --ws-url / --require-mention / --max-chars / --idle-ms` 这些 flag；`replyToMode / overflowPolicy / outboundQueueStrategy / minChars / mediaMaxMb / historyLimit / disableBlockStreaming / fallbackReply / markdownHintEnabled / debugBotIds` 还需要手编 `accounts.<id>` 下面的 JSON。

> ⚠️ 改 `defaultAccount` 同样会让旧 chatKey 失去路由（state 里挂着 `yuanbao:default:...`）。若要切换 default，建议保留 `accounts.default` 别名。

---

## Discord 频道插件

Discord 由一方插件包 `@ganglion/xacpx-channel-discord` 提供。与微信（扫码登录）、飞书 / 元宝（在各自开放平台配好应用再填凭据）不同，Discord **没有登录 / 配对流程**：你在 Discord Developer Portal 建一个机器人（Bot），把它的 **Bot Token（机器人密钥）** 填进 xacpx，再把机器人邀请安装到你的服务器（Guild）。插件随后对每个 token 维持一条 Gateway 长连接。

> 术语：**Bot Token** 是 Discord 机器人的凭据，等同密码，属于 secret；**snowflake ID** 是 Discord 给 用户 / 服务器 / 频道 / 角色 分配的数字 ID，是授权比对用的身份；**allowlist（白名单）** 是只放行名单内发送者的准入策略。

回复模式、表格、chatKey / 线程路由、附件、consumer lock 等完整行为见包内 README：[`packages/channel-discord/README.md`](../../packages/channel-discord/README.md)。本节从零带你把第一个机器人配到能收发。

### 1. 安装插件

```bash
xacpx plugin add @ganglion/xacpx-channel-discord
```

### 2. 创建并配置 Discord 机器人

在 [Discord Developer Portal](https://discord.com/developers/applications)：

1. 新建一个 **Application**，再在其 **Bot** 设置里创建 / 确认机器人。
2. 复制 **Bot Token**（没有就 Reset Token）。把它当密码对待，不要贴进 issue、日志或聊天；一旦泄漏，先在 Portal 重置，再更新 xacpx 的 `options.token` 并 `xacpx restart`。
3. 在 Privileged Gateway Intents 里开启 **Message Content Intent**。插件默认就会请求这个 intent（`intents.messageContent` 默认为 `true`），而它属于**特权 intent**：Portal 里没有开启时，Discord 会以 **4014（disallowed intents）** 关闭 Gateway，机器人根本上线不了。只有在你接受"读不到普通服务器消息内容"时，才把 `intents.messageContent` 设为 `false`（详见插件 README）。

Discord 偶尔会改 Portal 的分区名称，以当前 Portal 界面为准。

### 3. 把机器人安装进服务器

用 OAuth2 → URL Generator（或 Installation 页）生成带 `bot` scope 的邀请链接，把机器人加进服务器。**不要授予 Administrator。** 纯消息收发只需：

```text
View Channels · Send Messages · Read Message History · Add Reactions · Attach Files
Send Messages in Threads   # 用到线程 / 论坛帖时才需要
```

### 4. 开启开发者模式并复制你的 User ID

授权比对的是 Discord 的 **snowflake ID**，不是用户名或昵称。打开 **设置 → 高级 → 开发者模式**，然后右键 **复制 ID**，拿到你的 **用户 ID**（按需再取 服务器 / 频道 / 角色 ID）。

### 5. 添加频道

推荐用交互式输入，避免 token 落进 shell 历史：

```bash
xacpx channel add discord
# Discord bot token:  （在这里粘贴 token）
```

自动化场景可显式传参：

```bash
xacpx channel add discord --token '<BOT_TOKEN>'
```

provider 只接受这些 flag（外加 core 通用的 `--account` / `--restart` / `--no-restart`）：

```text
--token --application-id --reply-mode --table-mode --require-mention --dm-policy --guild-policy
```

`applicationId` 对当前消息频道流程是**可选**的，必需的凭据只有 Bot Token。

### 6. 配置安全准入（最容易被漏的一步）

默认值是**故意收紧**的：`dmPolicy=allowlist`、`guildPolicy=allowlist`、`requireMention=true`，且 `allowFrom` 默认为**空**。白名单为空时，机器人能连上、显示在线，却会**忽略所有发送者**。而 `channel add discord` **没有 `--allow-from` flag**，所以要把你的 User ID 写进 `~/.xacpx/config.json`：

```jsonc
{
  "id": "discord",
  "type": "discord",
  "enabled": true,
  "options": {
    "token": "...",
    "dmPolicy": "allowlist",
    "guildPolicy": "allowlist",
    "allowFrom": ["<你的用户ID>"],
    "requireMention": true
  }
}
```

按服务器粒度收紧用 `guilds.<guildId>.users` / `roles`；`allowFrom` 里放 `"*"` 表示放行任意发送者。被策略拒绝的消息会被静默丢弃（不回复「无权限」），仅在 `~/.xacpx/runtime/app.log` 以 `discord.message.policy_denied` 记录。

> 「机器人在线但完全不回复」时，先查 `allowFrom` / 各服务器的 users、roles 和 `requireMention`，而不是先重装插件。

### 7. 重启并验证

```bash
xacpx channel show discord     # token 以 *** 脱敏；可看到 policy 取值
xacpx restart
```

> `xacpx plugin doctor` 对 Discord 只做**浅层配置诊断**（token 是否缺失 / 异常短、本地 `intents.messageContent` 是否为 false），**不是** live 的 token / Gateway 探测。真正是否连上，以 daemon 启动日志、机器人在 Discord 显示在线、以及一条测试消息能否往返为准。

> 已存凭据验证（IM-018）：daemon 提供 `plugin.channel_status.verify`，显式逐账号鉴权检查，回答「本机已存凭据现在是否还能通过鉴权」——Discord 走 REST 机器人身份读取，飞书走机器人 ping。不发任何消息、不开额外 Gateway 会话、不改变启停状态；结果为 `verified` / `auth_rejected` / `timeout` / `network_unreachable` / `cancelled`，取消绝不覆盖上次结论。放弃请求本身停不掉探针——传入 `operationId` 后用同实例的 `plugin.channel_status.cancel` 显式取消。`verified` 只证明凭据有效：Discord 仅当其在线客户端真实就绪时才显示 `connected`，飞书恒 `unknown`（无可观测的就绪事件）；频道启动（含登录成功）本身不记录任何验证结论。详见 `docs/control-module.md` §3.11。

> 凭据保存（IM-043）：`plugin.channel_status.save_credentials` 把稀疏凭据补丁（`{ type, accountId?, credentials }`；null/空值保留已存值）通过与 CLI 相同的加锁存储写入本机配置——新频道/新账号默认禁用、既有启用开关保持不变、校验失败不落盘。响应不回显任何凭据值（只有布尔或脱敏错误码），Hub/本地传输及其日志也已验证不携带凭据。保存不会启动或启用频道，也不会联网验证；同运行期内保存立即可见于状态/验证读取。微信（登录型）与 web/relay 边界返回 `unsupported-channel`。
>
> 启停开关（IM-051）：`plugin.channel_status.set_enabled`（`{ type, enabled, accountId? }`）通过同一加锁存储翻转频道级或单账号的配置开关——原子写入，不重启守护进程、不启停网络连接、不删除已存凭据或微信账号文件。最后一个启用中的频道/账号不可关闭；启用未配置或配置无效的条目会被拒绝且不落盘。开关同运行期内立即可见于状态与验证读取，因此保存 → 启用 → 状态/验证可无重启端到端走通。微信启用要求已配对的账号文件；web/relay 返回 `unsupported-channel`。

在 Discord 里用**已加入白名单的账号**发：`/help` → 有回复；`/thread new session my-project` → 创建 / 绑定会话；再发普通文本 → 进入当前会话并收到 agent 回复。私聊不需要 @，服务器消息默认需要 @ 机器人（除非该频道 `requireMention=false`）。

### Discord 多账号（同一频道多个机器人）

用 `--account` 添加多个机器人。因为 Discord 对每个 token 只允许一条 Gateway 会话，**每个启用账号必须解析到互不相同的 Bot Token**：配置解析会拒绝两个启用账号共用同一 token（报错只点出 accountId，绝不打印 token），跨进程还有 per-token 文件锁挡住同 token 双开。

```bash
xacpx channel add discord --account main --token '<TOKEN_A>'
xacpx channel add discord --account ops  --token '<TOKEN_B>'

xacpx channel show discord --account main
xacpx channel disable discord --account ops
xacpx channel enable  discord --account ops
xacpx channel rm      discord --account ops
```

启动时每个账号的 `identify` 会错峰 ≥5.5 秒（规避 Discord 5 秒 identify 限速）。

### 更新 / 停用 / 删除

```bash
xacpx plugin update @ganglion/xacpx-channel-discord   # 之后需 xacpx restart 才加载新版
xacpx channel disable discord
xacpx channel enable discord
xacpx channel rm discord                              # 卸载插件前先删频道
```

### Discord 排错

| 现象 | 常见原因 | 处理 |
|---|---|---|
| 机器人离线 | daemon / token | `xacpx status`、`xacpx restart`、看 app.log；token 失效就重置 |
| 一连就离线，日志显示 Gateway 关闭码 `4014` | Portal 未开 Message Content Intent，但插件默认仍会请求它 | 去 Portal 开启；或把 `intents.messageContent` 设为 `false` |
| 在线但私聊没反应 | `allowFrom` 为空 / 发送者不在名单 | 加入你的 User ID（见第 6 步） |
| 在线但服务器消息没反应 | 服务器白名单为空，或 `requireMention=true` | 加 sender / role，或 @ 机器人 |
| 在线、`requireMention=false`，但普通服务器消息没反应 | 没有 Message Content 权限，内容为空，消息被直接丢弃 | 去 Portal 开启 intent，并保持 `intents.messageContent` 开启 |
| 线程能读不能回 | 缺 `Send Messages in Threads` | 授予该权限 |
| 第二个 xacpx 进程起不来 Discord | per-token consumer lock | 关掉重复进程，或换一个独立 token |
| 启动报 "duplicates the bot token" | 两个启用账号共用一个 token | 给每个启用账号各自的 token |

---

## 查看和管理频道

查看所有频道：

```bash
xacpx channel list
```

查看某个频道详情：

```bash
xacpx channel show feishu
```

`appSecret` 会被显示为 `***`，不会原样打印。

禁用频道：

```bash
xacpx channel disable feishu
xacpx restart
```

重新启用频道：

```bash
xacpx channel enable feishu
xacpx restart
```

删除频道：

```bash
xacpx channel rm feishu
xacpx restart
```

xacpx 不允许删除或禁用最后一个启用的频道。本地 `web` 频道也算入口，因此只使用 Web 工作台时不需要保留消息频道。

---

## 配置文件形态

CLI 会写入 `channels[]`，类似：

```json
{
  "channels": [
    { "id": "web", "type": "web", "enabled": true, "options": { "host": "127.0.0.1", "port": 7138 } },
    { "id": "weixin", "type": "weixin", "enabled": true },
    {
      "id": "feishu",
      "type": "feishu",
      "enabled": true,
      "options": {
        "appId": "cli_xxx",
        "appSecret": "your_secret",
        "domain": "feishu",
        "requireMention": true,
        "textMessageFormat": "text",
        "dedupTtlMs": 43200000,
        "dedupMaxEntries": 5000
      }
    }
  ]
}
```

`channel.replyMode` 仍然是全局默认回复模式；频道 CLI 不会通过修改 `channel.type` 来切换频道。

按频道设置默认回复模式：

```bash
xacpx channel set-reply-mode feishu final
xacpx restart
```

`channels[].replyMode` 覆盖全局 `channel.replyMode`。优先级：频道默认 → 全局默认 → `verbose`。用 `xacpx channel set-reply-mode` 写入配置，之后需 `xacpx restart` 生效；当前没有运行时热改命令，也没有 Thread 级覆盖。

完整字段说明见：[docs/config-reference.md](./config-reference_zh.md)。

### 飞书多 bot（同一频道多个账号）

飞书频道支持在**一个 channel** 里挂多个 bot；每个 bot 用自己的 `appId/appSecret` 连飞书 WebSocket，入站消息按 bot 路由到 chatKey 前缀 `feishu:<accountId>:<chatId>`，互不干扰。

#### CLI 用法（推荐）

`xacpx channel add/rm/enable/disable/show feishu --account <id>` 支持多 bot 全流程，无需手编 `config.json`：

```bash
# 1) 第一次添加 bot：会自动创建 feishu channel
xacpx channel add feishu --account main \
    --app-id cli_main --app-secret secret_main

# 2) 再加一个 bot
xacpx channel add feishu --account ops \
    --app-id cli_ops --app-secret secret_ops --require-mention false

# 3) 看某个账号的解析后摘要（appSecret 始终脱敏）
xacpx channel show feishu --account ops

# 4) 临时下线某个 bot 而不删配置
xacpx channel disable feishu --account ops
xacpx channel enable  feishu --account ops

# 5) 移除某个 bot；最后一个 *enabled* 账号被移除时整个 feishu channel 也会被删，
#    但只有"还有别的启用频道"时才会放行；剩余账号全 disabled 同样会被拦下。
xacpx channel rm feishu --account ops
```

升级路径：如果 `~/.xacpx/config.json` 里已经有一个**扁平**的单 bot 配置（顶层直接写 `appId/appSecret`），第一次执行 `xacpx channel add feishu --account <id> ...` 时 CLI 会把旧配置自动迁移成 `accounts.default = {...旧的 per-bot 字段}`，并把新账号挂在 `accounts.<id>` 下。具体规则：

- **保留在顶层**（跨账号字段）：`textMessageFormat` / `dedupTtlMs` / `dedupMaxEntries` / `defaultAccount`。
- **会被嵌入 `accounts.default`**（per-bot 字段）：`appId` / `appSecret` / `domain` / `requireMention` / `dmPolicy` / `groupPolicy` / `allowFrom`，以及任何不在顶层白名单里的其它字段。
- 之前如果 channel 处于 `enabled: false`，`add --account` 会顺带把它重新置为 `enabled: true` 并打印一行提示，避免用户加完 bot 之后还以为已生效。

> 当前限制：`channel add feishu --account <id>` 暂不支持设置 `dmPolicy / groupPolicy / allowFrom`；这些字段仍需手编 `accounts.<id>` 下面的 JSON。后续可能会补 `--dm-policy / --group-policy / --allow-from` 标志。

#### 手编 config.json（备用）

把下面 JSON 写入 `~/.xacpx/config.json`，改完执行 `xacpx restart`：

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

字段说明：

- `accounts` 是按 `accountId` 索引的对象，**不是**数组。
- 顶层的 `domain / requireMention / appId / appSecret` 作为各账号的默认值；每个 `accounts.<id>` 可以覆盖这些字段。
- `defaultAccount` 选定缺省账号；省略时会优先用 `default`，否则用第一个 `accounts.<id>`。
- 至少要有一个 `enabled !== false` 且同时配齐 `appId/appSecret` 的账号，否则 daemon 启动时会拒绝该 channel。
- 不允许通过新增 `channels[]` 实例（`{ "id": "feishu-review", "type": "feishu" }`）实现多 bot —— 该形态当前仍被 `id === type` 校验拒绝。

排错时一律用 `xacpx channel show feishu` 看每个账号是否被识别（`appSecret` 仍然脱敏为 `***`）。

> ⚠️ **改 `defaultAccount` 会让旧 chatKey 失去路由**：`channel_threads` 行保存的是 chatKey 前缀（如 `feishu:default:oc_xxx`）。如果你把 `defaultAccount` 从 `default` 改成别的值且**没**保留同名的 `accounts.default`，旧 Thread 会因为 `feishu account "default" is not started` 而无法收发。两条出路：
>
> - 保留 `accounts.default`（推荐，零迁移）：`defaultAccount` 怎么改都行，只要 `accounts.default` 始终存在。
> - 删除旧的 `channel_threads` 绑定，把聊天重新绑到新的 Thread。

### 飞书 DM/群 准入策略

为避免把对外的飞书机器人裸暴露给陌生人，飞书账号支持基于发送者 `open_id` 的准入策略。默认 `open` 等价于历史行为（任何人都能发消息），只有显式切到 `allowlist` 或 `disabled` 才会收紧。配置在每个账号上独立生效，多 bot 时可以一个 bot 全开、另一个 bot 仅供 ops 使用。

```jsonc
{
  "channels": [{
    "id": "feishu",
    "type": "feishu",
    "enabled": true,
    "options": {
      "defaultAccount": "main",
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
  }]
}
```

字段语义：

- `dmPolicy`：私聊准入。`open`（默认）=放行；`allowlist`=只接受 `allowFrom` 列表里的发送者；`disabled`=全部丢弃。
- `groupPolicy`：群聊准入，语义同上。`requireMention` 仍然独立生效——必须先通过 policy，再判定 mention。
- `allowFrom`：发送者 `open_id` 数组，仅 `allowlist` 模式下生效。包含 `"*"` 表示"任何带 `open_id` 的发送者"（仍能挡掉 `open_id` 缺失的事件）。
- 任一 policy 是 `allowlist` 时 `allowFrom` 不能为空，否则 daemon 启动会拒绝该 channel。

**被策略拒绝的消息**：xacpx 静默丢弃（不回复"无权限"），仅在 `~/.xacpx/runtime/app.log` 里以 `feishu.message.policy_denied` 记录 `accountId/messageId/chatType/senderOpenId/reason`，方便事后审计。Reason 取值：`dm_disabled`、`group_disabled`、`sender_not_allowlisted`、`missing_sender_id`。

---

## 密钥安全

当前版本会把飞书/元宝 `appSecret` 保存在本机 `~/.xacpx/config.json` 中。

建议：

- 优先使用交互式 `xacpx channel add feishu` / `xacpx channel add yuanbao` 输入密钥。
- 避免在共享终端、CI 日志或 shell 历史里直接写 `--app-secret`。
- 不要把真实 `config.json` 提交到 Git。

---

## 常见问题

### 添加飞书后没有生效

先确认是否重启了 daemon：

```bash
xacpx restart
xacpx status
```

再看频道是否启用：

```bash
xacpx channel list
xacpx channel show feishu
```

### 群聊里发消息没有响应

如果 `requireMention` 是 `true`，群聊消息需要 @机器人。你可以确认配置：

```bash
xacpx channel show feishu
```

如果确实想让群聊不 @ 也响应，可以删除后重新添加：

```bash
xacpx channel rm feishu --no-restart
xacpx channel add feishu --require-mention false
xacpx restart
```

### `channel add feishu` 提示缺少参数

非交互环境不会弹出输入提示，需要显式传参数：

```bash
xacpx channel add feishu --app-id cli_xxx --app-secret your_secret
```

### 已存在的频道配置不同

同一种频道类型目前只能有一个实例。如果要更换飞书应用，先删除再添加：

```bash
xacpx channel rm feishu
xacpx channel add feishu
xacpx restart
```

---

## 插件管理

非微信频道（飞书、元宝、第三方）以 npm 插件方式分发。两个层次：

- **插件**（`plugin`）：管理 npm 包本身的安装、升级、卸载、启用 / 禁用。
- **频道**（`channel`）：管理 `~/.xacpx/config.json` 里的 `channels[]`，决定 daemon 启动哪些频道。

先装插件，再加频道；先 `channel rm`，再 `plugin remove`。

### 插件存放在哪

- 默认目录：`~/.xacpx/plugins/`，里面有一个独立的 `package.json` + `node_modules/`，**不污染**全局或当前项目。
- 自定义：导出环境变量 `XACPX_PLUGIN_HOME=/some/path`（遗留名 `WEACPX_PLUGIN_HOME` 仍可用），所有 `xacpx plugin *` 命令都会切到这个目录。
- 包管理器自动选择：检测到 `bun` 就用 `bun add/remove`，否则回退到 `npm install/uninstall`。
- 安装和更新默认走 `https://registry.npmjs.org`（含 `@ganglion` scope），避免公司镜像 404 掉 `@ganglion/xacpx-rmux-bridge-*` 这类 optional 平台包。官方源不可达时用 `XACPX_PLUGIN_REGISTRY` 覆盖。

### 安装

```bash
# 从 npm 装最新版本
xacpx plugin add @ganglion/xacpx-channel-feishu

# 从 npm 装指定版本
xacpx plugin add @ganglion/xacpx-channel-feishu --version 0.2.1

# 从本地路径装（开发自家插件、调试 fork 时常用）
xacpx plugin add ./packages/channel-my
xacpx plugin add /absolute/path/to/plugin-dir
```

参数：

| 参数 | 含义 |
| --- | --- |
| `--version <semver>` | 锁定版本；写入 `~/.xacpx/config.json` 的 `plugins[].version`。 |
| `--restart` | 安装后立即重启 daemon。 |
| `--no-restart` | 不重启；变更下次 `xacpx restart` 后生效。 |
| 默认（什么都不传） | 在交互终端里询问"现在重启？"；非交互环境里默认不重启。 |

安装时 xacpx 会立刻 `import()` 一次新装的包跑校验：`apiVersion === 1`、`name` 与包名一致、`type` 字段非空且不含 `:`、单插件内 `type` 不重复、`factory` 存在。校验失败会**立刻报错**，不会写 config，方便回滚。

> **跨插件 `type` 冲突**（A 插件与 B 插件都声明同一个 `type`）不在安装时发现——它依赖另一插件已被 import 才能比较。冲突会在 `xacpx plugin doctor` 或 daemon 启动时由 `registerChannelPlugin` 抛出来。安装新插件后**强烈建议**先 `xacpx plugin doctor`。

### 升级

```bash
# 升级单个插件到 npm registry 的最新版本
xacpx plugin update @ganglion/xacpx-channel-feishu

# 锁定到指定版本
xacpx plugin update @ganglion/xacpx-channel-feishu --version 0.3.0

# 一次升级所有已配置插件
xacpx plugin update --all
```

参数：

| 参数 | 含义 |
| --- | --- |
| `--version <semver>` | 拉指定版本，并写回 `plugins[].version`。 |
| `--all` | 升级所有 `plugins[]` 里的项。**不能**和 `--version` 同时使用。 |
| `--restart` / `--no-restart` | 同 `add`。 |

升级流程内部：先 `bun add <pkg>[@<ver>]` / `npm install <pkg>[@<ver>]`，再重新 import + validate；校验失败会报错且**不会**改 config 里的版本号——你的 daemon 重启时仍按旧版本运行（前提：旧版本仍在 node_modules 里；如果包管理器已经覆盖到新版本，你可以再 `xacpx plugin update <pkg> --version <旧版本>` 显式回滚）。

> ⚠️ 升级**只**改磁盘。运行中的 daemon 已经把旧代码 import 进内存，必须 `xacpx restart` 才能加载新版本。

### 列出与查看

```bash
xacpx plugin list
# 输出：
# 插件：
# - @ganglion/xacpx-channel-feishu@0.2.1 (enabled)
# - @ganglion/xacpx-channel-yuanbao (enabled)
```

`@<version>` 仅在用 `--version` 锁定过的项目上显示；空版本表示跟随 npm 最新。当前没有 `plugin show` 子命令，详细信息看 `~/.xacpx/config.json` 的 `plugins[]` 数组。

### 启用 / 禁用

```bash
xacpx plugin disable @ganglion/xacpx-channel-feishu
xacpx plugin enable @ganglion/xacpx-channel-feishu
```

`disable` 不卸载包，只把 `plugins[].enabled` 设为 `false`。下次 daemon 启动会跳过 import，对应频道的 `channel add` 也会失败提示插件未启用。

适合临时排查：怀疑某个插件造成异常时先 `disable + restart` 看 daemon 是否正常，不用真的卸载。

### 卸载

```bash
xacpx plugin remove @ganglion/xacpx-channel-feishu
# 或简写：
xacpx plugin rm @ganglion/xacpx-channel-feishu
```

会从 plugin home 里把 npm 包卸了（`bun remove` / `npm uninstall`），同时把 `plugins[]` 里的项删除。

> ⚠️ 卸载插件**之前**应该先 `xacpx channel rm <type>`，否则 daemon 重启时会因为找不到提供方而报 `channel X is configured but no enabled plugin provides it`。

### 健康检查

```bash
xacpx plugin doctor                # 检查所有插件
xacpx plugin doctor @scope/xxx     # 只检查一个
```

输出每条 issue 的等级（`OK` / `WARN` / `ERROR`）和提示。常见情形：

| 情形 | 等级 | 含义 / 行动 |
| --- | --- | --- |
| `package not installed in plugin home` | ERROR | 配置里有但 npm 包没装。重 `xacpx plugin add`。 |
| `failed to import plugin: ...` | ERROR | 装上了但 import 失败。看错误栈，多半是依赖错版或缺 dist。 |
| `unsupported plugin apiVersion` | ERROR | 插件 API 与 xacpx 不匹配。等插件作者升级，或暂时 `disable`。 |
| `channel type X is already provided by ...` | ERROR | 两个插件抢同一类型。`disable` 其中一个。 |
| `channel X is configured but no enabled plugin provides it` | ERROR | `channels[]` 配了但 plugin 没装/没 enable。`plugin add` 或 `plugin enable`。 |
| `installed and valid but disabled` | WARN | 已装但禁用了。`plugin enable` 或保持。 |
| `provider plugin is disabled` | ERROR | 频道还在但提供方插件被禁——daemon 启动时会失败。`plugin enable` 或先 `channel disable`。 |
| `installed and valid; channels: feishu` | OK | 健康。 |

升级 / 安装新插件后**强烈建议**先 `xacpx plugin doctor` 再 `xacpx restart`，避免 daemon 起来后才发现配置坏掉。

### 完整生命周期一览

```bash
# 1. 装
xacpx plugin add @ganglion/xacpx-channel-feishu
xacpx plugin doctor
xacpx channel add feishu        # 会按提示输入凭据
xacpx restart

# 2. 升级
xacpx plugin update @ganglion/xacpx-channel-feishu
xacpx plugin doctor
xacpx restart

# 3. 临时禁用
xacpx plugin disable @ganglion/xacpx-channel-feishu
xacpx restart

# 4. 卸载
xacpx channel rm feishu
xacpx plugin remove @ganglion/xacpx-channel-feishu
xacpx restart
```

### 常见问题

**`xacpx plugin update --all` 跑过之后 daemon 启动失败怎么办？**

最常见是新版本插件改了 options 校验或字段。先 `xacpx plugin doctor` 看 ERROR 行；如果是某个具体插件的 import 失败，可以单独把它降级回老版本：

```bash
xacpx plugin update @ganglion/xacpx-channel-feishu --version 0.1.0
xacpx restart
```

**手工改了 `~/.xacpx/plugins/node_modules/...` 后 xacpx 没察觉？**

xacpx 不会去监听文件变化，重启 daemon 才会重新 import。`xacpx plugin update` / `add` / `remove` 都会顺带把 `~/.xacpx/plugins/package.json` 的 `dependencies` 改对，如果你绕过 xacpx 直接动 node_modules，下次 `xacpx plugin doctor` 大概率会报 `package not installed in plugin home`。建议都通过 xacpx CLI 走。

**装本地路径插件后改了源码，daemon 看不到改动？**

`xacpx plugin add ./path` 把本地路径作为 npm dependency 解析（bun add `./path` 创建一个 link，npm install 复制一份）。改完源码后：

- 用 bun：通常已经是 symlink，重新跑 `bun run build` 后 `xacpx restart` 即可。
- 用 npm：需要重跑 `xacpx plugin add ./path` 让 npm install 重新复制。

详细的插件开发、打包、发版指南见 [`docs/plugin-development.md`](./plugin-development_zh.md)。
