# `xacpx doctor`

`xacpx doctor` inspects the local configuration, runtime paths, daemon metadata, plugins, SQLite database, and optional agent smoke path. It is read-only unless `--fix` is passed.

## Running it

```bash
xacpx doctor
xacpx doctor --verbose
xacpx doctor --smoke
xacpx doctor --smoke --agent codex --workspace backend
xacpx doctor --fix
```

Exit code is `0` when no check has `fail`; `warn` and `skip` still exit `0`. `--verbose` adds paths and detail lines.

## Checks

| Check | What it verifies |
|---|---|
| `config` | `~/.xacpx/config.json` loads and validates |
| `runtime` | Daemon runtime directory exists or is creatable, and is private (`0700` on POSIX) |
| `logs` | Log directory is readable and total log growth is reasonable |
| `daemon` | PID/status metadata is running, stopped, stale, or indeterminate; a stale lock can be repaired |
| `orphans` | Durable Windows orphan records; skipped on other platforms |
| `antigravity` | If an agent uses the `antigravity` driver, its ACP runtime and sign-in are present; otherwise passes without probing |
| `bridge` | The in-process runtime configuration is usable (label `Runtime`) |
| `plugins` | Installed plugins load and report no problems |
| `sqlite` | `~/.xacpx/xacpx.sqlite` opens and `PRAGMA integrity_check` passes |
| `smoke` | Optional real prompt through the configured agent; skipped unless `--smoke` |

There is no `orchestration` check and no `state.json` quarantine. Conversation state is in SQLite; `state.json` is only a path recorded by daemon/consumer-lock metadata.

## Flags

| Flag | Effect |
|---|---|
| `--verbose` | Add config/runtime paths and detail lines |
| `--smoke` | Run a minimal real agent prompt |
| `--agent <name>` | Agent for `--smoke` |
| `--workspace <name>` | Workspace for `--smoke` |
| `--fix` | Apply the safe repairs exposed by failing checks, then re-run those checks |

`--agent` and `--workspace` only affect `--smoke`. Without `--smoke`, the smoke row is `skip`.

## `--fix`

Only two repairs are currently exposed:

- **`daemon.clear-stale-lock`** — when the daemon is stopped but a stale lock file remains, remove it.
- **`runtime.ensure-private-dir`** — create the runtime directory with private permissions when it is missing.

Everything else is report-only. `--fix` does not rewrite `config.json`, delete Threads, touch the SQLite database, kill processes, or remove orphan records. Orphan cleanup stays an explicit operator action (`xacpx orphans kill --confirm`).

## Smoking an agent

```bash
xacpx doctor --smoke --agent codex --workspace backend --verbose
```

The smoke check creates a real runtime session in the workspace and sends a minimal prompt. It requires the agent to be installed and signed in. Failures report whether the agent, workspace, adapter, or permission policy is the problem.

## Related documents

- [CLI reference](./cli-reference.md)
- [Daemon module](./daemon-module.md)
- [Code Wiki](./code-wiki.md)
