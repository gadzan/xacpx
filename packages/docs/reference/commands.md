# Chat commands

Commands are registered in the kernel (`src/kernel/commands-plugin.ts`) and run on channel input through `ChannelBridge`, and in the Web workbench through `plugin.commands.exec`. Typing `/` in the Web composer lists registered commands from `plugin.commands.list`; a handled command shows its reply in the Thread instead of creating a Turn. Text the command layer does not handle, including paths such as `/etc/hosts`, falls back to `turns.send` as an ordinary prompt.

- `/session` is an alias for `/thread`.
- `/stop` is an alias for `/cancel`.
- `/ws` is an alias for `/workspace`.
- An unknown `/foo` falls back to the agent as ordinary text.
- A channel can only address its bound Thread; manage other Threads in the Web workbench.
- Every input surface is a command entry point, including the Web composer.
- When `channel.ownerIds` (or any `channels[].ownerIds`) is non-empty, `/plugins`, `/ws`, and `/thread delete` are owner-only on channel input; the Web command RPC is trusted and not filtered.

## Threads

| Command | Purpose |
|---|---|
| `/thread` | Show the bound Thread |
| `/thread list` | List Threads (a channel sees only its binding) |
| `/thread new session [title]` | Create a single-agent Thread |
| `/thread new direct [title]` | Create a Direct Thread |
| `/thread new group [title]` | Create a Group Thread |
| `/thread use <threadId>` | Bind the chat to a Thread |
| `/thread rename <title>` | Rename |
| `/thread fork [runId]` | Copy history through a run boundary |
| `/thread clear` | Bump `clearEpoch`, cancel active work, clear the switch target; hide earlier timeline without deleting |
| `/thread archive` | Archive |
| `/thread delete confirm` | Permanently delete |

Creation uses the current workspace and agent. Choose another agent, workspace, model, or machine in the Web workbench, or use `/switch`, `/model`, `/effort` after creation.

## Switching

| Command | Purpose |
|---|---|
| `/switch <agent> [model] [effort]` | Set the next Turn target |
| `/switch cancel` | Clear a pending switch |
| `/model` / `/model <id>` | Show or set the model |
| `/effort` / `/effort <level>` | Show or set reasoning effort |

A model or effort change keeps the current execution machine. Moving machines uses `threads.switch.set` with an explicit `executionInstanceId`, exposed by the Web switch control.

## Runs, workspaces, agents, plugins

| Command | Purpose |
|---|---|
| `/status` | Thread, workspace, agent, model, runtime health, queue depth |
| `/cancel [runId]` | Cancel the active run |
| `/schedule <list\|once\|every\|cron\|delete\|toggle>` | Manage durable scheduled Turns |
| `/help` | List every registered command |
| `/ws list` | List workspaces |
| `/ws create <name> <cwd>` | Register a workspace |
| `/ws rename <workspaceId> <name>` | Rename a workspace |
| `/ws remove <workspaceId>` | Remove a workspace |
| `/agents [agent]` | Remote agents and model catalog |
| `/plugins list` | List kernel plugins |
| `/plugins enable <id>` | Enable a plugin |
| `/plugins disable <id>` | Disable a plugin |

## Example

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

`/schedule` is registered by the scheduler block:

| Command | Purpose |
|---|---|
| `/schedule list` | List jobs |
| `/schedule once <threadId> <time> <text>` | Run once |
| `/schedule every <threadId> <ms> <text>` | Repeat on an interval |
| `/schedule cron <threadId> <expr> <text>` | Repeat on a five-field cron expression |
| `/schedule delete <id>` | Delete a job |
| `/schedule toggle <id> on\|off` | Enable or disable |

A job sends a new Turn with a `scheduled:<id>:<runAt>` request id, so retries do not duplicate the Turn.

## Removed commands

The current kernel does not register `/ss`, `/ssn`, `/use`, `/sessions`, `/mode`, `/permission`, `/pm`, `/later`, `/group`, `/task`, or `/config`. Use the commands above and the Web workbench.

Channel plugins may register their own local slash commands before the kernel sees the text; those are documented by the plugin.

## Related

- [RPC surface](https://github.com/gadzan/xacpx/blob/main/docs/control-module.md)
- [Thread runtime](https://github.com/gadzan/xacpx/blob/main/docs/conversation-runtime.md)
- [Plugin development](../plugins/development.md)
