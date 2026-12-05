# 群组 Thread

xacpx 的群组工作就是一个 `kind = "group"` 的 Thread。没有独立的任务组或编排子系统：成员、路由与交接都是 Thread 状态。

## 创建群组

- Web 工作台：New Thread → Group，选择 workspace，添加参与者，然后创建。
- 聊天：`/thread new group <title>` 创建 Thread；参与者在 Web 工作台添加。
- 编程方式：`threads.create({ kind: "group" })` 后调用 `participants.mutate({ action: "add", botId, role })`。

群组有一个 lead 成员，以及可选的 member/observer 参与者。每个参与者是一个 profile，拥有自己的 Agent、模型、推理强度与可选指令。

## 路由

`DefaultRouterPlugin` 选择由谁处理 Turn：

1. 消息里的 `@mention` 按名称或 Agent 选中参与者。
2. 如果 `policy.collaboration` 是 `roundtable`，所有启用的参与者都会收到 WorkItem。
3. 否则使用当前 switch-target Agent，再回退到 lead。

插件可以在 `thread/route` 钩子中返回自己的决策（需用 `{ prepend: true }` 注册），或由 in-tree 宿主整体替换 router 组件。

通过 Web 群组设置或 `policies.update` 更新策略：

| 字段 | 取值 |
|---|---|
| `routing` | `lead`、`automatic`、`manual` |
| `collaboration` | `none`、`roundtable`、`dispatch` |
| `memory` | `on`、`off` |
| `isolation` | `shared`、`dedicated`、`worktree` |

`isolation` 只是存储的策略；内核当前在 Thread 的 workspace `cwd` 执行，不管理工作树生命周期。

## Turn 与工作

一个用户 Turn 会为每个选中的参与者拆出一个 WorkItem，每个 WorkItem 由租约绑定的 Attempt 执行。时间线显示 Turn、每个参与者的输出，以及 route/handoff 事件。`turns.runs.get` 返回 Turn 及其 WorkItem/Attempt；`turns.trace.get` 返回 trace。

取消：

- `/cancel` 取消当前 Turn。
- `turns.queue.cancel` 移除排队中的 WorkItem；运行中的项返回 `conflict`。
- 归档或删除 Thread 要求没有活跃工作。

## Mention 与权限

- 频道的 `requireMention` 决定群消息是否到达内核。
- 内核把已准入消息路由到绑定的群 Thread，不会把其他聊天合并进来。
- 权限请求遵循与 direct Thread 相同的 fail-closed 策略；频道没有交互 UI 时直接拒绝。

## 群组内切换

`threads.switch.set` 设置群组下一轮目标（`agent`、`model`、`effort`、`executionInstanceId`），不会改写运行中的 Turn。要改变成员，使用 `participants.mutate` / `participants.remove`。

## 旧命令

旧的 `/group`、`/groups`、`/task`、`/tasks`、`/later` 属于已退役的 orchestration 服务，当前不注册。请使用 Web 工作台、`/thread` 与上述 RPC。

## 相关文档

- [Thread 运行时](./conversation-runtime_zh.md)
- [RPC 接口](./control-module.md)
- [插件开发](./plugin-development_zh.md)
