# 自定义 Web Shell

完整中文文档见 [`custom-web-shell.md`](./custom-web-shell.md)。

本文件保留仓库既有的 `<name>_zh.md` 双语门禁命名；专题内容统一维护在 `custom-web-shell.md`，避免两份译文漂移。

当前中文文档覆盖：

- 轻轨 `ui.replaceApp()` 与重轨整站替换的边界，以及本地 `xacpx web`、Agent MCP、Relay 按账号隔离三条创建路径。
- `xacpx web scaffold <name>` 默认不覆盖已有目录；需要覆盖时显式传 `--overwrite`。
- 浏览器 SDK、`/sdk/xacpx-elements.js` Web Components 与 `/api/rpc/schema` 自省。
- 认证与登出：本地 token host 对未登录 HTML 导航展示内置登录页；Relay 的 `/login`、`/invite`、`/invite/*` 始终由内置页面处理；登出返回 `Clear-Site-Data: "storage"`。
- `/?safe=1`、`/__rescue` 与 6 秒启动守卫的救砖路径。
