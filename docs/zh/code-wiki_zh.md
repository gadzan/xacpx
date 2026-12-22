# xacpx Code Wiki

本 Wiki 面向代码阅读与维护：说明系统边界、启动链路、模块职责、关键类型、协议、存储与运行方式。用户视角请先阅读 [README_zh.md](./README_zh.md) 与 `docs/` 下的指南。

## 目录

- 1. 系统概览
- 2. Thread 模型
- 3. Cordis 内核
- 4. 启动与执行
- 5. 模块地图
- 6. RPC 与 Web 工作台
- 7. 频道与远程执行
- 8. 存储、配置与运行时文件
- 9. 构建、测试与调试

---

## 1. 系统概览

`xacpx` 是本地优先的 AI 编程工作台。一个 daemon 提供一套工作台：

- **入口**：内置 Web 工作台（`packages/channel-web`），或可选的频道插件（微信、飞书、元宝、Discord、Relay）。
- **内核**：Cordis 服务图，统一持有 Thread、命令、MCP 工具、插件、设置与运行时引擎。
- **Thread**：所有对话都是 Thread，统一落在一个 SQLite 数据库。Session、Direct、Group、Topic 都是同一组数据行的投影。
- **运行时**：一个进程内 `RuntimeEngine` 为每个逻辑会话创建一个 `RuntimeSession` 对象；每个会话持有一个 ACP agent 子进程，通过 `@agentclientprotocol/sdk` 通信。
- **接口**：59 个 Schema 驱动的核心 RPC，走 HTTP 与 WebSocket，由 Web 工作台和 Relay Hub 消费。

关键入口：

- CLI：[`src/cli.ts`](../src/cli.ts)
- 应用装配：[`buildApp()`](../src/main.ts)
- 前台运行：[`runConsole()`](../src/run-console.ts)
- 内核装配：[`bootXacpxKernel()`](../src/kernel/bootstrap.ts)
- 插件 SDK：[`src/plugin-api.ts`](../src/plugin-api.ts)
- RPC 契约：[`packages/relay-protocol/src/rpc/`](../packages/relay-protocol/src/rpc/)
- Web 工作台：[`packages/web/src/thread/`](../packages/web/src/thread/)

---

## 2. Thread 模型

### 2.1 四种形态，一套结构

`ThreadKind` 为 `session`、`direct`、`group`、`topic`。区别在路由与呈现，不在存储：

- **session**：常规单 Agent 对话，包括 `/thread new session`。
- **direct**：一个用户与一个 Bot/profile。
- **group**：多成员，支持 lead、@mention、圆桌协作。
- **topic**：用于拆分或 fork 对话的子 Thread。

Thread 持有 `workspaceId`、`title`、`archived`、`clearEpoch`、`nextSeq`、`revision`、`switchTarget`、`executionInstanceId`、`executionDriver`。类型定义见 [`src/threads/types.ts`](../src/threads/types.ts)。

### 2.2 Turn → WorkItem → Attempt

- **Turn**：一次被接受的用户请求。状态为 `accepted`、`routing`、`running`、`waiting-human`、`paused`、`completed`、`failed`、`cancelled`、`indeterminate`。
- **WorkItem**：按选中的成员拆分出的执行项，可带依赖与轮次。
- **Attempt**：WorkItem 的一次租约执行。部分唯一索引保证每个 WorkItem 只有一个活跃 Attempt；`generation`、`owner_id`、`lease_expires_at` 负责隔离过期执行者。
- **Event**：追加式时间线（`threadSeq`、kind、actor、payload）。`clearEpoch` 使更早的 seq 失效，但不删除历史。
- **Receipt**：按 scope + source 保证 `requestId` 幂等。

### 2.3 切换与 fork

`threads.switch.set` 为下一轮保存结构化目标（`agent`、可选 `model`、`effort`、`executionInstanceId`）。只改模型或推理强度时保留当前执行机器；显式切回 owner 时写入 owner 实例。`expectedRevision` 拒绝过期写入。

`threads.fork` 按 run 边界复制历史到新 Thread，并记录 `policy.forkedFrom`。上下文交接属于 Turn 边界，不是独立消息类型。

### 2.4 路由

`DefaultRouterPlugin`（[`src/threads/plugin/default-router-plugin.ts`](../src/threads/plugin/default-router-plugin.ts)）选择成员：

- direct/session Thread 选择当前 `switchTarget` 的 agent 或 lead。
- group Thread 依次考虑 `@mention`、圆桌策略（全体成员）、当前 agent、lead。

插件可在 `thread/route` 钩子中返回自己的成员选择（用 `{ prepend: true }` 注册以先于默认 router 执行），或由 in-tree 宿主整体替换 router 组件。模型、effort 与机器仍由 Thread 的切换目标决定。

---

## 3. Cordis 内核

[`src/kernel/`](../src/kernel/) 挂载一个 Cordis 上下文。每个服务与 block 都是一个 fiber；销毁 fiber 会一并销毁其 RPC、监听器、定时器与子资源。

### 3.1 核心服务

| 服务 | 职责 |
|---|---|
| `ctx.db` | SQLite 连接、迁移、事务（`src/threads/db.ts`） |
| `ctx.threads` | Thread/Turn/WorkItem/Attempt 状态机与路由（`src/threads/thread-service.ts`） |
| `ctx.rpc` | 作用域化的 RPC 注册表（`src/kernel/rpc-service.ts`） |
| `ctx.runtimeEngine` | 单实例进程内 ACP 引擎（`src/kernel/runtime-service.ts`） |
| `ctx.plugins` | 插件宿主：列出、启停、替换（`src/kernel/plugin-host.ts`） |
| `ctx.commands` | Slash 命令注册表与内置命令（`src/kernel/commands-plugin.ts`） |
| `ctx.channelBridge` | 频道 I/O 桥（`src/kernel/channel-bridge.ts`） |
| `ctx.mcp` | 进程内 MCP 工具注册表，挂载 `McpPlugin` 时存在（`src/kernel/plugins/mcp-plugin.ts`） |

`ctx.rpc.register()` 把注册绑定到调用方 fiber，插件不需要手写清理列表。

### 3.2 内置 block

`src/kernel/plugins/` 包含 desktop、files、MCP、remote、runtime、scheduler、settings、terminal、workspaces 等 block。每个 block 提供 RPC 和/或 port，由 `installBuiltinBlocks()` 接入启动流程。

`src/kernel/ports/` 把外部接口适配为内核服务：

- `rpc-gateway`：HTTP/WS 请求分发。
- `workspace`/`workspace-fs`：工作区注册与文件访问。
- `terminal`/`terminal-service`：PTY 会话与回放。
- `desktop`：RFB/VNC 流。
- `remote`：Relay 连接与远程 Agent 发现。
- `settings`：配置支撑的设置存储。

### 3.3 内核事件

| 事件 | 契约 |
|---|---|
| `thread/turn.before` | 在路由前观察或标注已接受的 Turn |
| `thread/route` | 选择成员（`memberIds` 或 `agent`）；`ctx.bail` 在第一个非 `undefined` 决策处停止（用 `{ prepend: true }` 注册以先于 `DefaultRouterPlugin`） |
| `thread/after-turn` | 观察终态与可选文本 |
| `channel/register` | 频道型插件的过渡桥 |

### 3.4 第三方 block

`BootXacpxKernelOptions.plugins` 接收 `KernelPluginDefinition`。`ctx.plugins.register()` 让它们在 `plugins.list` 中可见，Web `PluginsPanel` 可在运行时启停与配置。插件注册自己的 RPC 命名空间（`plugin.<id>.<method>`）、命令、MCP 工具与事件钩子。见 [插件开发](./plugin-development_zh.md)。

---

## 4. 启动与执行

### 4.1 Daemon 启动

1. `src/cli.ts` 解析运行时路径，启动或连接 daemon。
2. `runConsole()` 调用 `buildApp()`：加载配置、构造运行时引擎、调用 `bootXacpxKernel()`，并把 RPC gateway 接到每个频道。
3. 内核就绪后，`runConsole()` 获取运行时消费者锁并回收孤儿进程。
4. 频道插件带着 `rpcGateway` 启动；内核向已连接客户端发布 `runtime.status`。
5. 关闭时销毁内核，按依赖顺序停止引擎、频道、Web 服务与 SQLite。

### 4.2 一轮对话

```text
RPC turns.send
   │
   ▼
ThreadService.acceptTurn ──► Turn(status=accepted)
   │
   ▼
thread/turn.before ──► thread/route ──► WorkItems
   │
   ▼
TurnScheduler 领取租约 Attempt
   │
   ▼
RuntimeSession（进程内）──► ACP agent 子进程
   │
   ▼
events + 状态迁移 ──► WS /ws/rpc ──► 工作台时间线
```

不存在 bridge 子进程，也不存在 per-session worker 进程。`RuntimeEngine` 持有池，`RuntimeSessionPool` 持有纯进程内会话对象，只有 ACP agent 是子进程。去掉这层 supervisor 后，插件可以直接替换路由或执行策略，而不必跨越进程协议。

### 4.3 队列与恢复

- 持久队列日志位于 `~/.xacpx/runtime/runtime-queue/`。
- `TurnScheduler` 领取租约并排空物理队列；`RuntimeEngine` 持有面向 agent 的队列。
- 至少一次语义：崩溃保留队首；attempt generation 与 request receipt 负责重放隔离。
- 见 [运行时队列](./runtime-queue_zh.md) 与 [Thread 运行时](./conversation-runtime_zh.md)。

---

## 5. 模块地图

| 路径 | 职责 | 入口 |
|---|---|---|
| `src/kernel/` | Cordis 上下文、服务、block、port、插件宿主 | `bootstrap.ts`、`context.ts`、`plugin-host.ts` |
| `src/threads/` | Thread/Turn 状态机、SQLite schema、router、scheduler、RPC handler | `thread-service.ts`、`schema.ts`、`plugin/rpc-handlers.ts` |
| `src/bridge/engine/` | 进程内运行时引擎、会话池、队列、权限与 MCP | `runtime-engine.ts`、`runtime/runtime-session-pool.ts` |
| `src/acp/` | 原生 ACP 客户端、进程启动、会话存储、模型探测 | `native-acp-runtime.ts`、`acp-client.ts` |
| `src/channels/` | 通用频道 seam、注册表、出站配额、CLI provider | `types.ts`、`channel-registry.ts` |
| `src/channels/kit/` | 平台无关的共享频道助手（去重、中止、媒体、elicitation、locale） | `dedup.ts`、`media.ts`、`elicitation.ts` |
| `src/remote-agent/` | 远程执行宿主、隧道协议、工作区投影 | `remote-execution-host.ts`、`tunnel-protocol.ts` |
| `src/adapters/` | 托管 ACP adapter 解析、安装、版本探测 | `agent-registry.ts`、`adapter-gc.ts` |
| `src/daemon/` | Daemon 控制器、运行时文件、消费者锁、平台恢复 | `daemon-controller.ts`、`runtime-consumer-lock.ts` |
| `src/config/` | 配置 schema、加载、归一化、配置存储 | `load-config.ts`、`config-store.ts` |
| `src/plugins/` | npm 插件发现与加载/安装生命周期 | `plugin-manager.ts` |
| `packages/relay-protocol/` | RPC schema、DTO、注册表、客户端、实时事件 | `src/rpc/`、`src/index.ts` |
| `packages/web/` | Vue 工作台：壳、侧栏、面板、时间线、终端、桌面、插件 | `src/thread/`、`src/views/WorkbenchView.vue` |
| `packages/relay/` | Relay Hub：认证、在线状态、配对、RPC 分发、隧道流 | `src/server.ts`、`src/http/app.ts` |
| `packages/channel-*` | 具体消息频道 | 各包 `src/index.ts` |

---

## 6. RPC 与 Web 工作台

### 6.1 契约

[`packages/relay-protocol/src/rpc/definitions.ts`](../packages/relay-protocol/src/rpc/definitions.ts) 用 `s` Schema 组合器与 `defineRpc` 定义 59 个核心 RPC。`CORE_RPC_NAMES` 是权威清单。类别：

`threads.*` · `turns.*` · `interactions.*` · `runtime.*` · `remote.*` · `workspaces.*` · `participants.*` · `policies.*` · `files.*` · `terminal.*` · `desktop.*` · `team.*` · `plugins.*` · `settings.*`

所有响应为 `{ ok: true, data }` 或 `{ ok: false, error, code }`。旧的 158 条 control 信封已移除。插件 RPC 使用 `plugin.<id>.<method>`。

实时事件：`thread.event`、`interaction.updated`、`runtime.status`、`terminal.output`、`plugin.changed`。团队派发回执变化通过 `thread.event` 生命周期事件发送，其 `payload.action` 为 `team.dispatch.updated`。团队服务还负责角色模板/预设（`team.templates.*`）、成员角色快照、受预算约束的 `thread/turn.before` 角色提示注入与只读角色权限门禁。

### 6.2 传输

- 本地 Web：`POST /api/rpc`、`WS /ws/rpc`，以及 `packages/channel-web/src/app.ts` 中的认证/配置/实例路由。
- Relay Hub：`POST /api/rpc`、`POST /api/instances/:id/rpc`、`WS /ws/rpc`；账号级分发在 `packages/relay/src/gateway/rpc-web-gateway.ts`。
- 远程执行使用 `packages/relay/src/gateway/protocol.ts` 与 `packages/channel-relay/src/tunnel.ts` 定义的隧道帧；身份由 socket 推导并在 Hub 校验。

### 6.3 Web 工作台

`packages/web/src/thread/` 是唯一生产界面：

- `WorkbenchShell.vue`：布局、路由、面板、对话框、主题/语言。
- `store.ts`：按 Thread 嵌套的 shallow-reactive pane/timeline 状态与 RPC 变更。
- `transport.ts`：唯一 RPC socket、认证、重连/resync、实时事件过滤。
- `ThreadSidebar.vue` / `ThreadPane.vue` / `ThreadTimeline.vue` / `ThreadComposer.vue`：导航与对话。
- `ThreadTerminal.vue` / `ThreadDesktop.vue`：终端与 RFB 流。
- `ThreadSwitchControl.vue`：机器/Agent/模型/推理强度热切换。
- `PluginsPanel.vue` / `plugin-config.ts`：插件启停与配置表单。

路由把 `/` 指向 `WorkbenchView.vue`；`/login`、`/invite/:code`、`/settings` 独立保留。

---

## 7. 频道与远程执行

### 7.1 频道插件

频道包导出 `XacpxPlugin` 元数据与 `ChannelPluginDefinition`。内核 `ChannelBridge` 把 `(channelId, accountId, chatKey)` 绑定到 Thread，将入站文本交给命令与 `turns.send`，并投递出站文本/交互信封。频道包保留自己的协议渲染与限制；`src/channels/kit/` 只放真正共享、平台无关的规则。

### 7.2 Relay Hub 与远程 Agent

- Owner 机器运行 daemon，持有工作区与文件。
- 远程机器启用 `remoteExecution` 并声明允许的 Agent。
- Relay Hub 负责账号认证、实例在线状态、RPC 与终端/桌面流转发，不持有 Thread。
- `EffectiveExecutionTarget.executionInstanceId` 必填；驱动解析绑定 `(executionInstanceId, agent)`，未确认的远程驱动会被清空，绝不回退到 owner。

见 [Relay 模块](./relay-module_zh.md)、[Relay Web](./relay-web-module_zh.md) 与 [Relay 部署](./relay-deployment.md)。

---

## 8. 存储、配置与运行时文件

| 路径 | 内容 |
|---|---|
| `~/.xacpx/config.json` | 配置：transport 策略、agents、workspaces、channels、远程执行 |
| `~/.xacpx/xacpx.sqlite` | Threads、Turns、WorkItems、Attempts、events、receipts、workspaces、profiles、members、频道绑定 |
| `~/.xacpx/acp-sessions/` | 原生 ACP 对话历史，每个 session key 一个 JSON 记录 |
| `~/.xacpx/runtime/runtime-queue/` | 持久队列日志 |
| `~/.xacpx/runtime/app.log` | 统一应用日志 |
| `~/.xacpx/runtime/perf.log` | 性能日志 |
| `~/.xacpx/adapters/` | 预装的托管 ACP adapter 版本 |

SQLite schema 由 [`src/threads/schema.ts`](../src/threads/schema.ts) 创建，由 [`src/threads/db.ts`](../src/threads/db.ts) 打开。没有需要迁移的应用状态 JSON；`state.json` 只存在于 daemon 锁元数据与旧 adapter 工具中。

`transport.type` 保留为兼容键，值为 `"acpx-bridge"`。`transport.command`、`transport.engine`、`transport.queueOwnerTtlSeconds` 已退役。

---

## 9. 构建、测试与调试

```bash
bun install
bun run build          # dist/cli.js、dist/plugin-api.js、guards
bunx tsc --noEmit
npm test               # typecheck + tests/unit
npm run test:web       # packages/web 单元测试
bun run --cwd packages/web test:e2e   # Playwright
```

- `bun run dev` 前台运行 daemon，Web 工作台在 `http://127.0.0.1:7138`。
- `node ./scripts/verify-stack.mjs up --router-ready` 用临时 home 启动隔离的 daemon + Relay Hub + dashboard。
- `xacpx doctor` 报告配置、运行时路径、daemon 元数据、插件、SQLite 与可选 Agent smoke。
- 日志：`~/.xacpx/runtime/app.log`；性能：`~/.xacpx/runtime/perf.log`。
- 文档门禁：`npm run docs:check`、`npm run docs:reconcile`、`node ./scripts/check-doc-i18n.mjs --strict`。

常见调试入口：

| 现象 | 起点 |
|---|---|
| Turn 卡在运行前 | `ThreadService.acceptTurn`、`thread/route`、`TurnScheduler` |
| Agent 一直不启动 | `RuntimeSessionPool.acquire`、`RuntimeSession.start`、adapter 解析 |
| RPC 404 / unknown method | `CORE_RPC_NAMES`、`RpcService` 注册、频道 gateway 路由 |
| 时间线丢事件 | `events` 表、`clearEpoch`、transport resync |
| 插件启用后无效果 | `PluginHostService.set`、fiber 错误、插件 RPC manifest |
| 远程机器不可选 | Relay 在线状态、`remote.instances.list`、`executionInstanceId` |
