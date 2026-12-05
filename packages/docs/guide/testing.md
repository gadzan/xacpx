# Testing

## Commands

```bash
npm test                              # typecheck + tests/unit
npm run test:unit                     # same runner
npm run test:smoke                    # real agent/channel environment
bun run --cwd packages/web test       # Vue workbench unit tests
bun run --cwd packages/web test:e2e   # Playwright, mocked /api/* + /ws/rpc
bun run build                         # dist/cli.js, plugin-api, adapter guards
```

`npm test` runs `npx tsc --noEmit` first, then `node ./scripts/run-tests.mjs` over `tests/unit/**/*.test.ts`.

## Unit tests

Unit tests live in `tests/unit/` and mirror `src/`. They must be stable and free of external services: no live agent process, no WeChat login, no network.

Rules:

1. Put new tests in `tests/unit/`, mirroring the source subdirectory.
2. Name files `*.test.ts`.
3. Do not leave temporary scripts at the repository root.
4. Do not put real-environment tests in the default suite.

The Web workbench is the one package exception: Vue and jsdom tests live in `packages/web/src/__tests__/` because they need Vite's Vue transform and the package's Vitest setup.

## Smoke tests

`tests/smoke/` verifies real ACP agent launches, credential-backed turns, and live channel adapters. It is not part of `npm test`. Typical requirements:

- An installed and authenticated agent (Codex, Claude Code, OMP, Gemini, OpenCode, ...)
- A configured channel for channel-specific cases
- External network access, a local GUI, or QR-code scanning for some cases

```bash
npm run test:smoke
xacpx doctor --smoke --agent codex --workspace backend --verbose
```

## Dry runs

Dry-run mode simulates chat without credentials and is the fastest way to check command routing and response formatting:

```bash
bun run dry-run --chat-key wx:test -- "/status"
bun run dry-run --chat-key wx:test -- "/thread new session demo" "/status"
```

Each string after `--` is one chat message.

## Layout

```text
tests/
  unit/         Default suite; mirrors src/
  integration/  Reserved for cross-module tests
  smoke/        Real-environment tests
  helpers/      Shared fixtures and test-only tools
scripts/
  run-tests.mjs Default runner
packages/web/
  src/__tests__/ Vitest (Vue/jsdom)
  e2e/           Playwright
src/            Production code only
```

`tests/integration/` is reserved for tests that clearly span modules. `tests/helpers/` holds shared fixtures; inline a helper first, extract it when reuse is real.

When adding a new test type, add a subdirectory under `tests/` rather than placing tests back in `src/`.

## Related

- [Contributing](/development/contributing)
- [Code Wiki](/development/code-wiki)
