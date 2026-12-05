# 定时 Turn（`/schedule`）

调度 block（`src/kernel/plugins/scheduler-plugin.ts`）创建持久任务，在指定时间向已有 Thread 发送新 Turn。当前没有 `/later` 命令，也没有临时会话模式。

## 触发器

| 触发器 | 形式 | 示例 |
|---|---|---|
| 一次 | ISO 时间或可解析日期 | `/schedule once th_01H 2026-12-05T09:00:00Z Check CI` |
| 间隔 | 毫秒，最少 10 | `/schedule every th_01H 3600000 Check CI` |
| Cron | 五段（`分 时 日 月 周`） | `/schedule cron th_01H "0 9 * * 1-5" Standup` |

## 命令

```text
/schedule list
/schedule once <threadId> <time> <text>
/schedule every <threadId> <ms> <text>
/schedule cron <threadId> <expr> <text>
/schedule delete <id>
/schedule toggle <id> on|off
```

Thread 必须存在。任务通过 `turns.send` 触发，`requestId = scheduled:<jobId>:<nextRunAt>`，因此崩溃后的重试不会产生重复 Turn。Turn 类型为 `scheduled`。

## 存储

任务存放在内核 SQLite 的调度器自有表 `scheduled_jobs`（与九张核心 Thread 表并列）。行中保存 `thread_id`、`text`、`trigger_json`、`next_run_at`、`enabled` 与时间戳。

## RPC

内核 block 与 Web 工作台使用：

| RPC | 用途 |
|---|---|
| `plugin.scheduler.list` | 列出任务（最多 500） |
| `plugin.scheduler.create` | 为 Thread 创建任务 |
| `plugin.scheduler.delete` | 按 id 删除 |
| `plugin.scheduler.toggle` | 启停并重算 `next_run_at` |

这些是插件 RPC，不属于 44 个核心 RPC。

## 行为

- 调度器约每秒 tick 一次，取出 `next_run_at` 已到的启用任务（每次最多 50 个）。
- 一次性任务在下次运行时间被消费后自动禁用。
- 间隔任务按间隔推进 `next_run_at`。
- 未来五年内没有触发的 cron 表达式会被拒绝。
- `turns.send` 失败时记录错误并保持启用，下一 tick 重试；request id 防止重复 Turn。
- 关闭时清除 tick 定时器；任务持久保留，下次启动继续。

## 已移除行为

旧的 `/later` / `/lt`、临时会话、`--bind`、频道 `sendScheduledMessage` 与 owner 门槛调度都不在内核中。调度必须显式指定已有 Thread。

## 相关文档

- [命令](./commands-module_zh.md)
- [Thread 运行时](./conversation-runtime_zh.md)
- [RPC 接口](./control-module.md)
