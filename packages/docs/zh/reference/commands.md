# 聊天命令

命令注册在内核（`src/kernel/commands-plugin.ts`），在频道输入上通过 `ChannelBridge` 执行，在 Web 工作台中通过 `plugin.commands.exec` 执行。在 Web 输入框输入 `/` 会根据 `plugin.commands.list` 列出已注册命令；命令被处理后，回复直接显示在当前 Thread，不会创建 Turn。命令层未处理的文本（包括 `/etc/hosts` 这样的路径）会回退到 `turns.send`，作为普通 prompt 发送。

- `/session` 是 `/thread` 的别名。
- `/stop` 是 `/cancel` 的别名。
- `/ws` 是 `/workspace` 的别名。
- 未知的 `/foo` 会作为普通文本回退给 agent。
- 所有输入界面都是命令入口，包括 Web 输入框。
- 当 `channel.ownerIds`（或任一 `channels[].ownerIds`）非空时，频道输入上的 `/plugins`、`/ws`、`/thread delete` 仅限 owner；Web 命令 RPC 受信任，不受过滤。
- 频道只能访问自己绑定的 Thread；其他 Thread 在 Web 工作台管理。

## Thread

| 命令 | 用途 |
|---|---|
| `/thread` | 显示绑定的 Thread |
| `/thread list` | 列出 Thread（频道只能看到自己的绑定） |
| `/thread new session [title]` | 创建单 Agent Thread |
| `/thread new direct [title]` | 创建 Direct Thread |
| `/thread new group [title]` | 创建 Group Thread |
| `/thread use <threadId>` | 把聊天绑定到 Thread |
| `/thread rename <title>` | 重命名 |
| `/thread fork [runId]` | 按 run 边界复制历史 |
| `/thread clear` | 增加 `clearEpoch`，取消活跃工作，清空切换目标；隐藏更早时间线但不删除 |
| `/thread archive` | 归档 |
| `/thread delete confirm` | 永久删除 |

创建时使用当前 workspace 与 Agent。要选择其他 Agent、workspace、模型或机器，请在 Web 工作台操作，或创建后使用 `/switch`、`/model`、`/effort`。

## 切换

| 命令 | 用途 |
|---|---|
| `/switch <agent> [model] [effort]` | 设置下一轮目标 |
| `/switch cancel` | 清除待生效切换 |
| `/model` / `/model <id>` | 查看或设置模型 |
| `/effort` / `/effort <level>` | 查看或设置推理强度 |

只改模型或推理强度会保留当前执行机器。切换机器使用带显式 `executionInstanceId` 的 `threads.switch.set`，由 Web 切换控件提供入口。

## 运行、Workspace、Agent、插件

| 命令 | 用途 |
|---|---|
| `/status` | Thread、workspace、Agent、模型、运行时健康、队列深度 |
| `/cancel [runId]` | 取消当前运行 |
| `/schedule <list\|once\|every\|cron\|delete\|toggle>` | 管理持久定时 Turn |
| `/help` | 列出全部已注册命令 |
| `/ws list` | 列出 workspace |
| `/ws create <name> <cwd>` | 注册 workspace |
| `/ws rename <workspaceId> <name>` | 重命名 workspace |
| `/ws remove <workspaceId>` | 删除 workspace |
| `/agents [agent]` | 远程 Agent 与模型目录 |
| `/plugins list` | 列出内核插件 |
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

`/schedule` 由调度 block 注册：

| 命令 | 用途 |
|---|---|
| `/schedule list` | 列出任务 |
| `/schedule once <threadId> <time> <text>` | 运行一次 |
| `/schedule every <threadId> <ms> <text>` | 按间隔重复 |
| `/schedule cron <threadId> <expr> <text>` | 按五段 cron 表达式重复 |
| `/schedule delete <id>` | 删除任务 |
| `/schedule toggle <id> on\|off` | 启用或禁用 |

任务会以 `scheduled:<id>:<runAt>` 作为 request id 发送新 Turn，重试不会产生重复 Turn。

## 已移除命令

当前内核不注册 `/ss`、`/ssn`、`/use`、`/sessions`、`/mode`、`/permission`、`/pm`、`/later`、`/group`、`/task`、`/config`。请使用上面的命令与 Web 工作台。

频道插件可以在内核之前注册自己的本地 Slash 命令，具体由插件文档说明。

## 相关

- [RPC 接口](https://github.com/gadzan/xacpx/blob/main/docs/control-module.md)
- [Thread 运行时](https://github.com/gadzan/xacpx/blob/main/docs/conversation-runtime.md)
- [插件开发](../plugins/development.md)
