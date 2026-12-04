## What

One unified RPC transport for the local console and the Relay Hub. Every core RPC and hot-pluggable plugin RPC now travels as `{ name, input }` and resolves through `rpcGateway.handle(...)` into Cordis `ctx.rpc`.

### channel-web
- `POST /api/rpc` calls the injected gateway and returns `{ ok, data } | { ok: false, error, code }`.
- `/ws/rpc` streams validated realtime events to the same authenticated session; token and Origin checks are the ones the local server already enforces.

### channel-relay
- `rpc.unified` requests are dispatched through the injected `RpcGateway`.
- Gateway subscriptions publish upward as `rpc.event`, sharing the connector's existing outbound queue and reconnect path.
- Without a gateway, the connector answers `rpc-unavailable` instead of hanging.

### relay
- `POST /api/rpc` takes `{ instanceId, name, input }` and forwards to the owned instance.
- `POST /api/instances/:id/rpc` accepts the new dialect while the legacy `{ type, payload }` control envelope stays untouched for Wave 4B.
- `/ws/rpc` is cookie-authenticated and account-scoped; connector `rpc.event` frames are validated before fan-out and get heartbeat/backpressure handling equivalent to `/ws`.

## Verification

- `bunx tsc --noEmit`
- `bun run build:relay`, `bun run build:channel-relay`, `bun run build:channel-web`, `bun run build:packages`
- `npm run lint:acpx-imports`, `node ./scripts/release.mjs check`, `npm run docs:check`, `npm run doc:i18n`, `npm run test:release-boundary`
- `bun test tests/unit/packages/channel-web tests/unit/packages/channel-relay/rpc-transport.test.ts tests/unit/packages/channel-relay/channel.test.ts tests/unit/packages/relay/rpc-transport.test.ts tests/unit/packages/relay/http-app.test.ts tests/unit/packages/relay/web-ws-integration.test.ts` — 128 pass
- Full `tests/unit/packages/relay`: 1,016 pass, 1 pre-existing flaky gateway-restart test (passes in isolation).

## Boundaries

Only `packages/channel-web/**`, `packages/relay/**`, `packages/channel-relay/**` and their unit tests. No `src/**`, `packages/web/**`, `packages/control-bridge/**`, `packages/relay-protocol/**`, or root manifest changes.

LOC: production +243 / −4; tests +491 / −0; total 12 files, +734 / −4.
