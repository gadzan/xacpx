# RPC Surface (`src/kernel` + `packages/relay-protocol`)

This document is the module note for the public control surface. The contract lives in [`packages/relay-protocol/src/rpc/`](../packages/relay-protocol/src/rpc/); the implementations live in `src/threads/plugin/rpc-handlers.ts`, `src/kernel/plugins/*`, and `src/kernel/ports/*`.

There is no separate `ControlService` process facade anymore. The Cordis kernel registers each RPC against its owning service, and `ctx.rpc.dispatch()` is the only entry point.

## 1. Envelope

Every call uses one request and one response:

```jsonc
// request
{ "name": "threads.get", "input": { "instanceId": "local", "threadId": "th_..." } }

// success
{ "ok": true, "data": { "thread": { /* ... */ } } }

// failure
{ "ok": false, "error": "expected revision 7, found 8", "code": "revision-conflict" }
```

- `name` is a member of `CORE_RPC_NAMES` or a plugin RPC `plugin.<id>.<method>`.
- `input` is validated by the RPC's schema before the handler sees it.
- Realtime events are separate frames; they are not RPC responses.
- The retired 158-message control protocol and its `{ result }` envelope are not accepted.

## 2. Common fields

| Field | Meaning |
|---|---|
| `instanceId` | The logical instance whose Thread/workspace state is being addressed. Usually `"local"`, or the paired instance id for remote work |
| `executionInstanceId` | Where execution should run. Required in `switchTarget` semantics; only meaningful on RPCs that document it |
| `threadId` | The Thread scope |
| `requestId` | Idempotency key. The same key replays the recorded result instead of creating a second Turn |
| `expectedRevision` | Optimistic concurrency guard. A mismatch fails with `revision-conflict` |
| `cursor` / `beforeSeq` / `afterSeq` | Pagination or timeline position |

Paged results use `{ items, nextCursor? }`; timeline results use `{ events, nextSeq?, hasMore, clearEpoch, revision }`.

## 3. The 59 core RPCs

### 3.1 Threads (10)

| RPC | Input (essentials) | Output / behavior |
|---|---|---|
| `threads.list` | `kind?`, `cursor?`, `limit?` | Paged Threads |
| `threads.get` | `threadId` | `{ thread }` |
| `threads.create` | `kind`, `agent?`, `botId?`, `groupId?`, `workspace?`, `title?`, `parentThreadId?`, `executionInstanceId?` | Creates the Thread row; adds a lead member when `agent` or `botId` is supplied |
| `threads.update` | `title?` or `settings?`, `expectedRevision?` | Title/settings; `settings.clear` bumps `clearEpoch` |
| `threads.archive` | `archived`, `expectedRevision?` | Archive/unarchive |
| `threads.delete` | `mode: "detach" \| "delete"`, `expectedRevision?` | Detach from the current chat or permanently delete |
| `threads.fork` | `atMessageId?` or `atRunId?`, `targetAgent?`, `targetKind?` (`session`), `executionInstanceId?`, `handoffMode?` (`none` \| `summary` \| `full`), `title?`, `detachParent?` | Copies events and source `switchTarget` into a new Thread and records `policy.forkedFrom`; `targetKind: "session"` forces a standalone session and copies only the source lead (never a group roster). `targetAgent` creates/selects that agent's profile as fork lead and, when it differs from the source switch-target agent, keeps only `{ agent }` without the old `model`/`effort`; same-agent or omitted `targetAgent` preserves the source agent/model/effort. `executionInstanceId` sets where it runs (clearing a stale driver), `title` is a non-blank 1–500 char custom title, and `detachParent` drops an inherited parent edge for non-topic targets. `handoffMode` injects no context, the last three role-labelled entries, or every entry through the boundary into the first Turn; over 32 KB keeps the newest whole entries with a head truncation note. A `handoff` lifecycle event records the fork, and until a turn completes it stays unconsumed so failed/cancelled first turns retry with full history. |
| `threads.switch.set` | `target: { agent, model?, effort?, executionInstanceId? }`, `expectedRevision?` | Hot-switch target for the next Turn |
| `threads.switch.cancel` | `revision` | Clears the pending switch target |
| `threads.timeline.get` | `beforeSeq?` or `afterSeq?`, `limit?` | Bounded event slice plus `clearEpoch` and current revision |

`switchTarget` rules: a model or effort change keeps the current execution machine; an explicit switch back to the owner sends `executionInstanceId = ownerInstanceId`; New Session / New Bot on this machine may omit it.

### 3.2 Turns (13)

| RPC | Input | Output |
|---|---|---|
| `turns.send` | `instanceId`, `threadId`, `text`, `requestId`, `attachments?`, `mentions?`, `target?` | Accepts a Turn, creates the user event, returns `{ turn, event }` |
| `turns.cancel` | `instanceId`, `threadId`, `runId?`, `requestId?` | Cancels the active Turn; running queue work is not cancelled here |
| `turns.compact` | `instanceId`, `threadId` | Compacts the thread context; returns `{ compacted: true, usage? }` |
| `turns.compact.status` | `instanceId`, `threadId` | Reports whether compaction is available and the reason when unavailable |
| `turns.queue.list` | `instanceId`, `threadId` | WorkItems that have not started, plus `paused` when set |
| `turns.queue.pause` | `instanceId`, `threadId`, `paused` | Pauses or resumes the queue; returns `{ paused, items }` |
| `turns.queue.cancel` | `instanceId`, `threadId`, `queueItemId` | Cancels a queued item; a running item fails with `conflict` |
| `turns.queue.move` | `instanceId`, `threadId`, `queueItemId`, `targetIndex` | Reorders a queued item; returns the updated `{ items }` |
| `turns.queue.merge` | `instanceId`, `threadId`, `queueItemIds` (2–20) | Merges queued items into one kept item; returns `{ keptQueueItemId, keptTurnId, text, revision, items }` |
| `turns.queue.edit` | `instanceId`, `threadId`, `queueItemId`, `text`, `requestId?` | Rewrites a queued item's text; idempotent per `requestId`, returns `{ ok: true, turnId, queueItemId, text, revision, event? }` |
| `turns.runs.list` | `instanceId`, `threadId`, `cursor?`, `limit?` | Paged Turn/run history |
| `turns.runs.get` | `instanceId`, `threadId`, `runId` | `{ turn, workItems, attempts }` |
| `turns.trace.get` | `instanceId`, `threadId`, `runId`, `memberTurnId?`, `attempt?`, `cursor?`, `limit?` | Trace events plus `recordingState` and an optional completeness reason |

`turns.send` is the only way a message becomes work. It routes through `thread/turn.before`, creates WorkItems, and lets `TurnScheduler` claim a lease.

### 3.3 Interactions (2)

| RPC | Input | Output |
|---|---|---|
| `interactions.list` | `instanceId?`, `limit?` | Open permission/elicitation interactions |
| `interactions.respond` | `interactionId`, `answer`, `requestId?` | Settles the interaction exactly once |

Permission answers use the canonical ACP outcomes: `allow_once`, `allow_always`, `reject_once`, `reject_always`, `cancel`. A closed interaction returns `interaction-closed`.

### 3.4 Runtime and remote (5)

| RPC | Input | Output |
|---|---|---|
| `runtime.models.get` | `instanceId`, `agent`, `workspace`, `executionInstanceId?`, `botId?` | Verified model list |
| `runtime.capabilities.get` | same | Models, effort maps, command catalogs |
| `runtime.health.get` | `instanceId` | Runtime online/health status |
| `remote.instances.list` | `includeOffline?` | Paired instances and presence |
| `remote.agents.list` | `executionInstanceId` | Agents that instance may run |

### 3.5 Workspaces and participants (5)

| RPC | Input | Output |
|---|---|---|
| `workspaces.list` | `instanceId`, `executionInstanceId?` | Registered workspaces |
| `workspaces.mutate` | `action: create \| remove \| rename` | Mutated workspace |
| `participants.list` | `threadId` | Members |
| `participants.mutate` | `action: add` (`botId`, `role?`) or `action: update` (`participantId`, `role?`, `enabled?`) | Mutated member |
| `participants.remove` | `participantId` | `{ ok: true }` |

### 3.6 Policies (2)

| RPC | Input | Output |
|---|---|---|
| `policies.get` | `threadId` | `{ policy }` |
| `policies.update` | `routing?`, `collaboration?`, `memory?`, `isolation?`, `expectedRevision?` | `{ policy, revision }` |

Enums: `routing` is `lead | automatic | manual`; `collaboration` is `none | roundtable | dispatch`; `memory` is `on | off`; `isolation` is `shared | dedicated | worktree`.

### 3.7 Files (3)

| RPC | Input | Output |
|---|---|---|
| `files.read` | `path`, `executionInstanceId?` | Content and optional revision |
| `files.write` | `path`, `content`, `expectedRevision?` | New revision |
| `files.diff` | `workspace` | Structured diff |

### 3.8 Terminal and desktop (6)

| RPC | Input | Output |
|---|---|---|
| `terminal.open` | `threadId?`, `cols?`, `rows?` | `{ terminalId, generation, cols, rows }` |
| `terminal.input` | `terminalId`, `dataBase64` | `{ ok: true }` |
| `terminal.resize` | `terminalId`, `cols`, `rows` | `{ ok: true }` |
| `terminal.close` | `terminalId` | `{ ok: true }` |
| `desktop.open` | `instanceId` | `{ streamId, wsPath, expiresAt, security }` |
| `desktop.close` | `streamId` | `{ ok: true }` |

Terminal output and desktop frames arrive on realtime streams, not as RPC responses.

### 3.9 Team (9)

| RPC | Input | Output |
|---|---|---|
| `team.members.list` | `instanceId`, `leadThreadId` | `{ members, dispatches }` for one local Lead thread |
| `team.members.create` | `instanceId`, `leadThreadId`, `label?`, `agent?`, `model?`, `effort?`, `roleTemplateId?`, `roleName?`, `rolePrompt?`, `readOnly?`, `requestId?`, `memberInstanceId?`, `workspaceId?` | Creates a visible worker session thread in the Lead workspace, stores an immutable role snapshot, and adds it; the same `(leadThreadId, requestId)` replays `{ member, thread }` without creating another thread. With `memberInstanceId` targeting another paired instance, creation happens there (`workspaceId` is remote-only; local creation rejects it) and the member row records the target instance |
| `team.members.attach` | `instanceId`, `leadThreadId`, `memberThreadId`, `label?`, `roleTemplateId?`, `roleName?`, `rolePrompt?`, `readOnly?`, `memberInstanceId?` | Attaches an existing local session/direct conversation with an optional role snapshot; refuses a thread bound to another Lead. With `memberInstanceId` the target instance validates and links its own thread |
| `team.members.detach` | `instanceId`, `leadThreadId`, `memberThreadId`, `stopActiveTurn?` | Removes membership only; conversation and history stay |
| `team.members.dispatch` | `instanceId`, `leadThreadId`, `memberThreadIds`, `text`, `requestId` | Creates or replays directed dispatch receipts; idempotent per `(instanceId, requestId)`, writes one annotated Lead `message` event per new request |
| `team.dispatches.list` | `instanceId`, `leadThreadId`, `limit?` | Recent dispatch receipts for the Lead thread |
| `team.templates.list` | `instanceId` | `{ roles, presets }`: five built-in roles plus up to 200 custom roles, and up to 200 saved presets |
| `team.templates.mutate` | `instanceId` plus role (`id?`, `name`, `description?`, `prompt`, `readOnly`, `defaultAgent?`, `defaultModel?`, `defaultEffort?`) or preset (`id?`, `name`, `description?`, `slots` 1–20) | Creates or updates one custom role template or preset; preset slots are resolved and snapshotted on the server |
| `team.templates.remove` | `instanceId`, `kind: role \| preset`, `id` | `{ removed }`; built-in roles are immutable, and deletion leaves existing member snapshots and saved presets intact |

Team state belongs to the core `team` Cordis service (`src/kernel/team/team-service.ts`); there is no team plugin or hidden internal execution thread. Worker members are real visible `session` threads; attached partners are existing local `session` or `direct` conversations. `instanceId` stays the Lead/team owner; `memberInstanceId` (for members and dispatches) is the instance where the member thread and turn live, and local members equal `instanceId`. For another paired instance, the Lead calls that instance's narrow Relay link (`team.remote.v1`): remote creation/attach write a local `team_members` row plus the target's `team_remote_links` row with the role snapshot, remote dispatch receipts stay on the Lead while the target executes and reports terminal status through a durable `team_remote_outbox` (reconcile/ack and monotonic `revision`), and deleting a Lead queues durable `team_remote_cleanup` detach work. Remote targets require `config.teamRemote.enabled`; unavailable/disabled targets fail closed and never fall back to local creation or execution. Dispatch receipts update in place and are emitted on the Lead thread as `thread.event` lifecycle events whose `payload.action` is `team.dispatch.updated`. The five built-in roles (`developer`, `reviewer`, `tester`, `designer`, `researcher`; reviewer and researcher are read-only) and custom role templates are code/SQLite data in `team_role_templates` and `team_presets`; member rows keep a snapshot (`role_template_id`, `role_name`, `role_prompt`, `role_read_only`). `thread/turn.before` injects the member role prompt as a bounded `[TEAM ROLE — name]` block without modifying the visible message event; `/clear` and restart naturally re-inject, and detach stops it. Read-only roles replace the effective permission override with `approve-reads` plus `{ autoApprove: ["read", "search"], defaultAction: "deny" }` for local and remote authorization paths, while never widening `deny-all`.

### 3.10 Plugins and settings (4)

| RPC | Input | Output |
|---|---|---|
| `plugins.list` | `{}` | Registered plugin manifests and their RPCs |
| `plugins.set` | `pluginId`, `enabled`, `config?` | Updated manifest |
| `settings.get` | `scope: user \| instance`, `key?`, `instanceId?` | `{ value }` |
| `settings.update` | `scope`, `key`, `value`, `instanceId?`, `expectedRevision?` | `{ revision }` |

### 3.11 Channel status (plugin RPC, not a core RPC)

`plugin.channel_status.list` is an extensible plugin-namespace read: declared in `packages/relay-protocol/src/rpc/channels.ts`, implemented in `src/kernel/plugins/channel-status-plugin.ts`, and mounted only when the daemon host supplies a snapshot provider (`BootXacpxKernelOptions.channelStatus`). It is deliberately outside the 59 `CORE_RPCS` and outside the official-plugin RPC snapshot.

- Input: `{ instanceId? }`. When present it must name the serving instance (`instance-mismatch` otherwise); under Hub routing the connection already selects the target instance under account ownership, and unknown/unauthorized targets are never probed.
- Output: `{ generatedAt, channels, channelErrors }` — one row per (channel type, account):

| Field | Meaning |
|---|---|
| `installed` | `installed` / `not_installed` / `load_failed`. Installation is proven by the package directory in the plugin home (never by a `config.plugins` declaration, and never by importing the plugin); a recorded load failure outranks directory presence |
| `enabled` | Config switch: channel level, then account level when present |
| `configured` | Provider-owned completeness derivation; `null` = unknown. Never inspectable credentials — booleans only |
| `verification` | `unverified` / `verified` / `failed` + time, per account. B1 has no probe: stays `unverified` until that account's runtime reports an explicit verification; facts are never copied across accounts |
| `connection` | `unknown` unless that account's runtime reported observed facts (`connected` / `reconnecting` / `disconnected` / `conflict`). Configured or registered never implies connected |
| `channelErrors` (snapshot level) | Channel-level last start failures by type: desensitized `{ code, at }` (`auth_rejected`, `network_unreachable`, `timeout`, `conflict_duplicate`, `start_failed`). Channel-level info only — never dressed up as an account's verification verdict; raw error text never crosses this surface and provider-supplied codes outside the agreed set are replaced, never echoed |

Reading status never starts a plugin or channel, never opens a connection, never triggers authentication, and writes nothing. The same snapshot builder (`src/channels/channel-status.ts`) feeds `xacpx channel list/show`, so CLI and RPC agree by construction.

#### Explicit verification (`plugin.channel_status.verify`, IM-018)

`plugin.channel_status.verify` is the matching plugin-namespace write-shaped read: an explicit, caller-triggered auth probe for ONE configured account on the serving instance. Input is `{ instanceId?, type, accountId?, operationId? }` — it carries **no credential material**, and the strict schema rejects any token/secret key; the probe always uses the credentials already stored on that instance (target-machine + target-account bound), bound locally exactly like the read above (`instance-mismatch` for another machine's id, before anything is probed). Mounted only when the host supplies a verify service alongside the snapshot provider. The kernel dispatch carries no `AbortSignal` and Relay forwards no client-disconnect, so dropping the request never stops a probe: cancellation is explicit via `operationId` + `plugin.channel_status.cancel` (below).

- Output: `{ type, accountId, outcome, operationId?, verifiedAt?, errorCode? }` (`operationId` echoes the caller's handle when one was supplied) with `outcome` ∈ `verified` / `auth_rejected` / `timeout` / `network_unreachable` / `cancelled` / `unsupported` / `disabled` / `not_configured` / `account_required`. Failure outcomes carry only an allowlisted desensitized `errorCode`; raw provider messages never cross this surface.
- Explicit cancellation (`plugin.channel_status.cancel`, IM-018 follow-up): input `{ instanceId?, type, accountId?, operationId }`, same local-instance binding (a foreign `instanceId` is rejected before anything is cancelled). It aborts only a live probe with that exact type/account/operationId on this instance and returns `{ type, accountId, operationId, cancelled }`; unknown, settled, or other-account ids report `cancelled: false` and change nothing. The registry is module-scoped with finite lifetime — entries exist only while their probe is in flight — and cancel is registered only when the host supplies a real cancel service — a verify-only host advertises no cancel at all, so frontends show only capabilities that exist. Without an `operationId` there is nothing to cancel by; the probe still ends at its bounded timeout.
- First batch: **Feishu** reuses its bot ping (`POST /open-apis/bot/v1/openclaw_bot/ping`, SDK exchanges the tenant token) and **Discord** uses the REST bot-identity read (`GET /users/@me`). Both are read-only: no message is sent, no extra Gateway/WebSocket session is opened, no config is written, and start/stop state is untouched. Yuanbao/Weixin report `unsupported` in this batch rather than fabricating a verdict (no non-destructive stored-credential probe exists for them yet).
- Disabled or unconfigured accounts are rejected (`disabled` / `not_configured`) without probing; a bare request against a multi-account channel reports `account_required` instead of guessing an account.
- A completed probe records its verdict on that account's status row only (`verified` / `failed` + code + time, in-memory). A `cancelled` probe records **nothing** — the previous verdict survives untouched. `verified` proves only that the stored credentials authenticated; it is never reported as a live connection. Feishu therefore stays `connection=unknown` even when verified (its SDK exposes no observable ready event), while Discord lights `connected` only from the live client's real `isReady()` read. Channel startup (including a successful login) records **no** verification verdict for either channel — connection facts and explicit-verification facts stay independent (IM-013); only a completed explicit probe changes `verification`.

#### Credential save (`plugin.channel_status.save_credentials`, IM-043)

`plugin.channel_status.save_credentials` is the write counterpart in the same plugin namespace (still outside the 59 `CORE_RPCS` and the official 217 snapshot). Input is `{ instanceId?, type, accountId?, credentials }` where `credentials` is a sparse `Record<string, string | null>` patch: null or empty values keep the stored value. The strict schema bounds the patch before the host service runs (at most 32 entries; keys 1..100 chars; values at most 4096 chars; unknown top-level fields rejected), and output is exactly `{ ok: true, changed, channelCreated, accountCreated }` or `{ ok: false, errorCode }` with `errorCode` ∈ `unsupported-channel` / `invalid-account` / `invalid-credentials` / `invalid-config` / `write-failed` — credential values and raw exception text are never echoed.

- Mounted only when the host supplies a save service alongside the snapshot provider (`BootXacpxKernelOptions.channelSaveCredentials`); a host without one advertises no save RPC at all. The handler rejects a foreign `instanceId` (`instance-mismatch`) before anything is written, exactly like the read and verify above.
- The daemon host delegates to `saveChannelAccountCredentials` (IM-030) through the same locked `ConfigStore`: new channels/accounts land `enabled: false`, existing enable flags are preserved, unknown credential fields fail validation, and validation failures persist nothing. Saving never starts, stops, enables, disables, or network-verifies a channel. Login-based channels (Weixin) and boundaries (web/relay) report `unsupported-channel`.
- Same-runtime visibility: the daemon's status and verify paths re-read the on-disk config through the same `ConfigStore` (falling back to the startup snapshot when the file is missing/unreadable), so a save is immediately visible to `plugin.channel_status.list` (`configured`) and to an explicit `plugin.channel_status.verify` in the same runtime — no daemon restart, and no channel runtime is started or stopped by reading.
- Zero-secret logging (IM-017 V12): success, validation-failure, non-local, and schema-rejection responses over both Hub (`/api/instances/:id/rpc`) and local (`/api/rpc`) transports have been verified to contain no credential value in response bodies or captured log/console output; the output schema cannot carry one, and raw provider errors are classified into codes at the service boundary.

#### Enable/disable switch (`plugin.channel_status.set_enabled`, IM-051)

`plugin.channel_status.set_enabled` is the config-switch counterpart in the same plugin namespace (still outside the 59 `CORE_RPCS` and the official 217 snapshot). Input is `{ instanceId?, type, enabled, accountId? }` with a strict boolean `enabled`; omitting `accountId` toggles the channel-level switch, naming one targets that account inside a multi-account channel. Output is exactly `{ ok: true, changed }` or `{ ok: false, errorCode }` with `errorCode` ∈ `unsupported-channel` / `channel-not-found` / `invalid-account` / `account-not-found` / `not-configured` / `invalid-config` / `last-enabled-channel` / `last-enabled-account` / `write-failed` — no credential value and no raw exception text is ever echoed.

- Mounted only when the host supplies a lifecycle service alongside the snapshot provider (`BootXacpxKernelOptions.channelSetEnabled`); a host without one advertises no set_enabled RPC at all. The handler rejects a foreign `instanceId` (`instance-mismatch`) before anything is written, exactly like the read, verify, and save above.
- The daemon host delegates to `setChannelLifecycle` (IM-039) through the same locked `ConfigStore`: an atomic switch flip with no daemon restart, no runtime/network start or stop, and no deletion of stored credentials or Weixin account files. Disabling the last enabled channel or the last enabled account is refused (`last-enabled-channel` / `last-enabled-account`); enabling validates the provider config first — an unconfigured channel/account reports `not-configured`, an invalid stored config reports `invalid-config`. Weixin enable requires a paired account file (checked read-only, never triggering a login); web/relay report `unsupported-channel`.
- Same-runtime visibility is the same rule as save: the toggle is immediately visible to `plugin.channel_status.list` (`enabled`) and to an explicit `plugin.channel_status.verify` in the same runtime, so the full loop save (disabled) → set_enabled(true) → list (`enabled: true, configured: true`) → verify (probes the just-saved credentials) works without a restart. Note the lifecycle service validates the whole candidate on enable: a Discord channel whose only account is still disabled fails its runtime parse and reports `invalid-config`, so enable the account first, then the channel.
- Zero-secret logging (IM-017 V12): guard-refusal, non-local, and schema-rejection responses over both Hub (`/api/instances/:id/rpc`) and local (`/api/rpc`) transports have been verified to contain no credential value in response bodies or captured log/console output.

## 4. Transports

| Surface | Routes |
|---|---|
| Local Web (`packages/channel-web`) | `POST /api/rpc`, `WS /ws/rpc`, `POST /api/login`, `GET /api/config`, `GET /api/instances` |
| Relay Hub (`packages/relay`) | `POST /api/rpc`, `POST /api/instances/:id/rpc`, `WS /ws/rpc`, account/config/version/push routes |
| In-process | `kernel.rpcGateway.handle(request)` |

Auth is token/cookie based. On Relay, the account scope is resolved from the session and cannot be overridden by the request body. `sourceInstanceId` on forwarded traffic is hub-derived, not client-supplied.

## 5. Realtime events

| Event | Meaning |
|---|---|
| `thread.event` | A new timeline event for a Thread; team dispatch receipt changes are lifecycle events with `payload.action = "team.dispatch.updated"` |
| `interaction.updated` | Permission/elicitation state changed |
| `runtime.status` | Instance presence, health, or connector state |
| `terminal.output` | Terminal bytes/replay chunks |
| `plugin.changed` | A plugin was enabled, disabled, or reconfigured |

Clients resume from the last seen seq/event id. `threads.timeline.get` with `afterSeq` backfills any gap after a reconnect.

## 6. Error codes

| Code | Meaning |
|---|---|
| `invalid-rpc-name` | Malformed or unknown RPC name |
| `unknown-rpc` | Name not registered in this kernel |
| `invalid-input` | Schema validation failed |
| `not-found` | Thread, Turn, participant, interaction, or file not found |
| `revision-conflict` | `expectedRevision` did not match |
| `conflict` | Operation is not legal in the current state (for example cancelling running work from the queue) |
| `interaction-closed` | The interaction was already settled |
| `invalid-attachment` | Attachment has no readable path |
| `unknown-plugin` / `duplicate-plugin` | Plugin host lookup or registration failure |
| `unknown-command` / `duplicate-command` | Command registry failure |

Handlers should throw `RpcError(code, message)`; the gateway maps it to the envelope. Unexpected errors surface as a generic failure and are logged rather than silently swallowed.

## 7. Extending the surface

A kernel block registers its own namespace:

```ts
ctx.rpc.register(
  defineRpc("plugin.hello.echo", "hello", s.object({ text: s.string() }), s.object({ text: s.string() })),
  ({ text }) => ({ text }),
);
```

The registration is owned by the plugin's fiber: disabling the plugin removes the RPC from `plugins.list` and makes further calls fail with `unknown-rpc`. The Web `PluginsPanel` reads the same manifest, so a new RPC is visible without a separate UI registry.

### Built-in command RPCs

`CommandsPlugin` exposes the registry to the Web composer through two plugin RPCs:

| RPC | Input | Output |
|---|---|---|
| `plugin.commands.list` | `{ instanceId?: string }` | `{ commands: Array<{ name: string; aliases: string[]; description: string; usage?: string; executor?: "official" | "instance"; sourcePluginId?: string }> }` |
| `plugin.commands.exec` | `{ instanceId: string; threadId: string; text: string }` | `{ handled: boolean; reply?: string }` |

`executor` is present on exactly the `/status` row and reports which handler the instance runs today (`"instance"` while a plugin replacement is effective, `"official"` when the replaceable default itself runs). It is an instance fact, not a per-thread one; its absence means unknown (an older daemon, or any other command), never `"official"`. The per-conversation preference itself rides existing thread settings (`settings.composer.commandDefaults["/status"] = "default"`) and the existing `threads.get` / `threads.update` RPCs — no command RPC gains an input field. See [`commands-module.md`](commands-module.md#per-conversation-choice-of-the-official-handler).

`sourcePluginId` names the host-mounted plugin that registered the effective handler for that row; the kernel's own built-ins omit it, and it is derived solely from the plugin host's registration identity, so a plugin cannot declare or impersonate a source. No request field, permission, or exec behaviour changes. See [`commands-module.md`](commands-module.md#sourcepluginid-on-the-list-row).

The Web composer loads the list lazily when the text starts with `/`. It executes a candidate first and displays `reply` when `handled === true`; `handled === false` or an unavailable RPC (`unknown-rpc`, for example when the block is disabled) falls back to `turns.send` as a normal prompt. The exec RPC is an in-process trusted caller and does not enforce `ownerIds`; channel input enforces owner-only `/plugins`, `/ws`, and `/thread delete` when the merged owner list is non-empty. Each handled exec also appends a `lifecycle` event with `action: command.exec`.

## 8. Related documents

- [Thread runtime](./conversation-runtime.md)
- [Runtime queue](./runtime-queue.md)
- [Plugin development](./plugin-development.md)
- [Relay module](./relay-module.md)
- [Code Wiki](./code-wiki.md)
