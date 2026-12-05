import { describe, expect, it } from "bun:test";
import { accept, setup } from "./helpers";

describe("thread lifecycle", () => {
  it("clear advances epoch without resetting seq and invalidates switch intents", () => {
    const { db, threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    threads.switchSet(thread.id, { agent: "claude" });
    db.transaction((sql) => sql.run(
      "UPDATE threads SET policy_json = ? WHERE id = ?",
      [JSON.stringify({ parked: { id: 1 }, handoff: { text: "old" }, switch: { agent: "claude" } }), thread.id],
    ));
    const before = threads.getThread(thread.id);

    const cleared = threads.clear(thread.id);
    expect(cleared.clearEpoch).toBe(before.clearEpoch + 1);
    expect(cleared.nextSeq).toBe(before.nextSeq + 1);
    expect(cleared.switchTarget).toBeUndefined();
    expect(cleared.policy.parked).toBeUndefined();
    expect(cleared.policy.handoff).toBeUndefined();
    expect(cleared.policy.switch).toBeUndefined();

    accept(threads, thread.id, member.id, "request-2");
    const seqs = threads.timeline({ threadId: thread.id }).events.map((event) => event.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(seqs.at(-1)).toBeGreaterThan(before.nextSeq);
  });

  it("supports switch set and cancel", () => {
    const { threads, thread, workspace } = setup();
    expect(threads.switchSet(thread.id, { model: "gpt-5" }).switchTarget).toEqual({ model: "gpt-5" });
    expect(threads.switchCancel(thread.id).switchTarget).toBeUndefined();
    const created = threads.createThread({
      kind: "session",
      title: "Switched",
      workspaceId: workspace.id,
      policy: { switch: { agent: "claude" } },
    });
    expect(created.switchTarget).toEqual({ agent: "claude" });
  });

  it("forks members and bounded event history without physical bindings", () => {
    const { db, threads, thread, member } = setup();
    db.transaction((sql) => sql.run("UPDATE members SET runtime_binding_json = ? WHERE id = ?", [JSON.stringify({ session: "live" }), member.id]));
    accept(threads, thread.id, member.id, "request-1", "first");
    accept(threads, thread.id, member.id, "request-2", "second");

    const fork = threads.fork({ sourceThreadId: thread.id, throughSeq: 1, title: "Fork" });
    expect(fork.copiedEvents).toBe(1);
    expect(threads.getThread(fork.threadId).nextSeq).toBe(2);
    expect(threads.timeline({ threadId: fork.threadId }).events).toMatchObject([
      { seq: 1, kind: "message", payload: { text: "first" } },
      { seq: 2, kind: "handoff", payload: { mode: "none", sourceThreadId: thread.id, throughSeq: 1 } },
    ]);
    expect(threads.timeline({ threadId: thread.id }).events).toHaveLength(2);
    const binding = db.transaction((sql) => sql.get<{ runtime_binding_json: string | null }>(
      "SELECT runtime_binding_json FROM members WHERE thread_id = ?",
      [fork.threadId],
    )!.runtime_binding_json, "deferred");
    expect(binding).toBeNull();
  });

  it("forks an empty thread with no copied events", () => {
    const { threads, thread } = setup();
    expect(threads.fork({ sourceThreadId: thread.id }).copiedEvents).toBe(0);
  });

  it("archives and restores threads", () => {
    const { threads, thread, member } = setup();
    expect(threads.archive(thread.id).archived).toBe(true);
    expect(() => accept(threads, thread.id, member.id, "request-1")).toThrow("archived");
    expect(threads.archive(thread.id, false).archived).toBe(false);
    expect(accept(threads, thread.id, member.id, "request-1").replayed).toBe(false);
  });

  it("refuses to archive or hard-delete threads with active work", () => {
    const { threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    expect(() => threads.archive(thread.id)).toThrow("active work");
    expect(() => threads.delete(thread.id, "delete")).toThrow("active work");
  });

  it("refuses to delete a parent with active descendant work", () => {
    const { threads, thread, profile, workspace } = setup();
    const topic = threads.createThread({ kind: "topic", parentThreadId: thread.id, title: "Topic", workspaceId: workspace.id });
    const member = threads.addMember({ id: "topic-member", threadId: topic.id, profileId: profile.id });
    accept(threads, topic.id, member.id, "request-1");
    expect(() => threads.delete(thread.id, "delete")).toThrow("active work");
    expect(() => threads.archive(thread.id)).toThrow("active work");
  });

  it("blocks new descendant work while the parent is archived", () => {
    const { threads, thread, profile, workspace } = setup();
    const topic = threads.createThread({ kind: "topic", parentThreadId: thread.id, title: "Topic", workspaceId: workspace.id });
    const member = threads.addMember({ id: "topic-member", threadId: topic.id, profileId: profile.id });
    threads.archive(thread.id);
    expect(() => accept(threads, topic.id, member.id, "request-1")).toThrow("archived");
    threads.archive(thread.id, false);
    expect(accept(threads, topic.id, member.id, "request-1").replayed).toBe(false);
  });

  it("refuses to fork members under a removal barrier", () => {
    const { db, threads, thread, member, profile } = setup();
    accept(threads, thread.id, member.id, "request-1");
    db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [profile.id]));
    expect(() => threads.fork({ sourceThreadId: thread.id })).toThrow("removal barrier");
  });

  it("defaults rerouting to the current live plan", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [secondMember.id]);
    const rerouted = await threads.route(turn.turnId);
    expect(rerouted.workItemIds).toHaveLength(1);
    const work = db.transaction((sql) => sql.all<{ member_id: string; status: string }>(
      "SELECT member_id, status FROM work_items WHERE turn_id = ?",
      [turn.turnId],
    ), "deferred");
    expect(Object.fromEntries(work.map((row) => [row.member_id, row.status]))).toEqual({
      [member.id]: "cancelled",
      [secondMember.id]: "queued",
    });
  });

  it("clears active work so stale turns cannot block the thread", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [member.id, secondMember.id]);
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);

    threads.clear(thread.id);
    const statuses = db.transaction((sql) => ({
      turn: sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status,
      work: sql.all<{ status: string }>("SELECT status FROM work_items WHERE turn_id = ?", [turn.turnId]).map((row) => row.status),
      attempts: sql.all<{ status: string }>(`SELECT a.status FROM attempts a
        JOIN work_items w ON w.id = a.work_item_id WHERE w.turn_id = ?`, [turn.turnId]).map((row) => row.status),
    }), "deferred");
    expect(statuses.turn).toBe("cancelled");
    expect(statuses.work).toEqual(["cancelled", "cancelled"]);
    expect(statuses.attempts).toEqual(["cancelled", "cancelled"]);
    expect(threads.archive(thread.id).archived).toBe(true);
  });

  it("reroutes a failed member without reusing terminal work", async () => {
    let veto = true;
    const services = setup({ beforeTurn: () => veto ? { veto: "blocked" } : undefined });
    const secondProfile = services.threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: services.workspace.id });
    const secondMember = services.threads.addMember({ id: "member-2", threadId: services.thread.id, profileId: secondProfile.id });
    const turn = accept(services.threads, services.thread.id, services.member.id, "request-1");
    await services.threads.route(turn.turnId, [services.member.id, secondMember.id]);
    const failed = services.threads.claim("owner-1")!;
    await expect(services.threads.start(failed)).rejects.toThrow("blocked");

    veto = false;
    const rerouted = await services.threads.route(turn.turnId, [services.member.id]);
    expect(rerouted.workItemIds).toHaveLength(1);
    expect(rerouted.workItemIds[0]).not.toBe(failed.workItemId);
    const retry = services.threads.claim("owner-2")!;
    await expect(services.threads.start(retry)).resolves.toMatchObject({ status: "started" });
  });

  it("keeps topic forks attached and timestamps monotonic", () => {
    const { threads, thread, profile, workspace } = setup();
    const topic = threads.createThread({ kind: "topic", parentThreadId: thread.id, title: "Topic", workspaceId: workspace.id });
    const member = threads.addMember({ id: "topic-member", threadId: topic.id, profileId: profile.id });
    accept(threads, topic.id, member.id, "request-1");
    const fork = threads.fork({ sourceThreadId: topic.id });
    const forked = threads.getThread(fork.threadId);
    expect(fork.copiedEvents).toBe(1);
    expect(forked.parentThreadId).toBe(thread.id);
    expect(Date.parse(forked.updatedAt)).toBeGreaterThanOrEqual(Date.parse(forked.createdAt));
  });

  it("detaches topics and deletes thread trees", () => {
    const { threads, thread, workspace } = setup();
    const topic = threads.createThread({ kind: "topic", parentThreadId: thread.id, title: "Topic", workspaceId: workspace.id });
    threads.delete(topic.id, "detach");
    expect(threads.getThread(topic.id).parentThreadId).toBeUndefined();

    threads.delete(thread.id, "delete");
    expect(() => threads.getThread(thread.id)).toThrow("not found");
    expect(threads.getThread(topic.id).parentThreadId).toBeUndefined();
    threads.delete(topic.id, "delete");
    expect(() => threads.getThread(topic.id)).toThrow("not found");
  });

  it("cascades hard deletion to attached topics", () => {
    const { threads, thread, workspace } = setup();
    const topic = threads.createThread({ kind: "topic", parentThreadId: thread.id, title: "Topic", workspaceId: workspace.id });
    threads.delete(thread.id, "delete");
    expect(() => threads.getThread(topic.id)).toThrow("not found");
  });

  it("paginates timelines by seq cursor", () => {
    const { threads, thread, member } = setup();
    for (let index = 1; index <= 5; index++) accept(threads, thread.id, member.id, `request-${index}`);
    const first = threads.timeline({ threadId: thread.id, limit: 2 });
    const second = threads.timeline({ threadId: thread.id, afterSeq: first.nextCursor, limit: 2 });
    const third = threads.timeline({ threadId: thread.id, afterSeq: second.nextCursor, limit: 2 });
    expect(first.events.map((event) => event.seq)).toEqual([1, 2]);
    expect(second.events.map((event) => event.seq)).toEqual([3, 4]);
    expect(third.events.map((event) => event.seq)).toEqual([5]);
    expect(third.nextCursor).toBeUndefined();
  });

  it("soft-removes members without losing history", () => {
    const { db, threads, thread, member } = setup();
    const turn = accept(threads, thread.id, member.id, "request-1");
    expect(() => threads.removeMember(thread.id, member.id)).toThrow("active work");
    threads.cancel(turn.turnId);
    threads.removeMember(thread.id, member.id);
    const enabled = db.transaction((sql) => sql.get<{ enabled: number }>(
      "SELECT enabled FROM members WHERE id = ?",
      [member.id],
    )!.enabled, "deferred");
    expect(enabled).toBe(0);
  });
});
