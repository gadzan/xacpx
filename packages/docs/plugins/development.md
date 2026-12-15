# Plugin Development

## Overview

xacpx has two extension surfaces:

- **Channel plugins** are npm packages that connect a messaging platform. A channel plugin exports an `XacpxPlugin` object (the legacy name `WeacpxPlugin` also works) declaring one or more `ChannelPluginDefinition` entries. When the daemon starts, it reads `plugins[]` from `~/.xacpx/config.json`, dynamically imports each enabled package from `~/.xacpx/plugins/node_modules/<plugin-name>`, and registers its channel factories and CLI providers.
- **Kernel blocks** are Cordis components registered through `BootXacpxKernelOptions.plugins`. They add RPCs, slash commands, MCP tools, services, routing hooks, or channel registrations. Their lifecycle belongs to the kernel, and the Web workbench can enable, disable, and configure them at runtime. A block may also ship a browser module that extends the workbench UI.

This reference covers the channel package contract and the kernel block contract. The repo-level source of truth is `docs/plugin-development.md`.

## Kernel blocks

The kernel is a Cordis service graph. A block's constructor receives the context and optional config; `static inject` names the services it needs. Everything registered through `ctx` belongs to that component's fiber and is disposed when the block is disabled or unloaded.

```ts
import {
  Context,
  Service,
  defineRpc,
  s,
  type KernelPluginDefinition,
} from "xacpx/plugin-api";

class HelloBlock extends Service {
  static inject = ["rpc", "commands", "mcp"] as const;

  constructor(ctx: Context, private readonly config: { greeting?: string } = {}) {
    super(ctx, "hello");

    ctx.rpc.register(
      defineRpc(
        "plugin.hello.echo",
        "hello",
        s.object({ text: s.string().max(2_000) }),
        s.object({ text: s.string(), greeting: s.string() }),
      ),
      ({ text }) => ({ text, greeting: this.config.greeting ?? "hello" }),
    );

    ctx.commands.register(
      { name: "/hello", description: "Say hello through the kernel block" },
      () => `${this.config.greeting ?? "hello"} from xacpx`,
    );

    ctx.mcp.registerTool(
      {
        name: "hello_echo",
        description: "Echo text back with a greeting",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      },
      (input) => ({ input, greeting: this.config.greeting ?? "hello" }),
    );

    ctx.on("thread/turn.before", (event) => {
      // Observe or annotate an accepted Turn before routing.
      void event.threadId;
    });

    const unregister = ctx.threads.routing.register((snapshot) => {
      if (!snapshot.text.includes("@codex")) return { kind: "pass" };
      const codex = snapshot.candidates.find((candidate) => candidate.agent === "codex");
      return codex
        ? { kind: "select", memberIds: [codex.memberId] }
        : { kind: "pass" };
    }, { priority: 100, pluginId: "hello" });
    ctx.effect(() => unregister, "hello-router");
  }
}

export const helloPlugin: KernelPluginDefinition = {
  id: "hello",
  name: "Hello block",
  version: "1.0.0",
  component: HelloBlock,
};
```

`ctx.threads.routing` runs providers by descending priority, then plugin id, then registration order. A custom provider at priority `100` runs before Core's legacy `thread/route` bridge at `0` and before the official `plugin-router` at `-1000`. The first `select` or `reject` ends routing; `pass` and `void` fall through. A `select` must name candidates from the snapshot, with no duplicates; `reject` aborts routing for that Turn. If every provider passes, Core uses `requestedMemberIds` when present, otherwise lead-first member order. Model, effort, and machine stay on the Thread switch target. `thread/route` remains as a compatibility bridge; new plugins should use the port.

Register the definition when booting the kernel (in-tree, or by an embedder that vendors the kernel):
```ts
import { bootXacpxKernel } from "./kernel/bootstrap.js";
import { helloPlugin } from "./my-block.js";

const kernel = await bootXacpxKernel({ plugins: [helloPlugin] });
```

What this gives you:

- `plugin.hello.echo` is callable through `POST /api/rpc`, `POST /api/instances/:id/rpc`, and the Web client.
- `/hello` appears in `/help` and every channel's command hints.
- `hello_echo` appears in `plugin.mcp.list` for agents using the xacpx MCP server.
- Disabling the block through `plugins.set` or the Web `PluginsPanel` disposes its RPC, command, tool, and listeners in one effect.
- Config passed on enable reaches the component constructor.

> Kernel blocks can be registered in-tree, by an embedder, or installed through the Plugin Center from npm or a local directory. `plugins.list` / `plugins.set` operate on the host registry; the kernel does not scan `config.json` for block definitions.

> **Rename note (0.8.0):** imports come from `xacpx/plugin-api`. Prefer `XacpxPlugin` / `minXacpxVersion` / `compatibleXacpxVersions`; the legacy names remain recognized for published plugins.

## Plugin storage: isolated SQLite, KV, and files

Every plugin receives a private storage root at `<stateDir>/plugin-data/<pluginId>/`. `<stateDir>` is the core home (`~/.xacpx` on a current install; an existing `~/.weacpx` is still used until its one-time migration runs). Access it through `ctx.storage`; never open the core database or another plugin's directory. The host creates the root lazily and closes all SQLite/KV handles when the plugin is disabled, reloaded, replaced, unloaded, or when the kernel stops. Persistent data stays on disk across those lifecycle changes.

| API | Behavior |
|---|---|
| `ctx.storage.pluginId`, `dataDir`, `ephemeral` | Identify the owning plugin, its absolute data directory, and whether the kernel is running in ephemeral test mode. |
| `openSqlite(name = "plugin")` | Open `<dataDir>/<name>.sqlite`. Names match `^[a-z0-9][a-z0-9_-]{0,47}$`. Uses `node:sqlite` on Node and `bun:sqlite` on Bun, with WAL and `busy_timeout = 5000`. |
| `db.exec`, `db.run`, `db.get`, `db.all` | Execute SQL. `run` returns `void`; read `last_insert_rowid()` when you need the inserted key. |
| `db.transaction(fn)` | `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`. The callback must be synchronous and may return a value. |
| `kv` | Small JSON KV store backed by `_kv.sqlite`: `get`, `set`, `delete`, `list(prefix?)`, and `clear`. Operations are synchronous. |
| `readJson(path)` / `writeJson(path, value)` | Read JSON or atomically replace a JSON file. Missing `readJson` files return `undefined`; `writeJson` rejects `undefined`. |
| `readFile` / `writeFile` / `remove` | `readFile` returns a `Uint8Array`. Writes create parent directories. |
| `resolve(relativePath)` | Validate and resolve a confined path. Absolute paths, drive letters, backslashes, NUL bytes, empty/dot segments, and symlink escapes are rejected. |

### Complete example: a notes plugin with SQLite, KV, and atomic files

```text
my-notes/
  xacpx-plugin.json
  server.mjs
```

```json
{
  "id": "notes",
  "name": "Notes",
  "version": "0.1.0",
  "description": "Private notes with SQLite, KV, and atomic JSON",
  "server": "server.mjs"
}
```

```js
// server.mjs
import { defineRpc, s } from "xacpx/plugin-api";

const noteSchema = s.object({
  id: s.number(),
  body: s.string(),
  createdAt: s.string(),
});

const addRpc = defineRpc(
  "plugin.notes.add",
  "notes",
  s.object({ body: s.string().min(1).max(2_000) }),
  noteSchema,
);
const listRpc = defineRpc(
  "plugin.notes.list",
  "notes",
  s.object({ limit: s.number().optional() }),
  s.object({ notes: s.array(noteSchema).max(200) }),
);
const metaRpc = defineRpc(
  "plugin.notes.meta",
  "notes",
  s.object({}),
  s.object({ runs: s.number(), lastId: s.number() }),
);

export default function notesPlugin(ctx) {
  const db = ctx.storage.openSqlite("notes");
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);

  ctx.rpc.register(addRpc, ({ body }) => {
    const createdAt = new Date().toISOString();
    const id = db.transaction(() => {
      db.run("INSERT INTO notes(body, created_at) VALUES (?, ?)", [body, createdAt]);
      const row = db.get("SELECT last_insert_rowid() AS id");
      return Number(row.id);
    });
    ctx.storage.kv.set("notes:last-id", id);
    return { id, body, createdAt };
  });

  ctx.rpc.register(listRpc, ({ limit }) => ({
    notes: db.all(
      "SELECT id, body, created_at AS createdAt FROM notes ORDER BY id DESC LIMIT ?",
      [Math.min(Math.max(limit ?? 20, 1), 200)],
    ),
  }));

  ctx.rpc.register(metaRpc, async () => {
    const meta = (await ctx.storage.readJson("meta.json")) ?? { runs: 0 };
    const runs = Number(meta.runs ?? 0) + 1;
    await ctx.storage.writeJson("meta.json", { runs });
    await ctx.storage.writeFile("logs/last-run.txt", new Date().toISOString());
    return { runs, lastId: Number(ctx.storage.kv.get("notes:last-id") ?? 0) };
  });
}

notesPlugin.inject = ["rpc"];
```

Install and inspect it:

```bash
xacpx plugin install ./my-notes
xacpx plugin data notes
```

The example imports `xacpx/plugin-api`. A plugin scaffolded under `<stateDir>/plugins/local/<id>` resolves it through the Plugin Host shim; a directory elsewhere needs `xacpx` visible from its Node resolution path.

Call the RPC from the Web client or any channel:

```js
const { id } = await client.rpc("plugin.notes.add", { body: "first note" });
const { notes } = await client.rpc("plugin.notes.list", { limit: 20 });
```

SQLite, KV, and files are separate stores. Do not attempt a cross-store transaction with the core database. `db.transaction` covers only one plugin SQLite file. In-memory kernels use ephemeral storage and never write below the real core home.

Disabling, reloading, replacing, or unloading the plugin closes its SQLite and KV handles. On Windows this is what prevents `EBUSY` when the source directory is updated or removed. Persistent data survives; a removed plugin leaves its data behind by default.

Inspect or explicitly purge a plugin's data from the CLI:

```bash
xacpx plugin data <id>                 # path, existence, file count, and bytes
xacpx plugin remove <id> --purge-data  # unregister and delete the private data directory
xacpx plugin remove <id> --purge --purge-data  # also remove local source
```

`--purge` removes a local plugin's source tree; `--purge-data` removes its runtime data. If the daemon cannot unload the plugin, the CLI keeps the data and tells you to stop the daemon before retrying. Use both only when the plugin should be discarded completely.

## Official Bot Lego plugins and Thread ports

The kernel mounts five official Bot Lego plugins as ordinary, default-enabled Plugin Host entries. Toggle one through Plugin Center or `plugins.set`:

```js
await client.rpc("plugins.set", { pluginId: "plugin-memory", enabled: false });
```

| Plugin id | RPC prefix | Responsibility |
|---|---|---|
| `plugin-router` | none | Default routing provider. Registers at fallback priority `-1000`; disabling it leaves Core's neutral member fallback. |
| `plugin-persona-bot` | `plugin.persona_bot.*` | Persona presets, Direct Thread creation, and bounded persona injection before a Turn. |
| `plugin-memory` | `plugin.memory.*` | Bounded memory snapshots, status, and monotonic per-member cursor advancement after completed attempts. |
| `plugin-group` | `plugin.group.*` | Group templates and group creation with members, roles, and policy. |
| `plugin-topic` | `plugin.topic.*` | Topic creation from a parent Thread, including member inheritance and optional handoff context. |

These five IDs are market-protected. Plugin Center, `plugin.market.install`, and `plugin.market.uninstall` refuse them with `builtin-plugin-protected`; disable one with `plugins.set`, or ship a new ID whose routing priority is higher. Never fork the kernel to change Bot behavior.

That new-ID path is also how an Agent rewrites a Bot live: ask it to create the block in a Direct Thread, install it with `plugin_install_local` under a fresh id, enable it, test it, and keep the official plugins available for rollback. The Agent cannot install or uninstall an official ID through the market, so the built-in behavior cannot be destroyed by an authoring run.

#### Scheduler block and execution extensions

`plugin-scheduler` is an official, default-enabled Plugin Host entry. It owns the `plugin.scheduler.*` RPCs and `/schedule`; `plugins.set({ pluginId: "plugin-scheduler", enabled: false })` unloads the RPCs, command, and timer while keeping existing `scheduled_jobs` rows. Enabling it again resumes polling and due jobs, and the disabled state persists in `builtin-plugins.json`. Embedders can still pass `schedulerPlugin: false` to keep scheduling host-owned.

Third-party plugins can intercept a due occurrence without patching Core:

- `ctx.kernelExtensions.registerSchedulerJobGuard({ id, priority, validate })` runs before handlers. All guards must pass; throwing rejects that occurrence and prevents dispatch.
- `ctx.kernelExtensions.registerSchedulerExecutionHandler({ id, priority, execute })` runs in descending priority order. Return `true` to own the occurrence, or `false`/`void` to fall through. Handler errors are logged and isolated so the official `turns.send` dispatch remains the fallback.

Both registrations bind to the caller's Cordis fiber and unload with that plugin. A custom handler that sends its own Turn should inject `rpc` alongside `kernelExtensions`.

#### Team mode block and goal project binding

`plugin-team-mode` is an official, default-enabled Plugin Host entry (`plugin.team.*`; disable it with `plugins.set({ pluginId: "plugin-team-mode", enabled: false })`). It owns team goals, roles/plans and the host-only execution service; a newly recorded trusted plan batch asynchronously triggers that service unless the host opts out. It registers no MCP tools itself (the restricted team plan tool belongs to the plan coordinator). Eligible public-project Lead conversations are default-ready without any toggle; only explicit `settings.teamMode: false` withdraws the tool and closes writes. A validated optional `thread.settings.teamRoster` (max 8 entries, team-plan id/text/data-only validation) is injected only into the Lead's ephemeral per-attempt context as a concise team table and never persisted into conversation bodies, transcripts, goals or logs; valid explicit `memberId` bindings are preferred when roles are persisted while invalid bindings are dropped and all project/cwd/permission gates still apply.

- `plugin.team.goal.ensure { instanceId, leadThreadId, goalKey, title?, workspaceId?, roles? }` returns `{ goal, created }`. The goal id is derived from `(instanceId, leadThreadId, goalKey)`. Repeating the same key returns the stored goal, roles, execution project and sessions (`created: false`), including after restart; the same title with another key is a different goal. Passing a different `workspaceId` for an existing goal fails with `goal-project-conflict`.
- `plugin.team.goal.get { instanceId, goalId }` returns `{ goal }`; `plugin.team.goal.list { instanceId, leadThreadId?, limit? }` returns `{ goals }`.
- `plugin.team.templates.list { instanceId }` returns built-in role `templates` (`developer`, `reviewer`, `tester`, `researcher`, `designer`, `release`; bilingual name/description/responsibility plus `readOnly`) and preset `presets` (`standard-dev`: developer+reviewer+tester; `fast-pair`: developer+reviewer). `reviewer`'s `readOnly: true` is role-template responsibility guidance/metadata for the Lead, not an independent permission sandbox or privilege downgrade: actual execution permissions remain governed by the host thread and runtime policy. Aliases `roles`/`formations` mirror them; local-instance scoped and read-only.
- `plugin.team.goal.progress { instanceId, goalId }` returns `{ progress: { goalId, batches: [...] } }`. Batches are ordered by opaque `batchSeq` and expose `status` (`planned` / `running` / `completed` / `failed`), `submittedAt`, per-task `status` with bounded `resultSummary`/`error`, and `reportStatus` (`pending` / `reported` / `unreturned`, plus outcome/reason). It never mutates state, omits `leadThreadId`, `goalKey`, `title` and batch `source` so real Lead/internal thread and turn ids never appear, redacts credential-like summary text, and remains consistent after restart. Batches are independent by host-side plan source: ready tasks from different batches may run concurrently in the scheduler/queue (same member/thread stays serialized), while failure, dependency summaries and reports never cross batches.
- `plugin.team.task.cancel { instanceId, goalId, batchSeq, taskId }` cancels a running/dispatching task's active scheduler/runtime attempt, marks it failed with `cancelled-by-user`, blocks pending downstream dependents and closes the batch report; terminal tasks return current state idempotently (`cancelled: false`).
- `plugin.team.task.retry { instanceId, goalId, batchSeq, taskId, note?, requestId }` returns `{ goalId, batchSeq, taskId, tasks, started: true }` for a new trusted batch containing any settled task — `failed`, or a `succeeded` task the user sends back for rework — and its transitive downstream dependents. Running/dispatching (`task-running`), `blocked` and never-executed (`task-not-retryable`) tasks are rejected. It re-checks local instance, unique qualified Lead, `approve-all` and project permission before writing, is idempotent by `(instanceId, requestId)` via durable receipts (`retry-request-conflict` on parameter mismatch), preserves original batch history, and accepts a bounded injection-safe note (max 500 chars, controls collapsed, credentials rejected) as quoted context only for the target task. Source: `retry:<goalId>:<batchSeq>:<taskId>:<runId>`; report returns to the current single qualified Lead.
- `team.submit_plan` (host-bound MCP tool, not a public RPC) is data-only: roles, assignments, dependencies and the echoed per-attempt marker. It is only for tasks that genuinely benefit from multi-role/multi-step decomposition; simple questions and single-step requests are answered directly without calling it. It never chooses caller identity, permissions or routing. The host's team execution policy automatically dispatches the recorded plan batch and returns its report to the Lead; the tool receipt only confirms plan recording.
- `goal.executionWorkspaceId` is stored `NOT NULL` per goal. A public Lead project is inherited from the Lead Thread; a private Bot Lead may pass an explicit public `workspaceId`. The server validates the actual workspace and the existing session permission boundary, and never infers a project from paths, linked workspaces, list order, model input or text. Auto-filled roles on a private Lead without a selection keep failing with `dedicated-workspace-restricted`; simple goals need no selection.
- Roles are explicit structured records. A manual binding accepts only an explicit enabled, non-observer member of that same Lead Thread; identity is never guessed from titles, `@` text or parent Threads. Roles without a manual member get one internal execution session (`usage: "team-internal"`) each in `goal.executionWorkspaceId`; those sessions stay out of default `threads.list` and relay terminal catalog projections. Manual members gain no access to the execution project.

Plan batches have exactly three trusted host sources: the live Lead tool `team.submit_plan` (`source: "turn:<turnId>"`, attributed back from that batch's `turnId`/`attemptId`), explicit saved-flow runs from `plugin.team.flow.run` (`source: "flow:<flowId>:<runId>"`), and user retries from `plugin.team.task.retry` (`source: "retry:<goalId>:<batchSeq>:<taskId>:<runId>"`). All three trusted host sources are host-gated; the two host-initiated ones return to the current single qualified Lead without fabricating `turnId`/`attemptId`; none can be chosen by model or tool arguments.

When a pending plan batch needs execution, pre-dispatch checks revalidate project access, local execution, target qualification and unrestricted permissions per task. A new trusted plan batch committed by the coordinator asynchronously calls the host execution service after commit without blocking the plan tool receipt; default kernel boot/`buildApp` enables this closed loop for live Lead plan writes and storage-only tests explicitly pass `teamExecution: { autoExecute: false }` (explicit `plugin.team.flow.run` and `plugin.team.task.retry` still dispatch regardless of that flag). Task runs and reports are isolated by `(goalId, plan.source)` with batch-qualified idempotency keys; dependency context and failure blocking stay inside the batch, and task prompts/reports use that batch's `team_plan_batch_roles` snapshot for titles/responsibilities while membership/execution bindings stay on the goal role. Cancelled tasks settle failed with `cancelled-by-user` before runtime cancellation so downstream dependents block and the batch report closes once. Each report re-verifies its initiator: `turn:*` batches from their own `turnId`/`attemptId`; `flow:*` and `retry:*` batches resolve the target thread's current single qualified Lead.

#### Saved team flows

Saved team flows are reusable team workflow templates executed through the existing team goal, plan-batch and host execution service; there is no second scheduler. They are stored per instance in `team_flows` (`flow_id`, `instance_id`, `name`, `description`, `execution_workspace_id`, `roles_json`, `tasks_json`, `version`, `created_at`, `updated_at`, `last_run_at`, `last_goal_id`, `last_batch_seq`), with durable run receipts in `team_flow_runs`. Validation reuses the strict `team-plan` boundary: up to 8 roles, 64 tasks, 32 dependencies per task, valid role references, no self-dependencies or cycles. Saved roles/tasks are data only and never contain credentials, member bindings, thread ids or turn ids. Plan batches have exactly three trusted host sources: live Lead `team.submit_plan` (`turn:<turnId>`), `plugin.team.flow.run` (`flow:<flowId>:<runId>`) and `plugin.team.task.retry` (`retry:<goalId>:<batchSeq>:<taskId>:<runId>`); all reuse the same trusted writer, goal and batch execution path.

- `plugin.team.flow.save { instanceId, flowId?, name, description?, workspaceId?, fromGoalId?, batchSeq?, roles?, tasks? }` returns `{ flow }`. Supplying `fromGoalId` snapshots one recorded goal batch (latest by default, or the explicit `batchSeq`) including roles, tasks with `dependsOn`, and the goal's `executionWorkspaceId`; only canonical data fields are stored. Supplying `roles` + `tasks` saves a structured DAG directly. Mixing modes, `workspaceId` with `fromGoalId`, or `batchSeq` without `fromGoalId` fails with `flow-source-conflict`. A non-null `workspaceId` (or an omitted workspace preserved from an existing flow) must be a registered public project usable by a normal session; private or invalid projects fail before any write. On a structured update of an existing flow, passing `workspaceId: null` explicitly clears a stale, invalidated or private `executionWorkspaceId` without deleting and recreating the flow. Omitting `flowId` creates a generated flow at `version: 1`; passing an existing `flowId` in the same instance updates it and increments `version`, preserving `createdAt` and last-run fields. Subsequent runs are still recorded in historical goals/reports if the flow itself is later edited or deleted.
- `plugin.team.flow.list { instanceId }` returns instance-scoped summaries (`flowId`, `name`, `description`, `roleCount`, `taskCount`, `version`, `updatedAt`, `lastRunAt`, `lastRunStatus`) without goal, thread, member or turn identifiers. `plugin.team.flow.get { instanceId, flowId }` returns `{ flow }` with full roles/tasks and metadata; `plugin.team.flow.delete { instanceId, flowId }` deletes only the instance flow and returns `{ ok: true, deleted: true }`, leaving past goals, batches, task runs and reports untouched.
- `plugin.team.flow.run { instanceId, flowId, leadThreadId, workspaceId?, requestId }` returns `{ flowId, goalId, batchSeq, started: true }`. Before any write it enforces the same host safety gates as live Lead planning: local instance and target, an existing local `leadThreadId` with exactly one enabled qualified Lead, effective unrestricted (`approve-all`) Lead permission, and project resolution in priority order explicit `workspaceId` → saved `executionWorkspaceId` → `resolveTeamPlanWorkspace`. Private, stale or unauthorized projects fail closed with zero writes and zero dispatch. `flow.run` is the user's explicit one-time opt-in: it does not require team mode to be enabled on the conversation beforehand, and it always dispatches its recorded batch after commit even when the host sets `teamExecution: { autoExecute: false }` (that opt-out only affects automatic dispatch after live Lead plan writes). The local-instance, local-thread, unique-qualified-Lead, `approve-all` and public-project gates above still apply unchanged. The run is idempotent by `(instanceId, requestId)`: replaying the same parameters returns the same `{ goalId, batchSeq }` without redispatch, while reusing `requestId` with a different flow, Lead thread or explicit workspace fails with `flow-run-conflict`. A new run records a trusted plan batch with internal source `flow:<flowId>:<runId>`, reuses `ensureGoal`/`appendPlan` (including auto-role internal threads), and asynchronously calls `TeamExecutionService.advance(goalId)` without blocking the RPC. The batch is isolated like other plan batches and receives dependency context; its report is delivered to the Lead thread's current single qualified Lead without fabricating `turnId`/`attemptId`. Progress is read through `plugin.team.goal.progress`, identified only by opaque `batchSeq` with no internal thread, turn, member or flow identifiers.

#### Run receipts block

`plugin-run-receipts` is an official, default-enabled Plugin Host entry (`plugin.run-receipts.*`; disable it with `plugins.set`). Its first slice records the result of a fixed project test under a verified team goal only; it is not a general workflow engine and registers no MCP tool or scheduler. Production wires no test provider yet, so runs fail with `provider-unavailable` and cannot execute a user project or report green.

- `plugin.run-receipts.run { instanceId, goalId, stepKey? }` returns `{ receipt, report? }`. `get { instanceId, runId }` returns `{ receipt, reports }`; `list { instanceId, goalId, stepKey?, limit? }` returns `{ receipts }`; `report.get { instanceId, runId, name? }` returns `{ reports }`.
- Only the fixed project test step is accepted: `verify` by default, or one host-fixed name from `runReceipts.stepKey`. A client step such as `deploy` is rejected with `unsupported-step`; no dispatched work-item step is claimed.
- Tests run only through the host-injected `runReceipts.provider` seam. The plugin never launches a shell or accepts a command, path, exit code, commit or report from a client or agent. Run resolves the goal's stored `executionWorkspaceId` from the team contract and re-checks the original session permission on that workspace every time; it never falls back to the Lead's private workspace. A missing goal, missing project, revoked/private project, archived Lead or unavailable team block is refused before the provider runs. A host `verifyTask` override is still checked against the actual workspace row and that permission boundary.
- The provider returns `{ exitCode, output, before: { head, dirty }, after: { head, dirty } }`, with both snapshots taken by the host immediately before and after the fixed test command. A receipt is `passed` only when both commits are known full SHAs, both ends are clean, and the commits are identical with exit code 0; a clean matching nonzero run is `failed`. Unknown/invalid versions, a commit change during the run, a dirty tree before or after, an invalid provider result or provider error is `uncovered`. In particular a test that mutates a tracked file or checks out another commit and still exits 0 is never green.
- Each run gets its own receipt and an immutable report snapshot keyed by run id; changing a same-named report in a later run never overwrites the old one, which stays readable by its original run id. Report content is capped with a `truncated` flag.
- `list`, `get` and `report.get` are read-only by instance, goal and run id: they stay available when the Lead is archived, the team block is offline, or the target is no longer executable, and cross-instance requests are still rejected. `run` is separate and always requires current goal/project/execution authorization.

### The core it composes, not replaces

One SQLite database still owns every Thread. Its nine core tables are `workspaces`, `threads`, `profiles`, `members`, `turns`, `work_items`, `attempts`, `events`, and `receipts`; the public surface remains 44 schema-typed Core RPCs.

Crash recovery is fenced by the database, not by the plugin:

- A claim carries an owner, a lease deadline, and an attempt generation. A stale generation is rejected.
- A partial unique index allows only one live attempt per work item (`pending`, `claimed`, or `started`). A crash cannot create a second live attempt.
- On restart, expired claims are recovered and non-terminal work is re-queued; completed work is not replayed.
- `receipts` keys on `(scope, source, request_id)` so a retried submit is idempotent.

The plugin split adds behavior around these rows. It does not create a second conversation store or renumber existing Threads, Turns, or events. The nine-table schema is created with `CREATE TABLE IF NOT EXISTS`, so an existing install keeps its Thread identity and sequence history.

### Port 1: routing, highest priority first

`ctx.threads.routing.register(handler, { priority?, pluginId? })` returns an unregister function. Providers run by descending priority, then plugin id, then registration order. Core registers its legacy `thread/route` bridge at `0`; `plugin-router` registers at `-1000`.

The handler receives a read-only snapshot built in one transaction: `threadId`, `turnId`, `kind`, `clearEpoch`, `threadRevision`, `turnRevision`, `text`, `policy`, `target`, `requestedMemberIds`, and `candidates` (`memberId`, `profileId`, `name`, `agent`, `role`). Decisions are:

- `{ kind: "select", memberIds }`: finish routing with these members. They must come from `snapshot.candidates`, be non-empty, and contain no duplicates.
- `{ kind: "reject", reason }`: abort routing for this Turn.
- `{ kind: "pass" }` or `undefined`: let the next provider decide.

A complete higher-priority router:

```js
// server.mjs of a plugin with id "my-router"
export default function myRouter(ctx) {
  const unregister = ctx.threads.routing.register((snapshot) => {
    if (snapshot.text.startsWith("/reject")) {
      return { kind: "reject", reason: "this Thread is paused" };
    }

    if (snapshot.text.includes("@reviewer")) {
      const reviewer = snapshot.candidates.find(
        (candidate) => candidate.agent === "claude" && candidate.role === "member",
      );
      if (reviewer) return { kind: "select", memberIds: [reviewer.memberId] };
    }

    return { kind: "pass" };
  }, { priority: 100, pluginId: "my-router" });

  ctx.effect(() => unregister, "my-router");
}

myRouter.inject = ["threads"];
```

At priority `100` this runs before Core's legacy bridge and before `plugin-router`. Returning `pass` keeps the official router in charge. To replace the official router entirely, always return `select` or `reject` for the Threads you own, or disable `plugin-router` with `plugins.set`.

### Port 2: persona and memory hooks

`thread/turn.before` runs after the user message is stored and before the provider request is built. It receives a mutable `input.text`, the immutable persisted `event.profile`, and an `annotations` object. Rewriting `input.text` changes what the provider sees; the original message event stays untouched. The runtime persists the provider text in the attempt's run snapshot, so replay and retry use the same injected text.

`ctx.threads.memory.snapshot(scope, limit)` returns `{ cursor, throughSeq, events }` for the member in that attempt. `limit` is capped at 200 events. `advance({ scope, expectedCursor, throughSeq })` is a monotonic compare-and-set and returns `"advanced"`, `"unchanged"`, or `"stale"`; only a completed attempt can move the cursor.

This complete block replaces the official persona and memory behavior. Disable `plugin-persona-bot` and `plugin-memory` first, otherwise both blocks inject and both advance the same cursor.

```js
// server.mjs of a plugin with id "persona-memory"
const MAX_HOOK_TEXT = 200_000;
const MAX_MEMORY_CHARS = 4_000;

function messageLine(event) {
  const payload = event.payload && typeof event.payload === "object" ? event.payload : {};
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text) return undefined;
  return `${event.actor}: ${text.slice(0, 500)}`;
}

export default function personaMemory(ctx) {
  const pending = new Map();

  ctx.on("thread/turn.before", (event) => {
    const original = event.input.text;
    const persona = event.profile.instructions?.trim();

    if (persona) {
      const header = `[BOT PERSONA — ${event.profile.name}]\n`;
      const footer = "\n[END BOT PERSONA]\n\n";
      const room = MAX_HOOK_TEXT - original.length - header.length - footer.length;
      if (room > 0) {
        event.input.text = `${header}${persona.slice(0, room)}${footer}${event.input.text}`;
        event.annotations.personaInjected = true;
        event.annotations.personaProfileId = event.profile.id;
      }
    }

    let snapshot;
    try {
      snapshot = ctx.threads.memory.snapshot(event, 50);
    } catch {
      return;
    }

    const priorEvents = snapshot.events.filter((entry) => entry.turnId !== event.turnId);
    if (priorEvents.length === 0) return;

    const lines = priorEvents
      .filter((entry) => entry.kind === "message")
      .map(messageLine)
      .filter(Boolean)
      .slice(-20);

    if (lines.length > 0) {
      const block = `[THREAD MEMORY]\n${lines.join("\n").slice(-MAX_MEMORY_CHARS)}\n[END THREAD MEMORY]\n\n`;
      if (event.input.text.length + block.length <= MAX_HOOK_TEXT) {
        event.input.text = block + event.input.text;
        event.annotations.memoryCursor = snapshot.cursor;
        event.annotations.memoryThroughSeq = priorEvents.at(-1).seq;
      }
    }

    const throughSeq = priorEvents.at(-1).seq;
    pending.set(event.attemptId, {
      scope: event,
      expectedCursor: snapshot.cursor,
      throughSeq,
    });
  });

  ctx.on("thread/after-turn", (event) => {
    const bound = pending.get(event.attemptId);
    if (!bound) return;
    pending.delete(event.attemptId);
    if (event.status !== "completed") return;

    const outcome = ctx.threads.memory.advance(bound);
    if (outcome === "stale") {
      // A clear, a newer cursor, or a failed attempt won the race. Do not retry blind.
      return;
    }
  });

  ctx.effect(() => () => pending.clear(), "persona-memory");
}

personaMemory.inject = ["threads"];
```

Notes that prevent the usual mistakes:

- Only completed attempts advance memory. `cancelled`, `failed`, and `indeterminate` attempts leave the cursor where it was.
- `throughSeq` must be a real event sequence in the same Thread and must not move backward. Using the last prior event is safe; using `snapshot.throughSeq` blindly can include events from the current Turn.
- `annotations` are diagnostic metadata, not the persisted user message. They appear in the run snapshot and are useful for auditing prompt construction.
- A `stale` result is normal after `threads.clear`, a newer attempt, or a competing memory plugin. Never loop on it.
- The cursor still advances when the prompt is too full to inject the memory block. Otherwise route and lifecycle events could starve the 200-event snapshot window.

### Port 3: create Bot, Group, and Topic bundles atomically

`ctx.threads.creation.createBundle(input)` creates the Thread row, workspace, every member profile, and the initial event in one transaction. If any step throws, nothing is written. The input is:

```ts
type CreateThreadBundleInput = {
  ownerInstanceId: string;
  thread: {
    kind: "session" | "direct" | "group" | "topic";
    title: string;
    parentThreadId?: string;   // required for topic
    policy?: ThreadPolicy;
    executionInstanceId?: string;
    executionDriver?: string;
  };
  workspace: { id: string } | { ensure: CreateWorkspaceInput };
  members: Array<{
    profile: { profileId: string } | { ensure: Omit<CreateProfileInput, "workspaceId"> };
    role: string;
  }>;
};
```

A complete factory with one RPC per kind:

```js
// server.mjs of a plugin with id "bot-factory"
import { defineRpc, s } from "xacpx/plugin-api";

const memberSchema = s.object({
  profileId: s.string().min(1).max(200).optional(),
  name: s.string().min(1).max(200).optional(),
  agent: s.string().min(1).max(100).optional(),
  role: s.enum("lead", "member", "observer").optional(),
  instructions: s.string().max(20_000).optional(),
});
const output = s.object({
  threadId: s.string(),
  memberIds: s.array(s.string()).max(16),
  seq: s.number(),
});
const botRpc = defineRpc(
  "plugin.bot_factory.bot",
  "bot-factory",
  s.object({
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    member: memberSchema,
  }),
  output,
);
const groupRpc = defineRpc(
  "plugin.bot_factory.group",
  "bot-factory",
  s.object({
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    members: s.array(memberSchema).min(2).max(16),
  }),
  output,
);
const topicRpc = defineRpc(
  "plugin.bot_factory.topic",
  "bot-factory",
  s.object({
    parentThreadId: s.string().min(1).max(200),
    title: s.string().min(1).max(500).optional(),
    workspaceId: s.string().min(1).max(200).optional(),
    members: s.array(memberSchema).max(16).optional(),
  }),
  output,
);

function profileRef(member) {
  if (member.profileId) return { profileId: member.profileId };
  if (!member.name || !member.agent) {
    throw new Error("member requires profileId or name and agent");
  }
  return {
    ensure: {
      name: member.name,
      agent: member.agent,
      driver: member.agent,
      ...(member.instructions ? { instructions: member.instructions } : {}),
    },
  };
}

function withLead(members) {
  if (members.length === 0) throw new Error("at least one member is required");
  const hasLead = members.some((member) => member.role === "lead");
  const fallback = members.findIndex((member) => member.role === undefined);
  return members.map((member, index) => ({
    profile: profileRef(member),
    role: member.role ?? (!hasLead && index === fallback ? "lead" : "member"),
  }));
}

export default function botFactory(ctx) {
  const instanceId = ctx.threads.instanceId ?? "local";

  function workspaceRef(workspaceId) {
    if (workspaceId) return { id: workspaceId };
    return {
      ensure: {
        id: `ws_${instanceId}`,
        name: `ws_${instanceId}`,
        path: process.cwd(),
        kind: "registered",
        executionInstanceId: instanceId,
      },
    };
  }

  function create(input) {
    const bundle = ctx.threads.creation.createBundle(input);
    return {
      threadId: bundle.thread.id,
      memberIds: bundle.members.map((member) => member.id),
      seq: bundle.event.seq,
    };
  }

  ctx.rpc.register(botRpc, (input) => create({
    ownerInstanceId: instanceId,
    thread: { kind: "direct", title: input.title ?? "Bot" },
    workspace: workspaceRef(input.workspaceId),
    members: withLead([input.member]),
  }));

  ctx.rpc.register(groupRpc, (input) => create({
    ownerInstanceId: instanceId,
    thread: {
      kind: "group",
      title: input.title ?? "Group",
      policy: { routing: "automatic", collaboration: "roundtable", memory: "on" },
    },
    workspace: workspaceRef(input.workspaceId),
    members: withLead(input.members),
  }));

  ctx.rpc.register(topicRpc, async (input) => {
    const parent = await ctx.rpc.dispatch("threads.get", {
      instanceId,
      threadId: input.parentThreadId,
    });

    const members = input.members?.length
      ? withLead(input.members)
      : (await ctx.rpc.dispatch("participants.list", {
        instanceId,
        threadId: input.parentThreadId,
      })).members
        .filter((member) => member.enabled)
        .map((member) => ({ profile: { profileId: member.profileId }, role: member.role }));

    if (members.length === 0) throw new Error("parent Thread has no members");

    return create({
      ownerInstanceId: instanceId,
      thread: {
        kind: "topic",
        title: input.title ?? "Topic",
        parentThreadId: input.parentThreadId,
      },
      workspace: workspaceRef(input.workspaceId ?? parent.thread.workspaceId),
      members,
    });
  });
}

botFactory.inject = ["rpc", "threads"];
```

The factory returns stable IDs instead of re-shaping internal rows into RPC DTOs. Refresh `threads.list` or `threads.timeline.get` after the call. The official plugins additionally publish the returned event as `thread.event` for live fan-out; that publication is a separate step and never part of the transaction.

A Topic needs `parentThreadId`. If `members` is omitted, this example inherits the parent's enabled members through the public `participants.list` RPC. To replace the official Persona/Group/Topic behavior, disable the corresponding plugin and keep the same RPC names, or use a new plugin id and its own prefix.
## Local plugin packages and the market

A local plugin is a directory with `xacpx-plugin.json` at its root. Plugin Center, the `plugin.market.*` RPCs and the Agent authoring tools all use this one contract.

```json
{
  "id": "pomodoro",
  "name": "Pomodoro",
  "version": "0.1.0",
  "description": "A focus timer in the top bar",
  "server": "server.mjs",
  "web": "web.js",
  "style": "style.css",
  "configSchema": { "type": "object", "properties": {} }
}
```

| Field | Required | Contract |
|---|---|---|
| `id` | Yes | Matches `^[a-z0-9][a-z0-9-]{0,47}$` and keys the registry. |
| `name`, `version` | Yes | Non-empty display name and version. |
| `description` | No | Short catalog text. |
| `server` | No | Relative path to the Cordis component. Without it, an npm package resolves its own entry. |
| `web` | No | Relative ESM path loaded by the workbench extension host. |
| `style` | No | Optional stylesheet loaded with the Web module. |
| `configSchema` | No | JSON Schema rendered by Plugin Center. |

`server`, `web` and `style` must be relative paths without dot segments, backslashes or absolute paths. Install validates the manifest, realpaths the plugin root and rejects absolute or dot-segment manifest paths. The Agent install tool also realpaths every declared target and rejects symlinks that resolve outside the root.

Installed records live in `<xacpxHome>/plugins/registry.json` (`schemaVersion: 1`, keyed by plugin id). The CLI and Plugin Center read the same records, so `xacpx plugin list`, `disable` and `remove` work when the Web UI is broken or the daemon is stopped.

### Market RPCs

All four accept an optional `instanceId` and return the installed plugin shape: `id`, `name`, `version`, `enabled`, `hasServer`, `hasWebUi`, `webAssetUrl`, `styleAssetUrl`, `webRevision`, `configSchema`, `loadError`.

| RPC | Input | Result |
|---|---|---|
| `plugin.market.catalog` | `{ instanceId? }` | `{ plugins: [...] }` with installed and official entries. |
| `plugin.market.install` | `{ kind: "npm", spec, enable? }` or `{ kind: "local", path, enable? }`; nested `source` is also accepted | `{ plugin }`. Validates, installs, mounts and publishes `plugin.changed`. |
| `plugin.market.reload` | `{ pluginId }` | `{ plugin }`. Re-reads the manifest, imports a new revision, remounts and increments `webRevision`. |
| `plugin.market.uninstall` | `{ pluginId, purgeFiles? }` | `{ pluginId, uninstalled: true }`. Unregisters, removes an npm package, and deletes local source only with `purgeFiles`. |

A failed install restores the previous registry record and component. A failed reload records `loadError` and keeps the last revision. Local uninstall refuses to delete the plugin home itself.

### Web asset hosting

Only the public Web surface is served, with traversal checks and a 16 MB limit. Supported extensions are `.js`, `.mjs`, `.css`, `.html`, `.json`, `.svg`, images, fonts and source maps.

| Surface | Route |
|---|---|
| Local workbench | `GET /api/plugins/:pluginId/web/*?v=<webRevision>` |
| Relay remote workbench | `GET /api/instances/:instanceId/plugins/:pluginId/web/*?v=<webRevision>` |

The local route is registered by the Web channel and resolves through the kernel RPC gateway. Relay rewrites catalog, install and reload asset URLs to the instance-scoped route, then forwards the request to the owning instance. Paths are decoded, rejected when absolute or containing dot segments or backslashes, realpathed under the plugin root, and limited to the Web entry directory or the declared `style` file.

### Agent authoring tools

The workbench's **Create a plugin with Agent** action opens a guided Thread with six MCP tools.

| Tool | Purpose |
|---|---|
| `plugin_sdk_docs` | Return the concise manifest, Web SDK, 20-slot and server examples. |
| `plugin_scaffold` | Write a template. Defaults: `includeWeb: true`, `includeServer: true`, `includeStyle: false`. Without `targetDir`, writes to `<xacpxHome>/plugins/local/<id>`. |
| `plugin_install_local` | Validate a local directory and hot-install it. `enable` defaults to true. |
| `plugin_reload` | Re-import an installed plugin and bump its Web revision. |
| `plugin_uninstall` | Uninstall a plugin; `purgeFiles` optionally removes local source. |
| `plugin_list` | Return installed and official catalog entries. |

`plugin_install_local` accepts a directory, not a file. It realpaths the root, requires the manifest, validates `id`, `name`, `version` and every declared path, then realpaths each `server`, `web` and `style` target. A symlink that resolves outside the root, a missing file, a directory used as a file, or an absolute / dot-segment path fails with `plugin-file-outside-root`, `missing-plugin-file` or `invalid-plugin-file` before the market is called.

## Web workbench extensions

A plugin can ship a browser module next to its kernel block. The workbench imports `webAssetUrl + "?v=" + webRevision`, loads optional `styleAssetUrl`, and calls `activate(ui)`. Disabling, reloading, or uninstalling the plugin removes every frontend registration and style.

```ts
export function activate(ui) {
  ui.slot("topbar.right", (el) => { el.textContent = "My plugin"; });
  ui.override("pane.empty", (el) => { el.textContent = "Plugin-owned empty state"; });
  ui.messageRenderer("message", (el, ctx) => { el.textContent = ctx.event?.payload?.text ?? ""; });
  ui.style(":root { --my-plugin-accent: #6d5dfc; }");
  ui.registerView("board", { title: "Board", render: (el) => { el.textContent = "Board"; } });
}
```

| SDK | Purpose |
|---|---|
| `slot` / `override` | Append to or replace a named region; returns cleanup from the renderer. |
| `messageRenderer` | Own a message/event kind. |
| `style` | Inject plugin-scoped CSS. |
| `registerView` / `openDrawer` | Add a full view or right drawer. |
| `toast` / `rpc` / `on` | Feedback, RPC access, and workbench events. |
| `getState` / `effect` | Read workbench state and register cleanup. |
| `replaceApp` | Take over the whole workbench. The renderer may be async and return cleanup; the last activation wins. |
| `registerThreadKind` | Register or override a Thread kind adapter and creation entry; returns an idempotent unregister function. |
| `registerTimelineCard` | Claim a matching trace/event with `{ id, match, priority?, render }`; returns an unregister function. |
| `registerCompletionProvider` | Add composer completions with `{ id, trigger, priority?, provide }`; returns an unregister function. |
| `registerCommand` | Add a Command Palette command with `{ id, label, description?, keywords?, category?, shortcut?, priority?, when?(state), run(ctx) }`; returns an unregister function. |
| `registerQuickAction` | Add one composer quick action with `{ id, label, text, description?, priority?, when?(state) }`; returns an unregister function. |

The 60 slots are:

- Shell and navigation: `topbar.left`, `topbar.center`, `topbar.right`, `sidebar`, `sidebar.top`, `sidebar.sections`, `sidebar.tabs`, `sidebar.bottom`, `sidebar.thread-actions`, `sidebar.group.header`, `sidebar.row.badges`, `sidebar.row.actions`, `home.empty`, `home.cards`, `center.tabs`, `workbench.view`, `drawer.right`, `panel.bottom`, `modal.overlay`
- Dialogs and tools: `command-palette`, `inbox`, `tasks`, `manage-instance`, `workspaces.manager`, `thread-dialog`, `files.panel`, `git.panel`, `terminal.view`, `desktop.view`
- Thread and composer: `thread.header`, `thread.banner`, `thread.topics`, `thread.worktree`, `thread.usage`, `pane.header.actions`, `pane.banner`, `pane.empty`, `composer`, `composer.above`, `composer.toolbar`, `composer.actions`, `composer.below`
- Timeline and trace: `timeline.before`, `timeline.message-actions`, `timeline.after`, `timeline.footer`, `trace.detail`, `trace.subagents`
- Bot and Group: `bot.empty`, `bot.starters`, `group.members`, `group.round-strip`
- Editors and toolbars: `files.toolbar`, `git.toolbar`, `editor.toolbar`, `editor.preview`, `terminal.toolbar`, `desktop.toolbar`
- Instance admin: `admin.agents`, `admin.features`

Fifteen of these are whole-surface `replace` slots: `command-palette`, `inbox`, `tasks`, `manage-instance`, `workspaces.manager`, `thread-dialog`, `thread.header`, `composer`, `files.panel`, `git.panel`, `terminal.view`, `desktop.view`, `bot.empty`, `group.members`, `group.round-strip`. While one is overridden the native implementation is unmounted, not just hidden; disabling or hot-reloading the plugin restores it immediately. Additive `ui.slot` registrations keep working alongside an override. Their contexts expose the region's data plus action callbacks so a replacement can operate the same feature:

| Slot | Context highlights |
|---|---|
| `command-palette` | `{ store, query, rows, loading, active, close, openScope, refresh, run }` |
| `inbox` | `{ entries, loading, error, actionError, busyId, close, openScope, answer }` |
| `tasks` | `{ store, instanceId, jobs, loading, busy, disabled, error, close, refresh, remove, create, setInstance, openCreate, closeCreate }` |
| `manage-instance` | `{ store, instanceId, name, tab, relayManaged, busy, confirmRemove, error, close, refresh, rename, remove, setTab }` |
| `workspaces.manager` | `{ store, instanceId, items, loading, error, formOpen, busy, closePicker, refresh, create, rename, remove, showPicker, choosePath }` |
| `thread-dialog` | `{ store, open, kind, locale, draft, mode, canCreate, loading, submitting, error, agents, workspaces, models, efforts, nativeSessions, selectedNative, nativeUnavailable, nativeUnsupported, close, refresh, submit, attachNativeSession, setMode, setDraft }` |
| `thread.header` | `{ scope, store, thread, adapter, title, driver, executionLabel, description, botDisabled, members, switchPending, switchError, usage, usageSource, archived, canDelete, switchTarget, cancelSwitch, setArchived, fork, clear, remove, openScope, openMembers, openPolicy, openPersona, openTopic, openWorktree, openRoundtable, openTrace, openUsage }` |
| `composer` | `{ scope, thread, draftKey, disabled, streaming, text, canSend, attachments, actions: { setText, insertText, focus, send, toggleExpanded, openAttachments, cancelQueued, stop, stopAll, commandsNeeded } }` |
| `files.panel` | `{ store, scope, workspace, filesState, tab, showHidden, selectedFolder, loading, error, filesEnabled, gitEnabled, actions: { close, refresh, toggleHidden, setTab, openFile, openDiff, useFolderScope, clearFolderScope, clearSearch, showMore, enableFiles, createFile, mkdir } }` |
| `git.panel` | `{ scope, thread, state, workspace, status, groups, branches, currentBranch, loading, branchLoading, error, operation, actions: { refresh, stage, unstage, untrack, discard, checkout, createBranch, openDiff, enableGit, dismissError } }` |
| `terminal.view` | `{ scope, status, error, sessionId, role, viewerCount, canWrite, pluginMode, takingControl, keybarVisible, ctrlArmed, altArmed, keyboardInset, actions: { open, close, takeControl, copySelection, pasteClipboard, toggleKeybar, toggleModifier, sendKey, sendText } }` |
| `desktop.view` | `{ scope, status, error, security, fit, smooth, actions: { open, close, submitCredentials, toggleSmooth, toggleFit, fullscreen } }` |
| `bot.empty` | `{ scope, store, thread, disabled, title, description, starters, start }` |
| `group.members` | `{ scope, store, thread, rows, members, round, description, busyMember, error, notice, interruptible, actions: { close, refresh, add, setEnabled, setRole, remove, stop, stopAll } }` |
| `group.round-strip` | `{ scope, store, thread, round, progress, stateLabel, members, refresh }` |

`ui.registerCommand` merges into the built-in Command Palette: the palette searches label, description, keywords, category and shortcut text, displays the shortcut, sorts by priority, and evaluates `when(state)` against the live `{ safeMode, activeScope, activeView, locale, theme }`. A throwing predicate hides only its command; a throwing run is caught and reported as a plugin failure toast. `ui.registerTimelineCard` claims matching events before the built-in transcript renderer and falls back to the native row when its `match` or `render` throws. `ui.registerCompletionProvider` adds `/`, `@` or plugin-owned composer prefixes, sorted by priority with a bounded await, and a failing provider contributes nothing without blocking built-in providers. All three return idempotent unregister functions and are removed when their owning plugin is disabled or hot-reloaded.

`ui.registerQuickAction({ id, label, text })` adds a chip to the row above the composer; clicking it inserts `text` at the caret, so a half-written draft is never replaced, and a separating space is added on whichever side of the caret does not already end or begin with whitespace. Chips are data, not DOM: the host owns the button, its labels and its motion, so a built-in activation and a third-party plugin render identically. Official activations register at priority `0` and plugin contributions default to `10`, which lets a plugin take over an official chip by reusing its `id`; the official chip returns as soon as the plugin is disabled. Ordering is by descending `priority`, then by registration order; when two registrations share an `id` and a priority, the later one wins. The row shows at most six chips and the rest are simply not rendered — quick actions are composer-only today and are **not** surfaced in the Command Palette. A throwing `when(state)` hides only that chip.

```js
export function activate(ui) {
  ui.registerQuickAction({
    id: "core:help", // takes over the official /help chip while enabled
    label: "Team handbook",
    text: "/help",
    description: "Open the command reference this team maintains",
    priority: 20,
    when: (state) => state.activeScope !== null,
  });
}
```

Every activation and render is isolated. A broken renderer shows an inline error card with **Disable plugin** and **Ask Agent to fix**; the repair action opens a Direct Thread with the stack. If activation is broken, open `?safe=1` or `/__rescue` to skip all plugin scripts/styles and recover from the Plugin Center or CLI:

```bash
xacpx plugin disable <id>
xacpx plugin remove <id>
```

The Plugin Center's **Installed** tab handles enable/disable, reload, JSON Schema config, `loadError`, Web UI badges, and uninstall. **Marketplace** installs npm specs; **Local private** installs a directory or starts **Create a plugin with Agent**, which guides the Agent through `plugin_sdk_docs` → `plugin_scaffold` → code → `plugin_install_local`. When the host advertises the capability, **Web Shell** manages a local Custom Web Root or Relay account shell.

For whole-page takeover, call `ui.replaceApp(render)`. The host renders at full viewport size, restores the official shell when the plugin is disabled or unloaded, and rolls back with a failure card if a synchronous or asynchronous renderer throws. A low-profile `xacpx` control and `Esc` return to the official workbench or Plugin Center. Safe mode skips the plugin module.

```ts
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

Use [Custom Web Shell](/plugins/custom-web-shell) when the frontend should own the document before plugin modules load.

## Dynamic Thread kinds

`ui.registerThreadKind(registration)` contributes an adapter without `kind`, plus `create?: { label } | false` and an optional priority. Built-in adapters use priority `0` and owner `builtin`; Web plugin contributions default to priority `10`. Higher priority wins, equal priority uses lexicographic plugin id, then the latest same-owner contribution.

A complete UI-only plugin needs a server component, a manifest, and a browser module:

```text
bot-studio/
  xacpx-plugin.json
  server.mjs
  web.js
```

```json
{
  "id": "bot-studio",
  "name": "Bot Studio",
  "version": "0.1.0",
  "server": "server.mjs",
  "web": "web.js"
}
```

```js
// server.mjs — no kernel behavior, but the manifest still needs a component
export default function botStudio() {}
```

```js
// web.js
export function activate(ui) {
  ui.registerThreadKind({
    kind: "direct",
    adapter: {
      fallbackTitle: "Bot",
      capabilities: {
        participants: false, policies: false, switchTarget: true, fork: true,
        worktree: false, mentions: false, roundtable: false, stopAll: false,
        persona: true, topicDrawer: false,
      },
      composer: { placeholder: "Message this bot…", showAttachments: true, showMentions: false },
      header: {
        showExecutionMachine: true, showParticipants: false, showPersona: true,
        showTopicDrawer: false, showStopAll: false,
      },
    },
    create: { label: "New bot" },
    priority: 20,
  });
}
```

`create: false` hides a creation entry. Omitting `create` inherits the next lower provider's decision, so an adapter-only override keeps the built-in menu item. To hide the Direct entry in this example, replace `create: { label: "New bot" }` with `create: false` and keep the adapter. Disable, reload, and unload remove the contribution automatically; an open Thread falls back to the next provider, built-in, or generic adapter without being reselected.

The generic adapter keeps title, timeline/history, Composer send/cancel, target switching, and fork. It disables `participants`, `policies`, `mentions`, `roundtable`, `worktree`, `persona`, `topicDrawer`, and `stopAll`. Safe mode (`?safe=1` or `/__rescue`) ignores plugin overrides. Components can read the injected host's `kindRegistry`, `adapterFor(kind)`, and `creatableKinds`.

## Package shape

Recommended directory layout:

```
my-channel/
├── package.json           # name, peerDependencies: { xacpx: ">=0.24.10-beta.18" }
├── tsconfig.json
├── README.md
├── src/
│   ├── index.ts           # default export XacpxPlugin
│   ├── channel.ts         # implements MessageChannelRuntime
│   ├── cli-provider.ts    # implements ChannelCliProvider (optional but strongly recommended)
│   ├── config.ts          # parse / validate options
│   └── ...                # gateway, signing, message codec, etc.
└── dist/                  # published build artifacts (src is not published)
    ├── index.js
    └── index.d.ts
```

Key `package.json` fields:

```jsonc
{
  "name": "@scope/xacpx-channel-my",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }
  },
  "files": ["dist", "README.md"],
  "peerDependencies": { "xacpx": ">=0.24.10-beta.18" },
  "peerDependenciesMeta": { "xacpx": { "optional": true } }
}
```

Declare `xacpx` as an `optional` peer: install a copy locally during development, and the xacpx runtime provides it at run time. All imports **must** come from `xacpx/plugin-api` — never from `xacpx/dist/*` or `xacpx/src/*` (those are internal, not part of the stable API surface).

## Plugin manifest and exports

### `XacpxPlugin` / `WeacpxPlugin`

```ts
import type { XacpxPlugin } from "xacpx/plugin-api";
import {
  WEACPX_PLUGIN_API_VERSION,
  WEACPX_PLUGIN_MIN_CORE_VERSION,
} from "xacpx/plugin-api";

// New name (preferred):
const plugin: XacpxPlugin = {
  apiVersion: XACPX_PLUGIN_API_VERSION,            // currently fixed at 1
  minXacpxVersion: XACPX_PLUGIN_MIN_CORE_VERSION,  // e.g. "0.5.0"
  channels: [/* ... */],
};

export default plugin;
```

| Field | Required | Description |
| --- | --- | --- |
| `apiVersion` | Yes | Must be the literal `1`. xacpx will increment this for future breaking changes. `WEACPX_PLUGIN_API_SUPPORTED_VERSIONS` lists versions the current xacpx accepts. |
| `name` | No | If set, must equal the npm package name (including scope); otherwise startup validation rejects it. |
| `minXacpxVersion` | Recommended | Minimum xacpx core version this plugin requires (e.g. `"0.5.0"`). When the installed xacpx is older, loading fails with an `upgrade xacpx` message. First-party plugins must set this; third-party plugins are strongly encouraged to. |
| `compatibleXacpxVersions` | No | Explicit version range (`x.y.z` / `>=x.y.z` / `^x.y.z`). When declared alongside `minXacpxVersion`, both constraints must be satisfied. |
| `channels` | No | List of channel definitions. May be empty (reserved for future non-channel extension points). |

Constraints:

- Must use a **default export** (`export default plugin`). Named exports are ignored.
- The module is imported once per daemon process; avoid top-level side effects (timers, global listeners, etc.).

### Compatibility errors

| Error keyword | Meaning | User action |
| --- | --- | --- |
| `requires xacpx >=X.Y.Z; ... upgrade xacpx` | Plugin is newer than the installed xacpx | Upgrade `xacpx` to ≥ that version, or install a plugin version compatible with the current xacpx |
| `apiVersion N; supported: ...; install a compatible plugin` | Plugin uses an API version xacpx doesn't recognize | Upgrade or downgrade the **plugin** to a version compatible with the installed xacpx |
| `invalid plugin metadata` | `minXacpxVersion` / `compatibleXacpxVersions` field is malformed | Contact the plugin author or check the published metadata |

`xacpx plugin doctor` prints these as `ERROR <plugin>: ...` lines — suitable for CI or pre-publish preflight.

### `ChannelPluginDefinition`

```ts
export interface ChannelPluginDefinition {
  type: string;
  factory: ChannelFactory;
  cliProvider?: ChannelCliProvider;
  retireChannel?: (ctx: ChannelRetireContext) => Promise<void>;
}
```

| Field | Required | Description |
| --- | --- | --- |
| `type` | Yes | Channel type string, e.g. `"feishu"`, `"yuanbao"`. Must be globally unique within the process. |
| `factory` | Yes | Factory function; called during daemon startup to instantiate `MessageChannelRuntime`. |
| `cliProvider` | No | Parsing and prompt logic for `xacpx channel add <type>`. Without it, users must manually edit `~/.xacpx/config.json`. Strongly recommended. |
| `retireChannel` | No | CLI lifecycle hook for `xacpx channel disable` / `xacpx channel rm`. Core dispatches by channel type after configured plugins load; it does not import the plugin package. Use for one-shot resource cleanup. |

`type` constraints: non-empty, no `:` character (the chatKey uses `:` as a separator), cannot conflict with an already-registered type (core registers no channel type by default).

## Channel lifecycle

### `ChannelFactory`

```ts
export type ChannelFactory = (
  options: Record<string, unknown> | undefined,
  deps?: CreateChannelDeps,
) => MessageChannelRuntime;

export interface CreateChannelDeps {
  mediaStore?: RuntimeMediaStore;
  allowedMediaRoots?: string[];
}
```

| Parameter | Description |
| --- | --- |
| `options` | The `channels[].options` object from config — typed as `Record<string, unknown>`, not pre-validated. Parse and validate inside the factory. |
| `deps.mediaStore` | xacpx-provided temporary media storage utility. Use when handling image or file attachments. |
| `deps.allowedMediaRoots` | Set of registered workspace `cwd` paths. Determines which directories may be used as sources for outbound file attachments from agent output. |

**Only parse arguments and initialize state in the factory** — do not open network connections or read external tokens. Reserve all side effects for `start()`. This allows `doctor` and `dry-run` to safely import the plugin.

Example:

```ts
factory: (options) => new MyChannel(options)

class MyChannel implements MessageChannelRuntime {
  private readonly config: MyConfig;
  constructor(options: Record<string, unknown> | undefined) {
    this.config = parseMyConfig(options); // throw on invalid config
  }
  // ...
}
```

### `MessageChannelRuntime`

```ts
export type ChannelStopReason = "shutdown" | "disabled" | "removed" | "logout";

export interface MessageChannelRuntime {
  id: string;

  isLoggedIn(): boolean;
  login(): Promise<string>;
  logout(): void | Promise<void>;

  start(input: ChannelStartInput): Promise<void>;

  stop?(reason?: ChannelStopReason): void | Promise<void>;

  createConsumerLock?(options?: ConsumerLockOptions): ConsumerLock;
  configureOrchestration?(callbacks: OrchestrationDeliveryCallbacks): void;

  notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void>;
  notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void>;
  sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void>;
  sendScheduledMessage?(input: ScheduledChannelMessageInput): Promise<void>;
  requestPermission?(request: ChannelPermissionRequest): Promise<ChannelPermissionDecision>;
  requestElicitation?(request: ChannelElicitationRequest): Promise<ChannelElicitationDecision>;
}
```

**`id`** — Unique instance identifier. xacpx currently requires `id === type`, so write `readonly id = "<type>"`. Used in log context.

**`isLoggedIn()`** — Synchronous, pure. Returns whether usable credentials are present. Called once before startup to decide whether `login()` is needed.

**`login()`** — Non-interactive channels (OAuth, appKey/appSecret) typically return a status string:

```ts
async login(): Promise<string> {
  if (this.isLoggedIn()) return "credentials configured";
  throw new Error("Provide options.appKey and options.appSecret in channels[].options");
}
```

Interactive channels (WeChat QR scan) block here until login completes. If your channel never needs interactive login, set `cliProvider.supportsLogin` to `false`.

**`logout()`** — **Destructive credential removal.** It is reached only through an explicit channel removal (`xacpx channel rm <type>`) — never as part of a normal shutdown or a re-login. Signature: `logout(): void | Promise<void>`. Because it wipes stored credentials, the user must re-run `login()` / `xacpx channel add <type>` to reconnect, so never call it from your own teardown paths.

**`start(input)`** — The entry point for the channel to begin receiving messages. See [Inbound messages](#inbound-messages) below.

**`stop?(reason?)`** — Optional. The **non-destructive** shutdown hook: release runtime resources (close sockets, cancel timers, drop in-memory sessions) without touching stored credentials. The daemon's `stopAll` prefers `stop()` and falls back to `logout()` only for channels published before `stop()` existed (whose `logout()` was a benign client stop). `reason` is `"shutdown"` (signal or startup-error cleanup), `"disabled"` / `"removed"` (CLI change) or `"logout"` (explicit logout command). Implement it — new channels should never rely on the `logout()` fallback.

**`createConsumerLock?(options?)`** — Optional. Implement if your channel needs **process-level mutual exclusion** (e.g., a single WeChat account that can only be connected from one xacpx process at a time). See `ConsumerLock` below.

**`configureOrchestration?(callbacks)`**, **`notifyTaskCompletion(task)`**, **`notifyTaskProgress(task, text)`**, **`sendCoordinatorMessage(input)`** — **Legacy.** The Cordis kernel does not construct an orchestration service or call these methods. Scheduled and grouped work runs through Threads, and the workbench reads the timeline directly. Implement `notifyTaskCompletion` / `notifyTaskProgress` as no-ops and omit `configureOrchestration` in new plugins; keep the signatures only when an existing plugin must still compile.

**`sendScheduledMessage?(input)`** — **Legacy.** The scheduler writes Turns into the Thread timeline instead of delivering outside the normal channel reply path. Keep it only for published plugins that already implement it.

**`requestPermission?(request)`** — Optional. Interactive permission UI (plan approval). Absent means interactive permission is unavailable for this channel and the broker fails closed. Implementations MUST verify the responder equals `request.requester.senderId` and MUST settle exactly once (first terminal decision wins).

**`requestElicitation?(request)`** — Optional. Interactive ACP form Elicitation UI. Absent means Elicitation is unavailable for this channel and the broker fails closed. Render only for `request.requester.senderId` and return the platform-authenticated responder id (never a self-reported one); display `request.agent.name` and never substitute agent-controlled `message`/`title`/`description` text for identity; present `request.message`; expose separate Decline and Cancel controls; let the user review and modify responses before Accept; keep pending form state in server-side memory only (never encode answer values into control ids/URLs, never persist answers); settle exactly once — every member of `ChannelElicitationDecision` is a user action and requires an authenticated `responderId`, there is no responder-free variant. External cancellation (timeout, turn disposal, agent `$/cancel_request`, shutdown) is not a user decision: withdraw your UI immediately, stop collecting input, and reject/throw (or never settle) — core owns that terminal cancellation and settles it as `cancel` itself.

## Inbound messages

### `ChannelStartInput`

```ts
export interface ChannelStartInput {
  agent: ChatAgent;
  abortSignal: AbortSignal;
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  commandHints?: CommandHint[];
  coreVersion?: string;
  locale?: Locale;
  rpcGateway?: RpcGatewayPort;
  remoteAgentHost?: RemoteAgentHost;
  remoteAgentTransportReady?: (input: { transport: RemoteSessionTransport; instanceId?: string }) => void;
}
```

| Field | Purpose |
| --- | --- |
| `agent` | Command/Thread entry point (`ChatAgent`). Call `await agent.chat(request)` and reply through the returned response or `request.reply`. |
| `abortSignal` | Daemon shutdown signal. Stop all long connections and timers on `aborted`. |
| `quota?` | Optional channel-owned outbound budget. |
| `logger` | Structured logger. |
| `perfTracer?` | Performance tracing; attach the `PerfSpan` to `ChatRequest.perfSpan`. |
| `rpcGateway?` | Kernel RPC gateway. Forward `POST /api/rpc` and `WS /ws/rpc` here; do not build a second API surface. |
| `remoteAgentHost?` | Present when this instance may execute work for a paired machine. |
| `remoteAgentTransportReady?` | Callback for a channel establishing the connector transport; the kernel binds it to the remote Agent host and instance id. |
| `commandHints?` | Built-in command catalog for input-box hints. |
| `coreVersion?` | xacpx core version string. |
| `locale?` | Active runtime language (`"en"` \| `"zh"`). |

A structured channel binds `(channelId, accountId, chatKey)` to a Thread through the kernel `ChannelBridge`. Inbound text goes through the kernel command registry and `turns.send`; outbound envelopes carry a `threadId`. The channel does not keep Session aliases or a second conversation store.

Calling the agent:

```ts
const response = await input.agent.chat({
  accountId,                       // this channel's account id
  conversationId: chatKey,         // the `<type>:<...>` chatKey you built for this inbound message
  text,
  ...(replyContextToken ? { replyContextToken } : {}),
  ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  metadata: { channel: "<type>", chatType: "group", origin: "human" as const },
  reply: async (segment) => { await this.sendText(chatKey, segment); },  // streaming segments
});

if (response.text) await this.sendText(chatKey, response.text);          // final reply
```

`ChatRequest` / `ChatResponse` are exported from `xacpx/plugin-api`. `reply` streams mid-turn segments; when it is used, `response.text` is the final message. The full `ChatRequest` also carries `media`, `humanStopSignal`, the `onToolEvent` / `onThought` / `onPlan` / `onUsage` / `onCommands` side-channels, `perfSpan`, and routing metadata (`channelMessageId`, `authenticatedHuman`, `senderId`, `isOwner`, `boundSessionAlias`, …). See `packages/channel-weixin/src/weixin/messaging/handle-weixin-message-turn.ts` for a complete inbound request.

Keep references to `agent`, `quota`, and `logger` until `stop?()` / `logout()` is called or `abortSignal` is triggered — they are not passed again after `start()` returns.

`start()` is typically a long-running promise that returns once callbacks are wired up. The message loop may continue in the background asynchronously.

## Internationalization (i18n)

xacpx's interface language is controlled by `config.language` (`en` | `zh`), defaulting to the system locale. A channel plugin can make its own user-facing text follow the same language.

**Read the language from `ChannelStartInput.locale`** inside `start(input)` (type `Locale`, exported from `xacpx/plugin-api`). This is the **recommended** source — the core passes it by value, so it is independent of module instances.

`xacpx/plugin-api` also exports `getLocale()`, but **don't rely on it as the primary source**: a plugin package and the daemon are typically bundled with separate copies of the i18n state, so `getLocale()` reads the *plugin's* copy, which may not reflect the daemon's `config.language`. Use it only as a fallback.

**Recommended pattern** — keep a small per-package catalog (do **not** import the core's internal `src/i18n`):

```ts
// my-channel/src/i18n.ts
import { getLocale, type Locale } from "xacpx/plugin-api";

const en = { greeting: "Hi", failed: (id: string) => `Task ${id} failed` };
const zh: typeof en = { greeting: "你好", failed: (id) => `任务 ${id} 执行失败` };

let active: Locale | null = null;
export function setChannelLocale(locale: Locale): void { active = locale; }
export function t() { return (active ?? getLocale()) === "zh" ? zh : en; }
```

```ts
// my-channel/src/channel.ts
async start(input: ChannelStartInput): Promise<void> {
  setChannelLocale(input.locale ?? "en");   // pin the language before emitting any text
  // ... then use t().greeting / t().failed(id) for user-facing output
}
```

> Call `t()` inside function bodies (never capture a catalog value at module load), so language switching takes effect.

**Do not localize strings you match against.** Tokens you compare against user input or external tool output — e.g. Chinese abort words like `停止` / `取消`, or markers matched against acpx output — must be locale-independent constants, **not** gated on `locale`: a Chinese user types `停止` regardless of the UI language.

## Replies and media

### `OutboundQuota`

```ts
export interface OutboundQuota {
  onInbound(chatKey: string): void;
  reserveMidSegment(chatKey: string): boolean;
  reserveFinal(chatKey: string): boolean;
  finalRemaining(chatKey: string): number;
  hasPendingFinal(chatKey: string): boolean;
  drainPendingFinalUpToBudget(chatKey: string, available: number): PendingFinalChunk[];
  prependPendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  enqueuePendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  clearPendingFinal(chatKey: string): void;
}
```

This abstraction originated from WeChat's 24-hour proactive-message limit. Other channels (Feishu, Yuanbao) have no practical quota, but xacpx uses the same facade for all channels to simplify orchestration scheduling.

The two methods you'll use most:

- **`onInbound(chatKey)`** — Call whenever a user message arrives. Resets the 24-hour window for that chatKey.
- **`reserveFinal(chatKey)`** — Call before sending a final reply. Returns `true` if you may send; `false` if the quota is exhausted. On `false`, enqueue the content and retry after the next inbound.

Non-WeChat channels can usually implement outbound like this:

```ts
async sendFinalText(chatKey: string, text: string) {
  if (!this.quota?.reserveFinal(chatKey)) {
    this.quota?.enqueuePendingFinal(chatKey, [{ text }]);
    return;
  }
  await this.gateway.sendText(chatKey, text);
}
```

### `AppLogger`

```ts
export interface AppLogger {
  debug: (event: string, message: string, context?: LogContext) => Promise<void>;
  info: (event: string, message: string, context?: LogContext) => Promise<void>;
  error: (event: string, message: string, context?: LogContext) => Promise<void>;
}
```

Usage:

```ts
await logger.info("feishu.inbound.message", "received message", { chatKey });
```

Conventions:
- Use `<channel>.<area>.<verb>` event codes, e.g. `"feishu.inbound.message"`, `"yuanbao.gateway.connected"`.
- Strip secrets and PII from the `context` object. Never include `appSecret` or user tokens.
- The daemon already adds timestamps and PID — do not repeat them.

Logs are written to `~/.xacpx/runtime/app.log` and surfaced by `xacpx doctor --verbose`.

### Legacy orchestration callbacks

```ts
export interface OrchestrationDeliveryCallbacks {
  markTaskNoticeDelivered: (taskId: string, accountId: string) => Promise<void>;
  markTaskNoticeFailed: (taskId: string, errorMessage: string) => Promise<void>;
}
```

These types and the `configureOrchestration` / `notifyTaskCompletion` / `sendCoordinatorMessage` methods remain in the channel interface so published plugins keep compiling and loading. The Cordis kernel does not construct an orchestration service or call them; scheduled and grouped work runs through Threads and the scheduler.

New channel plugins should implement `notifyTaskCompletion` and `notifyTaskProgress` as no-ops and omit `configureOrchestration`.

### `ConsumerLock`

```ts
export interface ConsumerLockMetadata {
  pid: number;
  mode: "foreground" | "daemon";
  startedAt: string;
  configPath: string;
  statePath: string;
  hostname?: string;
}

export interface ConsumerLock {
  acquire(meta: ConsumerLockMetadata): Promise<void>;
  release(): Promise<void>;
}

export interface ConsumerLockOptions {
  lockFilePath?: string;
  onDiagnostic?: (event: string, context: Record<string, string | number | boolean | undefined>) => void | Promise<void>;
}
```

Implement `createConsumerLock` when your channel uses single-point credentials connected to a persistent gateway session — where multiple xacpx processes connecting simultaneously would cause mutual disconnection (the WeChat web protocol is the canonical example). Pure HTTP webhooks or channels with independent bot IDs (Feishu self-built apps, Yuanbao multi-bot) do not need this.

Implementation notes:
- Use a file lock (`proper-lockfile` or a custom `fcntl`) for physical mutual exclusion.
- On `acquire` failure, throw an error with metadata (see `ActiveWeixinConsumerLockError`) so the daemon can report "another process holds the lock, pid=xxx" in the log.
- `release` must be idempotent.
- Core acquires the channel-independent runtime lock first, then **one fence per lock-capable channel** (all of them, not just the first), strictly sequentially in deterministic channel-id order, rolling back in reverse order on partial conflict. Diagnostic events are prefixed with each channel's own id.
- `options.lockFilePath` is **config-scoped**: a path inside the active config root's runtime dir, named `<channelId>-consumer.lock.json`. Two runs with different config roots get different paths, so never anchor a credential-global or token-global namespace on it. If your mutual exclusion must hold machine-wide (Discord: one Gateway session per bot token), derive your own path under the user-global core home and ignore the injected path.
- Unreadable or corrupt lock metadata must fail closed: re-read a bounded number of times, then refuse to start. Never `rm()` a lock file you cannot read — that would delete another live process's fence.

Reference implementations: [`packages/channel-weixin/src/weixin/monitor/consumer-lock.ts`](https://github.com/gadzan/xacpx/blob/main/packages/channel-weixin/src/weixin/monitor/consumer-lock.ts) (config-scoped) and [`createConsumerLock()` in packages/channel-discord/src/channel.ts](https://github.com/gadzan/xacpx/blob/main/packages/channel-discord/src/channel.ts) (user-global, per bot token).

## Configuration

### `ChannelRuntimeConfig`

```ts
export interface ChannelRuntimeConfig {
  id: string;
  type: string;
  enabled: boolean;
  options?: Record<string, unknown>;
}
```

- `id === type` (multi-instance support is planned but not yet available).
- `enabled: false` channels are not instantiated by the daemon but still appear in `xacpx channel list`.
- `options` is any JSON object; your factory parses it. Write a dedicated `parseMyConfig(options): MyConfig` function that throws a readable error on bad input, then let the constructor trust the result.

Top-level `~/.xacpx/config.json` shape:

```jsonc
{
  "plugins": [
    { "name": "@scope/xacpx-channel-my", "version": "0.1.0", "enabled": true }
  ],
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true },
    {
      "id": "my",
      "type": "my",
      "enabled": true,
      "options": { "appKey": "...", "appSecret": "..." }
    }
  ]
}
```

### CLI provider

```ts
export interface ChannelCliProvider {
  type: string;
  displayName: string;
  supportsLogin: boolean;
  parseAddArgs(args: string[]): ChannelCliParseResult;
  buildDefaultConfig(input: ChannelCliInput): ChannelRuntimeConfig;
  validateConfig(config: ChannelRuntimeConfig): ChannelCliValidationIssue[];
  renderSummary(config: ChannelRuntimeConfig): string[];
  promptForMissingFields(input: ChannelCliInput, io: ChannelCliIo): Promise<ChannelCliInput>;
}
```

All behavior of `xacpx channel add <type>` is driven by the CLI provider. Method contracts:

- **`type` / `displayName`** — `type` must match `ChannelPluginDefinition.type`. `displayName` is used in interactive prompts (e.g. `"Feishu"`).
- **`supportsLogin`** — `true` means `xacpx channel login <type>` will trigger interactive credential acquisition (currently only WeChat). `false` means all credentials are passed via `channels[].options`.
- **`parseAddArgs(args)`** — Parse CLI flags from `xacpx channel add feishu --app-id x --app-secret y`. Return `{ ok: true; input: ChannelCliInput }` or `{ ok: false; message: string }`. Do not throw — always use `ok: false` for errors. Unrecognized flags must immediately return `ok: false`.
- **`buildDefaultConfig(input)`** — Convert the fully-filled `ChannelCliInput` into a `ChannelRuntimeConfig` suitable for writing to `~/.xacpx/config.json`. `id` must equal `type`.
- **`validateConfig(config)`** — Return an array of validation issues (never throw). Two kinds: `{ kind: "missing-required-field"; flag: string; message: string }` and `{ kind: "invalid-config"; message: string }`. The `flag` field of `missing-required-field` is the CLI flag that is missing (e.g. `"--app-id"`).
- **`renderSummary(config)`** — Return display lines for `xacpx channel show <type>`. **Secret fields must be shown as `***`** — never print them verbatim.
- **`promptForMissingFields(input, io)`** — Called only when `io.isInteractive()` is true. Use `io.promptText` / `io.promptSecret` to fill in missing fields. `promptSecret` does not echo to the terminal.

Supporting types:

```ts
export type ChannelCliInput = Record<string, string | boolean | undefined>;

export interface ChannelCliIo {
  print: (line: string) => void;
  stderr: (text: string) => void;
  isInteractive: () => boolean;
  promptText: (message: string) => Promise<string>;
  promptSecret: (message: string) => Promise<string>;
}
```

The helper functions `parseBooleanFlag` and `takeFlagValue` are **not** currently exported from `xacpx/plugin-api` at runtime. Both first-party plugins (`@ganglion/xacpx-channel-yuanbao`, `@ganglion/xacpx-channel-feishu`) carry private copies — copy the first ~10 lines of [`packages/channel-yuanbao/src/yuanbao-provider.ts`](https://github.com/gadzan/xacpx/blob/main/packages/channel-yuanbao/src/yuanbao-provider.ts) directly.

### ChatKey convention

`chatKey` is the globally-unique conversation identifier across all channels:

```
<channelId>:<channel-internal-id>
```

Examples:
- WeChat: `weixin:<accountId>:<userId>` (group: `weixin:<accountId>:group:<groupId>`)
- Feishu: `feishu:<accountId>:<chatId>` (thread: `feishu:<accountId>:<chatId>:thread:<threadId>`)
- Yuanbao: `yuanbao:<accountId>:<chatType>:<target>` (`chatType` is `direct` or `group`)

Your channel must:
1. Construct `<type>:<...>` chatKeys for inbound messages and pass them as `conversationId` inside the `agent.chat(request)` object.
2. Strip the `<type>:` prefix when translating a chatKey back to an internal ID for outbound messages.
3. In `notifyTaskCompletion` and similar callbacks, check whether `task.chatKey` starts with `<type>:` before acting — return immediately if not (the daemon broadcasts to all channels).

## Testing a plugin

Minimum recommended test coverage:

1. **Unit layer** (no xacpx dependency): config parse/validate functions, message encoding/decoding, signature algorithm, chatKey construction and parsing.
2. **CLI provider unit tests**: feed various argument combinations to `parseAddArgs` and assert the resulting `ChannelCliInput`; feed intentionally incomplete configs to `validateConfig` and assert the issues.
3. **Channel contract tests**: instantiate `MyChannel(options)`, inject a fake `ChannelStartInput` (a mock `OutboundQuota` and `AppLogger`), and assert that one inbound message reaches the fake `agent.chat`.
4. **Integration layer** (optional): run `runCli(["channel", "add", "<type>", ...])` in a test and assert that `~/.xacpx/config.json` is written correctly.

See `tests/unit/packages/channel-feishu/feishu-start-wiring.test.ts` and `tests/unit/channels/channel-plugin.test.ts` for examples.

### Validation rules enforced at startup

The daemon validates every imported plugin (`src/plugins/validate-plugin.ts`). Any failure rejects registration with an actionable error:

| Check | Failure message |
| --- | --- |
| `apiVersion === 1` | `unsupported plugin apiVersion` |
| `name` (if set) must equal the npm package name | `plugin name does not match package name` |
| Each channel `type` is non-empty and contains no `:` | `channel type must be non-empty / must not contain ":"` |
| No duplicate `type` within a single plugin | `plugin registers duplicate channel type` |
| No two plugins register the same `type` in one process | `channel type ... is already provided by ...` |
| Cannot register the same channel type twice | `channel type is already registered: <type>` |

CLI does not automatically disable a failing plugin. Users must manually run `xacpx plugin disable <name>` or fix the issue and re-run `xacpx plugin doctor`.

### plugin doctor diagnostics

`xacpx plugin doctor` output (from `src/plugins/plugin-doctor.ts`):

| Level | Message pattern | Meaning / action |
| --- | --- | --- |
| `error` | `package not installed in plugin home; run xacpx plugin add <name>` | Plugin listed in config but not installed. Reinstall. |
| `error` | `failed to import plugin: ...` | Package installed but import fails. Check the stack trace — usually a dependency version conflict or missing `dist`. |
| `error` | `unsupported plugin apiVersion` | Validation failed. |
| `error` | `channel type X is already provided by ...` | Two plugins declare the same type. Remove one. |
| `error` | `channel X is configured but no enabled plugin provides it` | Channel referenced in config but no matching enabled plugin. Run `xacpx plugin add` or `xacpx plugin enable`. |
| `warn` | `plugin is installed and valid but disabled; run xacpx plugin enable` | Installed but `enabled: false`. |
| `error` | `channel X is configured but provider plugin is disabled` | Channel configured but provider plugin is disabled — daemon startup will fail. Run `plugin enable` or `channel disable`. |
| `ok` | `plugin is installed and valid; channels: ...` | Healthy. |

Use this table to verify that your plugin reaches the `ok` state before running `xacpx restart`.

## Publishing a plugin

### Official plugin naming

First-party plugins follow the path `packages/channel-<type>/` and are published as `@ganglion/xacpx-channel-<type>`. Third-party plugins may use any npm package name, but if `XacpxPlugin.name` is set it **must** match the npm package name exactly.

Official plugins listed by `xacpx plugin known`:

```text
- feishu   @ganglion/xacpx-channel-feishu   Feishu channel
- yuanbao  @ganglion/xacpx-channel-yuanbao  Tencent Yuanbao channel
- discord  @ganglion/xacpx-channel-discord  Discord channel
- relay    @ganglion/xacpx-channel-relay    Relay hub connector (drive this instance from a self-hosted relay hub)

Install:
  xacpx plugin add <package>
```

Third-party plugins are discovered through npm itself (search / GitHub / README) and do not appear in `plugin known`. If you publish a third-party channel plugin, include the `xacpx plugin add <your-package-name>` command directly in your README.

### Pre-publish checklist

- `dist/` contains both `.js` and `.d.ts` files.
- `peerDependencies.xacpx` uses `>=x.y` (not `^x.y`) to avoid locking minor versions.
- `peerDependenciesMeta.xacpx.optional = true` (otherwise npm may try to install xacpx into the plugin home directory).
- Published artifacts only import from `xacpx/plugin-api`. Verify with `bunx publint`.
- Full ESM: `"type": "module"`.

### Plugin lifecycle CLI commands

| Phase | Command | Effect |
| --- | --- | --- |
| Install | `xacpx plugin add <pkg> [--version <v>]` | `bun add` / `npm install` to `~/.xacpx/plugins`, import + validate, write `plugins[]` |
| Upgrade | `xacpx plugin update <pkg> [--version <v>]` or `--all` | Reinstall, re-import + validate; `--version` updates `plugins[].version` |
| Check | `xacpx plugin doctor [<pkg>]` | Read-only health report for each plugin and channel |
| Disable | `xacpx plugin disable <pkg>` | Set `plugins[].enabled = false`; package stays installed |
| Re-enable | `xacpx plugin enable <pkg>` | Set `enabled = true` |
| Remove | `xacpx plugin remove <pkg>` (alias: `rm`) | Uninstall npm package and remove from `plugins[]`; **does not** auto-remove from `channels[]` |
| Channel | `xacpx channel add/rm/enable/disable/show/list <type>` | Modify `channels[]` via the plugin's `cliProvider` (if provided) |
| Activate | `xacpx restart` | Daemon re-imports all enabled plugins |

Each plugin command accepts `--restart` / `--no-restart`; interactive terminals prompt by default.

### Module caching semantics

The daemon imports each plugin once in step 3 of the startup sequence. **Module objects are cached for the daemon process lifetime.** `xacpx plugin update` only changes disk — the running daemon does not see new code until `xacpx restart`.

The `plugin add/update/remove` CLI commands run in a separate short-lived Node process, so their import validation uses the disk version. The window between "CLI says valid" and "daemon actually loaded the new version" is exactly one `xacpx restart` away.

### Rollback behavior

| Failure point | Behavior | Recovery |
| --- | --- | --- |
| `plugin add` import fails | CLI reports error immediately; **config is not written** | Fix the package or try a different `--version` |
| `plugin add` validation fails | CLI reports error immediately; **config is not written** | Fix the plugin metadata |
| Cross-plugin type conflict | Not caught at `add` time; caught by `plugin doctor` or daemon startup | Run `xacpx plugin doctor` after each install |
| `plugin update` import/validate fails | CLI reports error; rolls back to the previous `plugins[].version` if set | See the error; manually `xacpx plugin add <pkg>` to return to latest |
| Daemon startup import fails | Daemon exits; error written to `~/.xacpx/runtime/app.log` | Run `xacpx plugin doctor`; use `plugin disable <name>` to bypass temporarily |
| `channel add` cliProvider validation fails | CLI reports which fields are missing | Supply the missing fields |

### Reference implementations

| Package | Path | What to study |
| --- | --- | --- |
| `@ganglion/xacpx-channel-feishu` | `packages/channel-feishu/` | Standard OAuth2 / self-built app, HTTP webhook, mention handling, group/direct chat routing |
| `@ganglion/xacpx-channel-yuanbao` | `packages/channel-yuanbao/` | Long-lived WebSocket, custom signing, message deduplication, heartbeat notifications |
| `@ganglion/xacpx-channel-weixin` | `packages/channel-weixin/` | QR pairing, `supportsLogin: true`, `ConsumerLock`, media pipeline and quota management |

Each first-party package has `src/index.ts` (plugin entry) + `src/channel.ts` (runtime) + `src/<type>-provider.ts` (CLI provider). Reading them in parallel is the fastest way to understand the pattern.
