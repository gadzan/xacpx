# 外部 MCP（`xacpx mcp-stdio`）

`xacpx mcp-stdio` 是一个小型 MCP stdio server，把内核的进程内 MCP 工具注册表暴露给外部 host（Codex、Claude Code 或其他 ACP 客户端）。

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

进程与 daemon 使用同一个 `~/.xacpx` 配置与数据库。除了操作系统用户边界外没有额外认证；只在你信任同账号 host 时运行。

## 工具

| 工具 | 输入 | 行为 |
|---|---|---|
| `threads.list` | `{}` | 列出本地实例最多 50 个 Thread |
| `threads.members` | `{ threadId? }` | 列出参与者；没有当前 Thread 时必须给 `threadId` |
| `threads.send` | `{ threadId?, text, requestId? }` | 作为 Turn 发送 prompt；省略时自动生成 request id |
| `workspaces.list` | `{}` | 已注册 workspace |
| `remote.agents.list` | `{ executionInstanceId }` | 已配对实例声明的 Agent |
| `files.read` | `{ path }` | 读取 workspace 内文件 |
| `files.write` | `{ path, content, expectedRevision? }` | 写入文件，可选修订号保护 |

这些工具调用与 Web 工作台相同的 RPC。`threads.send` 不接受频道 chat key，而是直接指定 Thread id。

## 增加工具

内核 block 在 `ctx.mcp` 注册工具。由于 `mcp-stdio` 暴露同一个注册表，工具会自动出现在 `tools/list`：

```ts
ctx.mcp.registerTool(
  { name: "threads.summary", description: "Summarize a Thread", inputSchema: { type: "object" } },
  (_input, context) => ctx.rpc.dispatch("threads.get", { instanceId: context.instanceId, threadId: "..." }),
);
```

## 协议说明

- `initialize` 声明 `tools` 能力与 `serverInfo.name = "xacpx"`。
- `tools/call` 返回 handler 的 JSON 值。
- 接受 `notifications/initialized`、`notifications/cancelled`，不返回响应。
- 未知方法返回 JSON-RPC `-32601`；非法 JSON 返回 `-32700`。
- 工具错误以 JSON-RPC error 返回，同时以 `[xacpx:mcp]` 前缀写入 stderr。

## 已移除接口

旧的 `delegate_request`、`task_*`、`agent_list`、`agent_send`、`scheduled_*`、coordinator identity、orchestration IPC 与 MCP Tasks 映射都已不存在。请使用 Thread、`participants.*`、`turns.send` 与 `/schedule`。

## 相关文档

- [MCP block](./runtime-mcp.md)
- [插件开发](./plugin-development_zh.md)
- [RPC 接口](./control-module.md)
