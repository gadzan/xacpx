# Runtime MCP

Source: [`src/bridge/engine/runtime/runtime-mcp.ts`](../src/bridge/engine/runtime/runtime-mcp.ts), [`src/kernel/plugins/mcp-plugin.ts`](../src/kernel/plugins/mcp-plugin.ts).

## Current model

Wave 2G moved MCP tools into the kernel. The ACP runtime still never launches an `xacpx` stdio MCP server and never expands the kernel registry into a session.

- `buildRuntimeMcpServers()` returns `[]`. The runtime passes an empty `mcpServers` array to `newSession` / `loadSession` / `resumeSession` unless the restricted Lead plan tool below is explicitly bound.
- Kernel tools live in `ctx.mcp` and are exposed through `plugin.mcp.list` and `plugin.mcp.call`. They are called by the kernel and channel surfaces over RPC, not by the ACP agent.
- The `mcpCoordinatorSession` / `mcpSourceHandle` fields survive only as launch-identity metadata. They do not produce a server spec. The runtime queue still records `mcpIdentityKnown` so an old journal head fails closed rather than being drained under an unknown launch identity.
- Any other MCP server an agent receives comes from its own adapter/session configuration, not from xacpx rewriting the request.

### Restricted Lead plan tool (opt-in host binding)

The adapter boundary can expose one data-only MCP tool, `team.submit_plan`, over a standard MCP HTTP server. It is off by default and only injected when all three hold:

- the host supplies a `teamPlanHost` binding for the session (host-recognized local unrestricted Lead);
- the effective permission mode is `approve-all` (restricted modes never receive the server);
- the agent explicitly advertises `mcpCapabilities.http: true` at initialize (unknown capability stays off).

Carrier capability was probed with the project-pinned packages in isolated temporary homes, sending only `initialize` (no login, no session/new, no prompt): `@agentclientprotocol/codex-acp@2.2.2` advertises `mcpCapabilities: { acp: false, http: true, sse: false }`; `@agentclientprotocol/claude-agent-acp@0.107.2` advertises `mcpCapabilities: { http: true, sse: true }` (no `acp` field). Neither supports the experimental ACP `mcp/message` transport, so it is not used; package source corroborates this (codex-acp rejects `type: "acp"` and maps `type: "http"` plus headers; claude-agent-acp maps `http`/`sse` plus headers and skips unknown transport types). Real session/new + prompt behavior with these agents is still unverified.

The adapter starts one narrow per-session loopback HTTP MCP endpoint (`127.0.0.1`, ephemeral port, `POST /mcp`) and adds its `McpServerHttp` spec (`{ type: "http", name: "team", url, headers }`) to the normal `session/new`, `session/load`, and `session/resume` requests. The endpoint requires a random per-session `X-Xacpx-Team-Plan` header, which exists only in adapter memory and the ACP session request (never CLI, logs, the ACP session record, or the durable queue); it is stable across warm turns and a closed session removes the endpoint. No stdio subprocess, generic `mcp-stdio`, SSE stream, or unauthenticated control plane is introduced. Every MCP operation calls the host binding's `authorize()` to re-check the current execution context and receive the authoritative caller identity plus the host's current `turnId`/`attemptId`; tool arguments are strictly data-only and reject caller, turn/attempt, identity, or any unknown fields. After authorization returns, the handler re-checks that the session is still active so a late result after session end never reaches the receiver.

Input is limited to roles (max 8, matching the team role cap without importing kernel code), assignments (work division), and task dependencies (`dependsOn`), with strict shape/limit/reference/cycle validation. The tool description promises only plan submission — never dispatch or work start. The replaceable host receiver is [`TeamPlanHost`](../src/bridge/engine/runtime/team-plan.ts); the HTTP carrier lives in [`team-plan-http.ts`](../src/bridge/engine/runtime/team-plan-http.ts).

### Kernel host binding and trusted plan storage

[`TeamPlanCoordinator`](../src/kernel/team-plan-host.ts) is the default kernel host behind `TeamPlanHost` (`RuntimeService` passes it to the engine, and `bootXacpxKernel` wires it from the optional `teamPlan.selectLead` host option). This is a programmatic host seam, not a config wizard or RPC: with no `selectLead` callback, or when it returns `undefined`, no session is designated and no server is injected. The callback only receives the current execution identity (instance, thread, member/role, thread kind, turn, attempt, agent) and may return host-owned `{ goalKey?, title?, workspaceId? }`; tool arguments and model text never choose identity, task key, or project.

Before binding or accepting a call, the coordinator re-verifies the real execution rather than a default role: a unique active scheduler snapshot for the session key; a locally executing instance/agent whose current effective execution is local (scheduler turn override, `switchTarget`, and legacy `"local"` normalization — not the workspace's `execution_instance_id`); DB proof of the unique enabled `lead` member, a running turn with matching clear epoch, a running work item for that member, and a started attempt at the snapshot's generation; a non-archived, non-deleting thread whose policy instance is local; an explicit thread permission override of `approve-all`, or the engine default when no override exists; and the enabled team plugin's registered trusted writer plus goal read RPCs. The same checks run on every call, so a permission downgrade or plugin disable during the active turn, a settled/late call, or a warm-session call after restriction fails closed and writes nothing.

Trusted plan storage is in-process only. When the team plugin is active it registers a `TeamPlanWriter` with the coordinator and removes it when the plugin unloads; no string credential or token field is introduced. The public `plugin.team.goal.ensure` RPC schema has no plan/provenance fields: it keeps the shared structured roles/responsibility contract and authorized-member boundary for official and third-party callers, but a public call can neither write a plan nor forge `source`/`turnId`/`attemptId`, and reusing an existing goal cannot replace its real plan. Only the coordinator's validated active-Lead path invokes the writer, passing the host-verified current `turnId`/`attemptId`; the writer derives `source: "turn:<turnId>"` internally and never reads it from tool arguments. The host supplies the goal key (default `turn:<turnId>`), title (host selection or Lead thread title), workspace (host selection or Lead thread workspace), and role responsibilities; the team plugin still owns its single shared project/permission preflight and plan validation.

Roles, responsibilities, planned tasks, and dependencies are stored in additive `team_plan` storage and read back through the existing `plugin.team.goal.get` / `plugin.team.goal.list` responses (`tasks[]`, `plan.status: "planned"`, per-task `status: "planned"`, role `responsibility`). A repeated identical submission for the same goal returns the same goal (no duplicate); a different plan/source for an already planned goal fails with `goal-plan-conflict`, while a rejected unplanned goal can be corrected and recorded on a later valid Lead turn. Reading goals never performs writeback. Recording a plan never dispatches work, never adds runs to the role execution threads, and never copies or pushes a project.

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

`buildRuntimeMcpServers()` still returns `[]`; the opt-in Lead plan HTTP server is gated at the adapter boundary by `permissionMode === "approve-all"`, host binding resolution, and the agent's advertised HTTP MCP capability. Restricted executions receive no added server, and unauthenticated HTTP requests fail closed (`401`). If a future runtime supplies servers, a restricted execution policy remains a ceiling that a plugin cannot relax.

## Legacy notes

The former design launched a child `xacpx mcp-stdio` process with coordinator identity, rotated a runtime worker when identity changed, and reaped MCP descendants with the worker process tree. That process and worker are gone. There is no `runtime-worker-main.ts` and no worker-tree MCP convergence path.

## Tests

- `tests/unit/kernel/scheduler-mcp-plugins.test.ts` — kernel MCP registry and RPCs.
- `tests/unit/bridge/engine/runtime/runtime-adapter.test.ts` — empty `mcpServers` at the ACP boundary.
- `tests/unit/bridge/engine/runtime/team-plan-contract.test.ts` — 8-role declaration/parser parity and submit-only wording.
- `tests/unit/bridge/engine/runtime/team-plan-tool.test.ts` — standard MCP SDK HTTP client vertical proof: two-turn reuse with per-turn attribution, session/new/resume/load injection, default-off/restricted/unknown-capability denial, call-time expired/non-Lead/cross-instance/invalid-turn denial, HTTP auth boundary, late-authorization race fail-closed, strict data-only input.
- `tests/unit/kernel/team-plan-trusted.test.ts` — real kernel + mock ACP subprocess proof: public `goal.ensure` cannot forge or replace plan provenance on the same goal key; authorized active Lead records roles/tasks/dependencies, retries idempotently, survives restart, rejects spoiled/late calls, and denies ordinary/simple/wrong-role/restricted/mid-turn-downgraded/disabled-plugin/unauthorized-project executions; cross-turn rewrite is rejected, a rejected unplanned goal can be retried correctly, and scheduler-effective local vs remote turns never inject or write.
- `tests/unit/bridge/engine/runtime/runtime-queue.test.ts` — `mcpIdentityKnown` fail-closed behavior.

## Related documents

- [Runtime queue](./runtime-queue.md)
- [Plugin development](./plugin-development.md)
- [Thread runtime](./conversation-runtime.md)
