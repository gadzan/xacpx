# 参与贡献

完整开发指南见 [`docs/zh/developments_zh.md`](https://github.com/gadzan/xacpx/blob/main/docs/zh/developments_zh.md)。本页是精简版。

## 准备

```bash
bun install
bun run build          # dist/cli.js、dist/plugin-api.js、adapter guards
bunx tsc --noEmit
```

需要 Node.js 22.13+ 或 Bun，以及已完成登录的 ACP Agent CLI。Windows 下使用 PowerShell。

## 运行

```bash
bun run dev                  # 前台，Web 工作台 http://127.0.0.1:7138
node ./dist/cli.js start     # 后台 daemon
node ./dist/cli.js status
node ./dist/cli.js stop
```

`channels: []` 会注入内置本地 Web 频道。隔离的 daemon + Relay Hub + dashboard：

```bash
node ./scripts/verify-stack.mjs up --router-ready
node ./scripts/verify-stack.mjs status
node ./scripts/verify-stack.mjs down
```

## 代码在哪

| 路径 | 内容 |
|---|---|
| `src/kernel/` | Cordis 上下文、服务、block、port、插件宿主 |
| `src/threads/` | Thread/Turn/WorkItem/Attempt 状态、SQLite、router、scheduler、RPC handler |
| `src/bridge/engine/` | 进程内运行时引擎、会话池、队列 |
| `src/acp/` | 原生 ACP 客户端与进程启动 |
| `src/channels/`、`src/channels/kit/` | 频道 seam 与共享助手 |
| `src/remote-agent/` | 远程执行与隧道协议 |
| `packages/relay-protocol/` | RPC schema、DTO、注册表、实时事件 |
| `packages/web/src/thread/` | 生产工作台 |
| `packages/relay/`、`packages/channel-*` | Relay Hub 与频道插件 |

架构细节见[代码地图](./code-wiki.md)，扩展契约见[插件开发](../plugins/development.md)。

## 改哪里

| 改动 | 位置 |
|---|---|
| 新增 RPC | `packages/relay-protocol/src/rpc/definitions.ts` + 对应 handler |
| Thread/Turn 状态 | `src/threads/thread-service.ts`、`transitions.ts` |
| 路由 | `src/threads/plugin/default-router-plugin.ts` 或用 `{ prepend: true }` 注册的 `thread/route` 钩子 |
| 队列 | `src/bridge/engine/runtime/runtime-queue.ts`、`runtime-engine.ts` |
| Agent 执行 | `src/bridge/engine/runtime/`、`src/acp/` |
| Slash 命令 | `src/kernel/commands-plugin.ts` 或 `ctx.commands.register` |
| Web 界面 | `packages/web/src/thread/` |
| Relay | `packages/relay/`、`packages/channel-relay/` |

## 测试

```bash
npm test
npm run test:web
bun run --cwd packages/web test:e2e
bun run lint:acpx-imports
```

- 跨包 `bun test` 需要 `--isolate`（locale 全局状态）。
- `tests/smoke/` 需要真实凭据与已配置频道。
- Web E2E 只 mock `/api/*` 与 `/ws/rpc`。
- RPC schema 变更需重新生成 `packages/relay-protocol/dist` 并通过 `assert:relay-protocol`。

## 运行时文件

| 路径 | 内容 |
|---|---|
| `~/.xacpx/config.json` | 配置 |
| `~/.xacpx/xacpx.sqlite` | Threads、Turns、WorkItems、Attempts、events、receipts、绑定 |
| `~/.xacpx/acp-sessions/` | 原生 ACP 历史 |
| `~/.xacpx/runtime/runtime-queue/` | 持久队列日志 |
| `~/.xacpx/runtime/app.log` | 应用日志 |

`state.json` 不再是应用状态存储。

## 文档

```bash
npm run docs:check
npm run docs:reconcile
node ./scripts/check-doc-i18n.mjs --strict
bun run docs:build
```

修改映射的 `docs/*.md` 后需要检查站点页面，再 reconcile。每个非豁免英文页都需要 `docs/zh/<name>_zh.md`。`weacpx` 只允许旧版/兼容语境。

## Pull Request

- PR 保持在分配边界内，不混入无关重构。
- 运行上述检查，并在描述中写明执行的命令。
- 说明用户可见行为变化与迁移/兼容影响。
- 不提交缓存、日志或机器专属路径。
