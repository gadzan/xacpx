# 命令 Block（`src/kernel/commands-plugin.ts`）

Slash 命令是内核服务，不是频道功能。命令在频道输入（微信、飞书、Discord、元宝、Relay 聊天）上通过 `ChannelBridge` 执行。Web 工作台使用自己的 UI 控件；Web 输入框里的文本会作为 Turn 发送，因此斜杠字符串是 prompt。

## 1. 执行路径

```text
入站文本
   │
   ├── 已注册命令 ──► CommandsPlugin.execute() ──► CommandResult
   │
   └── 其他文本 ────► ChannelBridge ──► turns.send ──► Thread
```

- `CommandsPlugin.execute()` 只解析已注册的名字。未知的 `/foo` 会落回普通文本发给 Agent，不算命令错误。
- 命令结果可以是文本、`{ text, threadId?, silent? }` 或它们的 Promise。
- `threadId` 会把当前聊天绑定到 Thread（`/thread new`、`/thread use` 使用）。
- `silent: true` 抑制文本回复。
- 频道消息带稳定 `messageId` 时，`ChannelBridge` 会派生 request id，并把命令结果写入 `channel_command_receipts`。平台重放会返回缓存结果，不会执行两次。
- Web 的 prompt 走 `turns.send`；Web 输入框不执行斜杠命令。命令提示与执行属于频道界面。

## 2. 上下文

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

解析支持引号参数与 `--flag` / `--flag=value`。参数校验在 spec 上声明（`required`、`variadic`）；不满足时返回用法提示。

## 3. 内置命令

| 命令 | 别名 | 用途 |
|---|---|---|
| `/help` | | 列出所有已注册命令 |
| `/status` | | 当前 Thread、workspace、Agent、模型、运行时健康、队列深度、修订号 |
| `/thread` | `/session` | `new`、`list`、`use`、`rename`、`fork`、`clear`、`archive`、`delete confirm` |
| `/model` | | 查看或设置当前 Thread 下一轮模型 |
| `/effort` | | 查看或设置推理强度 |
| `/switch` | | 设置 Agent/模型/推理强度，或 `cancel` 待生效切换 |
| `/cancel` | `/stop` | 取消当前运行 |
| `/schedule` | | 管理持久定时 Turn（`list`、`once`、`every`、`cron`、`delete`、`toggle`） |
| `/ws` | `/workspace` | `list`、`create`、`rename`、`remove` |
| `/agents` | | 远程 Agent 与运行时模型目录 |
| `/plugins` | | `list`、`enable <id>`、`disable <id>` |

命令名一律小写并以 `/` 开头。`/schedule` 由调度 block 注册，不由 `CommandsPlugin` 注册；两者共用 `ctx.commands`，所以它仍会出现在 `/help` 与频道提示中。

## 4. 注册命令

内核 block 通过 `ctx.commands` 注册：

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

- 名字与别名必须唯一，重复会抛 `duplicate-command`。
- 注册绑定调用方 fiber。禁用插件后命令会从 `/help` 与频道提示中消失。
- 命令 handler 保持轻薄：调用 RPC 或 `ctx.threads`，返回用户可见文本。不要另开 SQLite 连接，也不要直接启动 Agent。

## 5. 频道行为

`ChannelBridge` 用已认证的频道身份与 Thread 绑定构造命令上下文：

- `channelId`、`accountId`、`chatKey`、`senderId` 来自频道，不来自消息文本。
- 频道不能 `/thread use` 绑定之外的 Thread；命令返回 `forbidden`。
- 频道的 `/thread list` 只显示已绑定的 Thread；完整列表是 Web 操作。
- 频道没有交互 UI 时，权限/elicitation 命令回落到运行时 fail-closed 策略。

## 6. 国际化

内置命令描述与回复来自 `src/i18n/messages/<locale>/common.ts` 与 CLI/commands 目录。频道插件自带目录并读取 `ChannelStartInput.locale`。中文中止词（`停止`、`取消`）位于 `src/i18n/messages/zh/common.ts`，它们是匹配常量，不是本地化输出。

`src/` 中除消息目录外不得出现 CJK 字符串字面量（`tests/unit/i18n/no-hardcoded-cjk.test.ts`）。

## 7. 边界

命令可以：

- 通过 `ctx.rpc` 或 `ctx.threads` 读写 Thread；
- 把当前聊天绑定到 Thread；
- 返回引导文本。

命令不得：

- 实现频道专属渲染；
- 把对话状态缓存在内存而不是 SQLite；
- 直接调用 transport 或 bridge；
- 在频道插件里重复实现 `/thread`、`/model`、`/switch`。

## 8. 测试

- `tests/unit/kernel/commands-plugin.test.ts` —— 解析、别名、用法、fiber 销毁。
- `tests/unit/kernel/bootstrap-e2e.test.ts` —— 启动内核后的命令与 Thread 路由。
- `tests/unit/channels/*` —— 各频道命令面。

## 9. 相关文档

- [RPC 接口](./control-module.md)
- [Thread 运行时](./conversation-runtime_zh.md)
- [插件开发](./plugin-development_zh.md)
- [聊天命令](./commands_zh.md)
