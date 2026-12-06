# Bot 能力乐高化设计蓝图

日期：2026-12-06
状态：提请评审，实施顺序待确认
基线：`1a523604`，包含 Web Shell Core #725 与 Browser SDK / Custom Web Shell #726

## 1. 目标与范围

用户和 Agent 可以停用、替换、派生自己的实现，或重写官方预制的路由、人设、记忆、群组和子话题能力。现有会话、Bot、成员、父子话题和历史原位可读。现有 44 条 Core RPC 的名称、输入、输出及错误语义保持兼容，本地与 Relay 使用同一套契约。默认安装体验保留既有产品形态。

本阶段排除核心九表拆分、每插件一库的协调事务、全量迁移 Core RPC、通用 DAG 工作流引擎及开放任意 Thread kind 写入。插件的工作区与执行请求经过 Workspace / Runtime Port。进程启动、路径校验、工作区删除与租约回收由端口背后的受信服务负责。

下列文件路径均从仓库根目录起算。代码块中的接口为拟增加的契约。

## 2. 内核与插件的职责

内核保有 `src/threads/schema.ts` 中的 `workspaces`、`threads`、`profiles`、`members`、`turns`、`work_items`、`attempts`、`events`、`receipts`。执行与恢复依赖 `work_items → members → profiles`、`attempts → work_items` 和 Thread 所有权链。成员可用性、原子创建、事件序号、请求幂等、CAS、租约、取消、清除代际、重启恢复及副作用不明时的 `indeterminate` 仍由 Thread 服务及调度器裁决。SQLite 单主接受写入，Relay 转发 RPC 与有序投影。交互授权、资源租约和隔离策略的执行也留在内核。

官方预制插件通过 `PluginHost` 注册，首次安装默认启用，已有显式停用选择保留。启动时以当前产品兼容实现为缺省，允许关闭贡献或切换提供方。关闭插件不移除 Core RPC，不删除或重写已有记录。插件派生实现使用独立 ID，路由替换由显式优先级决定，Core 对最终结果作校验。

| 预制插件 | 负责 | 使用的内核原语 |
| --- | --- | --- |
| `plugin-router` | 取代 bootstrap 直挂的 `DefaultRouterPlugin`，实现人工指定成员、Group `@mention`、圆桌、目标 Agent 与 lead 路由 | 只读候选快照、路由结果提交 |
| `plugin-persona-bot` | Direct Bot 配方、人设编辑、Direct 面板。对每个获准执行的成员把该成员的 `profiles.instructions` 注入 provider prompt | 原子创建、`thread/turn.before`、Core profile/member 引用 |
| `plugin-group` | 组建群组、成员与策略 UI，使用现有参与者和策略契约 | 创建原语、`participants.*`、`policies.*` |
| `plugin-topic` | 子话题抽屉、父子关系的创建配方、fork 交接模式与展示 | 权限及层级校验、原子创建、`threads.fork`、一次性交接记录 |
| `plugin-memory` | 基于已提交事件取材，生成有边界的记忆提示，完成后提交游标推进 | 有界历史查询、`thread/turn.before`、`thread/after-turn`、Core 游标提交 |

当前 `src/threads/plugin/default-router-plugin.ts` 直接读 SQL。人设和游标已有列，统一调度器取执行参数时尚未消费它们。圆桌已有选全员规则，持久接力和 Worktree 生命周期不作为现成能力交付。

## 3. 四个实施前置扩展口

### 3.1 Router 只读端口

涉及 `src/kernel/context.ts`、`src/threads/types.ts`、`src/threads/thread-service.ts`、`src/threads/plugin/{threads-plugin,default-router-plugin,store}.ts`。SQLite 在一笔只读事务中构造快照。插件读取 DTO，身份和范围由宿主派发。

```ts
type ThreadRouteCandidate = Readonly<{
  memberId: string
  profileId: string
  name: string
  agent: string
  role: string
}>

type ThreadRouteSnapshot = Readonly<{
  threadId: string
  turnId: string
  kind: ThreadKind
  clearEpoch: number
  threadRevision: number
  turnRevision: number
  text: string
  policy: Readonly<Policy>
  target?: Readonly<SwitchTarget>
  requestedMemberIds: readonly string[]
  candidates: readonly ThreadRouteCandidate[]
}>

type ThreadRouteDecision =
  | { kind: "select"; memberIds: readonly string[] }
  | { kind: "reject"; reason: string }
  | { kind: "pass" }

type ThreadRouteHandler = (
  snapshot: ThreadRouteSnapshot
) => ThreadRouteDecision | void | Promise<ThreadRouteDecision | void>

interface ThreadRoutingPort {
  snapshot(turnId: string): ThreadRouteSnapshot
  register(handler: ThreadRouteHandler, options?: { priority?: number }): () => void
}
```

优先级由高到低，平级按插件 ID 稳定排序，同一插件按注册顺序。第一个 `select` 或 `reject` 生效，`pass` 与空返回继续。适配现有 `ctx.bail` 时把 `pass` 归一为空返回。迁移期适配旧 `{ agent }` 和 `{ memberIds }` 结果，旧结果也走同一校验。拒绝以可读原因结束本次 Turn。空、重复、越界或失效成员属于无效决策。提交事务重读 Turn、Thread revision/epoch 与成员可用性，失败按现有并发契约报告。

官方顺序为显式指定成员、Group 已匹配的 mention、圆桌、显式目标 Agent、lead。无法匹配时交给下一个提供方。无人接管时沿用合法的显式参与者，随后沿用尚有效的已记录计划，最后为通用可聊 Thread 选择一个合法 lead 或稳定排序首成员。无成员时返回明确错误。对既有替换插件保留现有 fallback 的兼容适配，相关调整须经契约测试而非静默改变部署行为。

### 3.2 原子组合创建

涉及 `src/threads/thread-service.ts`、`src/threads/types.ts`、`src/threads/plugin/rpc-handlers.ts`。现有 `ThreadRpcHandlers.createThread` 分别确保工作区、创建 Thread、查建 profile 并绑定 lead、追加生命周期事件。将这些步骤收口到同一 `BEGIN IMMEDIATE`，私有 SQL 助手接收同一个 `DbSession`。CLI、频道适配和现有 RPC 复用该原语。

```ts
type ThreadProfileRef =
  | { profileId: string }
  | { ensure: CreateProfileInput }

interface CreateThreadBundleInput {
  ownerInstanceId: string
  thread: Omit<CreateThreadInput, "workspaceId">
  workspace: { id: string } | { ensure: CreateWorkspaceInput }
  members: readonly { profile: ThreadProfileRef; role: string }[]
}

interface CreateThreadBundleResult {
  thread: Thread
  members: readonly Member[]
  event: ThreadEvent
}

interface ThreadCreationPort {
  createBundle(input: CreateThreadBundleInput): CreateThreadBundleResult
}
```

入口从可信环境解析 owner。事务内验证 Parent、Workspace、profile removal phase、成员角色、现有引用和执行目标约束，保持当前 RPC 可接受的成员配置。Thread、成员、事件和已存在的幂等回执机制在需用时同事务提交。故障时全量回滚。提交后再发布事件。SQLite 提交与物理工作区创建属于不同故障域，物理准备继续走 Workspace Port，现阶段组合创建不为插件执行任意 I/O。

### 3.3 Hook 契约、游标与在途工作

涉及 `src/kernel/{context,plugin-host,rpc-service}.ts`、`src/threads/{types,thread-service}.ts`、`src/threads/plugin/{threads-plugin,turn-scheduler}.ts`。

```ts
interface PluginTurnScope {
  threadId: string
  turnId: string
  workItemId: string
  attemptId: string
  memberId: string
  clearEpoch: number
  attemptGeneration: number
}

interface ThreadTurnBeforeEvent extends PluginTurnScope {
  input: { text: string }
  profile: Readonly<Pick<Profile, "id" | "persona" | "instructions">>
  annotations: Record<string, JsonValue>
  veto?: string
}

interface ThreadAfterTurnEvent extends PluginTurnScope {
  status: "completed" | "cancelled" | "failed" | "indeterminate"
  resultSeq?: number
  text?: string
}

interface ThreadMemoryPort {
  snapshot(scope: PluginTurnScope, limit: number): {
    cursor: number
    throughSeq: number
    events: readonly ThreadEvent[]
  }
  advance(input: {
    scope: PluginTurnScope
    expectedCursor: number
    throughSeq: number
  }): "advanced" | "unchanged" | "stale"
}

interface ThreadPluginEvents {
  "thread/turn.before"(event: ThreadTurnBeforeEvent): void | Promise<void>
  "thread/route": ThreadRouteHandler
  "thread/after-turn"(event: Readonly<ThreadAfterTurnEvent>): void | Promise<void>
}
```

- **Before** 串行，允许变更 provider 输入、写自身命名空间注解或 veto。人设/记忆由插件产出，原始用户消息仍按原样持久化。插件输出有长度上限，Core 在 await 后重验 claim/代际并持久化实际运行快照后启动 provider。veto 或异常沿现有 claim 失败路径结算。
- **Route** 使用 3.1 的快照和返值。候选选择不提供权限、driver 或工作目录的越权覆盖。
- **After** 在结算事务提交后并行通知，是即时投影/维护入口。回调失败不改已提交结果。Memory 按成员与 epoch 有界读事件，只有成功的对应 Attempt 可以提交已纳入上下文的 `throughSeq`，Core 校验它不超过得到的历史边界、使用游标 CAS 并保持单调。未收到通知时，下次 before 从已提交 Attempt/事件补算，重复调用不重复推进，失败、取消或清除后不推进旧游标。先用原有游标与注解，已有证据不足则安全地从原游标重读。
- 禁用/替换时停止接纳旧提供方的新 Hook 调用。已经进入 Hook 的调用完成后输出仍须过 Core CAS，已持久化执行快照的 Attempt 由现有调度器完成。运行中保留必要的旧 Hook 调用引用至结束，Core 租约与 heartbeat 连续，解绑只影响插件自己的注册。新工作使用新提供方。崩溃时按 `transitions.ts` 和租约恢复，副作用不明的已启动 Attempt 不自动重放。关闭插件后过期的 UI contribution 与插件 RPC 由 effect scope 注销。
- 需要可重试的 follow-up 时，另行引入落在 Core 事务中的带幂等键请求，由调度器消费。这一波中，after 不能私自触发可重试的 provider 调用或替代调度器。

### 3.4 Web KindRegistry

涉及 `packages/web/src/thread/{kind-adapters,plugin-ui,store}.ts`、`ThreadSidebar.vue`、`ThreadHeader.vue`、`ThreadDialog.vue`、`ThreadPane.vue`。Wave 1B 的 `PluginUIHost`、`ui.replaceApp()` 和 `packages/web/src/sdk/xacpx-client.ts` 已提供扩展和完整替换入口。在默认 Web Shell 中扩充注册能力，保留 Browser SDK 协议；自定义 UI 仍按现有 ready / 回退约定工作。

```ts
interface ThreadKindRegistration {
  kind: ThreadKind
  adapter: Omit<ThreadKindAdapter, "kind">
  create?: Readonly<{ label: string }>
  priority?: number
}

interface KindRegistry {
  adapterFor(kind: string | undefined): ThreadKindAdapter
}

interface WorkbenchUI {
  registerThreadKind(registration: ThreadKindRegistration): () => void
}
```

每个插件 effect scope 拥有注册及其注销。取启用且优先级最高的贡献，平级按插件 ID 决定。菜单仅显示已启用的创建贡献，创建表单、头部动作和面板复用现有 slot/view；会话身份、时间轴、Composer、交互与错误恢复使用内核视图模型。未知或无提供方时返回通用适配器，保留 Thread 标题、历史、发送和取消，隐藏缺少提供方的附加入口。默认 shell 自动恢复到下一可用贡献，无需重选当前 Thread。

第一阶段注册只接受已知的 `session/direct/group/topic`。通用适配器覆盖缺省和已到达 UI 的未知值。Wire 层的 `threadKindSchema` 维持现有枚举，旧客户端继续解码已有类型。以后若要接收插件新 kind，先定义兼容投影与协商再单独评审。

## 4. 协议、数据与恢复

`packages/relay-protocol/src/rpc/{definitions,entities,registry}.ts` 管理 44 条外部契约。Core 注册长期存在，插件自有动作使用 `plugin.<id>.*`，通过 `plugins.list` 的能力清单做发现及版本探测。Relay HTTP 校验账号拥有的实例，经 `rpc.unified` 转发至 `packages/channel-relay/src/channel.ts` 和 `src/kernel/ports/rpc-gateway.ts`。会话 owner 实例承担 SQLite 写入与事件序号，`executionInstanceId` 仅选择 Runtime 目标。插件扩展沿现有认证与事件 schema，不能改写已认证的 owner 标识。

现有九表原地使用，保留 ID、引用、游标、序号和版本。历史 `direct/group/topic` 继续按原 kind 解码。停用插件只撤贡献，保留数据与核心读写。未来如确有 additive schema 或插件命名空间 KV 需求，先提供带版本和校验和的 migration ledger、升级前一致性 SQLite 备份、事务化升级、重复执行验证与回滚演练。回滚前留存新库并明确处理升级后的写入。更早的异构持久化格式单列导入与验收，不能从当前九表兼容性推导已能直接导入。

| 场景 | 可观察结果 | 验收证据 |
| --- | --- | --- |
| 旧版客户端调用现有 Core RPC | 输入、投影、错误与分页行为照旧 | 本地和 Relay 共用契约 fixtures |
| 插件热禁用或替换 | 历史仍可打开、可聊，旧 contribution 与插件 RPC 退出，新工作采用新提供方 | 同一 Thread 上测试禁用、替换、重新启用 |
| 成员在自定义路由 await 中变更 | 旧结果过不了版本、代际或成员校验 | 暂停 Hook 后修改真实成员，验证无新 Attempt |
| 重复发送或 Relay 重连 | 只产生一份 Turn，时间轴可续读 | 相同请求 ID、事件重放、通过 owner 查询 |
| 领取任务后崩溃 | 已启动副作用不明时进入人工可见状态，未启动工作按租约恢复 | 在 claim/start/settle 边界注入停机 |
| 创建任一步失败 | 无半个 Thread、孤儿成员或提前发布的事件 | 对每个写入步骤注入失败，重开 SQLite 检查 |
| 老库加载、停用、回滚 | 九表数据、FK、游标与事件序号可核对 | 使用真实格式的老库 fixture，比对身份和顺序 |
| A 持有 Thread、B 执行 | 两端角色清晰，A 保有唯一写入权，用户可取消并重连恢复投影 | 在 Relay 下验证跨机发送、取消、权限和恢复 |

## 5. 候选实施波次

下表供评审定序。Phase 1 的契约是后续工作的依赖，Phase 2 可按文件边界并行。Phase 3 需要独立用例与验收。

| 波次 | 交付与文件所有权 | 进入下一波的门槛 |
| --- | --- | --- |
| Phase 1 · 内核前置能力 | `src/threads/**`、`src/kernel/context.ts`、插件生命周期与必要协议适配。交付只读路由、原子创建和 Hook 生命周期 | 44 条 RPC fixtures、事务失败与重放、旧库、插件热禁用、Local/Relay 的核心契约全部通过 |
| Phase 2 · 官方预制能力 | 官方插件模块、bootstrap 注册及 `packages/web/src/thread/**` 的 KindRegistry 和贡献点。Persona / Router 可先跑通，Group / Topic / Memory 分别验收 | 可切换 Router；默认人设实际进入 prompt；成员与 Topic 往返；Memory 成功推进且可重放；Web 默认和自定义 Shell 可恢复、旧数据可读 |
| Phase 3 · 可选耐久编排与 Worktree | 仅在出现实际需求时扩展 `src/threads/**` 的持久计划与 Workspace Port 的资源生命周期，协议与 UI 增量加能力 | 接力依赖、预算、重复投递及副作用恢复可验证，Worktree 的创建、取消、失败回收与重启证据齐全 |

各波提交需通过类型、现有单元测试和新增契约回归。Phase 2 用隔离的本机与 Relay 验证栈亲手验收创建、发送、替换、撤销、清除和历史恢复。Web 针对手机、窄窗、宽屏、深浅色和减少动态效果验证贡献启停与通用降级。文档更新按仓库门禁校验。
