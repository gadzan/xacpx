import { describe, expect, it } from "bun:test";
import { accept, setup } from "./helpers";

describe("thread accept", () => {
  it("atomically writes receipt, message, turn, work item, and attempt", () => {
    const { db, threads, thread, member } = setup();
    const result = accept(threads, thread.id, member.id, "request-1", "hello");

    expect(result.replayed).toBe(false);
    const counts = db.transaction((sql) => ({
      receipts: sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM receipts")!.count,
      events: sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM events")!.count,
      turns: sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM turns")!.count,
      workItems: sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM work_items")!.count,
      attempts: sql.get<{ count: number }>("SELECT COUNT(*) AS count FROM attempts")!.count,
    }), "deferred");
    expect(counts).toEqual({ receipts: 1, events: 1, turns: 1, workItems: 1, attempts: 1 });
    expect(threads.timeline({ threadId: thread.id }).events[0]).toMatchObject({
      seq: 1,
      kind: "message",
      actor: "human",
      payload: { text: "hello" },
    });
  });

  it("replays the same request and rejects a conflicting fingerprint", () => {
    const { threads, thread, member } = setup();
    const first = accept(threads, thread.id, member.id, "request-1", "hello");
    const replay = accept(threads, thread.id, member.id, "request-1", "hello");
    expect(replay).toEqual({ turnId: first.turnId, replayed: true });
    expect(() => accept(threads, thread.id, member.id, "request-1", "changed")).toThrow("fingerprint conflict");
  });

  it("replays caller fingerprinted requests and detects changed content", () => {
    const { threads, thread, member } = setup();
    const base = {
      threadId: thread.id,
      memberId: member.id,
      text: "hello",
      scope: "test",
      source: "unit",
      requestId: "request-1",
      fingerprint: "client-fingerprint",
    };
    const first = threads.accept(base);
    expect(threads.accept(base)).toEqual({ turnId: first.turnId, replayed: true });
    expect(() => threads.accept({ ...base, text: "changed" })).toThrow("fingerprint conflict");
  });

  it("replays before enabled and deleting barriers but fail-closes new requests", () => {
    const { db, threads, thread, member } = setup();
    const first = accept(threads, thread.id, member.id, "request-1");
    db.transaction((sql) => {
      sql.run("UPDATE members SET enabled = 0 WHERE id = ?", [member.id]);
      sql.run("UPDATE threads SET policy_json = ? WHERE id = ?", [JSON.stringify({ status: "deleting" }), thread.id]);
    });

    expect(accept(threads, thread.id, member.id, "request-1")).toEqual({ turnId: first.turnId, replayed: true });
    expect(() => accept(threads, thread.id, member.id, "request-2")).toThrow();
  });

  it("clears receipts for hard-deleted threads", () => {
    const { threads, thread, member, profile } = setup();
    const first = accept(threads, thread.id, member.id, "request-1");
    threads.cancel(first.turnId);
    threads.delete(thread.id, "delete");

    const replacement = threads.createThread({ kind: "direct", title: "Replacement", workspaceId: thread.workspaceId });
    const replacementMember = threads.addMember({ id: "member-2", threadId: replacement.id, profileId: profile.id });
    const second = accept(threads, replacement.id, replacementMember.id, "request-1");
    expect(second.replayed).toBe(false);
    expect(second.turnId).not.toBe(first.turnId);
  });

  it("allocates seq inside the write transaction", () => {
    const { threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    accept(threads, thread.id, member.id, "request-2");
    accept(threads, thread.id, member.id, "request-3");
    expect(threads.timeline({ threadId: thread.id }).events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(threads.getThread(thread.id).nextSeq).toBe(3);
  });
});
