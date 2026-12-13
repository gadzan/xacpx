# 命令 Block

## 模块目标

Slash 命令是内核服务（`src/kernel/commands-plugin.ts`），所有输入界面共用。频道消息（微信、飞书、Discord、元宝、Relay 聊天）通过 `ChannelBridge` 执行；Web 输入框把开头的 `/` 交给 `plugin.commands.exec`，`handled === true` 时直接渲染 `reply`，否则回退到 `turns.send`。这个 block 只做三件事：

- **识别**已注册命令并解析参数/flags。
- **执行**轻薄 handler，通过内核读写 Thread 状态。
- **返回**一段用户可见文本，可选把聊天绑定到 Thread。

它不是存储层、传输层或频道渲染层。

## 执行路径

```text
入站文本
   │
   ├── 已注册命令 ──► CommandsPlugin.execute() ──► CommandResult ──► 回复
   │
   └── 其他文本 ────► turns.send ──► Thread
```

频道输入通过 `ChannelBridge` 进入；Web 输入框调用 `plugin.commands.exec`，参数为 `{ instanceId, threadId, text }`。`plugin.commands.list` 提供 Web 的斜杠提示，在首次出现开头的 `/` 时懒加载。RPC 不可用或返回 `handled: false` 时，Web 输入框会把文本交给 `turns.send`，不显示命令错误；因此 `/etc/hosts` 这样的路径仍会到达 agent。

未知的 `/foo` 会落回普通文本发给 Agent。已注册命令可以返回 `{ text, threadId?, silent? }`；`threadId` 绑定当前聊天，`silent` 抑制回复。

`ChannelBridge` 从平台 message id 派生 request id，并把命令结果写入 `channel_command_receipts`，因此平台重放不会执行两次。

`plugin.commands.exec` 以进程内受信任调用者运行：仍会解析命令并向时间线追加 `action: command.exec` 的 `lifecycle` 事件，但不受 `ownerIds` 过滤。频道输入上，非空的合并 `ownerIds` 集合会把 `/plugins`、`/ws`、`/thread delete` 限制为列表中的发送者 id；其他命令仍可用。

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

### 替换可被替换的默认命令

两侧都要显式 opt-in：默认声明 `replaceable: true`，替换方把 `replaces` 设为自己的主名。

```ts
import type { Context } from "xacpx/plugin-api";

export default function fleetStatus(ctx: Context): void {
  ctx.commands.register(
    { name: "/status", description: "Fleet status", replaces: "/status" },
    () => "fleet: 3 online",
  );
}
```

内置命令里 `/status` 与 `/help`（均为只读）声明 opt-in，block 只能为自己注册的默认命令显式 opt-in；其它命令（包括管理类命令）都不能被替换。替换方必须同名、不得声明别名，也不得同时声明 `replaceable`。同一时刻只有一个替换方生效，`execute`、`plugin.commands.list` 与 `/help` 始终只看到一条。

被替换默认的 `ownerOnly` 在替换方整个生命周期内持续生效，与替换方自己的规则叠加。只有默认命令仍在加载时，卸载替换方才会回退到默认；若默认先停，命令直接消失，不会复活已停用的 handler。要恢复已停的默认，先停替换方再启默认。其余情况——`replaces` 指向别的命令、目标未注册或不可替换、声明别名、同时声明两个标志——均以 `duplicate-command` 拒绝且不注册任何东西。

### 按会话选择官方处理器

Web 输入框可以把单个会话钉回官方的 `/status` 处理器，而实例仍保留它的替换者。这复用现有的线程设置与 RPC，不新增 RPC，也不新增入参：

- 只影响精确的 `/status`，只用**一个键**：`settings.composer.commandDefaults["/status"] = "default"`。
- 写入用 `threads.update` 加 `expectedRevision`（现有 CAS），`composer` 里其它设置原样带回；不能用来选其它命令。
- 执行路径从本来就为鉴权做的 `threads.get` 读回里拿到这个偏好，因此调用方无权访问的线程无法指定处理器。
- 撤销就是删掉这个键。未设置、值不认识、指向别的命令、别的线程或官方默认已停，一律保持实例当前生效的处理器；不从描述或插件名字猜。
- 生效条目的 `ownerOnly` 与被替换默认命令的 `ownerOnly` 仍都在任何处理器运行前拦截。选官方只改变“谁执行”，不改变“按什么权限执行”。

`plugin.commands.list` 只给 `/status` 一行加可选 `executor`：有替换者生效时为 `"instance"`，跑的就是那个默认命令时为 `"official"`，该 `/status` 无法被钉（默认已不在运行）或其它命令则省略。该值取自内核里真实存活的条目，不看描述也不看插件名，并且是**实例事实**：钉回 `official` 的会话仍然报 `"instance"`。

兼容是单向的：请求形状不变，没有一行会丢键，旧客户端根本看不到某个新字段。因此缺失 `executor` 的含义是**未知**，而不是 `"official"`；旧客户端不展示切换入口，也不去猜。

### 列表行上的命令来源

由宿主挂载的插件注册的命令，行上带可选 `sourcePluginId`：注册该行生效处理器的插件 id。内核自带的内置命令省略该字段，早于该字段的守护进程返回的所有行也省略。

归属只来自宿主对“启动哪个插件”的记录：宿主每次启动发放一枚不透明令牌，令牌 → id 的映射留在宿主内部，读时按这个对象本身查。插件无法自报来源——`CommandSpec` 里没有这个字段，写在 spec 上的 `sourcePluginId` 会被忽略，插件自己 `extend` 出来的上下文属性也不能把这一行挪到别的插件名下。这是归属说明，不是隔离：插件与宿主同进程运行，属于可信代码，该字段只是描述性元数据，不构成边界。

该字段跟 `executor` 一样跟随生效行：插件握着 `/status`（或任何其它名字）的替换时，用户看到的那一行报的就是这个插件；停用后回到官方行，不带来源。宿主挂载的官方块也报自己的 id，只有内核内置命令不带标记。暂停/恢复无需特殊处理——停用的行消失，重新启用的插件以自身 id 重新注册。

早于该字段的客户端照旧渲染每一行，因此缺失表示**来源未知**，而不是“官方”。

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
