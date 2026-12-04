# 常见问题

## 必须用微信或其他消息频道吗？

不需要。本地 Web 工作台已内置并自动启动，不需要频道或 Relay Hub：

```bash
npm i -g @ganglion/xacpx
xacpx start
```

打开 `http://127.0.0.1:7138`。微信、飞书、元宝和 Discord 都是可选插件，见 [channel-management_zh.md](./channel-management_zh.md)。

## 怎么修改 Web 端口或关闭默认界面？

临时换端口用 `XACPX_DEFAULT_WEB_PORT=<port>`；临时关闭自动注入用 `XACPX_NO_DEFAULT_WEB=1`。也可以用 `xacpx channel add web --port ...` 持久化显式 `web` 频道。显式配置始终优先；写入 `{ "channels": [{ "id": "web", "type": "web", "enabled": false }] }` 可持久禁用。

## 需要安装 `acpx` 吗？

不需要。xacpx 直接通过自带的原生 ACP 运行时驱动 agent。部分历史配置键和路径仍带 `acpx` 名字，但执行路径中没有外部 `acpx` CLI 或依赖。

## 怎么用另一台机器上的 agent？

运行 Relay Hub，让每台机器通过 Relay 频道插件连上，再打开看板。Web 工作台会列出已连接实例，并允许你选择会话在哪台机器上执行。详见 [relay-module.md](../relay-module.md) 和 [channel-management_zh.md](./channel-management_zh.md)。

## `/ss new` 失败怎么办？

如果你在 Web 工作台或已连接频道里创建会话失败，最常见的原因不是 `xacpx` 命令格式错了，而是 agent 本身无法在该目录启动。

运行 doctor 探测，它会报告真实原因（二进制缺失、凭据缺失、cwd 错误、权限策略问题）：

```bash
xacpx doctor --smoke --agent codex --workspace backend --verbose
```

也可以确认 agent 本身能在该目录独立工作——在终端里启动一次（例如 `codex`）并登录。

如果你想要的会话已经存在于 agent 自己的 CLI 中，挂载它，而不是新建：

```text
/ssn codex --ws backend
```

也可以按 id 挂载指定会话：

```text
/ssn attach <sessionId> -a demo --ws backend
```

参见 [native-sessions.md](./native-sessions_zh.md)。

## `/mode <id>` 里的 `<id>` 是什么？

`/mode` 的可用值取决于你当前使用的 agent，`xacpx` 不会替你统一转换这些值。

当前比较明确的已知值：

- `codex`: `plan`
- `cursor`: `agent`、`plan`、`ask`

如果你不确定某个值能不能用，优先查对应 agent 的文档；如果填错，通常会直接收到无效参数之类的报错。

## 为什么 adapter 下载会失败并报 npm E404？

`E404` 通常意味着当前选择的 registry 不包含、也没有代理 `@agentclientprotocol` adapter 包。新版 xacpx 会把托管 adapter 操作默认指向公共 npm registry，与机器上通用的或按 scope 配置的公司 npm registry 无关。查看当前生效值：

```bash
xacpx adapter registry
```

要显式使用公共 registry：

```bash
xacpx adapter registry set https://registry.npmjs.org/
xacpx restart
```

如果公司策略要求用私有 registry，请让其管理员代理或放行 `@agentclientprotocol` scope，然后再用 `xacpx adapter registry set <url>` 配置该 registry。registry 级别的 token 放到 `.npmrc`；xacpx 拒绝嵌在 URL 里的凭据。在再次创建会话之前，`xacpx adapter check` 可以快速确认两个托管包都可见。
