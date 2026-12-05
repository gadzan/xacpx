# 开发者指南

本指南覆盖构建、运行、测试与扩展 xacpx。架构地图见 [代码地图](./code-wiki_zh.md)；用户安装见 [README](./README_zh.md)。

## 前置条件

- Node.js 22.13+ 或 Bun。
- 已完成登录的 ACP Agent CLI（Claude Code、Codex、OMP、Gemini、OpenCode）。
- 如果 `node-pty` 需要编译，需 C++ 构建工具。
- Windows 下本仓库脚本以 PowerShell 为准。

## 安装与构建

```bash
bun install
bun run build          # dist/cli.js、dist/plugin-api.js、adapter guards
bunx tsc --noEmit
```

`bun run build` 使用 `--root ./src`，输出路径稳定（`dist/cli.js`，不是 `dist/src/cli.js`）。它只构建 CLI、插件 SDK 与 adapter shim；没有 bridge 入口，也没有 runtime-worker 入口。

包构建：

```bash
bun run build:packages       # 根包 + 频道 + relay
bun run build:web            # @ganglion/xacpx-web
bun run build:relay          # Relay Hub
bun run build:channel-relay  # connector
bun run build:channel-web    # 本地 Web 频道
```

## 运行

```bash
bun run dev                  # 前台；Web 工作台在 http://127.0.0.1:7138
node ./dist/cli.js start     # 后台 daemon
node ./dist/cli.js status
node ./dist/cli.js stop
```

正常安装是零配置（`npm i -g @ganglion/xacpx` → `xacpx start`）。`channels: []` 会注入内置本地 Web 频道。端口覆盖用 `XACPX_DEFAULT_WEB_PORT`，禁用注入用 `XACPX_NO_DEFAULT_WEB=1`，显式配置用 `xacpx channel add web`。

隔离的 daemon + Relay Hub + dashboard：

```bash
node ./scripts/verify-stack.mjs up --router-ready
node ./scripts/verify-stack.mjs status
node ./scripts/verify-stack.mjs down
```

该 harness 会把 `HOME` 与 xacpx 状态重定向到临时目录。

## 仓库布局

| 路径 | 内容 |
|---|---|
| `src/kernel/` | Cordis 上下文、服务、block、port、插件宿主 |
| `src/threads/` | Thread/Turn/WorkItem/Attempt 状态、SQLite schema、router、scheduler、RPC handler |
| `src/bridge/engine/` | 进程内 `RuntimeEngine`、`RuntimeSessionPool`、队列、权限/MCP |
| `src/acp/` | 原生 ACP 客户端、进程启动、会话存储、模型探测 |
| `src/channels/` | 通用频道 seam 与共享 kit 助手 |
| `src/remote-agent/` | 远程执行宿主与隧道协议 |
| `src/adapters/` | 托管 ACP adapter 解析与安装 |
| `src/daemon/` | Daemon 生命周期、运行时文件、消费者锁 |
| `src/cli/` | CLI 启动助手 |
| `packages/relay-protocol/` | RPC schema、DTO、注册表、客户端、实时事件 |
| `packages/web/` | Vue 工作台（`src/thread/` 是生产界面） |
| `packages/relay/` | Relay Hub |
| `packages/channel-*/` | 具体消息频道 |
| `packages/docs/` | VitePress 文档站 |

## 改动放在哪里

| 改动 | 位置 |
|---|---|
| 新增 RPC | `packages/relay-protocol/src/rpc/definitions.ts` + 对应 handler（`src/threads/plugin/rpc-handlers.ts` 或内核 block） |
| Thread/Turn 状态 | `src/threads/thread-service.ts` 与 `transitions.ts` |
| 路由策略 | `src/threads/plugin/default-router-plugin.ts` 或用 `{ prepend: true }` 注册的 `thread/route` 钩子 |
| 队列行为 | `src/bridge/engine/runtime/runtime-queue.ts`、`runtime-engine.ts` |
| Agent 执行 | `src/bridge/engine/runtime/`、`src/acp/` |
| Slash 命令 | `src/kernel/commands-plugin.ts`（内置）或 `ctx.commands.register`（block） |
| 内核服务或 block | `src/kernel/` |
| Web 界面 | `packages/web/src/thread/` |
| Relay 传输 | `packages/relay/`、`packages/channel-relay/` |
| 频道平台 | `packages/channel-*` |

## 测试

```bash
npm test                     # typecheck + tests/unit
npm run test:web             # packages/web vitest
bun run --cwd packages/web test:e2e
bun run lint:acpx-imports
```

- 跨包 `bun test` 需要 `--isolate`，因为测试会修改 locale 全局状态。
- `tests/smoke/` 需要真实 Agent 凭据与已配置频道；不要在未准备环境时自动运行。
- Web E2E 只 mock `/api/*` 与 `/ws/rpc`；不要给已删除的 socket 平面重新加 mock。
- RPC schema 变更必须重新生成 `packages/relay-protocol/dist` 并通过 `assert:relay-protocol`。
- Linux CI 中 `tests/unit/cli.test.ts` 关于意外 Web URL 的失败是真实断言；修输出，不要跳过。

## 新增 RPC

1. 在 `packages/relay-protocol/src/rpc/definitions.ts` 添加 schema 与 `defineRpc`。
2. 在所属服务中注册 handler（`ctx.rpc.register`）。
3. 只有 Web 消费时才更新客户端类型。
4. 添加 registry 测试与 handler 测试。
5. 运行 `bun run build:relay-protocol` 并提交生成的 `dist`。

插件 RPC 使用 `plugin.<id>.<method>`，生命周期属于插件 fiber。

## 新增内核 block

```ts
class MyBlock extends Service {
  static inject = ["rpc", "threads"] as const;
  constructor(ctx: Context, config: MyConfig = {}) {
    super(ctx, "my-block");
    ctx.rpc.register(defineRpc(...), handler);
  }
}
```

通过 `BootXacpxKernelOptions.plugins` 传入 `KernelPluginDefinition`。Web `PluginsPanel` 读取 `plugins.list`；禁用 block 会销毁全部注册。

## 新增频道

按 [插件开发](./plugin-development_zh.md) 执行。频道包实现 `MessageChannelRuntime`、声明 CLI provider，并让内核 `ChannelBridge` 把聊天绑定到 Thread。不要新增第二套对话存储或平台专属 RPC 目录。

## 运行时文件

| 路径 | 内容 |
|---|---|
| `~/.xacpx/config.json` | 配置 |
| `~/.xacpx/xacpx.sqlite` | Threads、Turns、WorkItems、Attempts、events、receipts、绑定 |
| `~/.xacpx/acp-sessions/` | 原生 ACP 历史 |
| `~/.xacpx/runtime/runtime-queue/` | 持久队列日志 |
| `~/.xacpx/runtime/app.log` | 应用日志 |
| `~/.xacpx/runtime/perf.log` | 性能日志 |

`~/.xacpx/state.json` 不再是应用状态存储；只存在于 daemon 锁元数据与旧 adapter 工具中。

## 文档门禁

```bash
npm run docs:check
npm run docs:reconcile
node ./scripts/check-doc-i18n.mjs --strict
bun run docs:build
```

- 修改映射的 `docs/*.md` 后需要检查 `packages/docs/` 页面，再运行 `npm run docs:reconcile`。
- 每个非豁免英文页都需要 `docs/zh/<name>_zh.md`。
- `weacpx` 只允许出现在旧版/兼容语境。

## 调试

| 现象 | 起点 |
|---|---|
| Turn 一直不运行 | `acceptTurn`、`thread/route`、`TurnScheduler` |
| Agent 启动失败 | `RuntimeSessionPool.acquire`、adapter 解析、`~/.xacpx/runtime/app.log` |
| RPC unknown | `CORE_RPC_NAMES`、服务注册、gateway 路由 |
| 时间线缺口 | `events`、`clearEpoch`、transport resync |
| 插件无效果 | `PluginHostService.set`、fiber 错误、manifest |
| 远程机器缺失 | `remote.instances.list`、relay 在线状态、connector 日志 |
| Daemon 无法启动 | 消费者锁、`status.json`、orphan sweep、`xacpx doctor` |
