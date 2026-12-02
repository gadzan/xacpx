import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import { createXacpxRuntimeAdapter, mapEvents, type XacpxRuntimeAdapter, type XacpxRuntimeSessionHandle } from "../../../../../src/bridge/engine/runtime/runtime-adapter";
import { AcpSessionStore } from "../../../../../src/acp/acp-session-store";
import { rmTemp } from "../../../../helpers/rm-temp";
import { mapRuntimeToolEvent } from "../../../../../src/bridge/engine/runtime-engine";
// Prove the xacpx-owned native ACP Runtime public contract works end-to-end —
// import → createRuntime → ensure → startTurn → completed result — against
// tests/fixtures/mock-acp-agent.mjs. The session record must be visible through
// the same stateDir AcpSessionStore the native history readers use.
const MOCK_AGENT = resolve(import.meta.dir, "../../../../fixtures/mock-acp-agent.mjs");

test("runtime adapter drives a full turn through native ACP runtime + mock ACP agent", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-runtime-poc-"));
  // Keep the adapter/handles outside the try so finally can release the ACP
  // agent child: on Windows a live child keeps the state directory locked.
  let adapter: XacpxRuntimeAdapter | undefined;
  const handles: Array<XacpxRuntimeSessionHandle> = [];
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      // Narrow per-worker registry: exact argv override with spaced args.
      agentOverrides: { mock: [process.execPath, MOCK_AGENT, "--custom-arg with spaces", "quoted=value"] },
    });
    // Public contract only: ensure → startTurn → result.
    const handle = await adapter.ensure({
      sessionKey: "poc-session",
      agent: "mock",
      cwd: stateDir,
    });
    handles.push(handle);
    expect(handle.sessionKey).toBe("poc-session");
    expect(handle.agentSessionId).toBeTypeOf("string");
    expect(handle.agentSessionId!.length).toBeGreaterThan(0);

    const turn = adapter.startTurn({
      handle,
      text: "hello from xacpx",
    });
    await turn.promptStarted;
    const events: Array<{ type: string; text?: string }> = [];
    for await (const event of turn.events) {
      events.push({ type: event.type, ...(event.type === "text_delta" ? { text: event.text } : {}) });
    }
    const result = await turn.result;
    expect(result.status).toBe("completed");
    // Mock agent echoes argv=<JSON> — verify exact argv boundaries survived un-split.
    const textDelta = events.find((e) => e.type === "text_delta")?.text ?? "";
    expect(textDelta).toContain("--custom-arg with spaces");
    expect(textDelta).toContain("quoted=value");

    // The persisted native ACP record is discoverable by logical session key
    // through the canonical stateDir store (one hashed JSON file per session).
    const record = await new AcpSessionStore(stateDir).load(handle.sessionKey);
    expect(record).toMatchObject({
      sessionKey: "poc-session",
      acpSessionId: handle.agentSessionId,
      agent: "mock",
      cwd: stateDir,
      closed: false,
    });

    const status = await adapter.getStatus(handle);
    expect(status).toMatchObject({
      acpxRecordId: handle.acpxRecordId,
      backendSessionId: handle.agentSessionId,
    });
  } finally {
    for (const handle of handles) {
      await adapter?.close(handle).catch(() => {});
    }
    await rmTemp(stateDir);
  }
}, 30_000);

test("adapter-scoped ensure/startTurn/cancel surface through the narrow interface", () => {
  const adapter = createXacpxRuntimeAdapter({
    stateDir: join(tmpdir(), "unused-poc2"),
    permissionMode: "approve-all",
    nonInteractivePermissions: "deny",
  });
  expect(typeof adapter.ensure).toBe("function");
  expect(typeof adapter.startTurn).toBe("function");
  expect(typeof adapter.setMode).toBe("function");
  expect(typeof adapter.close).toBe("function");
});

test("adapter setConfigOption returns the agent-accepted snapshot (B3)", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-adapter-cfg-"));
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT] },
    });
    handle = await adapter.ensure({ sessionKey: "cfg-session", agent: "mock", cwd: stateDir });
    // The mock agent accepts with an empty option list — the narrow snapshot
    // still comes back instead of void.
    const snapshot = await adapter.setConfigOption(handle, "model", "mock-model");
    expect(snapshot).toEqual({ options: [] });
    await adapter.close(handle, { discardPersistentState: true });
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("adapter processLifecycle observes the direct-agent launch (B2)", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "xacpx-adapter-lease-"));
  let adapter: XacpxRuntimeAdapter | undefined;
  let handle: XacpxRuntimeSessionHandle | undefined;
  try {
    const seen: Array<{ hook: string; launchId: string; scope: string; pid?: number }> = [];
    adapter = createXacpxRuntimeAdapter({
      stateDir,
      permissionMode: "approve-all",
      nonInteractivePermissions: "deny",
      agentOverrides: { mock: [process.execPath, MOCK_AGENT] },
      processLifecycle: {
        onBeforeSpawn: (launch) => {
          seen.push({ hook: "beforeSpawn", launchId: launch.launchId, scope: launch.scope.kind });
        },
        onSpawned: (started) => {
          seen.push({ hook: "spawned", launchId: started.launchId, scope: started.scope.kind, pid: started.pid });
        },
      },
    });
    handle = await adapter.ensure({ sessionKey: "lease-session", agent: "mock", cwd: stateDir });
    const turn = adapter.startTurn({ handle, text: "hello lease" });
    await turn.promptStarted;
    for await (const _event of turn.events) {
      /* drain */
    }
    expect((await turn.result).status).toBe("completed");
    // The Runtime spawn is admitted and observed with a real child pid —
    // no inference from records or snapshots.
    const before = seen.find((s) => s.hook === "beforeSpawn");
    const spawned = seen.find((s) => s.hook === "spawned");
    expect(before?.scope).toBe("runtime-session");
    expect(spawned?.launchId).toBe(before?.launchId);
    expect(spawned?.pid).toBeGreaterThan(0);
    await adapter.close(handle, { discardPersistentState: true });
  } finally {
    if (handle) await adapter?.close(handle, { discardPersistentState: true }).catch(() => {});
    await rmTemp(stateDir);
  }
}, 30_000);

test("mapEvents passes normalized plan entries through, preserving explicit empty", async () => {
  async function* upstream(): AsyncIterable<never> {
    yield {
      type: "status",
      text: "plan: first",
      tag: "plan",
      entries: [
        { content: "first", status: "in_progress", priority: "high" },
        { content: "  ", status: "pending" },
        { content: "bad-status", status: "bogus" },
        "nope",
      ],
    } as never;
    yield { type: "status", text: "plan updated", tag: "plan", entries: [] } as never;
    yield { type: "status", text: "plan: legacy", tag: "plan" } as never;
    yield {
      type: "status",
      text: "plan: junk",
      tag: "plan",
      entries: [{ content: "junk", status: "bogus" }],
    } as never;
  }
  const events = [];
  for await (const event of mapEvents(upstream())) events.push(event);
  expect(events[0]).toEqual({
    type: "status",
    text: "plan: first",
    tag: "plan",
    entries: [{ content: "first", status: "in_progress", priority: "high" }],
  });
  expect(events[1]).toEqual({ type: "status", text: "plan updated", tag: "plan", entries: [] });
  // No list upstream → no entries key downstream (text-only legacy plan).
  expect(events[2]).toEqual({ type: "status", text: "plan: legacy", tag: "plan" });
  // Non-empty but wholly unusable → absence, never a clearing replacement.
  expect(events[3]).toEqual({ type: "status", text: "plan: junk", tag: "plan" });
});
test("mapEvents carries firstSeen on yielded tool_call events (P1-1 regression)", async () => {
  // The exact defect a PR review caught: the merge layer stamped firstSeen on its
  // cached snapshot, but the event handed to the host dropped it, so the Runtime
  // engine never produced durationMs while the CLI engine did. The field must
  // survive the adapter boundary on EVERY frame, not just the first.
  async function* upstream(): AsyncIterable<never> {
    yield { type: "tool_call", text: "Bash", tag: "tool_call", toolCallId: "tc-1", title: "Bash", status: "pending", kind: "execute" } as never;
    yield { type: "tool_call", text: "Bash", tag: "tool_call_update", toolCallId: "tc-1", title: "Bash", status: "in_progress" } as never;
    yield { type: "tool_call", text: "Bash", tag: "tool_call_update", toolCallId: "tc-1", status: "completed" } as never;
  }
  const events: Array<Record<string, unknown>> = [];
  for await (const event of mapEvents(upstream())) events.push(event as unknown as Record<string, unknown>);

  expect(events).toHaveLength(3);
  for (const event of events) {
    expect(event.type).toBe("tool_call");
    expect(typeof event.firstSeen).toBe("number");
  }
  // One stamp for the whole call: re-stamping per frame would inflate durationMs.
  expect(events[1]!.firstSeen).toBe(events[0]!.firstSeen);
  expect(events[2]!.firstSeen).toBe(events[0]!.firstSeen);

  // And the host can actually derive a duration from what it receives.
  const toolEvent = mapRuntimeToolEvent(events[2] as never);
  expect(toolEvent.durationMs).toBeGreaterThanOrEqual(0);
  expect(toolEvent.startedAt).toBeUndefined();
});
