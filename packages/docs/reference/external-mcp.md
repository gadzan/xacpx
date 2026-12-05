# External MCP

`xacpx mcp-stdio` exposes the kernel's in-process MCP tool registry to an external host such as Codex or Claude Code.

It starts a kernel with the scheduler disabled and the MCP block enabled, then serves `initialize`, `tools/list`, and `tools/call` over JSON-RPC 2.0 on stdin/stdout. There is no orchestration coordinator, task delegation, agent messaging, or IPC socket.

## Configuration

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

The process uses the same config and `~/.xacpx` database as the daemon. It has no authentication beyond the OS user boundary.

## Tools

| Tool | Input | Behavior |
|---|---|---|
| `threads.list` | `{}` | List up to 50 Threads |
| `threads.members` | `{ threadId? }` | List participants; `threadId` is required without a current Thread |
| `threads.send` | `{ threadId?, text, requestId? }` | Send a prompt as a Turn |
| `workspaces.list` | `{}` | Registered workspaces |
| `remote.agents.list` | `{ executionInstanceId }` | Agents on a paired instance |
| `files.read` | `{ path }` | Read a file inside a workspace |
| `files.write` | `{ path, content, expectedRevision? }` | Write with optional revision guard |

They call the same kernel RPCs as the Web workbench, so a kernel block that registers `ctx.mcp.registerTool(...)` appears in `tools/list` automatically.

## Protocol notes

- `initialize` reports a `tools` capability and `serverInfo.name = "xacpx"`.
- `tools/call` returns the handler's JSON value.
- Notifications are accepted without a response.
- Unknown methods return `-32601`; malformed JSON returns `-32700`.
- Tool errors are JSON-RPC errors and are also written to stderr with `[xacpx:mcp]`.

## Removed surface

`delegate_request`, `task_*`, `agent_list`, `agent_send`, `scheduled_*`, coordinator identity, orchestration IPC, and MCP Tasks mapping are gone. Use Threads, `participants.*`, `turns.send`, and `/schedule`.
