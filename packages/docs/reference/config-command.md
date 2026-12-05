# `/config` (removed)

`/config` was a chat-side, allowlist-restricted writer for `config.json`. It is no longer a registered command; see [Commands](/reference/commands#removed-commands).

## What to use instead

| Task | Surface |
|---|---|
| Process, agent, channel, or plugin settings | Web workbench **Settings**, backed by `settings.get` / `settings.update` |
| Register or update an agent | `xacpx agent add` / `xacpx agent rm` |
| Register or remove a workspace | `xacpx workspace add` / `xacpx workspace rm` |
| Thread routing and collaboration | `policies.update`, or the Thread header switch controls |
| Thread members | `participants.mutate` / `participants.remove` |
| Files inside a workspace | `files.write` from the workbench or a kernel plugin |

Editing `~/.xacpx/config.json` directly still works and requires a daemon restart. The file is validated on load; an invalid value fails startup rather than being repaired in place.

## Why it was removed

The old command owned an allowlist, dynamic-item checks, and a live-apply path. The kernel splits those responsibilities: settings are scoped records with revisions, agent and workspace changes use typed RPCs, and channel/plugin configuration belongs to its plugin. Keeping `/config` would duplicate those rules and allow two writers to disagree.

See [Configuration](/reference/configuration) and the [Code Wiki](/development/code-wiki) for the current model.
