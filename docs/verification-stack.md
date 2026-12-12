# Verification stack

`scripts/verify-stack.mjs` boots a throwaway daemon + relay hub + bundled dashboard so a
feature can be verified on the real surface (real Web UI, real RPC, real daemon) instead of
through a proxy. It is developer tooling. It is not part of `npm test` and never runs in CI.

## Commands

```bash
node ./scripts/verify-stack.mjs up [--port 18787] [--router-ready]
node ./scripts/verify-stack.mjs status
node ./scripts/verify-stack.mjs down
node ./scripts/verify-stack.mjs doctor
```

| Flag | Effect |
| --- | --- |
| `--port <n>` | Hub HTTP port. Default `18787`. |
| `--router-ready` | Writes a restricted router command and enables it, so the daemon starts with `conversations.router` availability `ready`. Without it the stack starts `disabled-by-config`, which is the honest-failure path. |

`up` prints the dashboard URL and an access token. Sign in at `/login` with that token.
Everything lives under `<tmp>/xacpx-verify-stack`, including a `manifest.json` that records the
PIDs, the port and an mtime snapshot of the real `~/.xacpx`.

## Two stacks in parallel

The state root is `join(os.tmpdir(), "xacpx-verify-stack")`, evaluated when the script starts.
On Windows, Node's `os.tmpdir()` honors the process `TMP`/`TEMP` variables (`TMPDIR` is ignored
there), so each stack gets its own root simply by launching its commands with its own pair — plus
a distinct, free `--port`.

Create a fresh, writable scratch directory per stack, set **both** variables to it once, and
reuse that same environment for every command of that stack (`up`, `status`, `down`, `doctor`) —
`os.tmpdir()` is read at process start:

```powershell
# Stack A
$env:TMP = $env:TEMP = Join-Path $env:TEMP ("vs-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force $env:TEMP | Out-Null
node scripts/verify-stack.mjs up --port 18791
node scripts/verify-stack.mjs status   # same session/environment as `up`
node scripts/verify-stack.mjs down     # same pair — leaves the other stack running
node scripts/verify-stack.mjs doctor
```

Run the equivalent once per stack in its own process/shell, each with a different scratch root
and a different free `--port`. $env:TEMP is read on the right-hand side before assignment, so
the fresh directory builds on the machine's default temp location rather than reusing another
session's fixed path.

Scope notes, so the root is not mistaken for total isolation: `down` tears down only its own
resolved root (manifest PIDs, processes referencing that root, that root's port from the
manifest). With no manifest it falls back to the default port `18787` for its still-held report
only — it never kills by port. `doctor` is mostly root-scoped, but it also read-only checks the
global default port `18787` and the fixed scheduled task name `xacpx-verify-stack`; a busy
default port or such a task is reported whatever root `doctor` ran under, and nothing in that
check kills anything. Running `down`/`doctor` with the default environment still resolves the
default root, which may belong to another session's stack — never do that against a stack you
did not start.

On POSIX, `os.tmpdir()` honors `TMPDIR` instead; the same per-process pattern applies (Node
semantics, not separately stack-tested on POSIX).

## Two daemons, one hub (same test account)

The parallel-stacks recipe above runs two independent hubs. For cross-instance
acceptance — "the same commands/plugins behave per machine" — you instead want
**two isolated daemons under one hub and one test account**, so the signed-in
Workbench lists both machines and a scenario can switch between them. This was
proven end-to-end (install a read-only `/status` replacement on daemon A only:
A served the replacement, B kept the default; disabling A left B untouched).

What differs from the single-daemon `up`:

- **Second HOME / config / runtime.** The daemon derives its runtime directory
  (`daemon.pid`, consumer lock) from its config file's directory, so the second
  daemon needs its config in its own subdirectory — sharing the stack root makes
  the second `start` fail with "xacpx is already running in the background".
  Give it its own `HOME`/`USERPROFILE`, config and state, pointed at the same
  hub URL/port.
- **Plugin home: prepare B's own, or treat A's as read-only.** `up` builds the
  workspace connector closure under `<stack>/plugins`. The verified run pointed
  B at that same directory **read-only** (connector loading only; nothing was
  installed or written through it), so B's plugin *state* (its own installed
  records and per-plugin data under its HOME) stayed separate while the built
  artifacts were shared. Prefer giving B its own plugin home copied from A's
  built `<stack>/plugins` tree before `start`, so installs on either daemon
  cannot write into the other's home; that copy-first variant was not separately
  exercised — only the shared-read run was.
- **Register as the same account.** Do not mint a second pairing token with
  `xacpx-relay add token`: every call creates a *new* account. Instead configure
  the second daemon's relay channel with the stack's existing test-account token
  (the token `up` printed). The hub registers a new instance for that account
  directly (`registerInstanceForAccount`), which is repeatable, unlike single-use
  pairing tokens.
- **Confirm same-account visibility, not just connection count.** The hub log is
  hub-wide: a second `instance connected` line (even a distinct instance id) only
  proves some daemon connected — one paired into a different account logs there
  too. What proves same-account is the signed-in list for the stack token showing
  **both** A and B online (`remote.instances.list` count 2 with both ids).
- **Teardown: stop B yourself first; do not rely on `down`'s sweep.** `down` does
  reap leftover processes whose command line references the stack root, but B's
  daemon process need not reference it (its config/env live under `b/`), so a
  sweep-only teardown cannot be counted on. Stop B on purpose, in B's own
  process environment: set the modern `XACPX_CONFIG=<stack>/b/config.json` and
  `XACPX_STATE=<stack>/b/state.json` (the core reads `XACPX_*` before legacy
  `WEACPX_*`, so a shell that already exports `XACPX_CONFIG` would otherwise
  make `stop` resolve the wrong config), plus `HOME`/`USERPROFILE=<stack>/homeB`.
  First run the existing CLI `status` under that same env and check it reports
  B's pid/config paths; only then run `stop` under the same env and confirm B's
  pid exited. Then run `down --port <port>` under A's original `TMP`/`TEMP` for
  daemon A + hub.

Worked shape (placeholders only; `<stack>=<TMP>/xacpx-verify-stack`,
`<port>=<your-stack-port>`):

```powershell
# Stack (daemon A + hub) exactly as in "Commands" above, unique TEMP root:
#   node scripts/verify-stack.mjs up --port <port> --router-ready
# Daemon B: own subdirectory so its runtime dir does not collide with A's:
#   <stack>/b/config.json  — relay channel url ws://127.0.0.1:<port>,
#                            token = the stack test-account token from `up`
#   env: HOME/USERPROFILE=<stack>/homeB, XACPX_CONFIG=<stack>/b/config.json,
#        XACPX_STATE=<stack>/b/state.json, XACPX_NO_DEFAULT_WEB=1, and
#        XACPX_PLUGIN_HOME=<stack>/pluginsB (copied from <stack>/plugins;
#        the verified run shared <stack>/plugins read-only instead)
#   node dist/cli.js start        (from a build of this checkout)
# Verify: signed in with the stack token, the instance list shows A and B
#         both online (hub.log lines alone do not prove same account).
# Teardown: in B's env above, `status` (expect B's pid/config), then CLI
#   `stop` (confirm B's pid exited), then
#   node scripts/verify-stack.mjs down --port <port>   # A's original TEMP root
```

Same-machine caveat: two daemons on one host share the OS, disk, and loopback
network, so this proves account/routing/isolation semantics, not cross-physical-
machine behaviour (real network, clocks, firewalls, and a second OS install stay
unverified). For a true two-machine run, put the second daemon on the other host
with the same recipe (own HOME/config/runtime there, same hub account) and drive
both from the one signed-in Workbench.

## What `up` builds

- `config.json` and the daemon metadata path for the isolated daemon, pointing the relay channel at the local hub; conversation state lives in its `xacpx.sqlite`.
- A plugin home holding the **workspace** builds of `@ganglion/xacpx-channel-relay` and
  `@ganglion/xacpx-relay-protocol` plus their runtime closure (`proper-lockfile`, `ws`,
  `graceful-fs`, `retry`, `signal-exit`). Published packages lag the repo, so a connector built
  from `node_modules` alone cannot speak an unreleased RPC.
- A hub SQLite database with one access token.
- The hub process and the daemon process, both detached from the invoking shell, so they
  survive the command that started them.

## Isolation rules

Each of these exists because skipping it broke a real run.

| Variable | Why |
| --- | --- |
| `HOME` | The relay connector keeps its credential in `<home>/.xacpx/relay/credential.json`. Without redirection the daemon pairs against the operator's real hub and the handshake fails with `auth-failed`. |
| `XACPX_PLUGIN_HOME` | Keeps the operator's installed plugins from being read or rewritten. |
| `XACPX_CONFIG` / `XACPX_STATE` (legacy `WEACPX_*`) | Keeps every daemon write inside the state dir. |
| `--port 18787` | A port nobody else uses. `up` refuses to start when a foreign process holds it. |

## Teardown guarantees

`down` is ordered and exception-safe. A failure in one step never skips the rest.

1. `xacpx stop` through the isolated env, which reads the pid file inside the state dir.
2. Kill the hub and daemon PIDs recorded in the manifest. Each one is re-identified by command
   line first, so a recycled PID is never signalled.
3. Sweep every process whose command line still references the state dir, and kill those too.
   This is also the recovery path when the manifest is gone.
4. Verify the port is free and no process references the state dir.
5. Diff the real `~/.xacpx` against the snapshot taken at `up`. Any change is reported as a
   problem, not silently accepted.
6. Remove the state dir entry by entry, manifest last, so one locked file cannot strand the
   rest and a failed teardown still leaves a manifest for the next `down` to read.

`doctor` is the stateless check for leftovers: a manifest with live PIDs, a busy default port,
a process referencing the state dir, or a stray scheduled task. `status` reports what is
currently running and where the logs are.

## Failure modes already handled

| Symptom | Cause | Handled by |
| --- | --- | --- |
| `auth-failed` right after connect | `HOME` not redirected, daemon reused the real relay credential | `daemonEnv` |
| `Cannot find module 'graceful-fs'` mid-run | Plugin home missing a transitive dependency | `planPluginHome` resolves the closure and fails `up` with names |
| Port already in use | Another stack, or a foreign process | `up` refuses unless it started the process |
| `EPERM` while removing the state dir | A live hub still holds `relay.db` | Kill before remove, remove entry by entry |
| A previous run crashed and left a hub | Manifest lost by a partial remove | Manifest-less `down` recovery by path |

## Adding a case

The script owns the stack, not the scenario. Drive the scenario from a browser, a CLI call, or
a throwaway script against the printed URL, then run `down` and `doctor`. Keep scenario
assertions out of this file: `tests/unit/scripts/verify-stack.test.ts` covers only the pure
planning and teardown helpers.
