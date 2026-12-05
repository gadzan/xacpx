# Commands block

## Module goal

Slash commands are a kernel service (`src/kernel/commands-plugin.ts`) executed on channel input through `ChannelBridge` (WeChat, Feishu, Discord, Yuanbao, Relay chat). The Web workbench uses UI controls; text typed in the Web composer becomes a Turn, so a slash string there is a prompt. The block solves three problems:

- **Recognize** a registered command and parse arguments/flags.
- **Execute** a thin handler that reads or mutates Thread state through the kernel.
- **Return** one user-facing text result, optionally binding the chat to a Thread.

It is not a storage layer, a transport, or a channel renderer.

## Execution path

```text
inbound text
   │
   ├── registered command ──► CommandsPlugin.execute() ──► CommandResult
   │
   └── other text ─────────► ChannelBridge ──► turns.send ──► Thread
```

An unknown `/foo` falls through to the agent as ordinary text. A registered command can return `{ text, threadId?, silent? }`; `threadId` binds the current chat, `silent` suppresses the reply.

`ChannelBridge` derives a request id from the platform message id and stores command results in `channel_command_receipts`, so a platform replay does not execute the command twice.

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
