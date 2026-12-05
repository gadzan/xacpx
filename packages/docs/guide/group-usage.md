# Group Threads

Group work is a Thread of kind `group`. There is no separate task-group or orchestration subsystem: members, routing, and handoffs are Thread state.

## Create a group

- Web workbench: New Thread → Group, choose a workspace, add participants, create.
- Chat: `/thread new group <title>` creates the Thread; add participants in the Web workbench.
- Programmatically: `threads.create({ kind: "group" })` then `participants.mutate({ action: "add", botId, role })`.

A group has a lead and optional member/observer participants. Each participant is a profile with its own agent, model, effort, and optional instructions.

## Routing

`DefaultRouterPlugin` selects who handles a Turn:

1. `@mentions` select matching participants by name or agent.
2. If `policy.collaboration` is `roundtable`, every enabled participant receives a WorkItem.
3. Otherwise the current switch-target agent, then the lead.

A plugin can return its own decision from a `thread/route` hook registered with `{ prepend: true }`, or an in-tree host can replace the router component.

Policy (`policies.update`):

| Field | Values |
|---|---|
| `routing` | `lead`, `automatic`, `manual` |
| `collaboration` | `none`, `roundtable`, `dispatch` |
| `memory` | `on`, `off` |
| `isolation` | `shared`, `dedicated`, `worktree` |

`isolation` is stored policy; execution currently uses the Thread's workspace `cwd`, with no managed worktree lifecycle.

## Turns and work

One user Turn fans out into a WorkItem per selected participant; each WorkItem runs through a lease-bound Attempt. The timeline shows the Turn, each participant's output, and route/handoff events. `turns.runs.get` returns the Turn with WorkItems and Attempts; `turns.trace.get` returns the trace.

- `/cancel` cancels the active Turn.
- `turns.queue.cancel` removes a queued WorkItem; a running item is refused with `conflict`.
- Archive/delete requires no active work.

## Mentions and permissions

A channel's `requireMention` decides whether a group message reaches the kernel. The kernel routes an admitted message to the bound group Thread and does not merge other chats into it. Permission requests follow the same fail-closed policy as a direct Thread.

## Switching and membership

`threads.switch.set` sets the next target (`agent`, `model`, `effort`, `executionInstanceId`) without rewriting an in-flight Turn. Change members with `participants.mutate` / `participants.remove`.

## Legacy commands

`/group`, `/groups`, `/task`, `/tasks`, and `/later` belonged to the retired orchestration service and are not registered. Use the Web workbench, `/thread`, and the RPCs above.
