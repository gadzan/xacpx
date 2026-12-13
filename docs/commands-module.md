# Commands Block (`src/kernel/commands-plugin.ts`)

Slash commands are a kernel service, not a channel feature. Every input surface feeds the same registry: channel messages (WeChat, Feishu, Discord, Yuanbao, Relay chat) go through `ChannelBridge`, and the Web composer submits candidate commands through `plugin.commands.exec`. A registered command returns a reply in place; text the command layer does not handle falls back to a Turn.

## 1. Execution path

```text
inbound text
   │
   ├── registered command ──► CommandsPlugin.execute() ──► CommandResult ──► reply
   │
   └── other text ─────────► turns.send ──► Thread
```

- Channel input enters through `ChannelBridge`; the Web composer calls `plugin.commands.exec` with `{ instanceId, threadId, text }` and renders `reply` when `handled === true`.
- When `handled === false`, or the command RPC is unavailable, the Web composer sends the same text through `turns.send` without surfacing a command error. Paths such as `/etc/hosts` therefore still reach the agent.
- `plugin.commands.list` returns `{ commands: [{ name, aliases, description, usage?, executor?, sourcePluginId? }] }` for Web slash hints; the composer loads it lazily on the first leading `/`.
- `CommandsPlugin.execute()` parses only registered names. An unknown `/foo` falls through and is sent to the agent as ordinary text; it is not a command error.
- A command result can be text, `{ text, threadId?, silent? }`, or a promise of either.
- `threadId` binds the current chat to a Thread (used by `/thread new` and `/thread use`).
- `silent: true` suppresses the text reply.
- For a channel message with a stable platform `messageId`, `ChannelBridge` derives a request id and stores the command result in `channel_command_receipts`. A platform replay returns the cached result and does not execute twice.
- Web command replies are shown as local UI notices and the RPC also appends a `lifecycle` event with `action: command.exec` (reply text capped at 500 characters) so the command remains visible in the timeline after reload.
- When `channel.ownerIds` or any `channels[].ownerIds` is non-empty, channel input restricts `/plugins`, `/ws`, and `/thread delete` to ids in that merged set. The Web `plugin.commands.exec` RPC runs as a trusted in-process caller and is not owner-filtered.

## 2. Context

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

Parsing supports quoted arguments and `--flag` / `--flag=value`. Argument validation is declared on the spec (`required`, `variadic`); a violation returns a usage message.

## 3. Built-in commands

| Command | Aliases | Purpose |
|---|---|---|
| `/help` | | List every registered command |
| `/status` | | Bound Thread, workspace, agent, model, runtime health, queue depth, revision |
| `/thread` | `/session` | `new`, `list`, `use`, `rename`, `fork`, `clear`, `archive`, `delete confirm` |
| `/model` | | Show or set the model for the current Thread's next Turn |
| `/effort` | | Show or set reasoning effort |
| `/switch` | | Set agent/model/effort, or `cancel` a pending switch |
| `/cancel` | `/stop` | Cancel the active run |
| `/schedule` | | Manage durable scheduled Turns (`list`, `once`, `every`, `cron`, `delete`, `toggle`) |
| `/ws` | `/workspace` | `list`, `create`, `rename`, `remove` |
| `/agents` | | Remote agents and runtime model catalog |
| `/plugins` | | `list`, `enable <id>`, `disable <id>` |

All command names are lower-case and must start with `/`. `/schedule` is registered by the scheduler block, not by `CommandsPlugin`; it still appears in `/help` and channel hints because both blocks share `ctx.commands`.

## 4. Registering a command

A kernel block registers through `ctx.commands`:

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

- Names and aliases must be unique. A duplicate throws `duplicate-command`.
- The registration is owned by the calling fiber. Disabling the plugin removes the command from `/help` and from channel hints.
- Keep command handlers thin: dispatch an RPC or call `ctx.threads`, and return user-facing text. Do not open a second SQLite connection or spawn an agent directly.

### Replacing a replaceable default

A default may declare itself replaceable, and a block may then take its place. Both sides opt in: the default sets `replaceable: true`, and the replacement sets `replaces` to **its own primary name**.

```ts
import type { Context } from "xacpx/plugin-api";

export default function fleetStatus(ctx: Context): void {
  ctx.commands.register(
    { name: "/status", description: "Fleet status", replaces: "/status" },
    () => "fleet: 3 online",
  );
}
```

- Among built-ins `/status` and `/help` (both read-only) opt in today. A block may opt in for a default **it registers itself**; nothing else — including the management commands — can be replaced.
- The replacement must use the same name, claim no aliases, and must not declare `replaceable` itself. At most one replacement is effective at a time; exactly one entry stays visible to `execute`, `plugin.commands.list`, and `/help`, and a second replacement is refused like any other duplicate.
- The replaced default's `ownerOnly` keeps applying for the replacement's whole lifetime, on top of the replacement's own rule. The Web `plugin.commands.exec` caller stays privileged, as for every command.
- Unloading the replacement restores the default only while the default is still loaded. If the default was stopped first, the command disappears instead of reviving a stopped handler.
- To bring a stopped default back, stop the replacement first and then start the default again; starting a default while a replacement still covers it is refused as a duplicate.
- A `replaces` that names another command, a target that is not registered, a target that is not replaceable, an alias claim, or declaring both flags is refused with `duplicate-command` and registers nothing.

### Per-conversation choice of the official handler

The Web composer may pin one conversation back to the official `/status` handler while the instance keeps its replacement. It reuses the existing thread settings and the existing RPCs — no new RPC, no extra input field:

- **Only the exact `/status` command is affected**, and only this one key:
  `settings.composer.commandDefaults["/status"] = "default"`.
- **Write** it through `threads.update` with `expectedRevision` (the existing CAS). Only that key changes; every other setting inside `composer` is sent back unchanged, and no other command can be pinned.
- **Read** it in the exec path: `plugin.commands.exec` already reads the bound thread back through `threads.get` for authorization, and that same read supplies the preference. A thread the caller cannot access cannot set the handler.
- **Revoke** by deleting that key (again through `threads.update`); the conversation returns to whatever the instance runs.
- **Unset, an unknown value, another command, another thread, or a stopped default** all keep the instance's currently effective handler. Nothing is guessed from descriptions or plugin names.
- **Authorization is unchanged and never bypassed**: the effective entry's `ownerOnly` and the replaced default's `ownerOnly` both still gate the call before any handler runs. Choosing the official handler changes which handler runs, never which policies apply.
- The `executor` field on the `/status` row is an **instance fact**, not a per-thread one: it keeps saying `"instance"` while a replacement is effective, even in a conversation that pins itself to `official`.

#### `executor` on the list row

`plugin.commands.list` marks **exactly one row**, `/status`, with an optional `executor`:

| value | meaning |
| --- | --- |
| `"instance"` | a replacement is effective right now; the instance runs the plugin handler |
| `"official"` | the replaceable default itself runs |
| absent | that `/status` cannot be pinned (the official default is no longer loaded), or this is any other command |

The value is read from the live kernel entries, never from a description or a plugin name. Its **presence** is what tells a client the per-conversation preference is supported; its **value** is the instance's current state, which a preference can move away from.

Client compatibility is one-way by design: the request shape is unchanged, no row loses a key, and a client that predates a field simply does not see it. A missing `executor` therefore means **unknown** — not `"official"` — so an old client shows no switch affordance rather than guessing.

#### `sourcePluginId` on the list row

A command registered by a host-mounted plugin carries an optional `sourcePluginId`: the id of the plugin that registered the effective handler for that row.

| present | absent |
| --- | --- |
| a plugin provides this command; the value is its plugin id | the kernel's own built-in commands, and every row from a daemon that predates the field |

Attribution comes only from the host's own record of the plugin it started: the host issues one opaque token per activation, keeps the token → id mapping private, and looks a registration up by that exact object. `CommandSpec` has no source field, a spec carrying `sourcePluginId` is ignored, and a context property a plugin extends itself does not move the row to another plugin. This is attribution, not isolation — plugins run in the same process as trusted code, and the field is descriptive metadata rather than a boundary.

The field follows the **effective** row, exactly like `executor`: while a plugin holds a replacement for `/status` (or any other name), the visible row reports that plugin, and stopping the plugin returns the official row with no source. Host-mounted official blocks report their own ids as well; only the kernel's built-ins are unmarked. Pause/resume is not special — a stopped plugin's rows disappear and a re-enabled plugin registers again under its own id.

A client that predates the field renders every row as it does today, so absence means **unknown provenance**, not "official".

## 5. Channel behavior

`ChannelBridge` builds command context from the authenticated channel identity and the Thread binding:

- `channelId`, `accountId`, `chatKey`, and `senderId` come from the channel, not from message text.
- A channel cannot `/thread use` a Thread outside its binding; the command returns `forbidden`.
- `/thread list` on a channel shows only the bound Thread. The full list is a Web operation.
- If the channel does not implement an interactive UI, permission/elicitation commands fall back to the runtime's fail-closed policy.

## 6. Internationalization

Built-in command descriptions and replies come from `src/i18n/messages/<locale>/common.ts` and the CLI/commands catalogs. Channel plugins keep their own catalogs and read `ChannelStartInput.locale`. Chinese abort words (`停止`, `取消`) live in `src/i18n/messages/zh/common.ts`; they are matching constants, not localized output.

`src/` must contain no CJK string literals outside the message catalogs (`tests/unit/i18n/no-hardcoded-cjk.test.ts`).

## 7. Boundaries

Commands may:

- read/update Threads through `ctx.rpc` or `ctx.threads`;
- bind the current chat to a Thread;
- return guidance text.

Commands must not:

- implement channel-specific rendering;
- cache conversation state in memory instead of SQLite;
- call a transport or bridge directly;
- duplicate `/thread`, `/model`, or `/switch` semantics inside a channel plugin.

## 8. Tests

- `tests/unit/kernel/commands-plugin.test.ts` — parsing, aliases, usage, fiber disposal.
- `tests/unit/kernel/bootstrap-e2e.test.ts` — commands and Thread routing through a booted kernel.
- `tests/unit/channels/*` — per-channel command surfaces.
- `packages/web/src/__tests__/thread/store.test.ts` — command loading, handled replies, missing-RPC fallback.
- `packages/web/e2e/workbench.spec.ts` — slash command executes without `turns.send`; a path falls back to `turns.send`.

## 9. Related documents

- [RPC surface](./control-module.md)
- [Thread runtime](./conversation-runtime.md)
- [Plugin development](./plugin-development.md)
- [Chat commands](./commands.md)
