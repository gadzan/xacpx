# 命令 Block（`src/kernel/commands-plugin.ts`）

Slash 命令是内核服务，不是频道功能。所有输入界面共用同一个注册表：频道消息（微信、飞书、Discord、元宝、Relay 聊天）通过 `ChannelBridge` 进入，Web 输入框通过 `plugin.commands.exec` 提交候选命令。已注册命令就地返回回复；命令层未处理的文本才回退为 Turn。

## 1. 执行路径

```text
入站文本
   │
   ├── 已注册命令 ──► CommandsPlugin.execute() ──► CommandResult ──► 回复
   │
   └── 其他文本 ────► turns.send ──► Thread
```

- 频道输入通过 `ChannelBridge` 进入；Web 输入框调用 `plugin.commands.exec`，参数为 `{ instanceId, threadId, text }`，`handled === true` 时直接渲染 `reply`。
- `handled === false` 或命令 RPC 不可用时，Web 输入框会把同一段文本交给 `turns.send`，不会显示命令错误。因此 `/etc/hosts` 这样的路径仍会到达 agent。
- `plugin.commands.list` 返回 `{ commands: [{ name, aliases, description, usage?, executor?, sourcePluginId? }] }` 供 Web 展示斜杠提示；输入框在第一次出现开头的 `/` 时懒加载。
- `CommandsPlugin.execute()` 只解析已注册的名字。未知的 `/foo` 会落回普通文本发给 Agent，不算命令错误。
- 命令结果可以是文本、`{ text, threadId?, silent? }` 或它们的 Promise。
- `threadId` 会把当前聊天绑定到 Thread（`/thread new`、`/thread use` 使用）。
- `silent: true` 抑制文本回复。
- 频道消息带稳定 `messageId` 时，`ChannelBridge` 会派生 request id，并把命令结果写入 `channel_command_receipts`。平台重放会返回缓存结果，不会执行两次。
- Web 命令回复会显示为本地 UI 提示；该 RPC 还会向 Thread 时间线追加一条 `lifecycle` 事件（`action: command.exec`，回复文本上限 500 字符），因此刷新后仍能在时间线看到。
- 当 `channel.ownerIds` 或任一 `channels[].ownerIds` 非空时，频道输入上的 `/plugins`、`/ws`、`/thread delete` 仅限该合并集合中的 id。Web 的 `plugin.commands.exec` 以进程内受信任调用者运行，不受 owner 过滤。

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

### 替换可被替换的默认命令

默认命令可以声明自己可被替换，由另一个 block 接管。两侧都要显式 opt-in：默认声明 `replaceable: true`，替换方把 `replaces` 设为**自己的主名**。

```ts
import type { Context } from "xacpx/plugin-api";

export default function fleetStatus(ctx: Context): void {
  ctx.commands.register(
    { name: "/status", description: "Fleet status", replaces: "/status" },
    () => "fleet: 3 online",
  );
}
```

- 内置命令里目前 `/status` 与 `/help`（均为只读）声明 opt-in。block 只能为**自己注册的默认命令**显式 opt-in；其它命令（包括管理类命令）都不能被替换。
- 替换方必须同名、不得声明别名，也不得同时声明 `replaceable`。同一时刻只有一个替换方生效；`execute`、`plugin.commands.list` 与 `/help` 始终只看到一条，第二个替换方按普通重复被拒绝。
- 被替换默认的 `ownerOnly` 在替换方整个生命周期内持续生效，与替换方自己的规则叠加。Web 的 `plugin.commands.exec` 仍是受信任调用者，与其它命令一致。
- 只有默认命令仍在加载时，卸载替换方才会回退到默认；若默认先停，命令直接消失，不会复活已停用的 handler。
- 要恢复已停的默认，先停替换方再启默认；默认被覆盖期间启动会按重复被拒绝。
- `replaces` 指向别的命令、目标未注册、目标不可替换、声明别名、或同时声明两个标志，均以 `duplicate-command` 拒绝且不注册任何东西。

### 按会话选择官方处理器

Web 输入框可以把单个会话钉回官方的 `/status` 处理器，而实例仍保留它的替换者。这里只复用现有的线程设置与现有的 RPC，不新增 RPC，也不新增入参：

- **只影响精确的 `/status` 这一条命令**，且只用一个键：
  `settings.composer.commandDefaults["/status"] = "default"`。
- **写入**走 `threads.update` 并带 `expectedRevision`（现有的 CAS）。只改这一个键，`composer` 里其它设置原样带回，也不能用它选择其它命令。
- **读取**在执行路径里：`plugin.commands.exec` 本来就要通过 `threads.get` 读回绑定的线程来做鉴权，同一份读回结果就提供了这个偏好。调用方无权访问的线程也无法指定处理器。
- **撤销**就是删掉这个键（同样走 `threads.update`），该会话回到实例当前生效的处理器。
- **未设置、值不认识、指向别的命令、别的线程、或官方默认已停**，一律保持实例当前生效的处理器；不从描述或插件名字猜。
- **权限不变且不被绕过**：生效条目的 `ownerOnly` 与被替换默认命令的 `ownerOnly` 都仍在任何处理器运行前拦截。选官方只改变“谁执行”，不改变“按什么权限执行”。
- `/status` 行上的 `executor` 是**实例事实**，不是会话事实：只要有替换者生效，即使该会话钉回了 `official`，它仍然报 `"instance"`。

#### 列表行上的 `executor`

`plugin.commands.list` 只给**一行**——`/status`——加可选字段 `executor`：

| 值 | 含义 |
| --- | --- |
| `"instance"` | 当前有替换者生效，实例跑的是插件处理器 |
| `"official"` | 跑的就是那个可被替换的默认命令 |
| 省略 | 那条 `/status` 无法被钉（官方默认已不在运行），或这是别的命令 |

该值取自内核里真实存活的条目，不看描述也不看插件名。**标志存在**才表示支持按会话选择；**标志的值**是实例当前状态，偏好可以从它切走。

客户端兼容是单向的：请求形状不变，没有一行会丢键，早于某个字段的客户端根本看不到它。所以缺失 `executor` 的含义是**未知**，而不是 `"official"`；旧客户端不展示切换入口，也不去猜一个值。

#### 列表行上的 `sourcePluginId`

由宿主挂载的插件注册的命令，行上带可选字段 `sourcePluginId`：注册该行生效处理器的插件 id。

| 存在 | 缺失 |
| --- | --- |
| 这条命令来自某个插件，值就是它的插件 id | 内核自带的内置命令；以及早于该字段的守护进程返回的所有行 |

归属只来自宿主自己对“启动哪个插件”的记录：宿主每次启动发放一枚不透明令牌，令牌 → id 的映射留在宿主内部，读时按这个对象本身查。`CommandSpec` 里没有来源字段，写在 spec 上的 `sourcePluginId` 会被忽略，插件自己 `extend` 出来的上下文属性也不能把这一行挪到别的插件名下。这是归属说明，不是隔离：插件与宿主同进程运行，属于可信代码，该字段只是描述性元数据，不构成边界。

该字段跟 `executor` 一样跟随**生效行**：插件握着 `/status`（或任何其它名字）的替换时，用户看到的那一行报的就是这个插件；停用插件后回到官方行，不带来源。宿主挂载的官方块也报自己的 id，只有内核内置命令不带标记。暂停/恢复不需要特殊处理：停用的行消失，重新启用的插件以自身 id 重新注册。

早于该字段的客户端照旧渲染每一行，因此缺失表示**来源未知**，而不是“官方”。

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
- `packages/web/src/__tests__/thread/store.test.ts` —— 命令加载、handled 回复、RPC 缺失时的回退。
- `packages/web/e2e/workbench.spec.ts` —— 斜杠命令不触发 `turns.send`；路径回退到 `turns.send`。

## 9. 相关文档

- [RPC 接口](./control-module.md)
- [Thread 运行时](./conversation-runtime_zh.md)
- [插件开发](./plugin-development_zh.md)
- [聊天命令](./commands_zh.md)
