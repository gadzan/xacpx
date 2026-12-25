# CLI 命令

这些命令在电脑终端运行（`xacpx` 可执行文件）。在 Web 工作台或可选的微信/飞书/元宝/Discord 频道里发送的聊天（斜杠）命令，请见[命令参考](/zh/reference/commands)。

## 本地 Web 快速开始

```bash
npm i -g @ganglion/xacpx
xacpx start
```

打开 `http://127.0.0.1:7138`，或使用 `xacpx run` 前台运行。包已内置 `@ganglion/xacpx-channel-web`；当 `channels: []` 时，xacpx 会在 `start` / `run` 时为当前进程在内存中注入本地 Web 工作台，`start` / `run` / `status` 都会打印实际生效的地址。不需要消息频道、Relay Hub 或额外插件命令。

临时更换端口用 `XACPX_DEFAULT_WEB_PORT=<port>`；临时关闭自动注入用 `XACPX_NO_DEFAULT_WEB=1`，或持久化 `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }`。显式 `web` 频道始终优先于自动默认值。

## 总览

```
xacpx run | start | status | stop | restart
xacpx update [--all | <name>]
xacpx auto-update status|enable|disable [--window HH:00+Hh]
xacpx channel | ch  list | show | add | login | logout | rm | enable | disable  [--account <id>]
xacpx plugin  list | add | install | update | remove | uninstall | enable | disable | doctor | data | known
xacpx web  status | use <dir|builtin> | preview <dir> | reset | scaffold <name> [--template minimal|blank] [--activate] [--overwrite]
xacpx doctor [--verbose] [--smoke] [--agent <a>] [--workspace <w>] [--fix]
xacpx version
xacpx agent | agents  list | add | rm | templates
xacpx adapter  list | check | update | set | reset | registry | preinstall | uninstall
xacpx workspace | ws  list | add [name] [--raw] | rm <name>
xacpx later | lt  list | cancel <id>
xacpx mcp-stdio
xacpx orphans kill --confirm
```

## 守护进程生命周期

| 命令 | 说明 |
|---|---|
| `xacpx run` | 前台运行工作台（适合调试） |
| `xacpx start` | 后台启动服务 |
| `xacpx status` | 查看后台状态、PID、配置路径、日志路径 |
| `xacpx stop` | 停止后台实例 |
| `xacpx restart` | 重启后台实例，让频道/配置变更生效 |
| `xacpx version` | 查看当前版本 |

首次运行 `xacpx start` 或 `xacpx run` 时，如果没有 workspace 或插件，CLI 会询问是否把当前目录注册为 workspace，并让你选择一个内置 agent 模板。随后通过正常的 `threads.create` 路径创建初始 Direct Thread。

## 更新 —— `xacpx update`

`xacpx update` 用来检查并安装 xacpx 本体以及已安装频道插件的新版本。

```bash
xacpx update            # 交互式：选择要更新的项
xacpx update --all      # 非交互式更新全部（本体 + 所有插件）
xacpx update <name>     # 更新单个目标（本体，或某个具体插件包）
```

- 安装了插件时，直接运行 `xacpx update` 会进入交互模式，让你选择要更新哪些目标。
- 在非交互环境下，更新本体或插件需要显式确认：用 `--all`，或用 `xacpx update <name>` 指定目标。
- 如果想直接管理单个插件的版本，用 `xacpx plugin update <name>`（见下方[频道](#频道-xacpx-channel) / [插件](#插件-xacpx-plugin)）。
- 更新后运行 `xacpx restart`，让正在运行的 daemon 加载新版本。
- 旧包 `weacpx-compat` 已移除。请直接安装 `@ganglion/xacpx` 和需要的频道插件。

## 闲时自动更新 —— `xacpx auto-update`

`xacpx auto-update` 管理 `config.json` 中 daemon 的闲时自动更新策略（`autoUpdate` 段）。默认关闭，写入后在 daemon 下一轮轮询时热生效、无需重启；同一文件中的其它字段保留不变。

```bash
xacpx auto-update status                          # 已保存策略 + daemon 存活/运行态说明
xacpx auto-update enable                        # 允许闲时更新（仍受运行形态/繁忙/时间窗策略门控）
xacpx auto-update enable --window 03:00+2h      # 仅本地时间 03:00-05:00 允许（可跨午夜）
xacpx auto-update disable                       # 始终可用，包括不支持的运行形态
```

- `--window` 取 `HH:00+Hh`（开始小时 0-23，长度 1-24 小时）。不带该参数时，已保存的时间窗/静默期保持原样。
- `status` 始终显示已保存配置与 daemon 存活/PID，且只读（不会创建缺失的配置）。daemon 的运行版本、运行形态与阻断原因标为不可用：本地没有 CLI 到 daemon 的通道，绝不从当前 CLI 自身的构建去猜。daemon 查询失败时报告为不确定（indeterminate），不会误报为已停止。
- `enable` 只翻策略开关：dev/不支持的运行形态、繁忙、窗口外或退避中时 daemon 仍不会更新。`disable` 不依赖运行形态支持。

## 频道 —— `xacpx channel`

`xacpx channel`（别名 `ch`）管理 `~/.xacpx/config.json` 里配置的频道。所有频道类型都是插件：本地 Web 工作台（`web`）、微信（`weixin`）、飞书、元宝、Discord 和 Relay。先安装插件（见[插件](#插件-xacpx-plugin)），再添加频道。

| 命令 | 说明 |
|---|---|
| `xacpx channel list` | 列出已配置的频道 |
| `xacpx channel show <name>` | 查看某个频道解析后的配置 |
| `xacpx channel add <name>` | 添加频道；会提示输入所需凭据 |
| `xacpx channel login weixin` | 通过二维码配对可选的微信频道。未配对的微信频道在 daemon 启动时快速失败（daemon 不自行发起扫码配对）；请先执行本命令再重启 |
| `xacpx channel logout weixin` | 清除已保存的微信登录 |
| `xacpx channel rm <name>` | 删除频道 |
| `xacpx channel enable <name>` | 启用一个已配置的频道 |
| `xacpx channel disable <name>` | 停用频道但保留其配置 |
| `... [--account <id>]` | 多个账号共用一个频道时，指定其中一个 bot（多 bot） |

多个 bot 共用一个频道时，`--account <id>` 用来选择 `show` / `enable` / `disable` / `rm` 操作针对哪个账号。完整的凭据配置和多 bot 模型见[频道管理](/zh/guide/channel-management)。

## 插件 - `xacpx plugin`

`xacpx plugin` 同时管理频道包与工作台插件。基于注册表的命令直接读写 `<xacpxHome>/plugins/registry.json`，即使 Web UI 或守护进程不可用也仍然有效。

| 命令 | 说明 |
|---|---|
| `xacpx plugin known` | 查看官方插件包清单（如飞书/元宝包名） |
| `xacpx plugin list` | 列出注册表条目，状态为 `enabled`、`disabled` 或 `error`，并标记 `web-ui` |
| `xacpx plugin install <npm-spec\|local-path>` | 走插件中心的市场安装路径；路径必须包含 `xacpx-plugin.json` |
| `xacpx plugin add <package>` | 通过配置管理路径安装频道包 |
| `xacpx plugin update <name>` | 更新单个已安装插件 |
| `xacpx plugin remove <name>` / `uninstall <name>` | 取消注册；加 `--purge` 删除本地源码，加 `--purge-data` 删除私有运行时数据，两者都需显式指定 |
| `xacpx plugin data <id>` | 输出私有数据目录、是否存在、文件数与字节数 |
| `xacpx plugin enable <name>` | 启用插件；守护进程在线时立即热重载 |
| `xacpx plugin disable <name>` | 停用但保留文件；在线时立即热重载 |
| `xacpx plugin doctor` | 诊断插件安装/加载问题 |

```bash
xacpx plugin known
xacpx plugin install @ganglion/xacpx-channel-feishu
xacpx channel add feishu     # 按提示输入 appId/appSecret
xacpx restart

# 白屏急救，不依赖工作台与守护进程
xacpx plugin list
xacpx plugin disable pomodoro
xacpx plugin remove pomodoro --purge
xacpx plugin data pomodoro
xacpx plugin remove pomodoro --purge --purge-data
```

基于注册表的操作都会尝试通过本地 Web RPC 立即同步；守护进程未运行也不影响，注册表已经落盘，下次启动生效。打开 `http://127.0.0.1:7138/?safe=1` 可跳过全部插件前端脚本，同时保留插件中心。清单与市场 RPC 契约见[插件开发](/zh/plugins/development#本地插件包与市场)。

本地 Web 工作台已随 `@ganglion/xacpx` 分发；未配置显式 `web` 频道时会自动启动。`start` / `run` / `status` 会打印实际 URL，默认是 `127.0.0.1:7138`。临时换端口用 `XACPX_DEFAULT_WEB_PORT=<port>`，临时关闭用 `XACPX_NO_DEFAULT_WEB=1`。

如需持久化显式 `web` 频道（始终优先于自动默认值）：

```bash
xacpx channel add web --port 8080
xacpx channel add web --host 192.168.1.20 --token <secret>
xacpx restart
```

`--host` 如果是非回环地址必须同时给 `--token`，并且要写浏览器实际打开的地址，不能写 `0.0.0.0`。显式频道默认开启终端页，`--no-terminal` 关闭。如需持久禁用 Web，在 `~/.xacpx/config.json` 写入 `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }`。

端到端流程见[频道管理](/zh/guide/channel-management)，自己写插件见[频道插件开发](/zh/plugins/development)。

## 自定义 Web Shell - `xacpx web`

`xacpx web` 直接管理 `<coreHome>/web-shell.json` 中的可替换 Web 前端，因此 daemon 或自定义页面不可用时仍然有效。

| 命令 | 说明 |
|---|---|
| `xacpx web status` | 以 JSON 输出激活与预览状态。 |
| `xacpx web use <dir>` | 激活包含 `index.html` 的目录。 |
| `xacpx web use builtin` | 回到内置工作台。 |
| `xacpx web preview <dir>` | 在 `/__preview/` 提供目录预览，不激活。 |
| `xacpx web reset` | 恢复内置工作台，不删除自定义文件。 |
| `xacpx web scaffold <name> [--template minimal\|blank] [--activate] [--overwrite]` | 创建 `<coreHome>/web/<name>` 并设为预览；加 `--activate` 可立即激活。已有目录必须显式指定 `--overwrite`。 |

```bash
xacpx web scaffold my-shell
xacpx web status
xacpx web preview <coreHome>/web/my-shell
xacpx web use <coreHome>/web/my-shell
xacpx web scaffold my-shell --overwrite
xacpx web reset
```

浏览器 SDK、Web Components、Agent MCP 工具、`/__preview/`、Relay 账号隔离和三重救砖见[自定义 Web Shell](/zh/plugins/custom-web-shell)。

## 诊断 —— `xacpx doctor`

```bash
xacpx doctor
xacpx doctor --verbose
xacpx doctor --smoke
xacpx doctor --smoke --agent codex --workspace backend
xacpx doctor --fix
```

- `--verbose` 会展开每项检查的细节。
- `--smoke` 会额外执行一次真实 transport 级别的最小 prompt 检查。
- `--agent` / `--workspace` 只影响 `--smoke`。
- 如果不传 `--smoke`，相关检查会显示为 `SKIP`。
- `--fix` 会执行 doctor 暴露的两项安全修复（运行时目录权限、陈旧 daemon 锁）并重跑受影响的检查。其余只报告。

## 工作区 —— `xacpx workspace`

`xacpx workspace`（别名 `ws`）维护 `~/.xacpx/config.json` 里的 `workspaces` 配置。把常用项目目录注册在这里，然后在聊天里用 `--ws <name>` 引用。

| 命令 | 说明 |
|---|---|
| `xacpx workspace list` | 列出已注册的 workspace 及其路径 |
| `xacpx workspace add` | 注册当前目录（名称默认取当前目录名，自动规范化） |
| `xacpx workspace add <name>` | 把当前目录注册为指定名称 |
| `xacpx workspace add [name] --raw` | 保留原始名称（含空格等）；后续命令需要用引号引用 |
| `xacpx workspace rm <name>` | 删除一个 workspace |

```bash
cd /absolute/path/to/backend
xacpx workspace add backend
xacpx ws list
xacpx ws rm backend
```

`workspace add` 总是注册**当前终端所在目录**。含空格/中文等字符的名称会被规范化为 `[a-zA-Z0-9._-]+`（例如 `My Project` → `My-Project`），重名时追加 `-2`、`-3`。加 `--raw` 保留原名；之后 `rm` / `--ws <name>` 需要用引号引用，例如 `xacpx workspace rm "My Project"`。

`workspace rm` 在 daemon 运行中或状态不确定时会拒绝。请先停止 daemon，或通过 Web 工作台 / `workspaces.mutate` RPC 删除。即使 daemon 已停止，SQLite 仍有 Thread 或 profile 引用时也会拒绝。

## Agent —— `xacpx agent`

`xacpx agent`（别名 `agents`）维护 `~/.xacpx/config.json` 里的 `agents` 配置。

| 命令 | 说明 |
|---|---|
| `xacpx agent list` | 列出已注册的 agent |
| `xacpx agent templates` | 列出可添加的内置模板 |
| `xacpx agent add <name>` | 从内置模板添加 agent，例如 `kimi`、`opencode` |
| `xacpx agent rm <name>` | 删除一个 agent |

多数模板只设置 `driver`。`hermes` 使用内置 ACP shim；`antigravity` 直接启动内置 runtime，不使用 shim。

## 定时任务 —— `xacpx later`

`xacpx later`（别名 `lt`）在终端查看和取消本机待执行的定时任务。CLI 只做**查看和取消**——定时任务在聊天里用 `/later` 创建（见[定时任务](/zh/guide/scheduled-tasks)）。

| 命令 | 说明 |
|---|---|
| `xacpx later list` | 查看待执行的定时任务 |
| `xacpx later cancel <id>` | 取消一个待执行的定时任务 |

## MCP 服务 —— `xacpx mcp-stdio`

把内核的进程内 MCP 工具注册表通过 stdio 暴露给外部 MCP host（Codex / Claude Code）。

```bash
xacpx mcp-stdio
```

没有 coordinator/source/workspace 参数。工具包括 `threads.list`、`threads.members`、`threads.send`、`workspaces.list`、`remote.agents.list`、`files.read`、`files.write`。工具列表与协议说明见[外部 MCP](/zh/reference/external-mcp)。

## Relay hub — `xacpx-relay`

[自托管 Relay Hub](/zh/guide/relay-self-hosting) 用的**独立**命令（不属于 `xacpx` CLI）。用 `npm i -g @ganglion/xacpx-relay` 安装——它会同时拉取看板包 `@ganglion/xacpx-web`，无需单独安装或构建。

```bash
xacpx-relay start [--db <path>] [--web-root <dir>] [--host 0.0.0.0] [--http-port 8787] [--ws-port <n>] [--request-timeout-ms 120000] [--trust-proxy]
# 省略 --ws-port = 实例网关合并到 HTTP 端口；仅在需要独立网关端口时才传
xacpx-relay add token [--label <note>] [--db <path>]
xacpx-relay add invite [--label <note>] [--ttl <30m|12h|7d>] [--url <hub-base-url>] [--db <path>]
xacpx-relay ls [--db <path>]
xacpx-relay rm token <value-or-id> [--db <path>]
xacpx-relay rm invite <code-or-id> [--db <path>]
xacpx-relay push-keys generate
xacpx-relay update [--check]
```

| 命令 | 说明 |
|---|---|
| `start` | 启动 hub。`--db` 默认 `~/.xacpx-relay/relay.db`（自动创建目录）。`--web-root` 默认解析已安装的 `@ganglion/xacpx-web`，不传也能提供看板 UI。`--history-retention-days` 已退休（接受但忽略）；聊天记录按设备保存。没有 `stop`/`status`——用 `SIGTERM`。 |
| `add token` | 创建用户并生成登录令牌，**只打印一次**。同一个令牌既用于网页看板登录（粘贴到"访问令牌"输入框），也用于连接器（`--token`）。 |
| `add invite` | 生成**一次性邀请码**并打印兑换链接（`/invite/<code>`）。对方打开链接、点击兑换即可自助创建账号并获得令牌。`--ttl` 默认 `7d`。详见[邀请码](/zh/guide/relay-self-hosting#add-invite-通过链接邀请他人)。 |
| `ls` | 列出所有令牌（短 id、标签、创建时间、已连接实例数）及未用/已用邀请码。 |
| `rm token <value-or-id>` | 删除该令牌对应的用户（级联删除所有关联数据）。 |
| `rm invite <code-or-id>` | 删除邀请码（不影响已兑换出的账号）。 |
| `push-keys generate` | 打印用于 Web Push 的 VAPID 密钥对。经 `XACPX_RELAY_VAPID_SUBJECT` / `XACPX_RELAY_VAPID_PUBLIC_KEY` / `XACPX_RELAY_VAPID_PRIVATE_KEY` 或 `start` 的 `--vapid-*` 参数注入；未配置则推送禁用（不影响 WS 通道）。 |
| `update [--check]` | 自更新 hub 包（`npm i -g @ganglion/xacpx-relay@latest`）。`--check` 只比对当前版本与 npm 最新版并打印结果。更新后需自行重启 hub 进程。 |

**示例——生成令牌：**

```
$ xacpx-relay add token --label "my-instance"
access token: bBS9nN2W2MwdrdksoLTLrQeMLMah9M5flTOyEcBbIHc
(store it now — not shown again)
hint: use this token for web login AND: xacpx channel add relay --url ws://<host>:<ws-port> --token <token>
```

**连接器命令**——将实例接入 hub：

```bash
xacpx channel add relay --url <host> --token <token> [--name <label>]
```

`--url` 是指向实例网关（默认端口 8787，网关默认合并在 Hub 的 HTTP 端口上）或 TLS 代理的智能简写：

| 输入 | 解析后的 URL |
|---|---|
| `relay.example.com` | `wss://relay.example.com` |
| `1.2.3.4` | `ws://1.2.3.4:8787` |
| `1.2.3.4:9000` | `ws://1.2.3.4:9000` |
| `localhost` | `ws://localhost:8787` |
| `host:9000` | `ws://host:9000` |
| `ws://…` / `wss://…` | 原样使用 |
| `http://…` / `https://…` | 映射为 `ws://…` / `wss://…` |

完整部署流程见[自托管 Relay Hub](/zh/guide/relay-self-hosting)。

## 频道状态（只读）

`xacpx channel list` 保留原有 `- <id> (enabled|disabled)` 行，其后追加 `频道状态：` 块；`xacpx channel show <type> [--account <id>]` 在掩码摘要后追加同样的行。每行从 `channels[]`、已加载 provider 与插件家目录的包目录一次采样得出（安装状态以包目录为据，从不以配置声明为据）——与 `plugin.channel_status.list` RPC 返回的是同一快照（逐频道/逐账号一行：安装、启用、已配置、验证、连接；渠道级启动失败走快照级 `channelErrors`，不落在任何账号行上）。`configured=unknown` 表示该 provider 没有派生逻辑；`connection=unknown`、`verified=unverified` 表示尚未观察到任何运行时事实——读取状态不会启动频道或插件、不会建连、不会触发鉴权。RPC 契约见控制面模块文档（`plugin.channel_status.list` 是插件命名空间只读面，故意不在 59 条核心 RPC 内）。
