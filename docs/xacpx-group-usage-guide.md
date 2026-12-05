# Group Threads

Group work in xacpx is a Thread of kind `group`. There is no separate task-group or orchestration subsystem: members, routing, and handoffs are Thread state.

## Create a group

- Web workbench: New Thread → Group, choose a workspace, add participants, then create.
- Chat: `/thread new group <title>` creates the Thread; add participants from the Web workbench.
- Programmatically: `threads.create({ kind: "group" })` followed by `participants.mutate({ action: "add", botId, role })`.

A group has a lead member and optional member/observer participants. Each participant is a profile with its own agent, model, effort, and optional instructions.

## Routing

`DefaultRouterPlugin` selects who handles a Turn:

1. `@mentions` in the message select matching participants by name or agent.
2. If `policy.collaboration` is `roundtable`, every enabled participant receives a WorkItem.
3. Otherwise the current switch-target agent, then the lead.

A plugin can return its own decision from a `thread/route` hook registered with `{ prepend: true }`, or an in-tree host can replace the router component entirely.

Update policy with the Web group settings or `policies.update`:

| Field | Values |
|---|---|
| `routing` | `lead`, `automatic`, `manual` |
| `collaboration` | `none`, `roundtable`, `dispatch` |
| `memory` | `on`, `off` |
| `isolation` | `shared`, `dedicated`, `worktree` |

`isolation` is stored policy; the kernel currently executes in the Thread's workspace `cwd` and does not manage a worktree lifecycle.

## Turns and work

One user Turn fans out into one WorkItem per selected participant. Each WorkItem is executed by a lease-bound Attempt. The timeline shows the Turn, each participant's output, and any route/handoff event. `turns.runs.get` returns the Turn with its WorkItems and Attempts; `turns.trace.get` returns the trace.

Cancelling:

- `/cancel` cancels the active Turn.
- `turns.queue.cancel` removes a queued WorkItem; a running item is refused with `conflict`.
- Archiving or deleting the Thread requires no active work.

## Mentions and permissions

- A channel's `requireMention` setting decides whether a group message reaches the kernel at all.
- The kernel routes an admitted message to the bound group Thread; it does not merge other chats into that Thread.
- Permission requests follow the same fail-closed policy as a direct Thread. Without an interactive channel UI, the request is rejected.

## Switching inside a group

`threads.switch.set` sets the group's next target (`agent`, `model`, `effort`, `executionInstanceId`). It does not rewrite an in-flight Turn. To change which members exist, use `participants.mutate` / `participants.remove`.

## Legacy commands

The old `/group`, `/groups`, `/task`, `/tasks`, and `/later` commands were part of the retired orchestration service and are not registered. Use the Web workbench, `/thread`, and the RPCs above.

## Related documents

- [Thread runtime](./conversation-runtime.md)
- [RPC surface](./control-module.md)
- [Plugin development](./plugin-development.md)
