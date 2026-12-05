# 原生 ACP 会话

xacpx 维护两个相关但不同的层次：

| 层次 | 归属 | 记录什么 |
|---|---|---|
| **Thread** | xacpx（`src/threads/`） | 对话身份、工作区、成员、Turn、WorkItem、事件、切换目标 |
| **原生 ACP 会话** | ACP agent，由 `RuntimeSession` 协调 | agent 侧 session id 与其对话状态 |

Thread 是 SQLite 里的持久产品状态；原生 ACP 会话是 agent 自己的执行上下文。一个 Thread 在每个执行目标上使用一个原生会话；切换 Agent、模型、推理强度或机器可能开启新的原生会话，但 Thread 不变。

## 两者如何连接

1. `turns.send` 接受 Turn 并路由到成员。
2. `TurnScheduler` 领取 WorkItem 并打开 `RuntimeSession`。
3. `RuntimeSession` 调用 `session/new`；adapter 支持时使用 `session/load` / `session/resume` 复用已有原生会话。
4. 流式输出写入 Thread 事件；原生 session id 与历史按 session key 记录。
5. 目标未变时，同一 Thread 的下一轮复用热运行时会话。

## 命令

使用 Thread 命令。`/session` 仍是 `/thread` 的别名；已退役的 `/ss` 与 `/ssn` 不可用：

```text
/thread new session my-project
/thread list
/thread use <threadId>
/thread fork [runId]
/thread clear
/thread archive
```

`/session` 是 `/thread` 的别名。`/thread clear` 增加 `clearEpoch`、取消活跃工作并清空切换目标，隐藏更早的时间线位置，但不删除 Thread 行，也不删除 agent 的原生会话。`/thread delete confirm` 删除 Thread 并解除绑定。

当前产品没有 `/ssn` attach 流程。接管任意外部 agent 会话不属于 Thread 契约。

## 历史

原生对话记录位于 `<core home>/acp-sessions/`（默认 `~/.xacpx/acp-sessions/`）。它们是 ACP 层可再生的元数据，不是产品时间线；产品时间线是 `events` 表。

`~/.acpx/sessions` 属于已退役的 `acpx` CLI，永不被读取。

## 排错

| 现象 | 检查 |
|---|---|
| Thread 打开但无历史 | `threads.timeline.get`、`clearEpoch`、浏览器缓存 |
| 每轮都开新对话 | adapter 不支持 `session/load`/`resume`，或切换目标已变 |
| 模型/推理强度未生效 | `threads.switch.set` 目标、adapter 能力探测 |
| 原生 session id 意外变化 | 查看 runtime 日志的 init/resume 与当前执行目标 |
| Thread 无法删除 | 有活跃 WorkItem/Attempt；等终态或取消 Turn |

## 相关文档

- [Thread 运行时](./conversation-runtime_zh.md)
- [RPC 接口](./control-module.md)
- [代码地图](./code-wiki_zh.md)
