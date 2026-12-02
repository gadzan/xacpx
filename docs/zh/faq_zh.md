# 常见问题

## `/ss new` 失败怎么办？

如果你在微信里创建会话失败，最常见的原因不是 `xacpx` 命令格式错了，而是 agent 本身无法在该目录启动。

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
