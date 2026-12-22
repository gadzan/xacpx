# Runtime MCP

Source: [`src/bridge/engine/runtime/runtime-mcp.ts`](../src/bridge/engine/runtime/runtime-mcp.ts), [`src/kernel/plugins/mcp-plugin.ts`](../src/kernel/plugins/mcp-plugin.ts).

## Current model

Wave 2G moved MCP tools into the kernel. The ACP runtime still never launches an `xacpx` stdio MCP server and never expands the kernel registry into a session.

- `buildRuntimeMcpServers()` returns `[]`. The runtime passes an empty `mcpServers` array to `newSession` / `loadSession` / `resumeSession` unless the restricted Lead plan tool below is explicitly bound.
- Kernel tools live in `ctx.mcp` and are exposed through `plugin.mcp.list` and `plugin.mcp.call`. They are called by the kernel and channel surfaces over RPC, not by the ACP agent.
- The `mcpCoordinatorSession` / `mcpSourceHandle` fields survive only as launch-identity metadata. They do not produce a server spec. The runtime queue still records `mcpIdentityKnown` so an old journal head fails closed rather than being drained under an unknown launch identity.
- Any other MCP server an agent receives comes from its own adapter/session configuration, not from xacpx rewriting the request.

### Transparent team Lead tool (host-owned loopback MCP)

When a local Lead session is eligible, the ACP runtime injects one host-owned HTTP MCP server named `team` into `session/new`, `session/load`, and `session/resume`. The server runs on `127.0.0.1` with an ephemeral port at `POST /mcp` and requires a random per-session `X-Xacpx-Team-Tools` header that exists only in adapter memory and the ACP session request (never CLI arguments, logs, persisted session records, or the durable queue). It is only injected when `permissionMode === "approve-all"`, the agent advertises HTTP MCP support, and the host resolves a live session binding for the running local Lead turn. No stdio subprocess, generic `mcp-stdio`, SSE stream, or unauthenticated control plane is introduced. The carrier lives in [`src/kernel/team-tools-http.ts`](../src/kernel/team-tools-http.ts) and the transport-neutral binding types in [`src/bridge/engine/runtime/team-tools.ts`](../src/bridge/engine/runtime/team-tools.ts).

The server exposes five tools; caller identity, turn, attempt, and lead thread come from the host binding and are never accepted from tool arguments:

- `list_members` — list this Lead's visible team members and recent task dispatches.
- `create_worker` — create a new visible worker conversation in the Lead's workspace and add it to the team; optional `label`, `agent`, `model`, `effort`.
- `attach_partner` — attach an existing local session/direct conversation not already bound to another Lead; required `memberThreadId`, optional `label`.
- `send_to_member` — send a directed task message to one member thread and return immediately with a dispatch receipt whose status updates as the member works; required `memberThreadId`, `text`.
- `read_member` — read recent events, dispatch receipts, and active turn state for one member; required `memberThreadId`, optional `afterSeq`, `limit`.

Arguments are strictly data-only and reject unknown fields. Every MCP request re-runs the host binding's `authorize()` against the live running Lead attempt and re-checks that the session is still active after authorization, so a settled or late call fails closed and a warm session keeps the same tool endpoint across turns. A closed session removes the endpoint.

### Kernel team service and transparent contract

Team state is owned by the core `team` Cordis service in [`src/kernel/team/team-service.ts`](../src/kernel/team/team-service.ts), mounted in `bootXacpxKernel` after the Threads plugin. There is no separate team plugin, no plan/role DAG execution engine, and no hidden internal execution threads: worker members are real visible `session` threads, and attached partners are existing local `session` or `direct` conversations, each with its own timeline, agent, and workspace. The only persisted relationship data is the target Lead thread, member thread ids, optional labels, and dispatch receipts.

Nine schema-typed RPCs (part of the 59 core RPCs, category `team`) are the public surface:

- `team.members.list { instanceId, leadThreadId }` returns `{ members, dispatches }` for one local Lead thread, including dispatch status, source, and optional resulting turn/message ids.
- `team.members.create { instanceId, leadThreadId, label?, agent?, model?, effort?, roleTemplateId?, roleName?, rolePrompt?, readOnly?, requestId? }` creates a new visible worker thread in the Lead's workspace, stores its resolved role snapshot, and adds it to the team. The same `(leadThreadId, requestId)` replays the existing `{ member, thread }` without creating a second thread.
- `team.members.attach { instanceId, leadThreadId, memberThreadId, label?, roleTemplateId?, roleName?, rolePrompt?, readOnly? }` attaches an existing local session/direct conversation with an optional role snapshot; a thread already bound to another Lead is refused.
- `team.members.detach { instanceId, leadThreadId, memberThreadId, stopActiveTurn? }` removes membership only; the conversation and its history remain, and `stopActiveTurn` stops a running member turn first.
- `team.members.dispatch { instanceId, leadThreadId, memberThreadIds, text, requestId }` sends one directed message to up to 20 unique member threads and returns the created or replayed `{ dispatches }`. It is idempotent per `(instanceId, requestId)`; each new request writes one annotated `message` event on the Lead thread so the timeline can anchor inline dispatch receipts. Dispatch receipts use the `delivered`, `running`, `needs_approval`, `completed`, `failed`, and `stopped` statuses and are emitted on the Lead thread as `thread.event` lifecycle events whose `payload.action` is `team.dispatch.updated`; the dispatch RPC is serialized per `(leadThreadId, requestId)` and the annotated Lead message is appended atomically only once, so retries recover a missing Lead bubble without duplicating it.
- `team.dispatches.list { instanceId, leadThreadId, limit? }` returns recent dispatch receipts for the Lead thread.
- `team.templates.list { instanceId }` returns `{ roles, presets }`: five immutable built-in roles (`developer`, `reviewer`, `tester`, `designer`, `researcher`), up to 200 custom roles, and up to 200 presets.
- `team.templates.mutate` creates or updates a custom role template (`name`, `description?`, `prompt`, `readOnly`, `defaultAgent?`, `defaultModel?`, `defaultEffort?`) or a preset (`name`, `description?`, `slots` 1–20). Template and preset names are validated, built-in ids are immutable, and preset slots are resolved and snapshotted from their role template or inline role fields.
- `team.templates.remove { instanceId, kind: "role" | "preset", id }` returns `{ removed }`; built-in roles fail with `team-role-builtin-immutable`, and deleting a template never rewrites existing member snapshots or saved presets.

The UI workbench consumes these RPCs directly: the Lead timeline renders member replies as speaker-attributed messages and dispatch receipts under the originating Lead message, while member conversations open as real `ThreadPane` member tabs (desktop right sidebar) or a full-screen member layer (mobile) with an aggregated status in the team topbar control. Attaching/detaching/sending updates the sidebar and mobile layer in place without reloading the app.

### Restricted execution

`buildRuntimeMcpServers()` still returns `[]`; the only injected server is the host-owned Lead team endpoint above, gated at the adapter boundary by `permissionMode === "approve-all"`, host binding resolution, and the agent's advertised HTTP MCP capability. Restricted executions receive no added server, and unauthenticated HTTP requests fail closed (`401`). A restricted execution policy remains a ceiling that a plugin cannot relax. Member roles are injected separately by `thread/turn.before` as a bounded `[TEAM ROLE — <name> (read-only)]` block; read-only roles enforce the `approve-reads` read/search-only permission tuple without widening `deny-all`.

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

## Tests

- `tests/unit/kernel/team-transparent-kernel.test.ts` — real loopback HTTP MCP + kernel proof for member list/create/attach/detach/dispatch, receipts, idempotency, authorization, speaker attribution, and the six RPC contracts.
- `tests/unit/bridge/engine/runtime/runtime-adapter.test.ts` — empty `mcpServers` at the ACP boundary when no team binding is supplied.
- `tests/unit/kernel/team-members-migration.test.ts` — opening a legacy `team_members` database removes orphan member rows, adds `ON DELETE CASCADE` foreign keys for both the Lead and member thread references, and cascades member deletes across reopens.

## Legacy notes

The former design launched a child `xacpx mcp-stdio` process with coordinator identity, injected a `team.submit_plan` plan tool, and executed multi-role plan batches through an internal execution service. That team plugin, team-plan coordinator, goal/batch/flow storage, and internal execution threads are retired; the transparent team service replaces them. Kernel MCP tools still live in `ctx.mcp` and are exposed through `plugin.mcp.list` / `plugin.mcp.call`.

## Related documents

- [Runtime queue](./runtime-queue.md)
- [Plugin development](./plugin-development.md)
- [Thread runtime](./conversation-runtime.md)
