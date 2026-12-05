# Commands Block (`src/kernel/commands-plugin.ts`)

Slash commands are a kernel service, not a channel feature. They execute on channel input (WeChat, Feishu, Discord, Yuanbao, Relay chat) through `ChannelBridge`. The Web workbench uses UI controls instead; text in the Web composer is sent as a Turn, so a slash string there is a prompt.

## 1. Execution path

```text
inbound text
   │
   ├── registered command ──► CommandsPlugin.execute() ──► CommandResult
   │
   └── other text ─────────► ChannelBridge ──► turns.send ──► Thread
```

- `CommandsPlugin.execute()` parses only registered names. An unknown `/foo` falls through and is sent to the agent as ordinary text; it is not a command error.
- A command result can be text, `{ text, threadId?, silent? }`, or a promise of either.
- `threadId` binds the current chat to a Thread (used by `/thread new` and `/thread use`).
- `silent: true` suppresses the text reply.
- For a channel message with a stable platform `messageId`, `ChannelBridge` derives a request id and stores the command result in `channel_command_receipts`. A platform replay returns the cached result and does not execute twice.
- Web calls go through `turns.send` for prompts; the Web composer does not execute slash commands. Command hints and execution belong to channel surfaces.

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

## 9. Related documents

- [RPC surface](./control-module.md)
- [Thread runtime](./conversation-runtime.md)
- [Plugin development](./plugin-development.md)
- [Chat commands](./commands.md)
