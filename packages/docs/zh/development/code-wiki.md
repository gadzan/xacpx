# 架构地图

本页是 xacpx 仓库的精简架构地图。完整、按模块展开的版本见 [`docs/zh/code-wiki_zh.md`](https://github.com/gadzan/xacpx/blob/main/docs/zh/code-wiki_zh.md)。

## 一套工作台，一个内核

```text
Web 工作台 ───┐
频道插件 ─────┼─► 59 个 RPC ─► Cordis 内核 ─► Threads (SQLite) ─► RuntimeEngine ─► ACP agent
Relay Hub ────┘
```

Daemon 是一个 Cordis 服务图。`bootXacpxKernel()` 挂载存储、Thread 引擎、内置 block、命令、MCP 工具、插件、频道与 RPC gateway。每个服务拥有自己的 fiber，卸载插件会自动销毁其 RPC、监听器、定时器与子资源，不需要手写清理。

关键服务：

| 服务 | 职责 |
|---|---|
| `ctx.db` | SQLite 连接与事务 |
| `ctx.threads` | Thread、Turn、WorkItem、Attempt 状态机 |
| `ctx.rpc` | 作用域化 RPC 注册表 |
| `ctx.runtimeEngine` | 唯一的进程内 ACP 运行时 |
| `ctx.plugins` | 插件宿主：列出、启停、替换 |
| `ctx.commands` | Slash 命令 |
| `ctx.channelBridge` | 频道 I/O 桥 |
| `ctx.mcp` | 进程内 MCP 工具，挂载 MCP block 时存在 |
| `ctx.team` | 透明团队成员关系与派发回执；worker 成员是可见 session 线程，附加的伙伴是现有 session/direct 会话 |

内核钩子：`thread/turn.before`、`thread/route`、`thread/after-turn`、`channel/register`。`thread/route` 走 `ctx.bail`，需用 `{ prepend: true }` 注册才能先于 `DefaultRouterPlugin` 决策。

## Thread，而不是 Session

所有对话都是 Thread，类型为 `session`、`direct`、`group` 或 `topic`。用户 Turn 会拆成 WorkItem，由租约绑定的 Attempt 执行；Event 组成时间线，Receipt 保证请求幂等。

一个 SQLite 数据库（`~/.xacpx/xacpx.sqlite`）持有九张核心表：`workspaces`、`threads`、`profiles`、`members`、`turns`、`work_items`、`attempts`、`events`、`receipts`。频道聊天绑定存放在它们旁边。

切换模型、Agent 或执行机器只更新 Thread 的 switch target，不重启 Thread，也不引入第二套对话概念。`/session` 仍是 `/thread` 的别名。

## 执行

只有一条执行路径：

```text
Daemon → RuntimeEngine（进程内）→ RuntimeSession → ACP agent 子进程
```

没有 bridge 子进程，也没有 per-session worker 进程。原生 ACP 支持位于 `src/acp/`，直接构建在 `@agentclientprotocol/sdk` 上。持久队列日志与进程内调度器是唯一的重试路径。

## RPC 接口

契约在 `packages/relay-protocol/src/rpc/` 中以 Schema 定义。共有 59 个类型化核心 RPC：

`threads.*` · `turns.*` · `interactions.*` · `runtime.*` · `remote.*` · `workspaces.*` · `participants.*` · `policies.*` · `files.*` · `terminal.*` · `desktop.*` · `team.*` · `plugins.*` · `settings.*`

插件增加 `plugin.<id>.<method>`。响应为 `{ ok: true, data }` 或 `{ ok: false, error, code }`。

传输：

- 本地 Web：`POST /api/rpc`、`WS /ws/rpc`。
- Relay Hub：`POST /api/rpc`、`POST /api/instances/:id/rpc`、`WS /ws/rpc`。
- 实时事件：`thread.event`、`interaction.updated`、`runtime.status`、`terminal.output`、`plugin.changed`。团队派发回执变化通过 `thread.event` 生命周期事件发送，其 `payload.action` 为 `team.dispatch.updated`。团队服务还负责角色模板与预设（`team.templates.*`）、成员角色快照、受预算约束的 `thread/turn.before` 角色提示注入与只读角色权限门禁。

## Web 工作台

`packages/web/src/thread/` 是唯一生产界面：`WorkbenchShell.vue`、`store.ts`、`transport.ts`、侧栏/面板/时间线/输入框、终端与桌面面板、切换控件、`PluginsPanel.vue`。一个 RPC socket 同时承载请求与实时事件，并支持重连与 resync。

## 远程执行

Owner 机器保留工作区与文件，已配对机器提供 Agent 进程与模型额度。Relay Hub 负责账号认证、在线状态、RPC 与终端/桌面流转发，不持有 Thread。`executionInstanceId` 必填，驱动解析绑定 `(executionInstanceId, agent)`。

## 存储

| 路径 | 内容 |
|---|---|
| `~/.xacpx/config.json` | Agents、workspaces、channels、transport 策略、远程执行 |
| `~/.xacpx/xacpx.sqlite` | Threads、Turns、WorkItems、Attempts、events、receipts、绑定 |
| `~/.xacpx/acp-sessions/` | 原生 ACP 对话历史 |
| `~/.xacpx/runtime/runtime-queue/` | 持久队列日志 |
| `~/.xacpx/adapters/` | 托管 ACP adapter 版本 |

## 改动放在哪里

| 改动 | 位置 |
|---|---|
| 内核服务、block、port | `src/kernel/` |
| Thread 状态、路由、调度、RPC handler | `src/threads/` |
| Agent 执行、权限、队列 | `src/bridge/engine/` |
| ACP 传输 | `src/acp/` |
| RPC schema 与 DTO | `packages/relay-protocol/src/rpc/` |
| 工作台界面 | `packages/web/src/thread/` |
| Relay Hub | `packages/relay/` |
| 消息频道 | `packages/channel-*` |
