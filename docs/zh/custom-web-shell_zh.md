# 自定义 Web Shell

完整中文文档见 [`custom-web-shell.md`](./custom-web-shell.md)。

本文件保留仓库既有的 `<name>_zh.md` 双语门禁命名；专题内容统一维护在 `custom-web-shell.md`，避免两份译文漂移。

当前中文文档覆盖：

- 轻轨 `ui.replaceApp()` 与重轨整站替换的边界，以及本地 `xacpx web`、Agent MCP、Relay 按账号隔离三条创建路径。
- `xacpx web scaffold <name>` 默认不覆盖已有目录；需要覆盖时显式传 `--overwrite`。
- 浏览器 SDK、`/sdk/xacpx-elements.js` Web Components 与 `/api/rpc/schema` 自省。
- 认证与登出：本地 token host 对未登录 HTML 导航展示内置登录页；Relay 的 `/login`、`/invite`、`/invite/*` 始终由内置页面处理；登出返回 `Clear-Site-Data: "storage"`。
- `/?safe=1`、`/__rescue` 与 6 秒启动守卫的救砖路径。
- 从零装配官方工作台（Wave 4A）：后端 `bootXacpxKernel({ officialPlugins })` 与前端 `createWorkbench({ plugins })` 的官方预设、空壳与子集语义。
- 跨 Wave 4A 升级回滚（A18）：状态文件路径、默认投影当前 v2 与有意恢复升级前备份两条路径的区别，以及域到旧版 ID 的完整投影映射表。

## 从零装配官方工作台（Wave 4A）

官方预设是 11 个能力域（`officialWorkbenchPreset`）。宿主按需启动恰好想要的域；所选范围不改变 RPC 名称与 `plugins.set` 语义。

后端（守护进程侧）—— `bootXacpxKernel({ officialPlugins })`：

```ts
// 完整官方预设（省略时默认）：
await bootXacpxKernel({ officialPlugins: "official" });
// 极简空壳：仅内核原语（线程/轮次/聊天）：
await bootXacpxKernel({ officialPlugins: "minimal" });
// 11 个域的子集：
await bootXacpxKernel({
  officialPlugins: ["plugin-files", "plugin-team", "plugin-bots"],
});
```

前端（浏览器侧）—— `createWorkbench({ plugins })`：

```ts
// SDK 由守护进程自身提供（/sdk/xacpx-client.js，零包导入的单个 ESM 模块）。
// @ganglion/xacpx-web 的包 exports 仅 "."（根解析器），没有子路径入口——请加载该服务模块：
import { createWorkbench } from "/sdk/xacpx-client.js";

// 省略 plugins = 完整官方预设（今日默认工作台）：
const workbench = createWorkbench();
// [] = 极简空壳：不渲染任何插件绑定界面：
const shell = createWorkbench({ plugins: [] });
// 子集 = 仅所列域；未知 ID 直接抛错，不悄悄消失：
const custom = createWorkbench({ plugins: ["plugin-team", "plugin-files"] });
// 渲染或探活前务必 await domains()：它采样目标机的真实 plugins.list
//（严格空输入——Relay 的 instanceId 只走路由，不进输入体），并按目标
// 解析「所选 ∩ 已启用」。A 机采到的目录绝不给 B 机的调用授权。
const resolved = await custom.domains();
const list = document.querySelector("#domains");
for (const id of resolved.enabled) {
  const item = document.createElement("li");
  item.dataset.domain = id;
  item.textContent = id;
  list?.appendChild(item);
}
```

11 个域 ID 是 `plugin-files`、`plugin-terminal`、`plugin-desktop`、`plugin-workspaces`、`plugin-remote`、`plugin-team`、`plugin-agent-net`、`plugin-remote-control`、`plugin-usage`、`plugin-scheduler`、`plugin-bots`。33 个 Wave 4A 之前的碎片 ID 不再注册；升级前被禁用的碎片会让其所属域保持禁用（清单上的 `inheritedDisabled`，插件列表里有一行继承提示），直到整域被启用。

## 跨 Wave 4A 升级回滚（A18）

官方启停状态存放在已配置插件主目录下的 `builtin-plugins.json`，即 `<pluginHome>/builtin-plugins.json`。默认它位于 `<xacpxHome>/plugins/builtin-plugins.json`，其中 `<xacpxHome>` 是守护进程状态目录（未配置时为 `~/.xacpx`）；通过 `marketPlugin.pluginHome` 自定义的内嵌宿主改用该目录（`marketPlugin: false` 时回落到 `<xacpxHome>/plugins`）——请先解析当前生效的插件主目录，再在那里操作。Wave 4A 起文件为 v2（`{ "version": 2, "disabled": [域 ID], "legacyDisabled"?: [碎片 ID] }`）；更早的构建写 v1（`{ "version": 1, "disabled": [碎片 ID] }`）。

旧版二进制只读 v1：拿 v2 文件启动它会读到空的禁用集，把全部官方插件都启用。绝不要对着 v2 文件启动旧版构建。

升级前先停守护进程，并把 v1 文件留一份与原文件同目录的副本（如 `builtin-plugins.json.v1.bak`）。该备份只记录*升级前*的配置。升级后若改过任意开关（文件已是 v2），回灌备份会悄悄还原这些升级后的改动——包括重新启用你在升级后禁用的域。所以回滚有两种明确不同的路径，须慎重选择：

**默认路径——保留当前配置。**

1. 停掉 Wave 4A 守护进程。
2. 动任何文件前，先把当前 v2 文件留一份副本（`builtin-plugins.json.v2.bak`）——再次升级时需要它。
3. 把文件的*当前有效*禁用集投影为 v1：对 v2 `disabled` 中每个 ID，写入下方映射表的全部旧版 ID（域的历史同名 ID 加改名碎片；见「同名 ID 域」），去重、排序后以 `{ "version": 1, "disabled": [...ids] }` 写入 `builtin-plugins.json`。`legacyDisabled` 无需单独处理：它只是已折叠进 `disabled` 的禁用镜像。
4. 启动旧版并保守核验后再信任它：打开插件列表，确认预期禁用的每个域都显示禁用、其余官方插件都显示启用。若列表与投影不一致，停掉守护进程、修正文件后复查——不要在旧版里靠拨开关凑数，否则两个文件会对于你的意图互相矛盾。

**有意路径——恢复升级前配置。** 仅当确实要丢弃全部升级后开关改动（或已核实 v1 备份与当前 v2 有效集等价）时使用：停守护进程，按上法留好 v2 备份，把 `builtin-plugins.json.v1.bak` 覆盖回 `builtin-plugins.json`，再执行第 4 步的同一保守核验。

### 投影映射（域 → 旧版 v1 ID）

每个旧版 ID 恰好归属一个 Wave 4A 域，因此投影完整且不重叠。该表由升级前 ID 集合推导（`LEGACY_OFFICIAL_PLUGIN_ALIASES` 加保持原名的 ID）；请从这两个来源重新生成，不要手改本表。两条规则关键：

- **改名碎片：** 吸收了改名碎片的域投影为*全部*碎片——例如 `plugin-files` 在旧版是同名的 `plugin-files` 加改名的 `plugin-attachments`、`plugin-files-explorer` 与 `plugin-git`。
- **同名 ID 域**（`plugin-remote-control`、`plugin-agent-net`、`plugin-usage` 也吸收改名碎片；`plugin-scheduler` 与 `plugin-remote` 是纯同名）在投影中保留自身 ID：`plugin-remote-control` 只投影为 `plugin-remote-control` 一个，因为别名表只列*改名*碎片。

| 被禁用的域（v2） | 写入的旧版 v1 ID |
| --- | --- |
| `plugin-files` | `plugin-files`、`plugin-attachments`、`plugin-files-explorer`、`plugin-git` |
| `plugin-terminal` | `plugin-terminal`、`plugin-terminal-session` |
| `plugin-desktop` | `plugin-desktop`、`plugin-desktop-stream` |
| `plugin-workspaces` | `plugin-workspaces`、`plugin-instance-admin`、`plugin-worktree` |
| `plugin-remote` | `plugin-remote` |
| `plugin-team` | `plugin-team`、`plugin-collab-bus`、`plugin-team-remote` |
| `plugin-agent-net` | `plugin-agent-net`、`plugin-seamless-switch` |
| `plugin-remote-control` | `plugin-remote-control` |
| `plugin-usage` | `plugin-usage`、`plugin-trace`、`plugin-run-receipts` |
| `plugin-scheduler` | `plugin-scheduler` |
| `plugin-bots` | `plugin-router`、`plugin-persona-bot`、`plugin-memory`、`plugin-group`、`plugin-topic`、`official-bot-capabilities`、`plugin-bot-lifecycle`、`plugin-group-orchestrator`、`plugin-topic-manager`、`plugin-native-sessions`、`plugin-agent-lifecycle` |

示例：

- **新禁用的含改名碎片域。** 升级后禁用 `plugin-files`（v2 `disabled: ["plugin-files"]`）。投影为 `plugin-files`、`plugin-attachments`、`plugin-files-explorer`、`plugin-git`——旧版将整套文件界面保持关闭。
- **新禁用的同名 ID 域。** 升级后禁用 `plugin-remote-control`（v2 `disabled: ["plugin-remote-control"]`）。投影为仅 `plugin-remote-control` 一个——别名表没有它的改名碎片，其自身 ID 即全部投影。
- **恢复升级前配置。** 升级前禁用了 `plugin-git`（v1 `disabled: ["plugin-git"]`）；升级后 `plugin-files` 显示继承禁用。想回到升级前原样，就回灌 v1 备份——旧版保持 `plugin-git` 禁用、其余全开，与升级前一致。此选择会丢弃升级后改过的任意开关；两条路径必须分开正是为此。

任一路径下再次升级都安全：Wave 4A 读取器接受 v1 文件，把每个碎片禁用折叠进所属域，整域启用前报告为继承禁用——两个方向都不存在静默重开。
