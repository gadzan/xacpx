# xacpx 插件开发参考

> 面向开发者的两类扩展面：**频道插件**（连接消息平台的 npm 包）与 **内核 block**（组合服务、RPC、命令、MCP 工具与 Thread 钩子的 Cordis 组件）。内核 block 还可以附带 **Web 工作台模块**，改造 UI 的任意区域。
> 用户向导请看 [docs/channel-management.md](./channel-management_zh.md)。

`xacpx` 有两层插件：

- **频道插件**是 npm 包，默认导出 `XacpxPlugin`，其中声明一个或多个 `ChannelPluginDefinition`。daemon 启动时读取 `~/.xacpx/config.json` 的 `plugins[]`，从 `~/.xacpx/plugins/node_modules/<plugin-name>` 动态 import，并注册频道工厂与 CLI provider。
- **内核 block** 是通过 `BootXacpxKernelOptions.plugins` 注册的 Cordis 组件。它们可以增加 RPC、Slash 命令、MCP 工具、服务、路由钩子与频道注册。生命周期由内核持有，Web 工作台可在运行时启停与配置。

增加一个消息平台时走频道路径；扩展工作台本身（自定义 RPC、命令、MCP 工具、路由策略）时走内核 block。

---

## 目录

- [谁应该看这份文档](#谁应该看这份文档)
- [内核 block：组合工作台](#内核-block组合工作台)
- [插件存储：隔离的 SQLite、KV 与文件](#插件存储-隔离的-sqlite、kv-与文件)
- [官方 Bot 乐高插件与 Thread 端口](#官方-bot-乐高插件与-thread-端口)
- [本地插件包与市场](#本地插件包与市场)
- [市场 RPC](#市场-rpc)
- [Web 资源托管](#web-资源托管)
- [Agent 造插件工具](#agent-造插件工具)
- [Web 工作台扩展宿主](#web-工作台扩展宿主)
- [动态 Thread kind 与安全降级](#动态-thread-kind-与安全降级)
- [快速开始：最小可运行频道插件](#快速开始最小可运行频道插件)
- [工程结构](#工程结构)
- [1. 插件入口：`XacpxPlugin`](#1-插件入口xacpxplugin)
- [2. 频道注册：`ChannelPluginDefinition`](#2-频道注册channelplugindefinition)
- [3. 频道工厂：`ChannelFactory`](#3-频道工厂channelfactory)
- [4. 频道运行时：`MessageChannelRuntime`](#4-频道运行时messagechannelruntime)
- [5. 启动上下文：`ChannelStartInput`](#5-启动上下文channelstartinput)
- [6. 出站配额：`OutboundQuota`](#6-出站配额outboundquota)
- [7. 应用日志：`AppLogger`](#7-应用日志applogger)
- [8. 旧编排回调](#8-旧编排回调)
- [9. 消费者锁：`ConsumerLock`](#9-消费者锁consumerlock)
- [10. CLI provider：`ChannelCliProvider`](#10-cli-providerchannelcliprovider)
- [11. CLI provider 辅助类型](#11-cli-provider-辅助类型)
- [12. 配置形态：`ChannelRuntimeConfig`](#12-配置形态channelruntimeconfig)
- [13. ChatKey 与 channelId 约定](#13-chatkey-与-channelid-约定)
- [14. 校验规则](#14-校验规则)
- [15. plugin doctor 诊断](#15-plugin-doctor-诊断)
- [16. 端到端生命周期](#16-端到端生命周期)
- [17. 发布契约](#17-发布契约)
- [18. 测试建议](#18-测试建议)
- [19. 参考实现](#19-参考实现)

---

## 谁应该看这份文档

- 想为 xacpx 增加消息频道（微信、飞书、Discord、Slack …）的开发者
- 想用服务、RPC 命名空间、命令、MCP 工具或路由策略扩展内核的开发者
- 想嵌入 xacpx 并注册自己 block 的团队

如果你只是消费方（安装并使用别人写好的频道），看 [docs/channel-management.md](./channel-management_zh.md) 就够了。

---

## 内核 block：组合工作台

内核是 Cordis 服务图。block 就是组件；构造函数接收 context 与可选 config，`static inject` 声明依赖的服务。通过 `ctx` 注册的一切都属于该组件的 fiber，block 被禁用或卸载时会自动销毁。

```ts
// src/my-block.ts
import {
  Context,
  Service,
  defineRpc,
  s,
  type KernelPluginDefinition,
} from "xacpx/plugin-api";

interface HelloConfig {
  greeting?: string;
}

class HelloBlock extends Service {
  static inject = ["rpc", "commands", "mcp"] as const;

  constructor(ctx: Context, private readonly config: HelloConfig = {}) {
    super(ctx, "hello");

    // 1. 类型化 RPC：plugin.<id>.<method>
    ctx.rpc.register(
      defineRpc(
        "plugin.hello.echo",
        "hello",
        s.object({ text: s.string().max(2_000) }),
        s.object({ text: s.string(), greeting: s.string() }),
      ),
      ({ text }) => ({
        text,
        greeting: this.config.greeting ?? "hello",
      }),
    );

    // 2. Slash 命令，Web 与所有频道共享。
    ctx.commands.register(
      { name: "/hello", description: "Say hello through the kernel block" },
      () => `${this.config.greeting ?? "hello"} from xacpx`,
    );

    // 3. 暴露给 Agent 的 MCP 工具。
    ctx.mcp.registerTool(
      {
        name: "hello_echo",
        description: "Echo text back with a greeting",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
      (input) => {
        const text = typeof input === "object" && input !== null && "text" in input
          ? String((input as { text: unknown }).text)
          : "";
        return { text, greeting: this.config.greeting ?? "hello" };
      },
    );

    // 4. 在路由前观察 Turn。
    ctx.on("thread/turn.before", (event) => {
      // 在这里做事；抛出异常会在创建 WorkItem 前中止 Turn。
      void event.threadId;
    });

    // 5. 通过优先级端口决定路由。优先级越高越先运行。
    const unregister = ctx.threads.routing.register((snapshot) => {
      if (!snapshot.text.includes("@codex")) return { kind: "pass" };
      const codex = snapshot.candidates.find((candidate) => candidate.agent === "codex");
      return codex
        ? { kind: "select", memberIds: [codex.memberId] }
        : { kind: "pass" };
    }, { priority: 100, pluginId: "hello" });
    ctx.effect(() => unregister, "hello-router");
  }
}

export const helloPlugin: KernelPluginDefinition = {
  id: "hello",
  name: "Hello block",
  version: "1.0.0",
  component: HelloBlock,
};
```

**路由优先级。** `ctx.threads.routing` 按优先级降序、插件 id、注册顺序运行提供者。优先级 `100` 的自定义提供者先于 Core 在 `0` 注册的旧版 `thread/route` 桥，也先于官方 `plugin-router` 的 `-1000`。第一个 `select` 或 `reject` 结束路由；`pass` 与 `void` 继续向下。`select` 必须从 `snapshot.candidates` 中选择至少一个成员，且不能重复；`reject` 会中止该 Turn 的路由。所有提供者都 pass 时，Core 优先使用 `requestedMemberIds`，否则按 lead 优先的成员顺序回退。模型、effort 与执行机器来自 Thread 的切换目标，不来自路由决策。`thread/route` 事件仍作为旧插件的兼容桥保留，新插件应使用端口，让优先级保持显式。

启动内核时注册定义（in-tree，或由嵌入方带入内核源码）：

```ts
// src/kernel/bootstrap.ts 或你的嵌入入口
import { bootXacpxKernel } from "./kernel/bootstrap.js";
import { helloPlugin } from "./my-block.js";

const kernel = await bootXacpxKernel({ plugins: [helloPlugin] });
```

这带来什么：

- `plugin.hello.echo` 可通过 `POST /api/rpc`、`POST /api/instances/:id/rpc` 与 Web 客户端调用。
- `/hello` 出现在 `/help` 与所有频道的命令提示中。
- `hello_echo` 出现在 `plugin.mcp.list`，供使用 xacpx MCP server 的 Agent 调用。
- 通过 `plugins.set` 或 Web `PluginsPanel` 禁用 block，会在一个 effect 中销毁它的 RPC、命令、工具与监听器。
- 同一套 `plugins.list` / `plugins.set` 契约驱动 Web 面板；启用时 config 会传给组件。

> 内核 block 可以在 in-tree 注册、由嵌入方注册，或通过插件中心从 npm / 本地目录安装。`plugins.list` / `plugins.set` 与 Web `PluginsPanel` 操作宿主注册表；内核不会直接扫描 `config.json` 寻找 block 定义。

### 插件存储：隔离的 SQLite、KV 与文件

每个插件都有独立存储根目录 `<stateDir>/plugin-data/<pluginId>/`。`<stateDir>` 就是 core home（当前安装为 `~/.xacpx`；已有 `~/.weacpx` 会在一次性迁移前继续使用）。请通过 `ctx.storage` 访问，不要打开核心数据库或其他插件的目录。宿主按需创建根目录，并在插件禁用、重载、替换、卸载或内核停止时关闭全部 SQLite/KV 句柄。持久数据在这些生命周期变化后仍保留在磁盘上。

| API | 行为 |
|---|---|
| `ctx.storage.pluginId`、`dataDir`、`ephemeral` | 标识所属插件、绝对数据目录，以及内核是否运行在临时测试模式。 |
| `openSqlite(name = "plugin")` | 打开 `<dataDir>/<name>.sqlite`。名称匹配 `^[a-z0-9][a-z0-9_-]{0,47}$`。Node 使用 `node:sqlite`，Bun 使用 `bun:sqlite`，并启用 WAL 与 `busy_timeout = 5000`。 |
| `db.exec`、`db.run`、`db.get`、`db.all` | 执行 SQL。`run` 返回 `void`；需要新插入主键时读取 `last_insert_rowid()`。 |
| `db.transaction(fn)` | `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`。回调必须同步，可以返回值。 |
| `kv` | 由 `_kv.sqlite` 支撑的小型 JSON KV：`get`、`set`、`delete`、`list(prefix?)`、`clear`。全部同步。 |
| `readJson(path)` / `writeJson(path, value)` | 读取 JSON 或原子替换 JSON 文件。`readJson` 遇到不存在的文件返回 `undefined`；`writeJson` 拒绝 `undefined`。 |
| `readFile` / `writeFile` / `remove` | `readFile` 返回 `Uint8Array`；写入会自动创建父目录。 |
| `resolve(relativePath)` | 校验并解析受限路径；拒绝绝对路径、盘符、反斜杠、NUL、空段/点段与符号链接逃逸。 |

#### 完整示例：带 SQLite、KV 与原子文件的 notes 插件

```text
my-notes/
  xacpx-plugin.json
  server.mjs
```

```json
{
  "id": "notes",
  "name": "Notes",
  "version": "0.1.0",
  "description": "Private notes with SQLite, KV, and atomic JSON",
  "server": "server.mjs"
}
```

```js
// server.mjs
import { defineRpc, s } from "xacpx/plugin-api";

const noteSchema = s.object({
  id: s.number(),
  body: s.string(),
  createdAt: s.string(),
});

const addRpc = defineRpc(
  "plugin.notes.add",
  "notes",
  s.object({ body: s.string().min(1).max(2_000) }),
  noteSchema,
);
const listRpc = defineRpc(
  "plugin.notes.list",
  "notes",
  s.object({ limit: s.number().optional() }),
  s.object({ notes: s.array(noteSchema).max(200) }),
);
const metaRpc = defineRpc(
  "plugin.notes.meta",
  "notes",
  s.object({}),
  s.object({ runs: s.number(), lastId: s.number() }),
);

export default function notesPlugin(ctx) {
  const db = ctx.storage.openSqlite("notes");
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  ctx.rpc.register(addRpc, ({ body }) => {
    const createdAt = new Date().toISOString();
    const id = db.transaction(() => {
      db.run("INSERT INTO notes(body, created_at) VALUES (?, ?)", [body, createdAt]);
      const row = db.get("SELECT last_insert_rowid() AS id");
      return Number(row.id);
    });
    ctx.storage.kv.set("notes:last-id", id);
    return { id, body, createdAt };
  });

  ctx.rpc.register(listRpc, ({ limit }) => ({
    notes: db.all(
      "SELECT id, body, created_at AS createdAt FROM notes ORDER BY id DESC LIMIT ?",
      [Math.min(Math.max(limit ?? 20, 1), 200)],
    ),
  }));

  ctx.rpc.register(metaRpc, async () => {
    const meta = (await ctx.storage.readJson("meta.json")) ?? { runs: 0 };
    const runs = Number(meta.runs ?? 0) + 1;
    await ctx.storage.writeJson("meta.json", { runs });
    await ctx.storage.writeFile("logs/last-run.txt", new Date().toISOString());
    return { runs, lastId: Number(ctx.storage.kv.get("notes:last-id") ?? 0) };
  });
}

notesPlugin.inject = ["rpc"];
```

安装并检查：

```bash
xacpx plugin install ./my-notes
xacpx plugin data notes
```

本示例导入 `xacpx/plugin-api`。在 `<stateDir>/plugins/local/<id>` 下由脚手架创建的插件会通过 Plugin Host shim 解析；放在其他目录时，需要该目录的 Node 解析路径能看到 `xacpx`。

从 Web 客户端或任意频道调用：

```js
const { id } = await client.rpc("plugin.notes.add", { body: "first note" });
const { notes } = await client.rpc("plugin.notes.list", { limit: 20 });
```

SQLite、KV 与文件是三套独立存储，不要尝试与核心数据库做跨库事务。`db.transaction` 只覆盖单个插件 SQLite 文件。内存内核使用临时存储，不会写入真实 core home。

停用、重载、替换或卸载插件都会关闭 SQLite 与 KV 句柄。Windows 上正是这一点避免了更新或删除源码目录时的 `EBUSY`。持久数据会保留；卸载插件默认留下数据。

可通过 CLI 检查或显式清除插件数据：

```bash
xacpx plugin data <id>                 # 路径、是否存在、文件数与字节数
xacpx plugin remove <id> --purge-data  # 取消注册并删除私有数据目录
xacpx plugin remove <id> --purge --purge-data  # 同时删除本地源码
```

`--purge` 删除本地插件源码目录；`--purge-data` 删除运行时数据。如果 daemon 无法卸载插件，CLI 会保留数据并提示先停止 daemon 再重试。只有确定要彻底丢弃插件时才同时使用两者。

### 官方 Bot 乐高插件与 Thread 端口

内核将五个官方 Bot 乐高插件作为普通 Plugin Host 条目挂载，默认全部启用。可在插件中心或通过 `plugins.set` 启停：

```js
await client.rpc("plugins.set", { pluginId: "plugin-memory", enabled: false });
```

| 插件 id | RPC 前缀 | 职责 |
|---|---|---|
| `plugin-router` | 无 | 默认路由提供者，以回退优先级 `-1000` 注册；停用后仍保留 Core 的中立成员回退。 |
| `plugin-persona-bot` | `plugin.persona_bot.*` | 人设预设、Direct Thread 创建，以及 Turn 前有界的人设注入。 |
| `plugin-memory` | `plugin.memory.*` | 有界记忆快照、状态查询，以及完成尝试后单调推进的成员级游标。 |
| `plugin-group` | `plugin.group.*` | 群组模板与群组创建，包括成员、角色和策略。 |
| `plugin-topic` | `plugin.topic.*` | 从父 Thread 创建 Topic，包括成员继承与可选交接上下文。 |

这五个 ID 受市场保护。插件中心、`plugin.market.install` 与 `plugin.market.uninstall` 会以 `builtin-plugin-protected` 拒绝它们；请用 `plugins.set` 停用，或发布一个路由优先级更高的新 ID。不要为了改 Bot 行为去 fork 内核。

新 ID 也是 Agent 现场重写 Bot 的路径：让它在 Direct Thread 中生成 block，用 `plugin_install_local` 以新 id 安装、启用、测试，并保留官方插件作为回滚。Agent 不能通过市场安装或卸载官方 ID，因此一次造插件流程不会毁掉内置行为。

#### 团队模式插件与目标执行项目

`plugin-team-mode` 是官方默认启用的 Plugin Host 条目（RPC 前缀 `plugin.team.*`；可用 `plugins.set({ pluginId: "plugin-team-mode", enabled: false })` 停用）。它负责团队目标、角色/计划与宿主专用执行服务；新的可信计划批次写入后会异步触发该服务（宿主可显式关闭）。它自身不注册 MCP 工具（受限团队计划工具属于计划协调器）。满足条件的公共项目 Lead 会话默认就绪（`teamMode !== false`，零开关）；只有显式 `settings.teamMode: false` 才收回工具并关闭写入。可选 `thread.settings.teamRoster`（最多 8 项 `{ id, title, responsibility, templateId?, memberId? }`，复用 team-plan 的 ID/长度/纯数据校验）只作为简洁成员表注入 Lead 的每轮临时上下文，绝不写入对话正文、会话记录、目标或日志。落库角色时优先采用名单中显式且合法的 `memberId` 绑定（`ensureGoal` 重新校验已启用非 observer 成员，项目/cwd/权限门禁照旧严格）；非法绑定被丢弃。

- `plugin.team.goal.ensure { instanceId, leadThreadId, goalKey, title?, workspaceId?, roles? }` 返回 `{ goal, created }`。目标 ID 由 `(instanceId, leadThreadId, goalKey)` 派生；同键重复提交返回已保存的目标、角色、执行项目与会话（`created: false`），重启后亦然；同名但不同键是另一个目标。对已有目标显式传入不同的 `workspaceId` 会以 `goal-project-conflict` 拒绝。
- `plugin.team.goal.get { instanceId, goalId }` 返回 `{ goal }`；`plugin.team.goal.list { instanceId, leadThreadId?, limit? }` 返回 `{ goals }`。
- `plugin.team.templates.list { instanceId }` 返回内置角色模板 `templates`（`developer`、`reviewer`、`tester`、`researcher`、`designer`、`release`，含双语 `name`/`title`/`description`/`responsibility` 与 `readOnly`）与预设队形 `presets`（`standard-dev`：developer+reviewer+tester；`fast-pair`：developer+reviewer，各带 `roleIds` 与详细 `roles`）。`reviewer` 的 `readOnly: true` 是给 Lead 的角色职责指引与模板元数据，不是独立的权限沙箱或降权：实际执行权限仍由宿主线程与运行时策略控制。`roles` 与 `formations` 为对应别名；仅限本地实例且不产生写入。
- `plugin.team.goal.progress { instanceId, goalId }` 返回 `{ progress: { goalId, batches: [...] } }`。批次按不透明的 `batchSeq` 排序，只含 `status`（`planned` / `running` / `completed` / `failed`）、`submittedAt`、每任务 `status` 与有界 `resultSummary`/`error`，以及批次 `reportStatus`（`pending` / `reported` / `unreturned` 及 outcome/reason）。它不写状态，省略 `leadThreadId`、`goalKey`、`title` 与批次 `source`，确保真实 Lead/内部线程与 turn id 绝不出现，并脱敏摘要中疑似凭据文本，重启后保持一致。批次按宿主侧可信计划来源相互独立：不同批次的就绪任务可在 scheduler/队列并发运行（同一成员/线程仍串行），失败、依赖摘要与报告绝不跨批混淆。
- `plugin.team.task.cancel { instanceId, goalId, batchSeq, taskId }` 取消运行/派发中任务的活动 scheduler/runtime attempt（保留带引擎后缀的会话标识），以 `cancelled-by-user` 标记失败，阻断尚未完成的下游依赖并收口批次报告；对已终态任务幂等返回当前状态（`cancelled: false`）。
- `plugin.team.task.retry { instanceId, goalId, batchSeq, taskId, note?, requestId }` 返回 `{ goalId, batchSeq, taskId, tasks, started: true }`，将任意已结算任务（`failed`，或由用户主动打回重做的 `succeeded` 任务）及该批次中依赖它的传递下游组成新的可信批次。仍在运行/派发中（`task-running`）、`blocked` 或尚未执行（`task-not-retryable`）的任务不接受。写入前严格复核本地实例、本地 Lead 线程唯一合格 Lead、有效 `approve-all` 与公共项目权限。按 `(instanceId, requestId)` 使用持久化 `team_task_retries` 回执幂等（参数不同以 `retry-request-conflict` 拒绝），绝不破坏原批次历史；可选 `note` 有界防注入（最多 500 字，控制字符折叠为空格，拒绝凭据），仅作为带引号边界的非授权重试上下文注入目标任务。新批次来源为 `retry:<goalId>:<batchSeq>:<taskId>:<runId>`，报告回投当前唯一合格 Lead。
- `team.submit_plan`（宿主绑定的 MCP 工具，不是公共 RPC）只接收数据：角色、分配、依赖与回显的当轮标记。工具说明要求仅对真正需要多角色/多步骤拆解的任务调用；简单问答与单步请求应直接回答，避免日常对话开销。它绝不选择调用者身份、权限或路由。宿主按会话的团队执行策略自动派发已记录的计划批次并将报告返回 Lead；工具回执只确认计划已记录。
- `goal.executionWorkspaceId` 按目标以 `NOT NULL` 持久保存。公共 Lead 项目继承自 Lead Thread；私有 Bot Lead 可显式传入公共 `workspaceId`。服务端按实际工作区和原 session 权限边界核准，绝不从路径、linkedWorkspaces、列表首项、模型输入或文本推断。私有 Lead 未选择项目时，自动补齐角色仍以 `dedicated-workspace-restricted` 拒绝；简单目标无需选择。
- 角色是显式结构化记录。手工绑定只接受同一 Lead Thread 下显式、已启用、非 observer 的成员；绝不由标题、`@` 文本或父 Thread 猜测身份。未手工绑定的角色各自在 `goal.executionWorkspaceId` 创建一个内部执行会话（`usage: "team-internal"`）；这些会话不会出现在默认 `threads.list` 与 relay 终端目录投影中。手工成员不会因此获得执行项目权限。

计划批次只有三条可信宿主来源：实时 Lead 工具 `team.submit_plan`（`source: "turn:<turnId>"`，按该批 `turnId`/`attemptId` 归因回投）、已存流程的一键运行 `plugin.team.flow.run`（`source: "flow:<flowId>:<runId>"`，经宿主门禁校验并回投至目标线程当前唯一合格 Lead，不伪造 `turnId`/`attemptId`）与用户重试 `plugin.team.task.retry`（`source: "retry:<goalId>:<batchSeq>:<taskId>:<runId>"`，经宿主门禁校验并回投当前唯一合格 Lead）。任何模型或工具参数都不能自选来源。

派发前逐任务重新校验项目访问、本地执行、目标资格与 unrestricted 权限。协调器提交新的可信计划批次后，宿主在事务提交后异步触发执行服务，不阻塞计划工具返回；默认 kernel 启动/`buildApp` 为实时 Lead 计划写入启用该闭环，仅测存储的单测显式传入 `teamExecution: { autoExecute: false }`（显式 `plugin.team.flow.run` 与 `plugin.team.task.retry` 不受该开关影响，仍始终派发）。任务运行与报告按 `(goalId, plan.source)` 隔离并使用带批次区分的幂等键；依赖摘要与失败阻断限定在同批次内，任务提示与报告使用该批次 `team_plan_batch_roles` 快照中的标题/职责，成员与执行绑定仍取目标角色；取消任务先以 `cancelled-by-user` 结算失败，再取消运行 attempt，使下游阻断与批次报告恰好收口一次；每批报告按自身来源重新校验发起者：`turn:*` 批次校验该批 `turnId`/`attemptId`，`flow:*` 与 `retry:*` 批次回投至目标线程当前唯一合格 Lead。

#### 已保存团队流程（Saved team flows）

已保存团队流程是可复用的团队工作流模板，直接复用现有团队目标、计划批次与宿主执行服务，不引入第二套调度器。按实例保存在 `team_flows`（`flow_id`、`instance_id`、`name`、`description`、`execution_workspace_id`、`roles_json`、`tasks_json`、`version`、`created_at`、`updated_at`、`last_run_at`、`last_goal_id`、`last_batch_seq`），运行回执持久化在 `team_flow_runs`。校验复用严格的 `team-plan` 边界：最多 8 个角色、64 个任务、每任务 32 个依赖，角色引用必须有效，禁止自依赖与环。保存的角色/任务只含数据，绝不包含凭据、成员绑定、线程或 turn 标识。计划批次只有三条可信宿主来源：实时 Lead 的 `team.submit_plan`（`turn:<turnId>`）、`plugin.team.flow.run`（`flow:<flowId>:<runId>`）与 `plugin.team.task.retry`（`retry:<goalId>:<batchSeq>:<taskId>:<runId>`）；三者复用同一条可信写入、目标与批次执行路径。

- `plugin.team.flow.save { instanceId, flowId?, name, description?, workspaceId?, fromGoalId?, batchSeq?, roles?, tasks? }` 返回 `{ flow }`。传 `fromGoalId` 时从某个已记录目标的计划批次快照提取角色、含 `dependsOn` 的任务以及目标的 `executionWorkspaceId`（默认最新批次，也可指定 `batchSeq`），只保存规范数据字段。传 `roles` + `tasks` 时直接保存结构化 DAG。混合来源、`fromGoalId` 搭配 `workspaceId`、或没有 `fromGoalId` 却传 `batchSeq` 会以 `flow-source-conflict` 拒绝。非空 `workspaceId`（以及更新已有流程时省略而保留的工作区）必须是已注册公开项目且普通 session 可用，私有或非法项目在任何写入前失败。对已有流程做结构化更新时，显式传入 `workspaceId: null` 可清空已失效、非法或变私有的 `executionWorkspaceId`，无需删除并重建流程。未传 `flowId` 时生成新流程且 `version: 1`；传入同实例已有 `flowId` 时更新并递增 `version`，保留 `createdAt` 与最近运行字段。即使后续修改或删除流程，历史目标/报告仍保留。
- `plugin.team.flow.list { instanceId }` 返回实例内摘要（`flowId`、`name`、`description`、`roleCount`、`taskCount`、`version`、`updatedAt`、`lastRunAt`、`lastRunStatus`），不含目标、线程、成员或 turn 标识。`plugin.team.flow.get { instanceId, flowId }` 返回 `{ flow }`（完整角色/任务与元数据）；`plugin.team.flow.delete { instanceId, flowId }` 只删除本实例流程并返回 `{ ok: true, deleted: true }`，不影响已执行的目标、批次、任务运行与报告。
- `plugin.team.flow.run { instanceId, flowId, leadThreadId, workspaceId?, requestId }` 返回 `{ flowId, goalId, batchSeq, started: true }`。任何写入前执行与实时 Lead 规划一致的安全门禁：本地实例与目标、已存在本地 `leadThreadId` 且恰好一个已启用且合格 Lead、Lead 有效权限为 unrestricted（`approve-all`），并按显式 `workspaceId` → 保存的 `executionWorkspaceId` → `resolveTeamPlanWorkspace` 的优先级解析执行项目。私有、失效或未授权项目 fail-closed，零写入零派发。`flow.run` 是用户显式触发的一次性运行：点击运行本身即为显式 opt-in，不要求会话提前开启团队模式，且提交后始终派发其记录的批次，不受宿主 `teamExecution: { autoExecute: false }` 影响（该开关只关闭实时 Lead 计划写入后的自动派发）。上述本地实例、本地线程、唯一合格 Lead、`approve-all` 与非私有项目门禁仍严格强制。运行按 `(instanceId, requestId)` 幂等：相同参数重放返回同一 `{ goalId, batchSeq }` 且不重复派发；同 `requestId` 但流程、Lead 线程或显式工作区不同会以 `flow-run-conflict` 拒绝。新运行以内部来源 `flow:<flowId>:<runId>` 记录可信计划批次，复用 `ensureGoal`/`appendPlan`（含自动角色内部线程），提交后异步调用 `TeamExecutionService.advance(goalId)`，不阻塞 RPC。该批次与其他计划批次一样隔离并携带依赖摘要；报告安全回投给该 Lead 线程当前唯一合格 Lead，无需伪造 `turnId`/`attemptId`。进度通过 `plugin.team.goal.progress` 查询，只以不透明 `batchSeq` 标识，不泄漏内部线程、turn、成员或流程标识。

#### 运行回执插件

`plugin-run-receipts` 是官方默认启用的 Plugin Host 条目（RPC 前缀 `plugin.run-receipts.*`；可用 `plugins.set` 停用）。首片只记录已验证团队目标下的固定项目测试结果，不是通用工作流引擎，不注册 MCP 工具或调度器。生产环境尚未接入测试 provider，因此运行会以 `provider-unavailable` 拒绝，不会执行用户项目也不会报绿。

- `plugin.run-receipts.run { instanceId, goalId, stepKey? }` 返回 `{ receipt, report? }`；`get { instanceId, runId }` 返回 `{ receipt, reports }`；`list { instanceId, goalId, stepKey?, limit? }` 返回 `{ receipts }`；`report.get { instanceId, runId, name? }` 返回 `{ reports }`。
- 只接受固定的项目测试步骤：默认 `verify`，或宿主通过 `runReceipts.stepKey` 固定的唯一名称。客户端传入 `deploy` 等其他步骤会以 `unsupported-step` 拒绝；不声称验证了具体派单步骤。
- 测试仅通过宿主注入的 `runReceipts.provider` 执行，插件自身不启动 shell，也不接受客户端或 Agent 传入的命令、路径、退出码、提交或报告。运行时从团队契约读取目标持久化的 `executionWorkspaceId`，并每次都重新按原 session 权限核对该工作区，绝不回退到 Lead 私有工作区。目标缺失、执行项目缺失/失效/私有、Lead 已归档或团队插件不可用时，都在调用 provider 前拒绝。宿主注入的 `verifyTask` 同样按真实 workspace 行与该权限边界核准。
- Provider 返回 `{ exitCode, output, before: { head, dirty }, after: { head, dirty } }`，前后快照由宿主在固定测试命令执行前后立即采样。仅当两端都是完整 SHA、两端均干净、两端提交相同且退出码为 0 时才 `passed`；干净且提交相同的非零退出为 `failed`；版本未知或非法、运行中切换提交、期间任一时刻脏树、结果形状非法或 provider 异常均 `uncovered`。测试中修改受跟踪文件或切到另一个提交后仍 exit 0 也绝不会变绿。
- 每次运行拥有独立回执与按运行 ID 不可覆盖的报告快照；后续运行修改同名报告不会覆盖旧版，旧版仍可按原运行 ID 读回。报告内容有上限并带 `truncated` 标记。
- `list`、`get`、`report.get` 是按实例、目标与运行 ID 的只读历史：Lead 归档、团队插件离线或目标当前不可执行时仍可读取，跨实例请求仍被拒绝。`run` 单独校验当前目标、执行项目和执行授权。

#### 它组合的核心，而不是替换核心

一个 SQLite 数据库仍然拥有全部 Thread。九张核心表是 `workspaces`、`threads`、`profiles`、`members`、`turns`、`work_items`、`attempts`、`events`、`receipts`；公开接口仍是 44 个 Schema 类型化 Core RPC。

崩溃恢复由数据库约束，而不是插件：

- claim 携带 owner、lease 截止时间与 attempt generation；过期 generation 会被拒绝。
- 部分唯一索引保证每个 work item 最多只有一个存活 attempt（`pending`、`claimed` 或 `started`）。崩溃不会制造第二个存活 attempt。
- 重启后回收过期 claim，只重新排队非终态工作；已完成工作不会重放。
- `receipts` 以 `(scope, source, request_id)` 为键，重试提交保持幂等。

插件拆分是在这些行之上增加行为，不会建立第二套会话存储，也不会重编号已有 Thread、Turn 或事件。九表 Schema 使用 `CREATE TABLE IF NOT EXISTS` 创建，已有安装保留 Thread 身份与序列历史。

#### 端口 1：路由，优先级高者先运行

`ctx.threads.routing.register(handler, { priority?, pluginId? })` 返回取消注册函数。提供者按优先级降序、插件 id、注册顺序运行。Core 在 `0` 注册旧版 `thread/route` 桥；`plugin-router` 注册在 `-1000`。

handler 收到一个在事务内构建的只读快照：`threadId`、`turnId`、`kind`、`clearEpoch`、`threadRevision`、`turnRevision`、`text`、`policy`、`target`、`requestedMemberIds` 与 `candidates`（`memberId`、`profileId`、`name`、`agent`、`role`）。决策有三种：

- `{ kind: "select", memberIds }`：用这些成员结束路由。必须来自 `snapshot.candidates`，非空且不重复。
- `{ kind: "reject", reason }`：中止该 Turn 的路由。
- `{ kind: "pass" }` 或 `undefined`：交给下一个提供者。

完整的高优先级 router：

```js
// 插件 id 为 "my-router" 的 server.mjs
export default function myRouter(ctx) {
  const unregister = ctx.threads.routing.register((snapshot) => {
    if (snapshot.text.startsWith("/reject")) {
      return { kind: "reject", reason: "this Thread is paused" };
    }

    if (snapshot.text.includes("@reviewer")) {
      const reviewer = snapshot.candidates.find(
        (candidate) => candidate.agent === "claude" && candidate.role === "member",
      );
      if (reviewer) return { kind: "select", memberIds: [reviewer.memberId] };
    }

    return { kind: "pass" };
  }, { priority: 100, pluginId: "my-router" });

  ctx.effect(() => unregister, "my-router");
}

myRouter.inject = ["threads"];
```

优先级 `100` 会先于 Core 的旧版桥与 `plugin-router` 运行。返回 `pass` 时官方 router 继续负责。要完全替换官方 router，对你负责的 Thread 始终返回 `select` 或 `reject`，或用 `plugins.set` 停用 `plugin-router`。

#### 端口 2：人设与记忆钩子

`thread/turn.before` 在用户消息已存储、提供者请求构建前运行。它收到可变的 `input.text`、不可变的持久化 `event.profile` 与 `annotations`。改写 `input.text` 只改变提供者看到的内容；原始 message 事件保持不变。运行时把提供者文本写入 attempt 的 run snapshot，因此重放与重试使用同一份注入文本。

`ctx.threads.memory.snapshot(scope, limit)` 返回该 attempt 成员的 `{ cursor, throughSeq, events }`。`limit` 最多 200 个事件。`advance({ scope, expectedCursor, throughSeq })` 是单调 compare-and-set，返回 `"advanced"`、`"unchanged"` 或 `"stale"`；只有已完成的 attempt 能推进游标。

下面这个完整 block 会替换官方 persona 与 memory 行为。先停用 `plugin-persona-bot` 与 `plugin-memory`，否则两套 block 会重复注入并同时推进同一个游标。

```js
// 插件 id 为 "persona-memory" 的 server.mjs
const MAX_HOOK_TEXT = 200_000;
const MAX_MEMORY_CHARS = 4_000;

function messageLine(event) {
  const payload = event.payload && typeof event.payload === "object" ? event.payload : {};
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text) return undefined;
  return `${event.actor}: ${text.slice(0, 500)}`;
}

export default function personaMemory(ctx) {
  const pending = new Map();

  ctx.on("thread/turn.before", (event) => {
    const original = event.input.text;
    const persona = event.profile.instructions?.trim();

    if (persona) {
      const header = `[BOT PERSONA — ${event.profile.name}]\n`;
      const footer = "\n[END BOT PERSONA]\n\n";
      const room = MAX_HOOK_TEXT - original.length - header.length - footer.length;
      if (room > 0) {
        event.input.text = `${header}${persona.slice(0, room)}${footer}${event.input.text}`;
        event.annotations.personaInjected = true;
        event.annotations.personaProfileId = event.profile.id;
      }
    }

    let snapshot;
    try {
      snapshot = ctx.threads.memory.snapshot(event, 50);
    } catch {
      return;
    }

    const priorEvents = snapshot.events.filter((entry) => entry.turnId !== event.turnId);
    if (priorEvents.length === 0) return;

    const lines = priorEvents
      .filter((entry) => entry.kind === "message")
      .map(messageLine)
      .filter(Boolean)
      .slice(-20);

    if (lines.length > 0) {
      const block = `[THREAD MEMORY]\n${lines.join("\n").slice(-MAX_MEMORY_CHARS)}\n[END THREAD MEMORY]\n\n`;
      if (event.input.text.length + block.length <= MAX_HOOK_TEXT) {
        event.input.text = block + event.input.text;
        event.annotations.memoryCursor = snapshot.cursor;
        event.annotations.memoryThroughSeq = priorEvents.at(-1).seq;
      }
    }

    const throughSeq = priorEvents.at(-1).seq;
    pending.set(event.attemptId, {
      scope: event,
      expectedCursor: snapshot.cursor,
      throughSeq,
    });
  });

  ctx.on("thread/after-turn", (event) => {
    const bound = pending.get(event.attemptId);
    if (!bound) return;
    pending.delete(event.attemptId);
    if (event.status !== "completed") return;

    const outcome = ctx.threads.memory.advance(bound);
    if (outcome === "stale") {
      // 清空、更新的游标或失败尝试赢了竞争。不要盲目重试。
      return;
    }
  });

  ctx.effect(() => () => pending.clear(), "persona-memory");
}

personaMemory.inject = ["threads"];
```

避免常见错误的要点：

- 只有 completed attempt 推进记忆。`cancelled`、`failed` 与 `indeterminate` 保持游标不变。
- `throughSeq` 必须是同一 Thread 内真实存在的事件序列，且不能倒退。使用最后一条先前事件是安全的；盲用 `snapshot.throughSeq` 可能把当前 Turn 的事件也算进去。
- `annotations` 是诊断元数据，不是持久化用户消息。它们出现在 run snapshot 中，便于审计 prompt 构建。
- `threads.clear`、更新的 attempt 或竞争的记忆插件都可能让结果变成 `stale`。不要循环重试。
- 如果 prompt 已满、无法注入记忆块，游标仍会推进。否则路由与生命周期事件可能挤占 200 条快照窗口，让旧消息永远读不到。

#### 端口 3：原子创建 Bot、Group 与 Topic

`ctx.threads.creation.createBundle(input)` 在一个事务中创建 Thread 行、workspace、每个成员 profile 与初始事件。任一步抛错都不会留下半成品。输入为：

```ts
type CreateThreadBundleInput = {
  ownerInstanceId: string;
  thread: {
    kind: "session" | "direct" | "group" | "topic";
    title: string;
    parentThreadId?: string;   // topic 必填
    policy?: ThreadPolicy;
    executionInstanceId?: string;
    executionDriver?: string;
  };
  workspace: { id: string } | { ensure: CreateWorkspaceInput };
  members: Array<{
    profile: { profileId: string } | { ensure: Omit<CreateProfileInput, "workspaceId"> };
    role: string;
  }>;
};
```

完整的工厂插件，每种 Thread 一个 RPC：

```js
// 插件 id 为 "bot-factory" 的 server.mjs
import { defineRpc, s } from "xacpx/plugin-api";

const memberSchema = s.object({
  profileId: s.string().min(1).max(200).optional(),
  name: s.string().min(1).max(200).optional(),
  agent: s.string().min(1).max(100).optional(),
  role: s.enum("lead", "member", "observer").optional(),
  instructions: s.string().max(20_000).optional(),
});
const output = s.object({
  threadId: s.string(),
  memberIds: s.array(s.string()).max(16),
  seq: s.number(),
});
const botRpc = defineRpc(
  "plugin.bot_factory.bot",
  "bot-factory",
  s.object({
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    member: memberSchema,
  }),
  output,
);
const groupRpc = defineRpc(
  "plugin.bot_factory.group",
  "bot-factory",
  s.object({
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    members: s.array(memberSchema).min(2).max(16),
  }),
  output,
);
const topicRpc = defineRpc(
  "plugin.bot_factory.topic",
  "bot-factory",
  s.object({
    parentThreadId: s.string().min(1).max(200),
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    members: s.array(memberSchema).max(16).optional(),
  }),
  output,
);

function profileRef(member) {
  if (member.profileId) return { profileId: member.profileId };
  if (!member.name || !member.agent) {
    throw new Error("member requires profileId or name and agent");
  }
  return {
    ensure: {
      name: member.name,
      agent: member.agent,
      driver: member.agent,
      ...(member.instructions ? { instructions: member.instructions } : {}),
    },
  };
}

function withLead(members) {
  if (members.length === 0) throw new Error("at least one member is required");
  const hasLead = members.some((member) => member.role === "lead");
  const fallback = members.findIndex((member) => member.role === undefined);
  return members.map((member, index) => ({
    profile: profileRef(member),
    role: member.role ?? (!hasLead && index === fallback ? "lead" : "member"),
  }));
}

export default function botFactory(ctx) {
  const instanceId = ctx.threads.instanceId ?? "local";

  function workspaceRef(workspaceId) {
    if (workspaceId) return { id: workspaceId };
    return {
      ensure: {
        id: `ws_${instanceId}`,
        name: `ws_${instanceId}`,
        path: process.cwd(),
        kind: "registered",
        executionInstanceId: instanceId,
      },
    };
  }

  function create(input) {
    const bundle = ctx.threads.creation.createBundle(input);
    return {
      threadId: bundle.thread.id,
      memberIds: bundle.members.map((member) => member.id),
      seq: bundle.event.seq,
    };
  }

  ctx.rpc.register(botRpc, (input) => create({
    ownerInstanceId: instanceId,
    thread: { kind: "direct", title: input.title ?? "Bot" },
    workspace: workspaceRef(input.workspaceId),
    members: withLead([input.member]),
  }));

  ctx.rpc.register(groupRpc, (input) => create({
    ownerInstanceId: instanceId,
    thread: {
      kind: "group",
      title: input.title ?? "Group",
      policy: { routing: "automatic", collaboration: "roundtable", memory: "on" },
    },
    workspace: workspaceRef(input.workspaceId),
    members: withLead(input.members),
  }));

  ctx.rpc.register(topicRpc, async (input) => {
    const parent = await ctx.rpc.dispatch("threads.get", {
      instanceId,
      threadId: input.parentThreadId,
    });

    const members = input.members?.length
      ? withLead(input.members)
      : (await ctx.rpc.dispatch("participants.list", {
        instanceId,
        threadId: input.parentThreadId,
      })).members
        .filter((member) => member.enabled)
        .map((member) => ({ profile: { profileId: member.profileId }, role: member.role }));

    if (members.length === 0) throw new Error("parent Thread has no members");

    return create({
      ownerInstanceId: instanceId,
      thread: {
        kind: "topic",
        title: input.title ?? "Topic",
        parentThreadId: input.parentThreadId,
      },
      workspace: workspaceRef(input.workspaceId ?? parent.thread.workspaceId),
      members,
    });
  });
}

botFactory.inject = ["rpc", "threads"];
```

工厂返回稳定 ID，而不是把内部行重新塑造成 RPC DTO。调用后刷新 `threads.list` 或 `threads.timeline.get`。官方插件还会把返回事件发布为 `thread.event` 做实时扇出；发布是独立步骤，永远不属于该事务。

Topic 必须有 `parentThreadId`。省略 `members` 时，本示例通过公开的 `participants.list` 继承父 Thread 的已启用成员。要替换官方 Persona/Group/Topic 行为，停用对应插件并沿用同名 RPC，或使用自己的新插件 id 与前缀。

---

## 本地插件包与市场

本地工作台插件就是一个根目录包含 `xacpx-plugin.json` 的目录。插件中心、`plugin.market.*` RPC 与 Agent 造插件工具使用同一份清单契约。

```json
{
  "id": "pomodoro",
  "name": "Pomodoro",
  "version": "0.1.0",
  "description": "A focus timer in the top bar",
  "server": "server.mjs",
  "web": "web.js",
  "style": "style.css",
  "configSchema": { "type": "object", "properties": {} }
}
```

| 字段 | 必填 | 契约 |
|---|---|---|
| `id` | 是 | 匹配 `^[a-z0-9][a-z0-9-]{0,47}$`，也是注册表键。 |
| `name`、`version` | 是 | 非空显示名与版本号。 |
| `description` | 否 | 插件市场中的简短说明。 |
| `server` | 否 | Cordis 组件的相对路径；不写时 npm 包使用自己的入口。 |
| `web` | 否 | 工作台扩展宿主加载的相对 ESM 路径。 |
| `style` | 否 | 随 Web 模块加载的可选样式表。 |
| `configSchema` | 否 | 插件中心渲染配置表单用的 JSON Schema。 |

`server`、`web`、`style` 必须是相对路径，不能包含 `.` / `..`、反斜杠或绝对路径。市场会 realpath 插件根目录，并拒绝绝对路径与点段清单路径；Agent 安装工具还会对每个声明目标逐个 realpath，拒绝解析到根目录之外的符号链接。

已安装记录保存在 `<xacpxHome>/plugins/registry.json`（`schemaVersion: 1`，按插件 id 索引）。CLI 与插件中心读写同一份记录，因此 `xacpx plugin list`、`disable`、`remove` 可以在工作台白屏或守护进程停止时完成急救。

### 市场 RPC

插件中心使用四个内置 RPC。它们都接受可选的 `instanceId` 用于远程工作台路由，并返回统一的已安装插件结构（`id`、`name`、`version`、`enabled`、`hasServer`、`hasWebUi`、`webAssetUrl`、`styleAssetUrl`、`webRevision`、`configSchema`、`loadError`）。

| RPC | 输入 | 结果 |
|---|---|---|
| `plugin.market.catalog` | `{ instanceId? }` | `{ plugins: [...] }`，包含已安装记录与官方目录条目。 |
| `plugin.market.install` | `{ kind: "npm", spec, enable? }` 或 `{ kind: "local", path, enable? }`（也接受嵌套 `source`） | `{ plugin }`。校验、安装、挂载并发布 `plugin.changed`。 |
| `plugin.market.reload` | `{ pluginId }` | `{ plugin }`。重新读取清单、导入新 revision、重新挂载并递增 `webRevision`。 |
| `plugin.market.uninstall` | `{ pluginId, purgeFiles? }` | `{ pluginId, uninstalled: true }`。取消注册；npm 包会被移除，本地源目录仅在 `purgeFiles` 为 true 时删除。 |

安装失败会把注册表回滚到上一条记录并恢复上一个组件。重载失败会记录 `loadError` 并保留上一个 revision。本地卸载拒绝删除插件主目录本身。

### Web 资源托管

市场只托管插件的公开 Web 资源，拒绝目录穿越，单文件上限 16 MB。允许的扩展名包括 `.js`、`.mjs`、`.css`、`.html`、`.json`、`.svg`、图片、字体与 source map。

| 入口 | 路由 |
|---|---|
| 本地工作台 | `GET /api/plugins/:pluginId/web/*?v=<webRevision>` |
| Relay 远程工作台 | `GET /api/instances/:instanceId/plugins/:pluginId/web/*?v=<webRevision>` |

本地路由由 Web 频道注册，并通过内核 RPC gateway 解析资源。Relay 会把 catalog、install、reload 响应中的 `webAssetUrl` / `styleAssetUrl` 改写为实例级路由，再转发给拥有该插件的实例。路径会先解码，拒绝绝对路径、点段与反斜杠，realpath 后限制在插件根目录内，并且只能访问 Web 入口目录或声明的 `style` 文件。

### Agent 造插件工具

挂载插件创作 block 后，Agent 会获得六个 MCP 工具。工作台的 **Create a plugin with Agent** 快捷入口会打开一个引导 Thread，按顺序使用它们。

| 工具 | 作用 |
|---|---|
| `plugin_sdk_docs` | 返回精简的清单、Web SDK、20 个 Slot 与服务端示例。 |
| `plugin_scaffold` | 写入模板。默认 `includeWeb: true`、`includeServer: true`、`includeStyle: false`；未指定 `targetDir` 时写入 `<xacpxHome>/plugins/local/<id>`。 |
| `plugin_install_local` | 校验本地目录并热安装；`enable` 默认 true。 |
| `plugin_reload` | 重新导入已安装插件并递增 Web revision。 |
| `plugin_uninstall` | 卸载插件；`purgeFiles` 可选择删除本地源目录。 |
| `plugin_list` | 返回已安装插件与官方目录。 |

`plugin_install_local` 接收目录，不接收单个文件。它会 realpath 根目录，要求存在 `xacpx-plugin.json`，校验 `id`、`name`、`version` 与每个声明的文件路径，再对 `server`、`web`、`style` 目标逐个 realpath。符号链接解析到插件根目录之外、文件缺失、把目录当文件、绝对路径或点段路径，都会在调用市场前以 `plugin-file-outside-root`、`missing-plugin-file` 或 `invalid-plugin-file` 失败。清单 schema 不能通过符号链接根目录绕过。

## Web 工作台扩展宿主

插件可以在内核 block 之外附带一个浏览器模块。插件启用时，工作台从插件 manifest 读取 `webAssetUrl`（以及可选的 `styleAssetUrl`），以 `webAssetUrl + "?v=" + webRevision` 动态导入模块，并调用导出的 `activate(ui)`。修订号查询参数让热重载保持确定；禁用、重载或卸载插件会销毁整个前端作用域。

```ts
// dist/web.js —— 不需要 Vue 构建步骤
export function activate(ui) {
  ui.slot("topbar.right", (el, ctx) => {
    const button = document.createElement("button");
    button.textContent = `Board for ${ctx.scope?.threadId ?? "all threads"}`;
    el.append(button);
  });

  ui.override("pane.empty", (el) => {
    el.textContent = "这个插件接管了 Thread 空状态。";
  });

  ui.messageRenderer("message", (el, ctx) => {
    el.textContent = ctx.event?.payload?.text ?? "";
  });

  ui.style("[data-xacpx-plugin-board] { --board-accent: #6d5dfc; }");
  ui.registerView("board", {
    title: "Board",
    render: (el) => { el.textContent = "独立的插件视图"; },
  });

  const timer = setInterval(() => ui.toast("still alive"), 30_000);
  ui.effect(() => clearInterval(timer));
}
```

### SDK 接口

| 方法 | 用途 |
|---|---|
| `ui.slot(name, render)` | 向具名工作台区域追加原生 DOM。`render(el, ctx)` 可返回清理函数。 |
| `ui.override(name, render)` | 替换区域原生内容；禁用插件后立即恢复。 |
| `ui.messageRenderer(kind, render)` | 接管某种 message 或 event 的渲染。 |
| `ui.style(css)` | 插入带 `data-xacpx-plugin` 的 `<style>`，卸载时删除。 |
| `ui.registerView(id, { title, icon?, render })` | 注册完整工作台视图/Tab。 |
| `ui.openDrawer(title, render)` | 打开隔离的右侧抽屉。 |
| `ui.toast(message, { duration?, action? })` | 显示轻量提示，可附带操作。 |
| `ui.rpc(name, input)` | 通过工作台传输调用任意核心或插件 RPC。 |
| `ui.on(event, fn)` | 订阅工作台事件，返回取消订阅函数。 |
| `ui.getState()` | 读取 `{ safeMode, activeScope, activeView, locale, theme }`。 |
| `ui.effect(cleanup)` | 为定时器或其他外部资源注册显式清理。 |
| `ui.replaceApp(render)` | 接管整个工作台。renderer 可以是异步函数并返回清理函数；最后激活的插件优先。 |
| `ui.registerThreadKind(registration)` | 为当前插件注册或覆盖 Thread kind adapter 与创建入口；返回幂等的取消注册函数。 |
| `ui.registerTimelineCard(card)` | 用 `{ id, match(event, ctx), priority?, render(el, ctx) }` 接管匹配的 trace/event；返回取消注册函数。 |
| `ui.registerCompletionProvider(registration)` | 用 `{ id, trigger, priority?, provide(query, ctx) }` 增加 Composer 补全；返回取消注册函数。 |
| `ui.registerCommand(command)` | 用 `{ id, label, description?, keywords?, category?, shortcut?, priority?, when?(state), run(ctx) }` 增加命令面板命令；返回取消注册函数。 |
| `ui.registerQuickAction(action)` | 用 `{ id, label, text, description?, priority?, when?(state) }` 增加一个 Composer 推荐指令；返回取消注册函数。 |

监听器与定时器请使用 `ui.on` / `ui.effect`。插件禁用或重载时，宿主会停止插件的 Vue `EffectScope`，执行全部清理函数，并移除所有 Slot/Override/MessageRenderer/View、TimelineCard、CompletionProvider 与 Command 注册。安全模式或插件作用域已销毁后进行的注册会被忽略。

需要整页接管时调用 `ui.replaceApp(render)`。宿主按完整视口渲染，插件停用或卸载后恢复官方外壳；同步抛错或异步 render 被拒绝时，会回退并显示失败卡片。自定义页面上方的低干扰 `xacpx` 控件和 `Esc` 可返回官方工作台或插件中心。安全模式会完全跳过插件模块。

```ts
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

如果希望前端在插件模块加载前接管整个文档，应使用 Custom Web Root。浏览器 SDK、原生 Web Components、静态托管、Agent MCP 工具、Relay 账号隔离和恢复路径见[自定义 Web Shell](./custom-web-shell.md)。

### 命令、时间线卡片与补全

`ui.registerCommand` 与内置 Thread 跳转一起出现在命令面板中。面板搜索 `label`、`description`、`keywords`、`category` 与快捷键文本，显示快捷键，按 `priority` 从高到低排序，并用实时 `{ safeMode, activeScope, activeView, locale, theme }` 状态求值 `when(state)`。`run(ctx)` 接收同一份状态。predicate 抛错只隐藏该命令；run 抛错会被捕获并显示插件失败提示，不会炸掉面板。

```js
export function activate(ui) {
  ui.registerCommand({
    id: "ship",
    label: "Ship release",
    description: "Deploy the current branch",
    keywords: ["deploy", "production"],
    category: "Release",
    shortcut: "Ctrl+Enter",
    priority: 20,
    when: (state) => state.activeScope !== null,
    run: async (ctx) => {
      await ui.rpc("my.release.ship", { threadId: ctx.state.activeScope?.threadId });
      ui.toast("Release shipped");
    },
  });
}
```

`ui.registerTimelineCard({ id, match, priority, render })` 在内置转录渲染器之前认领匹配事件。`match(event, ctx)` 与 `render(el, ctx)` 相互隔离；卡片失败会回退到原生事件行。`ui.registerCompletionProvider({ id, trigger, priority, provide })` 为 Composer 增加 `/`、`@` 或插件自有前缀。提供者按优先级排序，异步调用有超时上限；某个提供者失败只贡献零项，不阻塞内置提供者。

`ui.registerQuickAction({ id, label, text })` 在 Composer 上方增加一枚推荐指令：点击后把 `text` 插入光标位置，不会覆盖已经写了一半的草稿；光标任一侧不是空白时会自动补一个空格与后文分隔。推荐指令只是数据，按钮、文案与动效都由宿主拥有，所以内置激活与第三方插件看起来、行为上完全一致。内置激活的优先级为 `0`，插件贡献默认 `10`，因此插件复用同一个 `id` 就能接管内置推荐指令；插件一禁用，内置指令就会回来。排序按优先级降序、其次按注册顺序；同一 `id` 且同优先级时，后注册者胜出。一行最多六枚，其余不渲染——推荐指令目前只在 Composer 出现，**不会**进命令面板。`when(state)` 抛错只隐藏那一枚。

```js
export function activate(ui) {
  ui.registerQuickAction({
    id: "core:help", // 启用期间接管内置的 /help 推荐指令
    label: "团队手册",
    text: "/help",
    description: "打开团队维护的命令参考",
    priority: 20,
    when: (state) => state.activeScope !== null,
  });
}
```

两个 API 都返回幂等的取消注册函数，并在所属插件禁用或热重载时自动移除。

### 动态 Thread kind 与安全降级

`ui.registerThreadKind(registration)` 贡献一个不含 `kind` 的 `ThreadKindAdapter`，并可附带创建入口与优先级。内置 `session`、`direct`、`group`、`topic` 以优先级 `0`、owner `builtin` 注册。Web 插件贡献默认优先级为 `10`；优先级越高越优先，同优先级按插件 id 字典序解析，同一 owner 的最新贡献优先。

一个完整的纯 UI 插件需要 server 组件、清单与浏览器模块：

```text
bot-studio/
  xacpx-plugin.json
  server.mjs
  web.js
```

```json
{
  "id": "bot-studio",
  "name": "Bot Studio",
  "version": "0.1.0",
  "server": "server.mjs",
  "web": "web.js"
}
```

```js
// server.mjs —— 没有内核行为，但清单仍需要一个组件
export default function botStudio() {}
```

```js
// web.js
export function activate(ui) {
  ui.registerThreadKind({
    kind: "direct",
    adapter: {
      fallbackTitle: "Bot",
      capabilities: {
        participants: false, policies: false, switchTarget: true, fork: true,
        worktree: false, mentions: false, roundtable: false, stopAll: false,
        persona: true, topicDrawer: false,
      },
      composer: { placeholder: "Message this bot…", showAttachments: true, showMentions: false },
      header: {
        showExecutionMachine: true, showParticipants: false, showPersona: true,
        showTopicDrawer: false, showStopAll: false,
      },
    },
    create: { label: "New bot" },
    priority: 20,
  });
}
```

把 `create: { label: "New bot" }` 改成 `create: false` 即可隐藏 Direct 创建入口，同时保留 adapter。省略 `create` 时继承下一层提供者的创建决策。

- `create: { label }` 重命名该 kind 的创建入口；`create: false` 隐藏入口。省略 `create` 时继承下一层提供者的创建决策，因此只覆盖 adapter 不会删掉内置菜单项。
- 禁用、重载或卸载插件会自动移除其贡献。已打开的 Thread 会响应式回退到下一层提供者、内置 adapter 或通用 adapter，无需重新选择。
- 未知 kind，或提供者全部被移除的 kind，使用 `GENERIC_THREAD_ADAPTER`。标题、时间线/历史、Composer 发送/取消、目标切换与 fork 仍可用；`participants`、`policies`、`mentions`、`roundtable`、`worktree`、`persona`、`topicDrawer`、`stopAll` 在提供者恢复前关闭。
- 安全模式（`?safe=1` 或 `/__rescue`）忽略插件 kind 覆盖，只使用内置 adapter。

高级工作台组件可读取注入 host 的 `kindRegistry`、调用 `adapterFor(kind)` 或观察 `creatableKinds`；独立组件回退到默认注册表。

### 60 个具名 Slot

以下每个名称都支持 `ui.slot(name, render)` 追加 DOM，也支持 `ui.override(name, render)` 接管。`†` 表示整块 `replace` Slot：接管期间原生实现会被卸载，而不只是隐藏，因此布局、焦点与清理完全由插件负责。禁用或热重载插件会立即恢复原生实现；追加式 `ui.slot` 注册保持兼容，并可与 override 同时渲染。

| 区域 | Slot 名称 |
|---|---|
| 外壳与导航 | `topbar.left`、`topbar.center`、`topbar.right`、`sidebar`、`sidebar.top`、`sidebar.sections`、`sidebar.tabs`、`sidebar.bottom`、`sidebar.thread-actions`、`sidebar.group.header`、`sidebar.row.badges`、`sidebar.row.actions`、`home.empty`、`home.cards`、`center.tabs`、`workbench.view`、`drawer.right`、`panel.bottom`、`modal.overlay` |
| 对话框与工具 | `command-palette`†、`inbox`†、`tasks`†、`manage-instance`†、`workspaces.manager`†、`thread-dialog`†、`files.panel`†、`git.panel`†、`terminal.view`†、`desktop.view`† |
| Thread 与输入区 | `thread.header`†、`thread.banner`、`thread.topics`、`thread.worktree`、`thread.usage`、`pane.header.actions`、`pane.banner`、`pane.empty`、`composer`†、`composer.above`、`composer.toolbar`、`composer.actions`、`composer.below` |
| 时间线与 Trace | `timeline.before`、`timeline.message-actions`、`timeline.after`、`timeline.footer`、`trace.detail`、`trace.subagents` |
| Bot 与群组 | `bot.empty`†、`bot.starters`、`group.members`†、`group.round-strip`† |
| 编辑器与工具栏 | `files.toolbar`、`git.toolbar`、`editor.toolbar`、`editor.preview`、`terminal.toolbar`、`desktop.toolbar` |
| 实例管理 | `admin.agents`、`admin.features` |

message/event kind 使用 `ui.messageRenderer(kind, render)` 或时间线卡片，而不是具名 Slot。`timeline.message-actions` 为每个事件渲染，接收 `{ event }`；`sidebar.thread-actions` 接收 `{ scope, thread }`。其他 Thread 扩展 Slot 接收当前 `{ scope, thread }`；`group.members` 还会收到 `members`，`group.round-strip` 会收到当前 `round` 状态。`terminal.toolbar` 接收 `{ scope, status, role, canWrite, viewerCount, sessionId }`，`desktop.toolbar` 接收 `{ scope, status, fit, smooth, security }`，两个实例管理 Slot 接收被管理的实例而不是 Thread。宿主会把这些 context 与 `ui.getState()` 合并。

#### 整块 replace 的 context

这些 context 只暴露数据与少量动作回调，让替换实现操作同一项能力，而不必依赖组件内部细节。

| Slot | Context 要点 |
|---|---|
| `command-palette` | `{ store, query, rows, loading, active, close, openScope, refresh, run }` |
| `inbox` | `{ entries, loading, error, actionError, busyId, close, openScope, answer }` |
| `tasks` | `{ store, instanceId, jobs, loading, busy, disabled, error, close, refresh, remove, create, setInstance, openCreate, closeCreate }` |
| `manage-instance` | `{ store, instanceId, name, tab, relayManaged, busy, confirmRemove, error, close, refresh, rename, remove, setTab }` |
| `workspaces.manager` | `{ store, instanceId, items, loading, error, formOpen, busy, closePicker, refresh, create, rename, remove, showPicker, choosePath }` |
| `thread-dialog` | `{ store, open, kind, locale, draft, mode, canCreate, loading, submitting, error, agents, workspaces, models, efforts, nativeSessions, selectedNative, nativeUnavailable, nativeUnsupported, close, refresh, submit, attachNativeSession, setMode, setDraft }` |
| `thread.header` | `{ scope, store, thread, adapter, title, driver, executionLabel, description, botDisabled, members, switchPending, switchError, usage, usageSource, archived, canDelete, switchTarget, cancelSwitch, setArchived, fork, clear, remove, openScope, openMembers, openPolicy, openPersona, openTopic, openWorktree, openRoundtable, openTrace, openUsage }` |
| `composer` | `{ scope, thread, draftKey, disabled, streaming, text, canSend, attachments, actions: { setText, insertText, focus, send, toggleExpanded, openAttachments, cancelQueued, stop, stopAll, commandsNeeded } }` |
| `files.panel` | `{ store, scope, workspace, filesState, tab, showHidden, selectedFolder, loading, error, filesEnabled, gitEnabled, actions: { close, refresh, toggleHidden, setTab, openFile, openDiff, useFolderScope, clearFolderScope, clearSearch, showMore, enableFiles, createFile, mkdir } }` |
| `git.panel` | `{ scope, thread, state, workspace, status, groups, branches, currentBranch, loading, branchLoading, error, operation, actions: { refresh, stage, unstage, untrack, discard, checkout, createBranch, openDiff, enableGit, dismissError } }` |
| `terminal.view` | `{ scope, status, error, sessionId, role, viewerCount, canWrite, pluginMode, takingControl, keybarVisible, ctrlArmed, altArmed, keyboardInset, actions: { open, close, takeControl, copySelection, pasteClipboard, toggleKeybar, toggleModifier, sendKey, sendText } }` |
| `desktop.view` | `{ scope, status, error, security, fit, smooth, actions: { open, close, submitCredentials, toggleSmooth, toggleFit, fullscreen } }` |
| `bot.empty` | `{ scope, store, thread, disabled, title, description, starters, start }` |
| `group.members` | `{ scope, store, thread, rows, members, round, description, busyMember, error, notice, interruptible, actions: { close, refresh, add, setEnabled, setRole, remove, stop, stopAll } }` |
| `group.round-strip` | `{ scope, store, thread, round, progress, stateLabel, members, refresh }` |

### 故障隔离与急救

每个插件的激活与每个 Slot 渲染都相互隔离。渲染失败只会在该区域替换为紧凑错误卡，提供 **Disable plugin** 与 **Ask Agent to fix**；工作台其余部分继续可用。修复操作会打开一个 Direct Thread，把错误堆栈交给 Agent 修复并重新安装。

如果插件在激活阶段崩溃，使用 `?safe=1` 或 `/__rescue` 打开工作台。安全模式跳过所有插件前端脚本与样式，显示 CLI 急救提示，并保留插件中心可用。

```bash
xacpx plugin disable <id>   # 立即停用插件
xacpx plugin remove <id>    # 界面不可用时卸载
```

### 插件中心与 Agent 创建流程

工作台插件中心在主机声明 Web Shell 能力时有四个 Tab：

- **已安装** —— 启停、重载、根据 JSON Schema 配置、查看 `loadError`、识别 Web UI 标签、卸载。
- **插件市场** —— 通过 `plugin.market.install { kind: "npm", spec }` 安装官方插件或任意 npm 包。
- **本地私有** —— 通过 `plugin.market.install { kind: "local", path }` 安装本地目录，或点击 **用 Agent 创造插件**。
- **Web Shell** —— 管理本地 Custom Web Root 或 Relay 账号 Shell，预览、恢复内置工作台，或让 Agent 重新构建。

Agent 快捷入口会创建 Direct Thread 并发送引导提示：先调用 `plugin_sdk_docs`，再调用 `plugin_scaffold`，写代码，最后调用 `plugin_install_local` 现场热安装。Agent 完成后应在工作台验证结果。

---

## 快速开始：最小可运行频道插件

```ts
// src/index.ts
import type {
  ChannelStartInput,
  CoordinatorMessageInput,
  MessageChannelRuntime,
  XacpxPlugin,
} from "xacpx/plugin-api";

class HelloChannel implements MessageChannelRuntime {
  readonly id = "hello";

  isLoggedIn(): boolean { return true; }
  async login(): Promise<string> { return "hello credentials configured"; }
  logout(): void {}

  async start(_: ChannelStartInput): Promise<void> {
    // 接收消息：调用 input.agent.chat(request)
    // 发送消息：保留 input.agent 的引用，由你的网关回调驱动
  }

  async notifyTaskCompletion(): Promise<void> {}
  async notifyTaskProgress(): Promise<void> {}
  async sendCoordinatorMessage(_: CoordinatorMessageInput): Promise<void> {}
}

const plugin: XacpxPlugin = {
  apiVersion: 1,
  name: "xacpx-channel-hello",
  minXacpxVersion: "0.5.0",
  channels: [
    {
      type: "hello",
      factory: (options) => new HelloChannel(),
    },
  ],
};

export default plugin;
```

最小包结构：

```
xacpx-channel-hello/
├── package.json
├── tsconfig.json
└── src/
    └── index.ts
```

在装有 xacpx 的环境里：

```bash
xacpx plugin add ./path/to/xacpx-channel-hello   # 或者 npm 包名
xacpx plugin doctor
xacpx channel add hello
xacpx restart
```

跑通这条链路后，再开始往 `MessageChannelRuntime` 里填业务逻辑。

---

## 工程结构

推荐的目录与文件：

```
my-channel/
├── package.json           # name, peerDependencies: { xacpx: ">=0.24.10-beta.18" }
├── tsconfig.json          # extends xacpx 顶层 tsconfig（一方包）或独立配置
├── README.md
├── src/
│   ├── index.ts           # default export XacpxPlugin
│   ├── channel.ts         # implements MessageChannelRuntime
│   ├── cli-provider.ts    # implements ChannelCliProvider（可选但强推）
│   ├── config.ts          # 解析 / 校验 options
│   └── ...                # 网关、签名、消息编解码等
└── dist/                  # 发布产物（src 不发布）
    ├── index.js
    └── index.d.ts
```

`package.json` 关键字段：

```jsonc
{
  "name": "@scope/xacpx-channel-my",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }
  },
  "files": ["dist", "README.md"],
  "peerDependencies": { "xacpx": ">=0.24.10-beta.18" },
  "peerDependenciesMeta": { "xacpx": { "optional": true } }
}
```

`xacpx` 声明为 peer，且 `optional`：开发时本地装一份，用户运行时由 xacpx 主体提供。所有 import 必须从 `xacpx/plugin-api` 走，**禁止**从 `xacpx/dist/*` 或 `src/*` 取符号——那些是内部实现，不属于稳定 API 表面。

---

## 1. 插件入口：`XacpxPlugin`

```ts
import type { XacpxPlugin } from "xacpx/plugin-api";
import {
  XACPX_PLUGIN_API_VERSION,
  XACPX_PLUGIN_MIN_CORE_VERSION,
} from "xacpx/plugin-api";

const plugin: XacpxPlugin = {
  apiVersion: XACPX_PLUGIN_API_VERSION,            // 当前固定为 1
  minXacpxVersion: XACPX_PLUGIN_MIN_CORE_VERSION,  // 例如 "0.5.0"
  channels: [/* ... */],
};

export default plugin;
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `apiVersion` | 是 | 当前必须是字面量 `1`。xacpx 后续 breaking change 会升 API 版本。从 `XACPX_PLUGIN_API_SUPPORTED_VERSIONS` 可读到当前 xacpx 接受的版本集合。 |
| `name` | 否 | 显式声明插件名。如果填了，必须等于安装时的 npm 包名（含 scope），否则启动校验会拒绝。 |
| `minXacpxVersion` | 推荐 | 该插件能正常工作的 **xacpx 核心最小版本**（如 `"0.5.0"`）。当前 xacpx 低于这个版本时，插件加载会失败并提示 `upgrade xacpx`。第一方插件必须声明；第三方插件强烈建议声明。 |
| `compatibleXacpxVersions` | 否 | 显式 xacpx 兼容范围；支持 `x.y.z` / `>=x.y.z` / `^x.y.z`。和 `minXacpxVersion` 同时声明则两者都需满足。 |
| `channels` | 否 | 频道定义列表。允许为空（保留给未来非频道扩展点）。 |

`WeacpxPlugin`、`minWeacpxVersion`、`compatibleWeacpxVersions` 仍对已发布插件有效；新插件请使用 `Xacpx` 命名。

约束：

- 必须用**默认导出**（`export default plugin`）。命名导出无效。
- 模块在 daemon 进程里只 import 一次；不要在顶层有副作用（计时器、全局监听器等）。

### 兼容性错误与对应处理

加载/校验时可能产生的兼容性错误及修复方向：

| 错误关键词 | 含义 | 用户应做的事 |
| --- | --- | --- |
| `requires xacpx >=X.Y.Z; ... upgrade xacpx` | 插件比当前 xacpx 新 | 升级 `xacpx` 到 ≥ 该版本，或换装与当前 xacpx 兼容的旧插件版本 |
| `apiVersion N; supported: ...; install a compatible plugin` | 插件用的是 xacpx 不识别的 API 版本 | 升级或降级**插件**到与本地 `xacpx` 兼容的版本 |
| `invalid plugin metadata` | `minXacpxVersion` / `compatibleXacpxVersions` 字段非法 | 联系插件作者或检查发布元数据 |

`xacpx plugin doctor` 也会把这些错误以 `ERROR <plugin>: ...` 的形式打印出来，可以放在 CI 或发布流程里作为前置检查。

---

## 2. 频道注册：`ChannelPluginDefinition`

```ts
export interface ChannelPluginDefinition {
  type: string;
  factory: ChannelFactory;
  cliProvider?: ChannelCliProvider;
  retireChannel?: (ctx: ChannelRetireContext) => Promise<void>;
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `type` | 是 | 频道类型字符串，例如 `"feishu"`、`"yuanbao"`。同一进程内全局唯一。 |
| `factory` | 是 | 工厂函数，daemon 启动时调用，用于实例化 `MessageChannelRuntime`。 |
| `cliProvider` | 否 | `xacpx channel add <type>` 的解析与提示逻辑。不提供时用户必须手改 `~/.xacpx/config.json`。强烈建议提供。 |
| `retireChannel` | 否 | `xacpx channel disable` / `xacpx channel rm` 的 CLI 生命周期钩子。core 在已加载插件中按频道类型查找，不会自行 import 插件 npm 包。用于一次性资源清理（例如 process-owned 终端）。钩子会收到 `print` 和 `getDaemonStatus`；若 daemon 仍在运行，可能需要推迟到重启再清理。 |

`type` 约束：

- 非空，且不能含 `:`（chatKey 用 `:` 分隔）。
- 不能与已注册类型重复；核心默认不注册任何频道类型。
- 不能与 `cliProvider.type` 不一致（如果声明了 cliProvider）。

---

## 3. 频道工厂：`ChannelFactory`

```ts
export type ChannelFactory = (
  options: Record<string, unknown> | undefined,
  deps?: CreateChannelDeps,
) => MessageChannelRuntime;

export interface CreateChannelDeps {
  mediaStore?: RuntimeMediaStore;
  allowedMediaRoots?: string[];
}
```

参数：

| 参数 | 含义 |
| --- | --- |
| `options` | `channels[].options`，由用户配置或 `cliProvider.buildDefaultConfig` 写入。**未经类型校验**，工厂内部要自己 parse。 |
| `deps.mediaStore` | xacpx 提供的临时媒体落盘工具。处理图片/文件附件时用。 |
| `deps.allowedMediaRoots` | 已注册 workspace 的 cwd 集合。决定哪些目录允许把 agent 输出的本地文件作为出站附件。 |

工厂应当在这一步**只做参数解析与状态初始化**：不要打开网络连接、读外部 token。所有副作用留到 `start()`。这样可以让 doctor / dry-run 安全 import。

例：

```ts
factory: (options) => new MyChannel(options)

class MyChannel implements MessageChannelRuntime {
  private readonly config: MyConfig;
  constructor(options: Record<string, unknown> | undefined) {
    this.config = parseMyConfig(options); // throw 不合法配置
  }
  // ...
}
```

---

## 4. 频道运行时：`MessageChannelRuntime`

```ts
export interface MessageChannelRuntime {
  id: string;

  isLoggedIn(): boolean;
  login(): Promise<string>;
  logout(): void;

  start(input: ChannelStartInput): Promise<void>;

  stop?(): void | Promise<void>;

  createConsumerLock?(options?: ConsumerLockOptions): ConsumerLock;
  configureOrchestration?(callbacks: OrchestrationDeliveryCallbacks): void;

  notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void>;
  notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void>;
  sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void>;
}
```

### `id: string`

频道实例的唯一 id。xacpx 当前要求 `id === type`，因此一般写成 `readonly id = "<type>"`。日志里会用它来标记上下文。

### `isLoggedIn(): boolean`

同步、纯函数。返回当前是否拥有可用凭据。daemon 启动前会调用一次决定是否需要走 `login()`。

### `login(): Promise<string>`

非交互式频道（OAuth、appKey/appSecret）通常返回一段提示信息：

```ts
async login(): Promise<string> {
  if (this.isLoggedIn()) return "credentials configured";
  throw new Error("Provide options.appKey and options.appSecret in channels[].options");
}
```

交互式频道（微信扫码）才需要在这里执行二维码流程并阻塞到登录成功。如果你的频道**永远不需要交互式登录**，把 `cliProvider.supportsLogin` 设为 `false`。

### `logout(): void`

**破坏性操作**：删除已保存的凭据、断开持久连接、清空内存里的会话。只有用户显式移除频道（`xacpx channel rm <type>`）才会走到这里——正常的 daemon shutdown 不会调用它。**必须可重入。**

唯一的遗留例外：频道**没有**实现 `stop()` 时，daemon 关停路径会回退调用 `logout()`。如果你依赖这个回退，`logout()` 里就不能删除任何需要用户重新交互获取的东西（重新登录、重新扫码）。新插件应实现 `stop()`，并把凭据删除逻辑只放在 `logout()` 里。

### `start(input: ChannelStartInput): Promise<void>`

频道开始接收消息的入口。详情见 [§5](#5-启动上下文channelstartinput)。

要求：

- 把消息推送给 `input.agent.chat(request)`。
- 监听 `input.abortSignal`，收到 abort 后干净地停掉网关、关闭长连接、清队列。
- 调发送类操作前先用 `input.quota` 预留配额（详见 [§6](#6-出站配额outboundquota)）。
- 任何外发都通过 `input.logger` 记录关键事件，方便用户用 `xacpx doctor --verbose` / `app.log` 排查。

`start()` 通常是个长运行 promise——返回时意味着你已经 wire 好回调，但消息循环可以是后台异步。

### `stop?(): void | Promise<void>`

可选，**推荐实现**。非破坏性的关停钩子：每次 daemon 关停（SIGTERM / Ctrl-C 以及启动失败的 cleanup）时，registry 优先调用 `stop()`，只有它不存在时才回退到 `logout()`。在这里释放运行时资源——停掉客户端、丢弃 `agent` / `quota` / `logger` 引用、清队列——但**绝不能动磁盘上的凭据**：daemon 停止或重启不应迫使用户重新登录。注意 `stop()` 执行时 `abortSignal` 通常已经触发过，所以它往往只是一小段收尾（甚至可以是 no-op）。

### `createConsumerLock?(options?): ConsumerLock`

可选。如果你的频道需要**整机互斥**（同一个微信号不能被两个 xacpx 进程同时连），实现这个方法。详见 [§9](#9-消费者锁consumerlock)。

### `configureOrchestration?(callbacks)`

**旧接口。** Cordis 内核不会调用它，因为不存在 orchestration 服务。已发布插件可保留签名以便编译；新插件应省略。见 [§8](#8-旧编排回调)。

### `notifyTaskCompletion(task): Promise<void>`

**旧接口。** 内核不再调用。定时与分组工作走 Thread，工作台直接读时间线。新插件实现为空操作。

### `notifyTaskProgress(task, text): Promise<void>`

**旧接口。** 同上，实现为空操作。

### `sendCoordinatorMessage(input): Promise<void>`

```ts
export interface CoordinatorMessageInput {
  coordinatorSession: string;
  chatKey: string;
  accountId?: string;
  replyContextToken?: string;
  text: string;
}
```

**旧接口。** 不存在 coordinator 会话或 orchestration 送达路径。仅为接口兼容保留。

---

## 5. 启动上下文：`ChannelStartInput`

```ts
export interface ChannelStartInput {
  agent: ChatAgent;
  abortSignal: AbortSignal;
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  commandHints?: CommandHint[];   // xacpx 内置命令目录，供输入框命令提示用
  coreVersion?: string;           // xacpx 核心版本字符串
  locale?: Locale;                // 当前运行时语言（"en" | "zh"），见 §5.1 国际化
  rpcGateway?: RpcGatewayPort;    // POST /api/rpc 与 WS /ws/rpc 的入口
  remoteAgentHost?: RemoteAgentHost;
  remoteAgentTransportReady?: (input: { transport: RemoteSessionTransport; instanceId?: string }) => void;
}
```

| 字段 | 用途 |
| --- | --- |
| `agent` | 命令/Thread 入口：`await agent.chat(request)` 返回 `ChatResponse`，也可以通过 `request.reply` 流式输出。 |
| `abortSignal` | daemon shutdown 信号。监听 `aborted` 事件，停掉所有长连接和定时器。 |
| `quota?` | 可选的频道自有出站预算，详见下节。 |
| `logger` | 结构化日志器，详见 [§7](#7-应用日志applogger)。 |
| `commandHints?` | xacpx 内置命令目录，供支持输入框命令提示的频道使用。 |
| `coreVersion?` | xacpx 核心版本字符串，供需要它的频道（如命令同步元数据）使用。 |
| `locale?` | 当前运行时语言（`"en"` \| `"zh"`，类型 `Locale`），由 `config.language` 解析得来。用它本地化频道输出，见 [§5.1](#51-国际化i18n)。 |
| `rpcGateway?` | 内核 RPC gateway。频道 Web 服务把 `POST /api/rpc` 与 `WS /ws/rpc` 转给它，不再维护第二套 API。 |
| `remoteAgentHost?` | 当本实例可能替已配对机器执行任务时提供。 |
| `remoteAgentTransportReady?` | 频道建立 connector 传输后回调；内核将它绑定到 remote Agent host 与 instance id。 |

结构化频道通过内核 `ChannelBridge` 把 `(channelId, accountId, chatKey)` 绑定到 Thread。入站文本走内核命令注册表与 `turns.send`；出站文本与交互都携带 `threadId`。频道不维护 Session 别名或第二套对话存储，也不得自己发明 Thread id。

`ChatRequest` / `ChatResponse` 从 `xacpx/plugin-api` 导出。通过频道正常的回复机制投递所选 Agent 的响应。Turn 被接受时，内核会重新校验绑定与执行权限。

> **重要**：你的频道要持有一份 `agent` / `quota` / `logger` 引用直到 `stop()` / `logout()` 或 `abortSignal` 触发。`start()` 返回后这些不会再传一次。

### 5.1 国际化（i18n）

xacpx 的界面语言由 `config.language`（`en` | `zh`）控制，缺省按系统 locale 推断。频道插件可以让自己的用户可见文本跟随同一个语言。

**获取语言**：在 `start(input)` 里读 `input.locale`（类型 `Locale`，从 `xacpx/plugin-api` 导出）。这是**推荐**的来源——它是核心按值传进来的，与模块实例无关。

`xacpx/plugin-api` 也导出了 `getLocale()`，但**不要把它当作主来源**：插件包通常与 daemon 各自打包了一份独立的 i18n 状态，`getLocale()` 读到的是插件这一份，未必反映 daemon 的 `config.language`。它只适合作兜底。

**推荐做法**——插件自带一份小型双语目录（不要 import 核心内部的 `src/i18n`）：

```ts
// my-channel/src/i18n.ts
import { getLocale, type Locale } from "xacpx/plugin-api";

const en = { greeting: "Hi", failed: (id: string) => `Task ${id} failed` };
const zh: typeof en = { greeting: "你好", failed: (id) => `任务 ${id} 执行失败` };

let active: Locale | null = null;
export function setChannelLocale(locale: Locale): void { active = locale; }
export function t() { return (active ?? getLocale()) === "zh" ? zh : en; }
```

```ts
// my-channel/src/channel.ts
async start(input: ChannelStartInput): Promise<void> {
  setChannelLocale(input.locale ?? "en");   // 先定语言，再产出任何文本
  // ... 之后用 t().greeting / t().failed(id) 产出用户可见文本
}
```

> 在函数体内调用 `t()`（不要在模块顶层把目录值固定下来），这样语言切换才生效。

**不要本地化“用来匹配”的字符串**：凡是拿来匹配用户输入或外部工具输出的词（例如中文中断词「停止」「取消」、或匹配 agent 输出的标记），必须是与界面语言无关的固定常量，**不**随 `locale` 切换——中文用户不论界面是什么语言都会打「停止」。

---

### 5.2 文本频道的子代理提示（`formatSubagentNotice` / `SubagentNoticeTracker`）

当一轮对话触发子代理（`Agent` / `Task` 委派）时，传输层会给对应的工具事件打上 `isSubagent: true`（若 provider 提供，还会带 `parentToolCallId`）。飞书卡片、Web 面板这类富频道会把它们折叠成嵌套轨迹；纯文本频道（微信、元宝）渲染不了，因此 `xacpx/plugin-api` 导出两个 helper，把轨迹降级为“每次委派一行”的诚实呈现：

```ts
import { SubagentNoticeTracker, formatSubagentNotice, type ToolUseEvent } from "xacpx/plugin-api";

// 每一轮对话只建一个 tracker（不是每个事件建一个），把该轮的每个工具事件都喂给它。
const notices = new SubagentNoticeTracker();

const request = {
  // ...
  onToolEvent: (event: ToolUseEvent) => {
    const line = notices.notice(event); // → "↳ [subagent] <task> (running)" 或 null
    if (line) void sendLine(line);       // 你的频道自己的前台门控发送
  },
};
```

- `SubagentNoticeTracker.notice(event)` **只**对 `isSubagent` 事件返回一行，且**同一个 `toolCallId` 最多一行**——首次出现时输出，之后的所有帧（包括终止帧）都被吞掉，所以 `running → success` 不会重复出两行。普通工具调用一律返回 `null`，避免刷屏。
- `formatSubagentNotice(event)` 是它背后的无状态格式化函数（优先取 `event.summary`，退回 `toolName`，超长标题会截断）。只有当你需要自定义去重时才直接用它。
- 这两个 helper 绝不会编造无法证实的子步骤——它们只呈现委派本身。

---

## 6. 出站配额：`OutboundQuota`

```ts
export interface OutboundQuota {
  onInbound(chatKey: string): void;
  reserveMidSegment(chatKey: string): boolean;
  reserveFinal(chatKey: string): boolean;
  finalRemaining(chatKey: string): number;
  hasPendingFinal(chatKey: string): boolean;
  drainPendingFinalUpToBudget(chatKey: string, available: number): PendingFinalChunk[];
  prependPendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  enqueuePendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  clearPendingFinal(chatKey: string): void;
}
```

来源：微信公众号 24 小时主动消息上限的抽象。其它频道（飞书、yuanbao）配额无限，但 xacpx 对所有频道用同一套门面，便于 orchestration 调度。

最常用的两个：

- **`onInbound(chatKey)`**：用户发了一条消息进来时调用。重置该 chatKey 的 24h 窗口。
- **`reserveFinal(chatKey)`**：发"最终回复"前调用，返回 `true` 才能发；返回 `false` 表示配额耗尽，应该 enqueue 等下一个 inbound 触发后再发。

非微信频道一般可以直接：

```ts
async sendFinalText(chatKey: string, text: string) {
  if (!this.quota?.reserveFinal(chatKey)) {
    this.quota?.enqueuePendingFinal(chatKey, [{ text }]);
    return;
  }
  await this.gateway.sendText(chatKey, text);
}
```

详细语义见 `packages/channel-weixin/src/weixin/messaging/quota-manager.ts` 的注释。

---

## 7. 应用日志：`AppLogger`

`AppLogger.info / .warn / .error` 都是异步的，签名形如：

```ts
await logger.info(eventCode: string, message: string, fields?: Record<string, unknown>): Promise<void>
```

约定：

- `eventCode` 用 `<channel>.<area>.<verb>` 风格，如 `"feishu.inbound.message"`、`"yuanbao.gateway.connected"`。便于聚合查询。
- `fields` 不要塞密钥/PII。`appSecret`、用户 token 必须显式过滤。
- daemon 已经帮你打时间戳和 pid，不要重复。

日志最终落到 `~/.xacpx/runtime/app.log`，并由 `xacpx doctor --verbose` 抓取。

---

## 8. 旧编排回调

```ts
export interface OrchestrationDeliveryCallbacks {
  markTaskNoticeDelivered: (taskId: string, accountId: string) => Promise<void>;
  markTaskNoticeFailed: (taskId: string, errorMessage: string) => Promise<void>;
}
```

这些类型以及 `configureOrchestration` / `notifyTaskCompletion` / `sendCoordinatorMessage` 方法仍保留在频道接口里，以便已发布插件继续加载与编译。Cordis 内核**不会**构造 orchestration 服务，也不会调用这些方法；定时与分组任务通过 Thread 与调度器运行。

新频道插件应把 `notifyTaskCompletion` 与 `notifyTaskProgress` 实现为空操作，并省略 `configureOrchestration`。不要在这个 seam 上构建新行为。

---

## 9. 消费者锁：`ConsumerLock`

```ts
export interface ConsumerLockMetadata {
  pid: number;
  mode: "foreground" | "daemon";
  startedAt: string;
  configPath: string;
  statePath: string;
  hostname?: string;
}

export interface ConsumerLock {
  acquire(meta: ConsumerLockMetadata): Promise<void>;
  release(): Promise<void>;
}

export interface ConsumerLockOptions {
  lockFilePath?: string;
  onDiagnostic?: (event: string, context: Record<string, string | number | boolean | undefined>) => void | Promise<void>;
}
```

什么时候要实现：你的频道**用单点凭据连接到一个长会话网关**，多个 xacpx 进程同时连会被对端踢下线（典型：微信 web 协议）。

不需要实现的情况：纯 HTTP webhook、有独立 bot id 的应用（飞书自建应用、yuanbao 多 bot）。

实现要点：

- 新的生命周期锁请用核心从 `xacpx/plugin-api` 导出的 `acquireFileLock(path)`。它返回 `{ release(): Promise<void> }`；release 是幂等的。POSIX 使用稳定文件上的 `flock`（owner 为 Bun 时沿用现有 Node helper），Windows 使用规范化路径的 named-pipe guard 加一个持久文件。`FileLockBusyError` 表示有一个活着的 owner 持有它；权限、native module 和 helper 失败会向上传播，并且必须让启动失败。绝不 unlink/rename 该文件，也不要从 mtime/PID 推断所有权。所选文件路径上残留的旧目录，必须等它的旧写者全部停止后才能清理。
- `acquire` 失败时抛带元信息的错（参考 `ActiveWeixinConsumerLockError`），让 daemon 能在日志里告诉用户"另一个进程持有锁，pid=xxx"。
- `release` 必须幂等。
- 核心 runtime 锁先取得，随后为**每一个**提供 lock 的渠道各取得一把 fence（不再只取第一把），
  按渠道 id 确定顺序严格串行 acquire，部分冲突时按相反顺序回滚；诊断事件前缀使用该渠道自己的 id。
- `options.lockFilePath` 是**按 config 根作用域**的路径（当前 config 根 runtime 目录下的
  `<channelId>-consumer.lock.json`）。两份 config 根会拿到不同路径，所以**不能**用它承载
  凭据级/全局命名空间。若互斥必须机器全局成立（Discord：每个 bot token 只允许一个 Gateway 会话），
  自行在用户全局 core home 下派生路径，忽略注入的 lockFilePath。
- 锁文件元信息不可读时必须 fail-closed：有限次数重读后拒绝启动；**绝不** `rm()` 自己读不懂的锁文件，
  那等于删掉另一个活进程的 fence。

参考实现：`packages/channel-weixin/src/weixin/monitor/consumer-lock.ts`（config 作用域）与 `packages/channel-discord/src/channel.ts` 里的 `createConsumerLock()`（用户全局、按 bot token）。

`acquireFileLock` 是一个增量式的 plugin API 导出，运行时消费者锁与终端 registry 共用。发布消费方时要与一次核心发布一起走 `scripts/release.mjs`；它会更新一方 peer/min-core 下限。已经发布过的核心不会因为插件侧的单独更新而获得该导出。运行时所有权沿用现有的 `runtime-owner` Windows 键和元信息格式。在 Bun 下，Windows 管道所有权使用与 POSIX flock 相同的、随生命周期绑定的 Node helper；这样保留的是 Node/libuv 的争用错误与崩溃释放语义，而不依赖 Bun 在管道被占用时的 `ERR_INVALID_ARG_TYPE` 行为。该 helper 在 Windows 上不加载 `fs-ext`；helper 丢失会在共享状态被无所有权地修改之前先结束其父进程。

---

## 10. CLI provider：`ChannelCliProvider`

```ts
export interface ChannelCliProvider {
  type: string;
  displayName: string;
  supportsLogin: boolean;
  parseAddArgs(args: string[]): ChannelCliParseResult;
  buildDefaultConfig(input: ChannelCliInput): ChannelRuntimeConfig;
  validateConfig(config: ChannelRuntimeConfig): ChannelCliValidationIssue[];
  renderSummary(config: ChannelRuntimeConfig): string[];
  promptForMissingFields(input: ChannelCliInput, io: ChannelCliIo): Promise<ChannelCliInput>;
}
```

`xacpx channel add <type>` 的全部行为由 cliProvider 决定。每个方法的契约：

### `type / displayName`

- `type` 必须等于 `ChannelPluginDefinition.type`。
- `displayName` 用于交互式提示，例如 `"Feishu"`。

### `supportsLogin: boolean`

- `true`：需要通过 `xacpx channel login <type>` 走交互式凭据获取（目前仅微信）。
- `false`：所有凭据通过 `channels[].options` 配置。

### `parseAddArgs(args): ChannelCliParseResult`

把 `xacpx channel add feishu --app-id x --app-secret y` 中 `--app-id x --app-secret y` 这一串解析成 `ChannelCliInput`（key/value 字典）。返回：

```ts
| { ok: true; input: ChannelCliInput }
| { ok: false; message: string }   // 用于直接打到 stderr
```

要求：

- 未识别的 flag 立刻 `{ok: false}`。
- 布尔类 flag 用 `parseBooleanFlag(value, flagName)`（参考 yuanbao-provider 写法）。
- 不要在这里 throw —— 错误必须用 `ok:false` 报。

### `buildDefaultConfig(input): ChannelRuntimeConfig`

把 `ChannelCliInput`（已含交互补全的字段）转成 `~/.xacpx/config.json` 写入用的 `ChannelRuntimeConfig`：

```ts
{
  id: "feishu",
  type: "feishu",
  enabled: true,
  options: { appId: "...", appSecret: "...", domain: "feishu", requireMention: true }
}
```

注意：`id` 必须等于 `type`（多实例当前未支持）。

### `validateConfig(config): ChannelCliValidationIssue[]`

不抛错，返回 issues 数组。两类：

```ts
| { kind: "missing-required-field"; flag: string; message: string }
| { kind: "invalid-config"; message: string }
```

`missing-required-field.flag` 是缺哪个 CLI flag（如 `"--app-id"`），CLI 会用它提示用户该补什么。

### `renderSummary(config): string[]`

返回展示用的多行字符串，比如：

```
type: feishu
appId: cli_xxx
appSecret: ***            ← 必须脱敏
domain: feishu
requireMention: true
```

`xacpx channel show <type>` 会调用它。**密钥字段必须显示成 `***` 或省略后缀**，不要原样输出。

### `promptForMissingFields(input, io): Promise<ChannelCliInput>`

只在 `io.isInteractive()` 为真时被调到。利用 `io.promptText` / `io.promptSecret` 把缺失字段补全。`promptSecret` 不会回显，用于密钥。

---

## 11. CLI provider 辅助类型

```ts
export type ChannelCliInput = Record<string, string | boolean | undefined>;

export interface ChannelCliIo {
  print: (line: string) => void;
  stderr: (text: string) => void;
  isInteractive: () => boolean;
  promptText: (message: string) => Promise<string>;
  promptSecret: (message: string) => Promise<string>;
}
```

`parseBooleanFlag(value, flagName)` 和 `takeFlagValue(args, index, flagName)` 这两个常用解析工具暂时**没有**在 `xacpx/plugin-api` 里以运行时形式导出。一方包 `@ganglion/xacpx-channel-yuanbao` / `@ganglion/xacpx-channel-feishu` 都各自复制了一份私有实现——参考 `packages/channel-yuanbao/src/yuanbao-provider.ts` 顶部 10 行直接抄。

---

## 12. 配置形态：`ChannelRuntimeConfig`

```ts
export interface ChannelRuntimeConfig {
  id: string;
  type: string;
  enabled: boolean;
  options?: Record<string, unknown>;
}
```

约束：

- `id === type`（多实例未来才支持）。
- `enabled: false` 的频道不会被 daemon 实例化，但仍出现在 `xacpx channel list`。
- `options` 任意 JSON 对象，由你的 `factory` 解析。建议在频道包里专门写一个 `parseMyConfig(options): MyConfig` 函数，先 throw 给出可读错误，再让构造函数信任结果。

`~/.xacpx/config.json` 顶层结构：

```jsonc
{
  "plugins": [
    { "name": "@scope/xacpx-channel-my", "version": "0.1.0", "enabled": true }
  ],
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true },
    {
      "id": "my",
      "type": "my",
      "enabled": true,
      "options": { "appKey": "...", "appSecret": "..." }
    }
  ]
}
```

---

## 13. ChatKey 与 channelId 约定

`chatKey` 是 xacpx 路由里的会话标识，跨频道全局唯一。约定：

```
<channelId>:<channel-internal-id>
```

例：

- 微信：`weixin:<accountId>:<userId>`（群聊使用 `weixin:<accountId>:group:<groupId>`）
- 飞书：`feishu:<accountId>:<chatId>`（话题会话追加 `:thread:<threadId>`）
- 元宝：`yuanbao:<accountId>:<chatType>:<target>`

你的频道**必须**：

1. 入站消息时构造 `<type>:<...>` 形式的 chatKey 并放进 `agent.chat(request)`。
2. 出站消息时从 chatKey 反向解析回内部 id，注意 strip 掉 `<type>:` 前缀。
3. `notifyTaskCompletion` 等回调里检查 `task.chatKey` 是否以 `<type>:` 开头，不是就直接返回。

`channelId` 不能含 `:`。`registerChannelFactory` 会强制校验，未通过的会在 daemon 启动时报错。

### Thread 绑定的 chat key

结构化频道绑定把 `(channelId, accountId, chatKey)` → `threadId` 存在 `channel_threads`。完整 chatKey 最长 2048 字符，第一个 `:` 之后的后缀非空且不含空白字符。前缀是规范化 trim 后的已注册频道类型；支持大小写与下划线，但产品命名空间（`bot`、`control`、`relay`、`group-execution`）保留，不能作为频道类型。

绑定按账号隔离：内核从已认证元组解析 Thread，不信任客户端传入的 id。见 [Thread 运行时](./conversation-runtime_zh.md#7-外部频道绑定)。

---

## 14. 校验规则

daemon 在 import 插件后做以下检查（`src/plugins/validate-plugin.ts`）。任意一条失败会拒绝注册并打印 actionable 错误：

| 检查项 | 失败动作 |
| --- | --- |
| `apiVersion === 1` | 报 `unsupported plugin apiVersion` |
| `name`（如有）必须等于 npm 包名 | 报 `plugin name does not match package name` |
| 每个 channel 的 `type` 非空、不含 `:` | 报 `channel type must be non-empty / must not contain ":"` |
| 单个插件内 `type` 不重复 | 报 `plugin registers duplicate channel type` |
| 同一进程里 `type` 不被多个插件同时注册 | 报 `channel type ... is already provided by ...` |
| 同一频道类型不能重复注册 | 报 `channel type is already registered: <type>` |

CLI 不会自动 disable 出错的插件——需要用户手工 `xacpx plugin disable <name>` 或修复后 `xacpx plugin doctor`。

---

## 15. plugin doctor 诊断

`xacpx plugin doctor` 的输出由 `src/plugins/plugin-doctor.ts` 产出。常见 issue 及含义：

| `level` | `message` 模式 | 含义 / 用户该做什么 |
| --- | --- | --- |
| `error` | `package not installed in plugin home; run xacpx plugin add <name>` | 配置里写了 plugin，但 `~/.xacpx/plugins/node_modules` 里没装。重装。 |
| `error` | `failed to import plugin: ...` | npm 包能装上但 import 报错。看错误里堆栈，多半是依赖版本冲突或缺 `dist`。 |
| `error` | `unsupported plugin apiVersion` 等 | 校验失败。看 §14。 |
| `error` | `channel type X is already provided by ...` | 两个 plugin 同时声明同一 type。卸载其中一个。 |
| `error` | `channel X is configured but no enabled plugin provides it` | `channels[]` 有 X 但没有相应插件 enabled。`xacpx plugin add` 或 `xacpx plugin enable`。 |
| `warn` | `plugin is installed and valid but disabled; run xacpx plugin enable` | 装好了但 `enabled: false`。 |
| `error` | `channel X is configured but provider plugin is disabled` | 频道已配但提供方插件被禁用——daemon 启动会失败。`plugin enable` 或 `channel disable`。 |
| `ok` | `plugin is installed and valid; channels: ...` | 健康。 |

写插件时可以借这个表反推：保证你的插件能稳定走到 `ok`，再进入 `xacpx restart`。

---

## 16. 端到端生命周期

### 16.1 用户的 CLI 路径

| 阶段 | 命令 | 副作用 |
| --- | --- | --- |
| 安装 | `xacpx plugin add <pkg> [--version <v>]` | `bun add` / `npm install` 到 `~/.xacpx/plugins`，import + validate，写 `plugins[]` |
| 升级 | `xacpx plugin update <pkg> [--version <v>]` `xacpx plugin update --all` | 重新 install 同名包，再 import + validate；`--version` 时同步写回 `plugins[].version` |
| 校验 | `xacpx plugin doctor [<pkg>]` | 不修改任何状态，只汇报每个插件 / 每个频道的健康状态 |
| 停用 | `xacpx plugin disable <pkg>` | 仅把 `plugins[].enabled = false`，不卸包 |
| 重启 | `xacpx plugin enable <pkg>` | `enabled = true` |
| 卸载 | `xacpx plugin remove <pkg>` (`rm` 别名) | 卸 npm 包 + 从 `plugins[]` 移除（**不会**自动 `channel rm`） |
| 频道 | `xacpx channel add/rm/enable/disable/show/list <type>` | 改 `channels[]`；走插件提供的 `cliProvider`（如有） |
| 生效 | `xacpx restart` | daemon 重新 import 所有 enabled 插件 |

每条插件命令都接受 `--restart` / `--no-restart`，默认在交互式终端里询问。详见 [docs/channel-management.md#插件管理](./channel-management_zh.md#插件管理)。

### 16.2 daemon 启动顺序

```
1. main() 启动
2. 读 ~/.xacpx/config.json
3. plugin-loader 遍历 plugins[].enabled === true：
   3.1 import("<plugin-home>/node_modules/<name>")
   3.2 validateWeacpxPlugin
   3.3 registerChannelPlugin —— 注入 factory + cliProvider + 可选 retireChannel
4. createMessageChannels 遍历 channels[].enabled === true：
   4.1 channelFactories.get(type)
   4.2 factory(options, deps) → MessageChannelRuntime
5. runConsole(...) → buildApp：
   5.1 打开 ~/.xacpx/xacpx.sqlite 并安装 Thread 表
   5.2 bootXacpxKernel({ instanceId, stateDir, config, channels }) → threads、rpc、
       runtimeEngine、commands、mcp、scheduler、files
   5.3 取得必需的核心 runtime ownership lock
   5.4 为每个提供 consumer lock 的频道按渠道 id 确定顺序取得 fence；
       冲突时按相反顺序回滚
   5.5 发布 daemon identity，然后协调 orphan 记录
6. 内核就绪，然后 channel.start({ agent, abortSignal, quota, logger, rpcGateway })
   与调度 tick 启动
7. 入站：channel → ChannelBridge → threads.create/accept/route → TurnScheduler
8. 出站：内核 turn 事件 → 频道渲染；RPC 回复走 /api/rpc 与 /ws/rpc
9. SIGTERM / SIGINT：abortSignal aborted → kernel.stop() 销毁 block 与
   RuntimeSession 子进程 → channel.stopAll()（回退：logout()）→ 按相反顺序
   释放所有频道 fence，再释放核心锁 → daemon exit
```

正常退出走 `abortSignal` 加非破坏性的 `stop()`；破坏性的 `logout()` 只在显式的凭据移除命令（如 `xacpx channel rm <type>`）下被触发——唯一例外是没有实现 `stop()` 的遗留频道，关停时会回退到 `logout()`。

### 16.3 模块缓存语义（开发者必读）

- daemon 在 §16.2 第 3 步把每个插件 `import()` 一次，**模块对象在 daemon 进程生命周期内被缓存**。`xacpx plugin update` 只改磁盘，**不会**让运行中的 daemon 看到新代码。
- 因此 update 后必须 `xacpx restart`。CLI 默认会问；写脚本时建议显式 `--restart`。
- 反过来，`xacpx plugin add/update/remove` 这些 CLI 命令**自己**走的是一个独立短生命周期 Node 进程，校验时跑的 `import()` 用的是磁盘新版本。所以"装好但没重启"的窗口期里：CLI 校验通过 ≠ daemon 也加载了新版本。这是 `xacpx plugin doctor` 始终报"装好了"但 daemon 表现不变的根因。

### 16.4 失败回滚

| 失败点 | 表现 | 行动 |
| --- | --- | --- |
| `plugin add` 时 import 失败 | CLI 立即报错，**不写 config** | 修包，或换版本 `--version` 重试 |
| `plugin add` 时 validate 失败（apiVersion 不匹配、name 与包名不一致、单插件内 type 重复、factory 缺失等） | CLI 立即报错，**不写 config** | 看错误，修包元信息 |
| `plugin add` 时跨插件 type 冲突 | 不会在 add 阶段发现，只能在 `plugin doctor` 或 daemon 启动时发现 | 装完跑 `xacpx plugin doctor` 复核 |
| `plugin update` 时 import / validate 失败 | CLI 报错；如果原来 `plugins[].version` 有值，会自动 `npm install` 回滚到该版本；否则提示用户手动重装 | 看错误，必要时手动 `xacpx plugin add <pkg>` 回到 latest |
| daemon 启动时插件 import 失败 | daemon 进程退出，错误进 `~/.xacpx/runtime/app.log` | `xacpx plugin doctor` 看 ERROR 行；常见手段是 `plugin disable <name>` 暂时绕开 |
| `channel add` 时 cliProvider validate 失败 | CLI 报缺哪个字段 | 按提示补全 |

---

## 17. 发布契约

一方包路径：`packages/channel-<type>/`，发布名 `@ganglion/xacpx-channel-<type>`。第三方可任意命名，但若设了 `WeacpxPlugin.name`，**必须**等于 npm 包名。

### 17.1 官方 vs 第三方插件发现

`xacpx plugin known` 只列举随当前 xacpx 版本一起发布的**官方**频道插件（`src/plugins/known-plugins.ts`）：

```text
官方插件：
- feishu  @ganglion/xacpx-channel-feishu   飞书频道
- yuanbao @ganglion/xacpx-channel-yuanbao  腾讯元宝频道
- discord @ganglion/xacpx-channel-discord  Discord 频道
- relay   @ganglion/xacpx-channel-relay    Relay 连接器

安装：
  xacpx plugin add <package>
```

第三方插件的发现走 npm 自身（`npm search` / GitHub / README），**不会**出现在 `plugin known` 里。`xacpx` 不做 marketplace、不做 npm 索引、不做自动安装；用户只需要：

```bash
xacpx plugin add <你的-npm-包名>
```

如果你写了一个第三方频道插件，建议在自己仓库 README 里直接给出这个 `plugin add` 命令，而不是依赖 xacpx 去做发现。

发布前检查：

- `dist/` 含 `.js` 和 `.d.ts`。
- `package.json` 的 `peerDependencies.xacpx` 用 `>=x.y` 而非 `^x.y`，避免锁死小版本。
- `peerDependenciesMeta.xacpx.optional = true`，否则用户安装时 npm 可能在 `~/.xacpx/plugins` 里要求装一份 xacpx，浪费空间。
- 发布产物里**只**导入 `xacpx/plugin-api`。可以用 `bunx publint` 验证。
- 全 ESM，`"type": "module"`。

发布命令、preflight、dry-run、版本号选取（patch / minor / major）见 [docs/developments_zh.md 的发布章节](./developments_zh.md#发布)。

---

## 18. 测试建议

最少应有：

1. **单元层**（不依赖 xacpx）：parse / validate config 函数、消息编解码、签名算法、chatKey 构造与解析。
2. **CLI provider 单元测试**：用 `parseAddArgs` 喂各种参数组合，断言 `ChannelCliInput`；用 `validateConfig` 喂故意缺字段的 config，断言 issues。
3. **频道契约测试**：实例化 `MyChannel(options)`，注入 fake `ChannelStartInput`（自己写一个 `OutboundQuota` / `AppLogger` mock），断言一次入站消息会走到 fake `agent.chat`。
4. **集成层**（可选）：在测试里跑 `runCli(["channel", "add", "<type>", ...])`，断言 `~/.xacpx/config.json` 被正确写入。

参考 `packages/channel-yuanbao/src/access/__tests__`（如有）和 `tests/unit/channels/*`。

---

## 19. 参考实现

| 包 | 路径 | 看什么 |
| --- | --- | --- |
| `@ganglion/xacpx-channel-feishu` | `packages/channel-feishu/` | 标准 OAuth2 / 自建应用、HTTP webhook、@ 提及、群单聊路由 |
| `@ganglion/xacpx-channel-yuanbao` | `packages/channel-yuanbao/` | 长连 WebSocket、自定义签名、消息去重、心跳通知 |
| `@ganglion/xacpx-channel-weixin` | `packages/channel-weixin/` | 二维码配对、`supportsLogin: true`、`ConsumerLock`、媒体管线与配额管理 |

每个一方包都有 `src/index.ts`（plugin 入口）+ `src/channel.ts`（runtime）+ `src/<type>-provider.ts`（CLI provider），对照看最快。

---

## 拓展阅读

- 用户向频道管理：[docs/channel-management.md](./channel-management_zh.md)
- 配置文件全字段：[docs/config-reference.md](./config-reference_zh.md)
- 发布 / 版本流程：[docs/developments_zh.md → 发布](./developments_zh.md#发布)
- Code wiki / 模块地图：[docs/code-wiki.md](./code-wiki_zh.md)
