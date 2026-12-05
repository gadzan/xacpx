# 外部 MCP

`xacpx mcp-stdio` 把内核的进程内 MCP 工具注册表暴露给外部 host（Codex、Claude Code 等）。

它启动一个禁用调度器、启用 MCP block 的内核，然后在 stdin/stdout 上以 JSON-RPC 2.0 提供 `initialize`、`tools/list`、`tools/call`。没有编排 coordinator、任务委派、Agent 消息或 IPC socket。

## 配置

```json
{
  "mcpServers": {
    "xacpx": {
      "command": "xacpx",
      "args": ["mcp-stdio"]
    }
  }
}
```

进程与 daemon 使用同一个配置与 `~/.xacpx` 数据库。除操作系统用户边界外没有额外认证。

## 工具

| 工具 | 输入 | 行为 |
|---|---|---|
| `threads.list` | `{}` | 列出最多 50 个 Thread |
| `threads.members` | `{ threadId? }` | 列出参与者；没有当前 Thread 时必须给 `threadId` |
| `threads.send` | `{ threadId?, text, requestId? }` | 作为 Turn 发送 prompt |
| `workspaces.list` | `{}` | 已注册 workspace |
| `remote.agents.list` | `{ executionInstanceId }` | 已配对实例的 Agent |
| `files.read` | `{ path }` | 读取 workspace 内文件 |
| `files.write` | `{ path, content, expectedRevision? }` | 写入，可选修订号保护 |

它们调用与 Web 工作台相同的 RPC，因此内核 block 通过 `ctx.mcp.registerTool(...)` 注册的工具会自动出现在 `tools/list`。

## 协议说明

- `initialize` 声明 `tools` 能力与 `serverInfo.name = "xacpx"`。
- `tools/call` 返回 handler 的 JSON 值。
- 接受通知，不返回响应。
- 未知方法返回 `-32601`；非法 JSON 返回 `-32700`。
- 工具错误以 JSON-RPC error 返回，同时以 `[xacpx:mcp]` 写入 stderr。

## 已移除接口

`delegate_request`、`task_*`、`agent_list`、`agent_send`、`scheduled_*`、coordinator identity、orchestration IPC 与 MCP Tasks 映射都已不存在。请使用 Thread、`participants.*`、`turns.send` 与 `/schedule`。
