# xacpx Code Wiki

本 Wiki 面向代码阅读/维护：给出系统边界、启动链路、模块职责、关键类型与关键函数、依赖关系与运行方式。用户视角文档请优先参考 [README.md](./README_zh.md) 与 `docs/` 现有说明。

## 目录

- 1. 系统概览
- 2. 核心概念与数据模型
- 3. 高层架构与依赖方向
- 4. 启动方式与运行模式
- 5. 主要模块详解
- 6. 关键协议与边界（Bridge / Orchestration IPC / Channel）
- 7. 配置、状态与运行时文件
- 8. 构建、测试与本地调试

---

## 1. 系统概览

`xacpx` 的本质是一个“消息渠道 ↔ 命令路由 ↔ ACP agent 驱动”的桥接系统：

- Inbound：从微信/飞书/CLI 等渠道接入消息（chatKey 标识对话）。
- Router：解析 slash command（`/ss`、`/use`、`/cancel`…）与普通文本；命令会落到 handler；普通文本会变成 prompt。
- Sessions：维护“逻辑会话”（alias/agent/workspace/上下文/回复模式）到“transport session”（runtime 驱动的命名会话）的映射。
- Transport：`ensureSession/prompt/cancel/setMode` 只有一种实现——`BridgeTransport` 通过 NDJSON 与 bridge 子进程通信，由子进程承载原生 ACP `RuntimeEngine`。不存在第二条执行 lane。
- Orchestration（可选）：在一个 coordinator 会话下，管理多个 worker session 的任务委派、进度汇报、人类确认、分组汇总等。
- Agent Messaging（可选）：在已授权的托管会话之间，一条独立的单向 `agent_list` / `agent_send` 通路，用于对等更新。本地投递队列优先；它不创建任务，也不等待对端模型输出。
- Daemon：后台守护运行（start/status/stop），维护 pid/status/log 等元数据，并承载 orchestration IPC server。
- MCP（可选）：把 orchestration 能力以 MCP stdio server 的形式暴露给外部 host（Codex/Claude Code 等），外部 host 以工具调用方式发起 delegate/group 操作。

仓库关键入口：

- CLI 入口：[src/cli.ts](../../src/cli.ts)
- 应用装配入口：[buildApp()](../../src/main.ts)
- 前台运行入口：[main()](../../src/main.ts)
- 主循环编排：[runConsole()](../../src/run-console.ts)
- 命令路由中心：[CommandRouter](../../src/commands/command-router.ts)
- 会话模型：[SessionService](../../src/sessions/session-service.ts)
- transport 边界：[SessionTransport](../../src/transport/types.ts)

---

## 2. 核心概念与数据模型

### 2.1 chatKey（对话身份）

- `chatKey` 是“消息对话”的稳定标识，贯穿 channels / sessions / orchestration / quota。
- `MessageChannelRegistry` 通过 `chatKey -> channelId` 路由 outbound：[getByChatKey()](../../src/channels/channel-registry.ts)

### 2.2 两类 Session：Logical vs Transport

- Logical session（xacpx 内部）：`alias/agent/workspace` + 持久化状态（replyMode/modeId/上下文等），由 `SessionService` 管理并存入 `state.json`。
  - 典型 API：
    - `createSession()/attachSession()`：[session-service.ts](../../src/sessions/session-service.ts)
    - `useSession()/getCurrentSession()/listSessions()`：[session-service.ts](../../src/sessions/session-service.ts)
- Transport session（runtime 驱动的命名会话）：`transportSession` 字符串；`xacpx` 使用它作为底层会话名，真正的执行发生在 transport 背后。
  - `ResolvedSession` 是“路由到 transport”的完整上下文（含 cwd/agentCommand/transportSession…）：[transport/types.ts](../../src/transport/types.ts)

### 2.3 ReplyMode / ModeId

- `replyMode`（xacpx 回复策略，stream/final/verbose）存于逻辑会话：[ResolvedSession.replyMode](../../src/transport/types.ts)
- `modeId`（底层 agent 模式，如 codex plan/…）存于逻辑会话：[ResolvedSession.modeId](../../src/transport/types.ts)

### 2.4 Orchestration：Coordinator / Worker / Task / Group

- coordinatorSession：主控会话（通常等于当前 transportSession，或来自外部 MCP identity）
- workerSession：被委派的执行会话（transport session 名）
- task：一次委派单元（状态：pending/needs_confirmation/running/completed/failed/cancelled…）
- group：任务组，聚合多个 task，支持 fan-out/fan-in

装配点位于 `buildApp()`：把 worker dispatch / cancel / wake 等能力注入 `OrchestrationService`：[main.ts](../../src/main.ts)

---

## 3. 高层架构与依赖方向

### 3.1 分层与依赖方向（“只能往下依赖”）

- Channels（built-in weixin + plugin-backed feishu/yuanbao examples）
  - 依赖：`ConsoleAgent`（用于把 inbound 交给 router）、`AppLogger`、`QuotaManager`
- ConsoleAgent（协议适配：消息 -> router）
  - 依赖：`CommandRouter`
- CommandRouter（解析命令、调用 handler、封装 transport 调用与诊断）
  - 依赖：`SessionService`、`SessionTransport`、`ConfigStore`、`AppConfig`、`OrchestrationService`（可选）、`QuotaManager`（可选）
- SessionService（逻辑会话 + state 持久化）
  - 依赖：`AppConfig`、`StateStore`
- Transport（`BridgeTransport`）
  - 只依赖 bridge 子进程协议——不依赖外部 CLI
- Bridge（子进程，`src/bridge/bridge-main.ts`）
  - 依赖：`RuntimeEngine` 与 `src/acp/` 中的原生 ACP 基座；通过 stdout 发 event（progress/segment）
- Daemon（后台进程控制）
  - 依赖：runtime 文件（pid/status/log）与进程管理（spawn/terminate）
- Orchestration（可选）
  - 依赖：StateStore；通过 transport 驱动 worker session；通过 channels 回推进度/结果通知
- Agent Messaging（可选）
  - 依赖：以 state 为后端的 endpoint registry 与 `SessionTransport.injectMessage`；与 orchestration 共用 IPC，但不复用 `OrchestrationService` 的任务语义
- MCP（可选）
  - 依赖：`@modelcontextprotocol/sdk`；通过 orchestration IPC 调用 daemon 内服务

### 3.2 主链路数据流（从微信到 agent）

1. Channel 收到消息（chatKey + text + 可选 media）
2. `ConsoleAgent.chat()` 调用 `router.handle(chatKey, input, reply, replyContextToken, accountId, media)`
3. `CommandRouter.handle()`：
   - `/` 开头：`parseCommand()` 分发到 handlers
   - 否则：当作 `prompt`，解析当前 session 并走 `transport.prompt()`
4. Transport 执行：
   - `BridgeTransport` 向 bridge 发送 NDJSON request；bridge 把它交给 `RuntimeEngine`，由后者驱动 runtime worker → `src/acp/` → ACP agent，并流式回传 event
5. reply 回到 channel（stream/verbose/final 按策略输出）

---

## 4. 启动方式与运行模式

### 4.1 前台运行（开发调试）

- 入口：`xacpx run` 与直接 [main()](../../src/main.ts) 都委托给 [runDefaultRuntime()](../../src/cli.ts)
- 核心步骤：
  - 解析 runtimePaths：`resolveRuntimePaths()`：[main.ts](../../src/main.ts)
  - 先拒绝与 running/indeterminate daemon 重叠，再取得与后台模式相同的核心 runtime ownership lock；前台运行不创建 `DaemonRuntime`，也不写 daemon PID/status：[cli.ts](../../src/cli.ts)
  - 创建 channels registry 并进入 `runConsole()`：[run-console.ts](../../src/run-console.ts)

### 4.2 后台 daemon（常规使用）

- `xacpx start/status/stop/restart` 通过 `DaemonController` 管理后台进程。
- daemon 的就绪判定：spawn 后轮询 status.json，匹配 pid 即认为 ready：[daemon-controller.ts](../../src/daemon/daemon-controller.ts)

### 4.3 MCP stdio server（外部 host 集成）

- `xacpx mcp-stdio`：
  - 解析 identity（coordinatorSession/sourceHandle/workspace）并注册外部 coordinator：[prepareMcpCoordinatorStartup()](../../src/cli.ts)
  - 运行 MCP server：[runXacpxMcpServer()](../../src/mcp/xacpx-mcp-server.ts)
- 该模式通常需要 daemon 已运行（orchestration IPC endpoint 可用）。

---

## 5. 主要模块详解

### 5.1 CLI 与命令面（src/cli.ts）

- CLI 统一入口：[runCli()](../../src/cli.ts)
- 主要职责：
  - daemon 生命周期控制（start/status/stop/restart）
  - 前台 `run`
  - `login/logout`（对 channel 的封装）
  - `workspace`/`channel` 这些“本机配置管理”命令
  - `adapter` 管理：精确的默认值、命令分类与共用的信任边界解码器在 [src/adapters/adapter-catalog.ts](../../src/adapters/adapter-catalog.ts)；不可变的 staging/校验/指针发布在 [src/adapters/adapter-preinstall.ts](../../src/adapters/adapter-preinstall.ts)；跨进程锁在 [src/adapters/adapter-locks.ts](../../src/adapters/adapter-locks.ts)；引用安全的双遍扫描删除在 [src/adapters/adapter-gc.ts](../../src/adapters/adapter-gc.ts)；registry 策略/探测与 CLI 组装仍留在相邻的 adapter 模块中
  - `mcp-stdio`（MCP server 启动与 identity 规则）

### 5.2 App 装配（src/main.ts）

`buildApp()` 是依赖注入中心，把 config/state/logger/sessions/transport/orchestration/router/agent 组装成 `AppRuntime`：

- 配置与日志：
  - `ensureConfigExists()`：[main.ts](../../src/main.ts)
  - `loadConfig()` + `createAppLogger()`：[main.ts](../../src/main.ts)
- 状态与会话：
  - `StateStore.load()` + `new SessionService(...)`：[main.ts](../../src/main.ts)
- transport：
  - `spawnBridgeClient()` + `new BridgeTransport(...)`：[main.ts](../../src/main.ts)、[bridge-transport.ts](../../src/transport/bridge/bridge-transport.ts)
  - bridge host 构建唯一的 `RuntimeEngine` 并对外服务：[bridge-main.ts](../../src/bridge/bridge-main.ts)
- orchestration：
  - `new OrchestrationService({... injected callbacks ...})`：[main.ts](../../src/main.ts)
  - daemon 内承载 IPC server：`new OrchestrationServer(...)`：[main.ts](../../src/main.ts)
- Agent Messaging：
  - 稳定的节点身份持久化在 `<xacpx-home>/agent-messaging/node.json`；endpoint 身份由逻辑会话与持久化的 worker/外部绑定派生
  - [AgentEndpointRegistry](../../src/orchestration/agent-endpoint-registry.ts) 提供同一 coordinator 内的发现与授权，且不公开私有运行时元数据
  - [AgentMessageRouter](../../src/orchestration/agent-message-router.ts) 拥有 message id、envelope 语义、FIFO、去重/限额、安全投递日志与 Local Route 回执
  - [LocalAgentMessageDeliveryAdapter](../../src/orchestration/local-agent-message-delivery.ts) 解析私有运行时绑定并调用 `SessionTransport.injectMessage`
- router/agent：
  - `new CommandRouter(...)`：[main.ts](../../src/main.ts)
  - `new ConsoleAgent(...)`：[main.ts](../../src/main.ts)

### 5.3 主循环编排（src/run-console.ts）

`runConsole()` 负责“启动顺序、信号退出、清理一致性”：

- 建 runtime：`runtime = buildApp(paths)`：[run-console.ts](../../src/run-console.ts)
- daemon 模式下：
  - 写 daemon runtime metadata：`daemonRuntime.start(...)`：[run-console.ts](../../src/run-console.ts)
  - 启动 orchestration IPC server：`runtime.orchestration.server.start()`：[run-console.ts](../../src/run-console.ts)
  - 定时 heartbeat：[run-console.ts](../../src/run-console.ts)
- 必需的 runtime ownership lock（必须先于共享状态协调、orphan sweep、scheduler 与渠道激活）：
  - acquire 失败遵循通用 `ActiveConsumerLockError` 契约；POSIX 核心 ownership 使用内核持有的 `flock`，Windows 使用 runtime-owner IPC guard：[runtime-consumer-lock.ts](../../src/daemon/runtime-consumer-lock.ts)、[run-console.ts](../../src/run-console.ts)
- 启动 channels：`channels.startAll(...)`：[run-console.ts](../../src/run-console.ts)
- finally 清理：stop IPC / dispose / stopAll / release lock：[run-console.ts](../../src/run-console.ts)

### 5.4 Channels（src/channels/*）

Core 只随包发布 Weixin runtime 与通用的 channel/插件基础设施。飞书、元宝以及未来的非微信频道都由插件承载，应放在 `packages/channel-*` 或外部 npm 包里，而不是在 `src/channels/` 下写 product-specific 实现。

统一抽象：`MessageChannelRuntime`（登录/启动/发消息/通知任务进度）：[channels/types.ts](../../src/channels/types.ts)

聚合器：`MessageChannelRegistry`

- `startAll()` 并行启动 channel，允许部分失败，但全部失败会 throw：[channel-registry.ts](../../src/channels/channel-registry.ts)
- 按 chatKey 路由 outbound：`notifyTaskProgress/notifyTaskCompletion/sendCoordinatorMessage`：[channel-registry.ts](../../src/channels/channel-registry.ts)

> Channel 能力位：`/ssn` native 会话列表的渲染格式由 channel 声明的 `MessageChannelRuntime.nativeSessionListFormat`（`"cards" | "table"`，缺省 `table`）决定；weixin 声明 `cards`。registry 暴露 `nativeSessionListFormat(chatKey)`，经 `CommandRouter` 注入到 `CommandRouterContext.resolveNativeSessionListFormat`，由 [native-session-handler.ts](../../src/commands/handlers/native-session-handler.ts) 读取。新增 channel 想用卡片式渲染时声明该能力位即可，无需改 handler。

#### 5.4.1 ConsoleAgent（src/console-agent.ts）

ConsoleAgent 是“渠道消息协议 → router 协议”的适配层：

- `chat()`：规范化 media、拒绝空消息、记录日志，然后调用 `router.handle(...)`：[console-agent.ts](../../src/console-agent.ts)
- 该层是 channels 的唯一“agent 入口”；channels 不直接依赖 CommandRouter 的实现细节，只依赖 `WechatAgent` 行为。

#### 5.4.2 Weixin Bot 与配额（src/weixin/*）

`src/weixin` 实际上是一套仓库内实现的 WeChat provider（登录、轮询收发、媒体处理、风控/配额等），由 WeixinChannel（在 `src/channels/weixin-channel.ts`）作为 channel runtime 承载。

- 交互式登录：`login()`（二维码输出，优先 `qrcode-terminal`，失败回退到打印 URL）：[bot.ts](../../src/weixin/bot.ts)
- 启动轮询：`start(agent, opts)`（解析账号、检查 token、调用 `monitorWeixinProvider`）：[bot.ts](../../src/weixin/bot.ts)
- Outbound 配额：`QuotaManager`（按 chatKey 的滑动窗口预算；区分 mid segment 与 final；支持 final 分页与 pendingFinal 队列）：[quota-manager.ts](../../src/weixin/messaging/quota-manager.ts)

### 5.5 命令系统（src/commands/*）

#### 5.5.1 解析

- `parseCommand()`：slash command 解析与兼容别名（`/ss`→`/session`、`/ws`→`/workspace`、`/stop`→`/cancel`）：[parse-command.ts](../../src/commands/parse-command.ts)

#### 5.5.2 路由与执行

`CommandRouter` 的职责不仅是 switch 分发，还包含“transport 调用观测 + 自动修复 + 诊断摘要”：

- 主入口：`handle(chatKey, input, reply, replyContextToken, accountId, media)`：[command-router.ts](../../src/commands/command-router.ts)
- session handler context 注入（lifecycle/interaction/recovery）：[command-router.ts](../../src/commands/command-router.ts)
- transport 封装：
  - `ensureTransportSession()`：支持缺失 optional dep 的自动安装与二次验证：[command-router.ts](../../src/commands/command-router.ts)
  - `promptTransportSession()`：统一透传 reply/quota/media，并确保 mcpCoordinatorSession 默认值：[command-router.ts](../../src/commands/command-router.ts)
  - `measureTransportCall()`：统一记录成功/失败日志，并对 `PromptCommandError` 提取 stdout/stderr 诊断摘要：[command-router.ts](../../src/commands/command-router.ts)

### 5.6 会话管理（src/sessions/session-service.ts）

`SessionService` 是“逻辑会话”与 `state.json` 的唯一写入方（通过 `AsyncMutex` 串行化写入）：

- 创建/挂载：
  - `createSession()`：默认 transport session 形如 `${workspace}:${alias}`：[session-service.ts](../../src/sessions/session-service.ts)
  - `attachSession()`：绑定到已存在的 transport session：[session-service.ts](../../src/sessions/session-service.ts)
- 当前会话与列表：
  - `useSession()`：把 chatKey 的 current_session 指向某 internal alias：[session-service.ts](../../src/sessions/session-service.ts)
  - `getCurrentSession()`/`listSessions()`：[session-service.ts](../../src/sessions/session-service.ts)
- 关键约束：
  - `validateSession()` 强制 agent/workspace 已在 config 注册：[session-service.ts](../../src/sessions/session-service.ts)
  - 防止 transport session 与 external coordinator 冲突：[session-service.ts](../../src/sessions/session-service.ts)

### 5.7 Transport（src/transport/*）

统一边界：`SessionTransport`：[transport/types.ts](../../src/transport/types.ts)

只有一种实现：[bridge-transport.ts](../../src/transport/bridge/bridge-transport.ts) 通过 NDJSON 与 bridge 子进程通信，并暴露 `ensureSession/prompt/setMode/cancel/hasSession`，以及生命周期操作（`releaseLogicalSession`、`deleteSession`、`removeSession`）。与它并列的支撑模块都与 transport 无关：prompt 流式处理/聚合、媒体尺寸计算、tool event 整形、native 会话历史、模型恢复、受配额控制的 reply sink，以及持久的 orphan registry。

在进入该边界之前，[resolve-agent-command.ts](../../src/config/resolve-agent-command.ts) 先解析按 agent 显式配置的命令，再解析 xacpx 精确托管的 Codex/Claude npx pin，最后才是 [agent-registry.ts](../../src/acp/agent-registry.ts) 中的驱动回退。会话状态里记录的 generated managed command 属于派生状态：[SessionService](../../src/sessions/session-service.ts) 会在重启后按当前配置/默认 pin 刷新它们，同时保留真正自定义的记录命令。

结构化 launch（托管 pin、hermes shim、本地回退、用户 `argv`）被建模为 `AgentLaunchSpec`（[agent-launch.ts](../../src/config/agent-launch.ts)）：`acpxAgent`（内容寻址的 alias 或裸驱动）、`agentCommand`（规范化 launch 身份）、`agentArgv`，以及 `rawCommand`（遗留的单字符串选择器）。保留这些字段名是为了让持久化状态、远程客户端与控制 DTO 仍能同类比较；没有任何代码读取已退役的 `~/.acpx/config.json`。持久化的预装命令只有在匹配受信任的 runtime adapter 根与完整不可变的发布/包布局时，才算派生托管身份；更宽泛的路径形态分类器只用于 fencing。

在 Windows 上，如果某个 `LogicalSession` 记录的 `transport_agent_command` 是多 token 的 raw command，或是无法以 `[command]` 形式无损往返的单 token 命令，则不能按 raw 字符串启动；请在 config 里把该 agent 转成结构化 `argv`（见 [config-reference.md](./config-reference_zh.md#windows-raw-command-迁移)）。当身份无法证明、或默认值本就是派生而来时，`resolveLaunchSpec`（[session-service.ts](../../src/sessions/session-service.ts)）的 fail-closed 保证不变。

`SessionTransport` 操作自带进度/流式回调，不暴露 argv 管线：

- `ensureSession()`：为指定 `ResolvedSession` 创建/确保底层会话存在，并可回传 `EnsureSessionProgress`（spawn/initializing/ready 或 note）
- `prompt()`：发送 prompt，支持 reply 回调（流式）与 `PromptOptions`（media、onSegment）
- `cancel()/setMode()/hasSession()`：控制类操作

transport 背后的引擎见 [§5.7.1](#571-native-acp-runtime-srcacp) 与 [§5.8](#58-bridge-srcbridge)。

### 5.7.1 Native ACP Runtime (src/acp/)

`src/acp/` 是 xacpx 自己的 ACP 基座，直接构建在 `@agentclientprotocol/sdk` 上——执行路径中没有第三方 CLI：

- 进程 + JSON-RPC transport（带 framing 限制）：[acp-process.ts](../../src/acp/acp-process.ts)、[acp-client.ts](../../src/acp/acp-client.ts)
- 类型化 runtime 契约（`ensureSession`/`prompt`/`cancel`/`setMode`/`setModel`/`listSessions`/`closeSession`）：[native-acp-runtime.ts](../../src/acp/native-acp-runtime.ts)
- native 会话存储（`<core home>/acp-sessions`，每个 session key 一份 JSON 记录，使用原子 tmp+rename）：[acp-session-store.ts](../../src/acp/acp-session-store.ts)
- 所有受支持驱动的 launch 表（argv、alias、本地回退）：[agent-registry.ts](../../src/acp/agent-registry.ts)
- 模型目录探测：[acp-model-inspector.ts](../../src/acp/acp-model-inspector.ts)

按能力挂载会话：agent 声明支持 `resume` 就用 `resume`，否则在 `loadSession` 为 true 时用 `session/load`，再否则新建会话；从不发送 agent 未声明支持的 `session/list` —— 引擎会用 native 会话存储回答该查询。

### 5.8 Bridge（src/bridge/*）

Bridge 把引擎隔离到子进程中，并提供可控的并发/事件通道。

协议：

- method：`ensureSession/hasSession/prompt/setMode/setModel/cancel/removeSession/releaseLogicalSession/...`：[bridge-protocol.ts](../../src/transport/bridge/bridge-protocol.ts)
- message：request/response + event（`prompt.segment`、`session.progress`、`session.note`）

服务端：

- `BridgeServer.handleLine()`：一行 JSON in → 一行 JSON out；错误时统一封装为 `BridgeErrorResponse`：[bridge-server.ts](../../src/bridge/bridge-server.ts)
- session scoped 调度：
  - `SESSION_SCOPED_METHODS` 的请求会基于 `[agentIdentity,cwd,name]` 形成 scheduleKey；同一 key 串行化
  - `cancel`/`isSessionWarm` 与只读的 `getSessionModel`/`getSessionEffort` 走 `control` lane（可抢占正在运行的 turn，而 `prompt` 会无限期占用它）；其余一切——包括会变更状态的 `setModel`/`setSessionEffort`——都排在 `normal` lane 上：[bridge-server.ts](../../src/bridge/bridge-server.ts)

引擎（`src/bridge/engine/`）：

- `RuntimeEngine` 是唯一的引擎：[runtime-engine.ts](../../src/bridge/engine/runtime-engine.ts)。它拥有每个逻辑会话的 worker 子进程、持久化 ownership fence、queue journal 与 transcript 写入。不存在第二种引擎，也没有 router；`bridge-main.ts` 直接构造它。
- `runtime/runtime-adapter.ts` 是引擎 worker RPC 与原生 ACP 基座（[§5.7.1](#571-native-acp-runtime-srcacp)）之间的边界：它启动 agent，双向映射 permission/elicitation 流量，并把 agent event 规范化为 `XacpxRuntimeEvent`。
- 存活检测、model/effort、能力探测与历史映射都在相邻模块中（`runtime-capability.ts`、`native-session-history.ts`）；`npm run lint:acpx-imports` 保证该基座不引入外部 CLI。

### 5.9 Daemon（src/daemon/*）

`DaemonController`：外部控制面（CLI 调用）

- `getStatus()`：PID/status 一致且进程存活→running；存活但元数据冲突或不完整→只读的 indeterminate；PID 已失效的元数据会被清理：[daemon-controller.ts](../../src/daemon/daemon-controller.ts)
- `start()`：spawn detached → 写 pid → 等待 status ready（pid 匹配）：[daemon-controller.ts](../../src/daemon/daemon-controller.ts)
- `stop()`：协调 daemon 身份 → 重新核验恢复出的 POSIX 进程身份 → terminate → 等待退出 → 清理 pid/status；POSIX status-only 恢复还要求 consumer lock 与 OS 启动时间证据：[daemon-controller.ts](../../src/daemon/daemon-controller.ts)
- 每个 runtime 入口都持有与渠道无关、由 OS 持有的核心 consumer lock，**并为每一个提供 lock 的渠道各持一把兼容性 fence**（全部渠道，按渠道 id 确定顺序串行取得，冲突回滚与释放均按相反顺序）；稳定的核心 JSON 文件只是诊断元数据，不充当 mutex。内部 Windows `cli.js run` 只在取得该 ownership 后发布 generation/orphan 上下文：[runtime-consumer-lock.ts](../../src/daemon/runtime-consumer-lock.ts)、[windows-daemon-runtime.ts](../../src/daemon/windows-daemon-runtime.ts)、[run-console.ts](../../src/run-console.ts)

### 5.10 Orchestration（src/orchestration/*）

`OrchestrationService` 维护 tasks/groups/questions/packages 等状态，并负责：

- 委派 worker（ensure session + dispatch prompt）
- 接收 worker 结果/进度并持久化
- 在需要人工确认时生成“人类问题包”（human question package）
- 触发 coordinator wake（把待处理状态注入到 coordinator session）

依赖注入接口位于 `OrchestrationServiceDeps`：[orchestration-service.ts](../../src/orchestration/orchestration-service.ts)

### 5.11 MCP（src/mcp/*）

`runXacpxMcpServer()` 启动 MCP stdio server 并提供工具列表：

- Task Orchestration 工具把委派工作建模为最终会有结果的任务。
- `agent_list` 与 `agent_send` 把单向对等更新建模为只返回目标运行时投递接受回执的操作。
- MCP registry 闭包会注入 `coordinatorSession` 与 `sourceHandle`；工具入参无法提供 `from`，也无法扩大自己的发现范围。

- server 初始化与 tool registry 缓存：[xacpx-mcp-server.ts](../../src/mcp/xacpx-mcp-server.ts)
- identity 解析（coordinatorSession/sourceHandle 或 resolveIdentity）：[xacpx-mcp-server.ts](../../src/mcp/xacpx-mcp-server.ts)
- 连接 stdio transport：[xacpx-mcp-server.ts](../../src/mcp/xacpx-mcp-server.ts)

### 5.12 Logging（src/logging/*）

`AppLogger` 是运行期的核心观测面，关注点是“结构化事件 + 本地 rolling file”：

- 创建：`createAppLogger({ filePath, level, maxSizeBytes, maxFiles, retentionDays })`：[app-logger.ts](../../src/logging/app-logger.ts)
- 旋转策略：超过 `maxSizeBytes` 时按 `.1/.2/...` 轮转，超出 `maxFiles` 清理：[app-logger.ts](../../src/logging/app-logger.ts)
- 保留策略：按 `retentionDays` 清理历史轮转文件：[app-logger.ts](../../src/logging/app-logger.ts)

---

## 6. 关键协议与边界（Bridge / Orchestration IPC / Channel）

### 6.1 Channel Runtime 边界

- `MessageChannelRuntime` 只暴露“登录/启动/发送/通知”能力，不暴露 router/transport 细节：[channels/types.ts](../../src/channels/types.ts)

### 6.2 Bridge JSONL 协议边界

- Bridge 是严格“一行一条 JSON 消息”的协议层，主进程可以以事件方式接收 `session.progress` 与 `prompt.segment`。
- `prompt.text` 允许空字符串，但仅当 media 存在：[bridge-server.ts](../../src/bridge/bridge-server.ts)

### 6.3 Orchestration IPC

- daemon 模式下会启动 `OrchestrationServer`，并通过 socket endpoint 暴露给外部（包括 CLI mcp-stdio）。
- endpoint 的默认路径来自 `resolveRuntimePaths().orchestrationSocketPath`：[main.ts](../../src/main.ts)

---

## 7. 配置、状态与运行时文件

### 7.1 默认路径

由 `resolveRuntimePaths()` 决定：[main.ts](../../src/main.ts)

- config：`~/.xacpx/config.json`（可用 `WEACPX_CONFIG` 覆盖）
- state：`~/.xacpx/state.json`（可用 `WEACPX_STATE` 覆盖）
- runtime dir：`dirname(configPath)/runtime`
  - app log：`${runtimeDir}/app.log`：[main.ts](../../src/main.ts)
  - daemon pid/status/stdout/stderr 等由 `src/daemon/daemon-files.ts` 约定（建议配合 `xacpx status` 查看）

### 7.2 config 与 state 的职责边界

- config：用户显式配置（transport、channels、agents、workspaces、logging、orchestration 参数…）
- state：运行时状态（sessions、chat_contexts、orchestration 状态机数据…）

详细字段请参考：

- 配置说明：[docs/config-reference.md](./config-reference_zh.md)
- `/config` 命令白名单：[docs/config-command.md](./config-command_zh.md)

---

## 8. 构建、测试与本地调试

### 8.1 依赖与构建产物

- `bun run build`：构建到 `dist/`，输出 `dist/cli.js`、`dist/bridge/bridge-main.js` 与 `dist/bridge/engine/runtime/runtime-worker-main.js`（`node-pty` 标记 external）：[package.json](../../package.json)

### 8.2 测试

- `npm test` / `npm run test:unit`：unit tests（`tests/unit/**/*.test.ts`）
- `npm run test:smoke`：smoke tests（依赖真实环境）
- 运行脚本位于：[scripts/run-tests.mjs](../../scripts/run-tests.mjs)

测试分层说明：[docs/testing.md](./testing_zh.md)

### 8.3 本地调试（源码运行）

- `bun install`
- `bun run login`
- `bun run dev`（等价于 `bun run ./src/cli.ts run`）：[package.json](../../package.json)

### 8.4 运行时观测

- 日志默认写入 `~/.xacpx/runtime/app.log`（rolling/retention 由 config.logging 控制）
- daemon 状态建议使用 `xacpx status` 查看（会打印 PID、started/heartbeat、config/state/log 路径）：[cli.ts](../../src/cli.ts)
