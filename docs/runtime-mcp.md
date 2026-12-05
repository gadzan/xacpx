# Runtime MCP

Source: [`src/bridge/engine/runtime/runtime-mcp.ts`](../src/bridge/engine/runtime/runtime-mcp.ts), [`src/kernel/plugins/mcp-plugin.ts`](../src/kernel/plugins/mcp-plugin.ts).

## Current model

Wave 2G moved MCP tools into the kernel. The ACP runtime no longer launches an `xacpx` stdio MCP server and no longer injects orchestration tools into a session.

- `buildRuntimeMcpServers()` returns `[]`. The runtime passes an empty `mcpServers` array to `newSession` / `loadSession` / `resumeSession`.
- Kernel tools live in `ctx.mcp` and are exposed through `plugin.mcp.list` and `plugin.mcp.call`. They are called by the kernel and channel surfaces over RPC, not by the ACP agent.
- Any MCP server an agent does receive comes from its own adapter/session configuration, not from xacpx rewriting the request.
- The `mcpCoordinatorSession` / `mcpSourceHandle` fields survive only as launch-identity metadata. They do not produce a server spec. The runtime queue still records `mcpIdentityKnown` so an old journal head fails closed rather than being drained under an unknown launch identity.

## Adding a kernel tool

```ts
ctx.mcp.registerTool(
  {
    name: "threads.summary",
    description: "Summarize a Thread",
    inputSchema: {
      type: "object",
      properties: { threadId: { type: "string" } },
      required: ["threadId"],
    },
  },
  async (input) => ctx.rpc.dispatch("threads.get", input as { instanceId: string; threadId: string }),
);
```

- Tool names must match `^[a-z][a-z0-9_.-]*$` and be unique.
- Registration belongs to the calling fiber; disabling the plugin removes the tool from `plugin.mcp.list`.
- A handler receives `(input, { instanceId, threadId? })` and may return any JSON value. Errors surface as an MCP error result, not a crash.

## Restricted execution

`buildRuntimeMcpServers()` always returns `[]` today, so there is no server list to strip at the ACP boundary. If a future runtime supplies servers, a restricted execution policy remains a ceiling that a plugin cannot relax.

## Legacy notes

The former design launched a child `xacpx mcp-stdio` process with coordinator identity, rotated a runtime worker when identity changed, and reaped MCP descendants with the worker process tree. That process and worker are gone. There is no `runtime-worker-main.ts` and no worker-tree MCP convergence path.

## Tests

- `tests/unit/kernel/scheduler-mcp-plugins.test.ts` — kernel MCP registry and RPCs.
- `tests/unit/bridge/engine/runtime/runtime-adapter.test.ts` — empty `mcpServers` at the ACP boundary.
- `tests/unit/bridge/engine/runtime/runtime-queue.test.ts` — `mcpIdentityKnown` fail-closed behavior.

## Related documents

- [Runtime queue](./runtime-queue.md)
- [Plugin development](./plugin-development.md)
- [Thread runtime](./conversation-runtime.md)
