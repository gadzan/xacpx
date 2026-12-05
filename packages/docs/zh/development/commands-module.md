# 命令 Block

## 模块目标

Slash 命令是内核服务（`src/kernel/commands-plugin.ts`），在频道输入上通过 `ChannelBridge` 执行（微信、飞书、Discord、元宝、Relay 聊天）。Web 工作台使用 UI 控件；Web 输入框的文本会变成 Turn，因此斜杠字符串是 prompt。这个 block 只做三件事：

- **识别**已注册命令并解析参数/flags。
- **执行**轻薄 handler，通过内核读写 Thread 状态。
- **返回**一段用户可见文本，可选把聊天绑定到 Thread。

它不是存储层、传输层或频道渲染层。

## 执行路径

```text
入站文本
   │
   ├── 已注册命令 ──► CommandsPlugin.execute() ──► CommandResult
   │
   └── 其他文本 ────► ChannelBridge ──► turns.send ──► Thread
```

未知的 `/foo` 会落回普通文本发给 Agent。已注册命令可以返回 `{ text, threadId?, silent? }`；`threadId` 绑定当前聊天，`silent` 抑制回复。

`ChannelBridge` 从平台 message id 派生 request id，并把命令结果写入 `channel_command_receipts`，因此平台重放不会执行两次。

## 上下文

```ts
interface CommandExecutionContext {
  instanceId: string;
  threadId?: string;
  workspace?: string;
  channelId?: string;
  accountId?: string;
  chatKey?: string;
  senderId?: string;
  agent?: string;
  args: string[];
  flags: Record<string, string | true>;
  raw: string;
  bindThread?(threadId: string): void;
}
```

解析支持引号参数与 `--flag` / `--flag=value`。参数要求声明在 spec 上。

## 内置命令

| 命令 | 别名 | 用途 |
|---|---|---|
| `/help` | | 列出所有已注册命令 |
| `/status` | | Thread、workspace、Agent、模型、运行时健康、队列深度 |
| `/thread` | `/session` | `new`、`list`、`use`、`rename`、`fork`、`clear`、`archive`、`delete confirm` |
| `/model` | | 查看或设置下一轮模型 |
| `/effort` | | 查看或设置推理强度 |
| `/switch` | | 设置 Agent/模型/推理强度，或取消待生效切换 |
| `/cancel` | `/stop` | 取消当前运行 |
| `/schedule` | | 管理持久定时 Turn |
| `/ws` | `/workspace` | Workspace 列表/创建/重命名/删除 |
| `/agents` | | 远程 Agent 与模型目录 |
| `/plugins` | | 列出、启停内核插件 |

## 注册命令

```ts
ctx.commands.register(
  {
    name: "/hello",
    description: "Say hello",
    usage: "/hello [name]",
    args: [{ name: "name", required: false }],
  },
  (context) => `hello ${context.args[0] ?? "world"}`,
);
```

名字与别名必须唯一（`duplicate-command`）。注册属于调用方 fiber：禁用插件后命令会从 `/help` 与频道提示中消失。`/schedule` 来自调度 block，而非 `CommandsPlugin`，但两者共用 `ctx.commands`。

handler 保持轻薄。使用 `ctx.rpc` 或 `ctx.threads` 并返回文本；不要另开数据库连接或直接启动 Agent。

## 频道行为

- `channelId`、`accountId`、`chatKey`、`senderId` 来自已认证频道，不来自消息文本。
- 频道不能 `/thread use` 绑定之外的 Thread（`forbidden`）。
- 频道的 `/thread list` 只显示已绑定 Thread；完整列表是 Web 操作。
- 没有交互 UI 时，权限交互遵循运行时 fail-closed 策略。

## 边界

命令可以读写 Thread、绑定聊天、返回引导文本。命令不得持有对话状态、渲染频道专属 UI、直接调用 transport，或在频道包内重复实现 `/thread` / `/model` / `/switch`。

## 测试

- `tests/unit/kernel/commands-plugin.test.ts`
- `tests/unit/kernel/bootstrap-e2e.test.ts`
- `tests/unit/channels/*`
