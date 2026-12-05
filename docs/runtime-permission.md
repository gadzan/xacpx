# Runtime Permission

Source: [`src/bridge/engine/runtime/runtime-permission-policy.ts`](../src/bridge/engine/runtime/runtime-permission-policy.ts), [`runtime-permission-resolver.ts`](../src/bridge/engine/runtime/runtime-permission-resolver.ts), [`runtime-permission-decision.ts`](../src/bridge/engine/runtime/runtime-permission-decision.ts), [`src/threads/plugin/turn-scheduler.ts`](../src/threads/plugin/turn-scheduler.ts).

## Policy parsing

`XacpxPermissionPolicy` has `autoApprove`, `autoDeny`, `escalate: string[]`, and `defaultAction: approve | deny | escalate`.

- The value is a JSON object, a JSON string, or a readable file path. Parsed `string[]` fields must be non-empty.
- An unknown field fails closed.
- An unreadable file or invalid inline JSON throws `RUNTIME_INIT_FAILED`; it never falls back to `approve-all`.
- `nonInteractivePermissions: "fail"` makes the policy ineligible once persisted runtime bindings exist; `escalate` rules (and `defaultAction: "escalate"`) are ineligible without an interactive UI.

## Resolution

Precedence:

```text
autoDeny → autoApprove → escalate → defaultAction → permissionMode
```

`permissionMode` is `approve-all`, `approve-reads`, or `deny-all`. `approve-reads` approves only `inferredKind = read | search`; everything else follows `nonInteractivePermissions`.

Rules match exact normalized tokens from `kind`, `rawKind`, `title`, `toolName`, `title` head, and the tool input/description text. Only the rule `"*"` is a wildcard; `*` suffix, `?`, and `**` are literal.

## Decision translation

An ACP permission request offers options with `optionId` / `kind`. The runtime maps the resolved outcome to an offered option:

1. exact `kind`;
2. sibling (`allow_always` ↔ `allow_once`, `reject_always` ↔ `reject_once`);
3. `cancel`.

An option with no usable `optionId` or `kind` is dropped before it can appear in `availableOutcomes`. If no offered option matches, the request returns ACP `cancel`, not an approximated allow/reject.

## Interactive path

`TurnScheduler` installs the runtime permission callback for each execution:

1. The request becomes a Thread interaction event (`kind: "permission"`) with a deterministic id `${threadId}:${turnId}:${workItemId}`.
2. The Web or channel UI calls `interactions.respond({ interactionId, answer })`.
3. The answer must be one of `allow_once`, `allow_always`, `reject_once`, `reject_always`, `cancel`; an unknown answer becomes `reject_once`.
4. The scheduler settles the pending promise and forwards the mapped outcome to the ACP session.
5. First terminal answer wins. A timeout expires the interaction and rejects.

The permission request never routes by “latest chat” state; it is bound to the originating Turn and WorkItem.

## Live updates

`configFromRaw` is the single converter from config to the runtime permission snapshot. Changing the policy updates the engine generation and is picked up by active sessions through the engine's permission callback; it does not rewrite an in-flight ACP request.

## Fail-closed rules

- Unknown policy field, empty rule array, corrupt file, or `nonInteractivePermissions: "fail"` → the runtime refuses to start a session with `RUNTIME_ENGINE_UNSUPPORTED`.
- No matching offered option → ACP `cancel`.
- No interaction UI / timeout → `reject_once`.
- Non-interactive scheduled, peer, or recovery work cannot mint an interactive permission request.

## Tests

- `tests/unit/bridge/engine/runtime/runtime-permission-policy.test.ts`
- `tests/unit/bridge/engine/runtime/runtime-permission-resolver.test.ts`
- `tests/unit/bridge/engine/runtime/runtime-permission-decision.test.ts`
- `tests/unit/kernel/scheduler-mcp-plugins.test.ts` — interaction lifecycle.

## Related documents

- [Thread runtime](./conversation-runtime.md)
- [RPC surface](./control-module.md)
- [Code Wiki](./code-wiki.md)
