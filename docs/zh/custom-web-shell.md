# 自定义 Web Shell

xacpx 的 Web 工作台可以整体替换。插件可以通过 `ui.replaceApp(render)` 接管当前页面，本地 daemon 也可以从静态文件目录提供完整自定义前端。两条路径与内置工作台共用同一套 Thread、RPC、实时事件、终端流和桌面流。

Custom Web Root 是静态前端宿主，不是第二套运行时。xacpx 不会替你打包 React、Vue、Svelte 或业务代码。可以直接发布 HTML/ESM，也可以先用喜欢的框架构建，再把产物放进 Shell 目录。

## 选择扩展层级

| 需求 | 使用方式 | 生命周期 |
|---|---|---|
| 增加面板、抽屉、视图，或替换当前工作台但保留官方外壳能力 | 插件 `ui.replaceApp(render)` | 插件启用且 Web 模块已加载期间 |
| 替换整个 Web 界面，包括导航、样式和应用生命周期 | Custom Web Root | 直到执行 `xacpx web use builtin`、`xacpx web reset` 或进入恢复路径 |
| 只扩展一个区域，不接管整页 | 现有插件 slot、override、view 和 drawer | 插件启用期间 |

轻轨路径见[插件开发](./plugin-development_zh.md)。本文后续介绍 Custom Web Root 与共享浏览器平台。

## 使用离线 CLI 快速开始

CLI 直接读写 Shell 状态，因此 daemon 停止或自定义前端无法启动时仍然可用。

```bash
# 创建 <coreHome>/web/my-shell，包含 index.html、app.js 和 style.css
xacpx web scaffold my-shell

# 脚手架默认只设置预览，不替换当前工作台
xacpx web status

# 预览，不激活
xacpx web preview <coreHome>/web/my-shell
# 打开 http://127.0.0.1:7138/__preview/

# 激活
xacpx web use <coreHome>/web/my-shell

# 回到内置工作台，不删除自定义文件
xacpx web use builtin
# 等价命令：
xacpx web reset
```

`scaffold` 还支持 `--template minimal|blank`、`--activate` 和 `--overwrite`。默认模板是 `minimal`；`--activate` 会立即切换，而不是只设置预览目录。除非显式传入 `--overwrite`，否则不会覆盖已有脚手架目录。

### 状态与文件

| 路径 | 用途 |
|---|---|
| `<coreHome>/web-shell.json` | 保存 `mode`、`activeDir`、`previewDir` 和 `updatedAt` |
| `<coreHome>/web/<name>` | 默认脚手架位置，也是推荐的自定义 Shell 目录 |

`mode` 为 `builtin` 或 `custom`。激活目录前，目录中必须存在 `index.html`。目录会先解析为真实路径，每个被服务的资源都必须留在该根目录内。单文件上限为 16 MiB。

`xacpx web reset` 和 `xacpx web use builtin` 会清除激活与预览配置，但不会删除自定义源码目录。

## 静态托管规则

自定义 Shell 就是普通静态站点：

- `index.html` 是入口。
- HTML、ESM JavaScript、CSS、JSON、SVG、图片、字体、WASM、source map 和文本文件会按对应 Content-Type 提供。
- 缺失的无扩展名路由回退到 `index.html`，因此客户端路由可以正常工作。
- 带扩展名但缺失的文件返回 `404`，不会返回 SPA 入口。
- `/assets/*` 优先查找当前自定义目录；自定义文件缺失时使用内置工作台资源。这样自定义 Shell 可以按需复用内置资源，而不必复制整个应用。
- `/api/*`、`/ws/*`、`/desktop/*`、`/sdk/*`、`/__preview/*` 和 `/__rescue/*` 是平台路由，Custom Web Root 不能替换它们。
- 自定义响应使用 `Cache-Control: no-store`；内置带内容哈希的资源可以使用 immutable 缓存。

本地服务器还会向自定义 HTML 注入启动守卫。守卫安装 `window.__xacpxWebReady`，监听启动错误和未处理的 Promise rejection，并启动 6 秒计时器。预览 HTML 使用同样的守卫，但预览失败只显示内联错误卡片，不会跳转当前工作台。

### 框架构建产物

React、Vue、Svelte 和其他静态框架不需要特殊集成。先构建应用，把输出复制到 Shell 目录，并确保生成的 `index.html` 与引用资源使用根相对或相对 URL。

```text
my-shell/
├── index.html
├── assets/
│   ├── app-<hash>.js
│   └── app-<hash>.css
└── favicon.svg
```

Shell 宿主不提供服务端渲染、插件转译或框架运行时。

## 浏览器 SDK

`GET /sdk/xacpx-client.js` 是零依赖浏览器 ESM 模块，没有裸包导入，自定义页面可以直接加载。

```js
import { createXacpxClient } from "/sdk/xacpx-client.js";

const client = createXacpxClient({
  // baseUrl: "https://relay.example.com", // 可选，跨域主机
  // token: "<access-token>",             // 可选 Bearer token
  // instanceId: "local",                  // 可选 Relay 实例
  // autoReady: false,                      // 默认值
});
```

| 方法 | 用途 |
|---|---|
| `config()` | 读取并缓存 `hostMode`、`defaultInstanceId`、capabilities 和主机元数据。 |
| `me()` | 返回当前登录身份。 |
| `login(token)` / `logout()` | 管理主机会话。 |
| `instances()` | 列出当前账号可见的实例。 |
| `rpc(name, input, { instanceId }?)` | 调用核心或插件 RPC。本地使用 `POST /api/rpc`；Relay 使用 `POST /api/instances/:instanceId/rpc`。 |
| `schema(instanceId?)` | 从 `GET /api/rpc/schema` 读取 JSON Schema。 |
| `on(type, listener)` | 订阅 `/ws/rpc`。`*` 接收所有事件，精确类型用于过滤；返回取消订阅函数。 |
| `ready()` | 调用启动守卫的 `window.__xacpxWebReady`，上报自定义 UI 已挂载。 |
| `rescueUrl()` | 返回 `/?safe=1`；配置 `baseUrl` 时返回对应主机下的同一路径。 |
| `webShell` | 调用本地 Web Shell RPC 或 Relay 账号 Web Shell HTTP API。 |
| `dispose()` | 关闭套接字、取消重连定时器并移除监听。 |

Relay RPC 的实例选择顺序为：显式 `instanceId` 参数、`input.instanceId`、`input.executionInstanceId`、客户端选项、`config.defaultInstanceId`、第一个在线实例。

WebSocket 客户端使用 250 ms 到 8 秒的指数退避重连。`autoReady` 默认为 false。应在应用渲染出第一个可用界面后调用 `ready()`，而不是页面仍空白时调用。

### 最小应用

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My xacpx shell</title>
</head>
<body>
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

    const result = await client.rpc("threads.list", {});
    markdown.content = result.items
      ?.map((thread) => `- ${thread.title ?? thread.id}`)
      .join("\n") || "No Threads yet.";
  </script>
</body>
</html>
```

### Web Shell 辅助方法

SDK 的 `webShell` 对象提供：

| 方法 | 路由或 RPC |
|---|---|
| `status()` | `plugin.web_shell.status` |
| `activate(dir)` | `plugin.web_shell.activate` |
| `preview(dir)` | `plugin.web_shell.preview` |
| `reset()` | `plugin.web_shell.reset` |
| `scaffold(input)` | `plugin.web_shell.scaffold` |
| `relayStatus()` | `GET /api/account/web-shell` |
| `setRelayMode(payload)` | `PUT /api/account/web-shell` |
| `uploadRelayBundle(payload)` | `PUT /api/account/web-shell/bundle` |
| `resetRelay()` | `DELETE /api/account/web-shell` |

本地状态结果包含 `mode`、`activeDir`、`previewDir`、`webHome` 和 `updatedAt`。Relay 状态见下文。

## 认证与登出

- **本地主机配置 access token：** 未认证的 HTML 导航会收到内置登录工作台，而不是自定义 Shell。`/api/config` 与 `/api/login` 始终是平台路由；登录成功后正常提供自定义 Shell。
- **Relay：** `/login`、`/invite` 与 `/invite/*` 始终使用内置工作台。登出会删除 Relay 会话 Cookie，并返回 `Clear-Site-Data: "storage"`，要求浏览器清理 Relay 来源的存储。
- **同源边界：** `Clear-Site-Data` 只作用于返回响应的来源。xacpx 使用独立来源时这是安全的；如果同一来源还托管无关应用，它们的浏览器存储也会被清理。它不会清理其他来源上的自定义 Shell；跨源 Shell 需要自行清理所属来源。

## 原生 Web Components

`GET /sdk/xacpx-elements.js` 注册三个自定义元素，并重新导出 `createXacpxClient`。注册是幂等的，可以安全地重复导入。

| 元素 | 重要属性 | 行为 |
|---|---|---|
| `<xacpx-markdown>` | `content`、`streaming` | 在隔离的 shadow root 中渲染 Markdown 和 Mermaid。也提供 `content` 属性和 `streaming` 布尔属性。 |
| `<xacpx-terminal>` | `instance-id`、`thread-id`、`cols`、`rows`、`theme` | 打开终端流，使用 xterm 渲染，重连后重放输出，元素移除时关闭流。 |
| `<xacpx-desktop>` | `instance-id`、`view-only` | 通过现有 RFB/VNC 客户端打开实例桌面，元素移除时关闭。 |

```html
<xacpx-markdown content="## Live Thread"></xacpx-markdown>

<xacpx-terminal
  instance-id="local"
  thread-id="<thread-id>"
  cols="100"
  rows="30"
  theme="dark">
</xacpx-terminal>

<xacpx-desktop instance-id="local" view-only></xacpx-desktop>
```

本地实例 ID 是 `local`。Relay 页面通常使用 `client.instances()` 返回的实例 ID。终端和桌面元素自行管理订阅、尺寸观察、重连状态和清理；移除元素会释放对应流。

## Schema 与 RPC 自省

`GET /api/rpc/schema` 返回 RPC 输入输出 Schema 和实时事件 Schema。本地主机返回 44 个核心 RPC 以及动态注册的插件 RPC。Relay 不传 `instanceId` 时返回核心 Schema；传入 `?instanceId=<id>` 后，若连接器在线，会包含该实例的插件 RPC。实例离线时回退到核心 Schema，并附带 `instanceOffline: true`。

```js
const schema = await client.schema("local");
const rpcNames = schema.rpcs?.map((rpc) => rpc.name) ?? [];
```

同一份 Schema 也用于 Plugin Center、Agent 工具和自定义前端，因此生成客户端不需要第二套 API 目录。

## Agent MCP 创作工具

内核提供五个 MCP 工具，用于创建和修复 Custom Web Root：

| 工具 | 输入 | 用途 |
|---|---|---|
| `web_shell_docs` | `{}` | 读取 SDK、预览、救砖和 Relay 替换指南。 |
| `web_shell_status` | `{}` | 返回激活、预览和内置 Shell 状态。 |
| `web_shell_scaffold` | `{ name, template?, activate? }` | 在 `<coreHome>/web` 下创建零构建 Shell。 |
| `web_shell_activate` | `{ dir }` | 激活包含 `index.html` 的目录。 |
| `web_shell_reset` | `{}` | 回到内置 Shell，不删除自定义文件。 |

典型 Agent 流程：

1. 读取 `web_shell_docs`。
2. 调用 `web_shell_status` 检查状态。
3. 用简短 kebab-case 名称调用 `web_shell_scaffold`。
4. 编辑生成的 HTML、ESM 和 CSS。
5. 打开 `/__preview/` 验证。
6. 预览正常后再调用 `web_shell_activate`。

没有独立的 `web_shell_preview` MCP 工具。`web_shell_scaffold` 默认把新目录设为预览。要预览已有目录，可通过 RPC 网关调用 `plugin.web_shell.preview`，传入 `{ dir }`。

## 轻轨：`ui.replaceApp(render)`

插件可以替换整个工作台，而不需要改变 daemon 当前激活的 Custom Web Root：

```js
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

最后调用 `replaceApp` 的激活插件获得接管权。停用、重载或卸载该插件后，接管被移除并恢复官方外壳。安全模式会完全跳过插件模块。

宿主按完整视口渲染接管层。同步抛错或异步 render 被拒绝时，会回到官方外壳并显示失败卡片，提供 **Disable plugin** 和 **Ask Agent to fix**。自定义页面上方保留低干扰的 `xacpx` 控件，可打开 **Built-in workbench** 和 **Plugin Center** 菜单，按 `Esc` 也可退出接管。

需要参与现有插件生命周期时使用这条路径；希望前端在插件模块加载前接管整个文档时使用 Custom Web Root。

## Relay Hub：按账号替换整站

Relay 可以只替换一个已登录账号的工作台，不影响其他账号。选择保存在 hub 的 `account_web_shells` 行中，上传包位于 hub 的 `web-shells/<accountId>` 目录。实例模式的文件仍在连接器上，Relay 只转发已认证的资源请求。

### 模式

| `mode` | 含义 |
|---|---|
| `builtin` | 提供包内内置工作台。 |
| `instance` | 提供当前账号拥有实例上的 Custom Web Root。 |
| `bundle` | 提供上传到 hub、属于当前账号的静态包。 |

预览有独立的 `previewMode`，可选 `none`、`instance` 或 `bundle`；实例预览使用 `previewInstanceId`。

### 账号 API

所有端点都要求有效的 Relay Web 会话，并且只作用于当前认证的 `account.id`。

| 方法和路由 | 用途 |
|---|---|
| `GET /api/account/web-shell` | 返回 `mode`、`instanceId`、`previewMode`、`previewInstanceId`、包数量/字节数和 `updatedAt`。 |
| `PUT /api/account/web-shell` | 更新 `mode`、`instanceId`、`previewMode` 或 `previewInstanceId`。实例 ID 必须属于当前账号。 |
| `PUT /api/account/web-shell/bundle` | 替换 `active` 或 `preview` 包，目标默认为 `active`。 |
| `DELETE /api/account/web-shell` | 恢复为 `builtin`，并删除该账号上传的包。 |

选择实例 Shell：

```bash
curl -b relay-cookies.txt \
  -X PUT https://relay.example.com/api/account/web-shell \
  -H 'content-type: application/json' \
  -d '{"mode":"instance","instanceId":"my-box"}'
```

上传包后激活：

```json
{
  "target": "active",
  "files": [
    { "path": "index.html", "contentBase64": "PGgxPk15IHNoZWxsPC9oMT4=" },
    { "path": "assets/app.js", "contentBase64": "..." }
  ]
}
```

```bash
curl -b relay-cookies.txt \
  -X PUT https://relay.example.com/api/account/web-shell/bundle \
  -H 'content-type: application/json' \
  --data-binary @bundle.json

curl -b relay-cookies.txt \
  -X PUT https://relay.example.com/api/account/web-shell \
  -H 'content-type: application/json' \
  -d '{"mode":"bundle"}'
```

包必须包含 `index.html`，最多 200 个文件，解码后总大小不超过 16 MiB。路径必须相对，不能包含空段、`.`、`..`、反斜杠、盘符前缀或 NUL。JSON 请求体上限为 24 MiB，以容纳 base64 膨胀。

### 隔离与缓存

- 每个状态、更新、上传和重置请求都从会话 Cookie 推导账号，绝不读取请求体中的账号 ID。
- 实例选择在保存和服务前重新校验 `(instanceId, accountId)` 归属。
- 包目录使用经过校验的账号 ID 作为键。
- 账号 Web Shell API 和自定义资源响应使用 `Cache-Control: private, no-store` 与 `Vary: Cookie`。
- `/sdk/*` 始终来自内置包，保证所有自定义 Shell 使用同一份 SDK。
- `/login`、`/invite`、`/invite/*` 和 `/__rescue` 始终提供内置工作台。
- `/api/*`、`/ws/*` 和 `/desktop/*` 永远不会交给自定义 Shell。
- 未认证请求收到内置工作台，不会收到其他账号的自定义 Shell。
- 实例模式的 HTML 导航发现实例离线或不可用时，Relay 跳转到 `/?safe=1&webShellRollback=1&reason=instance-offline` 或 `reason=instance-unavailable`。
- 实例资源缺失或不可用时，尽可能回退到内置资源，避免损坏的自定义 Shell 连带拖垮平台路由。

Relay 预览会把页面中的根相对资源重写到 `/__preview/` 下；救砖会重写到 `/__rescue/` 下。`/sdk/`、`/api/`、`/ws/`、`/desktop/`、`/__preview/` 和 `/__rescue/` 等平台路径保持不变。

## 三重零锁死救砖

| 层级 | 触发方式 | 结果 |
|---|---|---|
| 显式救砖 | 打开 `/?safe=1` 或 `/__rescue` | 提供内置工作台，绕过自定义 HTML 和资源。 |
| 启动心跳 | 自定义 HTML 抛错、reject，或 6 秒内没有调用 `client.ready()` | 跳转到 `/?safe=1&webShellRollback=1&reason=...`；内置外壳显示回滚横幅。 |
| 离线 CLI | 在 daemon 机器执行 `xacpx web reset` 或 `xacpx web use builtin` | 直接从磁盘恢复 `mode: builtin`，即使 daemon 或 Web UI 不可用。 |

回滚横幅提供两个操作：永久恢复内置 Web Shell，或让 Agent 诊断并修复自定义前端。浏览器救砖路由先于自定义路由注册，Shell 目录无法覆盖它们。

## 运维清单

- 开发期间在自定义页面保留 `/?safe=1` 链接。
- 先渲染可用界面，再调用 `client.ready()`。
- 资源 URL 使用与宿主路由匹配的相对或根相对形式。
- 不要尝试替换 `/api`、`/ws`、`/desktop`、`/sdk`、`/__preview` 或 `/__rescue`。
- 先预览，再激活。
- Relay 模式先确认所选实例属于当前账号且在线。
- 上传包和本地 Shell 目录都属于应用源码，应与 xacpx 状态分开备份。
- Shell 不可用时，优先使用 CLI reset，不要手工编辑状态文件。
