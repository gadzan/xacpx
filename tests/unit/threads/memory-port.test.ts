import { afterEach, describe, expect, test } from "bun:test";
import {
  openThreadServices,
  SqliteThreadMemory,
  type Claim,
  type PluginTurnScope,
  type ThreadService,
  type ThreadServices,
} from "../../../src/threads";

const open: ThreadServices[] = [];
afterEach(() => { for (const services of open.splice(0)) services.threads.close(); });

function setup() {
  const services = openThreadServices(":memory:");
  open.push(services);
  const workspace = services.threads.createWorkspace({ id: "ws", name: "workspace", path: "/tmp/workspace" });
  const thread = services.threads.createThread({ kind: "direct", title: "Direct", workspaceId: workspace.id });
  const profile = services.threads.createProfile({ id: "profile", name: "Agent", agent: "codex", driver: "codex", workspaceId: workspace.id });
  const member = services.threads.addMember({ id: "member", threadId: thread.id, profileId: profile.id, role: "lead" });
  const memory = new SqliteThreadMemory(services.db);
  return { ...services, workspace, thread, profile, member, memory };
}

function scopeOf(claim: Claim): PluginTurnScope {
  return {
    threadId: claim.threadId,
    turnId: claim.turnId,
    workItemId: claim.workItemId,
    attemptId: claim.attemptId,
    memberId: "member",
    clearEpoch: claim.clearEpoch,
    attemptGeneration: claim.generation,
  };
}

async function startedTurn(threads: ThreadService, threadId: string, requestId: string) {
  const accepted = threads.accept({ threadId, memberId: "member", text: `text ${requestId}`, scope: "test", source: "unit", requestId });
  const claim = threads.claim(`owner-${requestId}`, 30_000)!;
  await threads.start(claim);
  return { turnId: accepted.turnId, claim, scope: scopeOf(claim) };
}

function cursorOf(services: ThreadServices): number {
  return services.db.transaction((session) => session.get<{ memory_cursor: number }>(
    "SELECT memory_cursor FROM members WHERE id = ?", ["member"],
  )!.memory_cursor, "deferred");
}

describe("thread memory port", () => {
  test("reads a bounded page from the member cursor and reports its boundary", async () => {
    const services = setup();
    const { scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    const page = services.memory.snapshot(scope, 1);
    expect(page.cursor).toBe(0);
    expect(page.events).toHaveLength(1);
    expect(page.throughSeq).toBe(page.events[0]!.seq);
    const all = services.memory.snapshot(scope, 0);
    expect(all.events.map((event) => event.kind)).toEqual(["message", "turn.started"]);
    expect(all.throughSeq).toBe(all.events.at(-1)!.seq);
  });

  test("only a completed attempt may advance, and only once", async () => {
    const services = setup();
    const { claim, scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    const boundary = services.memory.snapshot(scope, 10).throughSeq;
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: boundary })).toBe("stale");
    expect(cursorOf(services)).toBe(0);

    await services.threads.settle({ claim, status: "completed" });
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: boundary })).toBe("advanced");
    expect(cursorOf(services)).toBe(boundary);
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: boundary })).toBe("unchanged");
    expect(cursorOf(services)).toBe(boundary);
  });

  test("a stale expected cursor, a shorter boundary or a later page is refused", async () => {
    const services = setup();
    const { claim, scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    await services.threads.settle({ claim, status: "completed" });
    const boundary = services.memory.snapshot(scope, 10).throughSeq;
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: boundary })).toBe("advanced");

    await startedTurn(services.threads, services.thread.id, "req-2");
    const later = services.memory.snapshot(scope, 10).throughSeq;
    expect(later).toBeGreaterThan(boundary);
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: later })).toBe("stale");
    expect(services.memory.advance({ scope, expectedCursor: boundary, throughSeq: boundary })).toBe("unchanged");
    expect(services.memory.advance({ scope, expectedCursor: boundary, throughSeq: boundary - 1 })).toBe("stale");
    expect(cursorOf(services)).toBe(boundary);
  });

  test("a boundary beyond the committed history is refused", async () => {
    const services = setup();
    const { claim, scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    await services.threads.settle({ claim, status: "completed" });
    const nextSeq = services.threads.getThread(services.thread.id).nextSeq;
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: nextSeq + 1 })).toBe("stale");
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: -1 })).toBe("stale");
    expect(cursorOf(services)).toBe(0);
  });

  test("a failed attempt never advances", async () => {
    const services = setup();
    const { claim, scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    await services.threads.settle({ claim, status: "failed", result: { error: "boom" } });
    const boundary = services.memory.snapshot(scope, 10).throughSeq;
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: boundary })).toBe("stale");
    expect(cursorOf(services)).toBe(0);
  });

  test("a mismatched generation or member scope is refused", async () => {
    const services = setup();
    const { claim, scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    await services.threads.settle({ claim, status: "completed" });
    const boundary = services.memory.snapshot(scope, 10).throughSeq;
    expect(services.memory.advance({ scope: { ...scope, attemptGeneration: scope.attemptGeneration + 1 }, expectedCursor: 0, throughSeq: boundary }))
      .toBe("stale");
    expect(services.memory.advance({ scope: { ...scope, memberId: "other" }, expectedCursor: 0, throughSeq: boundary })).toBe("stale");
    expect(services.memory.advance({ scope: { ...scope, threadId: "other" }, expectedCursor: 0, throughSeq: boundary })).toBe("stale");
    expect(cursorOf(services)).toBe(0);
  });

  test("clearing the thread fences every older scope", async () => {
    const services = setup();
    const { claim, scope } = await startedTurn(services.threads, services.thread.id, "req-1");
    await services.threads.settle({ claim, status: "completed" });
    const boundary = services.memory.snapshot(scope, 10).throughSeq;
    const cleared = services.threads.clear(services.thread.id);
    expect(cursorOf(services)).toBe(cleared.nextSeq);
    expect(() => services.memory.snapshot(scope, 10)).toThrow("thread was cleared");
    expect(services.memory.advance({ scope, expectedCursor: 0, throughSeq: boundary })).toBe("stale");
  });

  test("a cleared thread never replays pre-clear events, including legacy cursors", async () => {
    const services = setup();
    const first = await startedTurn(services.threads, services.thread.id, "req-1");
    await services.threads.settle({ claim: first.claim, status: "completed" });
    const beforeClear = services.memory.snapshot(first.scope, 10).throughSeq;
    expect(services.memory.advance({ scope: first.scope, expectedCursor: 0, throughSeq: beforeClear })).toBe("advanced");

    const cleared = services.threads.clear(services.thread.id);
    // Simulate a thread cleared before clear advanced member cursors.
    services.db.transaction((session) => session.run(
      "UPDATE members SET memory_cursor = 0 WHERE id = ?", ["member"],
    ), "immediate");

    const second = await startedTurn(services.threads, services.thread.id, "req-2");
    const page = services.memory.snapshot(second.scope, 10);
    expect(page.cursor).toBe(cleared.nextSeq);
    expect(page.events.every((event) => event.seq > cleared.nextSeq)).toBe(true);
    expect(page.events.some((event) => JSON.stringify(event.payload).includes("text req-1"))).toBe(false);

    await services.threads.settle({ claim: second.claim, status: "completed" });
    expect(services.memory.advance({
      scope: second.scope,
      expectedCursor: page.cursor,
      throughSeq: page.throughSeq,
    })).toBe("advanced");
    expect(cursorOf(services)).toBe(page.throughSeq);
  });
});
