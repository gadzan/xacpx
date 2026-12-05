# `/config` (removed)

`/config` was a chat-side, allowlist-restricted writer for `config.json`. It is not registered in the current command surface; see [Commands](./commands.md#removed-commands).

## What to use instead

| Task | Surface |
|---|---|
| Change process, agent, channel, or plugin settings | Web workbench **Settings**, backed by `settings.get` / `settings.update` |
| Register or update an agent | `xacpx agent add` / `xacpx agent rm` |
| Register or remove a workspace | `xacpx workspace add` / `xacpx workspace rm` |
| Change a Thread's routing or collaboration | `policies.update`, or switching controls in the Thread header |
| Add a member or change its role | `participants.mutate` / `participants.remove` |
| Edit a file inside a workspace | `files.write` from the workbench or a kernel plugin |

Direct edits to `~/.xacpx/config.json` still work and require a daemon restart. The config file is validated on load; invalid values fail startup instead of being silently repaired.

## Why it was removed

The old command carried its own allowlist, dynamic-item checks, and live-apply path. The kernel replaced all three: settings are scoped records with revisions, agent/workspace mutations have typed RPCs, and channel/plugin configuration is owned by its plugin. Keeping `/config` would have duplicated those rules and allowed two writers to disagree.

## Related documents

- [Configuration reference](./config-reference.md)
- [Commands](./commands.md)
- [Control / RPC surface](./control-module.md)
