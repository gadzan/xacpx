# 快速开始

xacpx 是一个本地优先的多 Agent、多机器 AI 编程工作台。本指南先在一分钟内启动本地 Web 工作台，再说明如何添加远端机器和可选消息通道。

## 前置条件

- Node.js 22.13+ 或 Bun
- 已完成登录的 Agent CLI：Claude Code、Codex、OMP、Gemini、OpenCode 或其他受支持的 ACP Agent

xacpx 通过原生 ACP 引擎驱动 Agent，不需要安装外部 `acpx` 二进制。

## 1. 安装 xacpx

```bash
npm install -g @ganglion/xacpx --registry=https://registry.npmjs.org
```

也支持 Bun：

```bash
bun add -g @ganglion/xacpx
```

## 2. 启动工作台

```bash
xacpx start
xacpx status
```

打开 **http://127.0.0.1:7138**，注册 workspace 或选择项目目录，选择 Agent 并创建第一个 Thread。前台运行用 `xacpx run`；`start` / `run` / `status` 都会打印实际生效的 Web 地址。

`@ganglion/xacpx` 已内置随包分发 `@ganglion/xacpx-channel-web`。当 `channels` 为空时，xacpx 会为当前进程在内存中自动启用本地 Web 工作台，不写入 `config.json`。不需要 Relay Hub、消息账号、手机或额外插件命令。

### 自定义或关闭默认 Web 工作台

临时更换端口：

```bash
XACPX_DEFAULT_WEB_PORT=8080 xacpx start
```

或通过 `xacpx channel add web` 持久化显式 `web` 频道：

```bash
xacpx channel add web --port 8080
xacpx channel add web --host 192.168.1.20 --token <secret>
```

请填写浏览器实际可访问的地址，不要使用 `0.0.0.0`；绑定非回环地址时必须设置 token。显式 `web` 配置始终优先于自动默认值；显式频道默认启用本地终端，除非传入 `--no-terminal`。

临时关闭自动 Web 工作台：

```bash
XACPX_NO_DEFAULT_WEB=1 xacpx start
```

或在 `~/.xacpx/config.json` 中持久化一个禁用频道：

```json
{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }
```

## 三层可拆卸能力

### Bot 与 Thread 能力乐高化

`plugin-router`、`plugin-persona-bot`、`plugin-memory`、`plugin-group`、`plugin-topic` 五个官方插件默认启用。它们是普通 Plugin Host 条目，不是硬编码分支。可用 `plugins.set` 启停、用更高优先级插件替换路由，或让 Agent 现场重写行为。内核继续使用原有九张核心 Thread 表与 44 个 Schema 类型化 RPC；lease、attempt generation 与 receipt 共同约束崩溃恢复。前端 `ui.registerThreadKind()` 可覆盖某类 Thread 的表现或隐藏创建入口，插件禁用后自动降级为仍可聊天的通用 Thread。[插件开发 →](/zh/plugins/development)

### 每个插件都有独立持久化空间

`ctx.storage` 自动注入每个插件，根目录为 `<stateDir>/plugin-data/<pluginId>/`。它提供 WAL + Node/Bun 双运行时的 `openSqlite()`、轻量 `kv`、受限路径与原子 JSON 读写。停用、重载、替换或卸载插件都会关闭全部数据库句柄（Windows 也不会锁文件）；持久数据默认保留，除非显式删除。用 `xacpx plugin data <id>` 检查，或用 `xacpx plugin remove <id> --purge --purge-data` 同时删除源码与运行时数据。[存储 API →](/zh/plugins/development#插件存储-隔离的-sqlite、kv-与文件)

### 整站替换 Web 界面

插件生命周期内用 `ui.replaceApp()` 接管页面；需要完整站点时，可在本地通过 `xacpx web`、让 Agent 通过授权 MCP 工具，或在 Relay Hub 上按账号使用 Custom Web Shell。每个 shell 都有 `/sdk/xacpx-client.js`、`/sdk/xacpx-elements.js`（`<xacpx-markdown>`、`<xacpx-terminal>`、`<xacpx-desktop>`）与 `/api/rpc/schema` 自省。如果 shell 启动失败，`/?safe=1`、`/__rescue` 与 6 秒启动守卫会自动回到内置工作台。[自定义 Web Shell →](/zh/plugins/custom-web-shell)

## 接下来可以做什么

- **分屏 Thread**：并行运行多个 Agent 或项目。
- **创建 Direct Thread**：为单个 Agent 建立持久 Thread。
- **创建 Agent 群组**：进行路由或圆桌协作。
- **查看 Trace**：理解工具调用、交接与执行历史。
- **把 Git worktree 注册为 workspace**：隔离并行改动。
- **打开终端或桌面视图**：无需离开工作台。

## Thread 内无缝热切

在 Thread 中打开切换控件，即可更换模型、Agent 或执行机器。Thread 保留历史；xacpx 只移动下一轮的执行目标。

常见切换：

- Claude Code → Codex：尝试不同的推理风格
- OMP → Gemini：使用不同的模型或额度
- 本机 A → 远端 B：把重任务交给另一台机器

仓库可以始终留在本机 A，由远端 B 运行 Agent。

## 使用 Relay Hub 跨机协同

安装并启动 Hub：

```bash
npm install -g @ganglion/xacpx-relay
xacpx-relay add token
xacpx-relay start
```

连接每台机器：

```bash
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url wss://relay.example.com --token <access-token> --name my-box
xacpx restart
```

令牌、邀请、TLS 与运维细节见[自托管 Relay Hub](/zh/guide/relay-self-hosting)。

任何需要替另一台机器执行会话的机器，都要启用远程执行并允许可运行的 agent：

```json
{
  "remoteExecution": {
    "enabled": true,
    "allowedAgents": ["codex", "claude"]
  }
}
```

写入该机器的 `~/.xacpx/config.json`，然后运行 `xacpx restart`。详见[远程执行托管](/zh/reference/configuration#远程执行托管)。

## 可选消息通道

Web 工作台是默认入口。消息通道是完全平权的可选插件：

| 通道 | 安装 | 配置 |
|---|---|---|
| 微信 | `xacpx plugin add @ganglion/xacpx-channel-weixin` | `xacpx channel add weixin`，然后 `xacpx channel login weixin` |
| 飞书 | `xacpx plugin add @ganglion/xacpx-channel-feishu` | `xacpx channel add feishu` |
| Discord | `xacpx plugin add @ganglion/xacpx-channel-discord` | `xacpx channel add discord` |
| 元宝 | `xacpx plugin add @ganglion/xacpx-channel-yuanbao` | `xacpx channel add yuanbao` |

配置后重启：

```bash
xacpx restart
```

需要在不删除频道的情况下清除已保存的微信登录时，运行 `xacpx channel logout weixin`。

在已连接的频道中创建 Thread：

```text
/thread new session my-project
/help
```

旧包 `weacpx-compat` 已不再使用。微信是独立插件，顶层 `xacpx login` / `xacpx logout` 已不属于当前命令接口。

## 排错

```bash
xacpx status
xacpx doctor --verbose
xacpx doctor --smoke --agent codex --workspace backend
```

- Agent 无法启动：确认 Agent CLI 能在同一目录独立运行并已完成登录。
- Adapter 下载失败：检查 `xacpx adapter registry` 与 `xacpx adapter check`。
- Web UI 打不开：用 `xacpx channel show web` 确认 `web` 已启用，并检查 `~/.xacpx/runtime/app.log`。

更多帮助：[CLI 参考](/zh/reference/cli) · [配置参考](/zh/reference/configuration) · [常见问题](https://github.com/gadzan/xacpx/blob/main/docs/zh/faq_zh.md)
