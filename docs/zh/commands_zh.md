# 聊天命令

命令注册在内核（`src/kernel/commands-plugin.ts`），在频道输入上通过 `ChannelBridge` 执行，在 Web 工作台中通过 `plugin.commands.exec` 执行。在 Web 输入框输入 `/` 会根据 `plugin.commands.list` 列出已注册命令；提交已注册命令时，回复直接显示在当前 Thread，不会创建 Turn。命令层未处理的文本（包括 `/etc/hosts` 这样的路径）会回退到 `turns.send`，作为普通 prompt 发送。

- `/session` 是 `/thread` 的别名。
- `/stop` 是 `/cancel` 的别名。
- `/ws` 是 `/workspace` 的别名。
- 未知的 `/foo` 会作为普通文本发给 Agent，不算命令错误。
- 命令作用于当前聊天或工作台窗格绑定的 Thread。绑定之外的 Thread 管理请用 Web 工作台。
- 所有输入界面都是命令入口：微信、飞书、Discord、元宝、Relay 聊天和 Web 输入框。
- 当 `channel.ownerIds`（或任一 `channels[].ownerIds`）非空时，频道输入上的 `/plugins`、`/ws`、`/thread delete` 仅限 owner；其余命令仍可用。Web 命令 RPC 受信任，不受 `ownerIds` 过滤。

## Thread

| 命令 | 用途 |
|---|---|
| `/thread` | 显示当前绑定的 Thread |
| `/thread list` | 列出 Thread（频道只能看到自己绑定的那个） |
| `/thread new session [title]` | 创建单 Agent Thread |
| `/thread new direct [title]` | 创建 Direct Thread |
| `/thread new group [title]` | 创建 Group Thread |
| `/thread use <threadId>` | 把当前聊天绑定到 Thread |
| `/thread rename <title>` | 重命名绑定的 Thread |
| `/thread fork [runId]` | 按 run 边界复制历史 |
| `/thread clear` | 增加 `clearEpoch`，取消活跃工作，清空切换目标；更早时间线隐藏但不删除 |
| `/thread archive` | 归档 Thread |
| `/thread delete confirm` | 永久删除 Thread |

创建时使用当前 workspace 与 Agent。要选择不同 Agent、workspace、模型或执行机器，请在 Web 工作台打开该 Thread，或创建后使用 `/switch`、`/model`、`/effort`。

## 切换

| 命令 | 用途 |
|---|---|
| `/switch <agent> [model] [effort]` | 设置下一轮目标 |
| `/switch cancel` | 清除待生效切换目标 |
| `/model` | 显示当前模型目标 |
| `/model <modelId>` | 设置下一轮模型 |
| `/effort` | 显示当前推理强度 |
| `/effort <level>` | 设置推理强度 |

只改模型或推理强度会保留当前执行机器。切换到另一台机器是带显式 `executionInstanceId` 的 `threads.switch.set`；Web 切换控件提供该入口。

## 运行

| 命令 | 用途 |
|---|---|
| `/status` | 当前 Thread、workspace、Agent、模型、运行时健康、队列深度、修订号 |
| `/cancel [runId]` | 取消当前运行或指定 run |
| `/schedule <list|once|every|cron|delete|toggle>` | 管理持久定时 Turn |
| `/help` | 列出全部已注册命令 |

## Workspace 与 Agent

| 命令 | 用途 |
|---|---|
| `/ws list` | 列出已注册 workspace |
| `/ws create <name> <cwd>` | 注册 workspace |
| `/ws rename <workspaceId> <name>` | 重命名 workspace |
| `/ws remove <workspaceId>` | 删除 workspace |
| `/agents [agent]` | 列出远程 Agent 与运行时模型目录 |

## 插件

| 命令 | 用途 |
|---|---|
| `/plugins list` | 列出内核插件与启用状态 |
| `/plugins enable <id>` | 启用插件 |
| `/plugins disable <id>` | 禁用插件 |

## 示例

```text
/thread new session api-review
/thread use th_01H...
/status
/model gpt-5.2-codex
/effort high
/switch codex gpt-5.2-codex high
/cancel
```

## 定时

`/schedule` 由调度 block 注册（`src/kernel/plugins/scheduler-plugin.ts`）：

| 命令 | 用途 |
|---|---|
| `/schedule list` | 列出定时任务（id、启停、触发器、名称） |
| `/schedule once <threadId> <time> <text>` | 在指定 ISO/时间值运行一次 |
| `/schedule every <threadId> <ms> <text>` | 按间隔重复（最少 10 ms） |
| `/schedule cron <threadId> <expr> <text>` | 按五段 cron 表达式重复 |
| `/schedule delete <id>` | 删除任务 |
| `/schedule toggle <id> on\|off` | 启用或禁用任务 |

定时任务向指定 Thread 发送新 Turn，request id 为 `scheduled:<id>:<runAt>`，因此重试不会产生重复 Turn。任务表由调度 block 持有；内核 block 也可调用 `plugin.scheduler.list/create/delete/toggle`。

## 已移除命令

当前内核不注册 `/ss`、`/ssn`、`/use`、`/sessions`、`/mode`、`/permission`、`/pm`、`/later`、`/group`、`/task`、`/config`。请改用 `/thread`、`/model`、`/effort`、`/switch`、`/cancel`、`/ws`、`/plugins` 与 Web 工作台。

频道插件可以在内核之前注册自己的本地 Slash 命令（例如登录或账号命令），这些命令由插件文档说明。

## 频道行为

- `channelId`、`accountId`、`chatKey`、`senderId` 来自已认证频道。
- 频道不能访问绑定之外的 Thread。
- 命令结果可以把聊天绑定到新 Thread（`/thread new`、`/thread use`）。
- 频道没有交互式权限 UI 时，权限请求遵循运行时 fail-closed 策略。

## 相关文档

- [命令 Block](./commands-module_zh.md)
- [Thread 运行时](./conversation-runtime_zh.md)
- [RPC 接口](./control-module.md)
- [插件开发](./plugin-development_zh.md)
