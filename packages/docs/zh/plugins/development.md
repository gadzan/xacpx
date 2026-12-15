# 插件开发

## 概述

xacpx 有两类扩展面：

- **频道插件**：连接消息平台的 npm 包。默认导出 `XacpxPlugin` 对象（兼容旧名 `WeacpxPlugin`），其中声明一个或多个 `ChannelPluginDefinition`。守护进程启动时读取 `~/.xacpx/config.json` 的 `plugins[]`，从 `~/.xacpx/plugins/node_modules/<plugin-name>` 动态导入已启用的包，并注册频道工厂与 CLI 提供者。
- **内核 block**：通过 `BootXacpxKernelOptions.plugins` 注册的 Cordis 组件。它们可以增加 RPC、Slash 命令、MCP 工具、服务、路由钩子或频道注册。生命周期由内核持有，Web 工作台可在运行时启停与配置。block 还可以附带浏览器模块来扩展工作台 UI。

本文档涵盖频道包契约与内核 block 契约。仓库内的权威版本是 `docs/zh/plugin-development_zh.md`。

## 内核 block

内核是 Cordis 服务图。block 的构造函数接收 context 与可选 config，`static inject` 声明依赖的服务。通过 `ctx` 注册的一切都属于该组件的 fiber，block 被禁用或卸载时自动销毁。

```ts
import {
  Context,
  Service,
  defineRpc,
  s,
  type KernelPluginDefinition,
} from "xacpx/plugin-api";

class HelloBlock extends Service {
  static inject = ["rpc", "commands", "mcp"] as const;

  constructor(ctx: Context, private readonly config: { greeting?: string } = {}) {
    super(ctx, "hello");

    ctx.rpc.register(
      defineRpc(
        "plugin.hello.echo",
        "hello",
        s.object({ text: s.string().max(2_000) }),
        s.object({ text: s.string(), greeting: s.string() }),
      ),
      ({ text }) => ({ text, greeting: this.config.greeting ?? "hello" }),
    );

    ctx.commands.register(
      { name: "/hello", description: "Say hello through the kernel block" },
      () => `${this.config.greeting ?? "hello"} from xacpx`,
    );

    ctx.mcp.registerTool(
      {
        name: "hello_echo",
        description: "Echo text back with a greeting",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      },
      (input) => ({ input, greeting: this.config.greeting ?? "hello" }),
    );

    ctx.on("thread/turn.before", (event) => {
      // 在路由前观察或标注已接受的 Turn。
      void event.threadId;
    });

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

`ctx.threads.routing` 按优先级降序、插件 id、注册顺序运行提供者。优先级 `100` 的自定义提供者先于 Core 在 `0` 注册的旧版 `thread/route` 桥，也先于官方 `plugin-router` 的 `-1000`。第一个 `select` 或 `reject` 结束路由；`pass` 与 `void` 继续向下。`select` 必须从快照候选成员中选择且不能重复；`reject` 会中止该 Turn 的路由。所有提供者都 pass 时，Core 优先使用 `requestedMemberIds`，否则按 lead 优先的成员顺序回退。模型、effort 与机器仍由 Thread 的切换目标决定。`thread/route` 事件作为兼容桥保留，新插件应使用端口。

启动内核时注册定义（in-tree，或由嵌入方带入内核源码）：

```ts
import { bootXacpxKernel } from "./kernel/bootstrap.js";
import { helloPlugin } from "./my-block.js";

const kernel = await bootXacpxKernel({ plugins: [helloPlugin] });
```

这带来什么：

- `plugin.hello.echo` 可通过 `POST /api/rpc`、`POST /api/instances/:id/rpc` 与 Web 客户端调用。
- `/hello` 出现在 `/help` 与所有频道命令提示中。
- `hello_echo` 出现在 `plugin.mcp.list`，供使用 xacpx MCP server 的 Agent 调用。
- 通过 `plugins.set` 或 Web `PluginsPanel` 禁用 block，会在一个 effect 中销毁其 RPC、命令、工具与监听器。
- 启用时传入的 config 会到达组件构造函数。

> 内核 block 可以在 in-tree 注册、由嵌入方注册，或通过插件中心从 npm / 本地目录安装。`plugins.list` / `plugins.set` 操作宿主注册表；内核不会扫描 `config.json` 寻找 block 定义。

> **改名说明（0.8.0）：** 从 `xacpx/plugin-api` 导入；新插件优先使用 `XacpxPlugin` / `minXacpxVersion` / `compatibleXacpxVersions`，旧名称继续兼容已发布插件。

## 插件存储：隔离的 SQLite、KV 与文件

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

### 完整示例：带 SQLite、KV 与原子文件的 notes 插件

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

## 官方 Bot 乐高插件与 Thread 端口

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

#### Scheduler 插件块与执行扩展

`plugin-scheduler` 是官方默认启用的 Plugin Host 条目，拥有 `plugin.scheduler.*` RPC 与 `/schedule` 命令。调用 `plugins.set({ pluginId: "plugin-scheduler", enabled: false })` 会卸载 RPC、命令和定时器，但保留已有 `scheduled_jobs` 记录；重新启用后恢复轮询与到期任务，停用状态持久化在 `builtin-plugins.json`。嵌入方仍可传入 `schedulerPlugin: false`，由宿主自行负责调度。

第三方插件无需修改 Core 即可拦截到期任务：

- `ctx.kernelExtensions.registerSchedulerJobGuard({ id, priority, validate })` 在 handler 之前运行。所有 guard 都必须通过；抛错会拒绝本次触发并阻止派发。
- `ctx.kernelExtensions.registerSchedulerExecutionHandler({ id, priority, execute })` 按优先级从高到低运行。返回 `true` 表示接管本次触发，返回 `false`/`void` 则继续回退。handler 异常会被记录并隔离，最终仍可回退到官方 `turns.send` 派发。

两种注册都绑定调用方 Cordis fiber，并随插件卸载。自定义 handler 如果需要自行发送 Turn，应同时注入 `rpc` 与 `kernelExtensions`。

#### 团队模式插件与目标执行项目

`plugin-team-mode` 是官方默认启用的 Plugin Host 条目（RPC 前缀 `plugin.team.*`；可用 `plugins.set({ pluginId: "plugin-team-mode", enabled: false })` 停用）。它负责团队目标、角色/计划与宿主专用执行服务；新的可信计划批次写入后会异步触发该服务（宿主可显式关闭）。它自身不注册 MCP 工具（受限团队计划工具属于计划协调器）。满足条件的公共项目 Lead 会话默认就绪（`teamMode !== false`，零开关）；只有显式 `settings.teamMode: false` 才收回工具并关闭写入。可选 `thread.settings.teamRoster`（最多 8 项，复用 team-plan 的 ID/长度/纯数据校验）只作为简洁成员表注入 Lead 的每轮临时上下文，绝不写入对话正文、会话记录、目标或日志；落库角色时优先采用合法显式 `memberId` 绑定，非法绑定被丢弃，项目/cwd/权限门禁照旧严格。

- `plugin.team.goal.ensure { instanceId, leadThreadId, goalKey, title?, workspaceId?, roles? }` 返回 `{ goal, created }`。目标 ID 由 `(instanceId, leadThreadId, goalKey)` 派生；同键重复提交返回已保存的目标、角色、执行项目与会话（`created: false`），重启后亦然；同名但不同键是另一个目标。对已有目标显式传入不同的 `workspaceId` 会以 `goal-project-conflict` 拒绝。
- `plugin.team.goal.get { instanceId, goalId }` 返回 `{ goal }`；`plugin.team.goal.list { instanceId, leadThreadId?, limit? }` 返回 `{ goals }`。
- `plugin.team.templates.list { instanceId }` 返回内置角色模板 `templates`（`developer`、`reviewer`、`tester`、`researcher`、`designer`、`release`，含双语名称/说明/职责与 `readOnly`）与预设队形 `presets`（`standard-dev`：developer+reviewer+tester；`fast-pair`：developer+reviewer）。`reviewer` 的 `readOnly: true` 是给 Lead 的角色职责指引与模板元数据，不是独立的权限沙箱或降权：实际执行权限仍由宿主线程与运行时策略控制。`roles`/`formations` 为对应别名；仅限本地实例且只读。
- `plugin.team.goal.progress { instanceId, goalId }` 返回 `{ progress: { goalId, batches: [...] } }`。批次按不透明的 `batchSeq` 排序，只含 `status`（`planned` / `running` / `completed` / `failed`）、`submittedAt`、每任务 `status` 与有界 `resultSummary`/`error`，以及批次 `reportStatus`（`pending` / `reported` / `unreturned` 及 outcome/reason）。它不写状态，省略 `leadThreadId`、`goalKey`、`title` 与批次 `source`，确保真实 Lead/内部线程与 turn id 绝不出现，并脱敏摘要中疑似凭据文本，重启后保持一致。批次按宿主侧可信计划来源相互独立：不同批次的就绪任务可在 scheduler/队列并发运行（同一成员/线程仍串行），失败、依赖摘要与报告绝不跨批混淆。
- `plugin.team.task.cancel { instanceId, goalId, batchSeq, taskId }` 取消运行/派发中任务的活动 scheduler/runtime attempt，以 `cancelled-by-user` 标记失败，阻断尚未完成的下游依赖并收口批次报告；对已终态任务幂等返回当前状态（`cancelled: false`）。
- `plugin.team.task.retry { instanceId, goalId, batchSeq, taskId, note?, requestId }` 返回 `{ goalId, batchSeq, taskId, tasks, started: true }`，将任意已结算任务（`failed`，或用户主动打回重做的 `succeeded` 任务）及该批次中依赖它的传递下游组成新的可信批次。运行/派发中（`task-running`）、`blocked` 与尚未执行（`task-not-retryable`）的任务会被拒绝。写入前严格复核本地实例、唯一合格 Lead、`approve-all` 与项目权限；按 `(instanceId, requestId)` 以持久化回执幂等（参数不同以 `retry-request-conflict` 拒绝），绝不破坏原批次历史；可选 `note` 有界防注入（最多 500 字，控制字符折叠，拒绝凭据），仅作为带引号边界的非授权上下文注入目标任务。新批次来源为 `retry:<goalId>:<batchSeq>:<taskId>:<runId>`，报告回投当前唯一合格 Lead。
- `team.submit_plan`（宿主绑定的 MCP 工具，不是公共 RPC）只接收数据：角色、分配、依赖与回显的当轮标记。工具说明要求仅对真正需要多角色/多步骤拆解的任务调用；简单问答与单步请求应直接回答，避免日常对话开销。它绝不选择调用者身份、权限或路由。宿主按会话的团队执行策略自动派发已记录的计划批次并将报告返回 Lead；工具回执只确认计划已记录。
- `goal.executionWorkspaceId` 按目标以 `NOT NULL` 持久保存。公共 Lead 项目继承自 Lead Thread；私有 Bot Lead 可显式传入公共 `workspaceId`。服务端按实际工作区和原 session 权限边界核准，绝不从路径、linkedWorkspaces、列表首项、模型输入或文本推断。私有 Lead 未选择项目时，自动补齐角色仍以 `dedicated-workspace-restricted` 拒绝；简单目标无需选择。
- 角色是显式结构化记录。手工绑定只接受同一 Lead Thread 下显式、已启用、非 observer 的成员；绝不由标题、`@` 文本或父 Thread 猜测身份。未手工绑定的角色各自在 `goal.executionWorkspaceId` 创建一个内部执行会话（`usage: "team-internal"`）；这些会话不会出现在默认 `threads.list` 与 relay 终端目录投影中。手工成员不会因此获得执行项目权限。

计划批次只有三条可信宿主来源：实时 Lead 工具 `team.submit_plan`（`source: "turn:<turnId>"`，按该批 `turnId`/`attemptId` 归因回投）、已存流程的一键运行 `plugin.team.flow.run`（`source: "flow:<flowId>:<runId>"`）与用户重试 `plugin.team.task.retry`（`source: "retry:<goalId>:<batchSeq>:<taskId>:<runId>"`）。后两者经宿主门禁校验并回投当前唯一合格 Lead，不伪造 `turnId`/`attemptId`；任何模型或工具参数都不能自选来源。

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

### 它组合的核心，而不是替换核心

一个 SQLite 数据库仍然拥有全部 Thread。九张核心表是 `workspaces`、`threads`、`profiles`、`members`、`turns`、`work_items`、`attempts`、`events`、`receipts`；公开接口仍是 44 个 Schema 类型化 Core RPC。

崩溃恢复由数据库约束，而不是插件：

- claim 携带 owner、lease 截止时间与 attempt generation；过期 generation 会被拒绝。
- 部分唯一索引保证每个 work item 最多只有一个存活 attempt（`pending`、`claimed` 或 `started`）。崩溃不会制造第二个存活 attempt。
- 重启后回收过期 claim，只重新排队非终态工作；已完成工作不会重放。
- `receipts` 以 `(scope, source, request_id)` 为键，重试提交保持幂等。

插件拆分是在这些行之上增加行为，不会建立第二套会话存储，也不会重编号已有 Thread、Turn 或事件。九表 Schema 使用 `CREATE TABLE IF NOT EXISTS` 创建，已有安装保留 Thread 身份与序列历史。

### 端口 1：路由，优先级高者先运行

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

### 端口 2：人设与记忆钩子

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

### 端口 3：原子创建 Bot、Group 与 Topic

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
## 本地插件包与市场

本地插件就是一个根目录包含 `xacpx-plugin.json` 的目录。插件中心、`plugin.market.*` RPC 与 Agent 造插件工具共用这一份契约。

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
| `description` | 否 | 市场中的简短说明。 |
| `server` | 否 | Cordis 组件的相对路径；不写时 npm 包使用自己的入口。 |
| `web` | 否 | 工作台扩展宿主加载的相对 ESM 路径。 |
| `style` | 否 | 随 Web 模块加载的可选样式表。 |
| `configSchema` | 否 | 插件中心渲染配置表单的 JSON Schema。 |

`server`、`web`、`style` 必须是相对路径，不能包含点段、反斜杠或绝对路径。安装会校验清单、realpath 插件根目录，并拒绝绝对路径与点段清单路径；Agent 安装工具还会对每个声明目标逐个 realpath，拒绝解析到根目录之外的符号链接。

已安装记录保存在 `<xacpxHome>/plugins/registry.json`（`schemaVersion: 1`，按插件 id 索引）。CLI 与插件中心读取同一份记录，因此 Web UI 白屏或守护进程停止时，`xacpx plugin list`、`disable`、`remove` 仍然可用。

### 市场 RPC

四个 RPC 都接受可选的 `instanceId`，返回统一的已安装插件结构：`id`、`name`、`version`、`enabled`、`hasServer`、`hasWebUi`、`webAssetUrl`、`styleAssetUrl`、`webRevision`、`configSchema`、`loadError`。

| RPC | 输入 | 结果 |
|---|---|---|
| `plugin.market.catalog` | `{ instanceId? }` | `{ plugins: [...] }`，包含已安装记录与官方目录。 |
| `plugin.market.install` | `{ kind: "npm", spec, enable? }` 或 `{ kind: "local", path, enable? }`；也接受嵌套 `source` | `{ plugin }`。校验、安装、挂载并发布 `plugin.changed`。 |
| `plugin.market.reload` | `{ pluginId }` | `{ plugin }`。重新读取清单、导入新 revision、重新挂载并递增 `webRevision`。 |
| `plugin.market.uninstall` | `{ pluginId, purgeFiles? }` | `{ pluginId, uninstalled: true }`。取消注册；npm 包会被移除，本地源目录仅 `purgeFiles` 为 true 时删除。 |

安装失败会恢复上一条注册表记录与组件。重载失败会记录 `loadError` 并保留上一个 revision。本地卸载拒绝删除插件主目录本身。

### Web 资源托管

只托管插件的公开 Web 资源，拒绝目录穿越，单文件上限 16 MB。允许 `.js`、`.mjs`、`.css`、`.html`、`.json`、`.svg`、图片、字体与 source map。

| 入口 | 路由 |
|---|---|
| 本地工作台 | `GET /api/plugins/:pluginId/web/*?v=<webRevision>` |
| Relay 远程工作台 | `GET /api/instances/:instanceId/plugins/:pluginId/web/*?v=<webRevision>` |

本地路由由 Web 频道注册，并通过内核 RPC gateway 解析。Relay 会把 catalog、install、reload 响应中的资源 URL 改写为实例级路由，再转发给拥有该插件的实例。路径会先解码，拒绝绝对路径、点段与反斜杠，realpath 后限制在插件根目录内，并且只能访问 Web 入口目录或声明的 `style` 文件。

### Agent 造插件工具

工作台的 **Create a plugin with Agent** 会打开一个引导 Thread，使用六个 MCP 工具。

| 工具 | 作用 |
|---|---|
| `plugin_sdk_docs` | 返回精简的清单、Web SDK、20 个 Slot 与服务端示例。 |
| `plugin_scaffold` | 写入模板。默认 `includeWeb: true`、`includeServer: true`、`includeStyle: false`；未指定 `targetDir` 时写入 `<xacpxHome>/plugins/local/<id>`。 |
| `plugin_install_local` | 校验本地目录并热安装；`enable` 默认 true。 |
| `plugin_reload` | 重新导入已安装插件并递增 Web revision。 |
| `plugin_uninstall` | 卸载插件；`purgeFiles` 可选择删除本地源目录。 |
| `plugin_list` | 返回已安装插件与官方目录。 |

`plugin_install_local` 接收目录，不接收文件。它会 realpath 根目录，要求存在清单，校验 `id`、`name`、`version` 与每个声明的路径，再对 `server`、`web`、`style` 目标逐个 realpath。符号链接解析到根目录之外、文件缺失、把目录当文件、绝对路径或点段路径，都会在调用市场前以 `plugin-file-outside-root`、`missing-plugin-file` 或 `invalid-plugin-file` 失败。

## Web 工作台扩展

插件可以在内核 block 旁附带浏览器模块。工作台以 `webAssetUrl + "?v=" + webRevision` 动态导入，加载可选 `styleAssetUrl`，并调用 `activate(ui)`。禁用、重载或卸载插件会移除全部前端注册与样式。

```ts
export function activate(ui) {
  ui.slot("topbar.right", (el) => { el.textContent = "我的插件"; });
  ui.override("pane.empty", (el) => { el.textContent = "插件接管的空状态"; });
  ui.messageRenderer("message", (el, ctx) => { el.textContent = ctx.event?.payload?.text ?? ""; });
  ui.style(":root { --my-plugin-accent: #6d5dfc; }");
  ui.registerView("board", { title: "Board", render: (el) => { el.textContent = "Board"; } });
}
```

| SDK | 用途 |
|---|---|
| `slot` / `override` | 向具名区域追加或替换内容；renderer 可返回清理函数。 |
| `messageRenderer` | 接管某种 message/event。 |
| `style` | 注入插件作用域 CSS。 |
| `registerView` / `openDrawer` | 注册完整视图或右侧抽屉。 |
| `toast` / `rpc` / `on` | 提示、RPC 调用与工作台事件。 |
| `getState` / `effect` | 读取工作台状态并注册清理。 |
| `replaceApp` | 接管整个工作台。renderer 可以是异步函数并返回清理函数；最后激活的插件优先。 |
| `registerThreadKind` | 注册或覆盖 Thread kind adapter 与创建入口；返回幂等的取消注册函数。 |
| `registerTimelineCard` | 用 `{ id, match, priority?, render }` 认领匹配的 trace/event；返回取消注册函数。 |
| `registerCompletionProvider` | 用 `{ id, trigger, priority?, provide }` 增加 Composer 补全；返回取消注册函数。 |
| `registerCommand` | 用 `{ id, label, description?, keywords?, category?, shortcut?, priority?, when?(state), run(ctx) }` 增加命令面板命令；返回取消注册函数。 |
| `registerQuickAction` | 用 `{ id, label, text, description?, priority?, when?(state) }` 增加一个 Composer 推荐指令；返回取消注册函数。 |

60 个 Slot：

- 外壳与导航：`topbar.left`、`topbar.center`、`topbar.right`、`sidebar`、`sidebar.top`、`sidebar.sections`、`sidebar.tabs`、`sidebar.bottom`、`sidebar.thread-actions`、`sidebar.group.header`、`sidebar.row.badges`、`sidebar.row.actions`、`home.empty`、`home.cards`、`center.tabs`、`workbench.view`、`drawer.right`、`panel.bottom`、`modal.overlay`
- 对话框与工具：`command-palette`、`inbox`、`tasks`、`manage-instance`、`workspaces.manager`、`thread-dialog`、`files.panel`、`git.panel`、`terminal.view`、`desktop.view`
- Thread 与输入区：`thread.header`、`thread.banner`、`thread.topics`、`thread.worktree`、`thread.usage`、`pane.header.actions`、`pane.banner`、`pane.empty`、`composer`、`composer.above`、`composer.toolbar`、`composer.actions`、`composer.below`
- 时间线与 Trace：`timeline.before`、`timeline.message-actions`、`timeline.after`、`timeline.footer`、`trace.detail`、`trace.subagents`
- Bot 与群组：`bot.empty`、`bot.starters`、`group.members`、`group.round-strip`
- 编辑器与工具栏：`files.toolbar`、`git.toolbar`、`editor.toolbar`、`editor.preview`、`terminal.toolbar`、`desktop.toolbar`
- 实例管理：`admin.agents`、`admin.features`

其中 15 个是整块 `replace` Slot：`command-palette`、`inbox`、`tasks`、`manage-instance`、`workspaces.manager`、`thread-dialog`、`thread.header`、`composer`、`files.panel`、`git.panel`、`terminal.view`、`desktop.view`、`bot.empty`、`group.members`、`group.round-strip`。接管期间原生实现会被卸载而不只是隐藏；禁用或热重载插件会立即恢复。追加式 `ui.slot` 注册仍然兼容，并可与 override 同时渲染。它们的 context 暴露该区域的数据与动作回调，让替换实现操作同一项能力：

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

`ui.registerCommand` 与内置命令面板合并：面板搜索 label、description、keywords、category 与快捷键文本，显示快捷键，按优先级排序，并用实时 `{ safeMode, activeScope, activeView, locale, theme }` 求值 `when(state)`。predicate 抛错只隐藏该命令；run 抛错会被捕获并显示插件失败提示。`ui.registerTimelineCard` 在内置转录渲染器之前认领匹配事件；`match` 或 `render` 抛错时回退到原生事件行。`ui.registerCompletionProvider` 增加 `/`、`@` 或插件自有前缀，按优先级排序且异步调用有超时上限；某个提供者失败只贡献零项，不阻塞内置提供者。三个 API 都返回幂等的取消注册函数，并在所属插件禁用或热重载时自动移除。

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

每次激活与渲染都相互隔离。渲染失败只在该区域显示错误卡，提供 **Disable plugin** 与 **Ask Agent to fix**；修复操作会打开 Direct Thread 并带入错误堆栈。如果激活阶段就崩溃，用 `?safe=1` 或 `/__rescue` 跳过所有插件脚本与样式，然后从插件中心或 CLI 急救：

```bash
xacpx plugin disable <id>
xacpx plugin remove <id>
```

插件中心 **已安装** 支持启停、重载、JSON Schema 配置、`loadError`、Web UI 标签与卸载；**插件市场** 安装 npm 包；**本地私有** 安装本地目录，或点击 **用 Agent 创造插件**，引导 Agent 依次调用 `plugin_sdk_docs` → `plugin_scaffold` → 写代码 → `plugin_install_local`。主机声明 Web Shell 能力时，还会显示 **Web Shell**，用于管理本地 Custom Web Root 或 Relay 账号 Shell。

需要整页接管时调用 `ui.replaceApp(render)`。宿主按完整视口渲染，插件停用或卸载后恢复官方外壳；同步抛错或异步 render 被拒绝时回退并显示失败卡片。自定义页面上方的低干扰 `xacpx` 控件和 `Esc` 可返回官方工作台或插件中心。安全模式会完全跳过插件模块。

```ts
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

如果希望前端在插件模块加载前接管整个文档，见[自定义 Web Shell](/zh/plugins/custom-web-shell)。

## 动态 Thread kind

`ui.registerThreadKind(registration)` 贡献一个不含 `kind` 的 adapter，并可附带 `create?: { label } | false` 与可选优先级。内置 adapter 使用优先级 `0`、owner `builtin`；Web 插件贡献默认优先级为 `10`。优先级越高越优先，同优先级按插件 id 字典序，再取同一 owner 的最新贡献。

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

`create: false` 隐藏创建入口。省略 `create` 时继承下一层提供者的决策，因此只覆盖 adapter 不会删掉内置菜单项。要隐藏本示例的 Direct 入口，把 `create: { label: "New bot" }` 改成 `create: false`，保留 adapter。禁用、重载与卸载会自动移除贡献；已打开的 Thread 回退到下一层提供者、内置或通用 adapter，无需重新选择。

通用 adapter 保留标题、时间线/历史、Composer 发送/取消、目标切换与 fork；关闭 `participants`、`policies`、`mentions`、`roundtable`、`worktree`、`persona`、`topicDrawer`、`stopAll`。安全模式（`?safe=1` 或 `/__rescue`）忽略插件覆盖。组件可读取注入 host 的 `kindRegistry`、`adapterFor(kind)` 与 `creatableKinds`。

## 包结构

推荐的目录布局：

```
my-channel/
├── package.json           # name, peerDependencies: { xacpx: ">=0.24.10-beta.18" }
├── tsconfig.json
├── README.md
├── src/
│   ├── index.ts           # default export XacpxPlugin
│   ├── channel.ts         # implements MessageChannelRuntime
│   ├── cli-provider.ts    # implements ChannelCliProvider (optional but strongly recommended)
│   ├── config.ts          # parse / validate options
│   └── ...                # gateway, signing, message codec, etc.
└── dist/                  # published build artifacts (src is not published)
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

将 `xacpx` 声明为 `optional` peer：本地开发时安装一份，运行时由 xacpx 提供。所有导入**必须**来自 `xacpx/plugin-api`，不可从 `xacpx/dist/*` 或 `xacpx/src/*` 导入（那是内部路径，不属于稳定 API 面）。

## 插件清单与导出

### `XacpxPlugin` / `WeacpxPlugin`

```ts
import type { XacpxPlugin } from "xacpx/plugin-api";
import {
  WEACPX_PLUGIN_API_VERSION,
  WEACPX_PLUGIN_MIN_CORE_VERSION,
} from "xacpx/plugin-api";

// New name (preferred):
const plugin: XacpxPlugin = {
  apiVersion: XACPX_PLUGIN_API_VERSION,            // 当前固定为 1
  minXacpxVersion: XACPX_PLUGIN_MIN_CORE_VERSION,  // 例如 "0.5.0"
  channels: [/* ... */],
};

export default plugin;
```

| 字段 | 是否必填 | 说明 |
| --- | --- | --- |
| `apiVersion` | 是 | 必须为字面量 `1`。xacpx 会在未来的破坏性变更中递增此值。`WEACPX_PLUGIN_API_SUPPORTED_VERSIONS` 列出当前 xacpx 所接受的版本号。 |
| `name` | 否 | 若设置，必须与 npm 包名完全一致（含 scope）；否则启动校验会拒绝该插件。 |
| `minXacpxVersion` | 推荐 | 插件所需的最低 xacpx 核心版本（如 `"0.5.0"`）。若已安装的 xacpx 版本较旧，加载会失败并提示 `upgrade xacpx`。官方插件必须设置；强烈建议第三方插件也设置。 |
| `compatibleXacpxVersions` | 否 | 显式版本范围（`x.y.z` / `>=x.y.z` / `^x.y.z`）。与 `minXacpxVersion` 同时声明时，两个约束须同时满足。 |
| `channels` | 否 | 频道定义列表，可为空（保留给未来的非频道扩展点）。 |

约束：

- 必须使用**默认导出**（`export default plugin`）。具名导出会被忽略。
- 每个守护进程只导入一次模块；避免顶层副作用（定时器、全局监听器等）。

### 兼容性错误

| 错误关键词 | 含义 | 用户操作 |
| --- | --- | --- |
| `requires xacpx >=X.Y.Z; ... upgrade xacpx` | 插件版本高于已安装的 xacpx | 将 `xacpx` 升级至 ≥ 该版本，或安装与当前 xacpx 兼容的插件版本 |
| `apiVersion N; supported: ...; install a compatible plugin` | 插件使用了 xacpx 不识别的 API 版本 | 升级或降级**插件**至与已安装 xacpx 兼容的版本 |
| `invalid plugin metadata` | `minXacpxVersion` / `compatibleXacpxVersions` 字段格式错误 | 联系插件作者或检查发布元数据 |

`xacpx plugin doctor` 会将这些错误以 `ERROR <plugin>: ...` 格式输出，适用于 CI 或发布前的预检。

### `ChannelPluginDefinition`

```ts
export interface ChannelPluginDefinition {
  type: string;
  factory: ChannelFactory;
  cliProvider?: ChannelCliProvider;
  retireChannel?: (ctx: ChannelRetireContext) => Promise<void>;
}
```

| 字段 | 是否必填 | 说明 |
| --- | --- | --- |
| `type` | 是 | 频道类型字符串，如 `"feishu"`、`"yuanbao"`。在进程内必须全局唯一。 |
| `factory` | 是 | 工厂函数；在守护进程启动时被调用以实例化 `MessageChannelRuntime`。 |
| `cliProvider` | 否 | 为 `xacpx channel add <type>` 提供解析和交互逻辑。不提供时，用户须手动编辑 `~/.xacpx/config.json`。强烈建议提供。 |
| `retireChannel` | 否 | `xacpx channel disable` / `xacpx channel rm` 的 CLI 生命周期钩子。core 在已加载插件中按类型分发，不会 import 插件包。用于一次性资源清理。 |

`type` 约束：不可为空，不可含 `:` 字符（chatKey 使用 `:` 作为分隔符），不可与已注册类型冲突（核心默认不注册任何频道类型）。

## 频道生命周期

### `ChannelFactory`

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

| 参数 | 说明 |
| --- | --- |
| `options` | 来自配置的 `channels[].options` 对象，类型为 `Record<string, unknown>`，未经预验证。请在工厂内部解析和验证。 |
| `deps.mediaStore` | xacpx 提供的临时媒体存储工具。处理图片或文件附件时使用。 |
| `deps.allowedMediaRoots` | 已注册的工作区 `cwd` 路径集合。决定哪些目录可作为 agent 输出的出站文件附件来源。 |

**工厂中只解析参数、初始化状态**，不要打开网络连接或读取外部令牌。所有副作用留给 `start()`。这样 `doctor` 和 `dry-run` 才能安全地导入插件。

示例：

```ts
factory: (options) => new MyChannel(options)

class MyChannel implements MessageChannelRuntime {
  private readonly config: MyConfig;
  constructor(options: Record<string, unknown> | undefined) {
    this.config = parseMyConfig(options); // throw on invalid config
  }
  // ...
}
```

### `MessageChannelRuntime`

```ts
export type ChannelStopReason = "shutdown" | "disabled" | "removed" | "logout";

export interface MessageChannelRuntime {
  id: string;

  isLoggedIn(): boolean;
  login(): Promise<string>;
  logout(): void | Promise<void>;

  start(input: ChannelStartInput): Promise<void>;

  stop?(reason?: ChannelStopReason): void | Promise<void>;

  createConsumerLock?(options?: ConsumerLockOptions): ConsumerLock;
  configureOrchestration?(callbacks: OrchestrationDeliveryCallbacks): void;

  notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void>;
  notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void>;
  sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void>;
  sendScheduledMessage?(input: ScheduledChannelMessageInput): Promise<void>;
  requestPermission?(request: ChannelPermissionRequest): Promise<ChannelPermissionDecision>;
  requestElicitation?(request: ChannelElicitationRequest): Promise<ChannelElicitationDecision>;
}
```

**`id`** — 唯一实例标识符。xacpx 当前要求 `id === type`，因此写成 `readonly id = "<type>"`。用于日志上下文。

**`isLoggedIn()`** — 同步纯函数。返回当前是否存在可用凭据。在启动前调用一次，用于判断是否需要 `login()`。

**`login()`** — 非交互式频道（OAuth、appKey/appSecret）通常返回一个状态字符串：

```ts
async login(): Promise<string> {
  if (this.isLoggedIn()) return "credentials configured";
  throw new Error("Provide options.appKey and options.appSecret in channels[].options");
}
```

交互式频道（微信二维码扫描）会阻塞直到登录完成。若频道不需要交互式登录，将 `cliProvider.supportsLogin` 设为 `false`。

**`logout()`** — **破坏性凭据移除。** 仅通过显式的频道移除（`xacpx channel rm <type>`）触发——绝不会作为正常关闭或重新登录的一部分被调用。签名为 `logout(): void | Promise<void>`。由于它会清除已存储的凭据，用户必须重新执行 `login()` / `xacpx channel add <type>` 才能重新连接，因此切勿在自己的清理路径中调用它。

**`start(input)`** — 频道开始接收消息的入口点。详见下方[入站消息](#入站消息)。

**`stop?(reason?)`** — 可选。**非破坏性**关闭钩子：释放运行时资源（关闭连接、取消定时器、清理内存会话），不触碰已存储的凭据。守护进程的 `stopAll` 优先调用 `stop()`，仅对 `stop()` 出现之前发布的频道回退到 `logout()`（那些插件的 `logout()` 只是无害的客户端停止）。`reason` 取值：`"shutdown"`（信号或启动失败清理）、`"disabled"` / `"removed"`（CLI 变更）、`"logout"`（显式登出命令）。新频道应实现它，不要依赖 `logout()` 回退。

**`createConsumerLock?(options?)`** — 可选。若频道需要**进程级互斥**（例如同一个微信账号同时只能由一个 xacpx 进程连接），则实现此方法。详见下方 `ConsumerLock`。

**`configureOrchestration?(callbacks)`**、**`notifyTaskCompletion(task)`**、**`notifyTaskProgress(task, text)`**、**`sendCoordinatorMessage(input)`** —— **旧接口。** Cordis 内核不构造 orchestration 服务，也不调用这些方法。定时与分组工作通过 Thread 运行，工作台直接读时间线。新插件把 `notifyTaskCompletion` / `notifyTaskProgress` 实现为空操作并省略 `configureOrchestration`；只有已发布插件需要继续编译时才保留签名。

**`sendScheduledMessage?(input)`** —— **旧接口。** 调度器把 Turn 写入 Thread 时间线，不再绕开频道正常回复路径投递。仅为已实现它的已发布插件保留。

**`requestPermission?(request)`** — 可选。交互式权限 UI（计划审批）。未实现表示该频道不支持交互式权限，broker 会 fail-closed。实现方必须校验响应者等于 `request.requester.senderId`，且必须只结算一次（首个终态决定生效）。

**`requestElicitation?(request)`** — 可选。交互式 ACP 表单 Elicitation UI。未实现表示该频道不支持 Elicitation，broker 会 fail-closed。仅为 `request.requester.senderId` 渲染，并返回平台认证过的响应者 id（绝不使用自报 id）；展示 `request.agent.name`，绝不用 agent 可控的 `message`/`title`/`description` 文本替代身份标识；呈现 `request.message`；提供互相独立的 Decline 与 Cancel 控件；允许用户在 Accept 前审阅并修改响应；待处理表单状态只保存在服务端内存中（绝不把答案值编码进 control id/URL，绝不持久化答案）；只结算一次——`ChannelElicitationDecision` 的每个成员都是用户动作，都需要经过认证的 `responderId`，不存在无响应者变体。外部取消（超时、回合销毁、agent `$/cancel_request`、关闭）不是用户决定：立即撤回 UI、停止收集输入，并 reject/抛出（或永不结算）——该终态取消由核心持有并自行以 `cancel` 结算。

## 入站消息

### `ChannelStartInput`

```ts
export interface ChannelStartInput {
  agent: ChatAgent;
  abortSignal: AbortSignal;
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  commandHints?: CommandHint[];
  coreVersion?: string;
  locale?: Locale;
  rpcGateway?: RpcGatewayPort;
  remoteAgentHost?: RemoteAgentHost;
  remoteAgentTransportReady?: (input: { transport: RemoteSessionTransport; instanceId?: string }) => void;
}
```

| 字段 | 用途 |
| --- | --- |
| `agent` | 命令/Thread 入口（`ChatAgent`）。调用 `await agent.chat(request)`，通过返回的响应或 `request.reply` 回复。 |
| `abortSignal` | 守护进程关闭信号。在 `aborted` 时停止所有长连接和定时器。 |
| `quota?` | 可选的频道自有出站预算。 |
| `logger` | 结构化日志记录器。 |
| `perfTracer?` | 性能追踪；把 `PerfSpan` 挂到 `ChatRequest.perfSpan`。 |
| `rpcGateway?` | 内核 RPC gateway。把 `POST /api/rpc` 与 `WS /ws/rpc` 转给它，不要再建第二套 API。 |
| `remoteAgentHost?` | 当本实例可能替已配对机器执行任务时提供。 |
| `remoteAgentTransportReady?` | 频道建立 connector 传输后回调；内核将它绑定到 remote Agent host 与 instance id。 |
| `commandHints?` | 内置命令目录，供输入框命令提示用。 |
| `coreVersion?` | xacpx 核心版本字符串。 |
| `locale?` | 当前运行时语言（`"en"` \| `"zh"`）。 |

结构化频道通过内核 `ChannelBridge` 把 `(channelId, accountId, chatKey)` 绑定到 Thread。入站文本走内核命令注册表与 `turns.send`；出站信封携带 `threadId`。频道不保留 Session 别名或第二套对话存储。

调用 agent：

```ts
const response = await input.agent.chat({
  accountId,                       // 本频道的账号 id
  conversationId: chatKey,         // 你为本次入站消息构造的 `<type>:<...>` chatKey
  text,
  ...(replyContextToken ? { replyContextToken } : {}),
  ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  metadata: { channel: "<type>", chatType: "group", origin: "human" as const },
  reply: async (segment) => { await this.sendText(chatKey, segment); },  // 流式分段
});

if (response.text) await this.sendText(chatKey, response.text);          // 最终回复
```

`ChatRequest` / `ChatResponse` 从 `xacpx/plugin-api` 导出。`reply` 用于流式推送回合中的分段；一旦使用了它，`response.text` 就是最终消息。完整的 `ChatRequest` 还携带 `media`、`humanStopSignal`、`onToolEvent` / `onThought` / `onPlan` / `onUsage` / `onCommands` 旁路通道、`perfSpan`，以及路由元数据（`channelMessageId`、`authenticatedHuman`、`senderId`、`isOwner`、`boundSessionAlias` 等）。完整的入站请求示例见 `packages/channel-weixin/src/weixin/messaging/handle-weixin-message-turn.ts`。

`start()` 返回后，保持对 `agent`、`quota` 和 `logger` 的引用直到 `stop?()` / `logout()` 被调用或 `abortSignal` 触发——`start()` 返回后不会再次传入它们。

`start()` 通常是一个长期运行的 Promise，在回调注册完成后返回。消息循环可在后台异步持续运行。

## 国际化（i18n）

xacpx 的界面语言由 `config.language`（`en` | `zh`）控制，缺省按系统 locale 推断。频道插件可以让自己的用户可见文本跟随同一个语言。

**从 `ChannelStartInput.locale` 读取语言**（在 `start(input)` 内，类型 `Locale`，从 `xacpx/plugin-api` 导出）。这是**推荐**来源——核心按值传入，与模块实例无关。

`xacpx/plugin-api` 也导出了 `getLocale()`，但**不要把它当作主来源**：插件包与 daemon 通常各自打包了一份独立的 i18n 状态，`getLocale()` 读到的是插件这一份，未必反映 daemon 的 `config.language`。它只适合作兜底。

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

**不要本地化“用来匹配”的字符串**：凡是拿来匹配用户输入或外部工具输出的词（例如中文中断词「停止」「取消」、或匹配 acpx 输出的标记），必须是与界面语言无关的固定常量，**不**随 `locale` 切换——中文用户不论界面是什么语言都会打「停止」。

## 回复与媒体

### `OutboundQuota`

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

该抽象源自微信的 24 小时主动消息限制。其他频道（Feishu、Yuanbao）实际上没有配额限制，但 xacpx 对所有频道使用同一个接口门面以简化编排调度。

最常用的两个方法：

- **`onInbound(chatKey)`** — 每次收到用户消息时调用。为该 chatKey 重置 24 小时窗口。
- **`reserveFinal(chatKey)`** — 发送最终回复前调用。返回 `true` 表示可发送；返回 `false` 表示配额已耗尽。`false` 时，将内容加入队列，等下次入站后重试。

非微信频道通常可按如下方式实现出站：

```ts
async sendFinalText(chatKey: string, text: string) {
  if (!this.quota?.reserveFinal(chatKey)) {
    this.quota?.enqueuePendingFinal(chatKey, [{ text }]);
    return;
  }
  await this.gateway.sendText(chatKey, text);
}
```

### `AppLogger`

```ts
export interface AppLogger {
  debug: (event: string, message: string, context?: LogContext) => Promise<void>;
  info: (event: string, message: string, context?: LogContext) => Promise<void>;
  error: (event: string, message: string, context?: LogContext) => Promise<void>;
}
```

使用示例：

```ts
await logger.info("feishu.inbound.message", "received message", { chatKey });
```

规范：
- 事件代码使用 `<channel>.<area>.<verb>` 格式，如 `"feishu.inbound.message"`、`"yuanbao.gateway.connected"`。
- 从 `context` 对象中去除密钥和个人信息（PII）。不要包含 `appSecret` 或用户令牌。
- 守护进程已自动添加时间戳和 PID，无需重复记录。

日志写入 `~/.xacpx/runtime/app.log`，可通过 `xacpx doctor --verbose` 查看。

### 旧编排回调

```ts
export interface OrchestrationDeliveryCallbacks {
  markTaskNoticeDelivered: (taskId: string, accountId: string) => Promise<void>;
  markTaskNoticeFailed: (taskId: string, errorMessage: string) => Promise<void>;
}
```

这些类型以及 `configureOrchestration` / `notifyTaskCompletion` / `sendCoordinatorMessage` 方法仍保留在频道接口中，以便已发布插件继续编译与加载。Cordis 内核不会构造 orchestration 服务，也不会调用它们；定时与分组任务通过 Thread 与调度器运行。

新频道插件应把 `notifyTaskCompletion` 与 `notifyTaskProgress` 实现为空操作，并省略 `configureOrchestration`。

### `ConsumerLock`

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

当频道使用单点凭据连接到持久网关会话，且多个 xacpx 进程同时连接会导致相互断连时（微信 Web 协议是典型示例），请实现 `createConsumerLock`。纯 HTTP Webhook 或使用独立 Bot ID 的频道（Feishu 自建应用、Yuanbao 多 Bot）无需此功能。

实现注意事项：
- 使用文件锁（`proper-lockfile` 或自定义 `fcntl`）实现物理互斥。
- `acquire` 失败时，抛出带有元数据的错误（参见 `ActiveWeixinConsumerLockError`），以便守护进程在日志中报告"另一进程持有锁，pid=xxx"。
- `release` 必须幂等。
- 核心 runtime 锁先取得，随后为**每一个**提供 lock 的渠道各取得一把 fence（不再只取第一把），按渠道 id 确定顺序严格串行 acquire，部分冲突时按相反顺序回滚；诊断事件前缀使用该渠道自己的 id。
- `options.lockFilePath` 是**按 config 根作用域**的路径（当前 config 根 runtime 目录下的 `<channelId>-consumer.lock.json`）。两份 config 根会拿到不同路径，因此不能用它承载凭据级或全局命名空间。若互斥必须机器全局成立（Discord：每个 Bot Token 只允许一条 Gateway 会话），请自行在用户全局 core home 下派生路径，并忽略注入的 lockFilePath。
- 锁文件元数据不可读时必须 fail-closed：有限次数重读后拒绝启动；绝不要 `rm()` 自己读不懂的锁文件，那等于删除另一个活跃进程的 fence。

参考实现：[`packages/channel-weixin/src/weixin/monitor/consumer-lock.ts`](https://github.com/gadzan/xacpx/blob/main/packages/channel-weixin/src/weixin/monitor/consumer-lock.ts)（config 作用域）与 [`packages/channel-discord/src/channel.ts` 的 `createConsumerLock()`](https://github.com/gadzan/xacpx/blob/main/packages/channel-discord/src/channel.ts)（用户全局、按 Bot Token）。

## 配置

### `ChannelRuntimeConfig`

```ts
export interface ChannelRuntimeConfig {
  id: string;
  type: string;
  enabled: boolean;
  options?: Record<string, unknown>;
}
```

- `id === type`（多实例支持计划中，暂未提供）。
- `enabled: false` 的频道不会被守护进程实例化，但仍会出现在 `xacpx channel list` 中。
- `options` 是任意 JSON 对象；由工厂解析。建议编写专用的 `parseMyConfig(options): MyConfig` 函数，输入非法时抛出可读的错误，然后让构造函数信任其结果。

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

### CLI 提供者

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

`xacpx channel add <type>` 的所有行为均由 CLI 提供者驱动。各方法契约：

- **`type` / `displayName`** — `type` 必须与 `ChannelPluginDefinition.type` 一致。`displayName` 用于交互式提示（如 `"Feishu"`）。
- **`supportsLogin`** — `true` 表示 `xacpx channel login <type>` 会触发交互式凭据获取（目前仅微信支持）。`false` 表示所有凭据通过 `channels[].options` 传入。
- **`parseAddArgs(args)`** — 从 `xacpx channel add feishu --app-id x --app-secret y` 解析 CLI 标志。返回 `{ ok: true; input: ChannelCliInput }` 或 `{ ok: false; message: string }`。不要抛出异常——错误一律使用 `ok: false`。遇到未识别的标志必须立即返回 `ok: false`。
- **`buildDefaultConfig(input)`** — 将已填充完整的 `ChannelCliInput` 转换为适合写入 `~/.xacpx/config.json` 的 `ChannelRuntimeConfig`。`id` 必须等于 `type`。
- **`validateConfig(config)`** — 返回验证问题数组（不要抛出异常）。两种类型：`{ kind: "missing-required-field"; flag: string; message: string }` 和 `{ kind: "invalid-config"; message: string }`。`missing-required-field` 的 `flag` 字段是缺失的 CLI 标志（如 `"--app-id"`）。
- **`renderSummary(config)`** — 返回 `xacpx channel show <type>` 的显示行。**密钥字段必须显示为 `***`**，不得明文打印。
- **`promptForMissingFields(input, io)`** — 仅在 `io.isInteractive()` 为 `true` 时调用。使用 `io.promptText` / `io.promptSecret` 填充缺失字段。`promptSecret` 不会在终端回显。

辅助类型：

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

`parseBooleanFlag` 和 `takeFlagValue` 辅助函数**当前未**从 `xacpx/plugin-api` 运行时导出。两个官方插件（`@ganglion/xacpx-channel-yuanbao`、`@ganglion/xacpx-channel-feishu`）各自携带私有副本——直接复制 [`packages/channel-yuanbao/src/yuanbao-provider.ts`](https://github.com/gadzan/xacpx/blob/main/packages/channel-yuanbao/src/yuanbao-provider.ts) 的前约 10 行即可。

### ChatKey 约定

`chatKey` 是跨所有频道的全局唯一会话标识符：

```
<channelId>:<channel-internal-id>
```

示例：
- 微信：`weixin:<accountId>:<userId>`（群聊：`weixin:<accountId>:group:<groupId>`）
- 飞书：`feishu:<accountId>:<chatId>`（话题：`feishu:<accountId>:<chatId>:thread:<threadId>`）
- 元宝：`yuanbao:<accountId>:<chatType>:<target>`（`chatType` 为 `direct` 或 `group`）

频道必须：
1. 为入站消息构造 `<type>:<...>` 格式的 chatKey，并作为 `conversationId` 传入 `agent.chat(request)` 对象。
2. 在将 chatKey 转换回内部 ID 用于出站消息时，去掉 `<type>:` 前缀。
3. 在 `notifyTaskCompletion` 等回调中，先检查 `task.chatKey` 是否以 `<type>:` 开头再处理——否则立即返回（守护进程会向所有频道广播）。

## 测试插件

最低推荐测试覆盖：

1. **单元层**（无 xacpx 依赖）：配置解析/验证函数、消息编解码、签名算法、chatKey 的构造与解析。
2. **CLI 提供者单元测试**：向 `parseAddArgs` 传入各种参数组合并断言结果 `ChannelCliInput`；向 `validateConfig` 传入故意残缺的配置并断言问题列表。
3. **频道契约测试**：实例化 `MyChannel(options)`，注入假的 `ChannelStartInput`（模拟 `OutboundQuota` 和 `AppLogger`），断言一条入站消息能到达假的 `agent.chat`。
4. **集成层**（可选）：在测试中运行 `runCli(["channel", "add", "<type>", ...])`，断言 `~/.xacpx/config.json` 被正确写入。

示例参见 `tests/unit/packages/channel-feishu/feishu-start-wiring.test.ts` 和 `tests/unit/channels/channel-plugin.test.ts`。

### 启动时的验证规则

守护进程会验证每个导入的插件（`src/plugins/validate-plugin.ts`）。任何验证失败都会拒绝注册并给出可操作的错误信息：

| 检查项 | 失败信息 |
| --- | --- |
| `apiVersion === 1` | `unsupported plugin apiVersion` |
| `name`（若设置）必须与 npm 包名一致 | `plugin name does not match package name` |
| 每个频道 `type` 不为空且不含 `:` | `channel type must be non-empty / must not contain ":"` |
| 单个插件内无重复 `type` | `plugin registers duplicate channel type` |
| 同一进程中没有两个插件注册相同的 `type` | `channel type ... is already provided by ...` |
| 同一频道类型不能重复注册 | `channel type is already registered: <type>` |

CLI 不会自动禁用验证失败的插件。用户须手动运行 `xacpx plugin disable <name>` 或修复问题后重新运行 `xacpx plugin doctor`。

### plugin doctor 诊断

`xacpx plugin doctor` 输出（来自 `src/plugins/plugin-doctor.ts`）：

| 级别 | 消息模式 | 含义/操作 |
| --- | --- | --- |
| `error` | `package not installed in plugin home; run xacpx plugin add <name>` | 插件已在配置中声明但未安装。重新安装。 |
| `error` | `failed to import plugin: ...` | 包已安装但导入失败。查看调用栈——通常是依赖版本冲突或缺少 `dist`。 |
| `error` | `unsupported plugin apiVersion` | 验证失败。 |
| `error` | `channel type X is already provided by ...` | 两个插件声明了相同类型。移除其中一个。 |
| `error` | `channel X is configured but no enabled plugin provides it` | 配置中引用了某频道但无匹配的已启用插件。运行 `xacpx plugin add` 或 `xacpx plugin enable`。 |
| `warn` | `plugin is installed and valid but disabled; run xacpx plugin enable` | 已安装但 `enabled: false`。 |
| `error` | `channel X is configured but provider plugin is disabled` | 频道已配置但提供者插件被禁用——守护进程启动将失败。运行 `plugin enable` 或 `channel disable`。 |
| `ok` | `plugin is installed and valid; channels: ...` | 健康。 |

在运行 `xacpx restart` 之前，使用此表验证插件是否达到 `ok` 状态。

## 发布插件

### 官方插件命名

官方插件路径为 `packages/channel-<type>/`，发布为 `@ganglion/xacpx-channel-<type>`。第三方插件可使用任意 npm 包名，但若设置了 `XacpxPlugin.name`，**必须**与 npm 包名完全一致。

`xacpx plugin known` 列出的官方插件：

```text
- feishu   @ganglion/xacpx-channel-feishu   Feishu channel
- yuanbao  @ganglion/xacpx-channel-yuanbao  Tencent Yuanbao channel
- discord  @ganglion/xacpx-channel-discord  Discord channel
- relay    @ganglion/xacpx-channel-relay    Relay hub connector (drive this instance from a self-hosted relay hub)

安装：
  xacpx plugin add <package>
```

第三方插件通过 npm 本身发现（搜索/GitHub/README），不出现在 `plugin known` 中。若你发布第三方频道插件，请在 README 中直接提供 `xacpx plugin add <your-package-name>` 命令。

### 发布前检查清单

- `dist/` 中同时包含 `.js` 和 `.d.ts` 文件。
- `peerDependencies.xacpx` 使用 `>=x.y`（而非 `^x.y`），避免锁定次要版本。
- `peerDependenciesMeta.xacpx.optional = true`（否则 npm 可能尝试将 xacpx 安装到插件目录中）。
- 发布产物仅从 `xacpx/plugin-api` 导入。可用 `bunx publint` 验证。
- 纯 ESM：`"type": "module"`。

### 插件生命周期 CLI 命令

| 阶段 | 命令 | 效果 |
| --- | --- | --- |
| 安装 | `xacpx plugin add <pkg> [--version <v>]` | 将包 `bun add` / `npm install` 到 `~/.xacpx/plugins`，导入并验证，写入 `plugins[]` |
| 升级 | `xacpx plugin update <pkg> [--version <v>]` 或 `--all` | 重新安装，重新导入并验证；`--version` 更新 `plugins[].version` |
| 检查 | `xacpx plugin doctor [<pkg>]` | 对每个插件和频道进行只读健康报告 |
| 禁用 | `xacpx plugin disable <pkg>` | 将 `plugins[].enabled` 设为 `false`；包保留已安装状态 |
| 重新启用 | `xacpx plugin enable <pkg>` | 将 `enabled` 设为 `true` |
| 移除 | `xacpx plugin remove <pkg>`（别名：`rm`） | 卸载 npm 包并从 `plugins[]` 中移除；**不会**自动从 `channels[]` 中移除 |
| 频道 | `xacpx channel add/rm/enable/disable/show/list <type>` | 通过插件的 `cliProvider`（若提供）修改 `channels[]` |
| 激活 | `xacpx restart` | 守护进程重新导入所有已启用的插件 |

每个插件命令均接受 `--restart` / `--no-restart`；交互式终端默认弹出提示。

### 模块缓存语义

守护进程在启动序列的第 3 步导入每个插件，**模块对象在守护进程整个生命周期内缓存**。`xacpx plugin update` 只改变磁盘内容——运行中的守护进程在 `xacpx restart` 之前不会加载新代码。

`plugin add/update/remove` CLI 命令在一个独立的短生命周期 Node 进程中运行，因此其导入验证使用磁盘上的版本。"CLI 显示有效"到"守护进程实际加载新版本"之间，恰好差一次 `xacpx restart`。

### 回滚行为

| 失败点 | 行为 | 恢复方式 |
| --- | --- | --- |
| `plugin add` 导入失败 | CLI 立即报错；**配置不写入** | 修复包或尝试不同的 `--version` |
| `plugin add` 验证失败 | CLI 立即报错；**配置不写入** | 修复插件元数据 |
| 跨插件类型冲突 | `add` 时不检测；由 `plugin doctor` 或守护进程启动时捕获 | 每次安装后运行 `xacpx plugin doctor` |
| `plugin update` 导入/验证失败 | CLI 报错；若 `plugins[].version` 已设置，回滚到之前版本 | 查看错误；手动 `xacpx plugin add <pkg>` 回到最新版 |
| 守护进程启动导入失败 | 守护进程退出；错误写入 `~/.xacpx/runtime/app.log` | 运行 `xacpx plugin doctor`；用 `plugin disable <name>` 临时绕过 |
| `channel add` cliProvider 验证失败 | CLI 报告缺失的字段 | 补充缺失的字段 |

### 参考实现

| 包 | 路径 | 重点学习内容 |
| --- | --- | --- |
| `@ganglion/xacpx-channel-feishu` | `packages/channel-feishu/` | 标准 OAuth2/自建应用、HTTP Webhook、@提及处理、群聊/私聊路由 |
| `@ganglion/xacpx-channel-yuanbao` | `packages/channel-yuanbao/` | 长连接 WebSocket、自定义签名、消息去重、心跳通知 |
| `@ganglion/xacpx-channel-weixin` | `packages/channel-weixin/` | 二维码配对、`supportsLogin: true`、`ConsumerLock`、媒体管线与配额管理 |

每个官方包均包含 `src/index.ts`（插件入口）+ `src/channel.ts`（运行时）+ `src/<type>-provider.ts`（CLI 提供者）。并行阅读是理解模式的最快方式。
