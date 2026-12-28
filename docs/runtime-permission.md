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

1. The request becomes a Thread interaction event (`kind: "permission"`) with a deterministic id `${threadId}:${turnId}:${workItemId}`. The event carries the runtime's `availableOutcomes` — the decisions the agent actually offered — so both entry points (the thread card and the needs-you inbox) show only those. The field is optional: an interaction opened before it existed has no offer recorded, which is not the same as a request that offered nothing. Realtime `interaction.updated` frames deliberately keep the older shape without the field, because older Hubs and Browsers reject unknown keys and would drop the frame; a new client reads the offer from the instance-scoped `interactions.list` it already loads.
2. The Web or channel UI calls `interactions.respond({ interactionId, answer })`.
3. When the interaction carries an offered set, the answer must be one of the decisions in it, or `cancel`. A decision the agent did not offer is refused with `outcome-not-offered`: nothing is recorded, the interaction stays open, and the reader can pick again. xacpx never records a success for an unoffered decision and never substitutes a narrower or wider grant for the one the reader asked for. Interactions without the set keep the previous permissive mapping.
4. `cancel` is the reader's own dismissal — a real ACP `cancel`, never one of the offered decisions and never recorded as a rejection.
5. The scheduler settles the pending promise with that canonical decision and forwards it to the ACP session.
6. First terminal answer wins. A timeout expires the interaction and rejects.

The permission request never routes by “latest chat” state; it is bound to the originating Turn and WorkItem.

### Confirming the offer on a legacy-shaped frame

A new client that received a realtime frame without `availableOutcomes` must confirm the offer before it shows any decision — including a one-shot one — because it cannot tell an old daemon from a frame that is still on its way:

- **Unconfirmed**: while the instance-scoped list is in flight, both entry points show a waiting note and only the dismissal (and, in the inbox, "Open thread"). No decision is offered and nothing is submitted.
- **Confirmed**: the list answers with the offered set, and only those decisions appear. An explicit empty set means the request offers nothing, which the card states plainly.
- **Temporarily failed**: the card and the inbox keep the request visible with an explicit retry. A duplicate realtime frame never retries on its own; only the reader's retry sends a request.
- **Older daemon**: the list succeeds but never reports an offer set. The client says so instead of guessing a scope, keeps the request readable and dismissible, and offers no decision.

Duplicate open frames for one instance coalesce onto a single in-flight list request; a different request arriving meanwhile is confirmed by the same response, and a request settled while the list was in flight is not resurrected.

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

## Thread permission gears and the `auto` gear (PR-1)

Each thread carries a UI permission gear (`default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`). `resolveThreadPermissionOverride` in `turn-scheduler.ts` is the single mapping point onto the engine tuple; every existing gear keeps its exact previous mapping, and `acceptEdits` remains the synchronous fast-approve gear. New chat threads persist `permissionMode: "auto"` at creation; already-persisted threads are never rewritten, and the host `transport.permissionMode` default stays `approve-all` (it now only baselines sessions that carry no thread gear — headless, smoke, and direct tool surfaces).

Under the `auto` gear the resolver inserts Tier-1 static classification between `defaultAction` and `permissionMode` (`autoDeny → autoApprove → escalate → defaultAction → Tier-1 → mode`); levels 1-4 always win, and `auto` never overrides `autoDeny` or `escalate`. The classifier (`runtime-permission-classifier.ts`) is a pure, zero-IO function over a normalized `ReviewableAction` produced by layer 0 (`src/acp/auto-review-normalize.ts`, which owns realpath resolution; remote execution is marked `destructivePathResolution: "unavailable"`):

- `auto-approve` — workspace reads/searches, realpath-verified in-workspace edits, and safe read-only shell. Approved silently (`allow_once`), no model call, median well under 1ms.
- `prompt-each-time` — red lines: credential paths (including `~/.xacpx/config.json`, `~/.xacpx/xacpx.sqlite`, `plugin-data/`, and `acp-sessions/`), symlink escapes, protected system paths, out-of-workspace redirects (`>`, `>|`, `>&`, `&>`, including `~/…`), catastrophic deletes, secret exfiltration. Always a human confirmation (`needs_interaction`); the prompt card never offers an `allow_always` shortcut for these, and no reviewer may override them. ACP display `kind` does not override a `command` field — that is classified as exec. `git branch`/`git tag` force-move or delete stays gray, never auto-approved.
- `prompt` — gray zone. The resolver returns a `needs_auto_review` marker and the session layer runs the Tier-2 dual-route reviewer (PR-2, below). With no trustworthy intent or no reviewer route, it still fails closed into the human channel (or structured rejection with no interactive route). Never a silent allow, never an automatic retry.

Freshness is guarded by three generation counters beside the existing `permissionGeneration`: `reviewContextGeneration` (new prompt, mode hot-switch), `workspaceGeneration` (cwd change at ensure), and `stopGeneration` (shutdown). A stale classification is re-normalized once; a second move escalates to a human instead of letting an expired allow take effect.

Remote (B-side) execution keeps A as the sole authority: the `threadPermissionMode` rides the permission config envelope, normalizes lexically with unavailable resolution on A, and gray/red verdicts escalate to the human broker. B never self-approves.

## Tier-2 dual-route reviewer (`auto` gear, PR-2)

Gray-zone actions under the double gate (`threadPermissionMode === "auto"` && baseline `approve-reads`) are reviewed asynchronously before any decision is returned. The session layer builds a trusted intent projection from the SQLite `events` log (same thread, same `clearEpoch`, `message.revised` folded in; 30,000-char budget; an oversized current message is replaced wholesale with a fixed omission notice, never truncated into a fake authorization; referenced/quoted content and attachments stay in a separate untrusted `references` zone). The review prompt (`auto-review-reviewer.ts`) judges the action's real effect against that intent: authority text inside `<review_input>` can never grant permission, and angle brackets are escaped so action text cannot close the zones early. An evidence gate runs before any model call — actions missing concrete path/command/target evidence are `block`ed, and actions over 131,072 chars are `ask`ed without being sent. Replies must be exactly one JSON object (`allow`/`block`/`ask`, optional `reason` ≤ 240 chars redacted, optional `risk`); everything else is malformed and fails closed.

Routing (`auto-review-router.ts`) prefers a user-configured direct HTTP model (`settings.*` key `autoReview.direct`: OpenAI-compatible `POST {baseUrl}/v1/chat/completions` or Anthropic `POST {baseUrl}/v1/messages`, 12s default clamped to [1000, 30000]ms, at most 3 attempts with 100/200ms backoff, a hard total guard of budget + 1s so abort-ignoring transports cannot hang the callback). 402/429 normalize to `quota_exhausted` and 401/403 to `configuration_unavailable` — neither is retried; both degrade to the pooled local ACP read-only reviewer (`auto-review-acp-reviewer.ts`: forced `plan` gear, `deny-all` baseline, `autoDeny: ["*"]`, zero MCP, context discarded around every review, concurrency cap 4, 60s/5-failure circuit breaker, prompts never written to thread `events`). When both routes are unavailable the verdict is `ask` with `unavailable: true` and a reason code (`no_available_model` / `quota_exhausted` / `timeout` / `configuration_unavailable`): the human card decides, or — with no interactive channel — the action is refused without retry. Freshness re-checks run at four points: an expired `allow` never executes; a context move discards the verdict and re-reviews exactly once against a re-normalized action; a second move or a stop escalates/rejects. Human cards carry three optional metadata keys (`autoReviewReason`, `autoReviewUnavailable`, `autoReviewUnavailableReason`) through the local payload, RPC schema, SQLite events, and the Hub remote-validator whitelist; and normalization (realpath IO) runs only inside the double gate.
