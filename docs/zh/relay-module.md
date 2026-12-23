# Relay Hub 模块：按账号 Custom Web Shell

Relay Hub 在保留身份、实例与传输状态的同时，为每个已认证账号保存独立的 Web Shell 选择。账号可以将工作台切换到自己的实例目录或上传静态包，不会影响其他账号。Thread、Turn、消息与对话历史仍只保存在实例上，Hub 不保存这些业务数据。

完整的 Relay 模块说明见 [`docs/relay-module.md`](../relay-module.md)，Custom Web Shell 的浏览器 SDK、CLI、Agent MCP 与救砖流程见[自定义 Web Shell](./custom-web-shell.md)。

## 存储

Hub 的 SQLite 表 `account_web_shells` 按 `account_id` 保存：

- `mode: builtin | instance | bundle`；
- `instanceId`；
- `previewMode: none | instance | bundle` 与 `previewInstanceId`；
- active / preview bundle 的文件数和字节数；
- `updatedAt`。

上传包位于 Hub 的 `web-shells/<accountId>` 目录。实例模式的文件仍留在连接器上，Hub 通过已认证的实例网关转发资源请求。

## 账号 API

所有端点都从 Web 会话 Cookie 推导 `account.id`，不接受请求体指定账号。实例 ID 在保存和服务前都会重新校验 `(instanceId, accountId)` 归属。

| 方法和路由 | 行为 |
|---|---|
| `GET /api/account/web-shell` | 返回当前账号的模式、实例、预览、包数量/字节数和更新时间。 |
| `PUT /api/account/web-shell` | 更新 `mode`、`instanceId`、`previewMode` 或 `previewInstanceId`。 |
| `PUT /api/account/web-shell/bundle` | 替换 `active` 或 `preview` 静态包，目标默认 `active`。 |
| `DELETE /api/account/web-shell` | 恢复 `builtin`，删除当前账号上传的包。 |

包必须包含 `index.html`，最多 200 个文件，解码后总大小不超过 16 MiB。路径必须相对，不能包含空段、`.`、`..`、反斜杠、盘符前缀或 NUL。资源会解析真实路径并限制在账号包根目录内。JSON 请求体上限为 24 MiB，以容纳 base64 膨胀。

## 静态托管边界

- `/sdk/*` 始终提供包内浏览器 SDK 与 Web Components。
- `/login`、`/invite`、`/invite/*` 和 `/__rescue` 始终提供内置工作台。
- `/api/*`、`/ws/*` 和 `/desktop/*` 永远不会交给自定义 Shell。
- 未认证请求收到内置工作台，不会收到其他账号的自定义页面。
- 账号 Web Shell API 和自定义资源响应使用 `Cache-Control: private, no-store` 与 `Vary: Cookie`。
- `/?safe=1` 和 `/__rescue` 绕过自定义 HTML 与资源。
- 自定义 HTML 注入 6 秒 `client.ready()` 启动守卫；启动错误或超时会跳转到 `/?safe=1&webShellRollback=1&reason=...`。
- 实例离线或不可用时，HTML 导航跳转到同一回滚 URL，原因分别为 `instance-offline` 或 `instance-unavailable`。
- 实例资源缺失时尽可能回退到内置资源。
- `/__preview/` 只提供当前账号的预览模式，不改变激活模式。Relay 会把预览页面资源重写到 `/__preview/`，把救砖资源重写到 `/__rescue/`。

## 团队窄链路

同账号跨实例团队协作复用实例 socket，但走独立且白名单化的帧族：`instance.team.open`、`instance.team.call`、`instance.team.event`、`instance.team.link.closed`。Hub 校验链路归属与账号，从已认证 socket 盖章 `sourceInstanceId`，payload 上限 512 KiB，且只转发八种 `TEAM_REMOTE_METHODS`。Hub 不保存团队会话状态，不接受 payload 自报身份，也不会把这些帧广播到浏览器 `/ws/rpc`。链路过期会通知双端，断连会通知在线对端；`teamRemote.enabled` 为假或未挂载宿主时，连接器的 `RemoteTeamBridge` 一律失败关闭。

远程团队应用状态留在各 daemon：A 端按 `member_instance_id` 保存远程 dispatch；B 端保存链路、幂等远程 dispatch，以及压缩 outbox（`dispatch.status`、`member.unavailable`），按退避重试直到 A 端 ack。

## RPC Schema

`GET /api/rpc/schema` 返回 59 个核心 RPC 与实时事件 Schema。传入 `?instanceId=<id>` 时，如果该实例在线，会加入它的动态插件 RPC；离线时回退到核心 Schema，并附带 `instanceOffline: true`。
