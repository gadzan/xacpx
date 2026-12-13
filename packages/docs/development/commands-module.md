# Commands block

## Module goal

Slash commands are a kernel service (`src/kernel/commands-plugin.ts`) shared by every input surface. Channel messages (WeChat, Feishu, Discord, Yuanbao, Relay chat) execute through `ChannelBridge`; the Web composer submits a leading `/` through `plugin.commands.exec` and renders `reply` when `handled === true`, otherwise it falls back to `turns.send`. The block solves three problems:

- **Recognize** a registered command and parse arguments/flags.
- **Execute** a thin handler that reads or mutates Thread state through the kernel.
- **Return** one user-facing text result, optionally binding the chat to a Thread.

It is not a storage layer, a transport, or a channel renderer.

## Execution path

```text
inbound text
   │
   ├── registered command ──► CommandsPlugin.execute() ──► CommandResult ──► reply
   │
   └── other text ─────────► turns.send ──► Thread
```

Channel input enters through `ChannelBridge`; the Web composer calls `plugin.commands.exec` with `{ instanceId, threadId, text }`. `plugin.commands.list` supplies Web slash hints and is loaded lazily on the first leading `/`. When the RPC is unavailable or returns `handled: false`, the Web composer sends the text through `turns.send` without surfacing a command error, so paths such as `/etc/hosts` still reach the agent.

An unknown `/foo` falls through to the agent as ordinary text. A registered command can return `{ text, threadId?, silent? }`; `threadId` binds the current chat, `silent` suppresses the reply.

`ChannelBridge` derives a request id from the platform message id and stores command results in `channel_command_receipts`, so a platform replay does not execute the command twice.

`plugin.commands.exec` runs as a trusted in-process caller: it still resolves the command and appends a `lifecycle` event with `action: command.exec`, but it is not filtered by `ownerIds`. On channel input, a non-empty merged `ownerIds` set restricts `/plugins`, `/ws`, and `/thread delete` to listed sender ids; every other command stays available.

## Context

```ts
interface CommandExecutionContext {
  instanceId: string;
  threadId?: string;
  workspace?: string;
  channelId?: string;
  accountId?: string;
  chatKey?: string;
  senderId?: string;
  agent?: string;
  args: string[];
  flags: Record<string, string | true>;
  raw: string;
  bindThread?(threadId: string): void;
}
```

Parsing supports quoted arguments and `--flag` / `--flag=value`. Argument requirements are declared on the spec.

## Built-in commands

| Command | Aliases | Purpose |
|---|---|---|
| `/help` | | List every registered command |
| `/status` | | Thread, workspace, agent, model, runtime health, queue depth |
| `/thread` | `/session` | `new`, `list`, `use`, `rename`, `fork`, `clear`, `archive`, `delete confirm` |
| `/model` | | Show or set the model for the next Turn |
| `/effort` | | Show or set reasoning effort |
| `/switch` | | Set agent/model/effort, or cancel a pending switch |
| `/cancel` | `/stop` | Cancel the active run |
| `/schedule` | | Manage durable scheduled Turns |
| `/ws` | `/workspace` | Workspace list/create/rename/remove |
| `/agents` | | Remote agents and model catalog |
| `/plugins` | | List, enable, or disable kernel plugins |

## Registering a command

```ts
ctx.commands.register(
  {
    name: "/hello",
    description: "Say hello",
    usage: "/hello [name]",
    args: [{ name: "name", required: false }],
  },
  (context) => `hello ${context.args[0] ?? "world"}`,
);
```

Names and aliases must be unique (`duplicate-command`). Registration belongs to the calling fiber: disabling the plugin removes the command from `/help` and channel hints. `/schedule` comes from the scheduler block, not `CommandsPlugin`, but both share `ctx.commands`.

Keep handlers thin. Use `ctx.rpc` or `ctx.threads` and return text; do not open another database connection or launch an agent directly.

### Replacing a replaceable default

Both sides opt in: the default sets `replaceable: true`, and the replacement sets `replaces` to its own primary name.

```ts
import type { Context } from "xacpx/plugin-api";

export default function fleetStatus(ctx: Context): void {
  ctx.commands.register(
    { name: "/status", description: "Fleet status", replaces: "/status" },
    () => "fleet: 3 online",
  );
}
```

Only `/status` and `/help` (both read-only) opt in among built-ins, and a block may opt in for a default it registers itself; nothing else, including the management commands, can be replaced. The replacement must use the same name, claim no aliases, and must not declare `replaceable` itself. At most one replacement is effective at a time, and exactly one entry stays visible to `execute`, `plugin.commands.list`, and `/help`.

The replaced default's `ownerOnly` keeps applying for the replacement's whole lifetime, on top of the replacement's own rule. Unloading the replacement restores the default only while the default is still loaded; if the default was stopped first, the command disappears instead of reviving a stopped handler. To bring a stopped default back, stop the replacement first and then start the default again. Anything else — `replaces` naming another command, an unregistered or non-replaceable target, an alias claim, or both flags — is refused with `duplicate-command` and registers nothing.

### Per-conversation choice of the official handler

The Web composer can pin one conversation back to the official `/status` handler while the instance keeps its replacement. It reuses the existing thread settings and RPCs — no new RPC and no extra input field:

- Only the exact `/status` command is affected, through one key: `settings.composer.commandDefaults["/status"] = "default"`.
- Write it with `threads.update` plus `expectedRevision` (the existing CAS), sending every other `composer` setting back unchanged. No other command can be pinned.
- The exec path reads it from the `threads.get` call it already makes for authorization, so a thread the caller cannot access cannot choose a handler.
- Revoke by deleting that key. Unset, an unknown value, another command, another thread, or a stopped default all keep the instance's effective handler; nothing is inferred from descriptions or plugin names.
- Both the effective entry's `ownerOnly` and the replaced default's still gate the call before any handler runs. Choosing the official handler changes which handler runs, never which policies apply.

`plugin.commands.list` marks only the `/status` row with an optional `executor`: `"instance"` while a replacement is effective, `"official"` when the replaceable default itself runs, and absent when that `/status` cannot be pinned (the default is no longer loaded) or for any other command. The value comes from the live kernel entries, not from a description or plugin name, and it is an instance fact: a conversation pinned to `official` still reports `"instance"`.

Compatibility is one-way: the request shape is unchanged and no row loses a key, so older clients simply do not see a field. A missing `executor` means **unknown**, not `"official"`, and an old client shows no switch affordance rather than guessing.

### Command source on the list row

A command registered by a host-mounted plugin carries an optional `sourcePluginId`: the id of the plugin that registered the effective handler for that row. The kernel's own built-in commands omit it, and so does every row from a daemon that predates the field.

Attribution comes only from the plugin host's record of the plugin it started: the host issues one opaque token per activation, keeps the token → id mapping private, and looks a registration up by that exact object. A plugin cannot name a source — `CommandSpec` has no such field, a spec carrying `sourcePluginId` is ignored, and a context property the plugin extends itself does not move the row to another plugin. This is attribution, not isolation: plugins run in-process as trusted code, and the field is descriptive metadata rather than a boundary.

The field follows the effective row, exactly like `executor`: while a plugin holds a replacement for `/status` (or any other name), the visible row reports that plugin, and stopping it returns the official row with no source. Host-mounted official blocks report their own ids as well; only the kernel's built-ins are unmarked. Pause/resume needs nothing special — a stopped plugin's rows disappear and a re-enabled plugin registers again under its own id.

A client that predates the field renders every row as before, so absence means **unknown provenance**, not "official".

## Channel behavior

- `channelId`, `accountId`, `chatKey`, and `senderId` come from the authenticated channel, not from message text.
- A channel cannot `/thread use` outside its binding (`forbidden`).
- `/thread list` on a channel shows only the bound Thread; the full list is a Web operation.
- Without an interactive UI, permission interactions follow the runtime's fail-closed policy.

## Boundaries

Commands may read/update Threads, bind a chat, and return guidance. Commands must not own conversation state, render channel-specific UI, call a transport directly, or duplicate `/thread` / `/model` / `/switch` inside a channel package.

## Tests

- `tests/unit/kernel/commands-plugin.test.ts`
- `tests/unit/kernel/bootstrap-e2e.test.ts`
- `tests/unit/channels/*`
