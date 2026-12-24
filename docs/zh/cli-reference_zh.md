# CLI 命令参考

这些命令在安装了 xacpx 的电脑终端里运行。聊天命令（在可选的微信 / 飞书 / 元宝 / Discord 频道中发送）见 [commands_zh.md](./commands_zh.md)。

## 本地 Web 快速开始

```bash
npm i -g @ganglion/xacpx
xacpx start
```

打开 `http://127.0.0.1:7138`，或使用 `xacpx run` 前台运行。包已内置 `@ganglion/xacpx-channel-web`；当 `channels: []` 时，xacpx 会在 `start` / `run` 时为当前进程在内存中注入本地 Web 工作台，`start` / `run` / `status` 都会打印实际生效的地址。不需要消息频道、Relay Hub 或额外插件命令。

临时更换端口用 `XACPX_DEFAULT_WEB_PORT=<port>`；临时关闭自动注入用 `XACPX_NO_DEFAULT_WEB=1`，或持久化 `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }`。显式 `web` 频道始终优先于自动默认值。

## 全部命令

| 命令 | 说明 |
|------|------|
| `xacpx run` | 前台运行，适合调试 |
| `xacpx start` | 后台启动服务 |
| `xacpx status` | 查看后台状态、PID、配置路径、日志路径 |
| `xacpx stop` | 停止后台实例 |
| `xacpx restart` | 重启后台实例，让频道配置变更生效 |
| `xacpx update [--all\|<name>]` | 检查并更新 xacpx 与已安装插件；安装了插件时会交互式选择更新项 |
| `xacpx auto-update status\|enable\|disable [--window HH:00+Hh]` | 查看或更改 daemon 的闲时自动更新策略（默认关闭；写入后 daemon 下一轮轮询热生效） |
| `xacpx channel list\|show\|add\|rm\|enable\|disable\|login\|logout [--account <id>]` | 管理频道；多个 bot 共用一个频道时，用 `--account <id>` 指定其中一个（多 bot） |
| `xacpx channel login weixin` | 通过二维码配对可选的微信频道。未配对的微信频道在 daemon 启动时快速失败（daemon 不自行发起扫码配对）；请先执行本命令再重启 |
| `xacpx channel logout weixin` | 清除已保存的微信登录 |
| `xacpx plugin list\|add\|install\|update\|remove\|uninstall\|enable\|disable\|doctor\|data\|known` | 管理插件：列出/安装/更新/删除、检查私有数据、启用停用、运行 `doctor`，或用 `known` 查看官方包清单 |
| `xacpx plugin add @ganglion/xacpx-channel-weixin && xacpx channel add weixin && xacpx channel login weixin` | 安装、添加并配对可选的微信频道 |
| `xacpx plugin add @ganglion/xacpx-channel-feishu && xacpx channel add feishu` | 安装并添加飞书频道，会提示输入飞书应用凭据 |
| `xacpx plugin add @ganglion/xacpx-channel-yuanbao && xacpx channel add yuanbao` | 安装并添加元宝频道，会提示输入元宝 appKey/appSecret |
| `xacpx channel add web --port 8080` | 持久化显式 Web 频道配置；支持 `--host`、`--port`、`--token`、`--no-terminal`，并覆盖自动默认值 |
| `xacpx web status\|use <dir\|builtin>\|preview <dir>\|reset\|scaffold <name> [--template minimal\|blank] [--activate] [--overwrite]` | 直接管理可替换的 Custom Web Shell 状态，支持离线救砖 |
| `xacpx doctor` | 运行环境诊断 |
| `xacpx version` | 查看当前版本 |
| `xacpx agent list` | 查看本机已注册的 agent |
| `xacpx agent add <name>` | 从内置模板添加 agent；已存在且配置不同的同名 agent 不会被覆盖 |
| `xacpx agent rm <name>` | 删除 agent |
| `xacpx adapter list\|check [codex\|claude]` | 查看生效的受管 ACP adapter 版本，可选与 npm 对比 |
| `xacpx adapter update <codex\|claude>` / `xacpx adapter update --all` | 校验并把最新的已发布 adapter 版本保存到本地 |
| `xacpx adapter set <codex\|claude> <version>` / `reset <codex\|claude>` | 校验一个精确版本覆盖，或回到本 xacpx 版本测试过的默认值 |
| `xacpx adapter registry [set <url>\|reset]` | 查看、更改或重置仅用于受管 adapter 的 npm registry |
| `xacpx adapter preinstall <codex\|claude> [version]` | 可选地预安装一个不可变的本地 adapter release，并原子切换 active pointer |
| `xacpx adapter list --installed` | 列出本地 adapter release 与当前 active release |
| `xacpx adapter uninstall <codex\|claude> <release-id>` | 删除非 active、无引用的 release；引用读取不确定时拒绝删除 |
| `xacpx orphans kill --confirm` | 人工确认后，按 fail-closed 规则尝试清理耐久的 Windows orphan 记录 |
| `xacpx mcp-stdio` | 通过 stdio 向外部 MCP host 暴露内核 MCP 工具注册表 |
| `xacpx workspace list` | 查看本机已注册的 workspace |
| `xacpx workspace add [name] [--raw]` | 把当前目录注册成 workspace；不传 `name` 时使用当前目录名，含特殊字符的名称会被自动规范化 |
| `xacpx workspace rm <name>` | 删除 workspace |
| `xacpx later list` / `xacpx lt list` | 在终端查看本机待执行定时任务 |
| `xacpx later cancel <id>` / `xacpx lt cancel <id>` | 在终端取消本机待执行定时任务 |

频道状态（只读）：`xacpx channel list` 保留原有 `- <id> (enabled|disabled)` 行，其后追加 `频道状态：` 块；`xacpx channel show <type> [--account <id>]` 在掩码摘要后追加同样的行。每行从 `channels[]`、已加载 provider 与插件家目录的包目录一次采样得出（安装状态以包目录为据，从不以配置声明为据）——与 `plugin.channel_status.list` RPC 返回的是同一快照；渠道级启动失败走快照级 `channelErrors`，不落在任何账号行上：`type [account=<id>] installed=<installed|not_installed|load_failed> enabled=<true|false> configured=<true|false|unknown> verified=<unverified|verified@<时间戳>|failed@<时间戳>:<错误码>> connection=<unknown|connected|reconnecting|disconnected|conflict>`。`configured=unknown` 表示该 provider 没有派生逻辑；`connection=unknown`、`verified=unverified` 表示尚未观察到任何运行时事实——读取状态不会启动频道或插件、不会建连、不会触发鉴权。

首次运行 `xacpx start` 或 `xacpx run` 时，如果没有 workspace 或插件，CLI 会询问是否把当前目录创建为 workspace，并选择一个内置 agent 模板。随后通过正常的 `threads.create` 路径创建初始 Direct Thread。

`workspace` 也可以简写为 `ws`：

```bash
xacpx ws add
xacpx ws list
xacpx ws rm backend
```

## 插件安装与离线急救

`xacpx plugin` 同时管理频道包与工作台插件。即使 Web UI 已经白屏，这些命令仍然可用，因为它们直接读写 `<xacpxHome>/plugins/registry.json`，不依赖守护进程先列出插件。

| 命令 | 说明 |
|------|------|
| `xacpx plugin list` | 列出注册表条目，状态为 `enabled`、`disabled` 或 `error`，并标记 `web-ui`。旧 `config.json` 中的插件也会列出。 |
| `xacpx plugin install <npm-spec\|local-path>` | 走与插件中心相同的安装路径。路径必须指向包含 `xacpx-plugin.json` 的目录；npm 包可带精确 `@version`。 |
| `xacpx plugin disable <id>` | 保留包与文件，写入 `enabled: false`；守护进程在线时立即热重载。 |
| `xacpx plugin enable <id>` | 写入 `enabled: true` 并热重载。 |
| `xacpx plugin remove <id>` / `xacpx plugin uninstall <id>` | 取消注册并移除 npm 包。本地插件源目录与私有运行时数据默认保留，除非显式清除。 |
| `xacpx plugin remove <id> --purge` | 同时删除本地插件源目录；私有运行时数据仍保留。 |
| `xacpx plugin remove <id> --purge-data` | 同时删除 `<coreHome>/plugin-data/<id>/`。只有确定彻底丢弃插件时才与 `--purge` 一起使用。 |
| `xacpx plugin data <id>` | 不打开数据库，直接输出私有数据目录、是否存在、文件数与总字节数。 |

```bash
# 白屏急救不依赖工作台或守护进程
xacpx plugin list
xacpx plugin disable pomodoro
xacpx plugin remove pomodoro --purge
xacpx plugin data pomodoro
xacpx plugin remove pomodoro --purge --purge-data

# 安装官方包、任意 npm 包或本地目录
xacpx plugin install @ganglion/xacpx-channel-feishu
xacpx plugin install ./plugins/pomodoro
```

所有基于注册表的安装、启用、停用与删除都会尝试通过本地 Web RPC 立即同步；守护进程未运行也不影响，注册表已经落盘，下次启动生效。`install`、`add`、`remove` 与 `uninstall` 在仍需要重启时也接受 `--restart` / `--no-restart`。

打开 `http://127.0.0.1:7138/?safe=1` 可以跳过全部插件前端脚本与样式，同时保留插件中心可用。安全模式是离线 CLI 在浏览器侧的对应入口。

## 自定义 Web Shell CLI

`xacpx web` 管理可替换的 Web 前端。它直接读写 `<coreHome>/web-shell.json`，因此 daemon 停止或自定义页面无法启动时仍然可用。浏览器 SDK、Web Components、Agent MCP 工具、预览沙箱和 Relay 账号替换 API 见[自定义 Web Shell](./custom-web-shell.md)。

| 命令 | 说明 |
|------|------|
| `xacpx web status` | 以 JSON 输出 `mode`、`activeDir`、`previewDir`、`webHome` 和 `updatedAt`。 |
| `xacpx web use <dir>` | 激活包含 `index.html` 的目录。 |
| `xacpx web use builtin` | 清除自定义激活状态，回到内置工作台。 |
| `xacpx web preview <dir>` | 在 `/__preview/` 提供目录预览，不激活。 |
| `xacpx web reset` | 恢复内置工作台，不删除自定义源码文件。 |
| `xacpx web scaffold <name> [--template minimal\|blank] [--activate] [--overwrite]` | 创建 `<coreHome>/web/<name>`。默认模板为 `minimal`；未指定 `--activate` 时只设置预览。除非显式传入 `--overwrite`，否则不会覆盖已有目录。 |

```bash
xacpx web scaffold my-shell
xacpx web status
xacpx web preview <coreHome>/web/my-shell
xacpx web use <coreHome>/web/my-shell

# 只有确认可以替换文件时，才重建已有脚手架
xacpx web scaffold my-shell --overwrite

# 离线救砖：不依赖 Web UI，也不要求 daemon 正在运行
xacpx web reset
```

浏览器救砖路由 `/?safe=1` 和 `/__rescue` 始终提供内置工作台。自定义 HTML 还有 6 秒启动心跳：如果抛错或始终没有调用 `client.ready()`，xacpx 会跳转到 `/?safe=1&webShellRollback=1&reason=...`。

## `orphans` CLI

```bash
xacpx orphans kill --confirm
```

人工审查后按 fail-closed 规则清理 Windows 孤儿记录。它不靠裸 PID 猜测；没有 handle-stable 身份证据的记录需要显式恢复。当前 CLI 没有 `xacpx session inspect/recover` 命令。

## `workspace` CLI

`xacpx workspace` 用来在电脑本机维护 `~/.xacpx/config.json` 里的 `workspaces` 配置。它适合先在终端里注册常用项目目录，然后在 Web 工作台或已连接频道里用 `--ws <name>` 直接引用。

| 命令 | 说明 |
|------|------|
| `xacpx workspace list` | 列出已注册的 workspace 及其路径 |
| `xacpx workspace add` | 把当前目录注册为 workspace，名称默认取当前目录名（自动规范化） |
| `xacpx workspace add <name>` | 把当前目录注册为指定名称（含特殊字符时自动规范化） |
| `xacpx workspace add [name] --raw` | 保留原始名称（含空格等），后续命令需要用引号引用 |
| `xacpx workspace rm <name>` | 删除指定 workspace（daemon 运行时拒绝执行） |

常见用法：

```bash
cd /absolute/path/to/backend
xacpx workspace add backend

cd /absolute/path/to/frontend
xacpx ws add frontend

xacpx ws list
xacpx ws rm frontend
```

注册后，你可以在 Web 工作台使用，或从已连接频道创建 Thread：

```text
/thread new session my-project
```

注意：`workspace add` 总是注册**当前终端所在目录**。如果不传名称，会用当前目录名作为 workspace 名称。含空格、中文等字符的名称会被自动规范化为 `[a-zA-Z0-9._-]+`（例如目录 `My Project` 会保存为 `My-Project`），重名时追加 `-2`、`-3`。如需保留原始名称，加 `--raw`；之后 `xacpx workspace rm` 与 `--ws <name>` 都需要用引号引用，例如 `xacpx workspace rm "My Project"`。

如果一个非空名称在规范化后丢掉了所有字符（例如 `测试项目`），它生成的名称是 `workspace-<8hex>`，由修剪后的原始输入一致地派生。不同的名称仍可能碰撞，因此既有的数字后缀分配规则同样适用。已注册的 workspace 名称和目录路径不会被重命名。CLI 只有 `workspace list`、`workspace add`、`workspace rm`；重命名是 Web / `workspaces.mutate` 操作。

`workspace rm` 在 daemon 运行中（或状态不确定时）会拒绝执行：daemon 持有自己的配置快照，而终端 CLI 没有删除线上工作区的 control IPC。请先 `xacpx stop`，或改用 Web 工作台 / `workspaces.mutate` RPC。即使 daemon 已停止，如果 SQLite 仍有 Thread 或 profile 引用该工作区，也会拒绝；请先删除或迁移这些记录。

## `agent` CLI

`xacpx agent` 用来在电脑本机维护 `~/.xacpx/config.json` 里的 `agents` 配置；`agents` 是同等别名。

| 命令 | 说明 |
|------|------|
| `xacpx agent list` | 列出已注册的 agent |
| `xacpx agent templates` | 列出可添加的内置模板 |
| `xacpx agent add <name>` | 从内置模板添加 agent，例如 `kimi`、`opencode`、`pool` |
| `xacpx agent rm <name>` | 删除指定 agent |

常见用法：

```bash
xacpx agent templates
xacpx agent add kimi
xacpx agents list
xacpx agent rm kimi
```

当前内置模板覆盖 xacpx 知道如何启动的所有 driver（另含通过 xacpx 内置 ACP shim 启动的 `hermes`）：

```text
codex, claude, ante, pi, openclaw, gemini, cursor, copilot, droid,
deepseek-harness, factory-droid, factorydroid, goose, grok-build,
hermes, iflow, kilocode, kimi, kiro, mcode, mux, octomind, omp,
opencode, pool, qoder, qwen, reasonix, trae, zeroclaw
```

多数模板只写入 `driver`。受管的 `codex` 和 `claude` adapter 由 xacpx 提供精确的 npx pin；其他启动命令来自 `src/acp/agent-registry.ts` 中的启动表。例如 `xacpx agent add kimi` 会保存 `{ "driver": "kimi" }`。`hermes` 不在该表中，因此 xacpx 会在启动时注入内置 ACP shim 命令（不会向配置写入额外字段，详见 [config-reference_zh.md](./config-reference_zh.md)）。`omp` 和 `reasonix` 也不在上游表中，但它们的本地 CLI 通过 `<bin> acp` 暴露 ACP，因此 xacpx 直接启动它们。配置字段见 [config-reference_zh.md](./config-reference_zh.md)。

## `adapter` CLI

Codex 和 Claude adapter 在运行时通过 npm 的 exec cache 下载，因此不会增加 xacpx 安装后的依赖体积。尽管如此，xacpx 仍为每个包持有一个经过测试的确切默认版本，而不是接受上游不断变化的版本范围。

```bash
xacpx adapter list                 # 仅本地；不请求 registry
xacpx adapter check               # 用 npm latest 对比两个生效 pin
xacpx adapter check codex
xacpx adapter update codex        # 通过 ACP initialize 探针后采用 latest
xacpx adapter update --all        # 所有探针通过后才写入一次配置
xacpx adapter set codex 1.1.2     # 仅精确 semver；保存前先校验
xacpx adapter reset codex         # 删除本地覆盖；使用 release 默认值
xacpx adapter registry            # 查看生效的 registry 及其来源
xacpx adapter registry set https://npm.company.example/repository/npm-group/
xacpx adapter registry reset      # 回到公共 npm registry
```

`set` 和 `update` 使用包/二进制允许列表和结构化进程参数。候选版本必须在 npm 中存在，并能应答一个真实的 ACP protocol-version-1 `initialize` 请求，然后才会写入 `transport.adapterVersions`。如果任何 `update --all` 探针失败，它的候选版本都不会被保存。变更不会在 daemon 启动时自动应用；成功变更后，运行 `xacpx restart`。

adapter registry 默认为 `https://registry.npmjs.org/`，独立于机器上的通用 npm registry 和已有的 `@agentclientprotocol:registry` scope 映射。它被一致地用于最新版本查询、精确版本检查、验证下载和运行时 `npx` 启动。只有当你的公司 registry 代理或托管 `@agentclientprotocol/codex-acp` 和 `@agentclientprotocol/claude-agent-acp` 时才设置它。registry 认证保持在 npm 的 scoped `.npmrc` 中；URL 里的凭据会被拒绝。

## `doctor`

```bash
xacpx doctor
xacpx doctor --verbose
xacpx doctor --smoke
xacpx doctor --smoke --agent codex --workspace backend
xacpx doctor --fix
```

说明：

- `--verbose` 会展开每项检查的细节
- `--smoke` 会额外执行一次真实 transport 级别的最小 prompt 检查
- `--agent` / `--workspace` 只影响 `--smoke`
- 如果不传 `--smoke`，相关检查会显示为 `SKIP`
- `--fix` 会执行 doctor 暴露的两项安全本地修复（运行时目录权限、陈旧 daemon 锁）并重新检查；其余只报告，详见 [doctor-command_zh.md](./doctor-command_zh.md)

## `update`

`xacpx update` 用来检查并安装 xacpx 本体以及已安装频道插件的新版本。

```bash
xacpx update            # 交互式：选择要更新的项
xacpx update --all      # 非交互式更新全部（本体 + 所有插件）
xacpx update <name>     # 更新单个目标（本体，或某个具体插件包）
```

说明：

- 安装了插件时，直接运行 `xacpx update` 会进入交互模式，让你选择要更新哪些目标。
- 在非交互环境下，更新本体或插件需要显式确认：用 `xacpx update --all`，或用 `xacpx update <name>` 指定目标。
- `update` 覆盖本体包和频道插件；如果想直接管理单个插件的版本，见 `xacpx plugin update <name>`（[plugin-development_zh.md](./plugin-development_zh.md)）。
- 更新后运行 `xacpx restart`，让正在运行的 daemon 加载新版本。
- 旧包 `weacpx-compat` 已移除。请直接安装 `@ganglion/xacpx` 和需要的频道插件。

## `auto-update`

`xacpx auto-update` 管理 `config.json` 中 daemon 的闲时自动更新策略（`autoUpdate` 段）。默认关闭，写入后在 daemon 下一轮轮询时热生效、无需重启；同一文件中的其它字段保留不变。

```bash
xacpx auto-update status                          # 已保存策略 + daemon 存活/运行态说明
xacpx auto-update enable                        # 允许闲时更新（仍受运行形态/繁忙/时间窗策略门控）
xacpx auto-update enable --window 03:00+2h      # 仅本地时间 03:00-05:00 允许（可跨午夜）
xacpx auto-update disable                       # 始终可用，包括不支持的运行形态
```

说明：

- `--window` 取 `HH:00+Hh`（开始小时 0-23，长度 1-24 小时）。不带该参数时，已保存的时间窗/静默期保持原样。
- `status` 始终显示已保存配置与 daemon 存活/PID，且只读（不会创建缺失的配置）。daemon 的运行版本、运行形态与阻断原因标为不可用：本地没有 CLI 到 daemon 的通道，绝不从当前 CLI 自身的构建去猜。daemon 查询失败时报告为不确定（indeterminate），不会误报为已停止。
- `enable` 只翻策略开关：dev/不支持的运行形态、繁忙、窗口外或退避中时 daemon 仍不会更新。`disable` 不依赖运行形态支持。
