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

- the host supplies a `teamPlanHost` binding for the session (production: the conversation opted in with `settings.teamMode: true`, has a unique local unrestricted Lead, and the enabled team plugin is ready; an explicit host `selectLead` callback may designate it instead);
- the effective permission mode is `approve-all` (restricted modes never receive the server);
- the agent explicitly advertises `mcpCapabilities.http: true` at initialize (unknown capability stays off).

Carrier capability was probed with the project-pinned packages in isolated temporary homes, sending only `initialize` (no login, no session/new, no prompt): `@agentclientprotocol/codex-acp@2.2.2` advertises `mcpCapabilities: { acp: false, http: true, sse: false }`; `@agentclientprotocol/claude-agent-acp@0.107.2` advertises `mcpCapabilities: { http: true, sse: true }` (no `acp` field). Neither supports the experimental ACP `mcp/message` transport, so it is not used; package source corroborates this (codex-acp rejects `type: "acp"` and maps `type: "http"` plus headers; claude-agent-acp maps `http`/`sse` plus headers and skips unknown transport types). Real session/new + prompt behavior with these agents is still unverified.

The adapter starts one narrow per-session loopback HTTP MCP endpoint (`127.0.0.1`, ephemeral port, `POST /mcp`) and adds its `McpServerHttp` spec (`{ type: "http", name: "team", url, headers }`) to the normal `session/new`, `session/load`, and `session/resume` requests. The endpoint requires a random per-session `X-Xacpx-Team-Plan` header, which exists only in adapter memory and the ACP session request (never CLI, logs, the ACP session record, or the durable queue); it is stable across warm turns and a closed session removes the endpoint. No stdio subprocess, generic `mcp-stdio`, SSE stream, or unauthenticated control plane is introduced. Every MCP operation calls the host binding's `authorize()` to re-check the current execution context and receive the authoritative caller identity plus the host's current `turnId`/`attemptId`; tool arguments are strictly data-only and reject caller, turn/attempt, identity, or any unknown fields. After authorization returns, the handler re-checks that the session is still active so a late result after session end never reaches the receiver.

Input is limited to a required `turnMarker` (a short per-attempt correlation marker, not an ID or credential), roles (max 8, matching the team role cap without importing kernel code), assignments (work division), and task dependencies (`dependsOn`), with strict shape/limit/reference/cycle validation. The tool description promises only plan submission — never dispatch or work start. The replaceable host receiver is [`TeamPlanHost`](../src/bridge/engine/runtime/team-plan.ts); the HTTP carrier lives in [`team-plan-http.ts`](../src/bridge/engine/runtime/team-plan-http.ts).

**Per-attempt correlation marker (non-malicious late-call guard)**: the session-level auth header and tool registration stay stable across warm turns; only the model context is per attempt. Before `startTurn`, the host issues a short random marker for the actual active attempt (cached per attempt, regenerated for a new attempt) as an independent ephemeral ACP `ContentBlock` with `annotations.audience: ["assistant"]`; it is not part of the user's prompt text, thread messages, display, drafts, receipts, persisted messages, transcripts, or logs. The tool schema requires `turnMarker` to be echoed from that context. At the real write site, after `activeLead` identifies the current turn/attempt/caller, the coordinator compares `receipt.turnMarker` for equality only against the marker issued for that exact active attempt; the marker never selects turn, identity, or permission. Missing, wrong-round, or expired markers are rejected with zero writes (`team_plan_not_recorded:turn-marker` when another attempt is active, or the host's inactive denial when no turn is active), and an old request is never re-labelled or retried with a newer marker. The HTTP handler never fills a marker by arrival time and exposes no MCP-readable query for the current marker. This addresses accidental non-malicious lateness only; it is not an identity credential. Normal sessions without a team binding receive no context block.

### Kernel host binding and trusted plan storage

[`TeamPlanCoordinator`](../src/kernel/team-plan-host.ts) is the default kernel host behind `TeamPlanHost` (`RuntimeService` passes it to the engine, and `bootXacpxKernel` creates it on the default production boot). Without a custom `selectLead` callback, team mode belongs to the conversation: it is off unless the thread's authorized settings opt in with `teamMode: true`. The coordinator then uses the conversation's unique enabled `lead` member, stable goal key `conversation:<threadId>`, the thread title, and the host-confirmed project: the thread workspace when `ThreadService.assertThreadCreatable` accepts it, otherwise (only for a direct Bot conversation) the exact public `teamWorkspaceId` saved in the same settings, validated through the same `assertThreadCreatable` session boundary. A usable current project always wins; the saved selection is never used to swap an ordinary project, infer a sibling of `linkedWorkspaces`, or fall back to an arbitrary directory. `resolveTeamPlanWorkspace` is the small host-side capability helper and returns `{ available: true, workspaceId, source }` or a `project-required` / `project-unavailable` denial; the host re-evaluates it on every binding and tool write.

`bootXacpxKernel` still accepts the optional programmatic `teamPlan.selectLead` host seam: it receives the current execution identity (instance, thread, member/role, thread kind, turn, attempt, agent) and may return host-owned `{ goalKey?, title?, workspaceId? }`; with that callback, the callback owns designation and only an explicit `teamMode: false` withdraws an existing binding. It is not a config wizard or RPC, and tool arguments and model text never choose identity, task key, or project. Ordinary topics and conversations create no extra people or roles; internal execution threads are only created by the existing team plugin when a recorded plan actually adds an auto role.

#### Minimal Web read/write shape (kernel contract)

The Web contract remains the authorized thread settings CAS; no new team RPC is required:

- **Read**: `threads.get` / `threads.list` expose `thread.settings` (from `policy.settings`) plus `thread.kind` and `thread.workspaceId`. Team mode is enabled only when `thread.settings.teamMode === true`; absent or `false` means off. The optional saved project is `thread.settings.teamWorkspaceId`.
- **Enable ordinary project conversation**: `threads.update { instanceId, threadId, expectedRevision: thread.revision, settings: { teamMode: true } }`. The current authorized thread project remains the target; an optional saved selection is ignored while that project is usable.
- **Enable a private Bot**: choose one public/registered project the user can already access (the existing project list/`workspaces.list`, not `linkedWorkspaces`, not an inferred directory) and save it in the same CAS: `settings: { teamMode: true, teamWorkspaceId: "<workspaceId>" }`. Without a selection the host reports the reusable denial `project-required`; an invalid, revoked, private, or permission-denied selection reports `project-unavailable`. The UI should show the picker/unavailable state rather than a silent fake-enable; leaving `teamMode: false` with a saved id is still off.
- **Change target**: write a new `teamWorkspaceId` through the same CAS; the host revalidates the exact workspace and rebinds the warm session before the next turn. The same conversation keeps the same goal key and prior batches; a changed target never selects an arbitrary project or leaks the private root.
- **Disable**: the same `threads.update` with `settings: { teamMode: false }`. It does not clear the thread, cancel the active answer, drop queued turns, or remove ACP history. A stale/old tool endpoint that survives a failed detach is denied on every write because the host re-checks the off setting and project availability.
- The team plugin (`plugin-team-mode`) must be enabled. The user never picks members, roles, or a plan through this UI; the host supplies the conversation's unique Lead. Missing plugin, ordinary non-opted conversations, restricted permissions, invalid private-project selections, and remote executions stay closed, and the host re-checks effective permission/turn/project on every tool call. `expectedRevision` is the CAS revision from the latest thread; a stale revision fails with `revision-conflict` and the caller should reload the thread. Other settings keys are merged and preserved.

#### Warm-session switching

Between turns, `RuntimeSession.runPrompt` calls the adapter's `syncTeamPlan` before starting the prompt. When the desired binding differs from the warm session's current server set (conversation opt-in turned on/off, selected project changed, or binding identity changed), the adapter starts a new client, resumes the **same** ACP session id with the new `mcpServers` via `session/resume` (falling back to `session/load`), and only after that attach and save succeed closes the old client. It never starts a new session, never rotates during an active turn or clears the scheduler queue, and keeps the original ACP session history. If attach fails, the old warm client and history remain intact and the ordinary chat turn continues without the team tool; a later toggle can retry. The binding id includes the resolved goal/project scope, so a selection change cannot silently keep the previous target. When the binding state is unchanged, the warm process is reused with no restart. If permission or plugin readiness fails while an existing binding is retained, the server stays bound but every call is still denied by the host's per-call authorization; an explicit conversation opt-out, `teamMode: false`, or an invalid selected project also denies stale old-tool writes. The MCP endpoint/header is still memory-only and never persisted.

Before binding or accepting a call, the coordinator re-verifies the real execution rather than a default role: a unique active scheduler snapshot for the session key; a locally executing instance/agent whose current effective execution is local (scheduler turn override, `switchTarget`, and legacy `"local"` normalization — not the workspace's `execution_instance_id`); DB proof of the unique enabled `lead` member, a running turn with matching clear epoch, a running work item for that member, and a started attempt at the snapshot's generation; a non-archived, non-deleting thread whose policy instance is local; an explicit thread permission override of `approve-all`, or the engine default when no override exists; and the enabled team plugin's registered trusted writer plus goal read RPCs. The same checks run on every call, so a permission downgrade or plugin disable during the active turn, a settled/late call, or a warm-session call after restriction fails closed and writes nothing.

Trusted plan storage is in-process only. When the team plugin is active it registers a `TeamPlanWriter` with the coordinator and removes it when the plugin unloads; no string credential or token field is introduced. The public `plugin.team.goal.ensure` RPC schema has no plan/provenance fields: it keeps the shared structured roles/responsibility contract and authorized-member boundary for official and third-party callers, but a public call can neither write a plan nor forge `source`/`turnId`/`attemptId`, and reusing an existing goal cannot replace its real plan. Only the coordinator's validated active-Lead path invokes the writer, passing the host-verified current `turnId`/`attemptId`; the writer derives `source: "turn:<turnId>"` internally and never reads it from tool arguments. The host supplies the goal key (default `turn:<turnId>`), title (host selection or Lead thread title), workspace (host selection or Lead thread workspace), and role responsibilities; the team plugin still owns its single shared project/permission preflight and plan validation.

Roles, responsibilities, planned tasks, and dependencies are stored in additive `team_plan` storage and read back through the existing `plugin.team.goal.get` / `plugin.team.goal.list` responses (`tasks[]`, `plan.status: "planned"`, per-task `status: "planned"`, role `responsibility`). The production conversation opt-in uses one stable active goal per conversation (`goalKey: conversation:<threadId>`) and reuses its roles and execution project across turns:

- **Batch identity is the trusted turn source**: each batch is identified by `plan.source = "turn:<turnId>"`. A same-turn retry with identical content returns the existing goal without adding a batch or changing its first attribution; a same-turn retry with changed tasks, dependencies, or roles fails with `goal-plan-conflict` and writes nothing. A different user turn is always an independent batch, even when it repeats task text and local task ids; each batch preserves its own tasks, direct dependencies, submitter (`turnId`/`attemptId`/`submittedAt`) and receipt, and never modifies an earlier batch.
- **Roles per continuation batch**: later turns may submit only a subset of the goal's existing roles; existing role titles, responsibilities, member bindings and execution threads are never rebound or overwritten. A genuinely new role key appends a new auto role and internal execution thread (subject to the project guard and the 8-role cap).
- **Reliable per-batch storage and consumer contract**: additive `team_plan_batches`, `team_plan_batch_tasks` and `team_plan_batch_roles` retain every batch's tasks (including duplicate local ids across batches), depends-on lists, and role snapshot. `store.planBatches(goalId)` returns each batch as `{ plan, tasks }` ordered by batch sequence and distinguished by `plan.source` (never reconstructed by subtracting the latest plan from flattened tasks). `goal.tasks` is the in-order union for compatibility; `plan` is the latest batch and `plans[]` keeps all batches once more than one exists.
- **Unplanned goals and conflicts**: a rejected unplanned goal can still be corrected and recorded on a later valid Lead turn with matching structured roles.
- **Project guard and read-only reuse**: before any plan/append write or internal execution-thread creation, the stored project is revalidated after the conflict check; an invalidated/private project leaves zero plan, task, and thread writes and the original goal remains queryable and retryable after restore. Public read-only same-key reuse (no plan/role-thread write, no explicit workspace selection) may still return the stored goal unchanged even for a private project.
- **Compatibility**: the additive batch tables do not alter existing tables; databases created before normalized batch rows fall back to their single `team_plans`/`team_plan_tasks` rows (or earlier `team_plan_batches.tasks_json`) on read and materialize the first batch when a new batch is appended. Reading goals never performs writeback. Recording a plan never dispatches work, never adds runs to the role execution threads, never reports execution, and never copies or pushes a project.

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
- `tests/unit/bridge/engine/runtime/team-plan-contract.test.ts` — 8-role declaration/parser parity, required per-attempt marker, and submit-only wording.
- `tests/unit/bridge/engine/runtime/team-plan-tool.test.ts` — standard MCP SDK HTTP client vertical proof: two-turn reuse with per-turn attribution, session/new/resume/load injection, default-off/restricted/unknown-capability denial, call-time expired/non-Lead/cross-instance/invalid-turn denial, HTTP auth boundary, late-authorization race fail-closed, strict data-only input including missing/wrong marker rejection.
- `tests/unit/kernel/team-plan-trusted.test.ts` — real kernel + mock ACP subprocess proof: public `goal.ensure` cannot forge or replace plan provenance on the same goal key; authorized active Lead records roles/tasks/dependencies, retries idempotently, survives restart, rejects spoiled/late calls, and denies ordinary/simple/wrong-role/restricted/mid-turn-downgraded/disabled-plugin/unauthorized-project executions; later independent batches append without overwriting while task-id rewrites are rejected, a rejected unplanned goal can be retried correctly, and scheduler-effective local vs remote turns never inject or write.
- `tests/unit/kernel/team-conversation-enable.test.ts` — real `buildApp` (`src/main.ts`) and default kernel boot proof for conversation opt-in through thread settings CAS: warm session gains the tool next turn, removes it after disabling, keeps ACP history/process when unchanged, and does not interrupt an active answer or clear the queue; deterministic barrier proves an old turn's late plan call released during a newer active turn is rejected with zero writes while the new turn's plan is accepted on the same PID, late-after-end writes nothing, demotion denies, restart keeps earlier batches and requires a fresh marker, and marker context never appears in persisted text/logs; failed resume/load attach keeps the old warm client and ordinary chat usable, failed detach denies stale tool writes, and a private Bot uses exactly one validated saved public project while missing/private selections stay closed without altering prior batches.
- `tests/unit/kernel/team-plan-workspace.test.ts` — the reusable project-resolution capability: current project wins for ordinary conversations, private Bot reports `project-required` without a saved selection, the exact saved public project is used, and invalid/revoked/private/non-Bot selections report `project-unavailable` with no fallback.
- `tests/unit/kernel/team-conversation-goals.test.ts` — one conversation appends multiple plan batches (including new auto roles, project invalidation/restore, and restart).
- `tests/unit/kernel/team-conversation-batches.test.ts` — real kernel + controlled ACP proof for turn-scoped batch identity: repeated identical plan on a later turn is a separate batch; same-turn identical retry is idempotent and changed content is rejected; new turns may reuse local task ids/dependencies differently while preserving old batches; single-role continuation and new auto-role append preserve existing bindings; `store.planBatches(goal.id)` distinguishes batches by `plan.source` across restart.
- `tests/unit/kernel/team-plan-project-guard.test.ts` — stored project revalidation before plan/thread writes; zero writes on failure and retry after restore; same-turn retry keeps the first successful attempt.
- `tests/unit/kernel/team-mode-responsibility-store.test.ts` — d0af-initialized team database restart/reuse/add compatibility without altering old tables.
- `tests/unit/kernel/team-mode-private-reuse.test.ts` — dedicated Bot simple/all-manual read-only reuse, already-threaded private-project reuse across restart, and blocked missing-thread rebuild.
- `tests/unit/bridge/engine/runtime/runtime-queue.test.ts` — `mcpIdentityKnown` fail-closed behavior.

## Related documents

- [Runtime queue](./runtime-queue.md)
- [Plugin development](./plugin-development.md)
- [Thread runtime](./conversation-runtime.md)
