# `xacpx doctor`

`xacpx doctor` 检查本地配置、运行时路径、daemon 元数据、插件、SQLite 数据库与可选的 agent smoke 路径。除 `--fix` 外全程只读。

## 运行

```bash
xacpx doctor
xacpx doctor --verbose
xacpx doctor --smoke
xacpx doctor --smoke --agent codex --workspace backend
xacpx doctor --fix
```

没有任何检查为 `fail` 时退出码为 `0`；`warn` 与 `skip` 仍为 `0`。`--verbose` 增加路径与明细行。

## 检查项

| 检查 | 验证内容 |
|---|---|
| `config` | `~/.xacpx/config.json` 能否加载并通过校验 |
| `runtime` | daemon 运行时目录存在或可创建，且为私有权限（POSIX 下 `0700`） |
| `logs` | 日志目录可读，日志总量增长合理 |
| `daemon` | PID/状态元数据处于 running、stopped、stale 或 indeterminate；陈旧锁可修复 |
| `orphans` | Windows 持久孤儿记录；其他平台跳过 |
| `antigravity` | 若有 agent 使用 `antigravity` 驱动，检查其 ACP 运行时与登录；否则直接通过，不做探测 |
| `bridge` | 进程内运行时配置可用（显示标签为 `Runtime`） |
| `plugins` | 已安装插件可加载且没有报告问题 |
| `sqlite` | `~/.xacpx/xacpx.sqlite` 可打开且 `PRAGMA integrity_check` 通过 |
| `smoke` | 可选的真实 prompt；未传 `--smoke` 时跳过 |

没有 `orchestration` 检查，也没有 `state.json` 隔离。对话状态在 SQLite；`state.json` 只是 daemon/consumer-lock 元数据记录的路径。

## 参数

| 参数 | 作用 |
|---|---|
| `--verbose` | 增加配置/运行时路径与明细 |
| `--smoke` | 运行一次最小真实 agent prompt |
| `--agent <name>` | 指定 `--smoke` 使用的 Agent |
| `--workspace <name>` | 指定 `--smoke` 使用的 workspace |
| `--fix` | 应用失败检查暴露的安全修复，然后重跑这些检查 |

`--agent` 与 `--workspace` 只影响 `--smoke`。没有 `--smoke` 时 smoke 行为 `skip`。

## `--fix`

目前只暴露两项修复：

- **`daemon.clear-stale-lock`** —— daemon 已停止但残留陈旧锁文件时删除它。
- **`runtime.ensure-private-dir`** —— 运行时目录缺失时以私有权限创建。

其余都是只报告。`--fix` 不会改写 `config.json`、删除 Thread、修改 SQLite、杀进程或删除孤儿记录。孤儿清理仍需操作者显式执行（`xacpx orphans kill --confirm`）。

## 对 Agent 做 smoke

```bash
xacpx doctor --smoke --agent codex --workspace backend --verbose
```

smoke 会在该 workspace 创建一个真实运行时会话并发送最小 prompt。要求 Agent 已安装并登录。失败时会报告问题在 Agent、workspace、adapter 还是权限策略。

## 相关文档

- [CLI 参考](./cli-reference_zh.md)
- [Daemon 模块](./daemon-module_zh.md)
- [代码地图](./code-wiki_zh.md)
