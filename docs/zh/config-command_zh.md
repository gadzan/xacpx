# `/config`（已移除）

`/config` 曾是聊天侧的 `config.json` 白名单写入器。当前命令面已不再注册它，见 [命令](./commands_zh.md#已移除的命令)。

## 现在用什么

| 任务 | 入口 |
|---|---|
| 修改进程、Agent、频道或插件设置 | Web 工作台 **Settings**，底层为 `settings.get` / `settings.update` |
| 注册或更新 Agent | `xacpx agent add` / `xacpx agent rm` |
| 注册或移除 workspace | `xacpx workspace add` / `xacpx workspace rm` |
| 修改 Thread 的路由或协作 | `policies.update`，或 Thread 头部切换控件 |
| 增加成员或调整角色 | `participants.mutate` / `participants.remove` |
| 编辑 workspace 内文件 | 工作台或内核插件调用 `files.write` |

直接编辑 `~/.xacpx/config.json` 仍然可用，需要重启 daemon。配置在加载时校验；非法值会让启动失败，而不是被静默修补。

## 为什么移除

旧命令自带白名单、动态条目校验和热应用路径。内核把这三件事拆开了：设置是带修订号的作用域记录，Agent/workspace 变更有类型化 RPC，频道/插件配置由各自插件持有。保留 `/config` 会复制这些规则，并允许两个写入方互相矛盾。

## 相关文档

- [配置参考](./config-reference_zh.md)
- [命令](./commands_zh.md)
- [Control / RPC 面](./control-module.md)
