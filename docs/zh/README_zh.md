<p align="center">
  <img src="../../xacpx_banner.png" alt="xacpx —— 本地优先的多 Agent、多机器 AI 编程工作台" width="100%" />
</p>

<h1 align="center">xacpx</h1>

<p align="center">
  <strong>本地优先的多 Agent、多机器 AI 编程工作台</strong><br />
  开源、原生 ACP，代码始终由你掌控。
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@ganglion/xacpx"><img src="https://img.shields.io/npm/v/@ganglion/xacpx?style=flat-square" alt="npm" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/node/v/@ganglion/xacpx?style=flat-square" alt="Node.js" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/npm/l/@ganglion/xacpx?style=flat-square" alt="License" /></a>
  <a href="https://github.com/gadzan/xacpx/stargazers"><img src="https://img.shields.io/github/stars/gadzan/xacpx?style=flat-square" alt="GitHub stars" /></a>
</p>

<p align="center">
  <a href="../../README.md"><strong>English</strong></a> · 中文
</p>

---

## 一个工作台，所有 Agent，任意机器

xacpx 是一个开源的 AI 编程工作台，为同时运行多个 Agent、多个项目、多台机器的人而设计。

它通过**原生 ACP 引擎**直接驱动 **Claude Code、Codex、OMP、Gemini、OpenCode 以及其他 ACP Agent**，不依赖外部 `acpx` CLI 或传输层。打开本地 Web 工作台，分屏并行工作，在不同机器之间切换，而不丢失对话上下文。

## 九大核心能力

| | |
|---|---|
| **Multi-Agent Workbench（多 Agent 工作台）** | 多 Thread 分屏、Direct Thread、Agent 群组路由与圆桌协作、Trace 执行追踪、Git Worktree 隔离、内置终端与桌面视图。 |
| **Multi-Machine Remote Agent（跨机协同）** | 代码与文件留在本机 A，Agent 进程与模型额度运行在远端 B，通过 Relay Hub 加密直连。 |
| **Seamless In-Thread Switching（Thread 内无缝热切）** | 在同一对话中随时切换模型、Agent 或执行机器。xacpx 始终只保留一个 Thread，在下一轮移动执行目标。 |
| **One Thread Runtime（统一 Thread 运行时）** | Session、Direct、Group、Topic 与每一轮 Turn、重试、回执都落在同一个 SQLite Thread 模型与一套类型化 RPC 上。 |
| **Native ACP + Plugin Kernel（原生 ACP + 插件内核）** | 一个进程内原生 ACP 引擎、一个 Cordis 4 插件内核，以及可选频道插件。微信、飞书、Discord、元宝完全平权，按需安装。 |
| **Composable Bot & Thread Blocks（Bot 能力乐高化）** | router、persona bot、memory、group、topic 五个官方 Bot 乐高插件默认启用。可用 `plugins.set` 随时启停、用更高优先级插件替换，或让 Agent 现场重写行为。 |
| **Per-Plugin Storage Space（插件独立持久化空间）** | 每个插件都有隔离的 `ctx.storage` 根目录，包含 SQLite、KV 与原子文件。停用/重载自动关句柄，数据默认保留，CLI 可检查或显式清除。 |
| **Open Web Platform（彻底可拆建的 Open Web 平台）** | 轻轨用 `ui.replaceApp()` 接管页面，重轨用 Custom Web Shell 替换整站。本地 CLI、Agent MCP、Relay 账号隔离、浏览器 SDK/Web Components、Schema 自省与零锁死救砖全部内置。 |
| **Plugin Center + Agent-built UI（插件中心与对话造插件）** | 一键安装官方或任意 npm 插件；也可以让 Agent 现场生成并热装一个私有插件，在运行中的工作台里长出顶栏控件或抽屉。`?safe=1`、`/__rescue` 与离线 `xacpx plugin` CLI 保证白屏也能救回。 |

## 乐高工作台：Bot、存储与 Web

**不 fork 运行时，也能组合 Bot 行为。** `plugin-router`、`plugin-persona-bot`、`plugin-memory`、`plugin-group`、`plugin-topic` 都是普通 Plugin Host 条目，默认启用。内核提供 `ctx.threads.routing`、`ctx.threads.creation`、`ctx.threads.memory`；Web 宿主提供 `ui.registerThreadKind()` 与 `KindRegistry`，插件禁用后自动降级为仍可聊天的通用 Thread。这次拆分保留原有九张核心 Thread 表与 44 个 Schema 类型化 RPC，并通过 lease、attempt generation 与 receipt 约束崩溃恢复；已有 Thread 行保留身份与序列历史，不会被重编号或丢弃。详见[插件开发](./plugin-development_zh.md)。

**每个插件都有专属持久化空间。** `ctx.storage` 位于 `<stateDir>/plugin-data/<pluginId>/`，提供 WAL + Node/Bun 双运行时的 `openSqlite()`、`kv`、受限路径与原子 JSON 读写。停用或重载会关闭全部句柄（Windows 也不会锁文件）；卸载默认保留数据，只有显式 `--purge-data` 才删除。

**替换整个前端，而不只是面板。** 插件生命周期内用 `ui.replaceApp()` 接管页面；需要完整站点时用 Custom Web Shell，在本地或 Relay 上按账号隔离。`/sdk/xacpx-client.js`、`/sdk/xacpx-elements.js`（`<xacpx-markdown>`、`<xacpx-terminal>`、`<xacpx-desktop>`）与 `/api/rpc/schema` 都是平台 API；`/?safe=1`、`/__rescue` 和 6 秒启动守卫会自动回到内置工作台。详见[自定义 Web Shell](./custom-web-shell.md)。

## 快速开始 —— 本地 Web 工作台

**前置条件：** Node.js 22.13+ 或 Bun，以及已完成登录的 Agent CLI，例如 Claude Code、Codex、OMP、Gemini 或 OpenCode。

```bash
npm i -g @ganglion/xacpx
xacpx start
```

打开 **http://127.0.0.1:7138**，即可开始工作。需要前台调试时用 `xacpx run`；`start` / `run` / `status` 都会打印实际生效的 Web 地址。

`@ganglion/xacpx` 已内置随包分发 `@ganglion/xacpx-channel-web`，因此全新安装的 `channels: []` 配置会自动启用本地 Web 工作台，不需要 Relay Hub、聊天账号、手机或额外插件命令。

### 第一步做什么

1. 注册项目 workspace，或选择现有目录。
2. 使用你喜欢的 Agent 创建 Thread。
3. 分屏并行运行另一个 Agent 或项目。
4. 任务变化时，在同一个 Thread 里切换模型、Agent 或执行机器。

## 跨机协同

把 Agent 放在拥有凭据和算力的机器上，把仓库留在你面前的这台电脑。

```bash
# 在 Relay Hub 主机上
npm install -g @ganglion/xacpx-relay
xacpx-relay add token
xacpx-relay start

# 在每一台需要连接的机器上
xacpx plugin add @ganglion/xacpx-channel-relay
xacpx channel add relay --url wss://relay.example.com --token <access-token> --name my-box
xacpx restart
```

代码和文件始终留在本机；远端机器提供 Agent 进程和模型额度。Relay Hub 负责建立加密连接，但不持有你的会话。

任何需要替另一台机器执行任务的机器，都要在 `~/.xacpx/config.json` 中启用 `remoteExecution`，并允许可运行的 agent：

```json
{ "remoteExecution": { "enabled": true, "allowedAgents": ["codex", "claude"] } }
```

配对、邀请、TLS 与部署细节见 [Relay Hub 指南](https://gadzan.github.io/xacpx/zh/guide/relay-self-hosting)。

## 可选消息通道

通道是插件，不是产品本身。安装同一个工作台，只添加你需要的消息入口。

| 通道 | 插件包 | 首次配置 |
|---|---|---|
| 微信 | `@ganglion/xacpx-channel-weixin` | `xacpx plugin add @ganglion/xacpx-channel-weixin` → `xacpx channel add weixin` → `xacpx channel login weixin` |
| 飞书 | `@ganglion/xacpx-channel-feishu` | `xacpx plugin add @ganglion/xacpx-channel-feishu` → `xacpx channel add feishu` |
| Discord | `@ganglion/xacpx-channel-discord` | `xacpx plugin add @ganglion/xacpx-channel-discord` → `xacpx channel add discord` |
| 元宝 | `@ganglion/xacpx-channel-yuanbao` | `xacpx plugin add @ganglion/xacpx-channel-yuanbao` → `xacpx channel add yuanbao` |

添加频道后重启：

```bash
xacpx restart
```

用 `xacpx channel logout weixin` 清除已保存的微信登录；用 `xacpx channel rm weixin` 删除频道及其凭据。

随后在频道里使用相同的 Thread 命令：

```text
/thread new session my-project
/help
```

完整凭据、访问策略与排错见[消息频道管理](./channel-management_zh.md)；开发自己的频道见[插件开发](./plugin-development_zh.md)。

> 旧包 `weacpx-compat` 已移除。微信现在是独立插件，顶层 `xacpx login` / `xacpx logout` 命令已不再作为产品接口。

## 为真实 Agent 工作而设计

- **原生 ACP 引擎** —— 一个进程内 `RuntimeEngine` 直接驱动 `@agentclientprotocol/sdk`，支持流式输出、工具事件、权限、模型/effort 控制与原生会话挂载。
- **Thread 优先** —— Session、Direct、Group、Topic 是同一套 SQLite Thread 模型；Turn、WorkItem、Attempt、事件与回执让重试与追踪持久可靠。
- **为远程而设计** —— 明确的执行机器身份、加密 Relay 路由、跨机器上下文交接。
- **本地优先** —— 仓库、配置、会话历史与运行时都由你掌控。
- **插件内核** —— Cordis 服务与 block 暴露 `plugin.<id>.<method>` RPC、Slash 命令、MCP 工具与路由钩子，并可在 Web 工作台里启停和配置。

## 常用 CLI

| 命令 | 用途 |
|---|---|
| `xacpx start` / `stop` / `restart` / `status` | 管理后台工作台 |
| `xacpx channel add web --port 8080` | 持久化显式 Web 频道配置；显式配置始终优先于自动默认值 |
| `xacpx plugin add <package>` | 安装可选通道或集成 |
| `xacpx plugin data <id>` | 检查插件私有存储目录 |
| `xacpx web use <dir\|builtin>` / `scaffold <name>` / `reset` | 激活、创建或恢复 Custom Web Shell |
| `xacpx channel login weixin` | 配对微信通道 |
| `xacpx channel logout weixin` | 清除已保存的微信登录 |
| `xacpx workspace add` / `agent add <name>` | 注册项目或 Agent |
| `xacpx adapter list` / `update <name>` | 管理原生 ACP adapter 版本 |
| `xacpx doctor` | 诊断本地运行时 |

完整参考：[CLI](./cli-reference_zh.md) · [配置](./config-reference_zh.md) · [聊天命令](./commands_zh.md)

## 架构一瞥

```text
Web 工作台 · 可选频道插件 · Relay Hub
                 │
                 ▼  44 个 Schema 类型化 RPC
        Cordis 插件内核
   Threads · 命令 · MCP · 插件
                 │
                 ▼
   RuntimeEngine → RuntimeSession → ACP agent
       Claude · Codex · OMP · Gemini · OpenCode
                 │
                 ▼
   本机或通过 Relay 连接的远端 Agent
```

完整系统地图见[代码地图](./code-wiki_zh.md)。

## 从源码运行

```bash
bun install
bun run dev
```

开发、验证与贡献细节见[开发指南](./developments_zh.md)。

## 文档

- [快速开始](https://gadzan.github.io/xacpx/zh/guide/getting-started)
- [插件开发](https://gadzan.github.io/xacpx/zh/plugins/development)
- [自定义 Web Shell](https://gadzan.github.io/xacpx/zh/plugins/custom-web-shell)
- [CLI 参考](https://gadzan.github.io/xacpx/zh/reference/cli)
- [配置参考](https://gadzan.github.io/xacpx/zh/reference/configuration)
- [Relay Hub](https://gadzan.github.io/xacpx/zh/guide/relay-self-hosting)
- [微信插件](https://gadzan.github.io/xacpx/zh/plugins/weixin)
- [代码地图](./code-wiki_zh.md)
- [常见问题](./faq_zh.md)

---

基于 [MIT License](../../LICENSE) 发布。
