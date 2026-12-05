# Chat Commands

Commands are registered in the kernel (`src/kernel/commands-plugin.ts`) and run on channel input through `ChannelBridge`, and in the Web workbench through `plugin.commands.exec`. Typing `/` in the Web composer lists the registered commands from `plugin.commands.list`; submitting a registered command shows its reply in the Thread instead of creating a Turn. Text that the command layer does not handle, including paths such as `/etc/hosts`, falls back to `turns.send` as an ordinary prompt.

- `/session` is an alias for `/thread`.
- `/stop` is an alias for `/cancel`.
- `/ws` is an alias for `/workspace`.
- An unknown `/foo` falls back to the agent as ordinary text, not a command error.
- Commands operate on the Thread bound to the current chat or workbench pane. Use the Web workbench to manage Threads outside that binding.
- Every input surface is a command entry point: WeChat, Feishu, Discord, Yuanbao, Relay chat, and the Web composer.
- When `channel.ownerIds` (or any `channels[].ownerIds`) is non-empty, `/plugins`, `/ws`, and `/thread delete` are owner-only on channel input; other commands stay available. The Web command RPC is trusted and not filtered by `ownerIds`.

## Threads

| Command | Purpose |
|---|---|
| `/thread` | Show the bound Thread |
| `/thread list` | List Threads (a channel sees only its bound Thread) |
| `/thread new session [title]` | Create a single-agent Thread |
| `/thread new direct [title]` | Create a Direct Thread |
| `/thread new group [title]` | Create a Group Thread |
| `/thread use <threadId>` | Bind the current chat to a Thread |
| `/thread rename <title>` | Rename the bound Thread |
| `/thread fork [runId]` | Copy history through a run boundary |
| `/thread clear` | Bump `clearEpoch`, cancel active work, clear the switch target; earlier timeline is hidden, not deleted |
| `/thread archive` | Archive the Thread |
| `/thread delete confirm` | Permanently delete the Thread |

Creation uses the current workspace and agent. To choose a different agent, workspace, model, or execution machine, open the Thread in the Web workbench or use `/switch`, `/model`, `/effort` after creation.

## Switching

| Command | Purpose |
|---|---|
| `/switch <agent> [model] [effort]` | Set the target for the next Turn |
| `/switch cancel` | Clear a pending switch target |
| `/model` | Show the current model target |
| `/model <modelId>` | Set the model for the next Turn |
| `/effort` | Show the current reasoning effort |
| `/effort <level>` | Set the reasoning effort |

A model or effort change keeps the current execution machine. Moving to another machine is a `threads.switch.set` operation with an explicit `executionInstanceId`; the Web switch control exposes it.

## Runs

| Command | Purpose |
|---|---|
| `/status` | Bound Thread, workspace, agent, model, runtime health, queue depth, revision |
| `/cancel [runId]` | Cancel the active run or a specific run |
| `/schedule <list|once|every|cron|delete|toggle>` | Manage durable scheduled Turns |
| `/help` | List every registered command |

## Workspaces and agents

| Command | Purpose |
|---|---|
| `/ws list` | List registered workspaces |
| `/ws create <name> <cwd>` | Register a workspace |
| `/ws rename <workspaceId> <name>` | Rename a workspace |
| `/ws remove <workspaceId>` | Remove a workspace |
| `/agents [agent]` | List remote agents and the runtime model catalog |

## Plugins

| Command | Purpose |
|---|---|
| `/plugins list` | List kernel plugins and enabled state |
| `/plugins enable <id>` | Enable a plugin |
| `/plugins disable <id>` | Disable a plugin |

## Examples

```text
/thread new session api-review
/thread use th_01H...
/status
/model gpt-5.2-codex
/effort high
/switch codex gpt-5.2-codex high
/cancel
```

## Scheduling

`/schedule` is registered by the scheduler block (`src/kernel/plugins/scheduler-plugin.ts`):

| Command | Purpose |
|---|---|
| `/schedule list` | List scheduled jobs (id, on/off, trigger, name) |
| `/schedule once <threadId> <time> <text>` | Run once at an ISO/time value |
| `/schedule every <threadId> <ms> <text>` | Repeat at an interval (minimum 10 ms) |
| `/schedule cron <threadId> <expr> <text>` | Repeat on a five-field cron expression |
| `/schedule delete <id>` | Delete a job |
| `/schedule toggle <id> on\|off` | Enable or disable a job |

A scheduled job sends a new Turn to the given Thread with a `scheduled:<id>:<runAt>` request id, so a retry does not duplicate the Turn. The job table is owned by the scheduler block; kernel blocks can also call `plugin.scheduler.list/create/delete/toggle`.

## Removed commands

The current kernel does not register `/ss`, `/ssn`, `/use`, `/sessions`, `/mode`, `/permission`, `/pm`, `/later`, `/group`, `/task`, or `/config`. Use `/thread`, `/model`, `/effort`, `/switch`, `/cancel`, `/ws`, `/plugins`, and the Web workbench instead.

Channel plugins may register their own local slash commands (for example login or account commands) before the kernel sees the text. Those commands are documented by the plugin.

## Channel behavior

- `channelId`, `accountId`, `chatKey`, and `senderId` come from the authenticated channel.
- A channel cannot address a Thread outside its binding.
- A command result can bind the chat to a new Thread (`/thread new`, `/thread use`).
- If a channel has no interactive permission UI, permission requests follow the runtime's fail-closed policy.

## Related documents

- [Commands block](./commands-module.md)
- [Thread runtime](./conversation-runtime.md)
- [RPC surface](./control-module.md)
- [Plugin development](./plugin-development.md)
