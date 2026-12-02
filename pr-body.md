# Wave 2: the Runtime runs on xacpx's own ACP base — no `acpx` import left in `src/`

Wave 1 (#648) added `src/acp/` as a self-contained ACP base (client, process spawn, session
store, runtime, agent registry, model inspector) with **zero** `acpx` imports and nothing wired
to it. This PR flips every boundary over to it, so `src/` no longer imports the third-party
`acpx` package at all.

`scripts/lint-acpx-imports.mjs` now enforces the end state instead of an allowlist:

```
acpx import policy OK (src/ imports no acpx module; the Runtime uses src/acp/)
```

## What changed, boundary by boundary

- **`runtime/runtime-adapter.ts`** — built on `createNativeAcpRuntime`: no `raw()` escape hatch,
  no upstream type casts. Permission requests hand the daemon the exact ACP
  `session/request_permission` payload and map the xacpx decision back onto the agent's **own**
  offered options (exact kind, then its sibling, else cancel). Elicitation keeps the outer
  JSON-RPC `requestId` verbatim. `XacpxRuntimeAdapter` gained `setModel` and `listSessions`;
  `XacpxRuntimeEvent`, `firstSeen`, the transcript text boundary and the tool-call merge are
  unchanged, along with the permission/elicitation contracts.
- **`runtime-engine.ts`** — reads and writes the xacpx-owned `AcpSessionStore` instead of acpx
  record files. Record identity is the store key, proven against cwd + launch; history,
  delete-with-verification, and the `absent`/`failed` lookup union keep their semantics. Model
  changes now go through the worker's own `setModel` RPC (the agent's set-model path with its
  config-option fallback), and the acpx queue-owner probe is gone from model recovery — the
  retained fence is the exclusion proof.
- **`runtime-worker-main.ts` / protocol** — `setModel` and `listSessions` worker methods.
- **`engine-router.listAgentSessions`** — served by the Runtime when it has something native to
  list (a warm session of the *same* agent answers `session/list`, otherwise the sessions this
  daemon already owns for that workspace), and by the CLI lane otherwise.
- **`agent-registry.ts`** — drops `createRequire("acpx/runtime")`; the loader seam, cache and log
  key are unchanged.
- **`acpx-model-inspector.ts`** — thin wrapper over `inspectNativeAcpModels`; public signatures,
  the DI seam, the npx timeout escalation and the digest log are unchanged.
- **`runtime-capability.ts`** — probes the four native exports instead of importing
  `acpx/runtime` / reading `acpx/package.json`; `BridgeEngineCapabilities` keeps its shape.
- **`native-session-history.ts`** — native attach reads the ACP store directly through
  `mapAcpSessionMessagesToHistory`, preserving ordered text/reasoning/tool parts and the verbatim
  `machineToolName` (with `machineToolNameOf` recovery for older records). The legacy
  transport-history lane is untouched.
- **`bridge-main.ts`** — the Bridge state dir defaults to the xacpx ACP store.

## Parity fixes found while wiring

- **Turn transcript completeness.** ACP resolves the prompt *response* independently of inbound
  handler dispatch, so the turn's last `session/update` frames can still be in flight when the
  response settles. `AcpClient.prompt` now exposes a `done` promise that resolves when the turn's
  event stream closes, and the Runtime persists the agent transcript after it. Without this the
  stored history lagged one turn.
- **Transcript observation moved onto the session-update hook**, so a caller that stops draining
  events early still gets a complete stored turn.
- **Text metadata allowlist** (`origin`/`kind`/`source`) is applied at the event boundary again;
  driver-private `_meta` keys never reach the Runtime.

## Tests

Migrated from acpx record files and `adapter.raw()` to `AcpSessionStore` and the new adapter
surface: `runtime-adapter`, `runtime-agent-env`, `runtime-close-parity`, `runtime-message-limits`,
`runtime-engine`, `runtime-engine-delete`, `runtime-engine-g4-fence`, `runtime-record-compat`,
`runtime-lifecycle-g3`, `runtime-capability`, `acpx-model-inspector`, `agent-registry`,
`native-session-history`, plus a new `runtime-engine-list-agent-sessions` covering the
same-agent rule and the CLI fallback.

Two tests encoded acpx quirks that no longer exist and were rewritten rather than deleted:

- `runtime-agent-interaction-question`: without the antigravity shim the question is now a form
  elicitation like any other (the native base has no agent-name gate).
- `runtime-metadata-cache`: the cache is still proven by the `setModel` wire entry, not a
  `setConfigOption` one.

Local gates: `tsc --noEmit`, `lint:acpx-imports`, `build`, `build:packages`, `docs:check`,
`doc:i18n`, the full unit suite per-file, and the Web suite.

## Migration note

Runtime sessions now live in `<core home>/acp-sessions` instead of `~/.acpx/sessions`, so a
session created by an older build starts a fresh ACP session the first time it is used after
this change: the logical session, its conversation timeline and its queue/fence state are
untouched, but the CLI `sessions history` tail for that session starts empty. Importing the
legacy acpx records belongs with the code that reads them, i.e. Wave 3.

## Follow-ups (Wave 3)

`acpx` is still a dependency: the CLI transport, `BridgeRuntime`, `acpx-cli` and the `acpx`
adapter registry defaults are untouched here. Wave 3 removes them and the dependency itself.
