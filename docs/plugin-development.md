# xacpx Plugin Development Reference

> Developer-facing reference for the two extension surfaces: **channel plugins** (npm packages that connect a messaging platform) and **kernel blocks** (Cordis components that compose services, RPCs, commands, MCP tools, and Thread hooks). Kernel blocks may also ship a **Web workbench module** that extends any region of the UI.
> For the user guide, see [docs/channel-management.md](./channel-management.md).

`xacpx` has two plugin layers:

- **Channel plugins** are npm packages whose default export is an `XacpxPlugin` declaring one or more `ChannelPluginDefinition`s. On startup the daemon reads `plugins[]` from `~/.xacpx/config.json`, dynamically imports the package from `~/.xacpx/plugins/node_modules/<plugin-name>`, and registers its channel factories and CLI providers.
- **Kernel blocks** are Cordis components registered through `BootXacpxKernelOptions.plugins`. They can add RPCs, slash commands, MCP tools, services, routing hooks, and channel registrations. The kernel owns their lifecycle; the Web workbench can enable, disable, and configure them at runtime.

If you are adding a messaging platform, start with the channel path. If you are extending the workbench itself (a custom RPC, a command, an MCP tool, a routing policy), use the kernel path.

---

## Table of Contents

- [Who should read this document](#who-should-read-this-document)
- [Kernel blocks: compose the workbench](#kernel-blocks-compose-the-workbench)
- [Plugin storage: isolated SQLite, KV, and files](#plugin-storage-isolated-sqlite-kv-and-files)
- [Official Bot Lego plugins and Thread ports](#official-bot-lego-plugins-and-thread-ports)
- [Local plugin packages and the market](#local-plugin-packages-and-the-market)
- [Market RPCs](#market-rpcs)
- [Web asset hosting](#web-asset-hosting)
- [Agent authoring tools](#agent-authoring-tools)
- [Web workbench extension host](#web-workbench-extension-host)
- [Dynamic Thread kinds and safe fallback](#dynamic-thread-kinds-and-safe-fallback)
- [Quick start: minimal runnable channel plugin](#quick-start-minimal-runnable-channel-plugin)
- [Project structure](#project-structure)
- [1. Plugin entry: `XacpxPlugin`](#1-plugin-entry-xacpxplugin)
- [2. Channel registration: `ChannelPluginDefinition`](#2-channel-registration-channelplugindefinition)
- [3. Channel factory: `ChannelFactory`](#3-channel-factory-channelfactory)
- [4. Channel runtime: `MessageChannelRuntime`](#4-channel-runtime-messagechannelruntime)
- [5. Start context: `ChannelStartInput`](#5-start-context-channelstartinput)
- [6. Outbound quota: `OutboundQuota`](#6-outbound-quota-outboundquota)
- [7. Application logging: `AppLogger`](#7-application-logging-applogger)
- [8. Legacy orchestration callbacks](#8-legacy-orchestration-callbacks)
- [9. Consumer lock: `ConsumerLock`](#9-consumer-lock-consumerlock)
- [10. CLI provider: `ChannelCliProvider`](#10-cli-provider-channelcliprovider)
- [11. CLI provider helper types](#11-cli-provider-helper-types)
- [12. Config shape: `ChannelRuntimeConfig`](#12-config-shape-channelruntimeconfig)
- [13. ChatKey and channelId conventions](#13-chatkey-and-channelid-conventions)
- [14. Validation rules](#14-validation-rules)
- [15. plugin doctor diagnostics](#15-plugin-doctor-diagnostics)
- [16. End-to-end lifecycle](#16-end-to-end-lifecycle)
- [17. Publishing contract](#17-publishing-contract)
- [18. Testing recommendations](#18-testing-recommendations)
- [19. Reference implementations](#19-reference-implementations)

---

## Who should read this document

- Developers adding a messaging channel to xacpx (WeChat, Feishu, Discord, Slack, ...)
- Developers extending the kernel with a service, RPC namespace, command, MCP tool, or routing policy
- Teams embedding xacpx and registering their own blocks

If you are only a consumer (installing and using a channel someone else wrote), [docs/channel-management.md](./channel-management.md) is enough.

---

## Kernel blocks: compose the workbench

The kernel is a Cordis service graph. A block is a component; its constructor receives the context and optional config, and `static inject` names the services it needs. Everything registered through `ctx` belongs to that component's fiber and is disposed automatically when the block is disabled or unloaded.

```ts
// src/my-block.ts
import {
  Context,
  Service,
  defineRpc,
  s,
  type KernelPluginDefinition,
} from "xacpx/plugin-api";

interface HelloConfig {
  greeting?: string;
}

class HelloBlock extends Service {
  static inject = ["rpc", "commands", "mcp"] as const;

  constructor(ctx: Context, private readonly config: HelloConfig = {}) {
    super(ctx, "hello");

    // 1. A typed RPC: plugin.<id>.<method>
    ctx.rpc.register(
      defineRpc(
        "plugin.hello.echo",
        "hello",
        s.object({ text: s.string().max(2_000) }),
        s.object({ text: s.string(), greeting: s.string() }),
      ),
      ({ text }) => ({
        text,
        greeting: this.config.greeting ?? "hello",
      }),
    );

    // 2. A slash command, shared by Web and every channel.
    ctx.commands.register(
      { name: "/hello", description: "Say hello through the kernel block" },
      () => `${this.config.greeting ?? "hello"} from xacpx`,
    );

    // 3. An MCP tool exposed to agents.
    ctx.mcp.registerTool(
      {
        name: "hello_echo",
        description: "Echo text back with a greeting",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
      (input) => {
        const text = typeof input === "object" && input !== null && "text" in input
          ? String((input as { text: unknown }).text)
          : "";
        return { text, greeting: this.config.greeting ?? "hello" };
      },
    );

    // 4. Observe a Turn before routing.
    ctx.on("thread/turn.before", (event) => {
      // Do work here; throwing aborts the Turn before any WorkItem is created.
      void event.threadId;
    });

    // 5. Decide routing through the priority port. A higher priority runs first.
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

**Routing precedence.** `ctx.threads.routing` runs providers by descending priority, then plugin id, then registration order. A custom provider at priority `100` runs before Core's legacy `thread/route` bridge at `0` and before the official `plugin-router` at `-1000`. The first `select` or `reject` ends routing; `pass` and `void` fall through. A `select` must name at least one candidate from `snapshot.candidates`, with no duplicates; `reject` aborts routing for that Turn. If every provider passes, Core uses `requestedMemberIds` when present, otherwise lead-first member order. Model, effort, and execution machine come from the Thread's switch target, not from the route decision. `thread/route` still exists as a compatibility bridge for older plugins, but new plugins should use the port so precedence stays explicit.

Register the definition when booting the kernel (in-tree, or by an embedder that vendors the kernel):

```ts
// src/kernel/bootstrap.ts or your embedding entry
import { bootXacpxKernel } from "./kernel/bootstrap.js";
import { helloPlugin } from "./my-block.js";

const kernel = await bootXacpxKernel({ plugins: [helloPlugin] });
```

What this gives you:

- `plugin.hello.echo` is callable through `POST /api/rpc`, `POST /api/instances/:id/rpc`, and the Web client.
- `/hello` appears in `/help` and in every channel's command hints.
- `hello_echo` appears in `plugin.mcp.list` and is available to agents that use the xacpx MCP server.
- Disabling the block through `plugins.set` or the Web `PluginsPanel` disposes its RPC, command, tool, and listeners in one effect.
- The same `plugins.list` / `plugins.set` contract drives the Web panel; config is passed to the component on enable.

> Kernel blocks can be registered in-tree, by an embedder, or installed through the Plugin Center from npm or a local directory. `plugins.list` / `plugins.set` and the Web `PluginsPanel` operate on the host registry; the kernel does not scan `config.json` for block definitions.

### Plugin storage: isolated SQLite, KV, and files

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

#### Complete example: a notes plugin with SQLite, KV, and atomic files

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

### Official Bot Lego plugins and Thread ports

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

`plugin-team-mode` is an official, default-enabled Plugin Host entry (`plugin.team.*`; disable it with `plugins.set({ pluginId: "plugin-team-mode", enabled: false })`). It owns team goals, roles/plans and the host-only execution service; a newly recorded trusted plan batch asynchronously triggers that service unless the host opts out. It registers no MCP tools itself (the restricted team plan tool belongs to the plan coordinator). Eligible public-project Lead conversations are default-ready on the Lead's next turn without any toggle; only explicit `settings.teamMode: false` withdraws the tool and closes writes. A validated optional `thread.settings.teamRoster` (max 8 entries of `{ id, title, responsibility, templateId?, memberId? }`, using team-plan id/text/data-only validation) is injected only into the Lead's ephemeral per-attempt context as a concise team table and is never persisted into conversation bodies, transcripts, goals or logs. Explicit valid member bindings from the roster are preferred when roles are persisted (`ensureGoal` re-validates the enabled non-observer member, and all project/cwd/permission gates still apply); invalid bindings are dropped.

- `plugin.team.goal.ensure { instanceId, leadThreadId, goalKey, title?, workspaceId?, roles? }` returns `{ goal, created }`. The goal id is derived from `(instanceId, leadThreadId, goalKey)`. Repeating the same key returns the stored goal, roles, execution project and sessions (`created: false`), including after restart; the same title with another key is a different goal. Passing a different `workspaceId` for an existing goal fails with `goal-project-conflict`.
- `plugin.team.goal.get { instanceId, goalId }` returns `{ goal }`; `plugin.team.goal.list { instanceId, leadThreadId?, limit? }` returns `{ goals }`.
- `plugin.team.templates.list { instanceId }` returns built-in role `templates` (`developer`, `reviewer`, `tester`, `researcher`, `designer`, `release`; bilingual `name`/`title`/`description`/`responsibility` plus `readOnly`) and preset `presets` (`standard-dev`: developer+reviewer+tester; `fast-pair`: developer+reviewer, each with `roleIds` and detailed `roles`). `reviewer`'s `readOnly: true` is role-template responsibility guidance/metadata for the Lead, not an independent permission sandbox or privilege downgrade: actual execution permissions are still governed by the host thread and runtime policy. Aliases `roles` and `formations` mirror `templates` and `presets`; it is local-instance scoped and writes nothing.
- `plugin.team.goal.progress { instanceId, goalId }` returns `{ progress: { goalId, batches: [...] } }`. Batches are ordered by opaque `batchSeq` and expose `status` (`planned` / `running` / `completed` / `failed`), `submittedAt`, per-task `status` with bounded `resultSummary`/`error`, and `reportStatus` (`pending` / `reported` / `unreturned`, plus outcome/reason). It never mutates state, omits `leadThreadId`, `goalKey`, `title` and batch `source` so real Lead/internal thread and turn ids never appear, redacts credential-like summary text, and remains consistent after restart. Batches are independent by host-side plan source: ready tasks from different batches may run concurrently in the scheduler/queue (same member/thread stays serialized), while failure, dependency summaries and reports never cross batches.
- `plugin.team.task.cancel { instanceId, goalId, batchSeq, taskId }` cancels the active scheduler/runtime attempt (including annotated engine session ids) of a running/dispatching task, marks it failed with `cancelled-by-user`, blocks still-pending downstream dependents and closes the batch report; terminal tasks return their current state idempotently (`cancelled: false`).
- `plugin.team.task.retry { instanceId, goalId, batchSeq, taskId, note?, requestId }` returns `{ goalId, batchSeq, taskId, tasks, started: true }` for a new trusted batch containing any settled task — a `failed` task, or a `succeeded` task the user chooses to send back for rework — and its transitive downstream dependents in that batch. It accepts no running, dispatching (`task-running`), `blocked`, or never-executed (`task-not-retryable`) task. Before any write it re-checks the local instance, local Lead thread with one enabled qualified Lead, effective `approve-all`, and public project access. It is idempotent by `(instanceId, requestId)` using durable `team_task_retries` receipts (conflicting parameters fail with `retry-request-conflict`), preserves all original batch history, and accepts a bounded injection-safe `note` (max 500 chars, control characters collapsed to spaces, credentials rejected) as quoted, non-authoritative context only for the target task. The new batch uses source `retry:<goalId>:<batchSeq>:<taskId>:<runId>` and reports to the thread's current single qualified Lead.
- `team.submit_plan` (host-bound MCP tool, not a public RPC) is data-only: roles, assignments, dependencies and the echoed per-attempt marker. It is intended only for tasks that genuinely benefit from multi-role/multi-step decomposition; the tool description instructs the Lead to answer simple questions and single-step requests directly without calling it. It never chooses caller identity, permissions or routing. The host's team execution policy automatically dispatches the recorded plan batch and returns its report to the Lead; the tool receipt only confirms plan recording.
- `goal.executionWorkspaceId` is stored `NOT NULL` per goal. A public Lead project is inherited from the Lead Thread; a private Bot Lead may pass an explicit public `workspaceId`. The server validates the actual workspace and the existing session permission boundary, and never infers a project from paths, linked workspaces, list order, model input or text. Auto-filled roles on a private Lead without a selection keep failing with `dedicated-workspace-restricted`; simple goals need no selection.
- Roles are explicit structured records. A manual binding accepts only an explicit enabled, non-observer member of that same Lead Thread; identity is never guessed from titles, `@` text or parent Threads. Roles without a manual member get one internal execution session (`usage: "team-internal"`) each in `goal.executionWorkspaceId`; those sessions stay out of default `threads.list` and relay terminal catalog projections. Manual members gain no access to the execution project.

Plan batches have exactly three trusted host sources: the live Lead tool `team.submit_plan` (`source: "turn:<turnId>"`, attributed back from that batch's `turnId`/`attemptId`), explicit saved-flow runs from `plugin.team.flow.run` (`source: "flow:<flowId>:<runId>"`, host-gated and returned to the target thread's current single qualified Lead without fabricating `turnId`/`attemptId`), and user retries from `plugin.team.task.retry` (`source: "retry:<goalId>:<batchSeq>:<taskId>:<runId>"`, host-gated and returned to the current single qualified Lead). None of these sources can be chosen by model or tool arguments.

When a pending plan batch needs execution, pre-dispatch checks revalidate project access, local execution, target qualification and unrestricted permissions per task. A new trusted plan batch committed by the coordinator asynchronously calls the host execution service after commit without blocking the plan tool receipt; default kernel boot/`buildApp` enables this closed loop for live Lead plan writes and storage-only tests explicitly pass `teamExecution: { autoExecute: false }` (explicit `plugin.team.flow.run` and `plugin.team.task.retry` still dispatch regardless of that flag). Task runs and reports are isolated by `(goalId, plan.source)` with batch-qualified idempotency keys; dependency context and failure blocking stay inside the batch, and task prompts/reports use that batch's `team_plan_batch_roles` snapshot for titles/responsibilities while membership/execution bindings stay on the goal role. Cancelled tasks are settled `failed` with `cancelled-by-user` before runtime cancellation so downstream dependents block and the batch report closes exactly once. Each report re-verifies its initiator: `turn:*` batches from their own `turnId`/`attemptId`; `flow:*` and `retry:*` batches resolve the target thread's current single qualified Lead.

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

#### The core it composes, not replaces

One SQLite database still owns every Thread. Its nine core tables are `workspaces`, `threads`, `profiles`, `members`, `turns`, `work_items`, `attempts`, `events`, and `receipts`; the public surface remains 44 schema-typed Core RPCs.

Crash recovery is fenced by the database, not by the plugin:

- A claim carries an owner, a lease deadline, and an attempt generation. A stale generation is rejected.
- A partial unique index allows only one live attempt per work item (`pending`, `claimed`, or `started`). A crash cannot create a second live attempt.
- On restart, expired claims are recovered and non-terminal work is re-queued; completed work is not replayed.
- `receipts` keys on `(scope, source, request_id)` so a retried submit is idempotent.

The plugin split adds behavior around these rows. It does not create a second conversation store or renumber existing Threads, Turns, or events. The nine-table schema is created with `CREATE TABLE IF NOT EXISTS`, so an existing install keeps its Thread identity and sequence history.

#### Port 1: routing, highest priority first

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

#### Port 2: persona and memory hooks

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

#### Port 3: create Bot, Group, and Topic bundles atomically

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

---

## Local plugin packages and the market

A local workbench plugin is a directory with `xacpx-plugin.json` at its root. The manifest is the same contract used by Plugin Center, the `plugin.market.*` RPCs and the Agent authoring tools.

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
| `id` | Yes | Matches `^[a-z0-9][a-z0-9-]{0,47}$` and is the registry key. |
| `name`, `version` | Yes | Non-empty display name and version. |
| `description` | No | Short catalog description. |
| `server` | No | Relative path to the Cordis component. Without it, an npm package resolves its own entry point. |
| `web` | No | Relative ESM path loaded by the workbench extension host. |
| `style` | No | Optional stylesheet loaded with the Web module. |
| `configSchema` | No | JSON Schema used by Plugin Center to render configuration. |

`server`, `web` and `style` must be relative paths without `.` / `..`, backslashes or absolute paths. The market realpaths the plugin root and rejects absolute or dot-segment manifest paths. The Agent install tool additionally realpaths every declared target and rejects symlinks that resolve outside the root.

Installed records live in `<xacpxHome>/plugins/registry.json` (`schemaVersion: 1`, keyed by plugin id). Both the CLI and Plugin Center use the same records. This is why `xacpx plugin list`, `disable` and `remove` can recover a plugin from a broken workbench or a stopped daemon.

### Market RPCs

Plugin Center talks to four built-in RPCs. All accept an optional `instanceId` for remote workbench routing and return the installed plugin shape (`id`, `name`, `version`, `enabled`, `hasServer`, `hasWebUi`, `webAssetUrl`, `styleAssetUrl`, `webRevision`, `configSchema`, `loadError`).

| RPC | Input | Result |
|---|---|---|
| `plugin.market.catalog` | `{ instanceId? }` | `{ plugins: [...] }` containing installed records plus official catalog entries. |
| `plugin.market.install` | `{ kind: "npm", spec, enable? }` or `{ kind: "local", path, enable? }` (also accepts nested `source`) | `{ plugin }`. Validates, installs, mounts and publishes `plugin.changed`. |
| `plugin.market.reload` | `{ pluginId }` | `{ plugin }`. Re-reads the manifest, imports a new revision, remounts and increments `webRevision`. |
| `plugin.market.uninstall` | `{ pluginId, purgeFiles? }` | `{ pluginId, uninstalled: true }`. Unregisters, removes an npm package, and deletes a local source tree only when `purgeFiles` is true. |

A failed install rolls the registry back to the previous record and restores the previous component. A failed reload records `loadError` and keeps the previous revision. Local uninstall refuses to delete the plugin home itself.

### Web asset hosting

The market serves only the plugin's public Web surface, with no directory traversal and a 16 MB file limit. Supported extensions are `.js`, `.mjs`, `.css`, `.html`, `.json`, `.svg`, images, fonts and source maps.

| Surface | Route |
|---|---|
| Local workbench | `GET /api/plugins/:pluginId/web/*?v=<webRevision>` |
| Relay remote workbench | `GET /api/instances/:instanceId/plugins/:pluginId/web/*?v=<webRevision>` |

The local route is registered by the Web channel and resolves through the kernel RPC gateway. Relay rewrites `webAssetUrl` / `styleAssetUrl` in catalog, install and reload responses to the instance-scoped route, then forwards the asset request to the owning instance. Paths are decoded, rejected when absolute or containing dot segments or backslashes, realpathed under the plugin root, and restricted to the Web entry directory or the declared `style` file.

### Agent authoring tools

When a plugin authoring block is mounted, agents get six MCP tools. The workbench's **Create a plugin with Agent** shortcut opens a guided Thread that uses them.

| Tool | Purpose |
|---|---|
| `plugin_sdk_docs` | Return the concise manifest, Web SDK, 20-slot and server examples. |
| `plugin_scaffold` | Write a template. Defaults are `includeWeb: true`, `includeServer: true`, `includeStyle: false`. Without `targetDir`, files go to `<xacpxHome>/plugins/local/<id>`. |
| `plugin_install_local` | Validate a local directory and hot-install it. `enable` defaults to `true`. |
| `plugin_reload` | Re-import an installed plugin and bump its Web revision. |
| `plugin_uninstall` | Uninstall a plugin; `purgeFiles` optionally removes local source. |
| `plugin_list` | Return the installed and official catalog. |

`plugin_install_local` accepts a directory, not an individual file. It realpaths the root, requires `xacpx-plugin.json`, validates `id`, `name`, `version` and every declared file path, then realpaths each `server`, `web` and `style` target. A symlink that resolves outside the plugin root, a missing file, a directory used as a file, or an absolute / dot-segment path fails with `plugin-file-outside-root`, `missing-plugin-file` or `invalid-plugin-file` before the market is called. The manifest schema cannot be bypassed by a symlinked root.

## Web workbench extension host

A plugin may ship a browser module alongside its kernel block. When the plugin is enabled, the workbench reads `webAssetUrl` (and optional `styleAssetUrl`) from the plugin manifest, imports the module as `webAssetUrl + "?v=" + webRevision`, and calls its exported `activate(ui)` function. The revision query makes hot reload deterministic; disabling, reloading, or uninstalling the plugin disposes the whole frontend scope.

```ts
// dist/web.js — no Vue build step required
export function activate(ui) {
  ui.slot("topbar.right", (el, ctx) => {
    const button = document.createElement("button");
    button.textContent = `Board for ${ctx.scope?.threadId ?? "all threads"}`;
    el.append(button);
  });

  ui.override("pane.empty", (el) => {
    el.textContent = "This plugin owns the empty Thread state.";
  });

  ui.messageRenderer("message", (el, ctx) => {
    el.textContent = ctx.event?.payload?.text ?? "";
  });

  ui.style("[data-xacpx-plugin-board] { --board-accent: #6d5dfc; }");
  ui.registerView("board", {
    title: "Board",
    render: (el) => { el.textContent = "Independent plugin view"; },
  });

  const timer = setInterval(() => ui.toast("still alive"), 30_000);
  ui.effect(() => clearInterval(timer));
}
```

### SDK surface

| Method | Purpose |
|---|---|
| `ui.slot(name, render)` | Append native DOM to a named workbench region. `render(el, ctx)` may return a cleanup function. |
| `ui.override(name, render)` | Replace the native content of a region; disabling the plugin restores it immediately. |
| `ui.messageRenderer(kind, render)` | Own the rendering of a message or event kind. |
| `ui.style(css)` | Inject a plugin-scoped `<style data-xacpx-plugin="…">`; removed on unload. |
| `ui.registerView(id, { title, icon?, render })` | Add a full workbench view/tab. |
| `ui.openDrawer(title, render)` | Open an isolated right-hand drawer. |
| `ui.toast(message, { duration?, action? })` | Show lightweight feedback with an optional action. |
| `ui.rpc(name, input)` | Call any core or plugin RPC through the workbench transport. |
| `ui.on(event, fn)` | Subscribe to workbench events; returns an unsubscribe function. |
| `ui.getState()` | Read `{ safeMode, activeScope, activeView, locale, theme }`. |
| `ui.effect(cleanup)` | Register an explicit cleanup for timers or other external resources. |
| `ui.replaceApp(render)` | Take over the whole workbench. The renderer may be async and may return a cleanup function; the last activation wins. |
| `ui.registerThreadKind(registration)` | Register or override a Thread kind adapter and creation entry for this plugin; returns an idempotent unregister function. |
| `ui.registerTimelineCard(card)` | Render a matching trace/event with `{ id, match(event, ctx), priority?, render(el, ctx) }`; returns an unregister function. |
| `ui.registerCompletionProvider(registration)` | Add composer completions with `{ id, trigger, priority?, provide(query, ctx) }`; returns an unregister function. |
| `ui.registerCommand(command)` | Add a Command Palette command with `{ id, label, description?, keywords?, category?, shortcut?, priority?, when?(state), run(ctx) }`; returns an unregister function. |
| `ui.registerQuickAction(action)` | Add one composer quick action with `{ id, label, text, description?, priority?, when?(state) }`; returns an unregister function. |

Use `ui.on` / `ui.effect` for listeners and timers. The host stops the plugin's Vue `EffectScope`, runs every registered cleanup, and removes all Slot/Override/MessageRenderer/View, TimelineCard, CompletionProvider and Command registrations when the plugin is disabled or reloaded. Registrations made in safe mode or after the plugin scope is disposed are ignored.

For whole-page takeover, call `ui.replaceApp(render)`. The host renders it at full viewport size, restores the official shell when the plugin is disabled or unloaded, and rolls back with a failure card if a synchronous or asynchronous renderer throws. A low-profile `xacpx` control and `Esc` return to the official workbench or Plugin Center. Safe mode skips the plugin module.

```ts
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

Use Custom Web Root instead when the frontend should own the document before plugin modules load. See [Custom Web Shell](./custom-web-shell.md) for the browser SDK, native Web Components, static hosting, Agent MCP tools, Relay account isolation, and recovery paths.

### Commands, timeline cards and completions

`ui.registerCommand` contributes to the same Command Palette as built-in Thread navigation. The palette searches `label`, `description`, `keywords`, `category` and shortcut text, displays the shortcut, sorts by `priority` (higher first), and evaluates `when(state)` against the live `{ safeMode, activeScope, activeView, locale, theme }` state. `run(ctx)` receives that state. A throwing predicate hides only its command; a throwing run is caught, reported as a plugin failure toast, and cannot break the palette.

```js
export function activate(ui) {
  ui.registerCommand({
    id: "ship",
    label: "Ship release",
    description: "Deploy the current branch",
    keywords: ["deploy", "production"],
    category: "Release",
    shortcut: "Ctrl+Enter",
    priority: 20,
    when: (state) => state.activeScope !== null,
    run: async (ctx) => {
      await ui.rpc("my.release.ship", { threadId: ctx.state.activeScope?.threadId });
      ui.toast("Release shipped");
    },
  });
}
```

`ui.registerTimelineCard({ id, match, priority, render })` claims a matching event before the built-in transcript renderer. `match(event, ctx)` and `render(el, ctx)` are isolated; a failed card falls back to the native event row. `ui.registerCompletionProvider({ id, trigger, priority, provide })` adds `/`, `@` or plugin-owned prefixes to the composer. Providers are sorted by priority, awaited with a bounded timeout, and a failing provider contributes no items without blocking the built-in providers.

`ui.registerQuickAction({ id, label, text })` adds a chip to the row above the composer; clicking it inserts `text` at the caret, so an existing draft is never replaced, and a separating space is added on whichever side of the caret does not already end or begin with whitespace. Chips are data, not DOM: the host owns the button, its labels and its motion, which is why a built-in activation and a third-party plugin look and behave identically. Official activations register at priority `0` and plugin contributions default to `10`, so a plugin can take over an official chip by reusing its `id` — the official chip comes back as soon as the plugin is disabled. Ordering is by descending `priority`, then by registration order; when two registrations share an `id` and a priority, the later one wins. The row shows at most six chips and the rest are simply not rendered — quick actions are composer-only today and are **not** surfaced in the Command Palette. A throwing `when(state)` hides only that chip.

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

Both APIs return an idempotent unregister function and are also removed automatically when their owning plugin is disabled or hot-reloaded.

### Dynamic Thread kinds and safe fallback

`ui.registerThreadKind(registration)` contributes a `ThreadKindAdapter` without `kind`, plus an optional creation entry and priority. Built-in `session`, `direct`, `group`, and `topic` adapters register at priority `0` under the `builtin` owner. Web plugin contributions default to priority `10`; higher priorities win, equal priorities resolve lexicographically by plugin id, and the latest same-owner contribution wins.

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
// server.mjs — the plugin has no kernel behavior, but the manifest still needs a component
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

Set `create: false` instead of `{ label: "New bot" }` to hide the Direct creation entry while keeping the adapter. Omitting `create` inherits the next lower provider's creation decision.

- `create: { label }` renames the kind's creation entry. `create: false` hides it. Omitting `create` inherits the next lower provider's creation decision, so an adapter-only override does not remove the built-in menu item.
- Disabling, reloading, or unloading the plugin automatically removes its contribution. An open Thread reactively falls back to the next provider, the built-in adapter, or the generic adapter without being reselected.
- Unknown kinds, or kinds whose providers were all removed, use `GENERIC_THREAD_ADAPTER`. Title, timeline/history, Composer send/cancel, target switching, and fork remain available. `participants`, `policies`, `mentions`, `roundtable`, `worktree`, `persona`, `topicDrawer`, and `stopAll` are disabled until a provider returns.
- Safe mode (`?safe=1` or `/__rescue`) ignores plugin kind overrides and uses built-in adapters.

Advanced workbench components can read the injected host's `kindRegistry`, call `adapterFor(kind)`, or observe `creatableKinds`; standalone components fall back to the default registry.

### The 60 named slots

Every name below accepts `ui.slot(name, render)` for additive DOM and `ui.override(name, render)` for takeover. A `†` marks the whole-surface `replace` slots: while overridden, the native implementation is unmounted rather than merely hidden, so the plugin owns layout, focus and cleanup. Disabling or hot-reloading the plugin restores the native implementation immediately. Additive `ui.slot` registrations remain compatible and render alongside an override.

| Area | Slot names |
|---|---|
| Shell and navigation | `topbar.left`, `topbar.center`, `topbar.right`, `sidebar`, `sidebar.top`, `sidebar.sections`, `sidebar.tabs`, `sidebar.bottom`, `sidebar.thread-actions`, `sidebar.group.header`, `sidebar.row.badges`, `sidebar.row.actions`, `home.empty`, `home.cards`, `center.tabs`, `workbench.view`, `drawer.right`, `panel.bottom`, `modal.overlay` |
| Dialogs and tools | `command-palette`†, `inbox`†, `tasks`†, `manage-instance`†, `workspaces.manager`†, `thread-dialog`†, `files.panel`†, `git.panel`†, `terminal.view`†, `desktop.view`† |
| Thread and composer | `thread.header`†, `thread.banner`, `thread.topics`, `thread.worktree`, `thread.usage`, `pane.header.actions`, `pane.banner`, `pane.empty`, `composer`†, `composer.above`, `composer.toolbar`, `composer.actions`, `composer.below` |
| Timeline and trace | `timeline.before`, `timeline.message-actions`, `timeline.after`, `timeline.footer`, `trace.detail`, `trace.subagents` |
| Bot and Group | `bot.empty`†, `bot.starters`, `group.members`†, `group.round-strip`† |
| Editors and toolbars | `files.toolbar`, `git.toolbar`, `editor.toolbar`, `editor.preview`, `terminal.toolbar`, `desktop.toolbar` |
| Instance admin | `admin.agents`, `admin.features` |

Message/event kinds use `ui.messageRenderer(kind, render)` (or a timeline card) rather than a named slot. `timeline.message-actions` is rendered for every event and receives `{ event }`; `sidebar.thread-actions` receives `{ scope, thread }`. Other Thread extension slots receive the active `{ scope, thread }`; `group.members` also receives `members`, and `group.round-strip` receives the current `round` state. `terminal.toolbar` receives `{ scope, status, role, canWrite, viewerCount, sessionId }`, `desktop.toolbar` receives `{ scope, status, fit, smooth, security }`, and the two instance-admin slots receive the instance being managed instead of a Thread. The host merges that context with `ui.getState()`.

#### Whole-surface replace contexts

These contexts intentionally expose data plus a small set of action callbacks, so a replacement can operate the same underlying feature without reaching into component internals.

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

### Failure isolation and recovery

Each plugin activation and each slot render is isolated. A failing renderer is replaced by a compact error card in that region with **Disable plugin** and **Ask Agent to fix** actions; the rest of the workbench stays usable. The repair action opens a Direct Thread with the error stack and asks the Agent to fix and reinstall the plugin.

For a plugin that breaks activation before it can render, open the workbench with `?safe=1` or `/__rescue`. Safe mode skips every plugin frontend script and stylesheet, shows the CLI recovery hint, and leaves the Plugin Center available.

```bash
xacpx plugin disable <id>   # stop the plugin immediately
xacpx plugin remove <id>    # uninstall it when the UI is unusable
```

### Plugin Center and Agent-guided creation

The workbench Plugin Center has four tabs when the host advertises the Web Shell capability:

- **Installed** — enable/disable, reload, configure from the plugin's JSON Schema, inspect `loadError`, see a Web UI badge, and uninstall.
- **Marketplace** — install official packages or any npm package spec through `plugin.market.install { kind: "npm", spec }`.
- **Local private** — install a directory through `plugin.market.install { kind: "local", path }`, or choose **Create a plugin with Agent**.
- **Web Shell** — manage a local Custom Web Root or a Relay account shell, preview it, restore the built-in workbench, or ask the Agent to rebuild it.

The Agent shortcut creates a Direct Thread and sends a guided prompt: call `plugin_sdk_docs`, then `plugin_scaffold`, write the plugin, and call `plugin_install_local` to hot-install it. The Agent should verify the result in the workbench before finishing.

---

## Quick start: minimal runnable channel plugin

```ts
// src/index.ts
import type {
  ChannelStartInput,
  CoordinatorMessageInput,
  MessageChannelRuntime,
  XacpxPlugin,
} from "xacpx/plugin-api";

class HelloChannel implements MessageChannelRuntime {
  readonly id = "hello";

  isLoggedIn(): boolean { return true; }
  async login(): Promise<string> { return "hello credentials configured"; }
  logout(): void {}

  async start(_: ChannelStartInput): Promise<void> {
    // Receiving messages: call input.agent.chat(request)
    // Sending messages: keep a reference to input.agent, driven by your gateway callbacks
  }

  async notifyTaskCompletion(): Promise<void> {}
  async notifyTaskProgress(): Promise<void> {}
  async sendCoordinatorMessage(_: CoordinatorMessageInput): Promise<void> {}
}

const plugin: XacpxPlugin = {
  apiVersion: 1,
  name: "xacpx-channel-hello",
  minXacpxVersion: "0.5.0",
  channels: [
    {
      type: "hello",
      factory: (options) => new HelloChannel(),
    },
  ],
};

export default plugin;
```

Minimal package structure:

```
xacpx-channel-hello/
├── package.json
├── tsconfig.json
└── src/
    └── index.ts
```

In an environment with xacpx installed:

```bash
xacpx plugin add ./path/to/xacpx-channel-hello   # or the npm package name
xacpx plugin doctor
xacpx channel add hello
xacpx restart
```

Once this chain works end to end, start filling in business logic in `MessageChannelRuntime`.

---

## Project structure

Recommended directory and file layout:

```
my-channel/
├── package.json           # name, peerDependencies: { xacpx: ">=0.24.10-beta.18" }
├── tsconfig.json          # extends the xacpx top-level tsconfig (first-party package) or a standalone config
├── README.md
├── src/
│   ├── index.ts           # default export XacpxPlugin
│   ├── channel.ts         # implements MessageChannelRuntime
│   ├── cli-provider.ts    # implements ChannelCliProvider (optional but strongly recommended)
│   ├── config.ts          # parse / validate options
│   └── ...                # gateway, signing, message codec, etc.
└── dist/                  # published artifacts (src is not published)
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

`xacpx` is declared as a peer and `optional`: install a local copy during development, and at runtime xacpx itself provides it. All imports must go through `xacpx/plugin-api`. It is **forbidden** to pull symbols from `xacpx/dist/*` or `src/*` — those are internal implementation, not part of the stable API surface.

---

## 1. Plugin entry: `XacpxPlugin`

```ts
import type { XacpxPlugin } from "xacpx/plugin-api";
import {
  XACPX_PLUGIN_API_VERSION,
  XACPX_PLUGIN_MIN_CORE_VERSION,
} from "xacpx/plugin-api";

const plugin: XacpxPlugin = {
  apiVersion: XACPX_PLUGIN_API_VERSION,            // currently fixed at 1
  minXacpxVersion: XACPX_PLUGIN_MIN_CORE_VERSION,  // e.g. "0.5.0"
  channels: [/* ... */],
};

export default plugin;
```

| Field | Required | Description |
| --- | --- | --- |
| `apiVersion` | Yes | Currently must be the literal `1`. A future breaking change in xacpx will bump the API version. The set of versions the current xacpx accepts can be read from `XACPX_PLUGIN_API_SUPPORTED_VERSIONS`. |
| `name` | No | Explicitly declares the plugin name. If set, it must equal the npm package name used at install time (including scope), otherwise startup validation rejects it. |
| `minXacpxVersion` | Recommended | The **minimum xacpx core version** this plugin works with (e.g. `"0.5.0"`). When the current xacpx is below this version, plugin loading fails with a prompt to `upgrade xacpx`. First-party plugins must declare it; third-party plugins are strongly encouraged to. |
| `compatibleXacpxVersions` | No | Explicit xacpx compatibility range; supports `x.y.z` / `>=x.y.z` / `^x.y.z`. If declared together with `minXacpxVersion`, both must be satisfied. |
| `channels` | No | List of channel definitions. May be empty (reserved for future non-channel extension points). |

`WeacpxPlugin`, `minWeacpxVersion`, and `compatibleWeacpxVersions` remain supported for already-published plugins. New plugins should use the `Xacpx` names.

Constraints:

- Must use a **default export** (`export default plugin`). Named exports do not work.
- The module is imported only once in the daemon process; do not have side effects at the top level (timers, global listeners, etc.).

### Compatibility errors and how to handle them

Compatibility errors that may occur during loading/validation and how to fix them:

| Error keyword | Meaning | What the user should do |
| --- | --- | --- |
| `requires xacpx >=X.Y.Z; ... upgrade xacpx` | The plugin is newer than the current xacpx | Upgrade `xacpx` to ≥ that version, or install an older plugin version compatible with the current xacpx |
| `apiVersion N; supported: ...; install a compatible plugin` | The plugin uses an API version that xacpx does not recognize | Upgrade or downgrade the **plugin** to a version compatible with the local `xacpx` |
| `invalid plugin metadata` | The `minXacpxVersion` / `compatibleXacpxVersions` field is malformed | Contact the plugin author or check the published metadata |

`xacpx plugin doctor` also prints these errors as `ERROR <plugin>: ...`, which can be placed in CI or a release pipeline as a pre-flight check.

---

## 2. Channel registration: `ChannelPluginDefinition`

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
| `type` | Yes | Channel type string, e.g. `"feishu"`, `"yuanbao"`. Globally unique within a process. |
| `factory` | Yes | Factory function, called at daemon startup to instantiate the `MessageChannelRuntime`. |
| `cliProvider` | No | Parsing and prompting logic for `xacpx channel add <type>`. Without it, the user must hand-edit `~/.xacpx/config.json`. Strongly recommended to provide. |
| `retireChannel` | No | CLI lifecycle hook for `xacpx channel disable` / `xacpx channel rm`. Core looks this up by channel type after configured plugins are loaded — it does not import the plugin npm package. Use this for one-shot resource cleanup (for example process-owned terminals). The hook receives `print` and `getDaemonStatus`; a live daemon may require deferring cleanup until restart. |

`type` constraints:

- Non-empty, and must not contain `:` (chatKey uses `:` as a separator).
- Must not duplicate an already-registered type; core registers no channel type by default.
- Must not be inconsistent with `cliProvider.type` (if a cliProvider is declared).

---

## 3. Channel factory: `ChannelFactory`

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

Parameters:

| Parameter | Meaning |
| --- | --- |
| `options` | `channels[].options`, written by user config or `cliProvider.buildDefaultConfig`. **Not type-validated** — the factory must parse it itself. |
| `deps.mediaStore` | Temporary media-persistence tool provided by xacpx. Used when handling image/file attachments. |
| `deps.allowedMediaRoots` | The set of cwds of registered workspaces. Determines which directories are allowed to use local files emitted by the agent as outbound attachments. |

The factory should **only do argument parsing and state initialization** at this step: do not open network connections or read external tokens. Leave all side effects to `start()`. This lets doctor / dry-run import the plugin safely.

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

---

## 4. Channel runtime: `MessageChannelRuntime`

```ts
export interface MessageChannelRuntime {
  id: string;

  isLoggedIn(): boolean;
  login(): Promise<string>;
  logout(): void;

  start(input: ChannelStartInput): Promise<void>;

  stop?(): void | Promise<void>;

  createConsumerLock?(options?: ConsumerLockOptions): ConsumerLock;
  configureOrchestration?(callbacks: OrchestrationDeliveryCallbacks): void;

  notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void>;
  notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void>;
  sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void>;
}
```

### `id: string`

The unique id of the channel instance. xacpx currently requires `id === type`, so it is generally written as `readonly id = "<type>"`. It is used in logs to mark context.

### `isLoggedIn(): boolean`

Synchronous, pure function. Returns whether usable credentials are currently held. The daemon calls it once before startup to decide whether `login()` is needed.

### `login(): Promise<string>`

Non-interactive channels (OAuth, appKey/appSecret) usually return a hint message:

```ts
async login(): Promise<string> {
  if (this.isLoggedIn()) return "credentials configured";
  throw new Error("Provide options.appKey and options.appSecret in channels[].options");
}
```

Only interactive channels (WeChat QR-code login) need to run the QR code flow here and block until login succeeds. If your channel **never needs interactive login**, set `cliProvider.supportsLogin` to `false`.

### `logout(): void`

**Destructive**: remove stored credentials, disconnect persistent connections, and clear in-memory sessions. It is reached only when the user explicitly removes the channel (`xacpx channel rm <type>`) — never as part of a normal daemon shutdown. **Must be reentrant.**

One legacy exception: for channels that do **not** implement `stop()`, the daemon shutdown path falls back to `logout()`. If you rely on that fallback, `logout()` must not delete anything the user would have to re-acquire interactively (re-login, re-scan QR). New plugins should implement `stop()` and keep credential removal exclusively in `logout()`.

### `start(input: ChannelStartInput): Promise<void>`

The entry point where the channel starts receiving messages. See [§5](#5-start-context-channelstartinput) for details.

Requirements:

- Push messages to `input.agent.chat(request)`.
- Listen on `input.abortSignal`, and on abort cleanly stop the gateway, close long-lived connections, and clear queues.
- Before any send operation, reserve quota with `input.quota` (see [§6](#6-outbound-quota-outboundquota)).
- Record key events for any outbound send via `input.logger`, so the user can troubleshoot with `xacpx doctor --verbose` / `app.log`.

`start()` is usually a long-running promise — returning means you have wired up the callbacks, but the message loop can be asynchronous in the background.

### `stop?(): void | Promise<void>`

Optional, **preferred**. Non-destructive shutdown hook: on every daemon shutdown (SIGTERM / Ctrl-C and startup-error cleanup) the registry calls `stop()` when it exists and falls back to `logout()` only when it does not. Release runtime resources here — stop clients, drop `agent` / `quota` / `logger` references, clear queues — but **never touch stored credentials**: a daemon stop or restart must not force the user to log in again. Note that `abortSignal` has usually already fired by the time `stop()` runs, so it is often a small cleanup (or even a no-op).

### `createConsumerLock?(options?): ConsumerLock`

Optional. Implement this method if your channel needs **machine-wide mutual exclusion** (the same WeChat account cannot be connected by two xacpx processes at once). See [§9](#9-consumer-lock-consumerlock).

### `configureOrchestration?(callbacks)`

**Legacy.** The Cordis kernel never calls this method because no orchestration service exists. Published plugins may keep the signature for compilation; new plugins should omit it. See [§8](#8-legacy-orchestration-callbacks).

### `notifyTaskCompletion(task): Promise<void>`

**Legacy.** No kernel path calls it. Scheduled and grouped work runs through Threads, and the workbench reads the timeline directly. New plugins implement it as a no-op.

### `notifyTaskProgress(task, text): Promise<void>`

**Legacy.** Same as above; implement as a no-op.

### `sendCoordinatorMessage(input): Promise<void>`

```ts
export interface CoordinatorMessageInput {
  coordinatorSession: string;
  chatKey: string;
  accountId?: string;
  replyContextToken?: string;
  text: string;
}
```

**Legacy.** There is no coordinator session or orchestration delivery path. Keep the method for interface compatibility only.

---

## 5. Start context: `ChannelStartInput`

```ts
export interface ChannelStartInput {
  agent: ChatAgent;
  abortSignal: AbortSignal;
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  commandHints?: CommandHint[];   // built-in command catalog for input-box hints
  coreVersion?: string;           // xacpx core version string
  locale?: Locale;                // active runtime language ("en" | "zh") — see §5.1
  rpcGateway?: RpcGatewayPort;    // POST /api/rpc and WS /ws/rpc equivalent
  remoteAgentHost?: RemoteAgentHost;
  remoteAgentTransportReady?: (input: { transport: RemoteSessionTransport; instanceId?: string }) => void;
}
```

| Field | Purpose |
| --- | --- |
| `agent` | The command/Thread entry point: `await agent.chat(request)` returns a `ChatResponse` and may also stream through `request.reply`. |
| `abortSignal` | The daemon shutdown signal. Listen for `aborted` and stop all long-lived connections and timers. |
| `quota?` | Optional channel-owned outbound budget; see the next section. |
| `logger` | Structured logger; see [§7](#7-application-logging-applogger). |
| `commandHints?` | Built-in command catalog, for channels that support input-box command hints. |
| `coreVersion?` | xacpx core version string, for channels that need it (e.g. command-sync metadata). |
| `locale?` | Active runtime language (`"en"` \| `"zh"`, type `Locale`), resolved from `config.language`. Use it to localize your channel's output. See [§5.1](#51-internationalization-i18n). |
| `rpcGateway?` | The kernel RPC gateway. Channel Web servers forward `POST /api/rpc` and `WS /ws/rpc` here instead of owning a second API surface. |
| `remoteAgentHost?` | Present when this instance may execute work for a paired machine. |
| `remoteAgentTransportReady?` | Callback for a channel that establishes the connector transport; the kernel binds it to the remote Agent host and instance id. |

A structured channel binds `(channelId, accountId, chatKey)` to a Thread through the kernel `ChannelBridge`. Inbound text goes through the kernel command registry and `turns.send`; outbound text and interactions carry a `threadId`. A channel does not maintain Session aliases or a second conversation store, and it must not invent its own Thread id.

`ChatRequest` / `ChatResponse` are exported from `xacpx/plugin-api`. Deliver the selected Agent's response through the channel's normal reply mechanism. Binding and execution authority are revalidated by the kernel when the Turn is accepted.

> **Important**: Your channel must hold a reference to `agent` / `quota` / `logger` until `stop()` / `logout()` or `abortSignal` fires. They are not passed again after `start()` returns.

### 5.1 Internationalization (i18n)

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

**Do not localize strings you match against.** Tokens you compare against user input or external tool output — e.g. Chinese abort words like `停止` / `取消`, or markers matched against agent output — must be locale-independent constants, **not** gated on `locale`: a Chinese user types `停止` regardless of the UI language.

---

### 5.2 Subagent notices for text channels (`formatSubagentNotice` / `SubagentNoticeTracker`)

When a turn drives a subagent (an `Agent` / `Task` delegation), the transport marks the corresponding tool events with `isSubagent: true` (and, when the provider supplies it, `parentToolCallId`). Rich channels like the Feishu card or the web dashboard fold these into a nested trace. A text-only channel (WeChat, Yuanbao) can't render that, so `xacpx/plugin-api` exports two helpers that degrade the trace to one honest line per delegation:

```ts
import { SubagentNoticeTracker, formatSubagentNotice, type ToolUseEvent } from "xacpx/plugin-api";

// Create ONE tracker per turn (not per event), then feed it every tool event.
const notices = new SubagentNoticeTracker();

const request = {
  // ...
  onToolEvent: (event: ToolUseEvent) => {
    const line = notices.notice(event); // → "↳ [subagent] <task> (running)" or null
    if (line) void sendLine(line);       // your channel's foreground-gated send
  },
};
```

- `SubagentNoticeTracker.notice(event)` returns a line **only** for `isSubagent` events, and **at most once per `toolCallId`** — the first sighting emits, every later frame (including the terminal one) is swallowed, so a `running → success` pair never doubles up. Ordinary tool calls always return `null` to avoid flooding a linear chat.
- `formatSubagentNotice(event)` is the stateless formatter behind it (prefers `event.summary`, falls back to `toolName`, truncates long titles). Use it directly only if you need custom dedup.
- The helpers never invent child activity they can't prove — they surface the delegation itself, nothing more.

---

## 6. Outbound quota: `OutboundQuota`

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

Origin: an abstraction of the WeChat Official Account 24-hour active-message limit. Other channels (Feishu, yuanbao) have unlimited quota, but xacpx uses the same facade for all channels to make orchestration scheduling easier.

The two most commonly used:

- **`onInbound(chatKey)`**: called when a user sends a message in. Resets the 24h window for that chatKey.
- **`reserveFinal(chatKey)`**: called before sending a "final reply"; returns `true` to send. Returning `false` means the quota is exhausted, so you should enqueue and wait for the next inbound to trigger sending.

Non-WeChat channels can usually just:

```ts
async sendFinalText(chatKey: string, text: string) {
  if (!this.quota?.reserveFinal(chatKey)) {
    this.quota?.enqueuePendingFinal(chatKey, [{ text }]);
    return;
  }
  await this.gateway.sendText(chatKey, text);
}
```

See the comments in `packages/channel-weixin/src/weixin/messaging/quota-manager.ts` for detailed semantics.

---

## 7. Application logging: `AppLogger`

`AppLogger.info / .warn / .error` are all asynchronous, with a signature like:

```ts
await logger.info(eventCode: string, message: string, fields?: Record<string, unknown>): Promise<void>
```

Conventions:

- Use a `<channel>.<area>.<verb>` style for `eventCode`, e.g. `"feishu.inbound.message"`, `"yuanbao.gateway.connected"`. This makes aggregate queries easier.
- Do not stuff secrets/PII into `fields`. `appSecret` and user tokens must be explicitly filtered out.
- The daemon already stamps the timestamp and pid for you; do not duplicate them.

Logs ultimately land in `~/.xacpx/runtime/app.log` and are captured by `xacpx doctor --verbose`.

---

## 8. Legacy orchestration callbacks

```ts
export interface OrchestrationDeliveryCallbacks {
  markTaskNoticeDelivered: (taskId: string, accountId: string) => Promise<void>;
  markTaskNoticeFailed: (taskId: string, errorMessage: string) => Promise<void>;
}
```

These types and the `configureOrchestration` / `notifyTaskCompletion` / `sendCoordinatorMessage` methods remain in the channel interface so already-published plugins keep loading and compiling. The Cordis kernel does **not** construct an orchestration service or call these methods; scheduled and grouped work runs through Threads and the scheduler.

New channel plugins should implement `notifyTaskCompletion` and `notifyTaskProgress` as no-ops and omit `configureOrchestration`. Do not build new behavior on this seam.

---

## 9. Consumer lock: `ConsumerLock`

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

When you need to implement it: your channel **connects to a long-lived session gateway with single-point credentials**, and multiple xacpx processes connecting at once would get kicked offline by the peer (typical: the WeChat web protocol).

When you do not need it: pure HTTP webhooks, or applications with independent bot ids (Feishu custom apps, yuanbao multi-bot).

Implementation notes:

- Use core's `acquireFileLock(path)` from `xacpx/plugin-api` for new lifetime locks. It returns `{ release(): Promise<void> }`; release is idempotent. POSIX uses a stable-file `flock` (the existing Node helper when the owner is Bun), and Windows uses a canonical-path named-pipe guard plus a persistent file. `FileLockBusyError` means a live owner holds it; permission, native-module, and helper failures propagate and must fail startup. Never unlink/rename that file or infer ownership from mtime/PID. A legacy directory at the chosen file path must be cleared only after stopping its old writers.
- On `acquire` failure, throw an error with metadata (refer to `ActiveWeixinConsumerLockError`), so the daemon can tell the user in the log that "another process holds the lock, pid=xxx".
- `release` must be idempotent.
- Core acquires the channel-independent runtime lock first, then **one fence per
  lock-capable channel** (all of them, not just the first), strictly sequentially in
  deterministic channel-id order, rolling back in reverse order on partial conflict.
  Diagnostic events are prefixed with each channel's own id.
- `options.lockFilePath` is **config-scoped**: a path inside the active config root's
  runtime dir, named `<channelId>-consumer.lock.json`. Two runs with different config
  roots get different paths, so never anchor a credential-global or token-global
  namespace on it. If your mutual exclusion must hold machine-wide (Discord: one
  Gateway session per bot token), derive your own path under the user-global core home
  and ignore the injected path.
- Unreadable or corrupt lock metadata must fail closed: re-read a bounded number of
  times, then refuse to start. Never `rm()` a lock file you cannot read — that would
  delete another live process's fence.

Reference implementations: `packages/channel-weixin/src/weixin/monitor/consumer-lock.ts` (config-scoped) and
`createConsumerLock()` in `packages/channel-discord/src/channel.ts` (user-global, per bot token).

`acquireFileLock` is an additive plugin API export shared by the runtime consumer
lock and terminal registry. Ship consumers together with a core release using
`scripts/release.mjs`; it updates first-party peer/min-core floors. A previously
published core does not gain the export from a plugin-only update. Runtime
ownership keeps its existing `runtime-owner` Windows key and metadata format.
Under Bun, Windows pipe ownership uses the same lifetime-bound Node helper as
POSIX flock. This keeps Node/libuv's contention errors and crash-release semantics
instead of depending on Bun's occupied-pipe `ERR_INVALID_ARG_TYPE` behavior. The
helper does not load `fs-ext` on Windows, and loss of the helper ends its parent
before shared state can be mutated without ownership.

---

## 10. CLI provider: `ChannelCliProvider`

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

All behavior of `xacpx channel add <type>` is determined by the cliProvider. The contract for each method:

### `type / displayName`

- `type` must equal `ChannelPluginDefinition.type`.
- `displayName` is used for interactive prompts, e.g. `"Feishu"`.

### `supportsLogin: boolean`

- `true`: requires interactive credential acquisition through `xacpx channel login <type>` (currently WeChat only).
- `false`: all credentials are configured via `channels[].options`.

### `parseAddArgs(args): ChannelCliParseResult`

Parses the `--app-id x --app-secret y` part of `xacpx channel add feishu --app-id x --app-secret y` into a `ChannelCliInput` (key/value dictionary). Returns:

```ts
| { ok: true; input: ChannelCliInput }
| { ok: false; message: string }   // printed directly to stderr
```

Requirements:

- Return `{ok: false}` immediately for an unrecognized flag.
- For boolean flags, use `parseBooleanFlag(value, flagName)` (refer to how yuanbao-provider does it).
- Do not throw here — errors must be reported via `ok:false`.

### `buildDefaultConfig(input): ChannelRuntimeConfig`

Converts `ChannelCliInput` (with interactively completed fields) into the `ChannelRuntimeConfig` written to `~/.xacpx/config.json`:

```ts
{
  id: "feishu",
  type: "feishu",
  enabled: true,
  options: { appId: "...", appSecret: "...", domain: "feishu", requireMention: true }
}
```

Note: `id` must equal `type` (multi-instance is not currently supported).

### `validateConfig(config): ChannelCliValidationIssue[]`

Does not throw; returns an array of issues. Two kinds:

```ts
| { kind: "missing-required-field"; flag: string; message: string }
| { kind: "invalid-config"; message: string }
```

`missing-required-field.flag` is which CLI flag is missing (e.g. `"--app-id"`); the CLI uses it to tell the user what to fill in.

### `renderSummary(config): string[]`

Returns multi-line strings for display, for example:

```
type: feishu
appId: cli_xxx
appSecret: ***            ← must be masked
domain: feishu
requireMention: true
```

`xacpx channel show <type>` calls it. **Secret fields must be shown as `***` or with the suffix omitted** — do not output them verbatim.

### `promptForMissingFields(input, io): Promise<ChannelCliInput>`

Only called when `io.isInteractive()` is true. Use `io.promptText` / `io.promptSecret` to complete missing fields. `promptSecret` does not echo and is used for secrets.

---

## 11. CLI provider helper types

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

The two common parsing helpers `parseBooleanFlag(value, flagName)` and `takeFlagValue(args, index, flagName)` are not yet exported in runtime form from `xacpx/plugin-api`. The first-party packages `@ganglion/xacpx-channel-yuanbao` / `@ganglion/xacpx-channel-feishu` each copy a private implementation — refer to the top 10 lines of `packages/channel-yuanbao/src/yuanbao-provider.ts` and copy them directly.

---

## 12. Config shape: `ChannelRuntimeConfig`

```ts
export interface ChannelRuntimeConfig {
  id: string;
  type: string;
  enabled: boolean;
  options?: Record<string, unknown>;
}
```

Constraints:

- `id === type` (multi-instance is only supported in the future).
- A channel with `enabled: false` is not instantiated by the daemon, but still appears in `xacpx channel list`.
- `options` is an arbitrary JSON object, parsed by your `factory`. It is recommended to write a dedicated `parseMyConfig(options): MyConfig` function in the channel package that first throws with readable errors, so the constructor can trust the result.

Top-level structure of `~/.xacpx/config.json`:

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

---

## 13. ChatKey and channelId conventions

`chatKey` is the session identifier in xacpx routing, globally unique across channels. Convention:

```
<channelId>:<channel-internal-id>
```

Examples:

- WeChat: `weixin:<accountId>:<userId>` (group conversations use `weixin:<accountId>:group:<groupId>`)
- Feishu: `feishu:<accountId>:<chatId>` (thread conversations append `:thread:<threadId>`)
- Yuanbao: `yuanbao:<accountId>:<chatType>:<target>`

Your channel **must**:

1. Construct a chatKey of the form `<type>:<...>` for inbound messages and pass it inside `agent.chat(request)`.
2. For outbound messages, parse the chatKey back into the internal id, taking care to strip the `<type>:` prefix.
3. In callbacks like `notifyTaskCompletion`, check whether `task.chatKey` starts with `<type>:`, and if not, return immediately.

`channelId` must not contain `:`. `registerChannelFactory` enforces this check, and a failure is reported at daemon startup.

### Thread-binding chat keys

A structured channel binding stores `(channelId, accountId, chatKey)` → `threadId` in `channel_threads`. The complete chatKey must be at most 2048 characters, and the suffix after the first `:` must be nonempty and contain no whitespace. The prefix is the canonical trimmed registered channel type; case and underscores are supported, but product namespaces (`bot`, `control`, `relay`, `group-execution`) are reserved and cannot be used as a channel type.

A binding is scoped by account: the kernel resolves the Thread from the authenticated tuple, not from a client-supplied id. See [Thread runtime](./conversation-runtime.md#7-external-channel-bindings).

---

## 14. Validation rules

After importing a plugin, the daemon performs the following checks (`src/plugins/validate-plugin.ts`). Any failure rejects registration and prints an actionable error:

| Check | Failure action |
| --- | --- |
| `apiVersion === 1` | Reports `unsupported plugin apiVersion` |
| `name` (if present) must equal the npm package name | Reports `plugin name does not match package name` |
| Each channel's `type` is non-empty and does not contain `:` | Reports `channel type must be non-empty / must not contain ":"` |
| No duplicate `type` within a single plugin | Reports `plugin registers duplicate channel type` |
| No `type` registered by multiple plugins in the same process | Reports `channel type ... is already provided by ...` |
| Registering the same channel type twice is not allowed | Reports `channel type is already registered: <type>` |

The CLI does not automatically disable a faulty plugin — the user must manually `xacpx plugin disable <name>`, or fix it and run `xacpx plugin doctor`.

---

## 15. plugin doctor diagnostics

The output of `xacpx plugin doctor` is produced by `src/plugins/plugin-doctor.ts`. Common issues and their meaning:

| `level` | `message` pattern | Meaning / what the user should do |
| --- | --- | --- |
| `error` | `package not installed in plugin home; run xacpx plugin add <name>` | The config declares a plugin, but it is not installed in `~/.xacpx/plugins/node_modules`. Reinstall. |
| `error` | `failed to import plugin: ...` | The npm package installs but errors on import. Look at the stack trace in the error — usually a dependency version conflict or a missing `dist`. |
| `error` | `unsupported plugin apiVersion`, etc. | Validation failed. See §14. |
| `error` | `channel type X is already provided by ...` | Two plugins declare the same type. Uninstall one of them. |
| `error` | `channel X is configured but no enabled plugin provides it` | `channels[]` has X but no corresponding plugin is enabled. `xacpx plugin add` or `xacpx plugin enable`. |
| `warn` | `plugin is installed and valid but disabled; run xacpx plugin enable` | Installed but `enabled: false`. |
| `error` | `channel X is configured but provider plugin is disabled` | The channel is configured but its provider plugin is disabled — daemon startup will fail. `plugin enable` or `channel disable`. |
| `ok` | `plugin is installed and valid; channels: ...` | Healthy. |

When writing a plugin, you can work backward from this table: ensure your plugin reliably reaches `ok`, then proceed to `xacpx restart`.

---

## 16. End-to-end lifecycle

### 16.1 The user's CLI path

| Stage | Command | Side effects |
| --- | --- | --- |
| Install | `xacpx plugin add <pkg> [--version <v>]` | `bun add` / `npm install` into `~/.xacpx/plugins`, import + validate, write `plugins[]` |
| Upgrade | `xacpx plugin update <pkg> [--version <v>]` `xacpx plugin update --all` | Reinstall the same-named package, then import + validate; with `--version` it also writes back `plugins[].version` |
| Validate | `xacpx plugin doctor [<pkg>]` | Modifies no state, only reports the health of each plugin / each channel |
| Disable | `xacpx plugin disable <pkg>` | Only sets `plugins[].enabled = false`, does not uninstall the package |
| Re-enable | `xacpx plugin enable <pkg>` | `enabled = true` |
| Uninstall | `xacpx plugin remove <pkg>` (`rm` alias) | Uninstalls the npm package + removes it from `plugins[]` (does **not** automatically `channel rm`) |
| Channel | `xacpx channel add/rm/enable/disable/show/list <type>` | Edits `channels[]`; goes through the plugin-provided `cliProvider` (if any) |
| Apply | `xacpx restart` | The daemon re-imports all enabled plugins |

Every plugin command accepts `--restart` / `--no-restart`, and by default asks in an interactive terminal. See [docs/channel-management.md#plugin-management](./channel-management.md#plugin-management).

### 16.2 daemon startup order

```
1. main() starts
2. Read ~/.xacpx/config.json
3. plugin-loader iterates plugins[].enabled === true:
   3.1 import("<plugin-home>/node_modules/<name>")
   3.2 validateWeacpxPlugin
   3.3 registerChannelPlugin — inject factory + cliProvider + optional retireChannel
4. createMessageChannels iterates channels[].enabled === true:
   4.1 channelFactories.get(type)
   4.2 factory(options, deps) → MessageChannelRuntime
5. runConsole(...) → buildApp:
   5.1 open ~/.xacpx/xacpx.sqlite and install Thread tables
   5.2 bootXacpxKernel({ instanceId, stateDir, config, channels }) → threads, rpc,
       runtimeEngine, commands, mcp, scheduler, files
   5.3 acquire the required core runtime ownership lock
   5.4 acquire one consumer-lock fence for every lock-capable channel in
       deterministic channel-id order; roll back in reverse order on conflict
   5.5 publish daemon identity, then reconcile orphan records
6. Kernel ready, then channel.start({ agent, abortSignal, quota, logger, rpcGateway })
   and the scheduler tick starts
7. Inbound: channel → ChannelBridge → threads.create/accept/route → TurnScheduler
8. Outbound: kernel turn events → channel renderer; RPC replies over /api/rpc and /ws/rpc
9. SIGTERM / SIGINT: abortSignal aborted → kernel.stop() disposes blocks and
   RuntimeSession children → channel.stopAll() (fallback: logout()) → release every
   channel fence in reverse order, then the core lock → daemon exit
```

Normal exit goes through `abortSignal` plus the non-destructive `stop()`; the destructive `logout()` is triggered only by an explicit credential-removal command such as `xacpx channel rm <type>` — except as the shutdown fallback for legacy channels that do not implement `stop()`.

### 16.3 Module cache semantics (developer must-read)

- At step 3 of §16.2, the daemon `import()`s each plugin once, and **the module object is cached for the daemon process's lifetime**. `xacpx plugin update` only changes the disk; it does **not** make the running daemon see the new code.
- Therefore you must `xacpx restart` after an update. The CLI asks by default; for scripts, explicitly pass `--restart`.
- Conversely, the `xacpx plugin add/update/remove` CLI commands run in their **own** short-lived Node process, and the `import()` during validation uses the new disk version. So during the "installed but not restarted" window: passing CLI validation ≠ the daemon having loaded the new version. This is the root cause of `xacpx plugin doctor` consistently reporting "installed" while the daemon's behavior does not change.

### 16.4 Failure rollback

| Failure point | Symptom | Action |
| --- | --- | --- |
| import fails during `plugin add` | The CLI errors immediately and **does not write config** | Fix the package, or retry with a different `--version` |
| validate fails during `plugin add` (apiVersion mismatch, name not matching the package name, duplicate type within a single plugin, missing factory, etc.) | The CLI errors immediately and **does not write config** | Read the error, fix the package metadata |
| cross-plugin type conflict during `plugin add` | Not detected at the add stage, only discovered during `plugin doctor` or daemon startup | Run `xacpx plugin doctor` to recheck after installing |
| import / validate fails during `plugin update` | The CLI errors; if `plugins[].version` previously had a value, it automatically `npm install`s back to that version; otherwise it prompts the user to reinstall manually | Read the error, and if needed manually `xacpx plugin add <pkg>` to return to latest |
| plugin import fails at daemon startup | The daemon process exits, and the error goes into `~/.xacpx/runtime/app.log` | Run `xacpx plugin doctor` to see the ERROR line; a common workaround is `plugin disable <name>` to bypass it temporarily |
| cliProvider validate fails during `channel add` | The CLI reports which field is missing | Fill it in per the prompt |

---

## 17. Publishing contract

First-party package path: `packages/channel-<type>/`, published as `@ganglion/xacpx-channel-<type>`. Third parties may name it anything, but if `WeacpxPlugin.name` is set, it **must** equal the npm package name.

### 17.1 Official vs third-party plugin discovery

`xacpx plugin known` only lists the **official** channel plugins published alongside the current xacpx version (`src/plugins/known-plugins.ts`):

```text
Official plugins:
- feishu  @ganglion/xacpx-channel-feishu   Feishu channel
- yuanbao @ganglion/xacpx-channel-yuanbao  Tencent Yuanbao channel
- discord @ganglion/xacpx-channel-discord  Discord channel
- relay   @ganglion/xacpx-channel-relay    Relay connector

Install:
  xacpx plugin add <package>
```

Discovery of third-party plugins goes through npm itself (`npm search` / GitHub / README) and does **not** appear in `plugin known`. `xacpx` does not run a marketplace, an npm index, or auto-install; the user only needs:

```bash
xacpx plugin add <your-npm-package-name>
```

If you write a third-party channel plugin, it is recommended to put this `plugin add` command directly in your repository README rather than rely on xacpx for discovery.

Pre-publish checklist:

- `dist/` contains both `.js` and `.d.ts`.
- `package.json`'s `peerDependencies.xacpx` uses `>=x.y` rather than `^x.y`, to avoid locking to a minor version.
- `peerDependenciesMeta.xacpx.optional = true`, otherwise npm may require installing a copy of xacpx in `~/.xacpx/plugins` at install time, wasting space.
- The published artifact imports **only** `xacpx/plugin-api`. You can verify with `bunx publint`.
- All ESM, `"type": "module"`.

For publish commands, preflight, dry-run, and version-number selection (patch / minor / major), see the [Releases section in docs/developments.md](./developments.md#releases).

---

## 18. Testing recommendations

At a minimum you should have:

1. **Unit layer** (no xacpx dependency): parse / validate config functions, message codec, signing algorithm, chatKey construction and parsing.
2. **CLI provider unit tests**: feed various argument combinations to `parseAddArgs` and assert the `ChannelCliInput`; feed deliberately field-missing configs to `validateConfig` and assert the issues.
3. **Channel contract tests**: instantiate `MyChannel(options)`, inject a fake `ChannelStartInput` (write your own `OutboundQuota` / `AppLogger` mock), and assert that one inbound message reaches the fake `agent.chat`.
4. **Integration layer** (optional): run `runCli(["channel", "add", "<type>", ...])` in a test and assert that `~/.xacpx/config.json` is written correctly.

Refer to `packages/channel-yuanbao/src/access/__tests__` (if present) and `tests/unit/channels/*`.

---

## 19. Reference implementations

| Package | Path | What to look at |
| --- | --- | --- |
| `@ganglion/xacpx-channel-feishu` | `packages/channel-feishu/` | Standard OAuth2 / custom app, HTTP webhook, @ mention, group vs direct routing |
| `@ganglion/xacpx-channel-yuanbao` | `packages/channel-yuanbao/` | Long-lived WebSocket, custom signing, message deduplication, heartbeat notification |
| `@ganglion/xacpx-channel-weixin` | `packages/channel-weixin/` | QR pairing, `supportsLogin: true`, `ConsumerLock`, media pipeline and quota management |

Each first-party package has `src/index.ts` (plugin entry) + `src/channel.ts` (runtime) + `src/<type>-provider.ts` (CLI provider); reading them side by side is the fastest way.

---

## Further reading

- User-facing channel management: [docs/channel-management.md](./channel-management.md)
- All config file fields: [docs/config-reference.md](./config-reference.md)
- Release / versioning process: [docs/developments.md → Releases](./developments.md#releases)
- Code wiki / module map: [docs/code-wiki.md](./code-wiki.md)
