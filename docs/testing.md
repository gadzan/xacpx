# Testing Guide

## Goal

Keep the test directory and execution entry points clear, stable, and maintainable.

Core production code goes in `src/`, and core tests go in `tests/`; don't scatter test files around source directories. The relay-web package has one explicit Vitest exception documented below.

## Directory Conventions

### `tests/unit/`

The default unit test directory.

Rules:

- The directory structure should mirror `src/` as much as possible
- By default, all stable, repeatable tests with no external-environment dependencies go here
- Both `npm test` and `npm run test:unit` run this directory

### `tests/integration/`

Reserved for tests that are genuinely cross-module and cross-boundary.

Only use this directory when a test clearly depends on multiple modules collaborating and is no longer suitable to keep in `tests/unit/`.

This repository does not yet enforce its use.

### `tests/smoke/`

Holds real-environment smoke test scripts or validations that need external dependencies:

- Real agent credentials
- Real bridge subprocess and runtime workers
- Real WeChat runtime path

These tests should not enter the default `npm test`, to avoid local or CI instability caused by environment differences.

### `tests/helpers/`

Holds test helper functions, fixture builders, and test-only utilities.

For now, if a helper is very small, you can inline it in the test file first; only extract it when reuse becomes obvious.

### `packages/web/src/__tests__/` (package exception)

Dashboard component/store tests live beside that package under `src/__tests__/` because they require
Vite's Vue transform and the package's jsdom/Vitest setup. Run them with:

```bash
bun run --cwd packages/web test
```

The root `npm test` includes this suite through `test:web`. This is the only supported test-under-`src`
exception; Node/core/package tests continue to live under `tests/unit/`.

## Default Commands

### Full Default Unit Tests

```bash
npm test
```

Equivalent to:

```bash
npx tsc --noEmit
node ./scripts/run-tests.mjs
```

By default it first runs the TypeScript type check, then recursively runs `tests/unit/**/*.test.ts`.

### Explicitly Run Unit Tests

```bash
npm run test:unit
```

This also first runs:

```bash
npx tsc --noEmit
```

### Build Verification

```bash
bun run build
```

### macOS Platform Tests

```bash
npm run test:macos
```

The macOS CI job uses this focused suite; Ubuntu continues to run `npm test`,
including all unit files and relay-web Vitest. The file list is
`MACOS_TEST_FILES` in `scripts/run-tests-lib.mjs`. Each file runs in its own Bun
process with the same prebuilds, typecheck, import lint, and timeout as the full
runner. It then runs `scripts/smoke-terminal-conpty.mjs` under Node, matching the
daemon's native-addon runtime. The focused suite does not invoke relay-web Vitest.

The selected files exercise host behavior:

| Boundary | Coverage |
| --- | --- |
| PTY | Real node-pty shell execution and output under Node; the POSIX marker cannot be satisfied by command echo |
| File watching | Real config hot reload in `main.test.ts` through the host watcher |
| File locks | Native `fs-ext` flock, crash release, registry ownership across processes, and concurrent config/terminal registry writes |
| Process lifecycle | Bootstrap ownership, worker shutdown, stdin EOF, and POSIX process groups |
| Filesystem identity | Real symlinks, inode aliases, canonical paths, workspace containment, and Git worktrees |
| SQLite | Native Bun SQLite transactions, independent connections, and reopen durability |

Keep new tests that depend on these host boundaries in the macOS list. Tests that
only inject a `platform` argument or mock the OS API remain covered by the full
Linux suite. The macOS job also retains the production build, native ACP compatibility
smoke, Node SQLite contract, and CLI/runtime benchmark.

`tests/unit/packages/channel-relay/terminal-registry-lock-recovery.test.ts` builds a
Node registry writer under `node_modules/.registry-lock-test-*` and exercises a real
held lock against a competing Bun loader: a stale mtime must not steal ownership, and
a SIGKILLed holder must release it. CI additionally runs this file in the dedicated
Windows job, where ownership uses the named-pipe guard instead of flock.

### Isolated Local CI Verification

Use a temporary worktree or checkout for builds: the runner rebuilds tracked
`packages/relay-protocol/dist` artifacts. Run child processes with a temporary
`HOME`, `USERPROFILE`, and `TMPDIR`. Set both `XACPX_CONFIG`/`WEACPX_CONFIG`,
both `XACPX_STATE`/`WEACPX_STATE`, and both plugin-home variables to paths inside
that temporary directory; clear inherited launch/IPC overrides first. Redirect
`OPENCLAW_STATE_DIR` and `CLAWDBOT_STATE_DIR` there as well.

Explicit config/state fixtures alone do not isolate every side effect:
`buildApp()` initializes an upload store under the process home. Conversely,
`buildApp()` does not acquire the daemon's runtime-consumer lock, so a running
operator daemon is not evidence that it caused a test timeout. Use bounded child
processes and inspect their exit status and complete test summaries before
attributing failures or comparing timings. `verify-stack` documents the same
home/state isolation principles; its daemon/hub stack is unnecessary for these
test-only runs.

## Rules When Adding New Tests

1. New tests go in `tests/unit/` by default; relay-web Vue/jsdom tests use its documented package exception
2. The directory structure should mirror `src/` as much as possible
3. Keep test file names as `*.test.ts`
4. Avoid leaving temporary troubleshooting scripts at the repository root
5. Don't stuff validations that need a real environment into the default test suite

## When to Put It in smoke

Prefer `tests/smoke/` over `tests/unit/` in the following cases:

- Needs a real agent session
- Needs real `~/.xacpx` state writes
- Needs a real WeChat login
- Needs external network, GUI, QR code scanning, or a local agent runtime environment

## Rules After the Migration

- `src/` holds production code only, except `packages/web/src/__tests__/` as documented above
- `tests/` holds test code only
- `scripts/` holds run scripts only, not test bodies

If you need to add a new test type in the future, prefer adding a subdirectory under `tests/` rather than stuffing tests back into `src/`.

## Session Creation Experience (Smoke)

### Self-Healing for Missing Platform Packages

Reproduction:
1. Delete `node_modules/opencode-windows-x64` under the opencode install directory.
2. In WeChat, run `/ss opencode --ws demo`.
3. Expected message sequence:
   - 🚀 Starting `opencode`…
   - 📦 Detected missing dependency `opencode-windows-x64`, auto-installing…
   - 🔄 Installation complete, verifying session startup…
   - 🚀 Starting `opencode`… (fresh progress for the verification phase, timing restarts from 0)
   - 🔧 `opencode` initializing… (waited Ns) (only when it takes a long time)
   - ✅ Session created: ...

### Self-Healing Failure

Two kinds of failure:

- **npm installation failure** (no network, permissions, etc.): all N installations — automatically attempting the precise ones (once per candidate parent-package path, covering Bun/npm/pnpm/yarn global and local node_modules) and the global one — exit non-zero. The final message title is `❌ Auto-install failed`, listing the stderr summary of each attempt (precise steps annotate the specific path), the manual command `npm install -g <pkg>`, and the log path.
- **Installation succeeds but verification still fails** (the precise install landed in the wrong dependency tree, the resource has already been cached by the agent adapter): the install exits 0 but re-running ensureSession still throws a missing dependency. The final message title is `⚠️ Auto-install was performed but failed to fix the session startup problem`, where each step shows "install performed but verification failed (precise / <path> | global)", and likewise attaches the manual command and the log path.
- **Cross-package-manager discovery**: before auto-installing, xacpx enumerates the candidate parent-package directories — the seed reported by the Bridge, the local node_modules visible to `require.resolve`, `$BUN_INSTALL`/`~/.bun/install/global/node_modules`, and `npm root -g` / `pnpm root -g` / `yarn global dir`. Directories that contain a `package.json` are used in turn as "precise" install steps.

### Progress Feedback Only

In the error-free scenario, `/ss <agent>`:
- < 3s: you only see 🚀 Starting
- ≥ 3s: after 🚀 you also see 🔧 Initializing… (waited Ns)
