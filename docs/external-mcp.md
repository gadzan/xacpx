# External MCP (`xacpx mcp-stdio`)

`xacpx mcp-stdio` is a small MCP stdio server that exposes the kernel's in-process MCP tool registry to an external host such as Codex, Claude Code, or another ACP client.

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

The process uses the same `~/.xacpx` config and database as the daemon. It has no authentication beyond the OS user boundary; run it only for a host you trust with the same account.

## Tools

| Tool | Input | Behavior |
|---|---|---|
| `threads.list` | `{}` | List up to 50 Threads for the local instance |
| `threads.members` | `{ threadId? }` | List participants; requires `threadId` when there is no current Thread |
| `threads.send` | `{ threadId?, text, requestId? }` | Send a prompt as a Turn; generates a request id when omitted |
| `workspaces.list` | `{}` | Registered workspaces |
| `remote.agents.list` | `{ executionInstanceId }` | Agents advertised by a paired instance |
| `files.read` | `{ path }` | Read a file inside a registered workspace |
| `files.write` | `{ path, content, expectedRevision? }` | Write a file with optional revision guard |

These tools call the same kernel RPCs as the Web workbench. `threads.send` does not accept a channel chat key; it addresses a Thread id directly.

## Adding a tool

A kernel block registers a tool in `ctx.mcp`. Because `mcp-stdio` exposes the same registry, the tool appears in `tools/list` with no extra wiring:

```ts
ctx.mcp.registerTool(
  { name: "threads.summary", description: "Summarize a Thread", inputSchema: { type: "object" } },
  (_input, context) => ctx.rpc.dispatch("threads.get", { instanceId: context.instanceId, threadId: "..." }),
);
```

## Protocol notes

- `initialize` reports a `tools` capability and `serverInfo.name = "xacpx"`.
- `tools/call` returns the handler's JSON value as the tool result.
- The server accepts notifications (`notifications/initialized`, `notifications/cancelled`) without a response.
- Unknown methods return JSON-RPC `-32601`; malformed JSON returns `-32700`.
- Tool errors are returned as JSON-RPC errors and also written to stderr with the `[xacpx:mcp]` prefix.

## Removed surface

The previous `delegate_request`, `task_*`, `agent_list`, `agent_send`, `scheduled_*`, coordinator identity, orchestration IPC, and MCP Tasks mapping are gone. Use Threads, `participants.*`, `turns.send`, and `/schedule` instead.

## Related documents

- [MCP block](./runtime-mcp.md)
- [Plugin development](./plugin-development.md)
- [RPC surface](./control-module.md)
