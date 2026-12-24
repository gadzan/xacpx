# 自定义 Web Shell

用自己的前端替换整个 xacpx 工作台。Custom Web Root 可以从本地目录提供静态站点；在 Relay Hub 上，也可以使用当前账号拥有的实例或上传包。它与内置工作台共用 Thread、RPC、实时事件、终端流和桌面流。

如果只是想扩展现有工作台，使用插件 [`ui.replaceApp(render)`](/zh/plugins/development#web-workbench-extensions) 即可。

## 两种接管方式

| 路径 | 适用场景 | 恢复方式 |
|---|---|---|
| 插件 `ui.replaceApp(render)` | 参与现有插件生命周期的插件页面 | 停用插件、按 `Esc` 或打开 `?safe=1` |
| Custom Web Root | 拥有独立导航、样式和应用生命周期的完整前端 | `/?safe=1`、`/__rescue`、6 秒启动守卫或 `xacpx web reset` |

Custom Web Root 是静态宿主，不会打包应用。可以直接发布 HTML/ESM，也可以先构建 React、Vue、Svelte 等框架，再把产物放进 Shell 目录。

## 创建、预览与激活

CLI 可离线使用，不依赖 Web UI 或正在运行的 daemon。

```bash
# 创建 <coreHome>/web/my-shell
xacpx web scaffold my-shell

# 查看激活与预览状态
xacpx web status

# 只预览，不激活
xacpx web preview <coreHome>/web/my-shell
# 打开 /__preview/

# 激活目录
xacpx web use <coreHome>/web/my-shell

# 回到内置工作台，不删除自定义文件
xacpx web use builtin
xacpx web reset
```

`scaffold` 支持 `--template minimal|blank`、`--activate` 和 `--overwrite`。默认 `minimal` 模板包含 `index.html`、`app.js` 和 `style.css`，并自动把新目录设为预览。已有目录必须显式指定 `--overwrite`。

| 路径 | 内容 |
|---|---|
| `<coreHome>/web-shell.json` | `mode`、`activeDir`、`previewDir`、`updatedAt` |
| `<coreHome>/web/<name>` | 默认脚手架与自定义源码目录 |

激活目录必须包含 `index.html`。资源会解析真实路径并限制在根目录内，单文件上限 16 MiB。reset 会清除激活与预览配置，但保留源码目录。

## 静态站点行为

- `index.html` 是入口。
- 缺失的无扩展名路由回退到 `index.html`，支持客户端路由。
- 带扩展名但缺失的文件返回 `404`。
- `/assets/*` 先查自定义目录，再回退到内置工作台资源。
- `/api/*`、`/ws/*`、`/desktop/*`、`/sdk/*`、`/__preview/*` 和 `/__rescue/*` 是平台路由，不能替换。
- 自定义资源使用 `Cache-Control: no-store`；内置带内容哈希的资源可以 immutable 缓存。

框架产物不需要适配器：

```text
my-shell/
├── index.html
├── assets/
│   ├── app-<hash>.js
│   └── app-<hash>.css
└── favicon.svg
```

Shell 宿主不提供服务端渲染、框架运行时或应用转译。

## 浏览器 SDK

`GET /sdk/xacpx-client.js` 是零依赖浏览器 ESM 模块，没有裸包导入。

```js
import { createXacpxClient } from "/sdk/xacpx-client.js";

const client = createXacpxClient({
  // baseUrl: "https://relay.example.com",
  // token: "<access-token>",
  // instanceId: "local",
  // autoReady: false,
});
```

| 方法 | 用途 |
|---|---|
| `config()` | 读取并缓存主机模式、默认实例、capabilities 和元数据。 |
| `me()` / `login(token)` / `logout()` | 管理主机会话。 |
| `instances()` | 列出当前账号可见的实例。 |
| `rpc(name, input, { instanceId }?)` | 调用本地 `/api/rpc` 或 Relay `/api/instances/:instanceId/rpc`。 |
| `schema(instanceId?)` | 从 `/api/rpc/schema` 读取 RPC 与实时 JSON Schema。 |
| `on(type, listener)` | 订阅 `/ws/rpc`；`*` 接收所有事件，返回取消订阅函数。 |
| `ready()` | UI 挂载后调用启动守卫的 `window.__xacpxWebReady`。 |
| `rescueUrl()` | 返回当前主机或 `baseUrl` 下的 `/?safe=1`。 |
| `webShell` | 调用本地 Web Shell RPC 或 Relay 账号 API。 |
| `dispose()` | 关闭套接字、取消重连定时器并移除监听。 |

Relay 实例选择顺序为：显式选项、`input.instanceId`、`input.executionInstanceId`、客户端选项、`config.defaultInstanceId`、第一个在线实例。WebSocket 使用 250 ms 到 8 秒的指数退避重连。

`autoReady` 默认为 false。先渲染可用界面，再调用 `ready()`：

```html
<main id="app"><p>Starting xacpx…</p></main>
<script type="module">
  import { createXacpxClient } from "/sdk/xacpx-client.js";
  import "/sdk/xacpx-elements.js";

  const client = createXacpxClient();
  const app = document.querySelector("#app");
  const markdown = document.createElement("xacpx-markdown");
  markdown.content = "# My xacpx shell";
  app.replaceChildren(markdown);
  client.ready();

  const { items } = await client.rpc("threads.list", {});
  markdown.content = items?.map((thread) => `- ${thread.title ?? thread.id}`).join("\n")
    || "No Threads yet.";
</script>
```

### Web Shell 辅助方法

| 方法 | 路由或 RPC |
|---|---|
| `status()` / `activate(dir)` / `preview(dir)` / `reset()` / `scaffold(input)` | `plugin.web_shell.*` |
| `relayStatus()` | `GET /api/account/web-shell` |
| `setRelayMode(payload)` | `PUT /api/account/web-shell` |
| `uploadRelayBundle(payload)` | `PUT /api/account/web-shell/bundle` |
| `resetRelay()` | `DELETE /api/account/web-shell` |

## 认证与登出

- 本地主机配置 access token 时，未认证的 HTML 导航会收到内置登录工作台，而不是自定义 Shell。`/api/config` 与 `/api/login` 始终是平台路由；登录后加载自定义 Shell。
- Relay 的 `/login`、`/invite` 与 `/invite/*` 始终使用内置工作台。登出会删除会话 Cookie，并为 Relay 来源返回 `Clear-Site-Data: "storage"`。
- `Clear-Site-Data` 作用于整个来源。请为 xacpx 使用独立来源；同源无关应用也会丢失浏览器存储。其他来源上的自定义 Shell 需要自行清理存储。

## 原生 Web Components

`GET /sdk/xacpx-elements.js` 注册以下元素并重新导出 `createXacpxClient`，可以安全重复导入。

| 元素 | 属性 | 行为 |
|---|---|---|
| `<xacpx-markdown>` | `content`、`streaming` | 在隔离 shadow root 中渲染 Markdown 和 Mermaid，也提供对应属性。 |
| `<xacpx-terminal>` | `instance-id`、`thread-id`、`cols`、`rows`、`theme` | xterm 终端流，支持重放、序号去重、尺寸同步、重连和清理。 |
| `<xacpx-desktop>` | `instance-id`、`view-only` | RFB/VNC 桌面，支持密码、重连和清理。 |

```html
<xacpx-markdown content="## Live Thread"></xacpx-markdown>
<xacpx-terminal instance-id="local" thread-id="<thread-id>" cols="100" rows="30"></xacpx-terminal>
<xacpx-desktop instance-id="local" view-only></xacpx-desktop>
```

本地实例 ID 是 `local`。Relay 页面通常使用 `client.instances()` 返回的 ID。移除终端或桌面元素会关闭对应流。

## 发现 RPC 与事件

`GET /api/rpc/schema` 返回 RPC 输入输出 Schema 和实时事件 Schema。本地主机返回 59 个核心 RPC 以及动态插件 RPC。Relay 不传 `instanceId` 时返回核心 Schema；传入 `?instanceId=<id>` 可包含在线实例的插件 RPC。离线实例回退到核心 Schema，并附带 `instanceOffline: true`。

```js
const schema = await client.schema("local");
const names = schema.rpcs?.map((rpc) => rpc.name) ?? [];
```

## 让 Agent 创作

内核提供五个 MCP 工具：

| 工具 | 输入 | 用途 |
|---|---|---|
| `web_shell_docs` | `{}` | 读取 SDK、预览、救砖和 Relay 指南。 |
| `web_shell_status` | `{}` | 读取激活、预览和内置状态。 |
| `web_shell_scaffold` | `{ name, template?, activate? }` | 在 `<coreHome>/web` 下创建零构建 Shell。 |
| `web_shell_activate` | `{ dir }` | 激活包含 `index.html` 的目录。 |
| `web_shell_reset` | `{}` | 回到内置 Shell，不删除源码文件。 |

推荐流程：读取文档、检查状态、创建脚手架、编辑文件、验证 `/__preview/`，最后激活。没有 `web_shell_preview` MCP 工具。脚手架会自动设置预览；其他目录可通过 `plugin.web_shell.preview` 和 `{ dir }` 预览。

## Relay Hub 账号隔离

Relay 可以只替换一个已登录账号的工作台，不影响其他账号。

| `mode` | 来源 |
|---|---|
| `builtin` | 包内内置工作台 |
| `instance` | 当前账号拥有实例上的 Custom Web Root |
| `bundle` | 上传到 hub、属于当前账号的静态包 |

预览使用 `previewMode: none | instance | bundle` 和 `previewInstanceId`。

| API | 用途 |
|---|---|
| `GET /api/account/web-shell` | 读取模式、实例、预览、包数量/字节数和更新时间。 |
| `PUT /api/account/web-shell` | 更新 `mode`、`instanceId`、`previewMode` 或 `previewInstanceId`。 |
| `PUT /api/account/web-shell/bundle` | 替换 `active` 或 `preview` 包。 |
| `DELETE /api/account/web-shell` | 恢复 `builtin` 并删除上传包。 |

所有 API 都从会话 Cookie 推导 `account.id`。实例 ID 会重新校验归属，包目录按账号 ID 隔离，响应使用 `Cache-Control: private, no-store` 和 `Vary: Cookie`。

包必须包含 `index.html`，最多 200 个文件，解码后不超过 16 MiB。路径必须相对，不能包含空段、`.`、`..`、反斜杠、盘符前缀或 NUL。为容纳 base64 膨胀，JSON 请求体上限为 24 MiB。

隔离边界：

- `/sdk/*` 始终来自内置包。
- `/login`、`/invite`、`/invite/*` 和 `/__rescue` 始终提供内置工作台。
- `/api/*`、`/ws/*` 和 `/desktop/*` 永远不会自定义。
- 未认证请求收到内置工作台。
- 实例离线或不可用时，HTML 导航跳转到 `/?safe=1&webShellRollback=1&reason=instance-offline` 或 `instance-unavailable`。
- 实例资源缺失时尽可能回退到内置资源。
- Relay 预览把页面资源重写到 `/__preview/`，救砖重写到 `/__rescue/`。

## 零锁死救砖

| 层级 | 触发方式 | 结果 |
|---|---|---|
| 显式救砖 | `/?safe=1` 或 `/__rescue` | 内置工作台，绕过自定义 HTML 和资源 |
| 启动心跳 | 启动错误、未处理 rejection，或 6 秒内未调用 `client.ready()` | 跳转到 `/?safe=1&webShellRollback=1&reason=...` |
| 离线 CLI | `xacpx web reset` 或 `xacpx web use builtin` | 直接从磁盘恢复 `mode: builtin` |

内置回滚横幅可以永久恢复内置 Web Shell，或让 Agent 诊断并修复自定义前端。

## 运维清单

- 自定义页面保留 `/?safe=1` 链接。
- 先渲染可用界面，再调用 `client.ready()`。
- 先预览，再激活。
- 使用根相对或相对资源 URL。
- 不要替换平台路由。
- 确认 Relay 实例归属和在线状态。
- 将 Shell 源码与 xacpx 状态分开备份。
- 优先使用 CLI reset，不要手工编辑状态文件。

## 从零装配官方工作台（Wave 4A）

官方预设是 11 个能力域（`officialWorkbenchPreset`）：`plugin-files`、`plugin-terminal`、`plugin-desktop`、`plugin-workspaces`、`plugin-remote`、`plugin-team`、`plugin-agent-net`、`plugin-remote-control`、`plugin-usage`、`plugin-scheduler`、`plugin-bots`。在守护进程用 `bootXacpxKernel({ officialPlugins })` 按需启动恰好想要的域。浏览器侧的 `createWorkbench({ plugins })` 来自守护进程提供的 SDK 模块 `/sdk/xacpx-client.js`（`@ganglion/xacpx-web` 包仅导出 `.`，没有子路径入口）：省略即完整预设，`[]` 即极简内核空壳，子集仅在本地选择所列域，未知 ID 直接抛错、不悄悄消失。浏览器选择只门控消费端自身的视图与探针（经 `domains()` / `isEnabled()`）。自定义外壳应先 `await custom.domains()`，再按解析出的 `enabled` 集合渲染；采样时 `plugins.list` 只发严格空输入、实例仅走路由，且每台目标机都按它自己的目录门控。浏览器选择不会启用服务端能力——实际运行什么由守护进程的启动选择决定。33 个旧碎片 ID 不再注册；升级前被禁用的碎片让其所属域保持禁用（`inheritedDisabled`），直到整域启用。完整示例见源文档（`docs/custom-web-shell.md`）。

## 跨 Wave 4A 升级回滚（A18）

启停状态是已配置插件主目录里的 `builtin-plugins.json`（默认 `<xacpxHome>/plugins/`，自定义时为 `marketPlugin.pluginHome`）。Wave 4A 写 v2（域 ID）；旧构建写 v1（碎片 ID）且只读 v1——拿 v2 文件启动旧构建会启用全部官方插件，切勿如此。升级前留好 v1 备份。默认回滚路径（保留当前配置）：停守护进程、留一份 v2 副本、把当前有效禁用集投影成 v1 文件：每个被禁用域映射为其历史同名 ID 加改名碎片（`plugin-files` → `plugin-files`、`plugin-attachments`、`plugin-files-explorer`、`plugin-git`；`plugin-remote-control`、`plugin-scheduler` 等纯同名域只映射自身一个）。回灌升级前 v1 备份是另一条有意路径，它会丢弃升级后的开关改动。任一路径启动旧构建后，都要先在插件列表保守核验再信任。完整映射表与示例见源文档。
