# 闲时自动更新设计规格

日期：2026-12-11
状态：第一阶段（纯策略）已落地；第二、第三阶段待后续 PR
基线：`40c9a213`

## 1. 目标与范围

xacpx 可以在空闲时自己检查并应用新版，不需要用户守着手动执行 `xacpx update`。更新只在能证明“现在更新是安全的”时发生；任何不确定都按不更新处理（fail-closed）。默认关闭，用户或管理者显式开启后才生效。

本规格分三阶段推进，**本 PR 只做第一阶段**：

| 阶段 | 内容 | 本 PR |
| --- | --- | --- |
| 第一阶段 | 纯策略函数：更新窗口、版本比较、运行方式分类、阻断原因判定 | ✅ 落地（`src/updater/auto-update-policy.ts` + 单元测试） |
| 第二阶段 | daemon 侧：配置、热更新、公开忙碌快照、30 秒轮询、detached helper 安装与拉起、失败回滚、RPC 与界面 | 仅写规格，不实现 |
| 第三阶段 | Relay Hub 侧：supervisor 门控、Hub 空闲条件、配置存储、管理 API 与界面 | 仅写规格，不实现 |

本阶段不调用任何现有更新/守护代码，不写磁盘、不启进程、不访问网络。策略函数只接收调用方传入的值。

## 2. 对照 Cindy 的做法（借鉴，不照搬）

参考实现（只读对照）：

- `D:/project/cindy/apps/desktop/src/main/updateAutoRelaunchPolicy.ts`：Electron 主进程的自动重拉起阻断判定。
- `D:/project/cindy/packages/device-link/src/peerAppUpdate.ts` 中的 `parseAutoUpdateWindow` / `isHourInAutoUpdateWindow`：更新时间窗的解析与判定。

借鉴的部分：更新窗口的形状（`startHour` + `durationHours`）、跨午夜环绕算法、阻断判定“只返回第一个原因”的顺序式设计、空闲静默期在忙碌判定之后检查的思路。

不照搬的部分：Cindy 面向桌面应用，阻断原因里有屏幕状态、用户活跃、交互认证、最近重拉起冷却等与 Electron/桌面壳绑定的概念。xacpx 是无头 daemon / Hub 进程，没有屏幕空闲时间这一路输入，忙碌与否由运行时快照回答。因此 xacpx 的原因集合是：`disabled`、`dev`、`unsupported`、`not-available`、`applying`、`outside-update-window`、`busy`、`recent-busy`、`backoff`。窗口解析对未知输入恒返回 `null` 的 fail-closed 风格与 Cindy 一致。

## 3. xacpx 现状（第一阶段只记录，不调用）

| 位置 | 现状 | 后续阶段怎么用 |
| --- | --- | --- |
| `src/cli-update.ts` 的 `getLatestNpmVersion(packageName)` | 通过 `npm view <pkg> version --json` 查最新版，失败返回 `null` | 第二阶段轮询用它取 `latestVersion`；返回 `null` 时策略按 `not-available` 处理 |
| `src/daemon/create-daemon-controller.ts` | 拉起 daemon 子进程时注入环境变量 `XACPX_DAEMON_RUN=1`（POSIX 与 Windows 两条路径一致） | 第二阶段用它区分“守护进程托管”与“前台 `xacpx run`”；前台 run 无此标记且无 supervisor，分类为 `unsupported` |
| `src/bridge/engine/runtime-engine.ts` 的 `hasAnyActiveTurn` / `hasAnyBusinessOp` | 两者均为 `private`，只在引擎内部（如权限策略轮换的 fail-closed 预检）使用 | 第二阶段在引擎上新增公开快照（见 §5），不从外部触碰私有方法 |
| `packages/relay/src/gateway/instance-gateway.ts` 的 `pending` / `remoteLeases` | 均为网关私有 Map（在途请求与远程会话租约） | 第三阶段新增公开计数快照供 Hub 空闲判定 |

## 4. 第一阶段：纯策略（本 PR）

文件：`src/updater/auto-update-policy.ts`。全部为纯函数，不读 `process`、不访问时钟以外的任何外部状态（“现在”由入参的 `nowMs` / `localHour` 给出）。

### 4.1 更新窗口

```ts
interface AutoUpdateWindow {
  startHour: number;     // 0-23，整数
  durationHours: number; // 1-24，整数
}

parseAutoUpdateWindow(value: unknown): AutoUpdateWindow | null
isHourInAutoUpdateWindow(localHour: number, window: AutoUpdateWindow | null | undefined): boolean
```

- `parseAutoUpdateWindow` 只接受 `{ startHour: 0-23 整数, durationHours: 1-24 整数 }`，其余一切输入（缺字段、越界、非整数、非对象、数组、字符串数字）返回 `null`。
- `isHourInAutoUpdateWindow` 支持跨午夜：23 点起、2 小时覆盖 23 与 0。`window` 为 `null`/`undefined` 表示全天允许；`durationHours >= 24` 恒为真；非有限小时在有界窗口内恒为假。

### 4.2 版本比较

```ts
isNewerRelease(current: string, latest: string): boolean
```

- 严格 semver 解析（`major.minor.patch`，可选 prerelease 与 build 元数据，拒绝前导零等不合法写法）。
- `latest` 带 prerelease 标签时不算更新（自动更新只进稳定版）。
- 相等或更旧不算更新；build 元数据不影响比较；任一侧不可解析则为假。
- 同核心时，稳定版 `latest` 相对 prerelease 的 `current` 算更新。

### 4.3 运行方式分类

```ts
type UpdateRuntimeKind = "dev" | "unsupported" | "supported";

interface ClassifyUpdateRuntimeInput {
  entryPath?: string | null;  // 调用方解析出的入口路径，如 process.argv[1]
  daemonRun?: boolean;        // 环境中是否存在 XACPX_DAEMON_RUN=1
  supervised?: boolean;       // 是否由 systemd/pm2/launchd 等 supervisor 托管拉起
}

classifyUpdateRuntime(input: ClassifyUpdateRuntimeInput): UpdateRuntimeKind
```

函数只看传入值，不读 `process`（环境与 argv 由调用方在边界处采集）。判定顺序：

1. `dev`：入口在 git 源码树内（路径含 `.git` 段、`src/` 下的脚本入口），或入口本身是直接运行的 TypeScript 源码（`.ts/.tsx/.mts/.cts`，即由 bun/tsx 直接跑源码）。
2. `supported`：`daemonRun` 为真（守护进程拉起的子进程），或 `supervised` 为真。
3. 其余为 `unsupported`——典型是前台直接执行的 `xacpx run`：没有 daemon 标记、也没有 supervisor 兜底重启，更新后无人拉起，故不支持。

### 4.4 阻断原因判定

```ts
type AutoUpdateBlockReason =
  | "disabled" | "dev" | "unsupported" | "not-available" | "applying"
  | "outside-update-window" | "busy" | "recent-busy" | "backoff";

interface AutoUpdateBlockInput {
  enabled?: boolean;                    // 默认 false
  runtime: UpdateRuntimeKind;
  currentVersion?: string | null;
  latestVersion?: string | null;
  applying?: boolean;
  autoUpdateWindow?: AutoUpdateWindow | null;  // null 表示全天允许
  localHour?: number;                   // 缺省时由 nowMs 推出本地小时
  nowMs?: number;
  busy?: boolean | "unknown" | "error" | "failed" | null;
  busyProbeFailed?: boolean;            // 探针本身失败
  lastBusyAtMs?: number | null;
  quietPeriodSeconds?: number;          // 默认 300
  targetVersion?: string | null;        // 缺省为 latestVersion
  failureVersion?: string | null;       // 缺省为 targetVersion
  failureCount?: number;
  nextRetryAtMs?: number | null;
}

getAutoUpdateBlockReason(input: AutoUpdateBlockInput): AutoUpdateBlockReason | null
```

按固定顺序只返回一个原因，无阻断返回 `null`：

1. `disabled`：`enabled` 不是 `true`（默认关闭，opt-in）。
2. `dev`：`runtime === "dev"`。
3. `unsupported`：`runtime` 不是 `supported`（含前台 run）。
4. `not-available`：没有可更新的稳定新版（`isNewerRelease` 为假，包括 `latestVersion` 缺失/不可解析/带 prerelease）。
5. `applying`：已有一次更新在执行。
6. `outside-update-window`：当前小时不在更新窗口内。
7. `busy`：探针报告忙，或探针结果为 `unknown`、探针失败（`busyProbeFailed`）——一律 fail-closed 按忙阻断。
8. `recent-busy`：距离 `lastBusyAtMs` 不足静默期（`quietPeriodSeconds`，默认 300 秒）。
9. `backoff`：同一目标版本失败次数 ≥ 3（`AUTO_UPDATE_BACKOFF_FAILURE_THRESHOLD`）且尚未到达 `nextRetryAtMs`。失败归属版本与本次目标不一致时不触发。

### 4.5 第一阶段文件清单

- `src/updater/auto-update-policy.ts`（新增，纯函数）
- `tests/unit/updater/auto-update-policy.test.ts`（新增）
- 本规格 `docs/superpowers/specs/2026-12-11-idle-auto-update-design.md`

测试覆盖：跨午夜窗口与非法窗口解析；静默期（含自定义静默期）；探针失败/unknown 当忙；prerelease 不触发更新；源码运行为 `dev`、前台 run 为 `unsupported`、daemon/supervised 为 `supported`；默认关闭；同一版本失败 3 次进入 `backoff` 且到点后解除；原因顺序（window 先于 busy、busy 先于 backoff）。

## 5. 第二阶段：daemon 侧应用（本 PR 不实现）

目标：在 xacpx daemon 内周期性评估策略，空闲且有新版时完成“停旧 → 装新 → 起新”，失败可回滚。

计划涉及（届时另开 PR 确认）：

- 配置：`src/config/types.ts` 的 `AppConfig` 增加 `autoUpdate`（`enabled` 默认 `false`、`window`、`quietPeriodSeconds` 等），默认值对齐第一阶段策略常量；配置变更走现有热更新路径（`src/config/config-watcher.ts`），下一次轮询即生效。
- 公开忙碌快照：在 `RuntimeEngine` 上新增公开只读快照（例如 `activitySnapshot()`），内部复用 `hasAnyActiveTurn` / `hasAnyBusinessOp` 与排队情况，输出 `busy: boolean` 与最近忙碌时间；探针异常时返回 `unknown` 走 fail-closed。禁止从外部直接调用私有方法。
- 轮询：daemon 内 30 秒一轮——取版本（复用 `getLatestNpmVersion`）、组装 `AutoUpdateBlockInput`（`classifyUpdateRuntime` 的入参在进程启动边界采集一次：argv 入口、`XACPX_DAEMON_RUN`、supervisor 探测）、调用 `getAutoUpdateBlockReason`；仅当返回 `null` 才进入应用流程。
- 应用：拉起 detached helper 子进程执行停机与安装（npm 或 bun 全局安装到目标版本），helper 负责停旧进程、安装、拉起新进程；Windows 不在正在运行的 daemon 进程内直接覆盖自身文件，必须由外部 helper 先停后装。
- 回滚：安装或拉起失败时 helper 尝试恢复旧版本并拉起旧进程；失败次数与 `nextRetryAtMs` 按目标版本记账（喂给第一阶段的 backoff 判定），同版本失败 3 次后退避。
- RPC：新增 `plugin.admin.autoUpdate.get`（读配置 + 当前阻断原因 + 最新版本）与 `plugin.admin.autoUpdate.update`（写配置，沿用现有 settings 写入与校验路径），均走既有 RPC 注册方式。
- 界面：在实例管理中提供开关与窗口/静默期设置，默认关；分类为 `dev`/`unsupported` 时界面直接说明原因（对应阻断枚举文案），不尝试执行。

拟新增/修改文件（第二阶段 PR 定稿）：`src/updater/auto-update-policy.ts`（可能补入参适配）、`src/updater/auto-update-service.ts`、`src/updater/auto-update-helper.ts`（或独立入口）、`src/config/types.ts` 及 config 默认值/校验处、`src/bridge/engine/runtime-engine.ts`（公开快照）、`src/kernel/bootstrap.ts`（装配轮询）、对应 RPC 定义与 Web 实例管理界面。

## 6. 第三阶段：Relay Hub 侧应用（本 PR 不实现）

目标：Relay Hub 在无人使用时替换自身为新版，随后退出，由外部 supervisor 拉起新进程。

- 托管门控：只有运行在 systemd 或 pm2 under 的 Hub 才允许“替换后退出”；Docker 容器内与源码直接运行（dev）一律返回不支持（容器文件系统与进程生命周期不归 Hub 自己管）。
- 空闲条件：网关无在途请求（`pending` 为 0）、无远程会话租约（`remoteLeases` 为 0）、无活跃桌面流（桌面流注册表计数为 0），再加静默期（复用第一阶段 `recent-busy` 语义，忙碌时间戳由 Hub 自己的活动计数维护）。为此在 `instance-gateway` 与桌面流注册表上新增公开只读计数快照，不暴露私有 Map。
- 配置：存入 `relay_settings`，与现有 Relay 设置同表管理。
- 管理 API：`GET` / `PATCH /api/relay/auto-update` 只对管理者开放（沿用现有管理者鉴权），PATCH 只接受经 `parseAutoUpdateWindow` 校验的窗口与开关。
- 界面：在现有 Relay 设置卡内增加自动更新区（开关、窗口、静默期、当前阻断原因说明），默认关；不支持的运行方式直接展示原因。

拟新增/修改文件（第三阶段 PR 定稿）：`packages/relay/src/gateway/instance-gateway.ts`（公开计数）、桌面流注册表、`packages/relay` 的设置存储与 HTTP 路由、Relay Web 设置卡。

## 7. 安全与失败语义（贯穿三阶段）

- 默认关闭；探针未知/失败一律按忙碌阻断（fail-closed）。
- 只自动进到稳定版；prerelease 永不触发。
- 同版本失败 3 次退避，不无限重试；新版本出现时退避计数按版本隔离。
- 策略层无副作用：所有流程/网络/磁盘动作都在第二、三阶段的服务层，且都必须先过 `getAutoUpdateBlockReason` 返回 `null`。
- Windows 禁止在运行中的 daemon 进程内覆盖自身；Hub 禁止在无 supervisor 时自杀式退出。
