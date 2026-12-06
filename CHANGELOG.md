# Changelog

## [web 0.1.1-beta.1] - 2026-12-06

### Fixed

- Registered `/__rescue` and `/__rescue/*` safe-mode routes with auth-redirect preservation and sticky safe-session state (#738).
- Aligned local workbench instance discovery with paired UUIDs, auto-detected Relay routing in the browser client, added Topic creation in the Topic drawer, updated local host metadata, and protected built-in plugin cards (#738).
- Preserved loaded workspaces on partial discovery errors and ignored cold `runtime-probe-unavailable` model probes in `ThreadDialog` (#740).

## [relay 0.14.13-beta.2] - 2026-12-06

### Fixed

- Aggregated account-scoped `remote.instances.list` directly on Hub `/api/rpc` when no top-level `instanceId` is passed (#739).

## [channel-relay 0.7.10-beta.2] - 2026-12-06

- Republished so its published `xacpx` peer floor tracks `0.24.11-beta.2`.

## [channel-web 0.1.1-beta.2] - 2026-12-06

### Fixed

- Aligned `/api/config`, `/api/instances`, and `/api/rpc` with the kernel's paired UUID (while rewriting legacy `local` aliases), disconnected active WebSockets on session logout, and handled WebSocket error events idempotently (#739).

## [0.24.11-beta.2] - 2026-12-06

### Fixed

- Restored a Thread/Workspace-backed `SessionResourceCatalog` on the Cordis kernel so `channel-relay` starts cleanly with `terminal.enabled`, migrated legacy `local`-owned Threads on pairing, and exposed the local instance in `remote.instances.list` (#739).
- Served local configured agents in `remote.agents.list` for local execution targets while staying fail-closed for remote targets (#740).
- Fixed online `plugin remove` / `--purge-data` ordering and foreground/indeterminate lock fail-closed checks, unified default `policy.memory = "on"` with `clearEpoch` isolation, and taught `plugin doctor` to recognize core-bundled `@ganglion/xacpx-channel-web` (#737).

## [channel-feishu 0.8.8-beta.2] - 2026-12-06

- Republished so its published `xacpx` peer floor tracks `0.24.11-beta.2`.

## [channel-discord 0.8.8-beta.2] - 2026-12-06

- Republished so its published `xacpx` peer floor tracks `0.24.11-beta.2`.

## [channel-weixin 0.24.11-beta.2] - 2026-12-06

- Republished so its published `xacpx` peer floor tracks `0.24.11-beta.2`.

## [relay-protocol 0.6.5-beta.1] - 2026-12-06

### Added

- Schema-driven 44-RPC contract layer (`CORE_RPCS`, `RpcRegistry`, `parseRealtimeEvent`) for local and Relay hosts (#694).
- Cross-instance remote execution, seamless in-Thread switching, and `WEB_SHELL_ASSET_REQUEST_TYPE` / `RPC_SCHEMA_REQUEST_TYPE` transport constants (#651, #660, #663, #725).

### Changed

- Removed legacy Relay RPC planes in favor of the unified schema-driven RPC surface (#715).

### Fixed

- Hardened remote execution, permission routing, and switch rollback boundaries (#665, #667, #669, #671, #672, #679).

## [web 0.1.1-beta.0] - 2026-12-06

### Added

- Unified Thread workbench shell (`WorkbenchShell`, `ThreadEngine`, split panes, slash command execution) over the 44-RPC contract (#695, #698, #707, #712, #718).
- Plugin UI extension host (20 named slots, `ui.slot`, `ui.override`, `ui.registerView`, `ui.openDrawer`, `ui.replaceApp`) and Plugin Center (#720, #726).
- Zero-dependency browser SDK (`/sdk/xacpx-client.js`), native Web Components (`/sdk/xacpx-elements.js`: `<xacpx-markdown>`, `<xacpx-terminal>`, `<xacpx-desktop>`), custom Web Shell management, and rollback recovery banner (#726).
- Reactive `KindRegistry` and `ui.registerThreadKind()` with safe generic Thread fallback when Bot/Group plugins are disabled (#730).

### Changed

- Removed legacy chat/direct/group UI controllers and dead compatibility paths (#691, #712).

### Fixed

- Treated `/__rescue` as safe mode and auto-configured Relay preview mode before opening `/__preview/` (#734).
- Fixed seamless switch pickers, remote driver identity, and live timeline replay edge cases (#664, #668, #673, #674, #677, #681).

## [control-bridge 0.1.1-beta.0] - 2026-12-06

### Added

- Built-in Cordis RPC gateway forwarding `listRpcSchema()`, `resolvePluginWebAsset()`, and `resolveWebShellAsset()` (#699, #725).
- Remote execution and seamless switch boundary support (#660, #663).

### Changed

- Removed legacy Relay RPC surfaces (#715).

## [relay 0.14.13-beta.1] - 2026-12-06

### Added

- Per-account isolated custom Web Shell hosting (`account_web_shells`, `builtin | instance | bundle` modes, `/api/account/web-shell*`, `/api/rpc/schema`, `/__preview/*`, `/__rescue*`) with `private, no-store` + `Vary: Cookie` isolation and offline-instance auto-rescue (#728).
- Unified Cordis RPC gateway, plugin market asset proxy, and cross-instance remote execution routing (#651, #663, #703, #721).

### Changed

- Removed legacy Relay RPC planes (#713).

### Fixed

- Added `Clear-Site-Data: "storage"` on `/api/logout` and closed pluginization audit gaps (#735).

## [channel-relay 0.7.10-beta.1] - 2026-12-06

### Added

- Cordis gateway transport, plugin asset proxy, and `WEB_SHELL_ASSET_REQUEST_TYPE` / `RPC_SCHEMA_REQUEST_TYPE` forwarding for per-user Relay custom Web Shells (#703, #708, #721, #728).
- Remote execution host and seamless switch transport (#659, #663).

### Changed

- Removed legacy RPC planes from Relay connectors (#713).

## [channel-web 0.1.1-beta.1] - 2026-12-06

### Added

- Zero-config default local Web workbench (`http://127.0.0.1:7138`) bundled with `@ganglion/xacpx` (#689).
- Open Web Shell hosting (`/api/rpc/schema`, `/sdk/*`, `/__preview/*`, `/__rescue*`, custom Web root with `/assets/*` custom-first fallback and 6s boot-heartbeat auto-rollback) (#725).
- Unified Cordis RPC gateway and plugin web asset hosting (#703, #708, #721).

### Fixed

- Enforced token authentication on custom Web root and `/__preview/*` when local token auth is configured, plus `/__preview/` Referer routing (#735).

## [0.24.11-beta.1] - 2026-12-06

### Added

- Native in-process ACP runtime engine (no external `acpx` CLI), cross-machine remote execution, and seamless in-Thread switching (#648, #649, #652, #655, #656, #660, #663).
- Cordis 4 plugin kernel, single-SQLite 9-table durable Thread runtime, declarative commands, built-in scheduler and MCP blocks (#696, #697, #699, #701, #704, #706, #708, #709, #711).
- Zero-config local Web workbench and independent WeChat channel plugin split (#688, #689).
- One-click Plugin Market, Agent plugin-authoring MCP tools, and offline `xacpx plugin` rescue CLI (#719, #721).
- Open Web Platform core: `src/web-shell/`, `plugin.web_shell.*` RPCs, `web_shell_*` Agent MCP tools, and offline `xacpx web status|use|preview|reset|scaffold` CLI (#725).
- Bot Lego pluginization: `ctx.threads.routing`, `ctx.threads.creation.createBundle`, `ctx.threads.memory`, formalized turn hooks, and 5 default-enabled official plugins (`plugin-router`, `plugin-persona-bot`, `plugin-memory`, `plugin-group`, `plugin-topic`) with persisted toggle state (#731, #732).
- Per-plugin isolated persistent storage (`ctx.storage`: dual-runtime SQLite with WAL + auto-close on disable/reload, `kv`, atomic files under `<stateDir>/plugin-data/<pluginId>/`) and `xacpx plugin data` / `remove --purge-data` CLI (#733).

### Changed

- Collapsed daemon, execution, and dry-run onto the Cordis kernel and unified 44-RPC surface; extracted shared channel kit for IM plugins (#693, #700, #702, #710, #714, #715).

### Fixed

- Hardened pluginization audit findings: scaffold overwrite protection, relative minimal scaffold assets, `--purge-data` live-daemon lock guard, official plugin ID protection in market, assistant reply + budget-safe memory cursor in `plugin-memory`, `plugins.list` RPC prefix discovery, nested `inspectPluginStorage`, and serialized `builtin-plugins.json` writes (#717, #735).

## [channel-feishu 0.8.8-beta.1] - 2026-12-06

### Changed

- Adopted the shared channel kit (`src/channels/kit`) and bumped `minXacpxVersion` / `peerDependencies.xacpx` floor to `>=0.24.11-beta.1` (#702).

## [channel-discord 0.8.8-beta.1] - 2026-12-06

### Changed

- Adopted the shared channel kit (`src/channels/kit`) and bumped `minXacpxVersion` / `peerDependencies.xacpx` floor to `>=0.24.11-beta.1` (#702).

## [channel-weixin 0.24.11-beta.1] - 2026-12-06

### Added

- Split WeChat out of core into an independent, equal optional channel plugin package (`@ganglion/xacpx-channel-weixin`) (#688).

### Changed

- Adopted the shared channel kit and aligned `minXacpxVersion` / `peerDependencies.xacpx` floor to `>=0.24.11-beta.1` (#702).

## [channel-yuanbao 0.6.2-beta.1] - 2026-12-06

### Changed

- Adopted the shared channel kit (`src/channels/kit`) and bumped `minXacpxVersion` / `peerDependencies.xacpx` floor to `>=0.24.11-beta.1` (#702).

## [relay-protocol 0.6.5-beta.0] - 2026-11-24

### Added

- continue a session under another configured agent (UX3) (#606)

## [relay 0.14.13-beta.0] - 2026-11-24

### Added

- retire server-side message history, keep transcripts client-side (#616)
- publish the dashboard as @ganglion/xacpx-web (#617)
- let one dashboard serve relay and local hosts (#621)

### Changed

- share the control bridge (#622)

### Fixed

- do not fork at the wrong prompt node (#615)

## [channel-relay 0.7.10-beta.0] - 2026-11-24

- 跟随 core 重新发布，`minXacpxVersion` 与 `peerDependencies.xacpx` 下限指向本版 core；本次无用户可见行为变化。

## [0.24.11-beta.0] - 2026-11-24

### Added

- continue a session under another configured agent (UX3) (#606)
- add a local web channel (#620)

### Fixed

- clear the failing unit suites and the defects they exposed (#601)
- share one model list across workspaces of the same agent (#602)
- do not fork at the wrong prompt node (#615)

## [channel-web 0.1.1-beta.0] - 2026-11-24

- 跟随 core 重新发布，`minXacpxVersion` 与 `peerDependencies.xacpx` 下限指向本版 core；零代码变动。

## [channel-feishu 0.8.8-beta.0] - 2026-11-24

- 跟随 core 重新发布，`minXacpxVersion` 与 `peerDependencies.xacpx` 下限从 `0.24.10-beta.19` 提到 `0.24.11-beta.0`；本次无用户可见行为变化。

## [channel-discord 0.8.8-beta.0] - 2026-11-24

- 跟随 core 重新发布，`minXacpxVersion` 与 `peerDependencies.xacpx` 下限从 `0.24.10-beta.19` 提到 `0.24.11-beta.0`；本次无用户可见行为变化。

## [0.24.10] - 2026-11-20

0.24.10 把 0.24.6–0.24.10 的 beta 线转成正式版。下面是这条线相对 0.24.5 的用户可见变化。

### Added

- Direct / Group 会话运行时落地：每次运行经 SQLite outbox 持久化，Topic 隔离、崩溃恢复、seq 与幂等写入各有覆盖；认领、快照、所有权、取消与 teardown 的缺口全部收口，Bot 删除绑定到持久工作，`control.conversation.prompt` 与 `control.upload` 接受附件引用（#346、#467）。
- 自动协作：内置 Router 通过 TypeSafe Jev（`jev-1.13.0`）在每次结算后挑下一步动作与合格成员，依次推进调查、产出、独立验证与修订；新交付必须有本轮新验证，证据前沿有界并可分页读取公开结果；超长或空白的验证报告连续两次停下交给人工（#395、#416、#421）。
- Run 可恢复暂停，以及按批次结算的协作预算：`control.runs.pause` / `control.runs.resume` 在 `control_revision` 上 CAS 并写持久 receipt，运行中的暂停先记录 drain 意图再由持久行自收敛；工作窗口按 `max(8, shortage)` 确定性续期并写入 `run_budget_decisions`；未解决问题跨窗口保留，Router 不能对自己都不能接受的残余工作给出 `complete`。
- 群组多轮交接（V2 P0-B）成为默认：`conversations.followupRedispatch: false` 可回滚；唤醒可以继续派活，完成判定读整个 Run 的等待图；未指定目标的群组消息由该群组配置的 lead 应答（#503）。
- 专用工作区：新建 Bot 默认在 `~/.xacpx/bots/` 下分配私有工作区，分配、注册与保存共用一次配置事务；编辑 Bot 时可现场分配（`dedicatedWorkspace: true`），移除 Bot 时可一并删除仍未被占用的专属目录；专属工作区对 `workspace list/add/remove` 与微信 `/workspace` 隐藏（#460、#475、#531）。
- 模型能力发现：agent 的模型列表作为能力状态上报（`EmptyCapability` 表示「已公布且为空」，`ReadyCapability` 带 `freshness` / `lastVerifiedAt`），列表按 agent + workspace + 启动身份持久到 `state.json` 的 `capability_lists`，daemon 重启后仍可用，显式读取总会重新探测（#393、#464、#565、#602）。
- 终端与文件写入开关：`control.terminal.settings.*` 改 `channels[relay].options.terminal.enabled`，`control.files.settings.*` 改 `files.writeEnabled` 并热应用到 live config，两者都在配置变更互斥锁内落盘（#452、#477）。
- 公开运行轨迹：每个 Run 的过程持久进 Core SQLite，通过有界的只读详情与 trace RPC 提供给面板的思考气泡与过程抽屉（#447）。
- `peer.*` 对等会话委派原型：`peer_delegate` / `peer_approve` / `peer_watch` / `peer_confirm` / `peer_cancel` / `peer_list` / `peer_get` 让会话 A 直接委派给会话 B。
- `acquireFileLock` 插件 API：一套生命周期内的 OS 锁（POSIX stable-file flock、Windows 命名管道守卫），运行时所有权与终端注册表共用。
- Windows 运行时 worker 在自身代码启动前继承 supervisor 铸造的、代际绑定的 kill-on-close Job；`session recover` 只接受严格参数。
- 复用式全栈验证栈 `scripts/verify-stack.mjs`：临时状态目录下的隔离 daemon + hub + dashboard，附 `docs/verification-stack.md`（#403）。

### Changed

- `acpx` 从 0.15.1 钉到 0.19.5（精确版本，无 caret），CLI 与 Bridge 两条通道吸收 0.19.x 的队列所有权关闭竞态；管理适配器跟进 Codex 与 Claude 的发布版（#448）。
- 群成员 prompt 拆成三层：稳定的协作契约作为可缓存前缀、当前 Run 的事实快照、带边界标记的成员产出证据；协作规则只保留一份表述（#504、#509）。
- Router 输入不再把 64 条 assignment 当作 Run 一生历史，改为按批次的新近窗口并携带真实累计计数；member 名单移入快照层，两轮之间共享可缓存前缀。
- 群组创建时固定工作区模式：`per-member` 的 Topic 不携带执行目标，同一 Run 内成员可并行，规范 cwd 的预约仍串行。

### Fixed

- 工作区删除不再与并发会话绑定竞争：daemon 内删除在同一临界区重查占用并移除，Bot 自动工作区回滚会保留他人刚注册的目录；`xacpx workspace rm` 在 daemon 运行或状态不确定时拒绝（#461、#462）。
- 硬删除与软关闭不再被重启遗留的所有权封印永久拦住：quiescence 探测能证明 owner 已消失，`admitted` 封印同样在探测中解除。
- 中文或非 ASCII 名称派生的 workspace 名在所有入口使用同一哈希兜底，不再退化成 `workspace`。
- 会话创建时的目录或启动路径缺失会点名具体哪一个，而不是笼统的 spawn 失败。
- 运行中刷新模型 / effort 芯片不再等 45s 超时：只读的 `getSessionModel` / `getSessionEffort` 走 bridge 控制通道，`setModel` 超时后返回 `{ applied: false, pending: true }` 并在后台协调。
- 受控移除的 Bot 不再以「已禁用」身份留在目录里；elicitation 响应时限放宽到五分钟并对齐 transport watchdog（#517、#518）。
- daemon 默认启动超时提高到 60s，正常重启不再被报成 `did not report ready state`（#456）。

## [relay 0.14.12] - 2026-11-20

### Added

- 一条时间线成为 Direct 与 Group 唯一的会话界面：共享 `ConversationTimeline`（`RoomView` + `conversation.timeline`）、一行状态条与 Run-wide 过程抽屉；消息、当前发言者、交接、排队/全员 pass/失败 notice 都走同一投影，旧的 `GroupTranscript` / `ConversationMessageList` / `GroupDispatch*` 删除（#569）。
- 圆桌讨论：输入区点开选 1/2/3 轮再由普通发送键提交；被停止的成员回合合并成一行去重头像，交接渲染为重叠的发送/接收头像对（#579）。
- 会话分叉：会话菜单分叉稳定头部，消息行分叉持久 prompt 节点，均以能力位把关，同一节点重试复用同一请求 id（#586、#588）。
- 「改用其他智能体继续」（UX3）：会话菜单里选另一个已配置智能体，在同一工作区开出新的逻辑会话分支，源会话 id 保持可寻址，只列出已配置智能体并排除源智能体（#606）。
- 跨实例「需要你」收件箱，以及实例 Agents 区的只读 provider 就绪状态（#604、#605）。
- 登录页「在此设备上记住 token」：勾选后 token 存入 `localStorage`，会话过期后预填并保持勾选，登出或换账号登录会清旧值（#583）。
- Bot 编辑：移动端头像居中 96px，桌面端 128px 与右侧竖排的名称/角色两栏等高，角标去掉深色描边（#613）。

### Changed

- 设计系统收敛（WP-1 … WP-18）：前景/强调/危险文字改为实色语义 token，发丝边替换实色边框，弹层统一走 `DialogShell`，菜单与选择器收敛为 `SelectMenu` / `DropdownPanel`，开关收敛为一份 `UiSwitch`（#612）。
- 模型选择器状态矩阵：loading / fresh / stale / refreshing / empty / unsupported / needs-setup / error，读取状态收进字段内的刷新图标，读取期间列表保持可选（#582、#569）。
- 手机几何：侧栏与群聊不再整列横滚，宽代码与表格只在各自块内滚动；侧栏轨道 32、选中块 28、粗指针热区 44；桌面外壳收成两行（#596、#600）。
- 带搜索的选择器面板锁住打开高度，筛选时行不再在指尖下移动；弹出面板的遮罩点击不再穿透到底层（#610、#603）。

### Fixed

- 非安全上下文（局域网或 Tailscale 的 `http://`）下请求 id 生成不再抛错，改用 `crypto.getRandomValues` 的 UUID v4（#607）。
- 切换智能体、分叉与删除会话在动作开始就给出 spinner 与文案，不再有菜单关闭后的空白期（#608）。
- 下拉行标签回到左缘；实例管理把 Jev 路由移入「群组自动协作」分区（#609、#611）。
- 群组对话框不再因默认路由提示里的 `@` 白屏；空 Bot 页的起步 chip 只填不发（#577、#590）。

## [relay-protocol 0.6.4] - 2026-11-20

### Added

- 会话分叉与「改用其他智能体继续」：`control.sessions.fork` 新增可选 `targetAgent`，能力位 `session.fork.agent.v1` 挂在既有 `session.fork.handoff.v1` 之上；`MessageRecordDto.nodeId` 携带核心为每条生效 prompt 铸的持久节点 id，供按轮次节点分叉回传；`ThreadForkSourcePointDto` 增加 `{ type: "message" }` 来源点，`TopicForkDto` 增加可选 `mode: "snapshot" | "handoff"`（#586、#588、#606）。
- 一条时间线与圆桌讨论的 wire：`ConversationTimelineDto` / `RoomView`、`{ mode: "roundtable", botIds, rounds? }` target 与 `conversations.roundtable.v1`、Run/MemberTurn 的 `shape` / `rounds` / `leadBotId` / `roundIndex` / `speakerIndex` / `speechOutcome` / `origin`；`runsDetailsBatch` 的 `roundtableV1` 标记让旧严格校验器仍能读历史批次（#546）。
- 新的 control RPC 与载荷校验器：`control.conversations.router.update`、`control.terminal.settings.get|update`、`control.files.settings.get|update`、`control.jev.get|update|test`、`control.runs.details.batch`、`control.runs.trace.get`、`control.runs.pause|resume`、`control.runs.abandon`、`control.runs.cancelMember`、`control.group.topics.set-isolation`、`control.direct.topics.fork`（#405、#447、#452、#468、#477、#480、#534、#586）。
- 能力位成对广播：`runs.pause.v1`、`bots.dedicated-workspace.v1`、`bots.dedicated-workspace-update.v1`、`groups.workspace-mode.v1`、`groups.handoff-memory-summary.v1`、`groups.public-memory-switch.v1`、`groups.default-routing.v1`、`session.fork.handoff.v1` / `session.fork.message.v1` / `session.fork.agent.v1`，全部为增量字段，旧连接器照旧通过校验（#460、#475、#481、#558–#560）。
- 模型能力发现语义：`EmptyCapability` 表示「已公布且为空」，`ReadyCapability` 带 `freshness` / `refreshing` / `lastVerifiedAt` 与可选 `reason`，`EffortView` 带可选 `forModelId`；未知或不完整载荷仍解析为 stale-response，不冒充空列表（#565、#569）。
- Bot 与 Run 的字段：结构化头像契约（形状 / 颜色 / 表情 / 动效，旧文本头像继续可读）、`BotUpdateRequestDto.dedicatedWorkspace`、`BotSummaryDto` / `BotDetailDto` 的 `dedicatedWorkspace: { name, path }`、移除预览与运行详情里的 `abandonableRunIds` / `abandonedAt`（#460、#475、#534）。
- `workspaceNameFallback` / `hasWorkspaceNameChars` / `stableHash8` 让 CLI、daemon 与面板共用一条工作区命名规则（#460）。

## [channel-relay 0.7.8] - 2026-11-20

### Added

- 控制桥转发新增的会话与实例 RPC：`conversations.router.update`、`terminal.settings.*`、`files.settings.*`、`jev.*`、`runs.pause|resume|abandon`、`runs.cancelMember`、`runs.details.batch`、`runs.trace.get`、`group.topics.set-isolation`、话题分叉与 `sessionModelGet.refresh`；旧 core 一律得到 `unsupported-rpc` 而不是 `internal`（#405、#447、#452、#468、#477、#534）。
- 能力广告改为「core 探测 + 本端 validator」双门：`conversations.roundtable.v1`、`conversations.timeline.v1`、`runs.pause.v1`、`groups.public-memory-switch.v1`、`groups.handoff-memory-summary.v1`、`groups.default-routing.v1`、`groups.workspace-mode.v1`、`session.fork.*` 与四个话题分叉能力只在两侧都接受时才宣布（#480、#481、#558–#560、#586、#588）。
- 桌面 ARD 隧道转发：新增可配置背压上限的流控转发，以及连接器侧的平滑模式诊断。
- elicitation 支持第二种路由：直连会话 turn 由 `InteractionRequestDto.sessionAlias` 承载，不再只认会话关联。

### Changed

- `minXacpxVersion` 随本版 core 抬到 `0.24.10`；协议与 rmux bridge 的版本钉随本批发布。
- 终端注册表写入者持有内核锁直到关闭：POSIX 复用 core 的 flock / Bun helper，Windows 用命名管道守卫，崩溃即释放所有权。

## [channel-feishu 0.8.7] - 2026-11-20

- 跟随 core 0.24.10 重新发布，`peerDependencies.xacpx` 下限对齐本版 core；本次无用户可见行为变化。

## [channel-discord 0.8.7] - 2026-11-20

- 跟随 core 0.24.10 重新发布，`peerDependencies.xacpx` 下限对齐本版 core；本次无用户可见行为变化。

### Changed

- Bot 设置表单借鉴 OpenBot 的 Identity / Brain / Knows / Does / Rules 分组，只重排现有字段并增加组说明，不改变保存、校验或运行时行为。

## [relay 0.14.12-beta.24] - 2026-11-19

### Changed

- 桌面外壳收成两行：品牌留在全局栏，会话操作留在内容栏，内容区重新获得高度（#596）。

### Fixed

- 工作区 `cwd` 支持 `~` 展开；预写 prompt 行补铸 `nodeId`，消息行的分叉入口随之恢复（#597）。
- 手机侧栏与群聊的几何修正：群聊时间线与页面不再整列横滚，宽代码与宽表格只在各自块内滚动；输入壳 48px、可见发送圆 32px，44px 热区完整落在壳内；侧栏「会话 / Bots / 群聊」轨道 32px、选中块 28px，粗指针下热区仍是 44px；Bots 行头像提到 40px；群聊组合头像在侧栏与顶栏共用一套叠放布局（#600）。

## [channel-relay 0.7.8-beta.19] - 2026-11-19

### Changed

- 跟随 core 重新发布，`peerDependencies.xacpx` 下限对齐本版 core；本次只含文档改动（修复过时说明、补齐中文翻译、加入漂移与 i18n 门禁，见 #598），无用户可见行为变化。

## [0.24.10-beta.19] - 2026-11-19

### Fixed

- 工作区 `cwd` 支持 `~` 展开；预写 prompt 行补铸 `nodeId`，消息行的分叉入口随之恢复（#597）。
- `/model` 加入已知命令前缀列表（#599）。

## [channel-feishu 0.8.7-beta.19] - 2026-11-19

- 跟随 core 重新发布，使其 `peerDependencies` 下限指向本版 core；无用户可见行为变化。

## [channel-discord 0.8.7-beta.19] - 2026-11-19

- 跟随 core 重新发布，使其 `peerDependencies` 下限指向本版 core；无用户可见行为变化。

## [relay-protocol 0.6.4-beta.14] - 2026-11-17

### Added

- 会话分叉的两个能力位：`session.fork.handoff.v1`（头部分叉，附一次性可移植交接）与 `session.fork.message.v1`（在指定轮次节点分叉），均带 payload 校验器，旧核心 / 旧连接器不会收到自己会拒收的载荷（#586、#588）。
- `MessageRecordDto.nodeId`：核心为每条生效 prompt 铸的持久节点 id，随 `turn-started` 下发、由 hub 落库、由 Relay Web 回传为 `sourcePoint: { type: "node", nodeId }`（#588）。

## [relay 0.14.12-beta.23] - 2026-11-17

### Added

- 会话分叉入口：会话菜单可对稳定头部分叉，消息行可对带 `nodeId` 的持久 prompt 节点分叉；均以能力位把关，同一节点重试复用同一请求 id 与目标别名，双击只发一次 RPC，失败以带类型的 toast 呈现（#586、#588）。

### Changed

- Relay Web 按方案 B 完成 UI / 样式升级（WP-1 … WP-18）：设计 token 收敛（前景 / 强调 / 危险文字改为实色语义 token，发丝边替换实色 `--c-border`，字号与圆角回到阶梯）、居中对齐的弹层统一走 `DialogShell`（含遮罩、焦点陷阱、安全区与 z 轴阶梯）、菜单与 select 收敛为一个 `SelectMenu` / `DropdownPanel`、会话时间线与输入区共享行组件、群聊抽屉与运行详情去重、设置页分行结构统一；触屏下高频控件命中区提升到 44×44 且互不重叠，桌面密度保持不变（#590）。
- 空 Bot 页的起步 chip 只取 agent 自己广播的命令；有草稿时 chip 隐藏，点击只填入并聚焦输入框，从不隐式发送（#590）。

### Fixed

- 群聊 `@` 补全列表不再把裸 bot id（`bot_…`）当可见文本印在成员行末尾；`data-bot-id` 仍保留给路由与选择器（#585）。
- 消息行的过程入口改为 14px 线性图标并回到时间戳同一行；时间与复制按钮与气泡左缘对齐；抽屉里同一条失败原因不再打印三次（#590、#588）。

## [channel-relay 0.7.8-beta.18] - 2026-11-17

### Added

- 连接器广播并校验会话分叉能力：`session.fork.handoff.v1` 保持原义，`session.fork.message.v1` 仅在头部分叉、核心探针与连接器校验三方都接受时才宣布；状态镜像持久化 `node_id`，`control.sessions.fork` 按节点分叉时只回放到该轮回复为止（#586、#588）。

## [0.24.10-beta.18] - 2026-11-17

### Added

- 可移植会话分叉：分叉稳定会话会创建独立逻辑 + 传输会话，其第一条生效 prompt 携带由源 acpx 记录渲染的有界 `<<<HISTORY` 交接块；交接文本存独立 SQLite（`runtime/session-forks.sqlite`），从不进入 `state.json`；同请求 id 的分叉串行并回放胜者目标，`<<<HISTORY` 围栏按行中和，便于分叉的分叉（#586）。
- 指定轮次节点分叉：核心为每条生效 prompt 铸持久 `nodeId` 并记录它交给 agent 的 prompt 摘要，按摘要而非位置定位节点；源增长仍可回放，而 reset / `/clear` / 改写一律以带类型的错误失败关闭（`session-fork-source-changed`、`session-fork-node-ambiguous`、`session-fork-node-unavailable`）；媒体 prompt 不铸 id，其行不显示注定失败的分叉点（#588）。
- 内置 acpx 升级到 0.22.0，并接入它新增的内置 agent 模板（#592）；托管 claude adapter 固定到 0.107.2（#593）。

### Fixed

- 守护进程不再把自身环境变量带进 agent 子进程，权限选项按精确值匹配，避免同样的策略在不同 shell 下解析出不同行为（#594）。
- 受保护 pid 的 worker 以「出生身份已消失」为终止判据，并清理陈旧围栏，避免重启后误杀或无主清理（#589）。
- 重试与启动时丢弃已退出成员的公开记忆，避免旧上下文串进新回复（#584）。

## [channel-feishu 0.8.7-beta.18] - 2026-11-17

- 跟随 core 重新发布，使其 `peerDependencies` 下限指向本版 core；无用户可见行为变化。

## [channel-discord 0.8.7-beta.18] - 2026-11-17

- 跟随 core 重新发布，使其 `peerDependencies` 下限指向本版 core；无用户可见行为变化。

## [relay 0.14.12-beta.22] - 2026-11-15

### Added

- 登录页新增「在此设备上记住 token」勾选项：勾选并登录成功后 token 存入 `localStorage["xacpx.loginToken"]`，会话 cookie 过期后再打开登录页直接预填并保持勾选；不勾选则不落盘并清掉旧值。任何账号登录成功都会先作废旧值（邀请码登录用的是另一账号的凭证），登出同样清除（#583）。

### Changed

- `ModelPicker` 的读取状态从字段上方的五行文案条收进字段内的刷新图标：读取中旋转，失败转 danger 色并在 `title` / `aria-label` 里带 `reason` 与可执行的 `recovery`，`discovery-available` 不再被当成「上次读取失败」。读取期间模型列表保持可选，父级改用 `capabilityRefreshing`，不再用 `{ status: "loading" }` 覆盖可用列表（#582）。

## [relay-protocol 0.6.4-beta.13] - 2026-11-13

### Added

- peer 回合的因果字段：`MessageRecordDto.structured` 增加可选 `peerTriggerMessageId`（唤醒该回合的 peer 消息 id），`LiveTurnSnapshotDto` 以及 `InstanceStateSyncPayload.turns[]` / `finishedOffline[]` 同步携带，Hub 重启后仍能还原 live 槽位。全部为增量：旧连接器省略该字段照样通过 `validInstanceStateSync`，wire 版本不变（#581）。

## [relay 0.14.12-beta.21] - 2026-11-13

### Added

- 圆桌讨论改为输入区模式：点开后选 1/2/3 轮，再由普通发送键提交草稿；被停止的成员回合合并成一行去重头像，不再每个 bot 一个 spinner；交接渲染为重叠的发送/接收头像对并去掉边框底色；消息详情入口用 bot 头像替代名字（#579）。
- peer 卡片归到它唤醒的回合：Direct 时间线里 received 卡片渲染在回复气泡上方、作为气泡的兄弟节点（不进 trace，也不被失败回合的红色 ring 罩住）；回合折叠时改显示一行 `← Worker A` / `→ Worker B` chip，点开恢复真实位置。归属由 `structured.peerTriggerMessageId` 承载，`history-turn-slots` 不再把它当成中途行，Hub 中途重启也经 `instance.state.sync` 还原；卡片只在紧邻回合上方时才被接管，中间插进别的行（排队回合的卡先落库）就留在原位（#581）。

### Fixed

- Direct Bot 话题的删除确认在窄屏不再只关窗不删除：确认层与遮罩标记为 `data-dd-panel`，与话题面板同属一个浮层；默认话题的**清空**改走 `openConfirm("clear")`（#576）。
- trace 抽屉里的子对话框（子代理全量 trace、`ConfirmDialog`）不再被抽屉自己关掉：`TraceOverlayDrawer` 的外点判定先查共享 modal 栈，有子层挂载时指针按下不关闭抽屉（#578）。
- Group 编辑/新建对话框不再白屏：`group.manage` 的默认路由提示把字面量 `@` 写成 `{'@'}`，并新增逐条编译 en / zh-CN 两份目录的测试，生产构建的编译失败会在 CI 里现形（#577）。

## [channel-relay 0.7.8-beta.17] - 2026-11-13

### Added

- peer 触发关联随 `instance.state.sync` 上报：镜像在 `turn-started.peerOrigin` 记下触发消息 id（没见过 start 的 finish 从 `turn-finished.peerOrigin` 取），`turns` 与 `finishedOffline` 都带上，Hub 重启后回复上方的那张 peer 卡片不会掉到下面（#581）。

## [0.24.10-beta.17] - 2026-11-13

### Fixed

- 模型目录还在探测的会话不再被 control 公告跳过：`control-service` 记下待决目录，目录就绪后再广播（#524、#580）。

## [channel-feishu 0.8.7-beta.17] - 2026-11-13

- Patch release; no user-visible behavior change beyond the version bump.

## [channel-discord 0.8.7-beta.17] - 2026-11-13

- Patch release; no user-visible behavior change beyond the version bump.

## [relay-protocol 0.6.4-beta.12] - 2026-11-12

### Added

- 话题分叉协议增量：新增 `control.direct.topics.fork` 消息与 `DirectTopicsForkPayload`，`ThreadForkSourcePointDto` 增加 `{ type: "message", messageId }` 来源点（Group 与 Direct 的载荷校验同时接受），`TopicForkDto` 增加可选 `mode: "snapshot" | "handoff"` 与 `sourceMessageId`（缺省读作 `snapshot`，所有 Direct 之前的行保持原义），并导出 `group.topics.fork.v1`、`group.topics.fork.message.v1`、`direct.topics.fork.v1`、`direct.topics.fork.message.v1` 四个 capability 常量。全部为增量：旧客户端忽略新字段，`control.conversation.history` 形状不变（#571、#573、#574）。

## [relay 0.14.12-beta.20] - 2026-11-12

### Added

- 消息节点分叉入口（Web）：人类消息与 bot 消息的 meta 操作区各多一颗分叉图标，只在 `ConversationTimeline` / `TimelineRow` 收到可选 `forkMessage` 回调时渲染 —— peer-scope 话题、或消息不属于当前话题时都不出现。行级入口有自己的 capability `group.topics.fork.message.v1` / `direct.topics.fork.message.v1`：core 侧 `supportsGroupTopicForkMessage` / `supportsDirectTopicForkMessage` probe 为 true 且 connector validator 接受 message 形状才广告；缺任一条件只隐藏行控件，Topic 菜单与 Run 浮层入口仍在基础 capability 上，新 web 对旧 connector/core 不会提供点了会 `invalid-payload` 的按钮。Group 与 Direct 面板在 message capability 可用时传入 opener，opener 再要求该行出现在当前话题的 timeline entry 里，点击后打开同一个 `ForkTopicDialog`，确认区写「分叉点：此消息」，`sourcePoint` 为 `{ type: "message", messageId }`，Group 复制到该行 seq、Direct 只把截至该行的历史渲染进首条 prompt 的交接块。悬停或键盘聚焦出现，触屏沿用 `ConversationMeta` 既有的 `@media (hover: none)` 常显规则。

### Changed

- Trace 抽屉改为最新在上、最旧在底：全量过程按 `presentation.nodes` 反转渲染，新事件从顶部插入；只有读者在顶部时才跟随，向下阅读旧事件时冻结视口并显示“N 条新事件 ↑”。打开抽屉会自动读完整个可保留窗口（最多 1000 条），删除手动的“加载更多 / 加载更早”及其 i18n；超过上限时只提示保留最近 1000 条。Live Stack 保留为顶部紧凑摘要。
- 群聊时间线在移动端也保留每位 bot 的头像与发言人名称（`keepMobileIdentity`）；Direct 私聊仍在 `lg` 以下收起逐行身份，因为读者已知对话对象。

### Fixed

- Bot 话题删除确认在窄屏/移动端会被底层话题面板的 outside-pointerdown 当成外部点击：面板的 history entry 回退随即关掉确认层，`click` 还没送达就只剩“弹层关闭、什么都没发生”。确认/隔离浮层现在标记为 `data-dd-panel`，与话题面板同属一个 owned layer，删除提交不再被面板关闭抢先。默认话题的“清空”菜单也改为真正的 `clear` 确认并调用 `clearTopic`，不再走 `teardownTopic` 的“删除这个话题？”路径。
- Trace 抽屉里的子层弹窗（子代理完整过程、确认框等）不再被抽屉的 outside-pointerdown 抢先关闭：抽屉只忽略自己的面板，不忽略 `role=dialog`/`alertdialog` 的子层，因此点击子层按钮不会先卸载抽屉、再丢掉这次 click。

## [channel-relay 0.7.8-beta.16] - 2026-11-12

### Added

- relay connector 为四个话题分叉 capability 加上「core 探测 + 本端 validator」双门：`group.topics.fork.v1`、`direct.topics.fork.v1` 与行级的 `group.topics.fork.message.v1` / `direct.topics.fork.message.v1` 只在 core probe（`supportsGroupTopicFork` / `supportsDirectTopicFork` 及其 `…Message` 变体）为 true 且本端 validator 接受载荷时才对外广告；message 形状缺任一条件只隐藏行级入口，Topic 菜单与 Run 浮层仍在基础 capability 上，旧 core 上对应 RPC 返回 `unsupported-rpc`（#571、#573、#574）。

## [0.24.10-beta.16] - 2026-11-12

### Added

- 群组话题分叉（应用层快照）：新增 `control.group.topics.fork`（`{conversationId, sourceTopicId, targetTopicId, requestId, sourcePoint?, title?}`，capability `group.topics.fork.v1`），从最新已结算 Run 或指定 Run 把源话题的公开消息复制进新话题，最多 500 条并报告 `omittedMessages`。副本重编 `seq`，保留角色/发送者/正文/附件引用/时间，清空 Run、MemberTurn、handoff、group-say 与 input metadata，写 `messages.forked_from_message_id` 并在 `TopicSummaryDto.forkedFrom` 记录来源、根话题与边界；`run_id IS NULL` 或所属 Run 在边界之前才参与复制，因此边界之后排队 Run 的请求不会进入副本。同一 `requestId + targetTopicId` 重放返回同一话题，异常残留（有话题无复制行）报 `topic_fork_history_missing`，已有普通消息的目标报 `topic_exists`。新话题有自己的成员 session，首轮 Group prompt 与 Router 通过既有读取看到副本历史；源话题的 clear/delete 不影响副本，`bot_public_memory` 不复制。relay-web 在话题菜单与已结算 Run 头部提供入口、`ForkTopicDialog` 与时间线分叉横幅（中英双语），能力缺失时全部隐藏。不是原生 Agent session fork，也不创建 git 分支/工作树。
- Direct 话题分叉（一次性 prompt 交接）：新增 `control.direct.topics.fork`（载荷与 Group 同形，capability `direct.topics.fork.v1`）。Direct turn 不从消息行重建上下文（历史经持久 Agent session 延续），所以本 RPC 不复制任何消息行：它把源话题边界内的消息渲染成一段有界文本写入新表 `topic_fork_handoffs`（正文不进 `state.json`），`forkedFrom.mode = "handoff"` 记录形态，`copiedMessages` / `omittedMessages` 表示已携带与被预算或读取窗口截断的条数。渲染是纯函数：12,000 字总上限与 2,000 字单条上限是后置条件，边界消息必然包含，标题折叠且截断到 80 字并剔除围栏分隔符，fork-of-fork 把父 handoff 作为最旧一段内联并累加计数。注入窗口用显式消费标记 `consumed_at` 而非消息行：命令轮会落 bot 回复，按行推断会在第一条真实 prompt 之前关窗；命令轮不注入也不消费，组合完成后、调用 runner 前写入，provider 失败不会重新注入。重放判定在读取源之前完成，源被删除后同 `requestId` 仍返回已提交话题；默认 Direct Topic 不能作为目标；`clearDefaultTopic` 同时清除 `forkedFrom` 与 handoff 行。Web 侧 `ForkTopicDialog` 改为调用父组件传入的 `fork` 回调，Group 与 Direct 共用同一对话框，横幅按 `mode` 区分「已携带」与「已复制」。
- 消息节点分叉（Phase B）：`ThreadForkSourcePointDto` 增加 `{ type: "message", messageId }`，Group 与 Direct 的 fork 载荷校验同时接受它。`resolveForkPoint` 新增 `message` 分支：消息必须属于源会话与源话题、且不是 peer-scope 话题，边界取该消息的 `seq`，不设置 `boundaryRunId` —— seq 在 accept 事务内按话题严格单调，`seq <= throughSeq` 已经排除之后接受的 Run，而 Run 过滤会把边界消息之前其他 Run 的消息一并误删。Group 的 `copyTopicForkMessages` 与 Direct 的 handoff 渲染都用这个 `throughSeq`，`forkedFrom` 写入 `sourceMessageId` 且不写 `sourceRunId`；`forkDirectTopic` 原先拒绝除 `latest_stable` / `run` 之外的来源点，现在接受 `message`。

### Fixed

- 群组话题分叉收尾：仓库内新增 `packages/relay-web/e2e/group-topic-fork.spec.ts`（desktop + mobile：Topic 菜单与 Run 级入口、`control.group.topics.fork` 载荷、fork banner/复制条数/源链接、孤儿错误后换新 id 重试）；`ForkTopicDialog` 收到 `topic_fork_history_missing` 时重铸 `targetTopicId`/`requestId` 并提示重新开始；重放只在目标复制行数等于 `forkedFrom.copiedMessages` 时返回已有话题，部分复制丢失改为 fail-closed；设计文档标记 Accepted 并勾选验收表。

## [channel-feishu 0.8.7-beta.16] - 2026-11-12

- Compatibility floor raised to `0.24.10-beta.16` with no channel behavior change.

## [channel-discord 0.8.7-beta.16] - 2026-11-12

- Compatibility floor raised to `0.24.10-beta.16` with no channel behavior change.

## [0.24.10-beta.15] - 2026-11-10

### Added

- 冷探测改用 `acpx/runtime` 的 `inspectAgentModels()`（模型发现 V2）：新增单一受控封装 `src/transport/acpx-model-inspector.ts`，删除 `sessions new → status → show → close → delete record` 命令链，探测不再创建临时 session、不写不删 acpx record、不发 prompt；`scripts/lint-acpx-imports.mjs` 的 acpx 导入 allowlist 同步收口到该文件（#567、#570）。
- 探测复用正常会话的 launch：CLI 与 bridge 两条传输都经 `probeAgentCapabilitiesViaInspector` 把请求里的完整 launch（command / `rawCommand` / `agentArgv` / driver / settingsPolicy / `agentProcessEnv` / cwd）交给 `resolveModelProbeLaunch`，argv、env 与实际会话启动一致，等待上限为 `min(sessionInit, 75s)`；解析不出结构化 launch 时 fail closed 为 `unsupported`，不拼一条猜测的命令。只配 `acpxAgent` 的 bare driver 经 acpx registry 解析成真实 argv 后再探测，raw command 与 legacy `agentCommand` 字符串在 registry 之前拒绝，避免探测到错误的 launch（#570）。
- 模型列表读取 fail-closed：CLI 与 bridge 的会话 status 读取统一走 `parseSessionStatusCatalog`（`src/transport/session-model-catalog.ts`），坏 JSON、缺 `availableModels`、结构不符一律抛 `ModelCatalogProtocolError`；此前两条传输各自把解析失败吞成空列表，让“读不到”与“没有模型”不可区分（#566、#570）。
- 缓存身份与生命周期（fingerprint v2）：key 覆盖 agent、driver、规范化 cwd、settingsPolicy、完整 launch digest、解析后的 argv digest 与认证修订（presence-only），同一 agent 在不同 workspace 或不同 pin 之间不再复用上一次的模型列表；15 分钟 soft TTL，过期只作 stale 展示且保留上一次可用列表，同 key single-flight 合并并发探测，generation fencing 阻止失效前的旧探测回写。`adapterVersion` / `adapterRegistryDigest` / `configRevision` 三个维度本轮只留占位、不接配置，argv digest 已随 pin / release / registry 变化轮换（#568）。
- 冷探测的失败语义与 effort 边界：`inspectAgentModels()` 的 undefined 映射为 `unsupported`、显式空数组映射为 `ok:true` 的空列表、超时 / 认证 / spawn / abort 映射为具名失败，日志只带 digest 前缀；冷探测不返回 effort，因此不用它推断空 effort，effort 仍按当前 Session 与当前模型实时读取（#567、#569）。
- 群聊圆桌后端（P0）：`roundtable` target 在 accept 事务内预生成 `rounds × speakers` 个 MemberTurn（batch 1、连续 `memberIndex`、1-based `roundIndex`/0-based `speakerIndex`），由共享 claim 谓词的顺序 floor 严格串行，重启后只靠持久行恢复；`(pass)` 以 `speechOutcome:"pass"` 终态结束且不写公开消息，全 pass 的 Run 以 `roundtable-no-speech` 完成；空最终文本按 `empty-speech` 失败；失败会取消后续未开始的 turn 且不计预算；圆桌拒绝 `group_send` 与单成员 Stop。Run/MemberTurn DTO 与 `conversations.roundtable.v1` capability 已暴露，旧 Run 仍读作 `fanout`。
- 圆桌工具面收敛：`run.shape === "roundtable"` 的成员 turn 启动不再暴露 `group_send` / `group_read_result`，MCP server 只列出 `group_say`（形状随 launch capability 本身传递，子进程无需读取 Run），圆桌 prompt 的快照截断标记也不再指向该读工具；服务端第二道门保留 `handoff_from_roundtable_refused`，并新增 `group_read_result_from_roundtable_refused` 拒绝直接读取。fanout / Direct 的工具面与 P0 调度不变。
- 会话时间线后端（P1a）：`messages.member_turn_id` 列与 `idx_messages_member_turn` 索引把公开消息接到产生它的 MemberTurn，所有 bot/handoff 插入点（handoff、正常回复、密封证据、取消结算、迟到结果、`group_say`、无回复状态行）都写归属，人类请求保持 NULL；升级迁移只回填可证明的腿（同一 Run 唯一 `sourceTurn.turnId`、handoff envelope、`group_say` marker），歧义行保持 NULL。新增纯投影 `projectConversationTimeline()` 与 `control.conversation.timeline` RPC（`conversations.timeline.v1` capability）：每条消息按 seq 出现一次、handoff 归属精确、只为没有公开消息的 MemberTurn 生成 activity、未来 queued 圆桌 turn 只进 RoundStrip 计数、非终态 Run 恒随页返回、归属未知时保留并标 `unresolved`；Runs 与 MemberTurns 批量读取，无按 Run 的 N+1。旧 `conversation.history` 与旧客户端行为不变。
- 公开记忆安全补丁（不改变默认行为）：handoff 的公开记忆投影保留单一扩展点 `recordHandoffPublicMemory`，默认不注入、不记录任何 handoff 任务文本；启动时校验 `bot_public_memory` 是否指向缺失的 `messages` 行，非零时只报告（`onPublicMemoryOrphans` 或 `console.warn`），从不自动删除。现有 Topic/Conversation 清理事务已同步删除引用行；仓库内不存在单条消息删除路径，因此 per-message 同步清理仍未覆盖。
- Handoff 记忆 opt-in（默认 off）：Group 新增可选 `handoffMemory: "off" | "summary"`（缺省/off 不改变任何行为），`summary` 的 Group 在每次新 handoff 的同一事务里多写一条截断到 500 字的任务摘要 bot 消息并按当前成员投影进公共记忆（`INSERT OR IGNORE`、重放不写、移出成员不再写）；完整子 trace 从不进入投影。`groups.create`/`update` 透传该字段并经 `groups.handoff-memory-summary.v1` capability 设门，Group 设置里多一个 off/summary 选择器（中英双语）；state load 校验非法值直接丢弃该 Group 行。Handoff 本就是公开群消息，任务文本也早就在 handoff 行里公开，因此该开关只拓宽公共记忆、不拓宽可见性。
- 群组公共记忆开关：每个 Group 新增 `publicMemoryProjection`（`on` 默认 / `off`），带 state-load 校验、create/update 载荷、解析后的 DTO 与 `groups.public-memory-switch.v1` capability，Group 设置里提供开关（旧 Group 与旧 core 都按 `on` 读取）。`off` 时该群新消息不再写入 `bot_public_memory`，已存行也不再注入成员的 Direct prompt；开关只拦投影、不删数据，重新开启后既有行恢复可见。群内自身的对话与普通发送目标不受影响；bot 级开关与双向记忆仍不在范围内。
- 公共记忆读窗口在应用 20 条上限前先排除投影为 `off` 的 Group，避免一个关闭投影的群用新版消息占满窗口、把其他仍开启群的旧消息挤出成员的 Direct prompt。
- 公共记忆的 Direct prompt 块补上时间戳与 `(you)` 标记，消息正文压成单行后按 800 字截断；整块新增 4,000 字总预算，超出时从最旧消息丢弃并标注 `[…older messages omitted]`，不再出现最多 20 × 800 字的无上限窗口。
- 群组默认发送设置：普通消息的路由不再由 composer 决定，改为每个 Group 的 `defaultRouting`（`lead` 默认 / `automatic`），只在 Group 设置里修改；`@成员`、`@everyone`、讨论与斜杠命令仍发送各自显式 target，语义不变。`lead` 保持旧的“无 target、服务端在 accept gates 内重算 live lead”形状；`automatic` 显式发送自动 Run，缺少可用 Router 时以 `automatic_unsupported` 明确失败（外站点名消息仍走 lead，effect policy 仍要求显式成员）。迁移只依据持久证据：升级前有过 automatic Run 的 Group 在 Router 可用时继续 automatic，其余（以及 Router 关闭时的前者）保持 lead，因此旧 Group 的普通消息不会悄悄改变含义或开始被拒绝；Group DTO 暴露解析后的值，`groups.default-routing.v1` capability 让旧 core 不显示该设置。

### Changed

- 群聊契约显式声明可见通道：`GROUP_COLLABORATION_CONTRACT` 现在写明 Group Topic 里只能看见 `group_say` 发言、`group_send` 派活与最终回复，工具调用、推理和其他文本保持私有，并明确最终回复一定会被发布、结论必须写在里面。规则本身未变，只是把既有行为说出来，避免模型把 `group_say` 当成唯一出口。

### Fixed

- Resume after a pause that drained the Run's last attempt now re-derives the deferred settlement: an explicit Run whose waiting graph (or legacy batch) is already closed completes instead of staying `running` with nothing to claim and permanently owning the Topic. Automatic Runs stay running so the Router can continue. Covers human pause mid-turn and resource-shortfall pauses that refused work without creating a replacement task.
- Topic teardown, Direct teardown, Group ghost-run settle, and bot-removal `cancelDirectExecution` now treat `paused` as unsettled, matching `isUnsettledRun` / `cancelTopicRuns`. A paused Run is cancelled before sessions are released or rows are deleted, so deleting a Topic or removing a Bot cannot skip pause-owned work and get stuck on its still-open dispatch.
- 圆桌后位发言者现在真的能看到前面发言者已经发表的公开消息：dispatcher 在该 Run 内按 `memberIndex` 取已完成且非 pass 的成员，把它们的公开消息按精确 id 并入 `frozenGroupTranscript` 的允许集，不扩大 seq 窗口、不写回触发集。此前每个 turn 的触发集只有人类请求，导致圆桌契约里的“Read the public messages above”与设计 §7.3 实际不成立；pass 仍不进入后续上下文。

## [relay 0.14.12-beta.19] - 2026-11-10

### Added

- 一条时间线 UI（P1b）：Direct 与 Group 共用一个 `ConversationTimeline`（共享 `RoomView` + `conversation.timeline`），消息、当前发言者（live 覆盖层按 `memberTurnId` 去重）、handoff 一行、排队/全员 pass/失败 notice 都走同一投影；空结算证据气泡只在渲染层隐藏，持久行照旧。新增一行状态条（当前发言者 / 已发言 / 跳过 / 进行中 + Stop all）和多发言人 RoundStrip；Group composer 删除 target 下拉、成员勾选与每消息 automatic，默认发 lead，`@` 选成员并行、`@everyone` 保持并行、`讨论` 发送 `{mode:"roundtable",botIds,rounds:1}` 且仅在 `conversations.roundtable.v1` 存在时出现；`/command` 支持前置 `@成员` 或默认 lead 作为目标。
- Run 详情抽屉与旧路径收口（P1c）：Direct 与 Group 的 bot meta、头像、发言者标签、状态条都打开同一个 Run-wide `TraceOverlay` 抽屉；抽屉包含该 Run 的成员列表（状态 / 来源 / 轮次位次 / 失败原因）、Run 状态与 completion reason、失败原因、预算 `consumedMemberTurns/maxMemberTurns`（含 epoch/batch）、选中成员的既有 trace（Live Stack + 全量过程），以及按成员关联的审批表单。fanout 运行中成员提供 scoped Stop（`runs.cancel-member.v1`），圆桌与 single 永不提供；Stop all 仍只在 `ConversationStatusBar`。
- 一条时间线成为唯一会话界面（P1d）：Direct 与 Group 永远渲染 `ConversationTimeline` + 状态条 + Run-wide 抽屉；缺少 `conversations.timeline.v1` 的 daemon（旧 daemon 不再支持）只显示一次升级提示并禁用发送/Stop，不再渲染第二套转录。删除旧转录组件 `GroupTranscript`、`ConversationMessageList`、`GroupDispatchRow`、`GroupAgentTurnRow`、`GroupWorkingRow`、`GroupDispatchLeaderStop`、`AgentThinkingBubble`、`RunStatusChip`、`ThinkingDotsTrigger`、`TraceLink`，`group-run-presentation` 的归属猜测与派发聚合，`group-live-stream` 的 settled/live 双流归并，以及随之失效的 i18n key 与 store API。
- 话题执行态徽标：Group 页的话题 pill 与话题面板行在该话题确实有活跃 Run 时显示旋转徽标（`bot.topic.executing`，`aria-label` 同步，尊重 `prefers-reduced-motion`），其余话题不显示；执行态由 `selectGroup` 与重连对齐的 `runs.list` 探测播种，`conversation-run-changed` 按 topic 增量维护（同 topic 的竞争 Run 不覆盖已知 owner），owner 终态后重读 `runs.list` 重新选举后继（排队 Run 已被提升而它自己的事件尚在途时不漏标），面板打开时整表重探 `refreshExecutingTopics`。徽标只覆盖当前话题列表内的话题；Direct 页不传该 prop，因而不显示。
- 群聊讨论轮数选择：Group composer 的 `讨论` chip 旁新增 1/2/3 轮选择（默认 1，按 Group 记忆在 localStorage），发送时把所选轮数写进 `{mode:"roundtable",botIds,rounds}` 的 wire target；按钮 hint 显示「N 位成员 × R 轮」，`botIds.length × rounds > 24` 的超限计划在客户端就禁用讨论 chip、不发出请求（后端校验保持第二道门）；缺少 `conversations.roundtable.v1` 时 chip 与轮数选择一并隐藏。
- 模型选择器状态矩阵（模型发现 V2）：loading / ready fresh / ready stale（带 last-verified 与 Refresh，可选中但不冒充 fresh）/ refreshing（保留旧列表）/ empty / unsupported / needs-setup / error+retry；默认模型、自定义 ID 与 suggestions 在每个非 ready 状态都可用，显式 Fetch 绕过缓存；effort 只在 `forModelId` 与当前模型匹配时显示，web 在读取时打标、不匹配即隐藏、切换模型时重读，不维护静态能力矩阵（#569）。
- 模型能力缓存的 scope 失效：web 侧 60 秒缓存保留 scope 并合并 in-flight，`agent-capabilities-changed` 只失效对应 scope，per-scope epoch 让已打开的对话框重读；关闭对话框不会取消共享探测，更新的显式探测用 entry identity 围栏旧 RPC（daemon 尚未发出该事件，属前向防御，畸形载荷忽略）（#569）。
- trace 抽屉固定 Live Stack：`GroupTraceTimeline` 全量渲染 `presentation.nodes`，折叠窗口与「显示更早步骤」一并删除；新增 `TraceLiveStack` 显示最新 3 条（移动端 2 条），沿用同一 nodes，120ms 节流、只做 transform/opacity 过渡并尊重 reduced-motion，终态给出一行 done/failed/cancelled 摘要。读者在底部时自动跟随，向上滚动即冻结并显示「N new events ↓」，点击回到尾部；展开状态按 `memberTurnId:attempt:node.key` 记在抽屉层，追加不清、切成员或重试才重置（#544）。
- Group 设置新增三个 capability 门控项：公共记忆投影开关、handoff 记忆 off/summary、默认发送路由 lead/automatic（中英双语）；旧 core 不广告对应 capability 时不显示该设置（#558、#559、#560）。

### Fixed

- `runs.details.batch` 返回 `missingRunIds` 时不再挂起待打开的详情，改为负缓存：无关的详情 revision 不重取，抽屉内显示 `Run detail unavailable` 与 Retry，Retry 只清除该条并重取一次（#549）。
- trace 抽屉 live feed 残留：终态结算中途到达的 burst 不再让下一轮静止，`indeterminate` 与 `GroupRunDetailContent.terminalState` 判定一致并保留 live tail（#545）。

## [channel-relay 0.7.8-beta.15] - 2026-11-10

### Added

- relay connector 为新增的会话与 Group capability 加上「core 探测 + 本端 validator」双门：`conversations.roundtable.v1`、`conversations.timeline.v1`、`groups.public-memory-switch.v1`、`groups.handoff-memory-summary.v1`、`groups.default-routing.v1` 只在两侧都成立时才对外广告，旧 daemon 上对应 RPC 返回 `unsupported-rpc`；历史批次按对端是否广告圆桌 capability 决定是否请求 `roundtableV1` 投影（#546、#548、#558、#559、#560）。

## [channel-feishu 0.8.7-beta.15] - 2026-11-10

- Compatibility floor raised to `0.24.10-beta.15` with no channel behavior change.

## [channel-discord 0.8.7-beta.15] - 2026-11-10

- Compatibility floor raised to `0.24.10-beta.15` with no channel behavior change.

## [relay-protocol 0.6.4-beta.11] - 2026-11-10

### Added

- 会话协议增量：`{mode:"roundtable",botIds,rounds?}` target 及边界校验、Run/MemberTurn 的 `shape`/`rounds`/`leadBotId`/`roundIndex`/`speakerIndex`/`speechOutcome`/`origin` 字段、`conversations.roundtable.v1`；`ConversationTimelineDto`/`ConversationRoundSummaryDto`/`ConversationTimelineOwnership`、`ConversationMessageDto.memberTurnId`、`msg.conversation.timeline` 与 `conversations.timeline.v1`。全部为增量：旧客户端忽略新字段，`control.conversation.history` 形状不变（#546、#548）。
- 模型能力的发现语义：新增 `EmptyCapability`（明确「已公布且为空」），`ReadyCapability` 增加 `freshness`/`refreshing`/`lastVerifiedAt`，`EffortView` 增加可选 `forModelId`；未知或不完整载荷仍解析为 stale-response，不冒充空列表（#565、#569）。
- 群组字段进入 wire：`handoffMemory`、`publicMemoryProjection`、`defaultRouting` 及各自 capability（`groups.handoff-memory-summary.v1`、`groups.public-memory-switch.v1`、`groups.default-routing.v1`），旧 core 不广告时设置不可见（#558、#559、#560）。

### Changed

- `runsDetailsBatch` 支持可选 `roundtableV1` 标记：不带标记时返回旧投影（剥离 shape/round 字段并把 `origin:"roundtable"` 映射回 `human-explicit`），旧严格校验器仍能接受历史批次（#546）。

## [relay 0.14.12-beta.18] - 2026-11-06

### Added

- 群聊 live 预览收敛为「每个成员一个气泡」：每个成员只显示自己最新的 text 段，跨成员的 segment 顺序戳一并移除；完成态仍按持久消息逐条出泡（#541）。
- 成员 turn 结束且没有任何公开内容时，Transcript 显示一条 `role='system'` 状态行 `No public reply from <name>.`：`projectGroupTranscript` 丢弃既无文本也无附件、仅作成员证据的 bot 行，于是不再画空气泡，也不会吞掉该成员的活动行（附件回复仍正常渲染）；状态行走 `emitTerminalProjection`，无需刷新即可出现（#543）。

### Fixed

- 转录回到「一条消息一个气泡」：删除 #538 引入的按空行切分，`textBubblesOf` 每个 text part 出一个气泡，完成态每条持久消息一个气泡；markdown 空行、CRLF、表格、列表与代码块都留在同一泡内由 StreamMarkdown 渲染（#540）。

## [channel-relay 0.7.8-beta.14] - 2026-11-06

- Compatibility floor raised to `0.24.10-beta.14` with no channel behavior change.

## [0.24.10-beta.14] - 2026-11-06

### Added

- 群成员新增 `group_say({ text })` 公开发言能力：经与最终回复相同的公开消息写路径发布到自己的 Group Topic，并按成员快照投影进每位成员的公开记忆。运行时强制每个成员 turn 最多 3 次、单次 1000 字符，空串/NUL/未知字段在写入前拒绝，重放调用按 `invocationId` 唯一索引返回首次消息；不会唤醒任何人、不派发、不改变发言顺序。最终回复与最后一次 say 相同（trim 比较）时把该 say 提升为成员结果，不再插入第二条消息（#542）。
- 群公开消息投影进每位 Bot 的共享上下文：新增 `bot_public_memory` 引用表，消息仍是唯一事实源，表内只在消息插入事务中写入 (bot, message, conversation, topic) 投影；按当前成员快照索引人类消息与 Bot 最终回复，排除 peer Topic 与空内容，并在 Topic 清理/清空、会话删除、成员移除、Bot 移除时同步清理。最新公开记忆以不可信 `Shared group context`（上限 20 条 × 800 字符）只注入 Direct prompt，群聊 turn 仍走冻结转录（#541）。

### Fixed

- 成员 turn 以空最终文本结束时不再写一条内容为空的 `role='bot'` 消息：四条最终内容写入路径共用结算事务中的同一条规则——有最终文本则用最终文本；没有但发过 `group_say` 则用该 say 且不加状态行；两者都没有则写一条带 `run_id`、无 `sender_bot_id` 的 `role='system'` 状态行 `No public reply from <name>.`，且不进入公开记忆。Direct Topic 行为不变（#543）。

## [channel-feishu 0.8.7-beta.14] - 2026-11-06

- Compatibility floor raised to `0.24.10-beta.14` with no channel behavior change.

## [channel-discord 0.8.7-beta.14] - 2026-11-06

- Compatibility floor raised to `0.24.10-beta.14` with no channel behavior change.

## [relay-protocol 0.6.4-beta.10] - 2026-11-06

### Added

- Bot removal preview returns `abandonableRunIds`: the sealed `indeterminate` Runs a human has not abandoned, which are exactly what blocks the removal's release gates, so a client can offer "give up the unknown result" for those ids alone. Additive; an older client ignores the field (#537).

## [relay 0.14.12-beta.17] - 2026-11-06

### Changed

- 运行中的思考点变成真正的气泡：`ThinkingDotsTrigger` 是 64×40 的灰色气泡，不再是一个透明热区加 Thinking 状态词；turn 结束后「查看过程」的入口收进结论气泡内部，做成 hairline 小字，新增 `TraceLink.vue` 由群聊与 Direct Bot 共用（#536）。
- 转录改成每个 text 节点一个气泡：live 由 `textBubblesOf` 按 `TurnPartDto` text 段出泡（只 `trimEnd`），完成态一条持久消息一个气泡；换行、空行、CRLF、markdown 段落/表格/列表都留在同一泡内渲染，不以分行切泡。同一 Run 的持久回复 `buildSettledStreams` 每成员仅一段（`longest=1`），每成员一条、按消息/到达序排列；完成态单泡恒 `last:true`，`rowId=message.id` / `anchorId=memberTurn.id` 唯一（`:seg:<index>` 分支不再触发，取 #538 前原值），查看过程/时间/复制/附件/trace 各只出现一次。已知差异：被 tool/thought 分隔的多 text part 轮次 live 显示 N 泡、完成态合并为 1 泡（pre-#538 既有），两阶段泡数不一致。`.agent-bubble` 改为 `width: fit-content` + `max-width: 100%`，短回复不再撑满整列（#538）。

### Fixed

- 删除 Bot 不再因为一个封印的 `indeterminate` 成员 turn 永久卡在闸门上：影响列表出现 `abandonableRunIds` 时，`BotRemovalDialog` 给出「放弃未知结果」按钮（connector 不提供 `runs.abandon` 时整个入口不出现），逐个放弃后以同一 `requestId` 重试移除；`conversation_indeterminate` 不再重复成一条错误行，重新预览失败时才把预览本身的错误显示出来（#537）。

## [channel-relay 0.7.8-beta.13] - 2026-11-06

- Compatibility floor raised to `0.24.10-beta.13` with no channel behavior change.

## [0.24.10-beta.13] - 2026-11-06

### Fixed

- Bot 移除预览新增 `abandonableRunIds`：`BotRemovalService` 把「Run 为 `indeterminate` 且 `abandonedAt` 未设置」的 Run 与成员的同类 turn 去重排序后返回，并计入 `botRemovalRevision`，于是释放闸门只对人还没有放弃的未知工作 fail-closed；已放弃的 turn 不再挡住成员释放（两者都在 `isBlockingIndeterminateTurn` 里判定，读不出的 Run 仍然阻塞），成员 runtime 释放改在该判定之后执行（#537）。
- Bot 拥有的 Conversation 会话（Direct 与群成员）第一轮不再因为缺少 acpx 记录而失败：`readOwnedSessionRecord` 只在确认「记录不存在」时建一次记录再回读，其他读失败照旧 fail-closed（#538）。

## [channel-feishu 0.8.7-beta.13] - 2026-11-06

- Compatibility floor raised to `0.24.10-beta.13` with no channel behavior change.

## [channel-discord 0.8.7-beta.13] - 2026-11-06

- Compatibility floor raised to `0.24.10-beta.13` with no channel behavior change.

## [relay-protocol 0.6.4-beta.9] - 2026-11-04

### Added

- `BotUpdateRequestDto.dedicatedWorkspace?: boolean` lets an update ask the daemon to allocate a Bot's private workspace at edit time, and `BotSummaryDto` / `BotDetailDto` carry `dedicatedWorkspace: { name, path }` so a client can label that slot without asking the workspace list it is hidden from. The new capability `bots.dedicated-workspace-update.v1` is advertised only when the core probe and this payload validator both accept it (#531).
- `SessionModelSetResult.pending` (optional) reports a model switch whose management call timed out but whose value is still being reconciled, and `SessionModelSetResult.refresh` asks a read to bypass the runtime's metadata cache — both additive, so an older client or bridge keeps working unchanged (#521).
- Topic preview returns `abandonableRunIds` and the Run detail returns `abandonedAt`, the wire side of the new operator decision that lets a sealed `indeterminate` Run stop blocking a Topic delete (#534).

## [relay 0.14.12-beta.16] - 2026-11-04

### Added

- 侧边栏的 Sessions / Bots / Groups 切换改成一个 sticky 的侧边栏级控件，一次点击切换所有实例卡片，不再每张卡片各自维护；Bot 与 Group 数据按需向在线实例扇出加载，后出现或重新上线的实例也会补上。模式不持久化，刷新后回到 Sessions；折叠、禁用 Bot 分组与休眠过滤仍按实例保存（#528）。
- Topic 列表改为最新在上（后端升序契约不变，只在 `currentTopics` 展示层排序，无法解析的 `createdAt` 沉到最旧、并列按 id 决胜），并且回到一个仍有任务在执行的 Bot / 群组时会直接落到执行中的 Topic，而不是落到默认/最旧的那个：探测对每个 Topic 并行发一次 `control.runs.list`，2s 硬期限，超时或失败就退回原有默认链，慢探测也不会覆盖更新的选择。`isActiveRunState` 移到 `lib/topic-order.ts` 成为唯一判据（#530）。
- 编辑 Bot 时可以在能力允许且尚无专属工作区的情况下「新建专属工作区」；已有专属工作区的 Bot 把该值显示为「专属工作区」，不再以裸名字混进注册工作区列表，也不再提供新建（后端同样拒绝）。群成员选择器改用 `botWorkspaceRunnable()`（注册项命中，或 Bot 的 `dedicatedWorkspace.name` 与它自己的工作区一致），专属工作区的 Bot 不再恒为 `No runtime`；并发编辑输家看到的是本地化的 `dedicatedWorkspaceExists` 文案而不是原始后端串（#531、#533）。
- 运行中的 turn 改为「每个流式文本段落一个气泡 + 一个可点的思考点」：推理与工具活动收进执行过程浮层，移动端是底部 sheet、桌面是右侧抽屉，turn 结束后回到既有的状态气泡与正式回复。新增 `ThinkingDotsTrigger`、`TraceOverlay` / `TraceOverlayDrawer`，替换并删除 `GroupRunDetailPopover` 与 `GroupRunDetailSheet`；`waiting-human` 时思考点静止不动（#535）。

### Changed

- 移动端浮动 Bot 身份的玻璃边从整圈实心描边改成 6–8% 前景色 hairline，去掉生硬的 inset 高光，深度改由顶部高光渐变与一道宽而淡的阴影承担；填充提到 88%（头像下方 94%）并加 `blur(24px) saturate(140%)`，转录内容不再与 Bot 名字打架。名字底座改为 pill，图标用 `text-fg` 保证对比，hover 保持半透明、press 缩到 0.96（`prefers-reduced-motion` 下关闭），焦点环改成显式 `outline: 2px accent`（避免被全局 `button:focus-visible` 的 6px 圆角方化）。`backdrop-filter` 仍留在叶子面板上，TopicSwitcher 的弹层不会被重新定位（#525）。
- 模型诊断从输入框内联挪到全局可关闭的视口横幅（teleport 到 `body`，固定、可换行滚动），且只显示自动加载失败；显式切换失败仍走既有 toast，超时后进入 pending 协调时 chip 回滚并给信息性提示，诊断文案由「操作失败」改为「模型状态不可用」（#521）。

### Fixed

- 队列条目不再显示两遍：connector 在入队时同步发出 `queue-updated`，因此 `control.prompt` 响应落地时队列条里已经有该项，fallback chip 现在同时检查转录气泡与队列条上的同 id 项，不再插入重复的 `v-for` key（#526）。
- 侧边栏 Bot 行去掉启用/禁用状态点，`⋯` 菜单与 Group 铅笔改为遵循 Session 行的规则：默认可见，仅在 `@media (hover:hover)` 下隐藏并由行 hover 或键盘焦点揭示——触摸设备上不再出现点了看不见的按钮。透明期间控件保留盒子，行宽与点击区域不变（#529）。
- 模型列表刷新遇到鉴权失败时先给登录提示：横幅以 `session.authHint` 开头并点名该会话的 agent（会话行还没进 store 时说「该 agent」），后面仍保留原始诊断给运维看；鉴权判定复用 `NewSessionDialog` 的同一个判定函数，两个界面不会漂移。非鉴权的刷新失败仍用 `chat.modelControlFailed`（#532）。
- 删除 Topic 不再因为一个封印的 `indeterminate` Run 永远卡住：确认框在该失败码且仍有封印 Run 时才提供「放弃」步骤，放弃后以同一 `requestId` 重试删除；`deleting` 状态的行也保留删除入口，因此重试失败能看到错误码而不是无出口（#534）。

## [channel-relay 0.7.8-beta.12] - 2026-11-04

### Added

- Relay connector passes `runs.abandon` through to the daemon and forwards `abandonableRunIds` / `abandonedAt`, so the dashboard can offer the abandon step instead of leaving a `deleting` Topic stuck behind a sealed `indeterminate` Run (#534).
- Relay connector advertises `bots.dedicated-workspace-update.v1` only when the core probe and its own payload validator both accept it, keeping the edit-time workspace allocation hidden on older cores (#531).

### Changed

- Relay connector forwards `SessionModelSetResult.pending` and the new `refresh` read hint, so a timed-out model switch surfaces as a pending reconciliation rather than a duplicated 45s failure, and a client-triggered refresh bypasses the runtime's metadata cache (#521).

## [0.24.10-beta.12] - 2026-11-04

### Added

- 编辑 Bot 时可以直接新建它的专属工作区：`control.bots.update { dedicatedWorkspace: true }` 复用创建时的分配器，在 workspaces 事务内独占 `mkdir` → 注册 `dedicated: true` → 写 profile marker，失败回滚注册与空目录；与显式 `workspace` 同传返回 `dedicated_workspace_conflict`，Bot 已有专属工作区返回 `dedicated_workspace_exists`（替换会让旧注册无人可引用）。同时修掉同一隐私模型的客户端遗漏：拥有专属工作区的 Bot 在群成员选择器里不再恒为 `No runtime`（#531）。

### Changed

- 执行过程记录器 `GroupMemberTraceRecorder` 改名为 `MemberTurnTraceRecorder` 并同时记录 direct bot 的 turn，`assertPublicRunHistoryScope` 从只服务 Group 扩大到所有公开 Conversation —— 于是 Direct Bot 的运行历史也能通过既有公开端点读取（#535）。

### Fixed

- 模型切换不再叠加两次 45s 超时：management 调用超时的 `setModel` 立即返回 `{ applied: false, pending: true }`，把权威值回读挪到请求路径之外的后台协调（按 alias 的 mutation generation 保证新选择永远压过旧的协调结果，失败只记 `control.session.model.timeout_reconciled`）。bridge 运行时的 `getSessionModel` / `getSessionEffort` 改由每会话元数据快照（60s TTL）服务，冷或陈旧的读立刻返回空列表并在后台刷新，因此读永远不会等一个忙碌、轮换或恢复中的 worker（#521）。
- 会话创建时如果工作目录或 agent 的启动路径不存在，报错现在点名缺失的那一个：只对已证实的 acpx spawn ENOENT（`AGENT_SPAWN_ENOENT` 或那条只讲 launch path 的句式）生效，且只有 cwd 的 stat 本身给出 `ENOENT`/`ENOTDIR` 时才指名 workspace，只有 `agentArgv[0]` 算启动路径；裸 spawn 失败与其他错误原样透出，acpx 原始错误保留为 `cause`（#527）。
- 已知结果未知（`indeterminate`）的 Run 不再让 Topic 永久删不掉：`runs.abandon` 记录一次人类决定（`runs.abandoned_at`），Run 本身仍是 `indeterminate`，迟到的 provider 结算仍然生效且不改写任何证据；Topic teardown 与 clear 跳过已放弃的 Run，每个 Run 一次决定、幂等，仍有未结算 Run 时拒绝。Bot 移除、成员释放与 Topic 恢复依旧对 `indeterminate` fail-closed，删除或清空 Topic 才是出口（#534）。
- 删除 Bot 时勾选「同时删除专属目录」不会再漏清理：claim 改从 retire 之后的 tombstone 读取（`BotTombstone.dedicatedWorkspace`），因此 removal 启动窗口内并发完成的专属工作区分配同样会被记录并删除，不再留下 `dedicated: true` 注册行与 `~/.xacpx/bots/` 下的无主目录；坏的 marker 只丢弃该字段而不是整条 tombstone（#533）。

## [channel-feishu 0.8.7-beta.12] - 2026-11-04

- Compatibility floor raised to `0.24.10-beta.12` with no channel behavior change.

## [channel-discord 0.8.7-beta.12] - 2026-11-04

- Compatibility floor raised to `0.24.10-beta.12` with no channel behavior change.

## [relay 0.14.12-beta.15] - 2026-11-02

### Added

- 排队的 prompt 在当前回合结束前只留在 composer 下方的等待条里，不再提前冒泡进转录：hub 转录页排除 pending 行，刷新后从 `GET messages?view=pending` 恢复等待条，开始执行时才在转录里出现，取消时删除隐藏的预写入行（#520）。
- 运行中的输入框只显示一个动作：草稿为空时是 Stop，输入文字或暂存附件后变成 Send，清空草稿回到 Stop；Enter 仍然在运行中的回合后面排队（#522）。

### Fixed

- Elicitation 表单 UX 重做：布局刷新、可选标签保持可读、与 composer 拉开间距；单选题改为行内选项，重复问题文本不再出现而 schema 描述保留；响应时限放宽到五分钟，transport watchdog 对齐（#518）。
- 受控移除的 Bot 不再以「已禁用」身份留在目录里：`ControlService.listBots()/getBot()` 不再拼接墓碑，`BotService` 构造时清除 `retired` 移除记录且 state 加载边界一并丢弃存量；群成员选择器、@提及、Talk-with 候选与 Disabled 折叠区全部跳过 retired 行（#517）。
- 模型 / effort chip 的上拉面板不再被输入卡片裁剪成零像素：`overflow-hidden` 只在折叠态生效，桌面输入行永远不裁剪，移动端折叠态保留（#523）。

## [channel-relay 0.7.8-beta.11] - 2026-11-02

- Compatibility floor raised to `0.24.10-beta.11` with no channel behavior change.

## [0.24.10-beta.11] - 2026-11-02

### Fixed

- 受控移除的 Bot 不再以「已禁用」身份留在目录里：`ControlService.listBots()/getBot()` 不再拼接墓碑，`BotService` 构造时清除 `retired` 移除记录且 state 加载边界一并丢弃存量，in-flight 的 `deleting` / `indeterminate` 屏障原样保留（#517）。
- Elicitation 响应时限放宽到五分钟，transport watchdog 对齐（#518）。

## [channel-feishu 0.8.7-beta.11] - 2026-11-02

- Compatibility floor raised to `0.24.10-beta.11` with no channel behavior change.

## [channel-discord 0.8.7-beta.11] - 2026-11-02

- Compatibility floor raised to `0.24.10-beta.11` with no channel behavior change.

## [relay-protocol 0.6.4-beta.8] - 2026-10-31

### Changed

- `ConversationRunDto` now carries `budgetEpoch`, `controlRevision`, `progressRevision` and the pause fields (`pauseReason`, `pauseRequestedAt`, `pausedAt`), all bounded by the validator and covered by the runs-history key allowlist, so the dashboard renders a paused or renewed Run from the same snapshot it already fetches. Additive only: a core that does not implement `control.runs.pause`/`resume` still answers `unsupported-rpc`, and the capability is advertised only when both ends support it.

## [relay 0.14.12-beta.14] - 2026-10-31

### Added

- 设计语言整体刷新：冷灰画布 + 白色抬升卡片、单一系统蓝、hairline 描边与极浅投影，玻璃只留给浮层、顶栏与 composer。侧边栏改为品牌区 + 实例分段控件 + 选中行为白色卡片（去掉左侧色条）与页脚（主题切换、设置）；下拉、菜单、右键菜单、悬浮提示、toast 与全部对话框统一走 `glass-strong` 半径体系，`DropdownPanel` 的 `tone` prop 直接删除（无别名保留）。移动端补齐触控尺寸（搜索 48px、会话行 ≥52px、按钮 ≥44px），`MobileSheet` 增加把手与下滑关闭，下拉改为底部 sheet，@ / slash 选择器在 `lg` 以下变为底部 sheet 且桌面弹层与键盘契约不变，另加最近会话 / Bot / 群组的快速切换半屏。分组头像改为成员拼贴（1 / 2 对角 / 3 三角 / 4 为 2×2，5+ 为 3+"+N"），字母回退色按 `fnv1a(botId)` 生成因此改名不变色，禁用与退出的成员不计入拼贴但计入无障碍标签；顶栏「…」成员行与头像拼贴都能打开成员面板（含禁用原因与「谁在忙」一行）；添加实例改为三步对话框（命名 → 复制一次性命令并等待 → 已连接）。对比度由 `scripts/contrast-check.mjs` 按实际合成表面校验，所有前后景对达到 WCAG AA（#515）。
- 运行中的输入框可以继续发送：Stop 与 Send 并排，Send 不再因有 Run 在执行而被前端拒绝，store 记录后端接受为排队的 prompt，转录里用「等待当前回复」标注这些消息；`runInProgress` 错误码及其文案与死分支一并删除（#515）。
- 群组 Run 支持暂停 / 继续：状态区渲染 `paused`，Pause/Resume 控件按 `runs.pause.v1` 能力出现，暂停期间不提供发送入口；旧内核没有该 RPC 时控件不显示而不是点了报错（#513）。
- 不带目标的群组消息默认发给该群组的 lead Bot：群组输入框的默认项显示 lead（没有 lead 时显示按稳定 ID 排序的第一名成员），但不再替用户挑选可接单成员，最终由后端解析或拒绝；pane 的状态提示改为只报告谁被禁用、谁可以显式发送，不再承诺默认去向。群组成员目录按当前实例加载，因此群组路径也能正确显示名字，就绪状态取 store 的 `botsLoaded`，刷新失败时会隐藏提示而不是把旧数据读成「全员禁用」（#503）。

### Changed

- 移动端浮动的 Bot 身份 chip 从内联 `style` 改回 Tailwind 工具类（`py-2`、`mt-[2.7rem]`、`-mt-[2.7rem]`），生成声明完全等价，无视觉或行为变化（#507）。

### Fixed

- 手机端点模型 chip、effort chip、模型刷新或附件按钮时，输入卡片不再立刻坍缩回一行、要打开的下拉也不再生效：卡片在捕获阶段跟踪 `pointerdown`，最后一次按下落在卡片内就保持展开，只有点在卡片外才折叠；卡片自己打开的浮层（dropdown / sheet / popover）通过 `pinExpanded` 在打开期间永不折叠。折叠契约已写入 `docs/relay-web-module.md`（#508）。
- 群组顶栏的回退 Bot 图标恢复成与其他头像同一视觉尺寸（`AgentIcon` 只画到 72%，外层不再用 `h-full w-full` 覆盖掉这个收缩）；640px 以下群组 composer 改用单行短文案并加 `nowrap` + 省略号兜底，桌面文案不变；「全部停止」的确认按钮在落地前禁用并显示 spinner，`ConfirmDialog` 在打开后 350ms 内忽略遮罩点击，双击不再把自己刚打开的确认框关掉（#516）。

## [channel-relay 0.7.8-beta.10] - 2026-10-31

### Added

- Relay connector now advertises `runs.pause.v1` alongside its other run capabilities and passes `control.runs.pause` / `control.runs.resume` through to the daemon, so the dashboard can hold a Run resumably instead of only stopping it. An older core answers `unsupported-rpc`, which keeps the control hidden rather than failing the click (#513).

## [0.24.10-beta.10] - 2026-10-31

### Added

- 群组多轮交接（V2 P0-B）成为默认行为，`conversations.followupRedispatch: false` 可回滚。交接唤醒现在可以继续派活，完成判定改为读取整个 Run 的等待图而不是当前 batch；工作窗口不再以固定 24 轮判失败，而是按 `max(8, shortage)` 确定性续期并写入 `run_budget_decisions` 审计（`runs.budget_epoch`），续期本身不会凭空创建任务；发送者第一次派活时在同一事务内预留一次返回唤醒（`followup_reservations`），容量不足时唤醒保持欠付并在 resume 时恰好兑现一次。资源不足（成员不可用、窗口无法表示）不再伪装成预算失败，而是拒绝该次派活并让 Run 进入可恢复的暂停（#505、#514）。
- 没有指定目标的群组消息现在由该群组配置的 lead Bot 应答，不再是 `target_required`：第三方客户端不传 target 时由后端在闸门内从 live 记录重新推导 lead，因此中途改派不会让旧 lead 承诺；lead 被禁用或已不在成员表中时按显式 target 的同一套 enabled/membership 闸门拒绝，永不静默替换成别的成员。没有 lead 的群组行为不变（#503）。
- 群成员 prompt 拆成三层：稳定的协作契约（可缓存前缀）、当前 Run 的事实快照、以及带边界标记的成员产出证据。快照层超过 1,100 字符会在代理对安全的位置截断并显式指向 `group_read_result`；被唤醒的发送者不再报告一个空的已结算列表，而是列出自己派出的公开交接的 assignment id（#504）。
- Router 现在能看到一份运行时采样的成员可用性快照（`idle` / `working` / `waiting-children` / `waiting-human` / `unavailable`，含在途与排队数量、Run 内隔离标记），只读取该会话未终结的 Run，成员上限 64、序列化上限 12,000 字符并披露被裁掉的数量。它是建议而非许可：admission 闸门在类型上就无法读取该字段（`RoutingAdmissionInput`），因此负载信息永远不会让必需的工作被跳过（#510）。
- Run 有了可恢复的 `paused` 状态：`control.runs.pause` / `control.runs.resume` 在 `control_revision` 上做 CAS，用一条持久 receipt 保证幂等；运行中的暂停先记录 drain 意图，已领取的尝试全部落地后由持久行自身收敛为 `paused`，Stop 意图与 `indeterminate` 封印优先于暂停；恢复前重新校验会话/Topic 存活与 Topic 归属，未开始的成员保持排队并在 resume 后重新可领取；暂停期间 Run 保留自己的 Topic，新 prompt 明确回复 `topic_paused` 而不是静默排队；重启后暂停的 Run 以暂停状态重开且不重放任何工作（#513）。
- 未解决问题跨路由窗口保留：`DurableProgressReduction` 在窗口裁剪之前从该 Run 的完整结算历史推导（当前产物版本及其生产者、仍未覆盖的失败，以及最后验证该版本的 batch），`applyRoutingDecision` 在仍有未覆盖工作时以 `router_unresolved_work` 拒绝 `complete`，且判据在重启后不变；内置策略遇到未解决问题直接以 `need-human` 暂停，不再给出一个它自己不能接受的 `complete`（#512）。

### Changed

- Router 输入不再把 64 条 assignment 当成 Run 一生的历史：`completedAssignments` 变为按 batch 取最近 64 条的新近窗口，同时携带真实的累计计数、被省略数量、`durableCollaboration` 事实与 Run 级单调 `assignmentSequence`；序列化仍超 131,072 字符时按最旧优先继续裁剪并逐条披露。assignment id 由该序号铸造，不再取决于窗口内的 `history.length`，闸门用 Run 的完整已结算 id 集合解析 `dependsOn`，因此依赖在行滑出窗口后依然合法（#506）。
- 协作规则现在只有一个来源：Group prompt 的契约是唯一表述处（唤醒行的「恰好一次」保证从被删副本迁入），`memberContext` 只剩长度受限（480 字符）的成员名单数据，成员名单从 prompt 前缀移入快照层，因此两轮之间共享可缓存前缀；`group_send` / `group_read_result` 的描述与回执只保留各自参数契约与调用点约束（#509）。

## [channel-feishu 0.8.7-beta.10] - 2026-10-31

- Compatibility floor raised to `0.24.10-beta.10` with no channel behavior change.

## [channel-discord 0.8.7-beta.10] - 2026-10-31

- Compatibility floor raised to `0.24.10-beta.10` with no channel behavior change.

## [relay-protocol 0.6.4-beta.7] - 2026-10-29

### Added

- Agents can ask structured questions through an ordinary session chat (`ask` / ACP form elicitation). Core now resolves an elicitation route for any turn whose ingress reports `chatType: "direct"`, not only for Direct Conversation turns: the relay dashboard mounts the form in the session's own pane, keyed by the interaction's `sessionAlias` (core pins it to the exact turn and stamps the display alias the session list selects on, `channel-relay` copies it onto `InteractionRequestDto.sessionAlias`, the hub keeps it on the pending entry and replays it in every snapshot). A session holding an unanswered question shows the question dot in the sidebar, so a form opened while you are looking at another session is not silent until it expires. A turn that cannot name a session or a conversation is still refused before the hub is called — an invisible form is worse than a refusal. Group and unreported destinations stay unroutable, and each renderer keeps its own `chatType` gate.

## [relay 0.14.12-beta.13] - 2026-10-29

### Added

- An agent's structured question now reaches an ordinary session chat: the dashboard renders the form as the top composer layer of the session's own `ChatPane`, keyed by `interactionId` and `sessionAlias`, and the sidebar marks a session holding an unanswered form with the question dot ahead of `working`/`unread` — so a question opened while you are looking at another session is not silent until it expires. Interaction actions carry an explicit target, so a session form never resolves through the Direct Bot pane's visible entry, and the answer is submitted to the entry's own `instanceId` (aliases are only unique inside one daemon). The form layer is height-capped and scrolls internally, so a long field list cannot push the composer off a phone screen (#493).
- Bot 弹层改为单表单 + 头像直接交互：头像在基本设置表单顶部，点击打开只读放大浮层，右下角铅笔角标进入头像外观编辑视图；快速查看浮层自注册一层 modal（Esc / 移动端返回只关闭浮层，焦点回到入口，弹层内草稿不丢失），新建 Bot 每次打开随机生成角色头像，编辑则沿用已保存配置（#494）。
- Bot 与群组输入框可以发图：两个 pane 都挂载了同一套 `ComposerAttachments`（按会话 / Bot / 群组命名空间隔离草稿）并把 `media` 随 prompt 送出，粘贴与拖拽同样生效；只有媒体没有文字的首条消息也能进入 Default Topic 创建流程。会话聊天的行为未变（#495）。
- 运行中的状态胶囊换成共用的「•••」思考气泡（`ThinkingDots`），首个流式输出到达即让位给内容，Stop 只在 composer 上；移动端把 Bot 身份固定在顶栏的玻璃头像里，不再逐条气泡前重复头像与名字。`waiting-human` 仍保留警示胶囊且不显示气泡——被阻塞的运行不是「在思考」（#492）。

### Changed

- 群组与 Direct Bot 的 composer 不再显示运行期间的三按钮行（停止本次任务 / 停止并收回草稿 / 接管发送），改为发送位的按钮在整个运行期间保持 Stop；运行中带草稿点它只取消，草稿留在框里等取消落地后手动发送，运行中发送仍由既有发送守卫拒绝。会话聊天保持「忙碌时可排队发送」(#496)。

### Fixed

- 新建群组的成员候选只列出已启用的 Bot，目录刷新时把已选中的 Bot 禁用后会自动从选择里移除；编辑已有群组的成员展示不变（#497）。
- 取消运行后横幅上的图标不再缺失（`CircleStop` 未导入）。

## [channel-relay 0.7.8-beta.9] - 2026-10-29

### Added

- `requestElicitation` now accepts a second placeable route besides a conversation correlation: a direct session turn, carried by `InteractionRequestDto.sessionAlias`. A frame that names neither a conversation nor a session is still refused with `unsupported-route` **before** the hub round trip. Deploy the hub and the dashboard together — an old hub drops the alias and an old dashboard has no session scope, and either mismatch fails as an invisible expiry (#493).

## [0.24.10-beta.9] - 2026-10-29

### Added

- `ask` (ACP form elicitation) works in an ordinary session turn, not just a Direct Conversation: `resolveSessionElicitationTurnRoute` binds a route for any turn whose ingress reports `chatType: "direct"` and whose key is not a `bot:` key (`resolveElicitationTurnRoute` still owns those), and the turn context stamps `sessionAlias` — the display alias the session list selects on — on the elicitation context only, so a `bot:` turn's `brt_*` plumbing alias never leaves the daemon. Fail-closed is unchanged: `chatType` must be exactly `"direct"`, the origin must be a human with a trusted `senderId`, and group or unreported destinations stay unroutable (#493).

### Fixed

- 运行中的会话刷新模型 / effort 芯片不再超时：只读的 `getSessionModel` / `getSessionEffort` 改走 bridge 的 control 通道，不再排在运行中 turn 的 normal 通道后面等 45s 报 `bridge request "getSessionModel" timed out`；`setModel` / `setSessionEffort` 仍留在 normal 通道串行执行，因此控制通道的读永远不会越过排队中的写（#491）。

## [channel-feishu 0.8.7-beta.9] - 2026-10-29

- Compatibility floor raised to `0.24.10-beta.9` with no channel behavior change.

## [channel-discord 0.8.7-beta.9] - 2026-10-29

- Compatibility floor raised to `0.24.10-beta.9` with no channel behavior change.

## [relay 0.14.12-beta.12] - 2026-10-28

### Added

- 新建群组默认使用 per-member 工作区模式：每个成员留在自己的 Bot 工作区里并行执行，不再默认落到 shared 的单写者队列；编辑群组时该字段作为既定事实只读显示，旧内核仍隐藏该选择并保持 wire 上的 `shared` 默认值（#485）。执行过程浮层、浮窗、移动端面板与群组转录按 worktree / per-member / shared 三种模式分别表述，per-member Run 不再宣称串行写入（#485）。

### Fixed

- Direct Bot 的实时行只显示一次名字：转录行与内联各渲染一次的重复 span 已删除（#486）。
- 自己的气泡改为 `break-word`，`D:\project\bot-xacpx-01` 这类长路径不再在 token 中间断开；Bot 气泡仍保留 `anywhere`（#486）。

### Changed

- Relay Web 只向用户展示能据以行动的信息。群组顶栏去掉「运行 N/M · 排队 · 受阻」统计条与「路由 → 负责人」（编辑群组弹窗已有同一事实）；执行过程浮层去掉整个「本次协作信息」（指派 ID、依赖 ID、预算、路由状态、工作区说明、其他成员列表）和轨迹的 `completenessReason`，「已记录过程（完整）」不再占位；派发指令与成员任务（任务、期望输出）都改为默认折叠。零成员 Run 的路由气泡显示 Run 自身的终态，不再永远停在「选择成员中」；Router 的 `routingReason` 不再平铺在转录里。直接对话的失败横幅不再打印裸 token 形式的内核原因码，但保留提供方返回的成句错误；Bot 简介不再把系统提示词整段铺在空会话上；消息状态胶囊文案改为本地化（`agentMessage.*`）不再显示英文原文，`failureReason` 的记账类原因码、缺失 Bot 的原始 id 与 @ 候选里的 id 片段都不再出现在界面上。

## [0.24.10-beta.8] - 2026-10-28

### Added

- Every Group member turn now carries the Group's title and description in its Bot-profile header (`You are collaborating in the Group "<title>".` / `Group description:`), so an agent working in a Group knows what the Group is for. Both are read live at execution time: an edit lands on the next turn without recreating the owned session, and neither joins the accepted profile snapshot, the sticky-identity check, the Router input or the public transcript. A Group with no title or description composes exactly as before (#484).
- A Bot's dedicated workspace is now private to that Bot: a `dedicated` workspace is hidden from `xacpx workspace list`, refused by `xacpx workspace add`/`workspace remove` and by the WeChat `/workspace create`/`remove` handlers, and rejected as an explicit target for any other Bot or Group Topic (`workspace_dedicated`). The owning Bot still reaches it through its own stored default, so a rename- or enable-only update keeps working (#487).
- Peer-to-peer session delegation (prototype): `peer_delegate`, `peer_approve`, `peer_watch`, `peer_confirm`, `peer_cancel`, `peer_list` and `peer_get` MCP tools over the new `peer.*` daemon RPCs — session A delegates straight to session B without a coordinator, observes it, and receives B's attributed result. An unapproved delegation never executes; the approver identity comes from the caller's binding, never a tool argument; `peer_watch` defaults to 60s (max 20min) and a timeout never resends; `peer_cancel` withdraws the record without interrupting the target's active turn; completion only fills the record, so the originator still validates it and calls `peer_confirm`. See `docs/peer-delegation.md` (#489).

### Fixed

- Hard delete and soft close no longer refuse forever on a durable ownership fence left in `admitted` by a hard-killed host (group removal reported `worker ownership not quiesced`): the quiescence probe now discharges it on the same containment proof the fence's own recovery requires — supervisor provably gone, the generation's Job empty or absent, and the attested worker's birth gone. A live supervisor, a Job that still holds processes, an unverifiable identity, or a pid probe that cannot answer keeps refusing (#483).
- A Group or Direct Bot reply no longer persists the streamed text and the trailing response both: `dedupeStreamedSuffix` compares raw streamed chunks against the trailing response and appends only the unsent suffix, and `control-service`'s `executeCommand` reuses it, so readers see the process once (#486).

## [channel-relay 0.7.8-beta.8] - 2026-10-28

- Compatibility floor raised to `0.24.10-beta.8` with no channel behavior change.

## [channel-feishu 0.8.7-beta.8] - 2026-10-28

- Compatibility floor raised to `0.24.10-beta.8` with no channel behavior change.

## [channel-discord 0.8.7-beta.8] - 2026-10-28

- Compatibility floor raised to `0.24.10-beta.8` with no channel behavior change.

## [relay-protocol 0.6.4-beta.6] - 2026-10-27

### Added

- `control.files.settings.get` / `control.files.settings.update` and `FilesSettingsDto`, carrying `files.writeEnabled` (#477).
- `control.group.topics.set-isolation` with a validator for the isolation policy, and `RELAY_CAPABILITIES.groupTopicIsolationV1` (`group.topics.isolation.v1`) (#480).
- `ConversationRecord.workspaceMode` / `GroupSummaryDto.workspaceMode`, accepted by `control.groups.create` and rejected by `groups.update`, plus `RELAY_CAPABILITIES.groupWorkspaceModeV1` (`groups.workspace-mode.v1`) (#481).

## [relay 0.14.12-beta.11] - 2026-10-27

### Added

- Manage Instance gains a "File writes & Git changes" switch over the new `control.files.settings` RPCs: flipping it persists `files.writeEnabled` and hot-applies it, so the next file or structured Git mutation is gated by the new value with no restart. Read-only browsing and Git status stay available when it is off, and an instance that predates the RPCs shows an upgrade notice instead of a switch (#477).
- A Group Topic that has an execution target gains a "文件系统隔离" dialog in the topic switcher, so an existing Topic can move from `shared-single-writer` to `worktree-per-member` and dispatch its members concurrently; a refusal keeps the dialog open with a localized reason (#480).
- The Group dialog picks the workspace mode on create — `shared` (each Topic owns one workspace all members use) or `per-member` (no Group workspace; every member runs in its own) — and shows it as a fixed fact on edit; a `per-member` Group's Topic dialog asks for no workspace and says so, and instances whose core predates the field hide the picker (#481).

### Fixed

- A still-running dispatched member closes its round below everything the leader said after dispatching, instead of floating to the top of the topic and dropping to the bottom when its reply lands.
- Message timestamps within a minute read "just now" / "N min ago" (「刚刚」/「N 分钟前」) instead of the raw `time.justNow` / `time.minutesAgo` keys: the relative-age branches landed without catalog entries in either locale.

## [channel-relay 0.7.8-beta.7] - 2026-10-27

### Added

- `supportsGroupTopicIsolation` and `supportsGroupWorkspaceMode` advertise `group.topics.isolation.v1` / `groups.workspace-mode.v1` only when the core answers and this connector's own validator accepts the payload (#480, #481).

### Changed

- The control bridge forwards `files.settings.get` / `files.settings.update` and `group.topics.set-isolation`, answering `unsupported-rpc` instead of `internal` on a core that predates them (#477, #480).

## [0.24.10-beta.7] - 2026-10-27

### Added

- `control.files.settings.get` / `.update` persist `files.writeEnabled` and publish the parsed document onto the daemon's live config, so the next file or structured Git mutation is gated by the new value with no restart (#477).
- `control.group.topics.set-isolation` rewrites a Topic's execution target in place: refused on a deleting Topic and while the Topic has unsettled Runs (`conversation_not_settled`), validated through `requireExecutionTarget` so a manager-less worktree policy reports `worktree_unprovisioned`, written inside every member Bot's lifecycle gate and under `stateMutex`, and refused when leaving `worktree-per-member` while unintegrated worktrees remain (`worktree_runs_pending`) (#480).
- Groups choose an immutable workspace mode at creation; a `per-member` Topic carries no `ExecutionTarget`, and the same-Run scheduling gate lets members overlap when their accepted workspaces differ, while the canonical-cwd reservation still serializes two names that alias one directory (#481).

### Fixed

- Hard delete no longer refuses forever on a durable ownership fence left behind by a daemon restart: a proven-gone claiming/owned owner is discharged during the quiescence probe, while an admitted fence, a live owner and an in-flight `deleting` barrier keep refusing (#476).

## [channel-feishu 0.8.7-beta.7] - 2026-10-27

- Compatibility floor raised to `0.24.10-beta.7` with no channel behavior change.

## [channel-discord 0.8.7-beta.7] - 2026-10-27

- Compatibility floor raised to `0.24.10-beta.7` with no channel behavior change.

## [relay-protocol 0.6.4-beta.5] - 2026-10-26

### Added

- `control.runs.cancelMember` with `RunsCancelMemberPayload` / `RunsCancelMemberResult` and a strict `{runId, memberTurnId}` validator, plus `RELAY_CAPABILITIES.runsCancelMemberV1` (#468).
- `RELAY_CAPABILITIES.botsDedicatedWorkspaceV1` and `botsDedicatedWorkspaceCleanupV1`; `control.bots.create` accepts an omitted `workspace` and `control.bots.remove` accepts `deleteDedicatedWorkspace` (#460, #475).
- `ConversationPromptPayload.media` with `validPromptAttachments` (at most 5 refs, 10 MiB each) and `ConversationMessageDto.attachments` carrying display metadata only, never a daemon `filePath` (#467).
- `MemberTurnSummaryDto.cancellationReason` and `followupSenderMemberTurnId`, so a scoped human stop and a leader's wake turn are read from the member row instead of the Run aggregate (#468, #469).
- `SessionModelGetPayload.refresh` re-probes the agent's exact launch for a verified-fresh model catalog (#464).
- `workspaceNameFallback`, `hasWorkspaceNameChars` and `stableHash8` give the CLI, the daemon and the dashboard one workspace-naming rule (#460).
- `BotRemovalPreviewDto.dedicatedWorkspace` and `LifecycleOperationDto.workspaceCleanup` report whether a Bot's dedicated workspace is still in use and what happened to it on removal (#475).

## [relay 0.14.12-beta.10] - 2026-10-26

### Added

- A Group's dispatch round renders as one aggregate row instead of one entry per handoff: it expands into a card with each Bot's state and reply, offers a per-member stop, a confirmed stop-all, and a leader stop pill; mobile opens the same content in a bottom sheet (#469).
- Direct and Group chats accept real attachment uploads, persisted as durable prompt references and replayed after a page reload; the group target picker explains unavailable members and requires confirmation for send-all (#467).
- One message chrome is shared by direct and Group transcripts, with the copy entry on the time row — hover/focus on desktop, always visible on touch — copying plain text for plain messages and expanded text for rich content (#467).
- Mobile back navigation routes the top bar's back button, the iOS left-edge swipe and the Android back button through one browser-history stack, one layer per pop (#463).
- Zero-topic Groups and topicless Bots get real empty states, and a Bot without a topic publishes to an automatically created Default topic (#457).
- The Bot removal dialog offers to delete a Bot's dedicated workspace folder, shown only against an instance that advertises `bots.dedicated-workspace-cleanup.v1` and hidden when the directory is still referenced (#475).
- Creating a Bot no longer requires picking a workspace: it defaults to a dedicated one under `~/.xacpx/bots/` (#460).
- A session whose saved model left the catalog shows the failed model id with a "fetch models and choose a replacement" action instead of the raw error, and states that the original message was not resent (#464).

### Fixed

- Tooltips stay attached to their anchor while any scroller moves, hide once the anchor leaves the viewport, and flip and clamp at the viewport edges instead of overflowing them (#458).
- The Group composer keeps one draft per group and topic, so switching Topic or Group no longer discards text (#459).
- The Bot editor shows a single model hint instead of three stacked ones, and an invalid name field keeps a danger focus ring instead of the accent ring (#472).
- A new Bot no longer shows the "applies to later runs" and instructions notes, the Chinese copy reads 自定义 ID, and a finished dispatch round is announced once to screen readers (#473).
- The Group transcript holds its reading position through row resizes and late `content-visibility` height corrections, removing the CI-only anchor drift (#474).
- The dispatch row's done and unknown counts use tokens the Tailwind config actually defines, so they are no longer unpainted (#469).

## [channel-relay 0.7.8-beta.6] - 2026-10-26

### Added

- `supportsBotDedicatedWorkspace`, `supportsBotDedicatedWorkspaceCleanup` and `supportsRunsCancelMember` advertise a capability only when the core answers yes *and* this connector's own validator accepts the payload, so the dashboard never offers an action the instance would drop (#460, #468, #475).

### Changed

- The control bridge forwards `deleteDedicatedWorkspace` on Bot removal, `media` on a conversation prompt, `sessionModelGet.refresh`, and the new `control.runs.cancelMember` RPC, which answers `unsupported-rpc` on a core without scoped member cancellation (#464, #467, #468, #475).

## [0.24.10-beta.6] - 2026-10-26

### Added

- New Bots default to a dedicated workspace under `~/.xacpx/bots/`, while an explicit workspace keeps its existing validation. Allocation, registration and the Bot save share one config transaction, and a failure rolls back only this attempt's registration and empty directory (#460).
- Removing a Bot can delete its dedicated workspace: one eligibility function serves both the preview and the removal, and it reports the directory as in use while Bots, sessions, worker bindings, Group Topic targets, scheduled tasks or worktree Runs still reference it (#475).
- Group member turns that dispatch assignments end their turn instead of waiting, sleeping or polling; the runtime wakes the member exactly once, in one followup turn, after every assignment dispatched from that turn settles. `group_read_result` refuses every page while the current turn still owns unsettled handoffs and names the pending assignments instead (#468).
- A single dispatched member turn can be cancelled without touching its siblings: the durable `human-cancelled` reason is recorded on that member only, re-checked before materialization, admission and the provider, and a pending wake for its leader is cancelled with it (#468).
- `control.conversation.prompt` and `control.upload` accept attachment refs, threaded from accept to execution and validated again on replay, while history exposes display metadata only (#467).
- `SessionService.isWorkspaceInUse` answers workspace occupancy for a caller holding the session state lock (#462).

### Fixed

- A native OMP session whose saved model left the catalog recovers instead of failing every resume: an exact `Could not restore model <id>` retries the ordinary set, then re-persists the model through OMP's own `switch_session` (same session id and file, no JSONL edit, no prompt sent) before the normal acpx sync. A busy queue owner refuses the repair rather than killing queued work, a partial sync reports retry-forward, and generic auth or catalog errors are never treated as a removed model (#464).
- Workspace names derived from Chinese or other non-ASCII names use a stable hash fallback across CLI, onboarding, chat commands and the dashboard, instead of degrading to `workspace` or failing to create; names with no letter or digit are rejected everywhere (#460).
- Workspace removal no longer races a concurrent session bind: in-daemon deletes re-check occupancy and remove under one C→S critical section, and a Bot's auto-workspace rollback keeps a registration and directory that someone just bound (#470). Trailing separators compare equal, pathless worker bindings with an explicit cwd still resolve after deregistration, and a cwd-less delegation to an unregistered workspace is refused before the binding is written (#471).
- `xacpx workspace rm` refuses while the daemon is running or its state is indeterminate, and with the daemon stopped while `state.json` still references the workspace; `xacpx doctor` reports sessions and cwd-less bindings that name a workspace missing from a hand-edited config (#471).
- The daemon's default startup timeout is 60s, so a normal Windows start or restart is no longer reported as `did not report ready state` while the daemon goes on to become ready. Crash detection is unchanged (#456).

### Docs

- The config and state locks are documented as C outer, S inner, with the reverse order forbidden, and workspace deletion must hold both across occupancy check, removal and publish (#461).

## [channel-feishu 0.8.7-beta.6] - 2026-10-26

### Changed

- Compatibility floor raised to `0.24.10-beta.6` with no channel behavior change.

## [channel-discord 0.8.7-beta.6] - 2026-10-26

### Changed

- Compatibility floor raised to `0.24.10-beta.6` with no channel behavior change.

## [relay-protocol 0.6.4-beta.4] - 2026-10-22

### Added

- `control.terminal.settings.get` / `control.terminal.settings.update` messages, `TerminalSettingsDto` and their strict validators, registered in `ControlRpcType` and `CONTROL_PAYLOAD_VALIDATORS` (#452).
- `control.runs.details.batch` / `control.runs.trace.get` messages for reading durable public run summaries and paged traces (#447).

## [relay 0.14.12-beta.9] - 2026-10-22

### Added

- Group conversations replace the Collaboration Run card with one Bot row and thinking bubble per MemberTurn. Each bubble opens anchored details for that member and attempt; public traces persist in Core SQLite and replay after refresh, Topic switch, reconnect and daemon restart (#447).
- Manage Instance gains an instance-scoped relay terminal switch that persists the setting and reports that a channel restart is required, and the Jev routing form collapses into a details section (#452).
- The group process detail opens as a modal bottom sheet below 1024px while the desktop keeps its anchored popover; both share the header, content and step timeline (#454).

### Fixed

- One run-status chip is shared by the session transcript bubble and the Bot pane run HUD. Waiting runs use a still dot instead of the never-rendered warning pill, and the composer no longer animates in from the upper left when the chat pane is revealed (#450).

## [channel-relay 0.7.8-beta.5] - 2026-10-22

### Added

- The control bridge dispatches the new terminal settings RPCs behind an availability guard, so an older daemon reports `unsupported` instead of failing the call (#452).

### Fixed

- Terminal registry writers now hold a kernel lock until close, preventing simultaneous stale-lock reclaim from admitting two writers. POSIX reuses core's flock/Bun helper and Windows uses a named-pipe guard; crashes release ownership without stale waits. Legacy `terminals.lock` directories require stopping old writers and removing the empty directory before restart. Added real cross-process contention and crash-recovery coverage on macOS and Windows (#455).

## [0.24.10-beta.5] - 2026-10-22

### Added

- New `acquireFileLock` plugin API export provides one lifetime OS lock primitive (stable-file flock on POSIX, named-pipe guard on Windows) shared by runtime ownership and the terminal registry (#455).
- The control service answers the terminal settings RPC by patching `channels[id=relay].options.terminal.enabled` through ConfigStore under the config mutation mutex; a missing relay dep answers `unsupported` (#452).
- Durable public run traces back the relay-web thinking bubbles, persisted in Core SQLite and exposed through bounded read-only detail and trace RPCs (#447).

### Fixed

- Hardened offline session ownership-fence recovery: strict `session inspect` / `session recover` arguments, validated config and runtime fence paths, generation and phase guards, and durable exclusive backups with separate JSON audit records. Windows containment recovery requires the canonical generation Job to be empty or absent and the supervisor to be provably gone; uncertain evidence fails closed. Recovery is Windows-only. Legacy orphan recovery requires explicit `--accept-legacy-orphan-risk` (#448).
- Windows runtime workers now inherit a generation-bound kill-on-close Job from a supervisor before worker code starts. The supervisor reports its birth and then waits for an explicit GO before it may create the Job, join it, or spawn the worker; the host persists that kernel-verified birth as the `owned` fence first, so a crash can never leave a Job that recovery cannot attribute. Worker replacement and hard deletion require proof that both processes exited and the Job is empty or absent. Fences without a persisted supervisor birth (claims, and `owned`/`discharged` records from a crash before that write) recover from the canonical generation Job's containment instead of dead-locking. Process identity probes distinguish an exited process retained by an open handle from a live process (#448).
- `session recover` prints its Windows-only refusal even when the CLI has no stderr callback (#448).
- Terminal registry writers hold a kernel lock until close: stable-file flock on POSIX and a named-pipe guard on Windows, with Bun using one lifetime-bound Node helper. Only real contention becomes `TerminalRegistryLockedError`; failed startup releases the claim and a closed writer cannot mutate a successor's registry (#455).

## [channel-feishu 0.8.7-beta.5] - 2026-10-22

### Changed

- Compatibility floor raised to `0.24.10-beta.5` with no channel behavior change.

## [channel-discord 0.8.7-beta.5] - 2026-10-22

### Changed

- Compatibility floor raised to `0.24.10-beta.5` with no channel behavior change.

## [relay-protocol 0.6.4-beta.3] - 2026-10-19

### Added

- Session readiness events can identify a successfully created or attached session by alias and transport identity, allowing Relay Web to refresh model and effort controls for that session incarnation (#445).

## [relay 0.14.12-beta.8] - 2026-10-19

### Changed

- The Bot editor reuses ready capability lists for the same instance, agent, workspace and Bot, shares concurrent reads, and still re-probes on an explicit request (#444).

### Fixed

- Dropdown search remains visible while filtering and stays at the top while scrolling, including when the query matches no rows (#443).
- Newly created sessions refresh their model and effort controls after the adapter is ready, without letting late results overwrite a different selection (#445).
- Sidebar mode labels stay on one line when Bot and group totals are present. Totals appear above their lists, and the sleeping-sessions filter sits in the instance header (#446).

## [channel-relay 0.7.8-beta.4] - 2026-10-19

### Changed

- Compatibility floor raised to `0.24.10-beta.4`; protocol and rmux bridge pins follow this release. No channel behavior change.

## [0.24.10-beta.4] - 2026-10-19

### Added

- Automatic Group collaboration chooses the next action and eligible member after each settled result, progressing through investigation, production, independent verification and revision. New deliverables require fresh verification before completion; uncertain decisions pause instead of claiming success (#439).

### Fixed

- Collaboration prompts use a bounded evidence frontier with paged access to durable public results. Repeated oversized or blank verification reports pause recovery after two attempts for unchanged work, while preserving full audit records (#441).
- Successful session create/attach emits readiness with the session identity so model and effort controls can refresh after adapter startup (#445).

## [channel-feishu 0.8.7-beta.4] - 2026-10-19

### Changed

- Compatibility floor raised to `0.24.10-beta.4` with no channel behavior change.

## [channel-discord 0.8.7-beta.4] - 2026-10-19

### Changed

- Compatibility floor raised to `0.24.10-beta.4` with no channel behavior change.

## [relay 0.14.12-beta.7] - 2026-10-17

### Fixed

- Relay Web: a tap inside a mobile dropdown closed the sheet before the row underneath received its click. The shared outside-press handlers recognise a dropdown panel by `data-dd-panel`, and only the desktop panel carried the marker — the `<lg` bottom sheet did not, so the sheet's own contents counted as an outside press. `MobileSheet` now takes an opt-in `ddPanel` prop that emits the marker, enabled for `DropdownPanel` and `ContextMenu`; backdrops and ordinary navigation sheets still dismiss on an outside press (#437).

## [relay 0.14.12-beta.6] - 2026-10-16

### Added

- Relay Web: one dropdown stack for the whole app (#434). `lib/use-dropdown.ts` owns outside-pointerdown and Esc closing (Esc refocuses the trigger), ↑↓/Home/End/Enter/Space navigation, one-open-at-a-time, and `aria-haspopup`/`aria-expanded`; `DropdownPanel.vue` renders the panel (`rounded-lg shadow-float`, no border, h-8 rows, a trailing ✓ on the selected row, danger rows, `text-xs` group labels, and search once a list exceeds seven entries); `SelectMenu.vue` is the form-field trigger. Below `lg` a panel renders in a `MobileSheet` with h-11 rows.
- Relay Web: `Tooltip.vue` (300 ms on hover and keyboard focus, 2 s on touch) carries the explanation for a cold-start session row's 12 px `Unplug` marker — that row is not running, and sending the next message starts it.

### Changed

- Relay Web: every native `<select>` is a `SelectMenu`, and the ad-hoc menus (model picker, composer, group composer, topic switcher and manager, context menu, files panel, agents manager, dialogs) go through the shared stack, so keyboard behavior is the same everywhere (#434).
- Relay Web: session list cleanup (#434). Cold-start rows drop their subtitle; the selected row trades its 3 px left bar for `bg-accent-soft` with an accent semibold name and `hover:bg-surface-2`; collapse is one `ChevronRight` rotated 90° over 150 ms everywhere; disabled Bots move below the enabled ones under a 「已禁用」 group-title row; the sleep filter moves into the tab-row filter menu as an instance-level checkbox; 「加载更多会话」 stays alone at the bottom.

### Fixed

- Relay Web: agent avatars are back (#433). #428's hidden `mobile-session-bar` mounted the first `AgentIcon` in the DOM, and the gradient ids inside an inlined SVG are document-global — so every `fill="url(#…)"` in the app resolved to that copy, which Chrome does not render inside a `display:none` subtree. Brand icons with gradients (codex, omp, gemini, copilot, qwen, openclaw) went blank in the message rows, the busy row, and the sidebar; `lib/svg-ids.ts` now suffixes every SVG-defined id per instance and rewrites its `url(#…)`/`href="#…"` references, scoped by Vue's `useId()`.
- Relay Web: each pane mounts one `TopicSwitcher` (chosen by `useIsMobile()`) instead of two with one hidden by CSS, and with no active topic both breakpoints show the `bot.topic.default` label — the mobile pill no longer falls back to the bot's role or agent (#436).

### Tests

- Relay Web: the `DesktopTab` error-i18n cases no longer race the noVNC socket that `open()` dialed for real under jsdom — a disconnect arriving 2–75 ms after the seeded error row was overwriting it, and the describe borrowed a leaked Pinia, so `-t` runs had none. Test-only; no product code changed (#435).

## [relay 0.14.12-beta.5] - 2026-10-16

### Changed

- Relay Web: `GroupPane` is down to a single top bar. The current topic is now a tappable subtitle under the group name — a `MobileSheet` below `lg`, an anchored popover at and above it — and the duplicate topic name in the second row and the meta row are gone.
- New `TopicSwitcher.vue` owns topic switching: search, the topic list, and a `+ new topic` entry, with rename / archive / restore / delete / clear collected behind a per-row `⋯` menu. Delete and clear preview external bindings and worktrees through `topics.preview` and refuse to commit while a binding is unconfirmed or a worktree is unsettled.
- The topic action state machine moved to `lib/use-topic-actions.ts` so `TopicManager` (Bot desktop second row) and `TopicSwitcher` share one implementation.

### Fixed

- Relay Web: the desktop group top bar is opaque `bg-surface`. A `backdrop-filter` ancestor becomes the containing block for `fixed`/`absolute` descendants, which trapped the topic popover, confirm dialog, and row menus inside the few-pixel-tall bar.

## [relay 0.14.12-beta.4] - 2026-10-15

### Fixed

- Relay Web: session and Bot titles render at `text-sm` on every breakpoint. The mobile-only `max-lg:text-base` bump on session rows and the `text-base` headers in the Direct Bot pane and dashboard are gone, so a title no longer changes size when the viewport crosses `lg` and stays consistent with the two-line row scale (§5.7).

## [0.24.10-beta.3] - 2026-10-15

### Fixed

- **Jev proxy hardening (follow-up to #416):** `NO_PROXY`/`no_proxy` now uses standard semantics — exact host or dot-suffix match on label boundaries (leading `.`/`*.` allowed, never a raw string suffix), `*` alone, optional `:port` against the effective port, IPv4/IPv6 literals (bracketed or bare, with ports) matched exactly, and IP CIDRs — and it is honored for an explicit Jev proxy too, not just the `HTTPS_PROXY` fallback. Proxy `user:pass@` credentials and the API key are redacted to `***` in every Jev failure message (network errors, proxy CONNECT refusals, `http-error` excerpts, `control.jev.test` results, router fallback reasons and stderr). Saving the masked `keyMasked` preview back no longer overwrites the stored Jev key; any other masked-looking key is rejected.
- **Jev credential redaction (follow-up to #421):** a proxy password containing an unencoded `@` (`http://user:p@ss@proxy`) is now redacted whole instead of leaking the part after the first `@`, without merging separate URLs in one message; the `Basic` proxy credential base64(user:pass) (raw and percent-decoded, for the explicit proxy and the `HTTPS_PROXY`/`https_proxy` fallback) and any `Authorization`/`Proxy-Authorization` header value (`Basic`/`Bearer`/`Token`/`Negotiate`/`NTLM`) echoed in a Jev failure are redacted to `***`.

### Changed

- Managed adapter pins refreshed (ACP initialize probe passes on both, still ACP protocol v1): Codex `2.1.1` → `2.2.2`, Claude `0.86.0` → `0.90.0`. Codex picks up `@openai/codex` 0.160.1, pre-session hook trust, the AIR `sessionIndex` extension, live `/mcp` status, and resuming an empty session after an app-server restart. Claude picks up `@agentclientprotocol/sdk` 1.8.0 and an updated Claude SDK, the AIR `sessionIndex` extension, subagents-RFD session reporting, and cancel/fork fixes (cancelled turns close their open tool calls and drop abandoned streamed output; forked sessions are promptable at once). No upstream breaking changes in either range. Recorded managed-adapter commands refresh to the new defaults automatically; crash-recovery reaping covers the previous-pin identities. The derived Codex acpxAgent alias hash moves `af1d3f1b4eee` → `3cf7475b4e53`.

## [relay 0.14.12-beta.3] - 2026-10-15

### Added

- Relay Web redesign, landed in reviewed batches: Sky palette plus shared colour/radius/font-size/border/shadow tokens with AA-contrast button text; a mechanical `rounded-*` and type-scale codemod so the token set is the only place sizes live; bot avatars recentred and fitted to their agent marks; and a mobile layout pass.
- Relay Web: conversation rows use a two-line layout and the dashboard gained a dedicated desktop empty state (§5.7, §5.11 of the redesign).
- Desktop (macOS ARD): smooth-first request handling, forwarding backpressure with lower latency, and optional performance statistics on the tunnel path.

### Fixed

- Relay Web: login, settings, badge and danger surfaces follow the new type scale and token set.

## [channel-relay 0.7.8-beta.3] - 2026-10-15

### Added

- Desktop ARD tunnel forwarding: flow-controlled forwarding with a new configurable backpressure bound, plus smooth-mode diagnostics on the connector side; `minXacpxVersion` raised to `0.24.10-beta.3`.

## [channel-feishu 0.8.7-beta.3] - 2026-10-15

### Changed

- Compatibility floor raised to `0.24.10-beta.3` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-discord 0.8.7-beta.3] - 2026-10-15

### Changed

- Compatibility floor raised to `0.24.10-beta.3` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [0.24.10-beta.2] - 2026-10-15

### Added

- **Custom animated Bot avatars:** appearance tab with presets, shape/color/expression choices, live previews and motion control; shared SVG rendering across sidebar, Direct, Group, member selection and handoffs. Animation follows scoped live tasks, respects reduced motion/visibility, and never replays restored completion. Structured avatar contracts preserve legacy text and accepted snapshots; exact kernel-attested elicitation IDs enable truthful waiting states. Includes bloub MIT attribution. Upgrade the Relay stack together.
- **Jev-backed automatic collaboration:** the bundled router now asks TypeSafe Jev (`jev-1.13.0`, `POST https://api.typesafe.ai/v1/systemone`) one choice question (state = the request plus bounded recent context, criteria = each enabled member's role/name) and dispatches to exactly ONE member. Confidence below `JEV_MIN_CONFIDENCE` (0.6), an unknown pick, or any Jev error falls back to the Group lead (else the first enabled member). The decision carries a `routingReason` that the Run card renders ("已分派给 X" plus reason/confidence). Jev settings (endpoint, API key, optional proxy; an empty proxy falls back to the daemon's `HTTPS_PROXY`/`https_proxy`) live per instance in `~/.xacpx/jev.json` (mode 0600, never in config.json, never logged) behind new instance-scoped RPCs `control.jev.get|update|test`; the key is only ever returned masked. The instance dialog gains the settings and a connection test (HTTP 451 -> region blocked, configure a proxy; 401/403 -> bad key). Automatic collaboration is `ready` only with a Jev key (new availability code `jev-not-configured`), and the Group composer hides 自动协作 entirely unless the router is ready AND a key is configured. The lead mode stays the default. The deterministic fan-out stays in code but is no longer reachable from the UI.

### Fixed

- **Legacy Bot emoji avatars stay intact:** text avatars display up to two complete Unicode grapheme clusters, preserving joined emoji and skin-tone modifiers without changing stored values.

## [relay-protocol 0.6.4-beta.2] - 2026-10-15

### Added

- Structured Bot avatar contracts (presets, shape/colour/expression, motion) shared by every consumer, with legacy text avatars still accepted.
- Jev settings wire (`control.jev.get|update|test`) and the run-level routing-reason field the Run card renders.

## [relay 0.14.12-beta.2] - 2026-10-15

### Added

- Relay Web: custom animated Bot avatars — appearance tab in the Bot editor with live previews and motion control, and the shared SVG renderer wired into the sidebar, Direct, Group, member selection and handoff rows. Animation follows scoped live tasks, respects reduced motion and visibility, and never replays a restored completion.
- Relay Web: Jev settings panel in the instance dialog with a connection test, and the dispatch-reason card on the Run.
- Relay Web: 自动协作 is offered in the Group composer only while the router reports `ready` **and** a Jev key is configured.

### Fixed

- Relay Web: the working quip bubble anchors to the live turn instead of lagging behind it.
- Relay Web: jump-to-latest is anchored outside the scroller; mention completions answer without awaiting command discovery, and command discovery is polled only in slash mode.
- Relay Web: group auto-collaboration now shows the concrete reason it is unavailable instead of a generic refusal.
- Relay Web: the group Run card stays readable on narrow viewports.

## [channel-relay 0.7.8-beta.2] - 2026-10-15

### Added

- Bridge support for the Jev settings RPCs and the structured avatar/routing-reason conversation payloads; `minXacpxVersion` raised to `0.24.10-beta.2`.

## [channel-feishu 0.8.7-beta.2] - 2026-10-15

### Changed

- Compatibility floor raised to `0.24.10-beta.2` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-discord 0.8.7-beta.2] - 2026-10-15

### Changed

- Compatibility floor raised to `0.24.10-beta.2` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [0.24.10-beta.1] - 2026-10-14

### Added

- **Configless automatic collaboration switch in the instance dialog (PR #402 follow-up):** the per-instance control on the session tab is now the only control surface for group automatic collaboration, and it needs no operator-supplied router. Turning the switch on with no `command` configured writes this repository's own bundled router (`dist/conversations/default-router-main.js`) and probes it, so a fresh install enables the feature on its own — the same `--capabilities` proof and the same `production-router.ts` bounds as any operator-supplied router, never a second routing path. The bundled router is deterministic: it fans the Run's request out to every enabled member once, in parallel, then completes, and never synthesizes. The dialog drops the command and auth-environment fields entirely and never shows a config path: a status short of `ready` reads as one fixed sentence. `.get` and `.set` keep their exact wire shapes, so released dashboards and the Group composer are unaffected; an older daemon answers `unknown-type` and the dialog falls back to `.get` with a read-only panel and an upgrade notice.

### Changed

- `acpx` pinned exactly `0.16.0 -> 0.19.5` (no caret); `package-lock.json` regenerated so `npm ci` stays in sync. CLI and Bridge lanes absorb the 0.19.x queue-owner shutdown race: owner-IPC control commands (`cancel`, `sessions close`, `set-mode`, `set`) retry only a failed attempt whose output matches the retryable `QUEUE_OWNER_CLOSED` window, on a bounded 250 ms..4 s backoff, and still surface a failure that outlives it. Session history and the session agent command are now discovered by canonical record scan (acpx 0.19 ignores the legacy `sessions/index.json`), with shape, filename-identity, and I/O bounds plus diagnostics. Queue-owner termination now requires birth-identity proof of the lease (posix-lstart or linux-proc) before any kill or lock unlink; unprovable leases (0.16-era, retiring, or a reused pid) are left to their idle TTL instead of being killed on a bare pid, and Windows stays fail-closed. Enforced read-only is re-attested to the 0.19.5 executor by the vendored native-SDK compat run (real pinned Claude SDK through the production guard, rejecting Write/Bash/MCP); other or unknown executor versions still fail closed. A persistent session reused after a failed turn now requires `session/resume` support from the agent: acpx 0.16 silently re-created it, 0.19 fails closed with `SESSION_RESUME_REQUIRED` instead of replaying the turn.

### Known gaps

- The permission resolver differential oracle remains pinned to the frozen acpx 0.16.0 fixture (`tests/fixtures/acpx-0.16.0-live-checkpoint.js`); a 0.19.x re-diff is separate work.

### Fixed

- **Adapter model lists survive a daemon restart, and an explicit fetch always re-probes:** a verified list is persisted in the regenerable `capability_lists` section of `state.json`, keyed by agent + workspace cwd + launch identity (adapter pin / `command` / `argv`) + auth material, so reopening a Bot editor no longer shows "no saved model list for this agent, workspace, and adapter" after a restart. `probe: true` no longer short-circuits on the saved list or a sibling session — clicking "Fetch model list" runs a real adapter probe. When that refresh fails, the saved list is still returned with an optional `reason` on the ready state marking it as not freshly verified, and Relay Web shows it plus a retry instead of an empty picker. A malformed cache entry is dropped on load, never blocking startup.

## [relay-protocol 0.6.4-beta.1] - 2026-10-14

### Added

- Ready capability state carries an optional `reason` (code + message) when the model list is a preserved cache whose live re-verification failed, and `CapabilityDraft` accepts it; the parser reads it back so a stale-but-usable list is distinguishable from a fresh one.

## [relay 0.14.12-beta.1] - 2026-10-14

### Added

- Relay Web: the three conversation panes (Direct Bot, Group, Topic) share one row and composer implementation (`ConversationMessageList` / `ConversationComposer`), so tool cards, reasoning rows, transcript scrolling, and the send/cancel control behave identically everywhere; the composer migration keeps the keystroke-reset behaviour.
- Relay Web: group agent-to-agent communication is readable and navigable in the transcript — a dedicated handoff entry with its own history view, jump-to-result that transfers keyboard focus instead of losing it, and per-instance toggle plumbing for the configless automatic-collaboration switch.
- Relay Web: the automatic-collaboration switch moved into the instance dialog and no longer needs an operator-supplied router command; a status short of `ready` reads as one fixed sentence instead of a config path.

## [channel-relay 0.7.8-beta.1] - 2026-10-14

### Changed

- Compatibility floor raised to `0.24.10-beta.1` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-feishu 0.8.7-beta.1] - 2026-10-14

### Changed

- Compatibility floor raised to `0.24.10-beta.1` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-discord 0.8.7-beta.1] - 2026-10-14

### Changed

- Compatibility floor raised to `0.24.10-beta.1` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [0.24.10-beta.0] - 2026-10-13

### Added

- **Automatic collaboration configuration in the instance dialog (PR #405):** new `control.conversations.router.update` RPC patches `conversations.router` (`enabled`, `command`, `authEnv`) via `ConfigStore` and returns the four-status availability plus the persisted section; empty patch acts as a pure read without probing or fan-out; `.get` and `.set` retain their wire shapes.

## [relay-protocol 0.6.4-beta.0] - 2026-10-13

### Added

- `control.conversations.router.update` wire message, limits, payload validators, and `RouterConfigState` types (PR #405).

## [relay 0.14.12-beta.0] - 2026-10-13

### Added

- Relay Web: move Group automatic collaboration configuration from Settings into `ManageInstanceDialog` (`enabled`, `command`, `authEnv` editing with fallback to `.get` on older daemons, PR #405).

## [channel-relay 0.7.8-beta.0] - 2026-10-13

### Added

- Bridge `control.conversations.router.update` RPC (PR #405); `minXacpxVersion` raised to `0.24.10-beta.0`.

## [channel-feishu 0.8.7-beta.0] - 2026-10-13

### Changed

- Compatibility floor raised to `0.24.10-beta.0` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-discord 0.8.7-beta.0] - 2026-10-13

### Changed

- Compatibility floor raised to `0.24.10-beta.0` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [0.24.9-beta.0] - 2026-10-12

### Added

- Direct Bot completions and scoped peer messaging (#399, PR #400): durable Direct run completions, peer messaging, and conversation state alignment.
- Cross-run concurrency (PR #383): execute independent Runs concurrently across Topics while preserving drain outcome registry bounds.
- macOS ARD desktop Phase B (PR #390): macOS Apple Remote Desktop credential and tunnel support on the prepare path; terminate ARD before browser on teardown.
- Group automatic collaboration settings toggle (PR #402): per-instance toggle backed by `control.conversations.router.set` RPC, live runtime hot-apply, and `conversation-router-changed` control event.
- Reusable full-stack verification harness (`scripts/verify-stack.mjs`, PR #403): isolated daemon + relay hub + dashboard under temp state directory.

### Fixed

- Adapter verifier: keep stdin EPIPE from preempting registry E404 guidance during adapter diagnosis (PR #404).
- Conversations: attribute cross-cohort failures to earliest launch, canonicalize worktree identity branch, close round-5 gaps in failure propagation and identity.

## [relay-protocol 0.6.3-beta.0] - 2026-10-12

### Added

- Direct Bot completion wire DTOs and messages (#399).
- macOS ARD desktop credentials and closed parsers (PR #390).

## [relay 0.14.11-beta.0] - 2026-10-12

### Added

- Relay Web: switch group automatic collaboration from settings (PR #402).
- Relay: macOS ARD tunnels on existing prepare path (PR #390).

### Fixed

- Relay Web: fit Bot and Group dialogs to the mobile viewport (PR #398).
- Relay Web: restore symmetric trace toggle corners and deduplicate summary; preserve distinct-file count in trace summary with global focus ring (PR #401).

## [channel-relay 0.7.7-beta.0] - 2026-10-12

### Added

- macOS ARD desktop support: terminate Apple Remote Desktop before the browser (PR #390); `minXacpxVersion` raised to `0.24.9-beta.0`.

## [channel-feishu 0.8.6-beta.0] - 2026-10-12

### Changed

- Compatibility floor raised to `0.24.9-beta.0` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-discord 0.8.6-beta.0] - 2026-10-12

### Changed

- Compatibility floor raised to `0.24.9-beta.0` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [0.24.8-beta.0] - 2026-10-10

### Added

- Bot-controlled removal (PR #392): Bot removal modeled as a durable phase machine behind a removal barrier — `bot removal RPCs`, Bot dialog confirmation, closed-store reads skipped at the barrier.
- Agent capability discovery (PR #393) and automatic collaboration gating (PR #395): agent models reported as capability state, model picker sourced from it; automatic routing gated on a capability probe and selected in Relay Web only when the router is ready (`xacpx doctor` covers the router check).
- Adapter slash commands by topic (PR #394): per-topic advertised slash commands restored through the dispatcher with conversation snapshots emitted by relay-protocol; Relay Web completes slash and member mentions in conversation with member-slash refresh coverage.
- Shared topic lifecycle (PR #391): topics managed from a searchable list with workspaces loaded on dialog open, dropped topics kept out of late events, Group create/edit/delete via `GroupDialog` with create-update-delete store actions.
- Disabled-bot filtering (PR #389) and group create/manage (PR #388): disabled Bots hidden behind a Disabled list with re-enable, disabled Group members and disabled Lead explained; Bot dialog instruction backfill (PR #387).

### Fixed

- Bot reply streaming preserved verbatim with final-only fallback; missing suffix recovered from complete Bridge replies; final-only replies and Group execution covered.
- Relay Web `BotDialog` no longer auto-retries hydrate after parallel start.

## [relay-protocol 0.6.2-beta.0] - 2026-10-10

### Added

- Conversation slash-command snapshots, topic-lifecycle RPC DTOs, bot-removal RPC types, agent-model capability state fields.

## [relay 0.14.10-beta.0] - 2026-10-10

### Added

- Relay Web: Group create/edit/delete dialog with store actions, searchable topic management with workspace loading, model picker from capability state, slash + member-mention completion, automatic-collaboration selector gated on router readiness, bot-removal confirmation dialog, disabled-Bot list with re-enable.

### Fixed

- `BotDialog` hydrate no longer auto-retries after a parallel start; dropped topics kept out of late events.

## [channel-relay 0.7.6-beta.0] - 2026-10-10

### Added

- Capability-probe and slash-command bridge coverage; `minXacpxVersion` raised to `0.24.8-beta.0`.

## [channel-feishu 0.8.5-beta.0] - 2026-10-10

### Changed

- Compatibility floor raised to `0.24.8-beta.0` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [channel-discord 0.8.5-beta.0] - 2026-10-10

### Changed

- Compatibility floor raised to `0.24.8-beta.0` with no behavior change (peer + `minXacpxVersion` only, released so the published floor tracks core).

## [Unreleased]

### Added

- Managed member worktrees with explicit integration (Phase 10C, PR #382): per-member Git worktrees owned by the Conversation runtime with filesystem capability policies (PR #378), per-topic member execution concurrency limits (PR #377), and an explicit integrate phase. Worktree lifecycle (create/spawn/preflight/integrate/remove) is surfaced in Relay Web with first-load and cross-operation error visibility.
- External channel chats bound to durable Runs (PR #376): admitted Feishu / Discord / Yuanbao / WeChat chats bind to durable Conversation Runs with checkpointed ingress, durable routing, Stop-target persistence, and preemption. Router questions return to the bound channel; rejected ingress and archived-topic rejections persist.
- Group conversations: stateless automatic `ConversationRouter` with per-assignment execution and waiting questions (PR #371, PR8), public Group handoff with bounded recovery (PR #374, PR9), and Group foundations — durable Group/Topic/Run types, CRUD, member bindings, topic lifecycle/teardown, Control + wire protocol + bridge (PR #359, PR6; PR #365, PR7).
- ACP Elicitation end-to-end (M1–M5): core normalized field model + terminal decision (PR #355), Discord + Feishu form renderers (PR #360, #372), unified interaction transport for permission + elicitation, hub-stamped responder identity with bounded window, Direct Bot turn routing, and Relay Web turn-banner forms with snapshot reconciliation (PR #369).
- Relay Web Direct Bot conversations and instance desktop over RFB/VNC: Bot CRUD without hidden runtime aliases, `seq`-cursor history, `requestId`-idempotent prompts, exact Run cancel; desktop binary stream registry, ticket-bound opens, noVNC client, and setup/diagnosis docs.

### Fixed

- Direct Bot and Group turns now reach the agent: prompt entry goes through the Conversation path instead of stalling before dispatch (#373).
- Relay fail-fast on missing credentials before any network I/O (PR #375); connector subscription installs before the first snapshot so reconnect/refresh cannot miss state.
- Elicitation truthfulness: reconnect is request-authoritative, answer kinds are fenced, expiry is not reported as cancellation; uncorrelated forms are scoped per broker route with agent identity; empty answers validated, over-blocking formats relaxed.
- Conversation durability: execution cancellation persists across batch settlement with settled-before-admission and budget preservation; shutdown drains before handoff revocation; late proof lands mid-cancel-fan-out without losing sibling evidence.
- Windows: 8.3 short-name canonicalization in owned worktree paths; tree-kill no longer condemns shim-launched children (#362); accumulated unresolved identities block verified EOF discharge (#366).
- Managed adapter pins refreshed: Codex `2.1.1`, Claude `0.86.0` (PR #379).

## [relay-protocol 0.6.1-beta.0] - 2026-10-09

### Added

- Conversation worktree + integration DTOs, member concurrency-limit fields, external channel binding payloads, Group target / `groups.list` / accept-dispatch contracts, and interaction-snapshot reconciliation DTOs.

### Fixed

- Wire field limits aligned with core normalization limits; `field.pattern` carried on the wire with `format` left open.

## [relay 0.14.9-beta.0] - 2026-10-09

### Added

- Worktree panel operations (spawn/preflight/integrate/remove) with persistent error surfacing; Group UX with Run card; interaction forms reconciled from the authoritative subscribe snapshot.

### Fixed

- Stale poll replies no longer overwrite worktree state; transport failures no longer wedge the interaction form; pane fence no longer swallows authoritative facts; instance subscription installs before any snapshot is sent.

## [channel-relay 0.7.5-beta.0] - 2026-10-09

### Added

- Worktree and concurrency-limit bridge calls; external conversation binding passthrough; `minXacpxVersion` raised to `0.24.7-beta.0` (statically imports `isDirectConversationChatKey` / `parseDirectConversationChatKey` runtime exports).

### Fixed

- Fail fast on missing credentials before any network I/O; abort the in-flight desktop dial, not just block the publish; fatal teardown uses a defined `ChannelStopReason`.

## [channel-feishu 0.8.4-beta.0] - 2026-10-09

### Added

- ACP elicitation form renderers (M2/M4) with Feishu card renderability gate.

### Fixed

- Durable channel ingress hardening: binding-revision fences, Stop-target persistence, preemption, quoted-media fencing, deep-quote rendering without recursive admission; URL-verification docs corrected.

## [channel-discord 0.8.3-beta.0] - 2026-10-09

### Added

- ACP elicitation form renderers (M2/M4) with Discord renderability gate.

### Fixed

- Durable channel ingress hardening: Stop-target persistence, preemption, quoted-media fencing, bound ingress routed before Session lifecycle.

## [channel-yuanbao 0.6.2-beta.0] - 2026-10-09

### Fixed

- Durable channel ingress hardening: binding-revision fences, bound ingress routed before Session lifecycle; conversation executor wired for bound turns.

## [Unreleased]


### Changed

- Managed adapter pins refreshed (ACP initialize probe passes on both): Codex `1.12.0` → `2.1.1`, Claude `0.78.0` → `0.86.0`. Recorded managed-adapter commands refresh to the new defaults automatically; crash-recovery reaping covers the previous-pin identities.

### Added

- Relay Web Direct Bot conversations: complete direct Bot user interface in Relay Web (`packages/relay-web`). Provides separate `stores/direct-bots.ts` keyed by stable product identities (`instanceId × botId × conversationId × topicId × runId × memberTurnId × requestId`); sidebar `Sessions | Bots` mode toggle; Bot CRUD (`BotDialog.vue`) without exposing hidden runtime aliases; Topic listing, creation, and isolation; conversation history with `seq`-cursor pagination and prepend position anchoring; prompt submission with client `requestId` idempotency; streaming trace, reasoning, and tool card rendering via existing `TurnParts.vue`; exact Run cancellation via `control.runs.cancel({ runId })`; WebSocket reconnect recovery and state-snapshot synchronization; isolation of ordinary session state (`useChatStore`) from hidden Bot session events and meters; and full English and Simplified Chinese i18n parity.
- Control / Relay Bot and Conversation public API: production daemon wiring of ConversationStore / Dispatcher / RunService / BotRuntimeManager, product DTOs, Control RPCs, additive Relay protocol 0.6.0 events and request types. Public callers use Bot / Conversation / Topic / Run IDs and Topic `seq`; hidden Bot runtime sessions are omitted from ordinary Sessions lists by `LogicalSession.owner` metadata. Production composition injects the daemon `stateMutex` into Bot/Conversation AppState writers. Ordinary Session APIs fail `hidden_session` for product-owned LogicalSessions. Native-session list/attach refuse product-owned agent-native rollouts (`assertNativeSessionAddressable` before `resumeAgentSession`; ownership is cwd + physical selector after ACP output-guard unwrap, not `driver` / overlay alias / workspace labels; list filtering is presentation only; a managed overlay without argv is an unproven selector that keeps its known cwd, so fail-closed is scoped to that cwd rather than every native attach). Synthetic Direct Conversation/Topic timestamps come from durable Bot metadata; default Topic presenter overlays both `createdAt` and `updatedAt`. Idempotent `requestId` retries do not re-emit acceptance product events. Relay StateMirror keeps Conversation correlation on finish-without-start recovery. Conversation durable recovery starts only after the daemon consumer lock (`activateAfterConsumerLock`); `buildApp` is passive composition. The first recovery `kick()` is the activation success gate: a failed drain leaves the consumer unavailable (`conversations_unavailable`) instead of activated+accepting. Relay StateMirror and Hub keep Conversation turns by correlation, but ordinary `usage` / `commands` snapshots require an ordinary live session alias and ignore Conversation-correlated meters. Bot CRUD is durability-gated `saveNow` COW before live AppState publish, so SQLite accept cannot snapshot a Bot that exists only in a pending debounce. Human Conversation permission authority requires server-derived `humanIngress` plus the live authority epoch; public `promptConversation` cannot mint it. Relay Hub overwrites `humanIngress` on `control.conversation.prompt` without adding that RPC to `CHAT_SCOPED_TYPES`. Permission broker uses a separate `permissionChatKey`, not the product `bot:<conversation>:<topic>` isolation key.

### Fixed

- Cross-Run concurrency review fixes, rounds 1-7 (Phase 10C): a cross-Run physical-resource conflict is a **transient** scheduling condition, so the claim is parked (durably `claimed` under the owner's lease, provenance untouched, re-run by the recheck when the incumbent's reservation is released) instead of being terminalised; a shared directory therefore stays usable under concurrency. An **unconfirmed** cancel does not release reservations — `cancelRun` awaits every `runner.cancel()`, but a rejection means the Provider turn's real state is unknown, so the reservation stays held and the error is rethrown rather than handing the writer slot to another Run while this one may still be writing. A held writer-slot handoff is waited on with a **wake-aware** cohort wait: a handoff holds a Provider turn open for its whole duration, so a plain settle parked the drain and another Topic's kick went unobserved until the sibling settled; returning on a wake re-enters the claim loop and re-scans while the guards stay in `inFlightExecutions`, so the next settle still awaits them and a rejecting guard still rejects activation. The handoff's guards are **spliced** out of the drain's cohort array before that wait, never copied: a copy left them in `cohort`, so the next pass's plain settle blocked on the still-running sibling with no wake — the interleaving being A2 handed into the Provider, a second Run of the SAME Topic waking the drain but unclaimable under the durable one-active-Run-per-Topic fence, that pass ending with an empty `cohortRunIds` and falling through to the plain settle, and a Topic accepted only afterwards unable to interrupt the wait. The drain also stays alive while it still owns a Provider turn: the wake generation alone is not a sufficient exit condition, because a handoff's wake-aware wait consumes a wake and returns while the sibling is still running, which resolved `kick()` early and cost a handoff chain its final turn (a chain where each turn wakes the next lost the last turn to a later kick, so `await kick()` observed fewer turns than the chain produced). A pass that claims and launches nothing but still owns in-flight work parks on one settle or a wake before starting another pass. Physical identity canonicalization folds Windows paths with the SAME helper the worktree manager verifies worktrees with (`normalizeWindowsWorktreePath`), not a second weaker `normalize().toLowerCase()` rule — `\\?\C:\repo`, `c:/repo` and `C:\repo\` are one key, 8.3 short-name components resolve through their nearest existing ancestor, and two genuinely different directories never collapse. Physical identity is keyed on the canonical `cwd` alone, not on the worktree id: the directory is the resource, not the handle, so a managed worktree and a shared workspace configured at the SAME path collide and serialize instead of letting two mutating Provider turns write it concurrently (the id is not needed for distinctness — two owned worktrees have two distinct verified cwds). Crucially, BOTH branches fold through that one rule: the worktree branch used to return the raw verified path, so on Windows the same directory could surface as `C:\Users\...` via one handle and `c:\users\...` via another and key apart again. A handoff failure that lands AFTER the wake-aware wait returned no longer escapes: the drain keeps every launched guard's outcome cell for its whole lifetime (`DrainOutcomeRegistry`) rather than only in the consumable `cohort` queue, and re-checks it after the wake race, after every cohort settle, and once more before the drain returns. Splicing the handoff out of `cohort` is what made this necessary — the queue can no longer answer "did anything this drain launched fail?" — and without the re-check a post-start infrastructure failure (a persist or write-back error, which `execute()`'s own catch does not digest) turned into a successful `kick()`. The registry stays bounded: a settled success is removed the moment it settles (nothing consults a fulfilled cell again — waiting uses the guard promises, failure detection looks only for `rejected`), so a single long Provider turn keeping a drain alive while other Topics complete arbitrarily many short tasks no longer grows memory with cumulative launches or makes every failure scan pay for all of that history. It is also the ONLY source of failure attribution: the pass's cohort slice is a consumption queue (a handoff launched earlier is already spliced out of it), so consulting the slice first reported a LATER launch's failure whenever two cohorts both failed. `awaitCohortInFlight` now settles its guards and consults the registry directly, so launch order decides which failure is reported — never the order the guards happened to settle in. The Topic fairness rotator is wired into claim selection (`peekClaimableTopicIds` + `claimNextDispatch(topicId)` share one claim-eligibility predicate, so the peek can never advertise a Topic the claim refuses), candidates are bounded by distinct Topics rather than dispatch rows, and the candidate bound sits far above the global ceiling (512 vs 64) so a ready Topic can never sit permanently outside the rotator's candidate set; each Topic still runs its own requests in durable `seq` order.
- Runtime worker EOF discharge (#363): `"verified"` is a per-ATTEMPT statement, not a property of the accumulated evidence. `mergeEvidence` OR-s the two attempts' flags, so a later snapshot that saw nothing could retire a descendant an earlier attempt had captured — the descendants worker kills root-first, so the `ParentProcessId` edge that discovered a late process stops existing and Windows gives no guarantee it is ever re-observed. That descendant was dropped before publication ran, leaving `"spooled"` unreachable and no residual written while the worker claimed a clean tree. Discharge now reads the attempt's own flag AND the merged set of unresolved identities (non-safe outcomes plus leftovers), and `mergeEvidence`'s `verified` field is documented a…

## [0.24.6-beta.0] - 2026-09-17

### Added

- Direct conversation persistence (#346): `Direct` runs persist via SQLite outbox store with `Topic` isolation, crash recovery, and store idempotency/seq coverage.
- acpx Runtime plan panel routing (#339): runtime `plan` entries render in the plan panel; wholly-unusable plan lists are treated as absence (not a clear); npm-pack release boundary harness with new `test:release-boundary` script.
- `acpx` pinned `0.15.1` → `0.16.0` (exact pin kept; local `patches/acpx@0.15.1.patch` removed — plan entries now arrive natively). Managed adapter pins refreshed (ACP initialize probe passes on both): Codex `1.10.0` → `1.12.0`, Claude `0.75.1` → `0.78.0`. Permission differential oracle rebased to the 0.16.0 bundle; recorded managed-adapter commands refresh to the new defaults automatically; crash-recovery reaping covers the previous-pin identities.

### Fixed

- Direct conversation lifecycle (#346): claim, snapshot, ownership, seq, cancel, and teardown holes closed; Bot delete bound to durable work; identity/accept/TurnQueue kept on one path; prompt admission on the first microtask; `promptImmediate` cancelled before TurnQueue admission; recovery without human authority with bound cancel; physical teardown and dispatcher liveness; same-Topic wakes with strict physical release; release boundary driven through packed bridge with owned lifecycle (timers/RPC sealed).

## [relay 0.14.8-beta.0] - 2026-09-17

### Fixed

- relay-web: dedup tool-card title echo in the detail drawer — drawer keeps only complementary info (diff body, output/preview, exit code, line range, search line count); headers truncate when collapsed and wrap on expand (#349).

## [channel-relay 0.7.4-beta.0] - 2026-09-17

### Fixed

- `tool-presentation`: omit header-only details (read/execute/search/diff with no body render as non-interactive title-only rows); title resolver drops only the key that actually won the title, so conflicting `url` vs `uri` aliases stay visible (#349).

## [0.24.5] - 2026-09-15

### Added

- Channel-based interactive permission requests with exact-turn routing: upstream acpx `onPermissionRequest` flows through Runtime worker, bridge, and daemon into the originating channel turn and back. Core `PermissionInteractionBroker` (`src/permissions/`) issues an opaque `interactionId` per human turn with initiator-only approval, broker-side responder re-verification, first-terminal-wins, and a 120s business deadline; all permission watchdogs sit at 125s as transport guards. `ChatRequestMetadata.origin` (`human`/`scheduled`) is set by Control producers and all built-in chat channels — absent origin fails closed (non-interactive). Discord ships button UI first; Relay Web / Feishu follow later.
- Bots foundations (#344, #345): `Bot` / `Conversation` durable state (`src/domain/ids.ts`, `src/state/`, `ConversationStore`, `LogicalSession.owner`), `BotService` CRUD with agent/workspace checks, server-owned profile prompt composition, and direct runtime binding (`BotRuntimeManager.getOrCreateDirectSession`, deterministic default topic, per-Bot lifecycle gate).
- Managed adapter pins refreshed: Codex `1.1.9` → `1.10.0`, Claude `0.64.2` → `0.75.1` (ACP initialize probe passes on both; PR #336).
- New `transport.acpxMaxIncomingMessageBytes` / `transport.acpxTerminalMaxOutputBytes` advanced options (PR #334); new `mcode` (MiniMax Code) agent template (PR #334).
- acpx Runtime Engine (PR #312): worker-backed `RuntimeEngine` behind `EngineRouter` with durable queue, live permission, MCP launch identity, worker fence state machine; activation E/F/G + auto switch; `acpx` pinned `0.13.1` → `0.15.1` with compatibility rebaseline and 0.15 embedding contracts.
- Runtime transcript normalization (#331): per-turn tool-call snapshot normalization and text ordered-transcript parity; `ChannelType`/`ToolUseKind` gain `delete`/`move`/`fetch` kinds.

### Changed

- Queue overflow is now a relay-web toast and silent on every other channel (PR #334 follow-up).
- `acpx` pinned `0.13.1` → `0.15.1` (exact pin kept) with permission kind inference following the 0.15 needle table; legacy session records still load.

### Fixed

- Queue-owner reaping covers previous-pin identities (PR #336); worker binding rebuilds preserve the launch snapshot; worker launch snapshot is a first-class ownership identity; worker binding cwd load-time validation restored.
- Runtime: stable MCP identity as transport-boundary invariant (PR #335); `TOOL_STEP_KINDS` validator allows `delete`/`move`/`fetch`.
- Restore CLI summary semantics and base `rawOutput` fallback to legacy summarizer.

## [relay 0.14.8] - 2026-09-16

### Changed

- Depend on `@ganglion/xacpx-relay-protocol` `^0.6.0` so Hub `validControlEvent` accepts additive Bot / Conversation product events and optional turn `conversation` join identity. Bot/Conversation RPCs stay instance-scoped (not `CHAT_SCOPED_TYPES`).

## [relay-protocol 0.6.0] - 2026-09-16

### Added

- Bot / Conversation Control RPCs: `control.bots.*`, `control.conversations.*`, `control.topics.*`, `control.conversation.prompt|history`, `control.runs.get|cancel`.
- Product events: `bots-changed`, `conversations-changed`, `conversation-topic-changed`, `conversation-message`, `conversation-run-changed`, `member-turn-started`, `member-turn-finished`.
- Optional `conversation` join identity on existing turn events and `instance.state.sync` running turns (additive; old clients ignore unknown fields).

## [relay-protocol 0.5.3] - 2026-09-15

### Added

- `ToolStepKind`: `delete`/`move`/`fetch`; `turn-started` Hub-stamped `startedAt`; `MessageRecordDto.structured.turnStatus`.
- `queue-overflow-tip` notice DTO and `slotAfterId`/`startedAt` fields for durable Hub `messages.id` anchored turn slotting.

### Fixed

- `web-dtos`: `TOOL_STEP_KINDS` allow `delete`/`move`/`fetch` (compile-time exhaustive map, PR #333); canonical turn transcript ordering (`TurnPartDto`) documented.

## [relay 0.14.7] - 2026-09-15

### Added

- relay-web: canonical turn timeline + unified turn layout presentation (PR #337); de-cardified zcode-style tool/reasoning stream (PR #332); collapse finished-turn activity trace + turn HUD quips (PR #329, #330); Hub-stamped `turnStatus`/`startedAt`.
- relay-web UI polish batch: files tab renamed to Browse, muted text to WCAG AA, branch chip follows `changedCount`, expandable trace toggle.

### Fixed

- relay-web: render-markdown hardening; progress/tool interleaving; markdown anchors; block-level streaming cache; compositional `copyText`; queue-overflow toast; live turn slotting by Hub insert order; iOS IME 229 input; live model/effort refresh.

## [channel-relay 0.7.4] - 2026-09-16

### Added

- Control bridge dispatch for Bot / Conversation / Topic / Run RPCs; live turn events forward optional `conversation` join identity; state-sync running turns preserve that correlation.

## [channel-relay 0.7.3] - 2026-09-15

### Added

- `tool-presentation`: `delete`/`move`/`fetch` step rendering; `queue-overflow-tip` mapped to `instance.notice`; live turns slotted by `slotAfterId`.

### Fixed

- `terminal-registry-store`: ensure parent directory before exclusive owner write; turn `startedAt` preserved through compact history.

## [channel-feishu 0.8.3] - 2026-09-15

### Added

- Card builder: `delete`/`move`/`fetch` tool-kind icons.
- Turn provenance `origin: human/scheduled` (feeds interactive-permission gate).

### Fixed

- Guard empty `response.text` to avoid spurious empty message after degraded-card path.

## [channel-discord 0.8.2] - 2026-09-15

### Added

- Discord channel plugin (`@ganglion/xacpx-channel-discord`): `discord.js` v14 Gateway, preview-stream, presence-only token validation, `sessionListFormat` cards, `OutboundQuota`, streaming media, slash autocomplete, progress/tool polish.
- Interactive permission approval UI (`permission-ui.ts`); tool emoji map covers `delete`/`move`/`fetch`.

### Fixed

- Review hardening: commit-then-observe delivery, strict deadline commit, abort terminality, true capability gate, bidi strip set, timer cleanup, uuid requestId.

## [channel-yuanbao 0.6.1] - 2026-09-15

### Changed

- Turn provenance `origin: human/scheduled` (feeds interactive-permission gate).

## [relay 0.14.7-beta.0] - 2026-09-15

### Fixed

- relay-web UI polish batch: inner files tab renamed to Browse (`files.title` en/zh); muted small text raised to WCAG AA (drop `/70`/`/60` opacities, offline instance card no longer dims whole-card to `opacity-60`); branch chip semantic color follows `changedCount` (warn only when dirty); collapsed trace toggle visibly expandable (uniform `opacity-70` chevron + tooltip).

## [0.24.5-beta.0] - 2026-09-15

### Added

- Channel-based interactive permission requests with exact-turn routing: upstream acpx `onPermissionRequest` flows through Runtime worker, bridge, and daemon into the originating channel turn and back. Core `PermissionInteractionBroker` (`src/permissions/`) issues an opaque `interactionId` per human turn with initiator-only approval, broker-side responder re-verification, first-terminal-wins, and a 120s business deadline; all permission watchdogs sit at 125s as transport guards. `ChatRequestMetadata.origin` (`human`/`scheduled`) is set by Control producers and all built-in chat channels — absent origin fails closed (non-interactive). Discord ships button UI first (token customIds, ephemeral auth errors, terminal edits); Relay Web / Feishu follow later.

## [channel-discord 0.8.2-beta.0] - 2026-09-15

### Added

- Interactive permission approval UI: new `permission-ui.ts` with token-scoped button customIds, ephemeral auth errors, and terminal message edits.

### Fixed

- Review hardening: commit-then-observe delivery, stale comment sync, strict deadline commit, literal brackets; abort terminality, true capability gate, literal approval UI, button lifecycle; real input, settled promises, explicit env, localized terminal; discord log path, unknown outcomes, full bidi strip set (ALM/LRM/RLM), capable rename, timer cleanup, uuid requestId.

## [channel-feishu 0.8.3-beta.0] - 2026-09-15

### Changed

- Turn provenance: scheduled turns tag `origin: "scheduled"`, human messages tag `origin: "human"` (feeds the core interactive-permission eligibility gate).

## [channel-yuanbao 0.6.1-beta.0] - 2026-09-15

### Changed

- Turn provenance: scheduled turns tag `origin: "scheduled"`, human messages tag `origin: "human"` (feeds the core interactive-permission eligibility gate).

## [0.24.4-beta.0] - 2026-09-11

### Added

- Managed adapter pins refreshed: Codex `1.1.9` → `1.10.0`, Claude `0.64.2` → `0.75.1` (ACP initialize probe passes on both; PR #336).

### Fixed

- Queue-owner reaping covers previous-pin identities: crash + pin upgrade no longer orphans the old owner (startup/shutdown/periodic reap emits current + last-dispatched launch identity); worker binding rebuilds preserve the launch snapshot and retirement converges the snapshotted identity before deleting the binding; worker launch snapshot is a first-class ownership identity; worker binding cwd load-time validation restored.

## [relay 0.14.6-beta.0] - 2026-09-11

### Added

- relay-web: canonical turn timeline + unified turn layout presentation — new `turn-timeline.ts`/`turn-layout.ts`/`markdown-layout.ts`, monotonic layout slots, marker-aware paragraphs, cached/coalesced turn layouts (PR #337).

### Fixed

- relay-web: progress/tool interleaving preserved; standalone markdown anchors validated, anchors aligned with preprocessing; block-level streaming cache with bounded lifetime and JSON fingerprints, block-local cache dispositions, per-turn summary cache; compositional `copyText` (raw-inline projection, doc env preserved, baseline-safe marker close, scoped table spacing); never invent clipboard text on partial gap splits.

## [0.24.3-beta.1] - 2026-09-09

### Added

- New `transport.acpxMaxIncomingMessageBytes` / `transport.acpxTerminalMaxOutputBytes` advanced options (`null` = upstream default; warm owners need a recycle after change; never set the message ceiling to `0` without a real workload reason). Inbound over-limit turns fail with an actionable `ACPX_MAX_ACP_MESSAGE_BYTES` error (PR #334).
- New `mcode` (MiniMax Code) agent template resolving to `mcode acp` via the acpx registry (PR #334).

### Changed

- Managed adapter pins refreshed (ACP initialize probe passes on both): Codex `1.1.9` → `1.10.0`, Claude `0.64.2` → `0.75.1`. Recorded generated adapter commands refresh to the new defaults automatically; custom recorded commands stay sticky. Preinstalled adapters are version-pinned too: an active preinstall of the old versions no longer matches and falls back to the new `npx` path (needs network on cold start), so re-run `xacpx adapter preinstall <codex|claude>` after upgrading to keep offline startup. Queue-owner reaping now covers previous-pin identities: a crash + pin upgrade no longer orphans the old owner (startup/shutdown/periodic reap emits both the current and the last-dispatched launch identity; `ttl=0` owners included). Worker binding rebuilds preserve the launch snapshot, and worker retirement converges the snapshotted identity before deleting the binding, so the evidence survives reuse and terminal-ephemeral reconciliation.
- `acpx` pinned `0.13.1` → `0.15.1` (exact pin kept). Compatibility rebaseline: permission kind inference follows the 0.15 needle table (`read`/`cat`, `search`/`find`/`grep`, `edit`, `delete`, `move`, `execute`, `fetch`, `think`, `other` fallback); legacy `0.13.1`-era session records still load (schema `acpx.session.v1` unchanged); legacy raw-selector backfill verified still present (PR #334).
- Runtime Engine adopts 0.15 embedding contracts: `agentProcessEnv` child-only overlay (intentional delta only — no parent echoes — so persisted session env keeps its upstream precedence; construction snapshot, part of worker identity — env change recycles the worker, never persisted to records), `processLifecycle` direct-agent lease (awaited admission hooks over a live in-memory launch registry — timeout/reject machinery tested via injected sinks, durable sink is follow-up work; fence/orphan recovery unchanged and still the crash-safe source), accepted `configOptions` snapshot retained through the adapter + worker protocol (plumbed for future consumers; engine setters still return the existing contract), lossless turn `_meta` pass-through as narrow `meta`, stable `AGENT_SPAWN_ENOENT` mapping (was misclassified as session-missing), unified `AcpxHostPolicy` ceilings for both engine lanes (agent env first, configured ceilings overlaid last on every CLI/Bridge acpx child) (PR #334).

### Fixed

- Runtime: stable MCP identity as transport-boundary invariant — `coordinator-identity.ts` extraction ensures MCP identity survives session ensure and transport rebind (PR #335).
- Runtime: `TOOL_STEP_KINDS` validator in runtime tool-step merge now allows `delete`/`move`/`fetch` — closes gap where new kinds triggered `relay.event.invalid` and broke reconnect state sync.

## [relay-protocol 0.5.3-beta.0] - 2026-09-08

### Fixed

- `web-dtos`: `TOOL_STEP_KINDS` allow `delete`/`move`/`fetch` — the hard-coded 6-kind set dropped live tool-events for the new kinds with `relay.event.invalid` and rejected them on reconnect/refresh via `validInstanceStateSync`; replaced with compile-time exhaustive `TOOL_STEP_KIND_MAP satisfies Record<ToolStepKind, true>` so future kind expansions cannot drift again (PR #333).

## [relay 0.14.5-beta.0] - 2026-09-08

### Added

- relay-web: de-cardify tool steps and reasoning into zcode-style stream (`ToolStepCard`/`ToolCallPanel`/`ReasoningPanel`/`SubagentStepCard`, PR #332); collapse process text and show only trailing final reply.

### Fixed

- relay-web: render-markdown hardening — fail-closed block slice, table normalization guard, inline boundary guards, structural signature guard, Windows path badge; derive collapsed reply boundary from `parts`; preserve edit semantics and diff stats; align trace headers, demote trace CTA to ghost pill.

## [0.24.3-beta.0] - 2026-09-07

### Added

- Runtime transcript normalization (#331): per-turn tool-call snapshot normalization and text ordered-transcript parity — new `runtime-tool-call-merge.ts`, `transcript-text-boundary.ts`, `tool-summary.ts` extraction; `ChannelType`/`ToolUseKind` gain `delete`/`move`/`fetch` kinds (`src/channels/types.ts`).

### Fixed

- Restore CLI summary semantics (`69f118d4`): `summarizeToolInput` final key list restored to exact base semantics, output-ish keys moved to capped (500ch, acpx parity) `summarizeToolOutput` used only on `rawOutput` fallback (CLI text + structured, Runtime mapper); `agent_send rawInput {to, message}` no longer summarizes; Claude status-less terminal documented as known parity gap (spec §21).
- Restore base `rawOutput` fallback to legacy summarizer (`37db455b`).

## [relay-protocol 0.5.2-beta.0] - 2026-09-07

### Added

- `ToolStepKind`: add `delete`/`move`/`fetch` (`dtos.ts`, mirrors `acpx` streaming kinds).
- `turn-started`: add Hub-stamped `startedAt` (epoch ms) so web optimistic rows and their persisted replacements share one trace-key identity; `validControlEvent` accepts it.
- `MessageRecordDto.structured`: add `turnStatus: "done" | "cancelled" | "error"` stamped by the hub at persist time so failure/cancel survive history convergence and reload; collapse policy keys off `error`.

## [relay 0.14.4-beta.0] - 2026-09-07

### Added

- relay-web: collapse finished-turn activity trace behind summary header (`TurnParts.vue` + `trace-expansion.ts`, PR #329); show working quips in turn HUD instead of composer placeholder, re-picked per turn and rendered verbatim (PR #330).
- Hub stamps `turnStatus` into persisted `out` rows and broadcasts buffer `startedAt` on `turn-started` so web trace-key identity survives convergence (`server.ts` `turnStatusOf`).

### Fixed

- relay-web: merge compact metadata on convergence and align `startedAt` clock; persist turn terminal status and stabilize trace key.

## [channel-relay 0.7.3-beta.0] - 2026-09-07

### Added

- `tool-presentation`: `delete`/`move`/`fetch` step rendering (path / `from → to` / url titles with primitive fields + capped output).

## [channel-feishu 0.8.2-beta.0] - 2026-09-07

### Added

- Card builder: `delete`/`move`/`fetch` tool-kind icons (🗑️/📦/🌐).

## [channel-discord 0.8.1-beta.0] - 2026-09-07

### Added

- Tool emoji map + progress/tool boundary regex cover `delete`/`move`/`fetch` (🗑️/📦/🌐).

## [0.24.2-beta.0] - 2026-09-07

### Added

- acpx Runtime Engine (`feat/acpx-runtime-engine`, PR #312): worker-backed `RuntimeEngine` behind `EngineRouter` — `RuntimeWorkerManager` + worker main over JSON-Lines protocol, durable queue (FIFO journal, enqueue/drain, TTL/delete/recovery, PR6), live permission (PR7, black-box differential vs `acpx@0.13.1`), MCP launch identity (PR8 E2E via real `OrchestrationService`), worker fence state machine with cross-host handoff and fail-closed reads, Windows `terminate-tree`/CIM probing; bridge wiring `logicalSessionId` + `transportEngine`.
- Activation E/F/G + PR10 auto switch (`47b0be4a`): default engine `cli` → `auto` with eligibility fallback (`runtimeAvailable` gate, `default-auto` activation blockers G2/G4/G6/G11, capability probe, stable P1-11b).

### Fixed

- Lifecycle: single-executor deletion takeover, release-affinity eviction, durable physical-deletion barrier, attach alias/affinity guards, claim-first detached startup teardown (closes start-first race), retirement lease unifying teardown and delegation admission.
- Ownership/worker-binding: unified ownership lifecycle across RPC drain/retire paths, physical membership, persist-before-owner with `R1` persist-before-ensure migration, preflight inheritance, native provisional cleanup, poisoned-init worker recycling, worker recovery binding cwd.
- Config: clone rollback pre-images inside mutex, serialize permission transactions with watcher reloads, rotate warm workers on construction drift, `prime` ordering after lock+IPC.
- `channel-relay`: ensure parent directory exists before exclusive write of terminal owner.

## [relay 0.14.3-beta.0] - 2026-09-07

### Added

- relay-web: rotate playful quips in busy composer placeholder (`working-quips.ts` + `en`/`zh-CN` i18n), with quip catalog invariants and busy-placeholder timer lifecycle locked by tests (PR #327/#328).

## [channel-relay 0.7.2-beta.0] - 2026-09-07

### Fixed

- `terminal-registry-store`: ensure parent directory exists before exclusive (`O_EXCL`) write of terminal owner file (`mkdirSync(dirname, recursive)`), fixes first-write failure when the registry dir is missing.

## [0.24.1-beta.0] - 2026-09-02

### Fixed

- Queue overflow is now a relay-web toast (3s auto-dismiss) and silent on every other channel — core still detects, cleans up and logs (`confirmed` vs `unconfirmed`), then emits internal `queue-overflow-tip` control event instead of chat/agent text; `channel-relay` maps it to `instance.notice` kind `queue-overflow`, WeChat/Feishu/Yuanbao/Discord/hub history stay silent; i18n softens tip copy to single-line (`recovery.ts`).

## [relay-protocol 0.5.1-beta.0] - 2026-09-02

### Added

- `dtos`/`messages`/`web-dtos`: add `queue-overflow-tip` notice DTO and `slotAfterId`/`startedAt` fields for durable Hub `messages.id` anchored turn slotting (replaces `createdAt`/`startedAt` wall-clock reorder); `validate-primitives` updated; `dist` rebuilt.

## [relay 0.14.2-beta.0] - 2026-09-02

### Fixed

- relay-web: slot live turns by Hub insert order, not wall clocks — anchor live turn after triggering transcript row on `turn-started` and splice finished row into that slot; persist `startedAt` on assistant out rows through `view=compact` so history reload restacks received cards; received cards stay standalone (Gate B). Durable `slotAfterId` snapshotted at `turn-started`; connector recovery updated (`chat.ts`/`MessageList.vue`/`history-turn-slots.ts`/`session-tail-cache.ts`/`turn-slot-anchors.ts`/`db.ts`/`http/*`).
- relay-web: queue-overflow toast — `NoticeToast.vue`/`stores/notices.ts` show muted 3s tip; `queue-overflow-toast.spec.ts` added.

## [channel-relay 0.7.1-beta.0] - 2026-09-02

### Fixed

- `channel-relay`: map `queue-overflow-tip` control event to `instance.notice` (`control-bridge.ts`); slot live turns by `slotAfterId` (`channel.ts`/`state-mirror.ts`/`validate-primitives`), preserve `startedAt` through compact history.

## [channel-feishu 0.8.1-beta.0] - 2026-09-02

### Fixed

- `channel-feishu`: guard empty `response.text` — only `deliverText` when `(response.text?.trim() ?? "").length > 0`, avoids spurious empty message after degraded-card path.

## [0.24.0] - 2026-09-01

### Added

- Queue overflow soft warning (`ACPX_QUEUE_MESSAGE_OVERFLOW`): downgrade overflow to typed `AcpxQueueOverflowError` with `queueOverflowCleanup` across bridge; confirmed vs unconfirmed handling (`queueOverflowWarning`/`queueOverflowHint` vs `queueOverflowUnconfirmedHint` + `/cancel`), `acpx-cli` `cleanupOverflowedOwner`, and transport pattern hardening.
- Discord channel plugin plumbing (core side): `knownPlugins` entry, `i18n` `pluginChannelDiscord`, `ActiveConsumerLockError`/`coreHomeDir` in `plugin-api`, `minXacpxVersion` bump to `0.23.0`, `build:channel-discord` scripts and `discord.js` dep.

### Fixed

- Transport `acpx-queue-overflow` now matches `ACPX_QUEUE_MESSAGE_OVERFLOW` code with `\b` boundaries, avoiding false positives; `runtime-consumer-lock` PID reuse probe hardened.

## [relay 0.14.1] - 2026-09-01

### Fixed

- relay-web: own iOS IME 229 input via `keyup`/`timer` (PR #318, #5836) — port xterm.js #5836 pending-229 owner for precise `DEL`+`insert`, backport #5614 gate, throw if patch surface missing.
- relay-web: refresh model and effort during live turns (PR #319) — expose passive live event taps, refresh session controls on live activity/before turn finish, preserve ordering across reconnects, drain mutations before live refresh, with `live-refresh` tests.

## [channel-discord 0.8.0] - 2026-09-01

### Added

- Discord channel plugin (`@ganglion/xacpx-channel-discord`) per `2026-08-28-discord-channel-plugin-design-from-hy4.md`: `discord.js` v14 Gateway with 5.5s stagger, `chatKey discord:<acct>:dm|g|t:<id>`, preview-stream (progress only, final via `MESSAGE_CREATE`), presence-only token validation, `sessionListFormat` cards `tableMode code/bullets/off`, `OutboundQuota` onInbound only, per-process `createConsumerLock`, streaming `getReader` media `maxBytes 8MiB`, `allowed_mentions {parse:[]}` and CJK `zh` only.
- Discord: streaming preview immediate and slash autocomplete (PR #321) — `minInitialChars 200→20` (channel `1`), merge `accumulated` with router response, register global+guild `Application Commands` (`/help` `/ss` `/use` `/cancel` `/status` `/sessions`) with `enableAutocomplete` toggle.

### Fixed

- Discord: progress/tool polish (PR #322) — `safeReply` newline for progress emojis and tool→answer blank line, tool lines truncated 60 chars with dedup (`toolCallId`+consecutive), `lastWasTool` covers all emojis, `summary` restore (`toolName: summary`).
- Discord: autocomplete fallback `effectiveAppId=applicationId||botUserId`, `enableAutocomplete` default `true`, guild commands instant, `finalText` dedup, `ToolUseEvent` `toolName` fix.
- Discord: map `/ss` interaction options to flag syntax (PR #323) — reconstruct `/ss [new] <agent> --ws <workspace>` from named `agent`/`workspace`/`new`, handle `/use`/`/cancel`, typed `{name,value}`.

## [channel-discord 0.8.0-beta.3] - 2026-09-01

### Fixed

- Discord: map `/ss` interaction options to flag syntax (PR #323) — `discord-client.ts` now reconstructs `/ss` from named options (`agent`, `workspace`, `new`) as `/ss [new] <agent> --ws <workspace>` instead of naive `join`, fixes `Invalid command format` when using autocomplete; handles `/use` and `/cancel` alias mapping; `options.data` now typed as `{name,value}` and preserves `ephemeral` ack with `allowedMentions`.

## [channel-discord 0.8.0-beta.2] - 2026-09-01

### Fixed

- Discord: progress pings and tool rendering polish (PR #322) — `safeReply` now starts progress emojis (`🚀` `🔧` `⏳` `ℹ️` etc.) on a new line (fixes `🚀 Starting…🔧 Agent initializing…` stuck together); when transitioning from a tool block to normal answer, inserts a blank line (`\n\n`) so `…| head -30最近` separates correctly; tool lines are truncated to 60 chars with `…` (`🔧 Bash: git log … (running)`) and deduped per `toolCallId` plus consecutive identical check.
- Discord: autocomplete instant for guilds and fallback `appId` — derive `effectiveAppId` from `botUserId` when `applicationId` not set, default `enableAutocomplete` `true` (was `Boolean(applicationId)`), and register both global and guild application commands (`/help` `/ss` `/use` `/cancel` `/status` `/sessions` via `discord-commands.ts`); guild registration makes slash picks instant, fixes no autocomplete when only token is configured.
- Discord: review fix — `lastWasTool` now matches all tool emojis (`📖` `🔍` `✏️` `💭` `🔧` `🧰` `⚠️`) and `onToolEvent` dedup only when `toolCallId` is truthy (avoids dropping distinct tools with empty id); restore `summary` in `onToolEvent` (`toolName: summary` display, hotfix `c53ca966`).

## [relay 0.14.1-beta.2] - 2026-09-01

### Fixed

- relay-web: refresh model and effort during live turns (PR #319) — expose passive live event taps (`src/api/events.ts`), refresh session controls on live turn activity, refresh controls before turn finish, preserve live control refresh ordering across reconnects, and drain control mutations before live refresh (`src/stores/session-controls.ts` 113 lines). Fixes stale model/effort badge while a turn is running and races where mutations added during the refresh wait were lost; adds `session-controls-live-refresh` and `session-controls-live-refresh-quiescence` tests (451 lines).

## [channel-discord 0.8.0-beta.1] - 2026-09-01

### Added

- Discord: streaming preview immediate and slash autocomplete (PR #321) — preview `minInitialChars` 200→20 (tuning/config) and channel hardcode `1` for instant “Running” feedback within one throttle window; stream `tool`/`thought` into preview; merge accumulated progress with router response (fixes `/ss` creation confirmation swallowed); register Discord Application Commands (`/help`, `/ss`, `/use`, `/cancel`, `/status`, `/sessions`) when `applicationId` present via `discord-commands.ts` and handle `interactionCreate` as synthetic text with ephemeral ack; add `enableAutocomplete` / `--autocomplete` toggle.

### Fixed

- Discord review fixes — synthetic `interaction` now includes bot mention (`<@botId>` + `mentions.users`) so guild `requireMention` does not drop slash picks; add `allowedMentions:{parse:[]}` to ephemeral replies to avoid `@everyone` pings; dedup `finalText` when `response.text` already in accumulated progress; remove dead `fetchImpl` param; unify preview default `minInitialChars` to `20`; docs `README` documents streaming/autocomplete behavior.

## [0.24.0-beta.0] - 2026-09-01

### Added

- Queue overflow soft warning (`ACPX_QUEUE_MESSAGE_OVERFLOW`): downgrade overflow to a typed `AcpxQueueOverflowError` carrying `queueOverflowCleanup` across the bridge; `session-recovery-handler` now soft-downgrades only typed overflows — confirmed (`ownerTerminationSucceeded`) returns `queueOverflowWarning`/`queueOverflowHint` (ready), unconfirmed returns `queueOverflowUnconfirmedHint` + `/cancel` hint; raw buffer strings stay hard error. `session-handler` logs `transport.queue_overflow_downgraded` vs `transport.queue_overflow_unconfirmed` (warn) and `acpx-cli` cleans up overflowed owners via `cleanupOverflowedOwner` (cancel + `readSessionRecord` + `terminateAcpxQueueOwnerVerified`).
- Discord channel plugin plumbing (core side): register `knownPlugins` entry, `i18n` `pluginChannelDiscord`, expose `ActiveConsumerLockError`/`coreHomeDir` in `plugin-api`, bump `minXacpxVersion` to `0.23.0`, and add `build:channel-discord` / `clean:channel-discord` scripts plus `discord.js` dep (co-affects `bun.lock`).

### Fixed

- Transport `acpx-queue-overflow` now matches `ACPX_QUEUE_MESSAGE_OVERFLOW` code and broadened `ACPX_` patterns with `\b` boundaries and exact code match, avoiding `QUEUE_MESSAGE_OVERFLOWED`/`NOT_..._RETRY` false positives.
- `src/daemon/runtime-consumer-lock.ts` hardens PID reuse probe for per-process consumer locks; `src/cli.ts` and `docs/*` updated for the new plugin and lock wiring.

## [channel-discord 0.8.0-beta.0] - 2026-09-01

### Added

- Discord channel plugin (`@ganglion/xacpx-channel-discord`) per `docs/superpowers/specs/2026-08-28-discord-channel-plugin-design-from-hy4.md`: Discord Gateway via `discord.js` v14 with 5.5s stagger, `chatKey` `discord:<acct>:dm|g|t:<id>` (threads `t:` independent, no binding map), preview-stream shows progress only (final answer always `MESSAGE_CREATE`), token presence-only validation (diagnostics warn only), native `sessionListFormat` cards with `tableMode` `code/bullets/off`, `OutboundQuota` onInbound only, per-process `createConsumerLock` + hardened PID reuse probe, streaming `getReader` media with configurable `maxBytes` (default 8MiB), global `allowed_mentions {parse:[]}` and outbound whitelist, CJK only in `zh` catalog.

## [relay 0.14.1-beta.1] - 2026-09-01

### Fixed

- relay-web: own iOS IME 229 input via keyup/timer (PR #318, #5836) — port xterm.js #5836 pending-229 owner, converge on `keyup`/`timer` with precise `DEL`+`insert` (including delete+insert and same-length replacement), preventing double-send with stock `@xterm/xterm@6.0.0` textarea fallback; backport xterm.js #5614 `_inputEvent` gate onto the adapter (idle `CompositionHelper` only) and throw if `_core`/`_inputEvent` surface is missing, with prod construct → patch → open order coverage.

## [relay 0.14.1-beta.0] - 2026-08-27

### Added

- relay-web: mark sidebar agent-group rows with an open terminal tab (open-terminal marker, PR #314).

### Fixed

- Pin the agent-group terminal marker out of the flex flow so it does not shift layout.

## [relay 0.14.0] - 2026-08-27

### Added

- relay-web composer polish: composer stack aligned with the transcript column, icon-only mobile send, unified queue layer, and a stable sleep transition (PR #313).
- Provisional `archivedAt` on the archive-session row so it never disappears between click and refetch.

### Fixed

- Compile arbitrary `z-[25]` utility in relay-web.
- Invalidate in-flight group fetches on group hand-off (no stale sleeping/awake rows).
- Scope provisional `archivedAt` strictly to the `archiveSession` call frame (roll-back complete on failure).

## [relay 0.14.0-beta.0] - 2026-08-27

### Added

- relay-web composer polish: composer stack aligned with the transcript column, icon-only mobile send, unified queue layer, and a stable sleep transition (PR #313).
- Provisional `archivedAt` on the archive-session row so it never disappears between click and refetch.

### Fixed

- Compile arbitrary `z-[25]` utility in relay-web.
- Invalidate in-flight group fetches on group hand-off (no stale sleeping/awake rows).
- Scope provisional `archivedAt` strictly to the `archiveSession` call frame (roll-back complete on failure).

## [0.23.0] - 2026-08-26

### Added

- Agent Messaging (MCP-driven agent-to-agent channel): local queue delivery and multi-node federation with presence sync (v0.1); Collaboration UX v0.2 (conversation threading, loop guards, trace buffer) and v0.3 (completion-card anchoring, context-aware `@Agent` ranking, completion policy); `sessionAlias`-preferring `@agent` target resolution.
- Peer interrupt delivery (v0.4): `TurnQueue` peer-interrupt reservation with snapshot-first items and control-plane interrupt advertisement.
- Control API `browseDirectories`: workspace-independent directory picker over the instance host.
- `ToolUseEvent.machineToolName` stable machine tool identity and versioned `xacpx-agent-send-receipt:v1` marker; reliable `agent_send` card anchoring incl. omp-driven sessions.
- `TurnQueue` passes `promptRequestId` to `turnStarted` on immediate and queued paths.

### Changed

- Bump bundled `acpx` dependency from 0.13.0 to 0.13.1 (transport runtime).

### Fixed

- `agent-message` card placement on the sender side; definite-route rejection compensation; pending-interrupt snapshot republish after `clearSession`; exactly-once `deliverCompletion` on mid-admission durable-mark failure.

## [relay-protocol 0.5.0] - 2026-08-26

### Added

- Agent Messaging wire protocol: peer message frames, remote delivery, and collaboration v0.2/v0.3 message types (completion routes, card-anchor fields, agent-directory updates).
- `turn-completion` `WebServerEvent` kind (isolated from notices, dedup by `notificationId`).
- `PublishedAgentEndpointDto.sessionAlias?`; instance-tagged web agent-directory events.
- `control.fs.browse` message with `FsBrowsePayload` / `FsBrowseEntry` / `FsBrowseResult` DTOs.

## [relay 0.13.0] - 2026-08-26

### Added

- Route peer agent messages between authenticated instances with sender identity enforcement; relay-web Agent Messaging collaboration UX (threaded conversation, reply, anchored completion cards, `@Agent` ranking).
- Web Push for interactive turn/task completion (VAPID, Apple Web Push support, provenance registry with TTL pruning, local desktop-notification fallback).
- Cross-instance directory picker for new-session workspace cwd; carry `SessionDto.driver` for brand icons.
- Switch relay-web terminal renderer to xterm.js (`@xterm/xterm` 6); host-authoritative terminal open geometry.

### Fixed

- Fail-closed auth reconcile across review rounds (strict VAPID/P-256 validation, `destroyProven`); restore `terminal-opened` in `WEB_EVENT_KINDS`; bounded `serviceWorker.ready` wait.

## [channel-relay 0.7.0] - 2026-08-26

### Added

- Bundle and select the dedicated RMUX daemon in the `xacpx-rmux-bridge-*` platform packages; POSIX `TERM=xterm-256color` terminal dialect matching the xterm.js renderer.
- Upward tool-presentation and control-bridge updates for collaboration v0.3; forward `control.fs.browse` to the instance host.

### Fixed

- Isolate the RMUX daemon per bridge process (`rmux-sidecar-supervisor`); terminal open geometry host-authoritative on open; `agent_send` card anchoring on machine tool identity with versioned receipt parsing.

## [channel-feishu 0.8.0] - 2026-08-26

### Added

- Opt-in `trustGroupOwner` for group-owner command authorization: asserts `isOwner` on group turns from the chat owner (cached 5 min with fail-closed lookups), records an explicit owner boolean per group turn; off by default.

## [0.23.0-beta.8] - 2026-08-26

### Changed

- Bump bundled `acpx` dependency from 0.13.0 to 0.13.1 (transport runtime).

## [relay-protocol 0.5.0-beta.5] - 2026-08-26

### Added

- New `turn-completion` `WebServerEvent` kind: isolated from the generic notice stream, carries `sessionAlias`, `notificationId` (dedup key), `ok`, `text`, and optional `errorMessage`.

## [relay 0.13.0-beta.6] - 2026-08-26

### Added

- relay-web local desktop notification fallback on turn completion: settings master switch is purely intent-driven and allows enabling local-only notifications when VAPID is unavailable; Settings re-reads intent after transport failure and gates on `Notification` capability.
- Turn-completion events now flow as their own `turn-completion` WebServerEvent (isolated from notices), deduplicated by `notificationId`, carrying `sessionAlias` for routing.
- Active-tab focus heartbeat for notification routing; `push.send_failed` log now includes the underlying error message.

### Fixed

- Restore `terminal-opened` in `WEB_EVENT_KINDS`; `notificationclick` prefers the dashboard client.

## [0.23.0-beta.7] - 2026-08-25

### Added

- `TurnQueue`: pass `promptRequestId` to `turnStarted` on immediate execution path as well as queued drain path so `turn-started` event reliably carries provenance.

## [relay 0.13.0-beta.5] - 2026-08-25

### Added

- Web Push for interactive agent turn completion: users prompting an agent from relay-web receive desktop push notifications when turns finish, with custom `<instance> · <session>` titles and result snippets.
- Apple Web Push support for macOS Safari and iOS Home Screen Web Apps (origin-level `window.pushManager` ownership isolation).
- Provenance registry with automatic TTL pruning to track relay-web interactive prompts and prevent unsolicited notifications for scheduled turns, peer agent messaging, and background orchestration workers.
- `PushNotifier`: added `sendTurnCompletion()` with structured logging for fanout, delivery, failure, and missing subscriptions.

### Fixed

- `relay-web`: fixed `PlanPanel` model type compatibility under `vue-tsc`.
- `relay-web`: fail-closed teardown proof on `disableDesktopNotifications` (no catch-to-null in `destroyProven`).

## [0.23.0-beta.6] - 2026-08-25

### Added

- Peer interrupt delivery (agent-messaging v0.4): `TurnQueue` peer-interrupt reservation with snapshot-first `kind: "interrupt"` items, interrupt routing through the managed turn lane, control-plane interrupt advertisement/revalidation, and explicit peer-interrupt semantics in the MCP docs.
- Align the peer-interrupt contract with the transport boundary + Relay Hub grant compensation.

### Fixed

- Republish the queue snapshot after `clearSession` drops a pending interrupt (no stale snapshot).

## [relay-protocol 0.5.0-beta.4] - 2026-08-25

### Added

- `SessionDto.driver`: the acpx driver backing `agent`, resolved from the instance's agent config — lets the web render the brand icon without a second agents lookup (critical for sleeping/archived sessions). Omitted by old instances; web falls back to its agents map.
- `QueueItemDto.kind?: "interrupt"`: present only for a reserved-but-not-started peer interrupt (snapshot-first item). Additive, backward compatible.

## [relay 0.13.0-beta.4] - 2026-08-25

### Added

- Web-push task-completion notifications: `PushNotifier` web-push sender with gone-subscription cleanup, web-push subscription HTTP routes, and fan-out of task-completion notices via web push + VAPID CLI.
- Relay-web dashboard: push service worker island (importScripts), subscription helpers with API put/del-with-body, desktop notification settings section + startup subscription reconcile.

### Fixed

- Fail-closed auth reconcile across review rounds: strict VAPID validator + P-256 curve point validation, `destroy()` proves success before reconcile reports done, fetchMe preserves auth on push reconcile failure, session revoked on login fail, unified `destroyProven` across all paths.
- Bounded `serviceWorker.ready` wait in push reconcile (E2E hang).
- Carry session driver on `SessionDto` — sleeping sessions keep their brand icon.

## [channel-relay 0.7.0-beta.6] - 2026-08-25

### Fixed

- Isolate the RMUX daemon per bridge process (`rmux-sidecar-supervisor`) — no cross-session daemon interference.

## [0.23.0-beta.5] - 2026-08-23

### Fixed

- `agent_send` card anchoring for omp-driven sessions (production follow-up to beta.4): omp executes MCP calls as `xd://` device writes, so the ACP display title is the model intent and never carries an `agent_send` suffix. `streaming-prompt` now derives the stable machine identity from the `xd://mcp__xacpx_agent_send` path (start frame) or the terminal-frame `rawOutput.details.xdev.tool` via `ompXdevMachineToolName` (driver-gated on `omp`).

## [channel-relay 0.7.0-beta.5] - 2026-08-23

### Fixed

- `tool-presentation` extractor additionally scans the `rawOutput.content` text block for the `xacpx-agent-send-receipt:v1` marker (the omp seam carries the receipt in the content text, not `structuredContent`). Real-seam gates replay production-captured frames.

## [0.23.0-beta.4] - 2026-08-23

### Fixed

- Sent `agent-message` cards no longer misplace to the top of the sender-side message list (presentation correlation regression found in beta.3 production use).

### Added

- `ToolUseEvent.machineToolName`: stable machine tool identity extracted from provider metadata (Claude `_meta.claudeCode.toolName`, Qoder `_meta.qoder.toolName`, Cursor `rawInput._toolName`, all driver-gated; Codex MCP calls derived from `rawInput.{server,tool}` matching the real codex-acp `title: mcp.<server>.<tool>` shape). The ACP `title` is a display phrase and must not be used for protocol identity.
- `agent_send` MCP results append a versioned receipt marker line `xacpx-agent-send-receipt:v1 {messageId,status}` for durable correlation.

## [channel-relay 0.7.0-beta.4] - 2026-08-23

### Fixed

- `agent_send` card anchoring now correlates on the machine tool identity instead of the display title; the receipt extractor parses the versioned marker from the content block, `rawOutput.result.content`, or bare `rawOutput` after machine-identity confirmation. New real-seam gates cover Claude and Codex (real MCP server → ACP frames → `toolUseEventToStepDto` → `agentMessageId` join).

## [0.23.0-beta.3] - 2026-08-23

### Added

- Agent Messaging Collaboration UX v0.3: completion-card anchoring, context-aware `@Agent` ranking, and a completion policy (spec: `docs/superpowers/specs/2026-08-21-xacpx-agent-message-collaboration-ux-v0.3.md`).

### Fixed

- Completion lifecycle follow-ups (#295/#296/#297): definite route rejection now compensates both stale capability grants instead of waiting for TTL; expiry during downtime terminalizes the sender card on restart with a single cancelled patch; router-owned admitted-pending-persist state guarantees `deliverCompletion` runs exactly once even when the durable mark fails mid-admission.

## [relay-protocol 0.5.0-beta.3] - 2026-08-23

### Added

- Collaboration v0.3 DTOs and messages: completion-route payloads, card-anchor fields, and updated agent-directory types for the ranking UI.

## [relay 0.13.0-beta.3] - 2026-08-23

### Added

- Hub-side collaboration v0.3 routing and persistence: pending-completion routes, completion grant/compensation handling in the gateway, and agent-message store extensions.
- relay-web dashboard collaboration v0.3 UI: anchored completion cards (`AgentMessageCard`), context-aware `@Agent` ranking in the prompt input, and turn presentation.

## [channel-relay 0.7.0-beta.3] - 2026-08-23

### Added

- Upward tool-presentation and control-bridge updates for collaboration v0.3 (agent turn/tool presentation over the relay link).

## [0.23.0-beta.2] - 2026-08-20

### Added

- Control API: `browseDirectories` - a workspace-independent directory picker over the instance host (`~`/home expansion, directory names only, capped at 1000 entries, no file contents) for choosing a new workspace cwd.

## [relay-protocol 0.5.0-beta.2] - 2026-08-20

### Added

- `control.fs.browse` message and its `FsBrowsePayload` / `FsBrowseEntry` / `FsBrowseResult` DTOs backing the instance directory picker.

## [relay 0.13.0-beta.2] - 2026-08-20

### Added

- Cross-instance directory picker for the new-session path and workspace form: pick a workspace cwd from any connected instance's host.

### Fixed

- Terminal open geometry is now host-authoritative - the backend-computed viewport wins over the web canvas size on open.

## [channel-relay 0.7.0-beta.2] - 2026-08-20

### Added

- Forward `control.fs.browse` requests upward to the instance host for the directory picker.

### Fixed

- Terminal open geometry: apply the host-computed size on open (native `actors.rs` + `terminal-bridge`) so the shell viewport matches the web renderer.

## [0.23.0-beta.1] - 2026-08-20

### Changed

- Agent Messaging endpoint views and registry carry `sessionAlias`; `@agent` target resolution prefers an exact session-alias match over display name / node id.

## [relay-protocol 0.5.0-beta.1] - 2026-08-20

### Added

- `PublishedAgentEndpointDto.sessionAlias?`; web agent-directory events now carry `WebAgentDirectoryEndpointDto` tagged with the owning Relay `instanceId`.

## [relay 0.13.0-beta.1] - 2026-08-20

### Added

- Serve the instance-tagged agent directory to the web dashboard (per-account `getWebPublishedEndpoints`), backing the `@agent` autocomplete identity/alias display.

## [channel-relay 0.7.0-beta.1] - 2026-08-20

### Added

- Bundle and select the dedicated RMUX daemon (`rmuxDaemon` artifact in the `xacpx-rmux-bridge-*` platform packages) alongside the helper.

### Changed

- Pin the RMUX application terminal dialect to `TERM=xterm-256color` on POSIX to match the xterm.js renderer (advertised via a `terminal.posix-dialect.xterm-256color.v1` capability), replacing the macOS-only `screen-256color` override.

## [0.23.0-beta.0] - 2026-08-20

### Added

- Agent Messaging: a location-independent, MCP-driven channel for an agent to message another xacpx-managed agent session. Local queue delivery (v0.1), multi-node federation with presence sync/retry/fail-closed identity (v0.1), and Collaboration v0.2 — conversation threading, loop guards with pair-hash duplicate suppression, a typed trace buffer, reply peer pairing, and conversation capabilities.

## [relay-protocol 0.5.0-beta.0] - 2026-08-20

### Added

- Agent Messaging wire protocol: peer message frames, remote delivery, and collaboration v0.2 message types; refined federation payload types.

## [relay 0.13.0-beta.0] - 2026-08-20

### Added

- Route peer agent messages between authenticated instances and enforce sender identity; relay-web Agent Messaging collaboration UX (threaded conversation + reply).

### Changed

- Switch relay-web terminal renderer to xterm.js (`@xterm/xterm` 6).

## [channel-relay 0.7.0-beta.0] - 2026-08-20

### Added

- Upward request support in `RelayClient`; handle remote agent message delivery and endpoint sync.

## [channel-feishu 0.8.0-beta.0] - 2026-08-20

### Added

- Feishu channel: opt-in `trustGroupOwner` option - asserts `isOwner` on group turns whose sender is the chat owner (GET `/im/v1/chats`, cached 5 min with a 10 s lookup timeout, fail closed on errors with a 30 s failure sentinel; lifecycle-epoch guarded so lookups that straddle a logout never repopulate the cache). Every group turn records an explicit owner boolean, so a non-owner turn overwrites - never inherits - a previous owner turn's state on the persistent coordinator route. Off by default; only enable when you control who can add the bot to groups.

## [relay 0.12.1-beta.3] - 2026-08-18

### Fixed

- Rebuild relay-web with terminal input/viewport fixes: keep the IME composition UI anchored to the shell cursor, re-fit the canvas after recovery rebase, keep the cursor visible under the open mobile keyboard, dedupe terminal resize on backend-synced geometry instead of local adapter size, and keep syncedResize across same-role role-changed broadcasts.

## [channel-relay 0.6.1-beta.3] - 2026-08-18

### Changed

- Bundle the pinned RMUX release (0.10.0, SHA-256 verified) inside each `xacpx-rmux-bridge-*` platform package so terminal sessions resolve the bundled binary rather than a machine-local RMUX.

### Fixed

- Prefer the bundled RMUX in bootstrap resolution and expose binary diagnostics; inject `TERM=screen-256color` on macOS work windows; harden the bootstrap via the smoke-legacy standalone bridge from the publish tarball.

## [relay-protocol 0.4.2-beta.0] - 2026-08-16

### Fixed

- Decode canonical base64 without Node `Buffer` so browsers stop dropping `terminal-rebase-chunk` and `terminal-bytes` (previously looping recovery into a permanent black canvas).

## [relay 0.12.1-beta.2] - 2026-08-16

### Fixed

- Rebuild relay-web against relay-protocol 0.4.2-beta.0 so terminal recovery works in browsers without global `Buffer`.

## [channel-relay 0.6.1-beta.2] - 2026-08-15

### Fixed

- Recompile and re-publish the RMUX Windows sidecar (xacpx-rmux-bridge-*) so the Windows Rust binary matches the 0.6.1 line.

## [0.22.1-beta.0] - 2026-08-15

### Fixed

- Transport: fail closed when Windows cannot cool a queue owner; reapply persisted effort when a warm owner drifted; skip effort reapply on a warm queue owner.
- Agents: guard oversized ACP output before forwarding to acpx; preserve guarded worker and legacy ephemeral close identity.
- Windows: preserve, wrap, and escape cmd launcher arguments.

## [relay 0.12.1-beta.1] - 2026-08-15

### Fixed

- Relay: restart silent RMUX recover and freeze error input; surface terminal recovery startup failures; show only other terminal viewers.

## [channel-relay 0.6.1-beta.1] - 2026-08-15

### Fixed

- RMUX terminal: serialize recovery lifecycle per pane; require initial rebase before recover succeeds; order recover rebase and keep shell on stream errors; surface dead recover streams and unblock sidecar stdin; stop old recover before arming a replacement; keep snapshot refresh joiners unarmed during stop; keep stopping until recover acks after stop timeout.

## [relay-protocol 0.4.1] - 2026-08-13

### Added

- `MessageRecordDto.structured.compact`: marks rows served by `GET .../messages?view=compact` where bulky tool details were omitted.

## [relay 0.12.1-beta.0] - 2026-08-13

### Added

- Relay-web: compact conversation history (pages of 10) and hydrate tool details on expand.

### Fixed

- Relay: restore RMUX terminal typing and surface Windows sidecar crashes.

## [channel-relay 0.6.1-beta.0] - 2026-08-13

### Fixed

- RMUX terminal: restore typing, surface Windows sidecar crashes, and harden sidecar/attachment recovery.

## [0.22.0] - 2026-08-13

### Added

- Agents: add reasonix and omp (oh-my-pi) ACP support with bundled agent templates and local binary resolution.

### Fixed

- Plugins: install from the public npm registry by default; regenerate stale rmux-bridge lockfile entries.

## [0.21.0] - 2026-08-12

### Added

- Sessions: publish durable resource lifecycle events, persist immutable logical session ids, and expose a session resource catalog through the plugin API.
- Channels: add reasoned asynchronous shutdown and retire relay RMUX terminals on destructive channel actions.

### Changed

- Doctor: report relay rmux terminal health.

## [relay-protocol 0.4.0] - 2026-08-12

### Added

- Terminal: define recoverable terminal wire contract and propagate connector capabilities.

## [relay 0.12.0] - 2026-08-12

### Added

- Relay-web: recover rmux terminal attachments, shared terminal control, and global close; route terminal streams to attached viewers; make terminal replay reset-safe.

### Fixed

- Relay: fail-close uncertain inventory and recovery identity races; revalidate live terminals under lock before resume attach.

## [channel-relay 0.6.0] - 2026-08-12

### Added

- Terminal: process-owned RMUX sidecar with Node driver, supervisor, registry, reconciler, attachments, and multi-platform optional bridge packages (`@ganglion/xacpx-rmux-bridge-<os>-<arch>`). Terminal is default-off (`options.terminal.enabled: false`).

### Changed

- Retire RMUX terminals on destructive channel actions and via the loaded plugin hook.

## [0.20.3] - 2026-08-12

### Added

- Windows: auto-migrate raw-command sessions to structured `acpx` argv, reusing acpx 0.13 structured argv recovery for legacy sessions and failing closed on Path A state writes.

### Fixed

- Sessions: auto-derive a unique alias when the desired session name collides with an archived session, and exclude archived sessions from the web UI alias pre-check.

## [relay 0.11.3] - 2026-08-12

### Fixed

- Relay-web: baseline the composer stack on the message card top so status/plan layers don't overlap the card edge.

## [0.20.3-beta.1] - 2026-08-10

### Fixed

- Sessions: auto-derive a unique alias when the desired session name collides with an archived session, and exclude archived sessions from the web UI alias pre-check.

## [relay 0.11.3-beta.2] - 2026-08-10

### Fixed

- Relay-web: baseline the composer stack on the message card top so status/plan layers don't overlap the card edge.

## [relay 0.11.3-beta.1] - 2026-08-10

### Fixed

- Relay-web: drop the composer form's full-width top border so it doesn't cut across the rounded elevated card edges when the composer sits under status/plan stack layers.

## [0.20.3-beta.0] - 2026-08-09

### Fixed

- Transport: resolve Cursor tool identity from `rawInput._toolName`, recognize `updateTodos`/`todoRead`, keep announcement-only todo frames from clearing an existing plan, and read todo lists from `rawOutput` when needed.

## [relay 0.11.3-beta.0] - 2026-08-09

### Changed

- Relay-web: stack the turn status bar, plan panel, and message input as a document-flow layered composer (peek-behind overlap with reserved padding; no absolute overlays).

## [channel-relay 0.5.2] - 2026-08-12

### Fixed

- Tool presentation: show Cursor `rawOutput.content` for reads, summarize search count-only results, hide `_toolName`, and omit empty detail drawers.

## [channel-relay 0.5.2-beta.0] - 2026-08-09

### Fixed

- Tool presentation: show Cursor `rawOutput.content` for reads, summarize search count-only results, hide `_toolName`, and omit empty detail drawers.

## [0.20.2] - 2026-08-08

### Fixed

- Transport: normalize Cursor plan updates (TodoWrite tool calls) even when the channel has no structured tool callback; merge partial ACP updates per toolCallId so the terminal frame stays consistent.

## [relay 0.11.2] - 2026-08-08

### Fixed

- Relay-web: fix Cursor tool and plan event rendering in the chat pane, message list, and plan panel.

## [channel-relay 0.5.1] - 2026-08-08

### Fixed

- Tool presentation: handle tool `input` robustly (mode/explanation rendering) for Cursor plan events.

## [0.20.1] - 2026-08-07

### Fixed

- Daemon: repair Windows process worker so `stop`/`restart` work again.

## [relay 0.11.1] - 2026-08-07

### Fixed

- Relay-web: drop stale native-session and model-suggestion RPC responses.

## [0.20.0] - 2026-08-07

First stable release of the 0.20 line.

### Added

- Daemon: channel-independent runtime ownership with POSIX recovery and Windows daemon runtime support; recover after in-place upgrades.
- Relay-web dashboard: auto-load sessions with per-group sleeping-session pagination (server-side paging, 5 per page with load-more).
- `control.sessions.list` filter fields: `archivedOnly`, `workspace`, `agent`.

### Changed

- Control: extend `control.sessions.list` with `archivedOnly` / `workspace` / `agent` filters to back per-group session pages.
- Channel-relay: dispatch `control.sessions.list` archived/workspace/agent filters to the hub.

### Fixed

- Daemon: close runtime-consumer-lock races, fail closed on unconfirmed flock cleanup, harden flock helper acquisition timeout.
- Daemon: fix Bun runtime ownership lifecycle and runtime ownership locking on POSIX.
- Relay-web: guard `parseGroupArchivedKey` against colon-less keys; unify group archived state writes; converge paginated session state safely.

## [0.20.0-beta.1] - 2026-08-07

### Added

- Daemon: channel-independent runtime ownership with POSIX recovery and Windows daemon runtime support; recover after in-place upgrades.

### Changed

- Control: extend `control.sessions.list` with `archivedOnly` / `workspace` / `agent` filters to back per-group session pages.

### Fixed

- Daemon: close runtime-consumer-lock races, fail closed on unconfirmed flock cleanup, harden flock helper acquisition timeout.
- Daemon: fix Bun runtime ownership lifecycle and runtime ownership locking on POSIX.

## [relay 0.11.0-beta.1] - 2026-08-07

### Added

- Relay-web dashboard: auto-load sessions with per-group sleeping-session pagination (server-side paging, 5 per page with load-more).

### Fixed

- Relay-web: guard `parseGroupArchivedKey` against colon-less keys; unify group archived state writes; converge paginated session state safely.

## [relay-protocol 0.3.0-beta.1] - 2026-08-07

### Added

- `control.sessions.list` filter fields: `archivedOnly`, `workspace`, `agent`.

## [channel-relay 0.5.0-beta.1] - 2026-08-07

### Changed

- Dispatch `control.sessions.list` archived/workspace/agent filters to the hub.

## [0.20.0-beta.0] - 2026-08-06

### Added

- Pool and ZeroClaw agent templates.
- Structured ACP agent launches: namespaced acpx agent aliases and provisioned session aliases.
- Refresh managed Codex/Claude adapter pins; upgrade acpx to 0.13.0.

### Fixed

- Close adapter identity and bridge model gaps.
- Harden structured session lifecycle; guard teardown against scheduler races.
- Windows: fail closed for every recorded raw command, migrate legacy acpx sessions to structured argv, recognize unique acpx index temp files, harden orphan cleanup.
- Transport: ensure-first session creation with shared deadline; harden overlay merge type narrowing.
- Relay: recover running turns and history across hub restarts; preserve renamed session after clear.

## [relay 0.11.0-beta.0] - 2026-08-06

### Added

- Lazily load paginated active sessions in the relay-web dashboard.

### Fixed

- Recover running turns and history across hub restarts.
- Converge paginated session state safely; preserve session pagination on refresh; finish session recovery convergence.
- Avoid false send failures on network jitter.
- Ignore stale expanded directories.

## [relay-protocol 0.3.0-beta.0] - 2026-08-06

### Added

- Session recovery wire messages, web DTOs, and hub limits for running-turn/history recovery.

## [channel-relay 0.5.0-beta.0] - 2026-08-06

### Added

- Session state mirror to recover running turns and history across hub restarts.

### Fixed

- Align control bridge with the new protocol messages.

## [0.19.3] - 2026-07-31

### Added

- Route hermes agent through bundled ACP shim to prevent resume replay.

### Fixed

- Guard session teardown against scheduler races; clarify failed-remove semantics.
- Let mid-turn web prompts reach the connector queue instead of being dropped.

## [relay 0.10.4] - 2026-07-31

### Added

- Edit tool cards render as aligned line diffs with instruction summary and true +N/−N counts.

### Fixed

- Mid-turn web prompts now reach the connector queue.

## [relay-protocol 0.2.1] - 2026-07-31

### Added

- Optional `ToolDetailDto.diff.instruction` field for edit diff context.

## [channel-relay 0.4.1] - 2026-07-31

### Changed

- Tool presentation aligns edit diffs with LCS-based line matching.

## [0.19.2] - 2026-07-31

### Added

- Built-in hermes agent template with default configuration.

## [relay 0.10.3] - 2026-07-31

### Added

- Hermes brand icon in the dashboard.

## [relay 0.10.2] - 2026-07-30

### Added

- Transcript entrance choreography: messages hold hidden until pinned, then play a staggered reveal animation.

### Fixed

- Transcript scrollbar stays at pane edge beside the plan column instead of overlapping.

## [0.19.1] - 2026-07-30

### Fixed

- Preserve ACP narrative activity order: stream callbacks now serialize through a queue so tool-call activities never overtake preceding text chunks.

## [relay 0.10.1] - 2026-07-30

### Added

- Dashboard caches session view snapshots for faster re-navigation between sessions.
- Plan panel moves into side whitespace on wide panes instead of overlaying the chat.

### Fixed

- Preserve ACP narrative activity order in relay stream forwarding.

## [0.19.0] - 2026-07-30

### Added

- Control API: new `gitUntrack` and `gitDiscard` workspace-git operations. `untrack` runs `git rm --cached --force` (index-only, never touches the file on disk); `discard` restores tracked paths from HEAD and resets+cleans untracked / staged-new / rename-target paths so the operation never fails on entries that do not exist in HEAD.

### Changed

- Internal refactor: `claude-background-followup` transport decorator renamed to the agent-agnostic `background-followup` (`createBackgroundFollowupTransport`). No behavior change.

## [relay 0.10.0] - 2026-07-30

### Added

- Single-use invite codes: `xacpx-relay add invite` mints a one-time invite link; the recipient redeems it at `/invite/<code>` (click-only, never on mount) to create a fresh account whose access token is shown exactly once. Codes are stored as sha256 hashes, expire after 7 days by default, share the login rate-limit bucket, and are swept by the hourly GC.
- Dashboard Changes panel: per-file untrack and discard actions, wired to the new `control.git.untrack` / `control.git.discard` RPCs.
- Desktop composer is taller by default and its height is drag-to-resize.

### Fixed

- Session rename is now applied immediately instead of waiting for the next refresh.
- Turn presentation keeps a leading activity ahead of the narrative instead of pushing it down.

## [relay-protocol 0.2.0] - 2026-07-30

### Added

- New control RPC messages `control.git.untrack` and `control.git.discard`, both validated as `GitPathsPayload`.

### Changed

- Clarify `TurnPartDto` doc comment: a presentation layer may move an activity to the end of the Markdown block in progress, but must not globally bucket narrative and activity into separate lanes.

## [channel-relay 0.4.0] - 2026-07-30

### Added

- Control bridge dispatches the new `control.git.untrack` and `control.git.discard` messages to the host control service.

## [0.18.1] - 2026-07-30

### Fixed

- Transport now correctly follows Qoder background-agent continuations: parses stringified tool results before async-launch detection, preventing missed follow-up turns.

## [relay 0.9.18] - 2026-07-30

### Fixed

- Dashboard tail cache: de-proxy attachment rows before IndexedDB writes to avoid structured-clone failures.
- Files panel: replace bottom loading bar with in-place skeleton placeholders.
- Narrative text stays continuous across streaming updates instead of resetting.
- Optimistically clear cold/sleeping indicators on message send for snappier UX.

## [relay-protocol 0.1.18] - 2026-07-30

### Changed

- Clarify `TurnPartDto` doc comment: presentation layers may derive separate activity and continuous narrative lanes while preserving relative order within each lane.

## [0.18.0] - 2026-07-29

### Added

- Session process warmth tracking: transports expose an optional `isSessionWarm` (queue-owner lock pid liveness) and a resident `SessionWarmthTracker` polls it every 60s, emitting `sessions-changed` only on warm/cold flips. `control.sessions.list` now carries an optional `warm` flag so dashboards can mark cold sessions (process exited, next message cold-starts). Archive/sleep and turn start correct the reading immediately.

### Fixed

- Dashboard git commands no longer trigger opportunistic `git gc` (auto-gc disabled), avoiding unexpected latency and lock contention on the control path.

## [0.17.1] - 2026-07-27

- Fix Claude profile reuse on Windows: `session-env` and `shell-snapshots` are now left profile-local because Claude may recreate them between turns. Durable Claude settings state remains linked into the managed profile.

## [terminal batch beta] - 2026-07-05

A four-package beta shipping two terminal features together: **Windows support** and **content replay across reload**. Versions: `@ganglion/xacpx-relay-protocol` 0.1.11, `@ganglion/xacpx` (core) 0.17.0-beta.4, `@ganglion/xacpx-channel-relay` 0.3.3-beta.4, `@ganglion/xacpx-relay` (hub) 0.9.12-beta.19 — all on the npm `next` dist-tag. Update the core/daemon and the hub, restart both, then hard-reload the dashboard.

### Added

- **The built-in terminal now works on Windows** (#134). The previous macOS/Linux-only gate is lifted. The shell is chosen as `pwsh` → Windows PowerShell → `cmd.exe` (scanning `PATH`), and a new cross-platform `terminal.shell` config overrides it explicitly. `SHELL` is deliberately ignored on Windows (git-bash sets it to an MSYS path that can't be spawned). Validated by a `windows-latest` CI leg that spawns a real ConPTY shell under Node.
- **Terminals survive a browser reload** (#135). Reloading the dashboard now restores a terminal's scrollback and **reconnects to the same running shell** instead of opening a fresh one — the working directory, environment, and in-progress commands are still there. Each terminal keeps a bounded 256 KB output buffer on the backend; on reload the tab re-attaches and replays it. If the shell was already reaped (after ~15 min idle), the tab falls back to the "start new terminal" placeholder. Closing a terminal tab (or archiving/deleting its session) still kills the shell; only a reload keeps it alive.

### Notes

- Windows terminal real-machine validation is confirmatory (the CI leg already exercises the native ConPTY path); please still try it on a Windows instance.
- Terminal replay is per-account: as before, a terminal's output is visible to your own account's dashboard sessions only.

## [relay 0.9.12-beta.18] - 2026-07-05

A `@ganglion/xacpx-relay` (hub) beta that restores your dashboard workspace across a browser refresh (#132). UI-only (bundled `relay-web`), published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Added

- **Refresh restores your open tabs and drafts.** A browser reload now brings back the center tabs you had open (files, diffs, terminals), the active tab, and any unsaved file edit as a live draft — so an accidental refresh no longer loses your place. State lives in `sessionStorage`, matching the existing composer-draft lifetime: it survives F5 and crashes, and clears when you close the tab.
- **File content is re-fetched, not cached.** Restored file tabs re-read the file from disk, so you always see the current content; an unsaved edit is restored on top as a draft (entering edit mode only when it differs from disk), and the existing stale-write guard still protects a save if the file changed while you were away.

### Changed

- **Restored terminals start on demand.** A terminal can't reconnect to its old shell across a reload, so a restored terminal tab now shows a "start new terminal" placeholder instead of silently spawning a fresh shell — click to start when you want it.

### Note

- This restores the *layout and edit drafts* only. Restoring a terminal's scrollback/output and reconnecting to the live shell is a separate, larger change (it needs backend output buffering) and is not part of this release.

## [relay 0.9.12-beta.17] - 2026-07-04

A `@ganglion/xacpx-relay` (hub) beta that unifies the file viewer on a single CodeMirror 6 stack and removes Shiki (#130). UI-only (bundled `relay-web`), published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Changed

- **One editor for read and edit.** The file viewer now uses a single CodeMirror 6 instance for both viewing and editing — toggling in place with no re-render or scroll jump. Search is CodeMirror's native panel (⌘/Ctrl-F or the header magnifier) and now works while editing too.
- **Highlighting.** Common languages (js/ts/jsx/tsx, json, html, css/scss, markdown, python, yaml, vue, xml, sql) are syntax-highlighted with a GitHub light/dark palette; other file types render as plain text. Large files are now highlighted (previously they fell back to plain text past 5000 lines).

### Preserved

- The full edit/save path is unchanged: pencil to edit, Save/Cancel, dirty indicator, ⌘/Ctrl-S, the stale-write reload banner (your draft is kept), and the unsaved-changes close guard. Binary files stay non-editable; truncated files stay read-only; the diff view, copy button, and light/dark are unchanged.

## [file edit & save] - 2026-07-04

Edit and save file content from the relay-web dashboard's file viewer (#128). This is a **four-package** release, not a UI-only hub bump — it adds a new gated wire RPC `control.fs.write`:

- `@ganglion/xacpx-relay-protocol` **0.1.10** (stable) — new `control.fs.write` message + `FsWritePayload`/`FsWriteResult`, and an `mtimeMs` field on `FsReadResult` (the stale-write token).
- `@ganglion/xacpx` **0.17.0-beta.3** (`next`) — `WorkspaceFs.writeFile` (realpath containment, atomic write, binary/size/truncated-target guards, `{mtimeMs,size}` stale-write check) and gated `ControlService.fsWrite`.
- `@ganglion/xacpx-channel-relay` **0.3.3-beta.3** (`next`) — connector dispatch for `control.fs.write`.
- `@ganglion/xacpx-relay` **0.9.12-beta.16** (`next`, bundled `relay-web`) — the editor UI.

### Added

- **Edit & save files.** The file viewer's header has a pencil that opens a CodeMirror 6 editor in place, with **Save** / **Cancel**, a dirty indicator, and **⌘/Ctrl-S** to save. Syntax highlighting for common languages, plain-text fallback otherwise.
- **Stale-write protection.** A save is rejected (`stale-write`) if the file changed on disk since you opened it — an inline banner offers **Reload** while preserving your draft, so an agent's concurrent edit is never silently overwritten.
- **Unsaved-changes guard.** Closing a tab with unsaved edits prompts before discarding.

### Safety

- Editing is gated by the same `filesWriteEnabled()` policy as create/rename/delete, strictly before any filesystem I/O; writes stay contained to the workspace root (realpath) and are atomic. Binary, truncated-on-read, and oversized files can't be edited or saved.

> Release order: protocol → core → (relay, channel-relay). The connector must be repacked, reinstalled into the plugin home, and the console restarted to serve `control.fs.write` live.

## [relay 0.9.12-beta.15] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta adding file-viewer search (#126). UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Added

- **Find in file.** The file viewer has a search bar (the header magnifier, or ⌘/Ctrl-F): type to highlight every match in place — syntax colors preserved — with a match count and previous/next (Enter / Shift-Enter, Esc to close). Available for highlighted text files.
- **Jump to line from a search hit.** Clicking a content-search result in the right rail now opens the file and scrolls to the matched line, briefly flashing it.

## [relay 0.9.12-beta.14] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta stopping iOS focus auto-zoom. UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Fixed

- **No more zoom-on-focus on iOS.** Tapping into an input on mobile Safari no longer zooms the page toward the field (iOS auto-zooms any control with font-size < 16px, and the dashboard's inputs are intentionally compact). The viewport now sets `maximum-scale=1` / `user-scalable=no`. Trade-off: pinch-to-zoom is disabled.

## [relay 0.9.12-beta.13] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta with a batch of center-panel and file-tree UX refinements (#123). UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Changed

- **Tab strip: no scrollbar, edge fade instead.** The center tab strip no longer shows an OS scrollbar; overflowing tabs fade out at whichever edge(s) actually have more tabs off-screen.
- **Session name back in view.** The session name now leads the workspace / instance / agent / branch chip row on mobile (desktop already shows it in the header title) — restoring the name that moved out of the mobile top bar when tabs took its place.
- **File tree: long-press for the menu.** The always-visible per-row ⋯ button is gone. On desktop the actions menu opens with right-click; on touch it opens with a **long-press** on the row (a swipe still scrolls the tree). The workspace-root ⋯ (new file / folder in root) is unchanged.

## [relay 0.9.12-beta.12] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta fixing a touch-gesture conflict in the center tab strip (#121). UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Fixed

- **The mobile tab strip can be scrolled again.** With several tabs open, a horizontal swipe was always captured as a drag-reorder, so the overflowing strip could never scroll. Tabs now scroll natively on a swipe; **reordering is a long-press-then-drag** on touch (the standard mobile pattern), while mouse drag is unchanged. An active drag suppresses the native scroll so the two no longer fight.

## [relay 0.9.12-beta.11] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta folding in on-device feedback on the center tab strip (#119). UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Changed

- **Center tabs fold into the mobile top bar.** On mobile the tab strip now lives in the existing `☰ … 📄📋` bar in place of the centered session name (horizontally scrollable when tabs overflow), so mobile spends one bar instead of the top bar plus a second full-width tab-strip row. Desktop keeps the standalone strip row. Trade-off: on mobile the session alias no longer shows in the top bar while a session is open (the sidebar still highlights it).

### Fixed

- **Mobile long-press starts a drag instead of selecting text.** The tab strip suppresses text selection and the iOS long-press callout, so a press-hold begins a tab drag rather than highlighting the label.
- **The dragged tab now has visual feedback** — it lifts (slight shrink + fade) while being dragged.

## [relay 0.9.12-beta.10] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta adding a multi-tab center area and a session-list cap (#117). UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Added

- **Center multi-tab interface.** The dashboard center column is now a per-session tab strip: a pinned **Chat** tab plus closable **file / diff / terminal** tabs. Clicking a file (tree or search) or a changed file opens a tab; the terminal button opens a terminal tab. Tabs are **drag-reorderable** (pointer-based — mouse and touch), including to the last position. Each session keeps its own tab set, so switching sessions restores its tabs; open tabs stay mounted, so **terminals survive session switches** (their PTY isn't torn down) and file scroll persists.
- **Session-list cap.** Each instance shows at most **10** sessions with a **"Show N more" / "Collapse"** toggle, so a busy instance no longer floods the left rail.

### Fixed

- Files opened as tabs load their own content and surface load errors/loading state (no more silently showing a stale file). A session removed out-of-band (from the CLI or another client) now prunes its tabs and terminal. Backgrounded (hidden) terminals no longer spin a render loop.

## [relay 0.9.12-beta.9] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta folding in on-device feedback on the file-tree browser UX. UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update`, then restart the hub and hard-reload the dashboard.

### Fixed

- **Context menu no longer spills off-screen.** A menu opened near the right or bottom edge now clamps into the viewport (and re-clamps if the same row is right-clicked again at a new point).
- **The ⋯ row button is pinned to the far right** (the git-status dot moved to its left), so the action target is a stable column.

### Changed

- **Content search results redesigned.** The matched source line now renders on its own line beneath `file:line`, wrapped for context, with the query highlighted (the highlight mirrors the match-case / whole-word / regex options). Results are windowed to 10 with a "show more" button (both name and content modes) instead of dumping up to 200 at once; the window collapses back to the first page whenever a new result set arrives.
- **Clearer root-create affordance.** The workspace-header ⋯ button (which opens New file / New folder at the workspace root) now carries a "New file / folder in root" tooltip.

## [relay 0.9.12-beta.8] - 2026-07-03

A `@ganglion/xacpx-relay` (hub) beta bundling file-tree browser UX refinements (#114). UI-only (bundled `relay-web`); no core/protocol/connector change. Published to the npm `next` dist-tag. Update with `xacpx-relay update` (then restart the hub and hard-reload the dashboard).

### Added

- **Per-row ⋯ menu button.** Every file-tree row and the workspace-root header now expose an always-visible ⋯ button that opens the same context menu, so touch devices (no right-click) can reach every action. Root-level new file / new folder moved into the header menu (the two standalone root buttons are gone).
- **Global toast system.** File operations (create / rename / delete / download) now report success and failure through a unified, top-center toast host that stacks, auto-dismisses, and can be closed by hand — replacing the sticky, non-dismissible error banner for write ops.

### Changed

- **"Search in this folder" is now visible and editable.** It writes a `<folder>/**` glob into the "files to include" field (VSCode-style) instead of a hidden scope; the field is cleared on a workspace switch so a folder scope never leaks across workspaces.
- **Search placeholder tracks the active mode** (by name vs by content).
- Only one file-tree context menu is open at a time (repeated right-clicks no longer stack menus).

### Removed

- The **Duplicate** action from the file/folder context menu.

## [file-tree browser] - 2026-07-03

A coordinated pre-release across the full relay stack adding the relay-web **file-tree browser** (read + write) and hardening its search. All four packages go out together — the write/search backend spans core + connector + protocol, so the hub UI alone would not work. Pre-releases publish to the npm `next` dist-tag. Update the daemon with `xacpx update` (core + connector) and the hub with `xacpx-relay update`, then restart both and hard-reload the dashboard.

Versions: `@ganglion/xacpx` 0.17.0-beta.2 · `@ganglion/xacpx-relay-protocol` 0.1.9 · `@ganglion/xacpx-channel-relay` 0.3.3-beta.2 · `@ganglion/xacpx-relay` 0.9.12-beta.7.

### Added

- **File-tree browser (read-only, sub-project A / #108).** Lazy per-directory tree replacing the flat listing; folder open/closed and per-extension file icons; gitignored + dotfiles dimmed/italic and hidden behind toggles; advanced search over file names or content (`git grep`, with a non-git fallback) with match-case / whole-word / regex toggles, include/exclude globs, and search-in-folder scoping; git-status dots; full-width mobile drawer.
- **File writes (sub-project B / #111), off by default.** New file / new folder / rename / duplicate / delete (permanent, with confirmation) / download (≤5 MiB), gated by a new `files.writeEnabled` config flag (default `false`). Download is a read and is not gated. All writes reuse the `WorkspaceFs` containment choke point (new `resolveParent()` for not-yet-existing targets); the workspace root cannot be renamed/duplicated/deleted.

### Security

- **Search ReDoS / runaway-subprocess hardening (#112).** Every `git` subprocess now runs under a 10s timeout + SIGKILL; the non-git content fallback routes through `git grep --no-index` (a killable, timeout-bounded engine) so no user-supplied regex runs in-process for content search when git is present; the remaining in-process JS walks carry a wall-clock deadline. Closes the event-loop-hang risk from a catastrophic content-search regex.

## [relay 0.9.12-beta.6] - 2026-07-02

A `@ganglion/xacpx-relay` (hub) beta closing the mobile keyboard gap on both the terminal shortcut bar and the chat composer. UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update` (then restart the hub and hard-reload the dashboard).

### Fixed

- **Gap between the terminal shortcut bar and the on-screen keyboard (#109).** The bar's `env(safe-area-inset-bottom)` (iOS home-indicator inset) was dead space while the keyboard was open — the keyboard already covers the home indicator. The inset is now dropped when the keyboard is open, so the buttons sit flush on it; it still applies when the keyboard is closed.
- **Same gap under the chat composer (#110).** Applied the same treatment to the composer via a shared `useVirtualKeyboardInset()` helper (visualViewport delta, gated on an editable element being focused and a keyboard-sized threshold, so mobile browser chrome never triggers it).

## [relay 0.9.12-beta.5] - 2026-07-02

A `@ganglion/xacpx-relay` (hub) beta hotfix for a mobile terminal layout regression from beta.4. UI-only (bundled `relay-web`). Published to the npm `next` dist-tag. Update with `xacpx-relay update` (then restart the hub and hard-reload the dashboard).

### Fixed

- **Phantom bottom gap under the terminal shortcut bar on mobile (#107).** The beta.4 keyboard-inset (which lifts the shortcut bar above the on-screen keyboard) fired even with the keyboard closed — mobile Safari's persistent bottom toolbar exceeded the old threshold, leaving a permanent padding gap. It now only applies while the terminal is focused and above a keyboard-sized threshold (120px), so browser chrome no longer leaves a phantom inset.

## [relay 0.9.12-beta.4] - 2026-07-02

A `@ganglion/xacpx-relay` (hub) beta with mobile web-terminal fixes. UI-only (bundled `relay-web`); no other package changed. Published to the npm `next` dist-tag. Update with `xacpx-relay update` (then restart the hub and hard-reload the dashboard — the PWA service worker caches it). Note: Chinese/CJK IME input remains broken on mobile — that's an upstream `ghostty-web` limitation and is not addressed here.

### Fixed

- **Shortcut bar hidden behind the on-screen keyboard (#106).** The terminal pane now tracks `visualViewport` and reserves the keyboard's height as padding, so the grid shrinks and both the shortcut bar and the active prompt row stay above the keyboard.
- **Home/End did nothing; PgUp/PgDn behaved oddly (#106).** Home/End now send Ctrl-A/Ctrl-E (emacs beginning/end-of-line, bound by default in zsh/bash where the raw Home/End escape sequences are not). PgUp/PgDn now scroll the viewport one page locally instead of sending escape sequences the shell ignores.
- **No touch scrolling; every tap raised the keyboard (#106).** Dragging now scrolls the terminal viewport; only a deliberate tap focuses and raises the keyboard.

## [relay 0.9.12-beta.3] - 2026-07-02

A `@ganglion/xacpx-relay` (hub) beta hotfix for the web terminal focus ring. UI-only (bundled `relay-web`); no other package changed. Published to the npm `next` dist-tag. Update with `xacpx-relay update` (then restart the hub and hard-reload the dashboard — the PWA service worker caches it).

### Fixed

- **Terminal focus ring not actually suppressed (#105).** The 0.9.12-beta.2 fix only targeted `.term-host :deep(*:focus)` (descendants), but ghostty's `open()` makes the host element itself the focusable surface (`tabindex` + `contenteditable`), so the browser's default focus ring drew on the host — which a descendant-only selector never matches. Now suppressed on the host element directly (plus `box-shadow` for ring-style focus).

## [relay 0.9.12-beta.2] - 2026-07-02

A `@ganglion/xacpx-relay` (hub) beta shipping a web-terminal polish pass. UI-only — the dashboard (`@ganglion/xacpx-relay-web`, bundled into this package) is the only thing that changed; core, `relay-protocol`, and `channel-relay` are unchanged and need no republish. Published to the npm `next` dist-tag. Update with `xacpx-relay update` or `npm i -g @ganglion/xacpx-relay@next`.

### Changed

- **Web terminal polish (#104).** Suppressed the browser focus ring drawn around the terminal canvas. Matched the terminal background/foreground to the app design tokens (`--c-bg`/`--c-fg`) and centered the grid so the integer-cell fit remainder no longer shows a black seam on the right/bottom; recolors live on light/dark switch.

### Added

- **Richer terminal shortcut bar (#104).** Sticky Alt (ESC/Meta prefix) and Shift (upcase, `Shift+Tab` reverse-tab, xterm-modified arrows) modifiers alongside the existing sticky Ctrl; plus Home/End/PgUp/PgDn/Ins/Enter keys and a Copy button (selection → clipboard).

## [0.17.0-beta.1] - 2026-07-01

A `@ganglion/xacpx` (core) beta adding a non-blocking composer with a server-authoritative message queue, and reworking the web terminal into a center overlay. Published to the npm `next` dist-tag with `@ganglion/xacpx-relay` 0.9.12-beta.1 and `@ganglion/xacpx-channel-relay` 0.3.3-beta.1; `@ganglion/xacpx-relay-protocol` 0.1.8 ships stable (additive wire types). Install with `npm i -g @ganglion/xacpx@next`.

### Added

- **Non-blocking send + server-authoritative message queue (#103).** While the agent is working you can keep typing and sending — the send button no longer flips to "Stop". Messages sent mid-turn are enqueued on the server (FIFO) and drained automatically when the current turn finishes, with no parallel turns (a synchronous drain bracket hands turn N off to N+1). The relay-web dashboard renders a queue strip of the pending messages with per-item cancel, and a queued message is persisted into the transcript at enqueue time so it shows immediately. Stop (Esc, or the working HUD) now cancels only the in-flight turn and leaves the queue intact. New wire surface: a `queue-updated` control event (replace-latest snapshot of pending items) and a `control.queue.cancel` RPC, both plumbed through the hub's chat-scoped allowlist and the connector.

### Changed

- **Web terminal moved to a center overlay (#102).** The remote-instance terminal shipped in 0.17.0-beta.0 as a right-panel tab now opens as a center overlay toggled from the top bar. It gains a mobile shortcut bar (paste + arrow keys), sticky-Ctrl for control sequences, a lazily-loaded JetBrains Mono Nerd Font (via the jsdmirror CDN), and fit-to-container sizing derived from the rendered canvas cell metrics (fixing the fixed-80-column overflow). Still disabled by default (`terminal.enabled`).

## [0.17.0-beta.0] - 2026-07-01

A `@ganglion/xacpx` (core) beta introducing the web terminal. Published to the npm `next` dist-tag with `@ganglion/xacpx-relay` 0.9.12-beta.0 and `@ganglion/xacpx-channel-relay` 0.3.3-beta.0; `@ganglion/xacpx-relay-protocol` 0.1.7 ships stable (additive wire types). Install with `npm i -g @ganglion/xacpx@next`.

### Added

- **Remote instance terminal in the web dashboard (opt-in).** The relay-web dashboard gains a `Terminal` tab in the right panel: open a real interactive shell (rendered with `ghostty-web`) on the selected session's instance, with bytes streamed live over the existing relay link. Keystrokes/resize/close travel up a new ordered `/ws` fast path; PTY output streams down the existing control-event channel; `control.terminal.create` opens the PTY. **Disabled by default** — set `terminal.enabled: true` in the instance config to allow it. macOS/Linux only. The shell opens in the session's workspace cwd with secrets scrubbed from its environment, and is reaped after 15 min of no user input. Every upstream frame is authorized against instance ownership; there is no command/path allowlist (the trust boundary is the hub login, which already grants agent-driven code execution).

### Fixed

- **The `channel-relay` package now builds under the package-level typechecker.** The connector's inbound-event closure lost a guard narrowing that `tsc --noEmit` at the repo root did not catch but `build:packages` did.

## [0.16.0] - 2026-06-30

A `@ganglion/xacpx` (core) release. Ships alongside channel-feishu 0.6.0 (below).

### Added

- **Public plugin-api types for the usage and plan side-channels (#99).** `plugin-api` now re-exports `PromptUsage` / `UsageBreakdown` / `UsageCost` and `AgentCommand` (from the transport layer) plus `PlanEntry` / `PlanEntryStatus` (from the channel layer). These were already delivered to channel plugins via the `chat()` callbacks (`onUsage` / `onPlan` / `onCommands`); exporting the types lets out-of-tree channel packages type those callbacks against the public contract instead of reaching into internals. Purely additive — no runtime change.

## [channel-feishu 0.6.0] - 2026-06-30

A `@ganglion/xacpx-channel-feishu` release. Requires core's new plugin-api type exports (0.16.0 above).

### Added

- **Context-usage footer on the streaming card (#99).** The Feishu streaming card now consumes the `onUsage` side-channel and renders a compact footer segment with the per-turn token breakdown and context-window fill, e.g. `↑1.2k · ↓800 · ctx 12k/200k 6%`. Each piece degrades independently — agents that omit the token breakdown (codex) still get the context percentage. The percent is clamped to 100% and token counts roll over cleanly (`999_999 → 1m`).
- **Live plan/todo panel on the streaming card (#99).** The card now consumes the `onPlan` side-channel and renders the agent's live plan as an expanded collapsible panel above the tool panel, with per-item status icons (✅/⏳/⬜), struck-through completed items, a `done/total` header, and a 30-row cap. The list is replaced on each update (matching ACP `plan` semantics), not appended.

### Changed

- Usage and plan changes take the full `card.update` path rather than the `streaming_content` element-content fast-path, since the footer and panels are not part of that streamed element.

## [0.15.5] - 2026-06-30

A `@ganglion/xacpx` (core) release. Ships alongside relay-protocol 0.1.6, relay hub 0.9.11, and channel-relay 0.3.2 (below) — together these complete the per-session **display-name / rename** feature end-to-end.

### Added

- **Per-session display names (#93, core side).** Sessions can carry a cosmetic `display_name` distinct from their alias. `SessionService.setSessionDisplayName` persists it and `listSessions` surfaces it on `ControlSessionInfo.displayName`, so the relay dashboard can rename a session without touching its alias/transport identity. (The wire field, connector dispatch, and web UI ship in relay-protocol 0.1.6 / channel-relay 0.3.2 / relay hub 0.9.11.)
- **Archive frees the warm acpx queue-owner process (#96).** Since acpx v0.10, `sessions close` kills the queue-owner + agent processes **and** marks the record closed — so a closed session can't be reopened by name and its history is lost. Archiving now instead reaps only the warm queue-owner process via a new `freeWarmProcess` transport op (acpx-cli + bridge), leaving the session record open so a later restore resumes it losslessly and repeatably.
- **acpx-cli transport streams `onUsage` / `onCommands` (#98).** The acpx-cli transport now forwards the context-usage meter (`usage_update`) and agent-advertised slash commands (`available_commands_update`) to the prompt streaming callbacks, reaching parity with the acpx-bridge transport. Users configured with `transport.type: "acpx-cli"` now get the dashboard context bar and `/` command hints (previously bridge-only). Malformed frames, zero/negative context size, and empty command lists are handled defensively.

### Fixed

- **`/clear` no longer dumps chat-style progress into the web chat pane (#94).** On the control channel (relay-web), `/clear` ran session-reset through the chat reply path, streaming the mobile-oriented "🚀 Starting codex… (waited Ns)" progress pings into the web conversation as an assistant message. The control channel is GUI-first, so reset now suppresses those pings there; the clean "Session … has been reset" confirmation is still returned and the sidebar refreshes via `sessions-changed`. Other channels keep the live progress feedback.

## [relay 0.9.11] - 2026-06-30

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core is released as 0.15.5, relay-protocol as 0.1.6, channel-relay as 0.3.2.

### Added

- **Rename a session from the dashboard (#93).** A session can be given a display name via an inline rename in the sidebar menu (and the command palette); the chat header shows the display name. Backed by the new `sessionsRename` RPC and `SessionDto.displayName` (relay-protocol 0.1.6) and the connector dispatch (channel-relay 0.3.2). The alias/transport identity is untouched.

### Changed

- **Decluttered the session row and conversation avatar (#95).** The agent brand glyph now sits **before** the session name (was trailing). The "archived" text badge is gone — archived state reads from the greyed-out name (with a visually-hidden label so it's still announced to screen readers). The "native" session marker is now a compact link glyph instead of a text badge. In the conversation list, the agent avatar dropped its rounded border + surface frame now that the brand tile fills the box.

## [relay-protocol 0.1.6] - 2026-06-30

A `@ganglion/xacpx-relay-protocol` release.

### Added

- **`SessionDto.displayName` + the `sessionsRename` RPC (#93)** — the wire surface for renaming a session to a cosmetic display name, consumed by the relay hub dashboard and dispatched by the connector.

## [channel-relay 0.3.2] - 2026-06-30

A `@ganglion/xacpx-channel-relay` (connector) release.

### Added

- **Dispatch `control.sessions.rename` to `setSessionDisplayName` (#93)** — the connector now routes the dashboard's rename RPC to the core session service, completing the display-name feature's control path.

## [relay 0.9.10] - 2026-06-29

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core, `relay-protocol` (republished as 0.1.5 below), and `channel-relay` are otherwise unchanged.

### Added

- **Native sessions are badged in the sidebar (#89).** A logical session attached to an existing agent-side rollout (e.g. a resumed codex session) now shows a small "native" badge in the session list, distinguishing it from a session freshly created via New Session. The badge is driven by the `SessionDto.native` flag the core control service populates (shipped in core 0.15.4) and appears immediately on an optimistic native attach.

### Fixed

- **The agent avatar fills its box in the conversation list (#92).** The `@lobehub` brand marks are full-viewBox tile glyphs (e.g. codex is a white rounded square), so rendering one at a fixed inset size left it looking small and visually off-center inside the avatar box. The conversation list's assistant and live-streaming avatars now let the brand tile bleed to the box edges (clipped to the rounded border) so it reads as a proper app icon; the generic line-art fallback stays inset.
- **Tool-card chevron no longer shrinks on long titles (#87).** A long tool-call title could squeeze the disclosure chevron; it now keeps its size.

## [relay-protocol 0.1.5] - 2026-06-29

A `@ganglion/xacpx-relay-protocol` release catching the published wire types up to fields already shipping on the wire via core and the hub.

### Added

- **`SessionDto.native`** — marks a logical session attached to an existing agent-side (native) rollout; omitted for fresh sessions (#89).
- **`SessionDto.agentCommand`** — the agent adapter command a session actually runs, so the web can avoid seeding a new session's model picker from a session on a different adapter version (#84).
- **`SessionUsageSnapshotDto` / `SessionCommandsSnapshotDto`** — the per-session context-usage meter and advertised slash-command list retained for a reconnecting web client, so the context bar and `/` composer hints survive a page refresh.

## [0.15.4] - 2026-06-29

A `@ganglion/xacpx` (core) release.

### Fixed

- **`/clear` now resets the session from the relay-web chat box (#90, #91).** The control channel is GUI-first: relay-web forwards any slash command the user types verbatim to the agent, since the dashboard owns those actions. But `/clear` (and `/session reset`) had no GUI entry, and codex/ACP agents don't interpret `/clear` themselves — so it was sent to the agent as inert text and silently no-opped. `session.reset` is now exempt from the control-channel passthrough and handled by xacpx like in every other channel: it recreates the transport session and, for a native (agent-side) session, reads back the fresh rollout id and re-binds it so the session **stays native** across the reset. Other slash commands still pass through. The reset rebuilds the transport session mid-turn but emits no event of its own, so the control prompt path now compares the session's `transportSession` before/after the turn and emits `sessions-changed` when it moved — mirroring the existing archived-badge refresh — so the dashboard row reflects the new transport / native binding instead of going stale.
- **Agent-command resolution tolerates non-normalized session cwds (#88).** The acpx session index matched a session's recorded `cwd` against the resolved target with a raw string compare, so an equivalent-but-unnormalized path (e.g. a trailing slash or `..` segment) failed to match and dropped the resolved adapter command. The comparison now normalizes both sides with `resolve()` before comparing.

### Added

- **`SessionDto.native` marks agent-side sessions over the wire (#89).** The control service now sets `native: true` on a logical session whose `source` is `agent-side` (i.e. attached to an existing agent rollout, such as a resumed codex session), and the relay-protocol `SessionDto` carries the flag through to structured consumers. The relay-web dashboard uses it to badge native sessions in the sidebar (fresh xacpx-created sessions omit the flag).

## [relay 0.9.9] - 2026-06-26

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases.

### Added

- **Optimistic background session creation.** Creating a session blocks on a cold agent start (often 10–40s), and the New-Session dialog used to await that RPC behind a disabled "Creating…" button — a frozen modal with no progress and no way out. The dialog now inserts a "creating" row and closes immediately while creation runs in the background; the view switches straight to the new session and shows a booting pane (spinner, "Starting <agent>… Ns" live clock, "first start can take 10–40s" reassurance, and a Cancel), and the sidebar row carries a spinner glyph. On success the real session row swaps in; a gateway timeout (504) leaves the booting row until `sessions-changed` lands; a hard failure flips the pane to a dismissible error. Creating a session also now switches to it immediately (previously the dialog only closed).

### Fixed

- **Duplicate session aliases no longer fail silently.** Typing an alias that collides with an existing session now shows an "alias already exists" error in the dialog up front (before any agent/workspace side effects) and keeps the dialog open, instead of firing a doomed create RPC whose rejection was swallowed while the UI switched onto the wrong (existing) session.
- **Deleting the active session clears the view.** Deleting the session you're viewing now drops back to the empty "no session" state instead of leaving a stale selection pointed at a session that no longer exists. Deleting a non-active session leaves the current selection untouched.
- **A failed tool no longer prints its error twice.** A failed command echoes its stderr in the tool card's output body (with a nonzero exit and a red border); the separate red error banner repeated the same text. The banner is now suppressed when the error is already visible in the detail body, and still shown when it isn't (e.g. a diff/write failure).
- **The agent brand icon is centered in its box.** The `@lobehub` brand SVGs ship at a `1em` intrinsic size and the fill rule sat on the wrong wrapper, so the mark rendered off-center (most visible on the chat avatar). It now fills and centers its box deterministically.
- **Chat error banner and failed-send styling.** The chat error banner is now a contained rounded card with an icon and a scrollable body (so a long message — e.g. a not-advertised-model list with every available model — no longer floods the pane as an unbounded red wall) and an icon dismiss button. A failed user send drops the harsh full red ring for a soft danger-tinted bubble, an alert icon on "Failed to send", and a clear pill "Resend" button.

## [0.15.3] - 2026-06-26

A `@ganglion/xacpx` (core) release.

### Fixed

- **Session creation tolerates a `--model` the agent's adapter doesn't advertise (#84).** Different agent adapters format model ids differently — the two codex-acp adapters disagree on the reasoning-effort suffix (`gpt-5.5[high]` vs `gpt-5.5/high`) — so a model id valid under one adapter is rejected by another, and acpx hard-failed session creation when a `--model` (or a replayed saved model) wasn't advertised. The acpx-cli and bridge transports now recognize that specific not-advertised-model error and retry creation **without** the model, falling back to the adapter's default, so a stale / cross-adapter / mistyped model override can never make a session uncreatable. The control service also records each session's resolved adapter command on `SessionDto.agentCommand`, which the relay dashboard uses to avoid seeding a new session's model picker from a session running a different adapter (the dashboard side shipped in relay 0.9.8).

## [relay 0.9.8] - 2026-06-26

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases.

### Added

- **Agent brand icons in the dashboard.** The chat assistant avatar and the sidebar session-list badge now show each agent's brand mark by acpx driver (codex / claude / gemini / copilot / cursor / qwen / kimi / opencode / …) via `@lobehub/icons-static-svg`, replacing the generic robot avatar and the text agent badge — the latter saves horizontal space in the session list. Drivers with no brand mark fall back to the generic glyph; the agent name stays available on hover. The instance's configured agents are now fetched alongside its session list (previously only when a create/manage dialog opened), so the icons resolve in the normal login → browse → chat flow.

### Fixed

- **Composer `/` command hints survive a page refresh.** Agents advertise their slash commands (e.g. Codex's `/compact`) once at session start via the ACP `available_commands_update` frame. The hub broadcast this live but didn't retain it, so a refresh emptied the composer's `/` autocomplete until the next advertisement. The hub now retains the latest command list per session (replace-latest, cleared when the instance goes offline) and serves it in the `GET /api/active-turns` reconnect snapshot; the dashboard seeds the hints from that snapshot on load — mirroring the context-usage retention added in 0.9.7.
- **Slash-command menu floats above the composer instead of growing it.** The autocomplete list rendered in normal flow inside the composer card, so opening it pushed the textarea down. It is now anchored above the input.
- **The Changes tab auto-loads the diff when switching sessions.** With the right-rail Changes tab active, switching sessions cleared the loaded diff but left the "no diff loaded" placeholder until a manual refresh — the diff only reloaded when the tab value changed, which a same-tab session switch doesn't trigger. Switching sessions while the Changes tab is active now reloads the diff for the new workspace automatically.
- **New-Session model picker no longer seeds suggestions from a mismatched adapter (dashboard portion of #84).** The picker reuses a same-agent + workspace session's advertised model ids, but different adapter versions of one agent advertise ids in incompatible formats (e.g. codex `gpt-5.5[high]` vs `gpt-5.5/high`), so reusing across adapters could propose an id the new session's adapter rejects. The picker now reuses suggestions only when the live candidate sessions share one adapter (archived ones ignored), suppressing them to a free-text default when adapters visibly diverge. It reads a new `SessionDto.agentCommand` field that the **core** side of #84 populates — until a core release ships that field it is absent and the gate is inert (current behavior); the transport's drop-the-rejected-`--model` fallback remains the actual guarantee a bad pick can't break session creation.

## [0.15.2] - 2026-06-25

A `@ganglion/xacpx` (core) release.

### Fixed

- **Codex subagent threads no longer leak into the native session list.** Codex's native `spawn_agent` runs subagents as their own threads, which show up in `acpx codex sessions list` next to real user sessions — they fork the parent's cwd (so the cwd filter doesn't exclude them) and acpx's list JSON drops the `parentThreadId`/source that would tell them apart. The transport now resolves each listed session against Codex's rollout store (`$CODEX_HOME/sessions/**/rollout-*.jsonl`) and hides threads whose `session_meta.source` is a subagent, gated to the codex driver (covers custom-named agents). Fail-open: any missing/unreadable/unparseable rollout leaves the session visible, so a Codex format change degrades to "shows a phantom session", never "hides a real one". The native-session handler also follows `nextCursor` past fully-filtered pages so a page of only subagents doesn't surface as "no sessions found".

## [relay 0.9.7] - 2026-06-25

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core, `relay-protocol`, and `channel-relay` are released separately.

### Added

- **New XACPX brand logo.** The dashboard mark is now the XACPX "X" — a green arc-bottom chevron over two splayed blue legs — replacing the gradient-stroke X. Applied across the header wordmark, the SVG favicon, the Safari pinned-tab mask, and the regenerated PWA / Apple-touch icon set.

### Fixed

- **Context-usage meter survives a page refresh.** The usage bar was driven only by live `turn-usage` events held in the web store's memory, so a refresh cleared it until the next turn. The hub now retains the latest usage per session (replace-latest, surviving turn-finished, cleared when the instance goes offline) and serves it in the `GET /api/active-turns` reconnect snapshot; the dashboard seeds the meter from that snapshot on load.

## [channel-relay 0.3.1] - 2026-06-25

A `@ganglion/xacpx-channel-relay` connector release.

### Fixed

- **Codex search/command/read tool steps now show their output in the dashboard.** Codex (codex-acp) routes execute/search/read through a terminal: the `tool_call` content is a bare `[{type:"terminal",…}]` block (no inline text) and the result lands in `rawOutput.formatted_output` (with exit status in `rawOutput.exit_code`), not `stdout`/`text` or a content block. The presentation mapper only checked `stdout`/`text`/content blocks, so every Codex terminal-backed step rendered its title with an empty body — only `edit` steps (which carry a `diff` block) showed detail. `formatted_output` is now a first-class output source across execute/search/read/generic/error, and `exit_code` is read alongside `exitCode`. Other agents (stdout/text/content-block shapes) and `edit` diffs are unchanged.

## [relay 0.9.6] - 2026-06-25

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core, `relay-protocol`, and `channel-relay` are released separately.

### Fixed

- **Session-row swipe no longer sticks after a desktop mouse drag.** On a wide/desktop layout, dragging a session row left with the mouse and releasing left the row stuck mid-drag — the gesture could miss its `pointerup` (released outside the row), and a mouse could start the swipe at all even though it's a touch affordance. The InstanceTree session-row swipe is now restricted to touch/pen pointers, and `useSwipeActions` hardens the pointer lifecycle (sets/releases pointer capture and ends the gesture on a `buttons===0` fallback) so a missed `pointerup` still terminates cleanly.

## [relay 0.9.5] - 2026-06-25

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Mobile/PWA layout fixes. Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases.

### Fixed

- **The scheduled-task time field no longer overflows its container on iOS.** Mobile Safari gives `<input type="datetime-local">` an intrinsic minimum content width that ignores `width: 100%`, so the 时间 field spilled past the composer's rounded border. `-webkit-appearance` is now reset for date/time inputs — scoped to iOS Safari via `@supports (-webkit-touch-callout: none)` so the desktop native picker chrome is untouched — plus `min-width: 0` so the field honors its container.
- **File viewer wastes less horizontal space on narrow screens.** The Shiki line-number gutter, code indent, and block padding together pushed code ~4.25rem off the left edge — ~18% of a phone's width. The gutter (2.75→2.25rem), indent (3.25→2.75rem), and padding (1→0.75rem) are tightened; 4-digit line numbers (up to the 5000-line highlight limit) still fit.
- **File viewer back button no longer wraps to two lines.** With a long file path open, the Back button (文件 / 返回) had no width floor and got squeezed until its label wrapped vertically. It now keeps its width (`shrink-0` + `whitespace-nowrap`).

## [relay 0.9.4] - 2026-06-24

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Dashboard polish. Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases.

### Fixed

- **Header context chips stay readable under long branch names.** The chip row truncated every chip proportionally, so a long branch name could starve the agent chip down to a single letter (`codex` → `c…`). The strip now scrolls horizontally (chips at full width, hidden scrollbar) so long workspace/branch names are fully readable via swipe — `title` tooltips don't fire on touch.
- **Consistent model + reasoning-effort label.** The composer's model chip is normalized for display so a known reasoning-effort suffix always reads as `model/effort` (e.g. `gpt-5.5[high]` → `gpt-5.5/high`), regardless of which adapter version advertised it. Display only — the exact agent-advertised id is still sent on selection, and non-effort bracket variants (e.g. `claude-opus-4-8[1m]`) are left untouched.
- **Composer sits flush above the iOS home indicator in the installed PWA.** Following the `0.9.3` de-stacking fix, the composer still floated an extra ~12px above the home-indicator safe area; that padding is removed so the composer sits flush at the safe-area top like native input bars.

## [relay 0.9.3] - 2026-06-24

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Reworks the dashboard's "Changes" panel and file/diff viewer. Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases.

### Fixed

- **Non-ASCII filenames in the Changes panel are no longer garbled, and clicking them works.** The control layer listed git status with plain `git status --porcelain`, which octal-escapes and quotes non-ASCII paths (e.g. `"\351\246\226…"`); that escaped string was sent to the dashboard, so the file list showed garbage and the single-file diff lookup (`git diff -- <path>`) matched nothing → a "not found"/empty diff. Git status is now read with `-c core.quotePath=false … --porcelain -z` and parsed on NUL, so paths like `src/首页.ts` round-trip verbatim. This also repairs the Files-tab status badges, which keyed off the same path map.
- **Untracked files now show their contents as a diff.** `git diff [HEAD]` ignores untracked files, so clicking one in the Changes panel showed an empty diff. Untracked single-file diffs are now synthesized via `git diff --no-index` so they render as all-additions.
- **The composer no longer leaves an oversized gap above the iOS home indicator in the installed PWA.** The home-indicator safe-area inset was applied on both the composer wrapper and the form, stacking into ~62px of bottom space; it's now applied once via `max(1rem, env(safe-area-inset-bottom))` on the wrapper (~46px on a notch PWA; desktop spacing unchanged).

### Added

- **The Changes panel groups files into Staged / Changes / Untracked** (collapsible, state persisted), with a status glyph, a muted directory prefix + basename, and a full-path tooltip so long paths are no longer truncated without recourse.
- **Syntax-highlighted file viewer.** Viewing a file now renders with Shiki (lazy-loaded, JavaScript regex engine — no WASM, dual light/dark themes via CSS variables), with a plain fallback for very large files. The highlighter ships as a lazy chunk, so the initial dashboard bundle is unchanged.
- **Structured diff viewer.** Single-file diffs render as tinted rows with separate old/new line-number columns, a +/- gutter, and hunk separators (diffs are intentionally not syntax-highlighted), replacing the previous flat colored `<pre>`.

## [0.15.1] - 2026-06-23

A core (`@ganglion/xacpx`) patch release. No `relay` / `relay-protocol` / `channel-relay` changes.

### Fixed

- **The dashboard's "archived" badge clears when a message restores the session.** Sending a message to an archived session restores it server-side (the `archived` flag is cleared), but that happened via `useSession`, which emits no event — so the relay sidebar kept showing a stale "archived" badge on the row until an unrelated refresh. The control layer now detects the restore-on-message transition and emits a `sessions-changed` event (only when the session was actually archived), which the dashboard already handles by re-fetching the session list. The explicit unarchive (undo) action was unaffected; only the restore-on-message path missed the event.

## [relay 0.9.2] - 2026-06-23

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Ships the resizable dashboard right panel. Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases.

### Added

- **Resizable right panel (desktop).** Drag the left edge of the tasks/files panel to set its width; the choice persists across reloads. Width is clamped to a sensible range and capped to half the viewport so it can't crowd out the conversation. Desktop only — on mobile the panel stays the fixed-width off-canvas drawer, and the drag handle is inert.

## [0.15.0] - 2026-06-23

A core (`@ganglion/xacpx`) release fixing session archive/restore so re-prompting an archived session continues the same conversation. No `relay` / `relay-protocol` / `channel-relay` changes (the dashboard's resizable right panel from this cycle ships in an upcoming `relay` release).

### Changed

- **Archiving a session now keeps it resumable.** Archiving previously ran `acpx sessions close` on the unshared transport, which marks the acpx record `closed`; acpx excludes closed records from name lookup, so a restored session could only be recreated fresh — losing all agent context and history. Archive now only cancels any in-flight turn and leaves the acpx session alive, so re-prompting (from the dashboard or WeChat) resumes the same conversation with full context + history, repeatably (archive → restore → archive → restore). The warm queue-owner process is no longer freed instantly on archive; it idles out via acpx's TTL exactly like any other inactive session (acpx has no "free the process but keep the record resumable" primitive, so resumability is preferred over instant reclamation).

### Fixed

- **Re-prompting an archived session no longer errors with "session unavailable / re-run /session new".** Restore-on-message un-archived the logical session but never recreated the transport session that archive had torn down, so the next prompt threw "No acpx session found". The chat path now recreates a genuinely-missing transport session before prompting (only when actually gone, so a live shared transport is never disturbed); combined with the archive change above, the normal path resumes the existing session instead. A recreated session starts fresh; sessions archived under the previous close-on-archive build lose their prior history on first restore.

## [relay 0.9.1] - 2026-06-23

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Delivers the dashboard half of the workspace-propagation fix and drops blank reasoning blocks. Pairs with core `0.14.1` and `relay-protocol` `0.1.4`.

### Fixed

- **Workspaces added from the terminal appear in the dashboard without a manual refresh.** The dashboard now handles the new `workspaces-changed` control event (emitted by core ≥0.14.1 when `xacpx workspace add` / `/config` changes the workspace set) and re-fetches the workspace list. Backed by a new `workspaces-changed` variant in `relay-protocol` `0.1.4`, whitelisted in the web event validator.
- **Blank reasoning panels no longer render.** Some models (e.g. glm-5.2) stream empty / whitespace-only thought deltas; the dashboard no longer opens an empty reasoning ("推理") block for them — across the live, persisted, and native-history-import paths — while internal whitespace between real chunks is preserved.

## [0.14.1] - 2026-06-23

A core (`@ganglion/xacpx`) patch release: four fixes validated against a live relay instance. No `relay` / `relay-protocol` / `channel-relay` changes.

### Fixed

- **Tool blocks show the operation and its diff again.** ACP `tool_call_update` frames are *partial* — each carries only the fields that changed, and the terminal (completed) frame sets just `status` + `rawOutput`, omitting `kind`/`title`/`content`. The structured tool-event path built a standalone event per frame, so downstream (last-write-wins by `toolCallId`) the sparse terminal frame clobbered the rich one, leaving a generic `Tool` / `other` step with no title and no diff in the dashboard. The transport now accumulates merged tool-call state per `toolCallId` (present, non-empty fields override; absent/empty fields keep the prior value), so the edit title and diff survive. The legacy inline-text rendering (weixin/yuanbao verbose) is untouched, and Feishu cards are unchanged.
- **The coordinator no longer prefixes every message with a "latest user message" label.** `buildCoordinatorPrompt` runs on every turn and unconditionally labelled the user's text; in a plain session with no orchestration context this leaked as `用户最新消息：` on every message. The label is now added only when orchestration context (pending results, blockers, an active human-question package) precedes it; otherwise the message is sent verbatim.
- **Terminal `xacpx workspace add` reaches a running daemon.** `workspace add` is a separate CLI process that only writes `config.json`; the daemon held a stale in-memory copy, so the control API (and thus the relay dashboard) served the old workspace list until a restart. The daemon now watches the config file's directory (safe across the atomic temp+rename write) and reloads on change, emitting a `workspaces-changed` control event when the workspace set actually changes. (The dashboard's auto-refresh on that event also needs an upcoming `relay` release; until then a manual refresh reflects the change immediately once the daemon has reloaded.)
- **`xacpx channel add relay` is discoverable.** The relay connector (`@ganglion/xacpx-channel-relay`) is now listed by `xacpx plugin known`, and adding the `relay` channel without the plugin installed prints the exact `xacpx plugin add …` command instead of a bare "unknown channel type" error.

## [relay 0.9.0] - 2026-06-23

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard). Core, `relay-protocol`, and `channel-relay` are unchanged since their previous releases. Brings a redesigned login, mobile edge-swipe drawers, and timely PWA updates.

### Added

- **Redesigned login.** The token-entry screen is now a terminal-window card: a `xacpx-relay add token` command line with a copy button, a show/hide token field, and a bracketed-prompt sign-in action, with a brand glow and a green focus ring.
- **Mobile edge-swipe drawers.** On the dashboard, swipe right from the left screen edge to open the instances drawer and swipe left from the right edge to open the tasks/files drawer; when a drawer is open, swipe back across the backdrop to close it. Gated to the mobile layout and guarded against vertical-scroll and multi-touch misfires.

### Fixed

- **Timely PWA updates.** The dashboard now polls for a new service worker (every 60s and on tab focus) and `skipWaiting` activates it immediately, so a deploy reaches open clients without a manual hard refresh. The hub also serves hashed `/assets/*` as `immutable` and the app shell as `no-cache`, so the shell is always revalidated while fingerprinted assets stay cacheable.

## [0.14.0] - 2026-06-22

Brings **message attachments** (images & files) and **agent slash-command** awareness through the core, plus richer usage telemetry. Pairs with the `relay` / `relay-protocol` / `channel-relay` releases below.

### Added

- **Attachment uploads.** A new `UploadStore` writes attachment bytes into a sandboxed per-upload temp dir under `~/.xacpx/runtime/uploads/`, with a 10 MiB size cap and a 24h TTL that is now swept hourly (not only at startup). The `control.uploadFile` RPC saves bytes and returns a reference that `control.prompt` forwards as prompt media into `agent.chat`.
- **Usage cost & token breakdown.** The transport parses acpx `usage_update` frames for cost and token breakdown and threads them through the router and bridge, so consumers (e.g. the relay dashboard) can render a cost/usage meter.
- **Agent available-commands.** The transport parses acpx `available_commands_update` frames and threads the per-session slash-command catalog through the router and bridge.
- Bundled **acpx 0.11.0** (the source of the usage cost/breakdown frames).

### Fixed

- **Prompt media is constrained to the upload sandbox.** `control.prompt` media refs whose resolved `filePath` escapes the `UploadStore` root are dropped, so a caller cannot point the agent at an arbitrary absolute path (defense-in-depth around the two-phase upload). The store is only touched when a turn actually carries media.
- `UploadStore.save` rejects oversized payloads before decoding the base64 into memory.

## [relay 0.8.0] - 2026-06-22

A `@ganglion/xacpx-relay` release (the hub bundles the `@ganglion/xacpx-relay-web` dashboard; core is the `0.14.0` entry above). Brings message attachments and a richer dashboard. Supersedes the unreleased 0.7.0 (version surfaces — see entry below), which it includes.

### Added

- **Message attachments in the dashboard.** Attach images & files from the composer (attach button, paste, drag-and-drop), with client-side image downscaling for previews, pending chips, and inline rendering of sent attachments. Metadata + preview are persisted so attachments re-display in history.
- **Usage cost & token-breakdown popover** on the dashboard usage meter.
- **Agent slash-command autocomplete** in the composer, backed by per-session command catalogs.
- **Tabbed instance-manage dialog** with bounded lists, a filter, a collapsible add-form, and accessibility (tablist roles, roving tabindex, arrow-key navigation).
- **Swipe-to-reveal session-row actions** (archive / delete) that follow the finger, with taller rows.

### Changed

- Working-status word cycling slowed from ~4s to ~10s.

### Fixed

- **Pre-buffer upload guard.** `/api/instances/:id/rpc` rejects oversized bodies by `Content-Length` before reading/parsing them into memory (closes an authenticated memory-pressure DoS); the precise per-upload decoded-size check still bounds uploads.
- **Bounded attachment persistence.** Persisted attachments are capped at 5/message, `filename`/`mimeType` are truncated, and `previewUrl` is capped & validated (closes a storage-bloat DoS).
- **Chat-scoped `session archive` / `unarchive` RPCs** (previously crashed with an undefined chatKey).
- Dashboard fixes: attachment-rejection feedback, the ⋯ menu no longer clipped by the swipe overflow, notch safe-area on the Settings route, and EXIF-aware attachment thumbnails.

(Also includes the **0.7.0** version surfaces — relay version + update hint in Settings, instance version in the Manage dialog, `GET /api/version`, and `xacpx-relay update [--check]` — see the [relay 0.7.0] entry below.)

## [relay-protocol 0.1.3] - 2026-06-22

Additive wire-protocol types; backward compatible, so existing `^0.1.0` consumers are unaffected.

### Added

- `control.upload` message + attachment ref/metadata types.
- Usage cost & token-breakdown carried over the wire.
- Agent available-commands carried over the wire (with hardened web-side validation and empty-list clears).

## [channel-relay 0.3.0] - 2026-06-22

A `@ganglion/xacpx-channel-relay` connector release.

### Added

- Dispatch `control.upload` to `ControlService.uploadFile`, and carry usage cost/breakdown + agent available-commands across the connector bridge.

## [relay 0.7.0] - 2026-06-22

A `@ganglion/xacpx-relay` release (the hub bundles the dashboard; core is unchanged).

### Added

- **Relay version in Settings.** The Settings page now shows the running hub version and, when a newer `@ganglion/xacpx-relay` is published, an "update available" hint pointing at `xacpx-relay update`. Backed by a new auth-gated `GET /api/version` whose npm lookup is cached (~1h) and failure-tolerant, so the page never blocks on npm.
- **Instance version in the Manage dialog.** The manage-instance dialog shows the connector's reported xacpx core version (falling back to an "unknown" note for pre-version connectors).
- **`xacpx-relay update [--check]`.** Self-updates the hub package via npm (or bun when `PACKAGE_MANAGER=bun`); `--check` reports current vs latest without installing.

## [0.13.0] - 2026-06-21

Adds **session archive** and turns `/session rm` into a **real delete** across every channel. The relay dashboard, protocol, and connector are wired to match — see the `relay` / `relay-protocol` / `channel-relay` entries below.

### Added

- **`/session archive <alias>`** hides a session from the active list without deleting it. Archived sessions are skipped in listings and **auto-restore the moment you send them a prompt** ("restore-on-message"), so archiving is a soft, reversible declutter. Archiving is refused while the session has a running turn.
- **`/session rm <alias>` now performs a real delete.** Previously it only dropped the logical (xacpx-side) session and left the underlying acpx session and its on-disk record/stream files behind. It now closes the acpx session, deletes the acpx record + event-stream files (best-effort), and purges the session's orchestration references. This flows through both transports (acpx-cli and the bridge subprocess).
- Session info / control surfaces now expose an `archived` flag.

### Fixed

- **`transport.preferLocalAgents` was a silent no-op.** The loader validated the flag but never copied it into the runtime config, so `preferLocalAgents: false` had no effect and a host with a native agent CLI (e.g. `opencode`) installed always resolved to the local command. The loader now threads it through.

## [relay 0.6.0] - 2026-06-21

A `@ganglion/xacpx-relay` release (the hub bundles the dashboard `@ganglion/xacpx-relay-web`; core is the `0.13.0` entry above). Brings session archive & delete to the dashboard.

### Added

- **Archive & delete sessions from the dashboard.** A per-session overflow menu plus mobile swipe actions (swipe left to archive, right to delete). Archived sessions are greyed out and sunk to the bottom of the list; archiving shows an undo toast; both actions are disabled while offline. Delete maps to the new core real-delete, and archive/unarchive round-trip through the hub.

## [relay-protocol 0.1.2] - 2026-06-21

### Added

- `sessions.archive` / `sessions.unarchive` request messages and an `archived` field on `SessionDto`, so connectors and the dashboard can drive and reflect session archive state. Additive and backward-compatible — consumers on `^0.1.0` pick this up automatically.

## [channel-relay 0.2.1] - 2026-06-21

### Added

- The relay connector now dispatches `sessions.archive` / `sessions.unarchive` (and the real-delete path) to the core `ControlService`, so the dashboard's archive/delete actions reach the session.

## [relay 0.5.2] - 2026-06-21

A `@ganglion/xacpx-relay` release polishing the installable dashboard for iOS / mobile (the hub bundles the dashboard; core `@ganglion/xacpx` is unchanged).

### Fixed

- **iOS safe-area (notch / home indicator):** installed as a standalone PWA the dashboard ran edge-to-edge, so the top bar sat behind the notch and the composer behind the home indicator. The top bar, the mobile drawers, and the composer now respect `env(safe-area-inset-*)`, and the top bar keeps a full-height control row below the inset. The mobile viewport also gains `interactive-widget=resizes-content` so the keyboard resizes the layout instead of overlaying the composer.
- **Home Screen icon white border:** the generated icons carried a thin transparent edge margin that iOS composited onto white. Icons are now flattened to opaque, full-bleed brand tiles (declared `any`, not maskable — a maskable icon makes iOS shrink the tile into the safe zone), with a full-bleed `apple-touch-icon`.

### Added

- SVG favicon (`icon.svg`) and a Safari pinned-tab `mask-icon.svg`.
- A cross-platform icon-regeneration tool (`scripts/finalize-icons.mjs`, `node:zlib` only — no Python or macOS `sips`).

## [0.12.1] - 2026-06-21

### Fixed

- **`xacpx channel rm <type>` now clears the channel's stored credentials.** Previously it only removed the config entry and left credentials behind — for the relay connector this orphaned `~/.xacpx/relay/credential.json`, so after the hub's database was reset the connector kept presenting the dead credential (`unknown instance or bad credential`) and the dashboard showed no instances, with no CLI path to clear it. `channel rm` now invokes the runtime's destructive `logout()` hook (relay clears its credential; WeChat clears its login) so a later re-add re-pairs cleanly. Pass `--keep-credentials` to remove only the config entry.

## [relay 0.5.1] - 2026-06-20

### Fixed

- **Login screen pointed at a non-existent command:** the dashboard login hint told users to paste the access token from `xacpx-relay user new`, but the relay CLI has no such command. Corrected to `xacpx-relay add token` (the actual token command). A regression test now asserts the hint references the real command.

## [relay 0.5.0] - 2026-06-20

A `@ganglion/xacpx-relay` hub release (core `@ganglion/xacpx` unchanged). The hub bundles the dashboard, so this ships the relay-web change below.

### Added

- **The dashboard is now an installable PWA (`@ganglion/xacpx-relay-web`):** a web app manifest, brand icon set (blue/green "X", including a purpose-built maskable variant), and a Workbox service worker registered from `main.ts`. You can install the dashboard to the home screen / as a standalone window, and the app shell (JS/CSS/fonts/icons) is precached for instant repeat loads. It's a WS-backed live console, so the scope is installability + fast loads, **not offline data** — live data still needs the WS reconnect. The service worker uses `autoUpdate` (new versions activate on the next navigation) and a `navigateFallback` denylist so it never shadows the hub's `/api` / `/ws` routes.

  > **Operator note:** service workers and installability require a **secure context** — terminate TLS at your reverse proxy and serve the hub over `https://`. Plain `http://` (LAN IP) will not register the service worker or offer installation. See [docs/relay-deployment.md](docs/relay-deployment.md).

## [0.12.0] - 2026-06-20

A relay-web dashboard wave, plus the core seam that powers a live **context-usage meter**. Released together: core `@ganglion/xacpx` 0.12.0, `@ganglion/xacpx-relay-protocol` 0.1.1, `@ganglion/xacpx-relay` 0.4.0 (the hub bundles the dashboard). The `@ganglion/xacpx-channel-relay` connector is unchanged — it forwards the new event through its existing generic passthrough.

### Added

- **Context-usage meter (core seam → dashboard):** the agent's ACP `usage_update` (tokens currently in context + the model's total context window) is now plumbed end to end. A new `onUsage({used,size})` transport callback is parsed from the stream and threaded through the acpx-bridge protocol, the command router/handlers, and `ControlService`, which emits a new `turn-usage` `ControlEvent` (mirrored in the relay protocol's `ControlEventDto` + web gate). The dashboard composer shows a compact per-session meter (a `%` bar next to the model chip, tiered at 75%/90%), hidden when the agent doesn't report usage (e.g. codex). Verified by a live acpx probe: claude reports it, codex does not.
- **Dashboard internationalization (`@ganglion/xacpx-relay-web`):** full i18n with English + Simplified Chinese catalogs (vue-i18n), auto-detected from the browser with English fallback and a language switcher in Settings → Appearance. Catalog parity is enforced by a test.
- **Rename instances from the dashboard:** a `PATCH /api/instances/:id` (ownership-gated) and a name field in the Manage-instance dialog.
- **Git branch + worktree context in the dashboard:** `WorkspaceFs.gitDiff` now also returns the current branch (or detached state) and worktree context (root path + a linked-worktree flag); the chat header shows the branch and the Files → Changes tab shows a git-context header.

### Changed

- **Right-rail panels scroll internally** instead of stretching the sidebar; pinned headers (search/breadcrumb, change summary, orchestration heading) with a single scroll region each (no more double scrollbars).
- **Sidebar/task polish:** instance rows collapse/expand correctly; the orchestration list is newest-first and capped at 10 with a "+N more" affordance; the scheduled-tasks panel was restyled (icon + count header, create form behind a toggle, dashed empty state).

### Fixed

- The composer no longer white-screens when a `control.session.model.get` reply is malformed — `available` is coerced to an array.
- Header context chips stay on one line and truncate (long branch names no longer overflow the fixed-height header); the dashboard root uses `h-dvh` for a mobile-safe viewport.

## [0.11.0] - 2026-06-13

The **relay hub** release: a self-hosted, multi-tenant remote-control panel for xacpx. Instances dial out over WSS to register; account-holders log in to a three-column web dashboard to cross-manage their instances' sessions — chat, scheduled tasks, and orchestration. The source of truth stays in each xacpx instance; the relay only handles accounts, routing, fan-out, and a display cache. Built and reviewed in five phases; ships the core Control API seam that the `@ganglion/xacpx-channel-relay` connector requires (`minXacpxVersion: 0.11.0`).

### Added

- **Core Control API (`src/control/`):** a typed control surface (`ControlService`) collecting sessions, prompt, scheduler, and orchestration operations plus an `executeCommand` fallback, alongside a structured `ControlEventBus` (turn output/finished, sessions/scheduled/orchestration changed). Injected into channels via the optional `ChannelStartInput.control` field, parallel to the existing command router and sharing the same underlying services. This is the seam structured consumers (the relay connector) build on.
- **`@ganglion/xacpx-relay-protocol`:** a zero-runtime-dependency shared package — a versioned JSON envelope (`{ protocolVersion, kind, id?, type, payload }`), instance↔relay and web↔relay DTOs, and validating type guards. A `protocolVersion` mismatch produces an explicit error rather than a silent downgrade.
- **`@ganglion/xacpx-relay`:** the hub server — SQLite via a `bun:sqlite`/`node:sqlite` adapter (accounts, invites, instances, pairing tokens, web sessions, message cache), scrypt password hashing, a WS instance gateway (credential auth, heartbeat, request/response routing, per-account event fan-out), a Hono HTTP API (login with rate limiting, admin invites, instance pairing, an RPC proxy that stamps `chatKey`/`senderId`/`isOwner` server-side and only forwards `control.*`), cookie-authenticated `/ws`, a retention/GC maintenance loop, and an `xacpx-relay` CLI (`start`/`init-admin`/`token new`) on dual ports (8787 HTTP / 8788 instance WS).
- **`@ganglion/xacpx-channel-relay`:** the xacpx-side connector plugin (channel type `relay`). Pairs with a one-time token, exchanges it for a long-lived instance credential stored at `<xacpx-home>/relay/credential.json` (mode `0600`, never `config.json`), reconnects with exponential backoff, bridges relay RPCs to `ControlService`, and forwards control events. Added via `xacpx channel add relay --url <wss-url> --token <pairing-token>`.
- **`@ganglion/xacpx-relay-web`:** the Vue 3 + Pinia + Tailwind dashboard — login + route guard, a three-column IM layout (instance/session tree, streaming chat with `/command` fallback and cancel, per-session scheduler + orchestration panels), instance-notice toasts, a settings page (account invites, instance pairing, history-retention display), and a snapshot-plus-event-delta model that re-pulls on reconnect to avoid ghost state.

### Security

- **Multi-tenant isolation** is enforced at every layer: all instance/session/message/task access is `account_id`-scoped (stores, HTTP routes, and the `/ws` fan-out).
- **Unforgeable identity:** the relay stamps `chatKey=relay:<accountId>`/`senderId`/`isOwner` server-side after spreading the client payload, and only `control.*` RPC types are proxied — clients cannot forge identity or reach non-control surfaces.
- **Secrets at rest:** passwords (scrypt), invite/pairing tokens, instance credentials, and web-session tokens are all hashed; pairing/invite tokens are single-use; nothing secret is logged or returned in a response/DTO.
- **CSRF:** body-parsing mutating routes require `application/json` (returning `415` otherwise), forcing a CORS preflight on cross-site forgery; web sessions are `HttpOnly`, `SameSite=Lax` cookies. A timing-safe credential comparison and a bounded login-failure map round out the hardening.

### Docs

- New module guides — `docs/control-module.md`, `docs/relay-module.md`, `docs/relay-web-module.md` — and a relay-hub design spec under `docs/superpowers/specs/`.

## [0.10.1] - 2026-06-11

A daemon-startup fix plus a substantial `xacpx doctor` upgrade (#24, #25, #26).

### Added

- **`xacpx doctor --fix` repair mode (#25, #26):** doctor can now apply a small set of safe, local repairs and then re-run the affected checks. Repairs are conservative and lazily executed: only safe/local fixes run, a failing repair is recorded as `failed` rather than crashing doctor, and the exit code reflects the post-repair state. Auto-applied fixes are `runtime.ensure-private-dir` (create/chmod the runtime dir to `0700`), `state.quarantine` (quarantine invalid/corrupt `state.json` records), and `daemon.clear-stale-lock` (remove `*-consumer.lock.json` files whose recorded pid is dead). State-mutating repairs are **gated on the daemon being stopped** and are withheld (reported `skipped`) while it runs; without `--fix`, a fixable check is flagged inline. Missing/broken plugins, disabled plugins, invalid config, and WeChat logout stay suggestion-only (network/intent/interactive).
- **`xacpx doctor` plugin/channel health check (#25):** the plugin-load diagnostics previously reachable only via `xacpx plugin doctor` are now folded into `xacpx doctor` as the `plugins` check — this is the check that catches a channel plugin failing to load after a core update (e.g. `Cannot find module '@ganglion/xacpx-channel-feishu'`). Carries structured `xacpx plugin …` remediation suggestions.
- **`xacpx doctor` orchestration IPC liveness check (#25):** when the daemon is live, doctor probes whether the orchestration IPC endpoint actually accepts connections, catching a daemon whose heartbeat is fresh but whose orchestration server has died. Conservative: only a definitive no-listener fails.
- **`xacpx doctor` log/disk growth check (#25):** sums the daemon log files (and rotation siblings) and warns when a single file exceeds 50 MB or the total exceeds 200 MB.
- **PR test CI (#26):** added a GitHub Actions workflow that runs `npm test` and `bun run build` on every pull request and push to `main` — the repo previously ran no tests on PRs.

### Fixed

- **Daemon `start`/`restart` no longer falsely reports "did not report ready" (#24):** the warm queue-owner orphan sweep is decoupled from the daemon readiness signal. The sweep used to run before the status write, so whenever it used its full ~5s budget the controller's startup timeout could fire on a perfectly healthy daemon. The daemon now writes its ready status promptly and joins the (best-effort) sweep before channels begin serving; the controller startup backstop was widened to 10s.
- **`doctor --fix` repair gating hardened (#26):** `isProcessAlive` now treats `EPERM` (process exists but is owned by another user) as alive — for repair gating the unsafe direction is reading a live process as dead, so only a definitive `ESRCH` reads as dead. State-mutating repairs also re-verify daemon liveness at apply time, closing the window where a daemon starts between detection and `--fix`: `state.quarantine` refuses, and `daemon.clear-stale-lock` re-checks each lock and skips any whose owner is alive again.
- **`doctor` logs-check messaging (#26):** an unreadable runtime dir is no longer reported as "no runtime logs yet"; it skips with a could-not-read summary and the underlying error.

### Docs

- New `docs/doctor-command.md` (and Chinese `docs/zh/doctor-command_zh.md`) documenting the full check matrix, severities, and the `--fix` safety/gating model; `--fix` added to the doctor sections of `README.md`, `docs/zh/README_zh.md`, and the VitePress CLI reference (en + zh). (#25, #26)

## [0.10.0] - 2026-06-11

A large hardening release covering three review batches: a codebase-review fix batch (#20), a deferred security/group-auth/persistence batch (#22), and a follow-up batch (#23).

### Added

- **`ownerIds` config for group command authorization (#22):** group-owner-only commands no longer depend on the channel protocol exposing group roles (WeChat has none). Configure `channel.ownerIds` (or `channels[].ownerIds`) with the trusted sender ids — visible in `command.blocked` log entries — to grant a user owner-level commands in groups. `withEffectiveOwner` computes the effective owner per turn at a single seam and writes an explicit boolean when configured; `[]` is an explicit revocation. Yuanbao still self-asserts via `bot_owner_id` when `ownerIds` is unconfigured.

### Security

- **Runtime dir and orchestration socket are now user-private (#22):** the runtime directory is created `0o700` (with chmod repair on startup), lazily-created runtime subdirectories also use `0o700`, and the Unix orchestration socket is chmod'd `0o600` after listen — so other local users can no longer read state or drive the orchestration endpoint. See the trust-boundary section in `docs/external-mcp.md`.
- **Privileged commands fail closed without `chatType` (#22):** an interactive turn that carries `metadata.channel` but no `chatType` is now rejected for privileged commands (was fail-open). Internal scheduled-dispatch turns are exempt.
- **`/config set` blocks prototype pollution (#22):** config keys that would touch `__proto__` / `constructor` / `prototype` are rejected before any write.
- **`/later` and MCP scheduled list/cancel are scoped to the originating chat (#22):** cross-chat list/cancel now behaves as not-found — no save, no existence leak across chats. Operator/scheduler internals use explicit all-chat variants.

### Changed

- **Free-text command bodies are stored verbatim, quotes intact (#23):** `/later`, `/delegate`, and `/group new` now slice the original input for their free-text body instead of re-tokenizing it, so quotes and inner spacing are preserved. Behavior change: `/group new "x y"` stores the quotes literally. Structured arguments keep tokenized behavior.
- **Case-insensitive command names + smart-quote tokenization (#22):** command words match case-insensitively and curly/smart quotes are tokenized like straight quotes.

### Fixed

- **Config writes preserve hand-edited `config.json` (#22, #23):** `ConfigStore` now raw-patches the on-disk document (read → parse → patch subtree → validate → atomic write) instead of rewriting the whole parsed model, so unknown/hand-added fields survive a `/config set`. A single non-reentrant file lock is held across the whole read → patch → write span. New config files round-trip correctly.
- **Bad `state.json` records are quarantined instead of bricking startup (#22):** corrupt records are collected and skipped (original bytes backed up to `state.json.quarantine-<ts>`); a wholly corrupt file is renamed `state.json.corrupt-<ts>` rather than crashing. `doctor` now inspects state without mutating it and surfaces load repairs.
- **Session-init deadline is bounded and shared (#22, #23):** bridge-side session initialization is bounded by `sessionInitTimeoutMs`, and a single deadline is shared across all `ensureSession` steps (ensure / show-probe / new / verbose-fallback / EPERM-repair) so the total wait can't compound.
- **Scheduled tasks: correct failure domains (#20, #22, #23):** a dispatched task is no longer recorded as failed when only `markExecuted`'s save throws; the in-memory claim rolls back when `claimDueTasks` save fails; `tick()` is hardened against store errors and `Invalid Date` is guarded in `/later`.
- **WeChat credentials are no longer wiped on shutdown (#20):** channel stop is non-destructive; the chat `/logout` command was dropped.
- **Background results survive session switches (#20):** switching the active session preserves background task results and stops cross-agent command inheritance.
- **Session/clear correctness (#20, #22):** `/session new` refuses an alias that already exists; `/clear` closes the previous transport session for non-native sessions too; `/session rm` reply names the promoted previous session; `listAllResolvedSessions` dedupes by composite identity rather than session name.
- **Zero-quota final answers are no longer silently dropped (#22):** when a final answer is fully parked due to exhausted quota, the user is notified, for both interactive and scheduled turns.
- **Plugin name normalization and Windows spawning (#20, #22, #23):** plugin uninstall/dependency-guard/`doctor` key off the normalized installed name; the plugin rm success message names the normalized package; Windows spawns `npm` and plugin package-manager commands via the shell with quoted args; install specs that can't survive the win32 shell path are rejected.
- **Daemon and logging resilience (#20):** `status.json` is written atomically (tmp + rename); logger write and cleanup failures can no longer crash message handling or daemon startup; queue-owner reap targets dedupe by composite identity.
- **Bridge stability (#20):** `permissionPolicy` is plumbed through the bridge transport, stdin backpressure is no longer treated as a write failure, and stdin `error` events are swallowed so a failed write can't kill the daemon.

### Docs

- Plan documents for the three batches under `docs/superpowers/plans/` (review fix batch, deferred batch, follow-up batch).

## [0.9.3] - 2026-06-08

### Fixed

- **Orphaned warm queue-owner process trees are now cleaned up (#19):** warm `acpx __queue-owner` process trees (owner → agent → `xacpx mcp-stdio` bridges) used to leak as orphans when a daemon exited without a clean shutdown — Windows `xacpx stop` force-kills via `taskkill /T /F` before `dispose()` can run, and crashes/reboots skip it entirely. The daemon now reaps stale warm queue owners at startup (after the consumer lock is held, so no peer owns them, and before channels start, so it never kills an owner from the current run). Additionally, the `mcp-stdio` bridge self-terminates when the orchestration endpoint is gone, via an endpoint-liveness watchdog that shuts down only after 3 consecutive definitive no-listener results (`ECONNREFUSED` / `ENOENT`) — needed because on Windows the `cmd`/`.cmd` shim keeps the parent-pid watchdog from ever firing. Tunable via `XACPX_MCP_ENDPOINT_CHECK_INTERVAL_MS` (default 10s); emits a `daemon_endpoint_dead` shutdown reason.
- **`update` all/interactive now upgrades unpinned plugins (#18):** `xacpx update` previously skipped plugins with no recorded version in config — silently in interactive `a`/all mode, and with a loud error in `--all` mode — even though `xacpx plugin update <name>` handled them fine. Unpinned plugins are now upgraded to latest and pinned to the installed version, matching `xacpx plugin update`. Removed the now-unused `targetNotPinned` message.
- **Stable coordinator identity across `/clear` (#17):** orchestration ownership guards, coordinator wake, purge/block on session removal, the `scheduled_create` attach guard, and MCP queue-owner classification now key off a stable coordinator identity that survives `/clear`, instead of the volatile session id that `/clear` rotates. This prevents a coordinator from losing ownership of its in-flight orchestration tasks after a `/clear`.

### Changed

- **Coordinator identity normalized at boundaries (#17):** coordinator identity is normalized at RPC source, route/result-injection, and WeChat slash-handler sites via a shared `stableCoordinatorSession` helper, and the dormant reset-coordinator GC machinery was removed.

## [0.9.2] - 2026-06-06

### Added

- **Per-channel `replyMode`:** channels can now declare their own default reply mode (`stream` / `final` / `verbose`). The effective mode resolves through the per-channel default and is shown in `/replymode`; settable via `/config set channels.<id>.replyMode` or the channel CLI `set-reply-mode <id> <mode>`. (#14)
- **`/clear` keeps agent-side native sessions native:** when the current session is an agent-side (native) session, `/clear` re-marks the fresh session as native by reading back the new rollout's `agentSessionId`, then best-effort closes the previous native session (guarded so a transport shared by another alias is never closed). Falls back to a plain xacpx session if the fresh agent id is unavailable, so `/clear` always succeeds. Backed by a new optional `getAgentSessionId` on `SessionTransport`, wired through both the acpx-cli and bridge transports. (#15)

### Changed

- **Internal `weacpx` → `xacpx` symbol scrub (no behavior change):** renamed the orchestration MCP server wire name (`weacpx` → `xacpx`, tool prefix `mcp__weacpx__*` → `mcp__xacpx__*`), the Windows pipe (`weacpx-orchestration` → `xacpx-orchestration`), the logical session source enum (`weacpx` → `xacpx`; loading still accepts the legacy value), internal command/version symbols, and the `weacpx-mcp-*.ts` files (→ `xacpx-mcp-*.ts`). The default Weixin bot agent name is now `xacpx`. All public back-compat (env vars, plugin-api aliases, persisted state) is preserved. (#16)

### Fixed

- **Stale `weacpx:` warning prefix:** the plugin-api resolution-shim copy-failure warning still prefixed itself `weacpx:`; corrected to `xacpx:` to match the rename.

### Docs

- Scrubbed the remaining `weacpx` product name from comments, env hints, and developer docs; synced runtime home-dir paths (`~/.weacpx` → `~/.xacpx`) and CLI examples; renamed `weacpx-group-usage-guide` → `xacpx-group-usage-guide`; and fixed dangling `release.md` doc links. (#16)

## [0.9.1] - 2026-06-04

### Fixed

- **Windows 系统语言自动检测：** 未显式设置 `config.language` 时，Windows 上默认没有 POSIX 环境变量（`$LANG` / `$LC_ALL` / `$LC_MESSAGES`），导致语言检测拿不到系统 locale 而总是落到英文。新增用 `Intl.DateTimeFormat().resolvedOptions().locale` 做跨平台兜底，让中文 Windows 用户也能被正确识别为 `zh`（Unix/macOS 行为不变，仍以 POSIX 环境变量为准）。(#9)
- **新建配置 `channel.replyMode` 默认值不一致：** 新配置模板此前写入 `replyMode: "stream"`，而「字段缺省时」的回退默认与文档都是 `verbose`——即新用户实得 stream，文档却说默认 verbose。改为模板也写 `verbose`，三处对齐。(#10)

### Docs

- **文档站点首页重设计：** VitePress 自定义主题（强制暗色 + WebGL/动效），新增 agent↔频道「桥」展示、自演示对话、架构流水线与能力面板。
- **修正文档站点国际化：** 定时任务、飞书、元宝页的「产品输出」示例此前在中/英文页混用了错误语言，现按各自 locale 对齐真实输出（周几、卡片状态、完成提醒、`Execute at:` / `Temp session` 等）。
- 文档与代码一致性审计（`docs/superpowers/plans/2026-06-04-doc-logic-consistency-audit.md`）。

## [0.9.0] - 2026-06-03

### Added

- **全量运行时国际化（i18n）——本版头条：** 新增全局 `config.language`（`en` | `zh`），xacpx 的所有用户可见输出——聊天命令回复、CLI 终端输出、Agent 编排提示词、错误与日志信息——都按所选语言产出。缺省时按系统 locale 推断（`$LC_ALL` / `$LC_MESSAGES` / `$LANG`，`zh*` → 中文，否则英文）并写入配置；之后可用 `/config set language en`（或 `zh`）切换（改后需 `xacpx restart` 生效）。语言会经 `XACPX_LANG` 透传到 acpx / bridge / mcp-stdio 等子进程，保持一致。
- **频道插件国际化能力：** `xacpx/plugin-api` 新增导出 `getLocale()` 与 `Locale` 类型，`ChannelStartInput` 新增 `locale` 字段（核心在 `start()` 时按值传入当前语言）。插件据此用自带的小型双语目录让自己的用户可见文本跟随 `config.language`。飞书、元宝两个官方插件已各自落地双语目录（均升至 `0.5.0`，peer 依赖提升为 `xacpx >=0.9.0`）。

### Changed

- **底层实现：** 引入 typed `Messages` 契约 + 按域拆分的 `en`/`zh` 目录（约 640 条消息），由编译期类型检查保证中英文键与参数完全对齐；新增 `no-hardcoded-CJK` 守卫测试，强制 `src/` 内不再出现硬编码中文字符串（用于匹配的固定词如中断词、acpx 输出标记除外，刻意保持与界面语言无关）。

### Docs

- 插件开发文档（仓库 + 文档站点，中英双份）新增「国际化（i18n）」章节，说明从 `ChannelStartInput.locale` 取语言、per-package 双语目录 + `setChannelLocale` 模式，以及「用来匹配的字符串不要本地化」的约束。

## [0.8.0] - 2026-06-02

### Changed

- **项目改名 `weacpx` → `xacpx`（寓意 `x → acp → x`）——本版头条：** 项目最初是「微信 + acpx」的桥，如今已通过插件支持飞书、元宝等多个频道，旧名已名不副实。本版完成改名：CLI 命令改为 `xacpx`（**只提供 `xacpx` 一个 bin，无 `weacpx` 别名**），npm 包名为 `@ganglion/xacpx`（与频道插件同 scope；裸名 `xacpx` 被 npm 判为与既有包 `cpx` 过近而拒绝，故用 scoped 名，安装 `npm i -g @ganglion/xacpx`）。所有子命令用法不变，把 `weacpx xxx` 换成 `xacpx xxx` 即可。
- **0.7.x 用户一条命令平滑升级：** 在 0.7.x 上运行 `weacpx update` 会自动识别已发布的 `xacpx`，先停掉守护进程、安装 `xacpx` 再移除旧 `weacpx`（先装后删，安装失败也不会让你无 CLI 可用），并提示今后改用 `xacpx` 命令。
- **状态目录 `~/.weacpx` → `~/.xacpx`（一次性自动迁移）：** 首次以 `xacpx` 运行时，若只存在旧的 `~/.weacpx`，会**复制**（非移动）到 `~/.xacpx`，旧目录保留作备份。若检测到旧守护进程仍在运行则跳过迁移并提示先停止，期间继续使用旧目录，避免迁移竞态。
- **环境变量同时支持 `XACPX_*` 与 `WEACPX_*`：** 所有核心环境变量经统一入口读取，优先 `XACPX_<名>`、回退旧的 `WEACPX_<名>`，老脚本/配置无需改动即可继续工作。
- **频道插件改名并升级：** `@ganglion/weacpx-channel-feishu` / `-yuanbao` → `@ganglion/xacpx-channel-feishu` / `-yuanbao`（均升至 `0.4.0`），peer 依赖改为 `xacpx >=0.8.0`，源码改用 `import "xacpx/plugin-api"`。
- **plugin-api 新增改名后的别名（旧名继续可用）：** 新增 `XacpxPlugin` 类型与 `minXacpxVersion` / `compatibleXacpxVersions` 字段；旧的 `WeacpxPlugin`、`minWeacpxVersion`、`compatibleWeacpxVersions` 仍被读取（两者同时声明时新名优先），已发布插件的元数据不受影响。

### Added

- **deprecated `weacpx` npm 包（转发 shim）：** 旧包名保留为一个**无 CLI** 的兼容包，`weacpx/plugin-api` 转发到 `xacpx/plugin-api`，并在 npm 上标记 deprecated，指向 `xacpx`。

### Compatibility

- **已安装的频道插件无需重装即可跨改名继续工作：** 插件运行时不直接依赖 npm 上的 `weacpx` 包，而是由核心在插件目录写入的本地解析 shim 提供 `*/plugin-api`；该 shim 自 0.7.0 起即同时覆盖 `weacpx` 与 `xacpx` 两个名字。
- **保持不变（兼容契约，刻意不改）：** 编排 MCP server 的线上名仍为 `weacpx`、工具前缀仍为 `mcp__weacpx__*`（避免破坏外部协调器/Agent 对工具名的引用）；持久化会话状态里的 `source: "weacpx"` 取值保持不变（避免破坏既有 `state.json` 读取）。

## [0.7.0] - 2026-06-01

### Added

- **实时会话切换 + 后台执行（核心/微信、Feishu、Yuanbao 全支持）——本版头条：** `/use` / `/ss` 现在可以在任务进行中**即时切换**会话，不必等当前回合跑完。被切走的会话继续在**后台运行**（其中途输出从聊天里静默），完成后只回传**最终结果** + 一条简短完成提醒，并在 `/ss` 列表里以 `●` 标记未读；切回该会话时回放其最终结果（若仍在执行则提示「⏳ 仍在执行中…」）。不同会话**并行运行**（按 session 划分并发车道；`/use` / `/ss` / `/cancel` / `/stop` 走抢占式 control lane，可打断正在执行的回合而非排队等待）。语义按频道形态区分：微信/元宝为线性文本（中途输出抑制、最终结果存储并在切回时回放），Feishu 为流式卡片（卡片在时间线内跑完、切回不回放）。完整说明见 `docs/commands.md`。
- **`/use -`、模糊别名匹配、按会话取消：** `/use -` 切回上一个会话；`/use` / `/ss` 支持模糊别名匹配 + 身份回显；`/cancel <alias>` / `/stop <alias>` 可取消指定会话（含后台会话），裸 `/cancel` 仍作用于前台。
- **plugin-api 新增实时切换原语导出：** `createConversationExecutor`（按 session 并发车道 + control lane 抢占）、`resolveTurnLane`、`createActiveTurnRegistry`、`toDisplaySessionAlias`。频道插件据此即可实现上述实时切换/后台执行能力；Feishu、Yuanbao 频道插件即基于此实现。

### Changed

- **频道插件现要求核心 `>=0.7.0`：** Feishu / Yuanbao 插件（均升至 `0.3.0`）用到上述新增的 plugin-api 实时切换原语，故其 peer 依赖下限从 `>=0.5.0` 提升到 `>=0.7.0`。对过旧核心安装新版插件会在**安装期**即报错，而非运行时才崩。
- **内部重构（无行为变化）：** 将 conversation-executor 移到中性的 `src/runtime` 并补充 channel-agnostic 的 `resolveTurnLane`，作为上述 plugin-api 导出的基础。

### Fixed

- **daemon 状态文件损坏不再崩溃：** `DaemonStatusStore.load()` 遇到损坏/半写的 `status.json` 现返回 null（而非抛 `SyntaxError`），`weacpx status` / `doctor` 会优雅报「indeterminate」而不是中断。
- **Feishu：** 不再为从未真正执行的回合记录完成或误发完成提醒；补全后台完成信号与 `markInactive` 接线。
- **后台结果在存储未接线时不会泄漏到前台聊天**；后台完成提醒经 final quota 闸门，配额耗尽时丢弃并记日志（结果仍可经 `/use` 找回）。
- **微信内存治理：** 上下文 token 保留与 quota 状态加 TTL + 上限、config 缓存 LRU 淘汰、过期 native 会话列表清理、transport 启动锁结算后清理。
- 插件目录解析与锁文件健壮性修复（承接 0.6.1 的目录去重方向）。

### Tests

- 新增：实时切换/后台执行在核心、Feishu、Yuanbao 三侧的覆盖（dispatch-time 会话绑定、按 session 并发、前台输出闸门、后台完成存储/提醒/切回回放、`/cancel <alias>` 解析、shutdown abort 不误记为后台失败）、`resolveTurnLane` 精确匹配契约、`weacpx/plugin-api` 运行时解析 shim 回归、冒烟场景（切换 + 后台回放）。

## [0.6.1] - 2026-05-29

### Added

- **元宝输入框命令提示：** weacpx 内置命令（`/session`、`/ssn`、`/workspace`、`/agent`、`/permission`、`/config`、`/delegate`、`/mode`、`/replymode`、`/status`、`/cancel`、`/later`、`/help`）现在会在元宝输入框输入 `/` 时作为提示出现。命令目录由核心从 `HELP_TOPICS` 派生（`listWeacpxCommandHints()`），经 `ChannelStartInput` 注入频道（核心拥有目录、插件只读注入数据）；元宝频道在 WS 连接就绪（含每次重连）后通过 `SyncInformation` 协议推送给后端，best-effort、失败仅记日志。

### Changed

- **MCP `task_watch` / `task_get`：** `task_watch` 到达终态时直接带回结果；`task_get` 默认不再回显 prompt。
- 内部重构（无行为变化）：新增并复用 sanitize / path / text / async 等共享工具模块，消除重复实现。

### Fixed

- **元宝自定义命令此前无法在输入框显示：** 命令原先全部塞进 `SyncInformation.botCommands`，而该桶会被元宝/OpenClaw 后端按其内置框架命令词表过滤，导致只有 `/help`、`/status` 能出现。改为走 `pluginCommands` 自由桶后，全部内置命令均可显示。
- **`/delegate` 等命令的错误提示误导：** 被识别但参数不全的命令（如裸 `/delegate`）此前一律误报“会话创建格式”；现按命令显示其自身帮助主题。
- **`weacpx plugin add` 不识别 Windows 路径：** `looksLikePath` 仅认 POSIX 前缀（`./`、`../`、`/`），导致 Windows 反斜杠相对路径（`.\pkg`）被当作 npm 包名传给 `bun add` 而失败（`Could not find package.json`）；现识别 `.\`、`..\`、`\` 及盘符绝对路径（`C:\`、`C:/`）。
- **插件目录重复依赖损坏锁文件：** 同一包先后以 npm 版本与本地路径安装，会在 `~/.weacpx/plugins/package.json` 留下重复依赖键，进而使 `bun.lock` 解析失败（`InvalidPackageKey: failed to parse lockfile`）。`installPluginPackage` 现在安装前归一化该文件、塌缩重复键（后者值生效），既修复既有损坏也防止复发。

### Tests

- 新增：命令提示导出器、核心版本常量防漂移、元宝命令同步映射与 `syncCommandsOnReady`（重连/后端拒绝/异常路径）、`looksLikePath` 跨平台识别、插件目录去重（含安装路径接线）、`invalid` 命令帮助渲染。

## [0.6.0] - 2026-05-27

### Added

- **接入 Agent 本地原生会话（`/ssn`）：** 新增一组命令，把本机上 Codex 等 Agent 已有的**原生会话**接到 weacpx 里——接入后在微信/飞书/元宝继续发普通消息，会继续同一个 Agent 原生 session，而不是复制一份新上下文。查询：`/ssn`（按当前会话上下文）、`/ssn <agent> --ws <workspace>` / `-d <path>`（按工作区或路径，唯一候选时自动接入）、`... --all`（跨 cwd），底层返回分页时列表末尾给出「更多」命令。接入：`/ssn <编号>`、`/ssn <编号> -a <别名>`（按编号接入并指定别名，**微信里看不到完整 id 时用这个**）、`/ssn attach <sessionId> -a <别名>`（已知完整 id）。`acpx-cli` 与 `acpx-bridge` 两种 transport 均支持（依赖 acpx 的 agent-side `sessions list` 与 `--resume-session`）；当前 acpx/Agent 不支持时提示降级到 `/ss`。接入后会生成普通 weacpx 逻辑会话别名（默认 `<agent>-<sessionId尾号>`，冲突自动追加后缀），可在 `/ss` 列表里看到、用 `/use` 切回；群聊中 `/ssn` 仅群主可用。完整说明见 `docs/native-sessions.md`。

### Changed

- **native 会话列表渲染格式改为 channel 声明的能力位：** 列表渲染（微信用卡片、其它频道用 markdown 表格）不再按 channel id 硬编码，改由 channel 通过 `MessageChannelRuntime.nativeSessionListFormat`（`"cards" | "table"`，缺省 `table`）声明；内置微信声明 `cards`。新增频道想用卡片渲染，声明该能力位即可，无需改命令层。
- **内部重构（无行为变化）：** 抽取两个 transport 共享的 `sessions list` 编排与结果校验到 `agent-session-list.ts`（消除重复、防止两侧实现漂移）；把「默认频道 weixin 的逻辑会话别名不加前缀」这条 scoping 规则收敛到单一 `scopeDisplayAliasToInternal`，顺带修正 shortcut/native 路径上的双前缀边界。

### Fixed

- **损坏的 native 会话列表缓存不再阻塞 daemon 启动：** `state.json` 的 `native_session_lists` 是可再生的带 TTL 缓存；现非对象字段重置为空、单条损坏条目跳过，不再因一条脏缓存抛错中断整个状态加载（`sessions` / `chat_contexts` 等真实状态仍严格校验）。
- 一批 native 会话的边界与渲染修复：跨 cwd 分页保留查询上下文、列表绑定与陈旧缓存清理、`--filter-cwd` 不被支持时去掉重试并本地过滤、拒绝非法标志、微信卡片渲染与飞书表头重复、按 sessionId 尾号生成别名等。

### Docs

- 新增 `docs/native-sessions.md`（`/ssn` 完整语义、使用流程与排障）；`README` / `docs/commands.md` / `docs/code-wiki.md` 补充 native 会话能力与命令速查。
- 文档脱敏：把 MCP 配置示例里写死的本机路径（nvmd 下的 `node.exe`、`E:\projects\weacpx\dist\cli.js` 等）替换为占位符，日志查看示例统一用 `~`。

### Tests

- 新增大量单测，覆盖 native 会话的命令解析、路由、两种 transport 的 list/resume、状态缓存宽松解析、channel 渲染能力位解析与 alias scoping。

## [0.5.2] - 2026-05-26

### Fixed

- **交互回合补全聊天路由元数据（修复飞书/内置微信下 `scheduled_*` 工具与群主鉴权失效）：** 当前会话内部的 `scheduled_create` / `scheduled_list` / `scheduled_cancel` 工具以及群主命令鉴权依赖 daemon 记录的「协调会话聊天路由」中的 `chatType`，而该字段只来自频道在**交互回合**传给 `agent.chat` 的 `ChatRequestMetadata`。此前仅元宝插件在交互回合转发该元数据，飞书与内置微信只在定时回合设置、在交互回合丢弃，导致路由缺少 `chatType`，`scheduled_create` 报错 `requires current chat route metadata`，自然语言创建定时任务在这两个频道完全不可用。现飞书（新增 `buildFeishuRouteMetadata`，并把飞书 `chat_type` 的 `p2p` 归一为 `direct`）与内置微信（按 `group_id` 推导 `chatType`）均在交互回合补全 `chatType`/`senderId`/`groupId`，与元宝一致。飞书侧修复随 `@ganglion/weacpx-channel-feishu` `0.2.2` 一同发布。
- **`scheduled_create` 默认使用临时会话（与 `/later` 一致）：** 工具描述原先写作「为当前会话创建定时任务」，诱导 agent 显式传 `mode: "bound"` 把任务绑定到正在使用的会话；实际创建路径早已默认 `temp`。重写工具与 `mode` 参数描述，使 agent 默认省略 `mode`（→ 临时会话：快照当前 agent 与工作区、对话历史全新、跑完即销毁，回复仍推回原聊天），仅当用户明确要求「在当前会话里执行」时才使用 `bound`。

### Changed

- **queue owner MCP server 改名 `weacpx-orchestration` → `weacpx`：** 注入给 acpx 当前会话 queue owner 的 stdio MCP server 名称改为 `weacpx`，工具前缀因此由 `mcp__weacpx-orchestration__*` 变为 `mcp__weacpx__*`（例如 `mcp__weacpx__scheduled_create`、`mcp__weacpx__delegate_request`），与外部协调器 MCP 命名统一，也不再把定时任务工具误归入 orchestration。该 server 每次发 prompt 前临时启动、无持久化配置引用，无需迁移。

### Docs

- 新增 agent 侧原生会话 UX 设计文档（`docs/2026-05-26-agent-side-native-session-ux-design.md`）；`config-reference.md` 的「orchestration MCP 自动注入」小节更新为新命名与工具前缀示例。

## [0.5.1] - 2026-05-25

### Added

- **`/later` 临时会话执行模式（默认）：** `/lt` 定时任务到点时默认在一个为该任务新建的**临时会话**里执行——沿用创建时当前会话的 agent 与工作区，但对话历史全新；单轮执行后通过 `transport.removeSession` 销毁该 acpx 会话，且全程不写入 `state.json`。新增互斥标志 `--bind`（发送到创建时绑定的当前会话，即旧行为）/ `--temp`（强制临时）在单条任务上覆盖模式，以及配置项 `later.defaultMode`（`"temp"` | `"bind"`，默认 `"temp"`）修改全局默认。任务记录新增 `session_mode`/`agent`/`workspace` 字段；缺省 `session_mode` 的旧任务按 `bound`（绑定当前会话）处理，无需迁移。创建回显、`/lt list` 与触发通知按模式分别显示「临时会话（工作区 · agent）」或「会话：<别名>」。
- **自然语言创建与管理定时任务（当前会话内部 MCP 工具）：** 普通对话里的 agent 在理解到“稍后/明天某时提醒我做某事”时，可通过当前会话内部 MCP 工具创建、查看与取消定时任务：`scheduled_create`（只需 `timeText`/`message` 与可选模式 `temp`/`bound`，`chatKey`、会话 alias、账号、回复上下文等路由信息由 daemon 从当前会话记录解析）、`scheduled_list`（返回**全局**待执行列表，与 `/lt list` 一致）、`scheduled_cancel <id>`（按任务 id 取消，`#` 可选）。时间语法、10 秒～7 天限制、默认临时会话、`later.defaultMode`、频道投递能力检查、群聊仅群主等约束都与 `/lt` 一致。这些工具只暴露给 weacpx 为**当前对话会话**启动的 queue owner，不会出现在外部 `weacpx mcp-stdio` 配置中。
- **`weacpx later list` / `weacpx later cancel <id>` CLI 命令（含 `lt` 别名）：** 在电脑终端直接查看与取消本机待执行定时任务，适合频道不可用或只想本地管理的场景。CLI 仅提供 `list` / `cancel` 管理能力，不支持创建定时任务，也不会触发频道投递。

### Changed

- **依赖：** acpx 从 `0.8.0` 升级到 `0.9.0`。

### Fixed

- **定时任务临时会话的传输错误提示：** 临时会话（`later-<id>`，非持久化）在后端 acpx 会话缺失时，不再错误地建议 `/session new`/`attach` 该别名；缺失会话恢复也不再尝试按不存在的别名改写持久化状态。
- **首次启动种入默认 `home` 工作区：** 旧版 `config.example.json` 附带两个 placeholder 工作区（其中一个泄漏了本地 worktree 路径），按用户反馈会被原样写进真实用户的首次配置；而运行时 seed 又把工作区清空成 `{}`，导致全新安装反而一个工作区都没有。现统一只种入单个可移植的 `home` 工作区（cwd `~`，加载时展开为真实 home 目录），并在内置默认模板、`normalizeDefaultConfigTemplate` 与 `config.example.json` 间保持一致；`isFirstUse` 现将「仅带种入的 home」的配置仍视为首次使用，使交互式 onboarding 继续触发，其创建的项目工作区与 home 并存。

## [0.5.0] - 2026-05-23

### Added

- **Scheduled plugin API:** `ScheduledChannelMessageInput` is now exported from `weacpx/plugin-api`, and scheduled dispatch payloads include optional `taskId` for channels that need to correlate scheduler-originated messages.

### Changed

- **First-party plugin scheduled delivery:** Feishu 与 Yuanbao 插件实现 `sendScheduledMessage`，`/lt` 到点后向原飞书/元宝聊天发送触发通知、执行绑定会话 prompt，并把文本结果投递回原聊天。
- **First-party plugin compatibility:** Core `weacpx` is now `0.5.0`; the Feishu and Yuanbao channel plugins are released at `0.2.0`, with plugin metadata requiring weacpx `0.5.0` and package peer dependency `>=0.5.0-0`.

### Fixed

- **Feishu 定时任务卡片渲染（channel-feishu 0.2.1）：** 飞书插件定时任务的 agent 输出改为与普通消息一致的流式卡片（streaming/auto 模式）；触发通知仍为纯文本，static 模式或卡片创建失败时回退纯文本。

## [0.4.10] - 2026-05-23

### Added

- **acpx agent warm 窗口（`transport.queueOwnerTtlSeconds`）：** 新增配置项（秒，默认 `1800`/30 分钟，`0` = 永久），在 prompt 路径透传 `acpx --ttl <value>`，延长 acpx queue owner（持有 ACP agent 与模型上下文的后台进程）的空闲存活窗口，使对话停顿后的后续消息跳过 agent 冷启动（适配器 boot + `session/new`/`load`，通常数秒到数十秒）。acpx 自身默认仅 300s，过短不足以覆盖 WeChat 对话的自然停顿。`acpx-cli` 与 `acpx-bridge` 两种 transport 均支持（bridge 经 `WEACPX_BRIDGE_QUEUE_OWNER_TTL_SECONDS` 透传）；orchestration coordinator 会话因在 prompt 前预启 queue owner，同样按此 TTL 启动（内部转毫秒注入 launcher），不会因 `--ttl` 对已存在 owner 失效而落空。未配置时按 config 层默认注入，直接构造 transport 的既有行为不变。

### Changed

- **daemon stop 主动回收 warm queue owner：** weacpx 停止时枚举自身会话（logical 用户会话 + orchestration worker 会话）并终止对应的 queue owner 进程——只杀进程、**不** `close` acpx session（不改 `~/.acpx/sessions/` 元数据，下次启动正常冷恢复）。因此即便 `queueOwnerTtlSeconds=0`，daemon 停止后也不会残留 owner。该清理为 best-effort：逐会话解析 acpxRecordId（`acpx sessions show`）后按 acpx 一致的 lock key（`~/.acpx/queues/<sha256(recordId)[:24]>.lock`）终止，整体有超时兜底、全程吞错，失败或超时仅退回「owner 按各自 TTL 自然过期」，绝不阻塞或中断停止流程。

### Fixed

- **daemon 日志文件 0600 权限：** app log 的 `appendFile` 与 daemon stdout/stderr 打开均传入 mode `0600`；由于 mode 仅在创建时生效，已存在的旧日志会在首次写入/打开时 `chmod` 一次，使本次改动前创建的日志也得到加固。
- **微信凭证 / sync-buf / context token 原子 0600 写入：** 新增 `writePrivateFileSync`（`write-file-atomic` temp+rename、mode `0600`、`fsync`，并带 Windows AV 直写回落，与异步 `writePrivateFileAtomic` 对齐），用于 `saveWeixinAccount`、`saveGetUpdatesBuf`、`persistContextTokens`，消除原 `writeFileSync` 后再 `chmod` 的 world-readable 时间窗，以及崩溃时可能留下半截损坏文件的非原子写入。
- **daemon 启动健壮性加固：**
  - 插件：`loadConfiguredPlugins` 新增可选 `onPluginError`，单个坏插件被上报并跳过，而非在首个失败处中断整个 daemon 启动（连带 orchestration IPC 与健康的 channel）；未传时保持原有 throw 语义。
  - heartbeat：progress heartbeat 加单飞守卫，慢 tick 不会与下一次 interval 重叠堆积。
  - daemon-controller：spawn 前以独占方式 claim pid 文件（`open "wx"`、`0600`），并发的 `weacpx start` 会以 `EEXIST` 失败而非启动重复 daemon；spawn/写入失败时释放锁。

## [0.4.9] - 2026-05-21

### Added

- **并行 agent 委派（`parallel` opt-in）：** `delegate_request` 和 `delegate_batch` 的每个任务条目新增可选字段 `parallel: boolean`（默认 `false`）。设为 `true` 时，任务在独立的临时 acpx session 中与该 agent 的其他并行任务并发执行；任务到达终态且无待审核项后，该临时 session 自动关闭（`transport.removeSession` → `acpx <agent> sessions close <name>`）。`parallel: false`（默认）行为与以往完全一致，串行复用 agent 现有 session，无任何变化。
- **`orchestration.maxParallelTasksPerAgent` 配置项：** 新增整数配置字段（≥ 1，默认 `3`），全局限制每个 agent 同时运行的并行 slot 数量，跨所有 coordinator 和工作区计数。
- **`queued` 任务状态：** 当目标 agent 的并行 slot 已满时，新的 `parallel: true` 任务以 `status: "queued"` 创建，不占用 acpx session；有 slot 释放时自动按创建时间顺序升为 `running` 并开始执行。`queued` 任务计入 `maxPendingAgentRequestsPerCoordinator` 配额，可通过 `task_watch` / `task_get` 正常跟踪直至终态。
- **微信 channel 客户端标识头：** 出站请求新增 `iLink-App-ClientVersion`（uint32 编码的 semver）头；同时 `base_info` 新增 `bot_agent` 字段，从配置 `channels.openclaw-weixin.botAgent`（支持账号级覆盖）读取，经 UA 风格语法清洗与 256 字节上限。可选 `WEACPX_ILINK_APP_ID` 环境变量启用 `iLink-App-Id` 头，未设置时不发送（向后兼容）。
- **微信扫码登录配对码支持：** `pollQRStatus` 识别 `need_verifycode` / `verify_code_blocked` 两种状态。前者从交互式终端读取 6 位配对码并附在下次轮询的 `&verify_code=` 上；后者刷新二维码并清除暂存的配对码，连续 `MAX_QR_REFRESH_COUNT` 次锁定后放弃。新增 daemon 模式 TTY 守卫——缺少交互终端时立即放弃登录而不挂死。
- **文档：** `docs/config-reference.md` 新增"微信频道扩展配置（`openclaw.json`）"段，记录 `routeTag`（既有，长期未文档化）/ `botAgent`（新增）/ 账号级覆盖结构 / `OPENCLAW_CONFIG` 环境变量；环境变量表追加 `WEACPX_ILINK_APP_ID`。

### Changed

- **微信回复 Markdown 过滤改为流式状态机：** `markdownToPlainText` 由贪婪 regex 替换为字符级状态机（`StreamingMarkdownFilter`，从 openclaw 借鉴）——保留代码围栏内容、表格分隔行、行内反引号、`**` 加粗与非 CJK 斜体；仅在 CJK 语境剥离 `*` / `***` / `_` / `___` 斜体标记，剥离图片与 H5/H6。修复长期存在的代码块与表格被吞问题。`markdownToPlainText` API 签名不变，所有调用点零改动。

### Fixed

- **微信 contextToken 落盘持久化：** `contextToken` 现在每次 `setContextToken` 写入磁盘（`<stateDir>/openclaw-weixin/accounts/<id>.context-tokens.json`），`bot.start()` 时 `restoreContextTokens` 读回内存，`bot.logout()` 时清理对应账号。修复 daemon 重启后首条 outbound 回复因 `contextToken is required` 直接失败。新增 `findAccountIdsByContextToken` 供编排投递路径反查发送账号。
- **resolvePluginHome 防御字符串化的 undefined/null：** 当 `input.home` / `input.pluginHome` / `WEACPX_PLUGIN_HOME` / `process.env.HOME` 被传成字面字符串 `"undefined"` 或 `"null"` 时，旧 `??` 守卫视其 truthy 保留，导致 `join("undefined", ".weacpx", "plugins")` 在 CWD 下材化出 `undefined/.weacpx/plugins/`。现统一归一化为缺省值让 `??` 正确 fall-through 到 `homedir()`。同时清理 `73b08c1`（0.4.7）误提交的 `undefined/.weacpx/plugins/package.json` 并加入 `.gitignore`。
- **微信 session 过期凭证热切换：** 替换 errcode -14（session expired）时的 60 分钟死循环等待为 30 秒凭证恢复轮询——monitor 检测到 `weacpx login` 写入的新 token 后自动热切换所有依赖状态（baseUrl、token、accountId、configManager、syncBuf、dedup 窗口、session pause、context tokens）并恢复 getUpdates 循环，无需重启 daemon。新增 `resetSessionPause` 清除指定账号的暂停状态；`pollForFreshCredentials` 支持同账号刷新 token 与新账号 QR 登录两种恢复路径。

## [channel-feishu 0.1.2] - 2026-05-19

> `@ganglion/weacpx-channel-feishu` 单独发布；weacpx 本体保持 `0.4.8` 不变。

### Added

- **飞书卡片思考过程展示：** 飞书 channel 现在把 acpx 的 `agent_thought_chunk`（经 0.4.8 引入的 `onThought` 侧通道）渲染进流式卡片里一个**始终折叠**的 `🧠` 面板，header 显示「已思考 N 秒」（首个到最近一个思考片之间的活动跨度）。`onThought` 为优先数据源，回答文本内嵌的 `<think>` / `<thinking>` / `<thought>` 标签解析作为回落，兼顾走侧通道的 acpx 与内嵌标签的 agent。static（非卡片）模式不展示思考，与 `onToolEvent` 行为一致。

### Changed

- **思考面板形态：** 思考面板从常驻展开的普通 markdown 元素改为始终折叠的 `collapsible_panel`，与工具调用面板形态一致；思考内容变化时强制走全量 `card.update`，确保折叠面板内容刷新。

## [0.4.8] - 2026-05-19

### Added

- **`onThought` 思考侧通道：** 新增结构化的 `onThought` 侧通道，把 acpx 的 `agent_thought_chunk`（代理推理）作为原始 chunk 透传给注册了 `ChatRequest.onThought` 的 channel / 插件；`acpx-cli` 与 `acpx-bridge` 两种 transport 均支持。思考与回答文本分流，内置微信 channel 不展示思考，channel 可按需消费。
- **bridge 协议 `prompt.thought` 事件：** bridge 协议新增 `prompt.thought` 流式事件，bridge-runtime / bridge-server / bridge-client 一路转发，使 bridge 模式会话也能把推理 chunk 透传给 channel runtime。

### Changed

- **tool_call_update 渲染回落 `rawOutput`：** 工具调用更新摘要在 `rawInput` 没有可展示文本时回落到 `rawOutput`，避免 verbose 模式下工具调用细节为空。
- **daemon/runtime 路径尊重 `WEACPX_CONFIG`：** daemon 与 runtime 路径解析现在跟随 `WEACPX_CONFIG`，使用替代 config 路径时，daemon 状态、日志与 doctor 检查都落到对应的 `runtime/` 目录。
- **微信账号发现回落已有凭证：** 二维码登录的账号索引缺失或过期时，微信账号发现回落到已有的凭证文件。
- **版本升级：** `weacpx` 升至 `0.4.8`，`@ganglion/weacpx-channel-feishu` 与 `@ganglion/weacpx-channel-yuanbao` 升至 `0.1.1`。

### Fixed

- **飞书出站 mention 归一化：** 发送前统一 `<at id=...>` / `<at open_id=...>` 等 mention tag 变体，修复飞书出站 @ 处理。
- **飞书瞬时错误有限重试：** 飞书消息发送、媒体上传、媒体下载遇到 502 / 503 / 504 瞬时错误时增加有限重试。
- **元宝流式 Markdown 修复：** 修复元宝流式 Markdown 拼接——修复断裂的管道表格、保留代码/数学块、拆掉只含表格的 markdown fence，并避免 flush 不完整的表格/fence 内容。
- **发布 CI 修复：** 依赖升级后同步 `package-lock.json`，并在根 publish workflow 中统一使用 `npm ci`。

## [0.4.7] - 2026-05-18

### Added

- **`/session tail [N]` 命令：** 补拉当前会话的历史输出，用于 in-flight checkpoint 可视化。acpx-cli 与 acpx-bridge 两种 transport 均支持，默认 50 行，上限 500 行。
- **acpx 0.8.0 升级：** `acpx` 依赖从 `^0.6.1` 升级到 `^0.8.0`。
- **transport.permissionPolicy 支持：** 配置中新增 `transport.permissionPolicy` 字段，用于透传 `--permission-policy` 到 acpx 命令行。acpx-cli 与 acpx-bridge 两种 transport 均支持。`/config set transport.permissionPolicy` 可热更新。
- **tool_call_update 结构化事件增强：** `ToolUseEvent` 新增 `locations`、`rawOutput`、`content` 可选字段，streaming prompt 解析层从 acpx `tool_call_update` 事件中透传。
- **queue-owner payload 增强：** `QueueOwnerPayload` 新增 `promptRetries` 与 `sessionOptions`（含 `model`、`allowedTools`、`maxTurns`、`systemPrompt`）字段，支持更细粒度的 queue owner 会话配置。

### Changed

- **acpx 升级后 transport 命令参数适配：** `acpx-cli` 与 `acpx-bridge` 两个 transport 在生成 acpx 命令行参数时，条件注入 `--permission-policy` flag；当值为非空字符串时才注入。
- **bridge runtime permissionPolicy 透传：** `BridgeRuntimeOptions` 扩展 `permissionPolicy` 字段；`updatePermissionPolicy` 接口同步扩展；`buildPermissionArgs` 在 bridge 侧注入 `--permission-policy`。

## [0.4.6] - 2026-05-18

### Changed

- **MCP 工具面收敛 16 → 11。** `task_wait` 并入 `task_watch`(见下);`task_reject` 并入 `task_cancel` —— `task_cancel` 现在能取消任何非终态任务,取消一个尚未批准的任务等同于拒绝;`group_new` / `group_get` / `group_list` / `group_cancel` 四个工具替换为单个 `delegate_batch`:传一个任务数组即可,底层自动建组,整批结果一次性回注,无需协调者手工维护 groupId 状态机。
- **MCP 提示词三层去重。** 流程指引此前在 server instructions、工具 `description`、结果 `Next:` 文本里各讲一遍;现在以结果 `Next:` 文本为唯一权威来源,instructions 与 description 收敛为"做什么 + 何时用"。

### Removed

- **`task_wait` 工具。** 它是 `task_watch(mode=until_attention_or_terminal)` 的真子集 —— 后者同样阻塞到 attention/terminal,并额外内联返回事件流与任务快照。迁移:用 `task_watch` 替代;阻塞等待用 `until_attention_or_terminal` 模式,超时后以 `afterSeq=nextAfterSeq` 续轮询。注意默认超时由 5 分钟变为 1 分钟(可用 `timeoutMs` 调整,上限 20 分钟)。
- **`coordinator_follow_up_human_package` 工具。** 多轮人工问询改为:解决当前问询包后,用 `coordinator_request_human_input` 重新发起。

### Added

- **`delegate_batch` 工具。** 一次派发多个子任务;2 个及以上自动归入一个组,整批终态后结果一并回注。单个失败的任务带 `error` 字段返回,不影响其余任务。

## [0.4.5] - 2026-05-17

### Added

- **MCP 任务编排与 agent CLI：** 新增 agent CLI 与 MCP task 支持，coordinator 可通过 `delegate_request` 派遣子任务，并用原生 MCP task handle（`tasks/get` / `tasks/result` / `tasks/list` / `tasks/cancel`）跟踪。
- **acpx 内置 agent 模板：** 新增 acpx built-in agent templates，开箱即用地配置 codex / claude / gemini / opencode 等 agent。
- **`task_watch` 事件流编排：** 新增 `task_watch` 长轮询工具，基于 `afterSeq` / `nextAfterSeq` 事件游标推进；任务事件持久化为 `events[]`（200 条环形缓冲），支持 `next_event` 与 `until_attention_or_terminal` 两种模式。
- **委派进度可见：** MCP task 现在透传 worker 的实时进度（`[PROGRESS]` 行解析），coordinator 无需阻塞即可观察子任务进展。

### Changed

- **避免 MCP task 自动阻塞：** 派遣后默认返回 `running` 句柄，不再自动进入 `input_required` 等待；提示词引导优先用 `task_get` / `task_watch` 做非阻塞快照，仅在显式需要时调用 `task_wait`。
- **MCP task / agent CLI 加固：** 收紧进度解析边界、watcher 缓存上限（256）与超时钳制，修复独立进度段及正常输出后的进度行解析。

### Fixed

- **委派结果文本截断：** `extractPromptOutput` 此前只保留最后一段连续的 `agent_message_chunk`，worker 在回答中途调用工具会导致回复被切碎、只剩尾部片段。现在按顺序拼接所有消息块，跳过中间的工具调用/思考/非 JSON 噪声行。
- **MCP contested task 状态：** 修正争议复核任务的状态流转。

### Tests

- 新增 agent CLI、MCP server / tools / transport、orchestration server/service、progress-line-parser、`task_watch` 等套件的单元测试；更新 prompt-output / bridge-server / acpx-cli-transport 用例断言完整回复。

## [0.4.4] - 2026-05-15

### Added

- **Perf debug mode for Weixin turns:** 新增 `logging.perf.enabled` 开关，开启后把一次 Weixin 入站消息的关键耗时写入独立的 `~/.weacpx/runtime/perf.log`，包括 `turn.received`、`agent.dispatched`、router/session/transport checkpoint、reply 文本发送与 `turn.done` 汇总。默认关闭。
- **出站媒体性能标记：** Weixin outbound media 发送现在记录 `reply.media_sent` / `reply.media_done`，提供安全路径校验 + Weixin CDN 上传 + 媒体消息发送的粗粒度真实耗时与 sent/failed/rejected/dropped 汇总。

### Changed

- **日志滚动复用：** app log 与 perf log 共用抽出的 rotating-file writer helper，但各自保持独立 write chain，避免互相阻塞。
- **Runtime paths 暴露 perf log 路径：** `resolveRuntimePaths()` 现在包含 `perfLogPath`，`buildApp()` 使用该路径初始化 perf tracer。

### Fixed

- **Perf outcome 语义修正：** prompt abort / 已 abort / turn AbortError 不再误记为 error；transport 层用 `localOutcome` 区分 `ok` / `error` / `aborted`，Weixin turn AbortError 记录为 `outcome="aborted"` 并跳过错误通知。
- **`/session attach` perf 完整性：** attach 已存在 transport session 成功后也会发出 `session.ready` mark，与新建 session 路径保持一致。
- **Perf 故障降级：** perf log 连续 IO 失败后 tracer 进入 noop，且 app log breadcrumb 写入失败也不会产生 unhandled rejection 或影响业务。

### Docs

- 更新 `config.example.json`、`docs/config-reference.md`、`docs/commands.md`、`docs/config-command.md`，说明 `logging.perf.*` 配置、重启生效限制，以及 `/config set` 不支持动态修改 perf logging。

### Tests

- 新增 perf tracer / writer / buildApp / ConsoleAgent / CommandRouter / Weixin turn 覆盖，包括正常 prompt lifecycle、error/abort 负路径、outbound media rejected、`/session attach` `session.ready`、permanent failure noop 与 appLogger rejection 防护。

## [0.4.3] - 2026-05-15

### Changed

- **MCP 工具引导更完整：** 给 weacpx MCP server 加上"完整生命周期"引导，让外部 coordinator agent（Claude Code / Codex / OpenCode 等）不再因为不知道下一步该调用哪个工具而卡住。三层叠加：
  - **Server-level `instructions`**：新增 `WEACPX_MCP_SERVER_INSTRUCTIONS` 常量，通过 MCP `Server` 第二参数下发完整生命周期说明（delegate → wait → 按 `attention_required` 子状态分支 → 续 wait → task_get 汇报；含 `task_approve` 后回到 wait 的循环；含 batching / cancellation / discovery 等辅助路径）。
  - **每个工具的 `description` 加 "Use after X / before Y"**：`delegate_request`、`task_wait`、`task_get`、`task_approve` / `task_reject`、`task_cancel`、`coordinator_answer_question`、`coordinator_review_contested_result`、`worker_raise_question`（标注 "Worker-side only"）、group_* 全部加上指向下一步的工作流提示。
  - **结果文本里加 `Next:` 提示**：`renderDelegateSuccess`（按 `running` / `needs_confirmation` 分支）、`renderTaskWaitResult`（按 `terminal` / `attention_required` / `timeout` 分支；`attention_required` 进一步按 `needs_confirmation` / `blocked or waiting_for_human` / `reviewPending` 路由到对应工具）、`renderTaskApprovalSuccess`（指向 `task_wait`）都会在返回里追加 `Next:` 行。
- **External coordinator MCP registry 过滤：** `coordinator_request_human_input` 与 `coordinator_follow_up_human_package` 对 external coordinator 会硬抛 `"human input routing is not configured for external coordinator"`。MCP server 现在在 identity 解析时识别 external 会话（通过 `prepareMcpCoordinatorStartup` 的 `kind === "external-coordinator"`），并在 `buildWeacpxMcpToolRegistry` 阶段把这两个工具过滤掉，registry 规模从 16 → 14。Internal coordinator（WeChat 逻辑 session 走 MCP 的少见路径）保持 16 个工具不变。

### Removed

- **`OrchestrationTaskStatus` union 删除 `"pending"`：** 调查确认无任何代码路径会把 `task.status` 写成 `"pending"`（13 处 `task.status =` 赋值全部走其它分支；两个 task 构造点只用 `running` / `needs_confirmation`；`RecordWorkerReplyInput.status` 类型收窄到 `completed | failed | cancelled`；`previousStatus` 恢复路径前已 `assertNeedsConfirmation`）。同步清理 `state-store.ts isTaskStatus` 校验器、`isAttentionRequiredTask` 预判、`pendingApprovalTasks` 计数器、MCP `taskStatusSchema` / cast、`orchestration-server` 的 task list filter enum、以及一个 test fixture / test helper。**保留**所有 `"pending" | "running" | "terminal"` 的 group 过滤器（这是另一个语义层："组里有待审批任务"）。

### Tests

- 新增 MCP 工具引导覆盖：`delegate_request` running-path 的 `Next:` 提示、`task_wait` 三种 status 各自的 `Next:` 文本、`task_wait` 描述里 attention_required 子状态分支、`task_approve` 结果文本的 `task_wait` 链接、server `instructions` 的关键关键字（含 approval loop "After task_approve, return to step 2"）。
- 新增 external / internal coordinator registry 区分覆盖：external 走 `buildWeacpxMcpToolRegistry` 返回 14 工具且不含两个 human-input 工具；internal 返回 16 工具且都含；`createMcpStdioIdentityResolver` 在 existing-session 路径不带 `isExternalCoordinator` 字段。
- 负向断言保证回归：attention_required 文本里禁止再出现 `pending or needs_confirmation` 或 `coordinator_request_human_input`；`task_wait` 描述里禁止出现 `coordinator_request_human_input`；server `instructions` 同步约束。

## [0.4.2] - 2026-05-14

### Changed

- **首次启动等待 UI：** `weacpx start` 在 onboarding 后进入“正在创建初始会话”阶段时，TTY 下显示带 spinner 的等待行（`elapsed / timeout`），超过 20s 追加“首次启动可能需要准备依赖和运行环境”提示，并支持按 `Ctrl+B` 跳过等待、`Ctrl+C` 正常中断；非交互环境保持静默回退。
- **启动失败诊断更完整：** `weacpx start` / `weacpx restart` 失败时除 `Stderr` 路径外，新增打印 `App Log` 路径（`~/.weacpx/runtime/app.log`），方便第一时间定位首次启动失败原因。

### Tests

- 新增 `tests/unit/cli-startup-wait-ui.test.ts` 覆盖等待行渲染、Ctrl+B 跳过、Ctrl+C 中断与非交互回退；扩充 `tests/unit/cli.test.ts` 与 `tests/unit/daemon/daemon-controller.test.ts` 覆盖 `startupWait` 透传以及失败路径下的 App Log 提示。

## [0.4.0] - 2026-05-14

> 🎉 **正式发布。** `npm install weacpx` 现在默认获取 0.4.0；channel 插件 `@ganglion/weacpx-channel-feishu` 与 `@ganglion/weacpx-channel-yuanbao` 同步升至 `0.1.0` 正式版。0.4.0-beta.0 引入的 channel/plugin 架构、CLI 与发包工具链请见下方 beta.0 条目，本条目记录 beta 系列以来的增量改动。

### Added

- **Feishu channel 流式卡片体验：** `@ganglion/weacpx-channel-feishu` 新增 streaming card + abort + typing + permission UX，引入 ToolUseStore 与可折叠的 tool-use 面板、实时刷新的 elapsed 页脚、进程级 shutdown 钩子注册表；卡片在关停时优雅终止并保留终态，避免遗留半成品卡片。
- **Yuanbao channel 群组与媒体能力：** `@ganglion/weacpx-channel-yuanbao` 新增群历史抓取、引用解析、@-bot 自动回复识别，inbound 图片/文件下载到 `mediaStore`；outbound 改为 markdown-aware 队列并支持 merge-text 策略；日志脱敏、引用回执去重与 abortSignal 线程化。
- **Transport tool-event 结构化侧通道：** 新增 `ToolUseEvent`/`ToolUseKind` 公开类型，acpx-cli 与 acpx-bridge 串行化 `onToolEvent` 回调，prompt 接口新增 `toolEventMode`（`text` / `structured` / `both`）；bridge 协议、router、agent 一路转发结构化事件，channel 实现可按需消费。
- **`formatToolUseEventForText` 与 `TOOL_KIND_EMOJI`：** 共享文本渲染 helper，避免 channel 间漂移；channel 也可继续仅消费 `onText` 走 best-effort 文本路径。

### Changed

- **MCP stdio 加固：** `runWeacpxMcpServer` 在 Windows 上正确响应 SIGINT/SIGTERM/SIGBREAK、stdin EOF 与父进程消失；shutdown 诊断改为单火（一次事件一次日志），3s force-exit 兜底保留。
- **MCP 工具响应清理：** `coordinator_request_human_input` / `coordinator_follow_up_human_package` 触发 `QuotaDeferredError` 时不再把内部 `chatKey` 透传到 `structuredContent`；`formatToolError` 优先按 `error.code` 识别连接失败（`ECONNREFUSED`/`ENOENT`/`ECONNRESET`/`EPIPE`），不再依赖错误文本正则。
- **MCP transport 一致性：** `delegateRequest`、`listTasks` 的 optional 字段统一用 `!== undefined`，避免未来增加 boolean 字段时被 truthy 检查吞掉 `false`。
- **MCP CLI flag 解析合并：** `--coordinator-session` / `--source-handle` / `--workspace` 三个 100% 重复的解析模板抽成共享 `parseStringFlag`；现有 env/CLI 行为不变。
- **Reply mode 默认值：** Feishu channel 默认 `replyMode: "auto"`，与微信路径保持一致；reply quota 仅在微信路径生效，其他 channel 不再被 quota 限制。
- **Verbose tool 输出修复：** transport 在 `session.replyMode` 未定义时也会应用 `formatToolCalls`，避免 verbose 模式下工具调用细节被吞掉。

### Fixed

- **微信 state dir 在 Windows 上的创建：** 修复跨平台路径解析问题，避免初次启动时因目录缺失导致状态文件写入失败。
- **Feishu streaming card 抢占：** seed-during-abort 竞态、element 快路径正文截断到 `maxChars`、多卡片并发 abort 期间的 authorization 取消；卡片 footer 在终态下保留 elapsed 文本不被覆写。
- **`inferWorkspaceFromRoots` 弃用标记：** MCP identity resolution 主流程已不再走 MCP roots 推断，函数加 `@deprecated` JSDoc 提示未来移除。

### Tests

- 新增 transport `toolEventMode` / `formatToolUseEventForText` / acpx-bridge tool-event wire-format / acpx-cli onToolEvent-only 等覆盖；扩充 channel-feishu streaming card 的 shutdown reset、ToolUseStore、tool panel、live elapsed 测试；新增 channel-yuanbao 群组历史、媒体、markdown 队列、abort 测试。
- 更新 `tests/unit/mcp/weacpx-mcp-server.test.ts` 中 shutdown-hooks 测试断言为单火语义；更新 `tests/unit/mcp/weacpx-mcp-tools.test.ts` 的 `deferred_quota` 结构化内容不再包含 `chatKey`。

### Docs

- 更新 `docs/config-reference.md` 与 `packages/channel-feishu/README.md` 反映 Feishu streaming card / tool-use panel / shutdown 钩子配置。
- `src/transport/types.ts` 与 `src/transport/tool-use-text-format.ts` 的代码注释补充 `toolEventMode` / `onToolEvent` 的异步语义，以及 `formatToolUseEventForText` 作为 best-effort 文本适配器的边界说明。

## [0.4.0-beta.0] - 2026-05-11

> ⚠️ **预发布版本（prerelease）。** 通过 `npm install weacpx@next` 或 `npm install weacpx@0.4.0-beta.0` 获取；`npm install weacpx`（默认 `latest` 标签）仍指向 0.3.x 稳定版。本次为新插件架构的首个公开预览，欢迎试用反馈，正式版预计随 0.4.0 一同发布。

### Added

- **Channel 插件运行时：** 新增 `weacpx/plugin-api` 公开入口，配套 `src/channels/` 与 `src/plugins/` 提供 channel 注册表、scope、媒体存储、出站媒体安全校验、插件加载/校验/诊断/CLI、known-plugins 列表，外部 npm 包可在不依赖内部模块的情况下实现自定义 channel。
- **channel-feishu / channel-yuanbao 拆分：** 飞书与腾讯元宝 channel 独立为 `@ganglion/weacpx-channel-feishu`、`@ganglion/weacpx-channel-yuanbao`，仅依赖公开的 `weacpx/plugin-api`，按需 `npm install` 即可启用。
- **Channel/Plugin CLI：** 新增 `weacpx channel|ch list|show|add|rm|enable|disable [--account <id>]` 与 `weacpx plugin list|add|update|remove|enable|disable|doctor|known`，支持多账号 bot 与第三方插件管理；新增 `weacpx restart` 守护进程重启子命令，并提供更友好的启动失败提示。
- **Command Policy：** 新增 `command-list` / `command-policy`，slash 命令现在按 channel / 权限策略声明式启用，便于不同 channel 暴露不同命令面。
- **DebouncedStateStore：** 新增防抖 state store，将突发的状态变更聚合为单次磁盘写入，保留 last-write-wins 语义。
- **发包验证工具链：** 新增 `scripts/verify-publish.mjs`（基于 `bun pm pack --dry-run` 的多包内容/peer-dep/exclusion 校验）、`scripts/smoke-local-install.mjs`（把三个 tarball 装进临时项目并跑 `weacpx --version`），以及 `bun run verify:publish` / `publish:plugins` 脚本。
- **Bun workspace + plugin-api 构建：** 仓库切换为 bun workspace，根包与 `packages/channel-*` 同源；新增 `tsconfig.plugin-api.json` 与 `build:plugin-api` 让 `weacpx/plugin-api` 同时输出 `.js` 与 `.d.ts`。
- **新增文档：** `docs/channel-management.md`、`docs/plugin-development.md`、`docs/code-wiki.md`，更新 README/AGENTS/commands/config-* 反映新的 channel/plugin 架构。

### Changed

- **配置结构升级：** `wechat.replyMode` 被更通用的 `channel` 配置块取代（`type`、`replyMode`、channel 专属 `options`），并新增 `plugins`、按 channel 的运行时配置；旧的 `wechat.replyMode` 字段仍可通过兼容路径加载。
- **运行时全面接入 ChannelRuntime：** `buildApp`、`runConsole`、`console-agent` 注入 `MessageChannelRuntime`，编排进度/协调器消息/任务完成通知统一通过已注册的 channel 路由，不再硬编码到微信路径。
- **微信路径迁移到共享 channel API：** 微信 messaging、monitor、agent、quota-manager 改用 `src/channels/` 的媒体存储、出站媒体安全校验、入站媒体描述符、账号路由等共享能力；bridge runtime/server、transport prompt-media、sessions service、mcp server/tools、orchestration service、doctor smoke-check、logging 同步对齐。
- **私有文件原子写入加固：** `private-file.ts` 用 `proper-lockfile` + `write-file-atomic` 替换手写实现，并发写入串行化、Windows AV/EPERM 抖动可重试，写入完成后强制 `fsync`。
- **Plugin compat：** 兼容性比较时把当前 weacpx 版本中的预发布后缀视为其基础发行版（如 `0.4.0-beta.0` 视为 `0.4.0`），插件作者无须为每个 prerelease tag 额外声明。
- **版本升级：** weacpx 升至 `0.4.0-beta.0`，`@ganglion/weacpx-channel-feishu` / `@ganglion/weacpx-channel-yuanbao` 均为 `0.1.0-beta.0`，channel 包的 `peerDependencies.weacpx` 收紧到 `>=0.4.0-0`，要求 weacpx 0.4.x 起的核心 API。

### Fixed

- **`readVersion` 安装/开发布局兼容：** `src/version.ts` 同时支持 `dist/cli.js → ../package.json` 与 `src/version.ts → ../package.json` 两种布局，避免在 `npm install` 后无法读取版本。
- **跨平台 `run-tests` 脚本：** Windows 下使用 `npx.cmd` 与 `shell: true` 启动子进程，避免 ENOENT。

### Tests

- 新增 `tests/unit/channels/`（registry/scope/media-store/cli/plugin-boundary/weixin-channel/moved-channel-hints）、`tests/unit/plugins/`（loader/validator/doctor/cli/compatibility/known-plugins/package-manager/config/api-types）、`tests/unit/packages/`（channel-feishu / channel-yuanbao 的 channel/config/inbound/media/plugin/send/provider）等覆盖。
- 新增 `tests/unit/util/private-file.test.ts`、`tests/unit/cli-help.test.ts`、`tests/unit/commands/command-policy.test.ts`、`tests/unit/scripts/verify-publish.test.ts`、`tests/unit/version.test.ts`，并扩充 cli/main/run-console/orchestration/sessions/transport/weixin 现有测试以覆盖 channel runtime 注入。

### Docs

- 新增 `docs/channel-management.md`、`docs/plugin-development.md`、`docs/code-wiki.md`；更新 README、AGENTS、`docs/commands.md`、`docs/config-command.md`、`docs/config-reference.md`、`docs/developments.md` 反映新的 channel/plugin 命令面与 workspace 发包流程。

## [0.3.2] - 2026-05-01

### Added

- **外部 MCP 协调器自动发现：** `weacpx mcp-stdio` 现在支持自动从 MCP roots 推断工作区并生成协调器会话标识，`--coordinator-session` 参数变为可选；新增 `inferExternalCoordinatorSession` 与 `inferWorkspaceFromRoots` 智能推断逻辑。
- **任务等待工具：** 新增 `task_wait` MCP 工具，支持 worker 轮询等待任务完成或需要人工介入，带可配置的超时与轮询间隔上限。
- **Prompt 媒体支持：** Transport prompt 接口新增 `PromptMedia` 类型，支持图片文件作为结构化 prompt 输入，自动进行 MIME 类型检测与大小校验。
- **外部协调器注册：** 编排服务新增 `registerExternalCoordinator` 方法，支持外部 MCP 客户端注册为协调器，与现有 worker/session 机制隔离。

### Changed

- **版本升级至 0.3.2**，`acpx` 依赖升级至 `^0.6.1`。
- **编排服务并发安全增强：** `OrchestrationService` 与 `SessionService` 新增 `AsyncMutex` 状态锁，避免并发操作导致状态不一致。
- **`mcp-stdio` 命令增强：** 新增 `--workspace` 参数支持，协调器会话与工作区绑定逻辑更完善，启动前会校验 workspace 配置有效性与会话冲突。
- **README 文档更新：** 精简项目定位说明，补充外部 MCP 接入说明与更多 Agent 支持。

### Tests

- 新增 `infer-coordinator-identity`、`parse-coordinator-workspace`、`prompt-media`、`task-wait-timeouts`、`weacpx-mcp-transport` 等单元测试。
- 大幅扩充 `orchestration-service`、`orchestration-client`、`orchestration-server`、`session-service`、`state-store`、`bridge-server`、`cli`、`main`、`acpx-cli-transport`、`acpx-bridge-transport`、`handle-weixin-message-turn` 等测试覆盖。

### Docs

- 新增 `docs/external-mcp.md`：外部 MCP 协调器接入指南。

## [0.3.1] - 2026-04-28

### Added

- **本机 Workspace CLI：** 新增 `weacpx workspace list|add|rm`，并支持 `weacpx ws ...` 简写，可直接把当前终端目录注册到 `~/.weacpx/config.json`，方便在微信里通过 `--ws <name>` 引用常用项目。

### Changed

- **版本升级至 0.3.1。**
- **配置与状态文件写入更安全：** `config.json` 与 `state.json` 改为私有权限的原子写入，减少写入中断导致文件损坏或权限过宽的风险。
- **State 解析更严格：** 加强 session 与 chat context 结构校验，状态文件异常时会给出更明确的诊断信息。
- **进程终止语义更准确：** 区分 detached 进程组与普通子进程，避免误用负 PID 终止非 detached 子进程；acpx CLI 超时时会主动 abort 底层命令。
- **README 使用说明更新：** 精简项目定位说明，并补充 workspace CLI 用法。

### Fixed

- **日志脱敏增强：** JSON 日志体会自动遮蔽 token、signature、context token 以及用户消息正文，避免敏感内容落盘。
- **出站媒体路径收紧：** Agent 返回的远程媒体 URL 不再被自动下载发送，本地媒体也必须位于媒体临时目录或当前工作区内，避免越权读取/发送本机文件。
- **默认配置生成更稳健：** 当打包后的默认配置模板缺失时，会回退到内置默认配置。

### Tests

- 新增 workspace CLI、私有文件权限、state 校验、日志脱敏、媒体路径拦截、进程终止与 CLI 超时 abort 等单元测试覆盖。

## [0.3.0] - 2026-04-28

### Added

- **任务编排与多 Agent 委派：** 新增 `/delegate` / `/dg`、`/tasks`、`/task`、`/groups`、`/group` 系列命令，支持从当前主线会话委派子任务、查看任务状态、审批/拒绝待确认任务、取消任务以及按任务组批量管理。
- **MCP 编排服务：** 新增 `weacpx mcp-stdio --coordinator-session <session>`，为 acpx queue owner 注入 weacpx MCP tools，支持 worker 向 coordinator 回传结果、发起阻塞问题、请求人工输入与继续编排。
- **编排运行时与 IPC：** 新增 orchestration service/client/server、Unix/Windows IPC endpoint、任务/任务组持久化状态、worker 绑定、结果注入、coordinator 自动唤醒与进度心跳。
- **微信编排通知：** 新增任务完成/失败通知、worker 进度通知、coordinator 消息投递、跨账号通知选择，以及人工问题包/结果包渲染。
- **微信消息配额管理：** 新增按 chatKey 维护的 mid/final 消息预算、最终回复分页暂存、`/jx` 继续发送剩余内容、超额 heads-up 提示与配额事件日志。
- **缺失可选依赖恢复：** 新增 optional dependency 识别、父级 package 路径发现、自动安装与重试流程，降低 agent 运行时因缺依赖中断的概率。
- **诊断与文档：** `weacpx doctor` 新增编排健康检查；新增 `docs/commands.md`、`docs/weacpx-group-usage-guide.md`，并扩充配置、测试与 README 文档。

### Changed

- **版本升级至 0.3.0**，`acpx` 依赖升级至 `^0.5.3`，并新增 `@modelcontextprotocol/sdk`、`zod`、`zod-to-json-schema` 依赖。
- **默认微信回复模式改为 `verbose`：** `wechat.replyMode` 现在支持 `stream` / `final` / `verbose`，verbose 模式会展示更丰富的工具调用与进度信息。
- **Transport 提示链路增强：** prompt 支持传递 MCP 身份、桥接 `session.note`/`session.progress` 事件、工具调用格式化、分段聚合与配额门控。
- **配置与状态模型扩展：** 新增 `orchestration` 配置项、编排状态迁移与 state 结构校验，workspace 路径会进行更一致的规范化处理。
- **会话管理增强：** 新增 `/session rm <alias>`，移除会话时会检查活跃编排任务、清理 chat context，并在安全时释放底层 transport session。
- **守护进程与运行时路径增强：** runtime 目录现在同时用于 daemon 状态、日志与 orchestration socket；停止守护进程时改进进程树终止能力。
- **命令帮助与渲染更新：** `/help` 纳入编排主题，任务、任务组、进度、取消与错误信息以更结构化的中文文案展示。

### Fixed

- **Bridge/CLI 创建会话兼容性：** 当 acpx 不支持 `--verbose` 或 stderr 提示缺失可选依赖时，会自动降级/解析并给出可恢复提示。
- **长回复消息可靠性：** 修复超长最终回复一次性发送过多导致丢失的问题，改为预算内发送、剩余内容暂存并可通过 `/jx` 继续拉取。
- **Worker 结果注入可靠性：** coordinator 唤醒失败或消息配额耗尽时不再误标记任务结果为已注入，后续唤醒可重试。
- **微信发送错误诊断：** 对非 2xx 响应和 `errcode` 非 0 的响应统一封装，日志与提示中保留 endpoint、状态码和微信错误信息。

### Tests

- 新增 orchestration、MCP、quota、segment aggregator、optional dependency recovery、bridge protocol、微信通知与 `/jx` 等专项单元测试。
- 扩充 main/runtime、command router、state store、transport、doctor 和微信消息处理测试覆盖。

## [0.2.2] - 2026-04-13

### Added

- **Bridge 请求调度器：** 新增 `BridgeRequestScheduler` 模块，支持在 Bridge 侧对请求进行调度，使 `/cancel` 可以绕过卡住的 prompt 而不会与其他 cwd/agent 的请求冲突。

### Fixed

- **`/cancel` 会话恢复：** 当底层 transport session 丢失时（如进程异常退出），`/cancel` 会自动尝试恢复会话后再执行取消操作。
- **微信消息流阻塞：** 修复 normal 类型的微信消息在特定场景下被阻塞的问题，现在 `/cancel` 可以绕过阻塞继续执行。

## [0.2.1] - 2026-04-09

### Added

- **`weacpx doctor` 命令：** 新增本机环境诊断工具，默认检查 config / runtime / daemon / wechat / acpx / bridge 六个维度；支持 `--verbose` 展开技术细节、`--smoke` 执行真实 transport 级 prompt 检查、`--agent` / `--workspace` 指定 smoke 参数。
- **`weacpx version` 命令：** 新增版本查看，支持 `weacpx version`、`weacpx --version`、`weacpx -v` 三种写法。
- **CLI 新增 `--help` / `-h` 快捷参数。**

### Fixed

- **微信消息重复处理：** 新增滑动窗口去重机制，避免同一条消息被重复执行。
- **下划线内容被错误清理：** 修复包含下划线的 workspace 名称（如 `ec_fenqile_m`）和 Windows 路径在微信消息中被错误转换的问题。
- **会话快捷创建名称重复：** `/ss <agent> -d <path>` 生成的会话名不再重复包含 workspace 名（如 `weacpx:weacpx:codex` → `weacpx:codex`）。
- **Windows 下第三方文件锁导致会话创建失败：** 新增自动修复机制，当 `acpx sessions new` 因 EPERM 失败时自动恢复并重试。
- **Bridge transport 现已完整支持 Windows：** 会话创建不再依赖 Unix shell 脚本，直接调用 acpx。

## [0.2.0] - 2026-04-06

### Added

- **命令模块重构：** 将 `CommandRouter` 拆分为独立 handler 模块（`handlers/session-handler`、`handlers/agent-handler`、`handlers/workspace-handler`、`handlers/permission-handler`、`handlers/config-handler`、`handlers/help-handler` 等），提升可维护性和可测试性。
- **`/mode` 命令：** 新增 `/mode <modeId>` 和 `/mode show` 命令，支持在会话中切换 acpx 模式（如 code、plan 等）。
- **`/reply-mode` 命令：** 新增 `/reply-mode stream|final` 和 `/reply-mode show` 命令，支持按会话设置微信回复模式（流式分段回复或最终一次性回复）。
- **`/config` 命令：** 新增 `/config show` 和 `/config set <path> <value>` 命令，支持运行时查看和修改配置。
- **Bridge 流式 prompt：** Bridge 子进程新增流式 prompt 支持，通过 `prompt.segment` 事件实时回传中间输出；bridge server 新增 `setMode`、`updatePermissionPolicy` 方法。
- **消费者锁（Consumer Lock）：** 新增微信消费者锁机制（`consumer-lock`），防止多个 weacpx 进程同时消费微信消息，守护进程启动时自动获取锁，退出时释放。
- **会话索引解析：** 新增 `acpx-session-index` 模块，从 acpx sessions index 中解析 `agentCommand`，会话创建时自动记录并复用。
- **会话增强字段：** 逻辑会话新增 `transport_agent_command`、`mode_id`、`reply_mode` 字段，支持更完整的会话状态持久化。
- **`parseConfig` 导出：** `load-config` 的 `parseConfig` 函数现在公开导出，供 `ensure-config` 等模块复用。
- **`wechat.replyMode` 配置：** 新增 `wechat.replyMode`（`stream` | `final`）配置项，全局控制微信回复模式，默认 `stream`。
- **新增文档：** `docs/commands-module.md`、`docs/config-command.md`、`docs/daemon-module.md`。
- **新增测试：** bridge-env、bridge-runtime、command-router-config、command-router-interaction、command-router-recovery、command-router-session、ensure-config、run-console-consumer-lock、consumer-lock、execute-chat-turn、handle-weixin-message-turn 等。

### Changed

- **版本升级至 0.2.0**，acpx 依赖升级至 `^0.4.1`。
- **`nonInteractivePermissions` 默认值** 从 `"fail"` 改为 `"deny"`，同时移除了 `"allow"` 选项。
- **`SessionTransport` 接口变更：** 新增 `setMode`、`updatePermissionPolicy` 方法，移除 `listSessions` 方法。
- **Bridge server 请求校验增强：** 新增 `BridgeInvalidRequestError`，对 JSON 格式、字段类型、方法白名单进行严格校验，错误码区分 `BRIDGE_INVALID_REQUEST` 与 `BRIDGE_INTERNAL_ERROR`。
- **Bridge client 增强：** 新增 `terminalError` 状态，子进程退出后自动拒绝后续请求；writeLine 失败时直接 reject 而非静默忽略；支持流式事件分发。
- **`SessionService` 增强：** 新增 `getSession`、`setCurrentSessionMode`、`setCurrentSessionReplyMode`、`setSessionTransportAgentCommand` 方法；`toResolvedSession` 中对缺失的 agent/workspace 配置给出明确错误信息。
- **`StateStore` 增强解析：** 新增 `parseState` 函数，对 state JSON 进行结构校验，解析失败时给出更具诊断价值的错误信息。
- **守护进程状态区分：** `DaemonController` 新增 `indeterminate` 状态，当 PID 存在但状态文件缺失时阻止重复启动并给出明确错误提示。
- **进程树终止改进：** `terminateProcessTree` 现在使用进程组 ID（负 PID）发送信号，确保完整终止子进程树。
- **`runConsole` 消费者锁集成：** 启动时自动获取微信消费者锁，关闭时自动释放；冲突时记录详细日志。
- **微信消息处理重构：** 移除 `process-message.ts`，替换为 `execute-chat-turn.ts` 和 `handle-weixin-message-turn.ts` 模块。
- **命令路由测试重组：** 移除单一大文件 `command-router.test.ts`，拆分为 `command-router-session`、`command-router-config`、`command-router-interaction`、`command-router-recovery` 等专项测试文件。
- **package.json 描述更新：** `"使用微信 ClawBot 随时随地通过 acpx 控制 Claude Code、Codex 等 Agents。"`

### Removed

- 移除 `src/weixin/messaging/process-message.ts`（被新模块替代）。
- 移除 `nonInteractivePermissions: "allow"` 选项。
- 移除 `SessionTransport.listSessions` 方法。
- 移除 `render-text.ts` 中不再使用的辅助函数。
- 移除 `src/formatting/render-text.ts` 中的 `renderHelpText`、`renderAgents`、`renderWorkspaces`（迁移至各自 handler）。

## [0.1.7] - 2026-04-01

### Added

- 新增 `docs/commands-module.md`（命令路由模块架构说明）与 `docs/daemon-module.md`（守护进程子系统概述），补充 `docs/testing.md` 参考路径说明。
- 新增 `src/commands/router-types.ts`（统一上下文与 Ops 接口类型）与 `src/commands/transport-diagnostics.ts`（transport 错误摘要复用工具）。

### Refactored

- `command-router.ts` 拆分为 8 个独立 handler 文件：`agent-handler`（`/agent add`、`/agent rm`）、`help-handler`（`/help`）、`permission-handler`（`/permission mode`、`/permission auto`）、`session-handler`（会话创建/绑定/切换/prompt/cancel/status）、`session-recovery-handler`（会话创建失败渲染与恢复）、`session-reset-handler`（`/session reset`）、`session-shortcut-handler`（`/session shortcut`）、`workspace-handler`（`/workspaces`、`/workspace new`、`/workspace rm`）。`command-router.ts` 本身转为轻量调度层。
- `tests/unit/commands/command-router.test.ts`（约 900 行）拆分为 `command-router-config.test.ts`、`command-router-interaction.test.ts`、`command-router-recovery.test.ts`、`command-router-session.test.ts` 四个专项测试文件，并抽取 `command-router-test-support.ts` 共享测试辅助函数。
- `SessionTransport` 接口移除已废弃的 `listSessions()` 方法，同时从 `acpx-cli` 与 `acpx-bridge` 两个 transport 实现中移除对应逻辑。

### Fixed

- 修复 Windows 环境下媒体临时文件路径硬编码为 `/tmp/` 导致写入失败的问题。`process-message.ts` 改为使用 `os.tmpdir()`，并导出 `resolveMediaTempDir()` 供测试注入。
- `bridge-server.ts` 增强错误处理：抽取 `BridgeInvalidRequestError` 专门处理无效请求 ID 解析，将错误码区分为 `BRIDGE_INVALID_REQUEST` 与 `BRIDGE_INTERNAL_ERROR` 两类。

### Docs

- `AGENTS.md` 与 `CLAUDE.md` 更新构建命令说明，补充 `npx tsc --noEmit` 类型检查步骤与 `transport.permissionMode` 默认为 `approve-all` 的说明；同步更新 transport API 列表（新增 `setMode`，移除 `listSessions`）。

## [0.1.6] - 2026-03-31

### Added

- 新增会话 mode 管理命令：支持 `/mode` 查看当前逻辑会话已保存的 mode，并支持 `/mode <id>` 将 mode 透传到底层 `acpx set-mode`。
- 新增会话级 `transport_agent_command` 记录与恢复机制；当后端 session 丢失或 agent 命令变化时，可基于 transport session 索引恢复会话使用的实际 agent 命令。
- 新增 `/session reset` 指令及快捷别名 `/clear`，用于保留当前 alias、agent、workspace 的同时重建一个新的后端 session。

### Changed

- 命令路由现在会在创建、附加、重置逻辑会话后刷新并保存 transport 侧的 agent 命令；prompt 遇到 “No acpx session found” 时也会尝试恢复后重试一次。
- `SessionService` 与 transport 抽象已扩展为支持保存会话 mode、会话级 transport agent command，以及 bridge/cli 两种 transport 的 `setMode` 能力。
- `runConsole` 增强了 `SIGINT` / `SIGTERM` 的优雅退出处理；守护进程停止流程也增加了轮询等待与超时控制，减少残留进程与运行时文件未清理的问题。
- 默认配置模板补充了 `transport.permissionMode` 与 `transport.nonInteractivePermissions`，首次生成配置文件时会写入完整默认值。
- 测试脚本恢复了统一 test plan，先执行 `tsc --noEmit` 再逐个运行测试文件；同时补充了 `typescript`、`@types/bun` 与相关锁文件更新，保证本地 `npm test` 可直接通过。

### Docs

- 更新 `README.md`，补充 `/mode` / `/mode <id>` 的用法说明，并新增 adapter mode 参考说明。

## [0.1.5] - 2026-03-30

### Added

- ✨ **新增会话重置功能：** 引入了 `/session reset` 指令（及快捷别名 `/clear`），用于重置当前会话上下文，但保留当前的逻辑会话名称（alias）、智能体（agent）和工作区（workspace）。
- 🛑 **完善优雅退出机制：** 在控制台运行入口 (`runConsole`) 中添加了对 `SIGINT` 和 `SIGTERM` 信号的监听，通过 `AbortController` 通知 SDK 优雅关闭。
- ⏳ **守护进程关闭等待：** `DaemonController` 新增了停止守护进程时的轮询等待与超时机制，避免遗留僵尸进程或运行时文件清理不彻底。

## [0.1.4] - 2026-03-30

### Added

- 内置微信接入实现，不再依赖外部 `weixin-agent-sdk` 包完成运行时加载；仓库内新增登录、鉴权、消息收发、媒体处理、监控与存储相关模块。
- 新增微信二维码登录流程与本地账号凭证管理，包括账号索引、按账号保存凭证、登录状态检测，以及清理本机微信凭证的能力。
- 新增 `weacpx logout` CLI 命令；微信侧也增加 `/logout` 与 `/clear` 内置指令。
- 新增微信消息媒体链路，支持处理图片、视频、文件与语音消息，并支持将 Agent 返回的媒体文件回传到微信。
- 新增微信输入中间态与流式回复支持，长任务执行时可分段回传 Agent 的中间输出，而不是只在结束后返回最终结果。
- 新增权限策略命令：`/pm`、`/permission`、`/pm set allow|read|deny`、`/pm auto allow|deny|fail`。

### Changed

- `acpx-cli` 与 `acpx-bridge` 两种 transport 现在都会传递权限模式参数，支持 `approve-all`、`approve-reads`、`deny-all` 以及非交互权限策略。
- 命令路由与 transport 提示链路已调整为支持流式回调，微信端可以接收 prompt 的阶段性输出。
- 配置模型扩展了 `transport.permissionMode` 与 `transport.nonInteractivePermissions`，并补充默认值与校验逻辑。
- `runConsole` 在启动微信通道前会自动检查登录状态；未登录时会触发扫码登录。
- prompt 异常处理增强，bridge/client/router 现在会保留并记录更完整的退出码、stdout/stderr 与 NDJSON 诊断信息。
- 发布元数据调整：`package.json` 增加 `publishConfig.registry`、`engines.node >= 22`，并收敛发布文件列表。

### Docs

- 更新 `README.md`，补充了 `login`/`logout` 用法、权限策略命令、微信内置指令、Transport 权限配置，以及流式回复行为说明。
