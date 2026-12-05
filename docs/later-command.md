# Scheduled Turns (`/schedule`)

The scheduler block (`src/kernel/plugins/scheduler-plugin.ts`) creates durable jobs that send a new Turn to an existing Thread at a chosen time. There is no `/later` command and no temporary-session mode.

## Triggers

| Trigger | Form | Example |
|---|---|---|
| Once | ISO time or parseable date | `/schedule once th_01H 2026-12-05T09:00:00Z Check CI` |
| Interval | milliseconds, minimum 10 | `/schedule every th_01H 3600000 Check CI` |
| Cron | five fields (`m h dom mon dow`) | `/schedule cron th_01H "0 9 * * 1-5" Standup` |

## Commands

```text
/schedule list
/schedule once <threadId> <time> <text>
/schedule every <threadId> <ms> <text>
/schedule cron <threadId> <expr> <text>
/schedule delete <id>
/schedule toggle <id> on|off
```

The Thread must exist. A job fires by dispatching `turns.send` with `requestId = scheduled:<jobId>:<nextRunAt>`, so a retry after a crash does not duplicate the Turn. The Turn kind is `scheduled`.

## Storage

Jobs live in the kernel's SQLite database in the scheduler-owned `scheduled_jobs` table (beside the nine core Thread tables). A job row stores `thread_id`, `text`, `trigger_json`, `next_run_at`, `enabled`, and timestamps.

## RPC

Kernel blocks and the Web workbench use:

| RPC | Purpose |
|---|---|
| `plugin.scheduler.list` | List jobs (max 500) |
| `plugin.scheduler.create` | Create a job for a Thread |
| `plugin.scheduler.delete` | Delete by id |
| `plugin.scheduler.toggle` | Enable/disable and recompute `next_run_at` |

These are plugin RPCs, not members of the 44 core RPCs.

## Behavior

- The scheduler ticks about once per second and picks enabled jobs whose `next_run_at` has passed (at most 50 per tick).
- A one-shot job disables itself after the next run time is consumed.
- An interval job advances `next_run_at` by its interval.
- A cron expression that has no occurrence in the next five years is rejected.
- If `turns.send` fails, the scheduler logs the error and keeps the job enabled for the next tick; the request id prevents duplicate Turns.
- Shutdown clears the tick timer; jobs remain persisted and resume on next boot.

## Removed behavior

The old `/later` / `/lt` command, temporary sessions, `--bind`, channel `sendScheduledMessage`, and owner-gated scheduling are not part of the kernel. Scheduling targets an existing Thread explicitly.

## Related documents

- [Commands](./commands-module.md)
- [Thread runtime](./conversation-runtime.md)
- [RPC surface](./control-module.md)
