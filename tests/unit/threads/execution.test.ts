import { describe, expect, it } from "bun:test";
import { accept, setup } from "./helpers";

function expire(db: ReturnType<typeof setup>["db"], attemptId: string) {
  db.transaction((sql) => sql.run(
    "UPDATE attempts SET lease_expires_at = ? WHERE id = ?",
    ["2000-01-01T00:00:00.000Z", attemptId],
  ));
}

function lastPayload(db: ReturnType<typeof setup>["db"], turnId: string, kind: string): Record<string, unknown> {
  return db.transaction((sql) => {
    const row = sql.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = ? ORDER BY seq DESC LIMIT 1",
      [turnId, kind],
    )!;
    return JSON.parse(row.payload_json) as Record<string, unknown>;
  }, "deferred");
}

describe("thread execution", () => {
  it("claims, starts, and settles through the unified state machine", async () => {
    const { db, threads, thread, member } = setup();
    const turn = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    expect(claim).toMatchObject({ turnId: turn.turnId, threadId: thread.id, generation: 1 });
    const started = await threads.start(claim);
    expect(started.status).toBe("started");
    await threads.settle({ claim, status: "completed", result: { text: "done" } });

    const state = db.transaction((sql) => ({
      turn: sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status,
      work: sql.get<{ status: string }>("SELECT status FROM work_items WHERE id = ?", [claim.workItemId])!.status,
      attempt: sql.get<{ status: string }>("SELECT status FROM attempts WHERE id = ?", [claim.attemptId])!.status,
    }), "deferred");
    expect(state).toEqual({ turn: "completed", work: "completed", attempt: "completed" });
    expect(lastPayload(db, turn.turnId, "turn.settled")).toMatchObject({
      status: "completed",
      turnStatus: "completed",
      turnTerminal: true,
    });
  });

  it("rejects a stale claim after recovery", async () => {
    const { db, threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    const first = threads.claim("owner-1")!;
    expire(db, first.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 1, indeterminate: 0 });
    const second = threads.claim("owner-2")!;
    expect(second.generation).toBe(first.generation + 2);
    await expect(threads.start(first)).rejects.toThrow("stale claim");
  });

  it("requeues expired unstarted claims as recovery without human authority", () => {
    const { db, threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    expire(db, claim.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 1, indeterminate: 0 });
    const attempt = db.transaction((sql) => sql.get<{ status: string; generation: number; result_json: string }>(
      "SELECT status, generation, result_json FROM attempts WHERE id = ?",
      [claim.attemptId],
    )!, "deferred");
    expect(attempt.status).toBe("pending");
    expect(attempt.generation).toBe(2);
    expect(JSON.parse(attempt.result_json).origin).toBe("recovery");
  });

  it("seals started unknown results as indeterminate", async () => {
    const { db, threads, thread, member } = setup();
    const turn = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    expire(db, claim.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 0, indeterminate: 1 });
    const statuses = db.transaction((sql) => ({
      turn: sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status,
      work: sql.get<{ status: string }>("SELECT status FROM work_items WHERE id = ?", [claim.workItemId])!.status,
      attempt: sql.get<{ status: string }>("SELECT status FROM attempts WHERE id = ?", [claim.attemptId])!.status,
    }), "deferred");
    expect(statuses).toEqual({ turn: "indeterminate", work: "indeterminate", attempt: "indeterminate" });
    expect(() => threads.delete(thread.id, "delete")).toThrow("active work");
    await threads.settle({ claim, status: "completed", result: { text: "late proof" } });
    const resolved = db.transaction((sql) => ({
      turn: sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status,
      work: sql.get<{ status: string }>("SELECT status FROM work_items WHERE id = ?", [claim.workItemId])!.status,
      attempt: sql.get<{ status: string }>("SELECT status FROM attempts WHERE id = ?", [claim.attemptId])!.status,
    }), "deferred");
    expect(resolved).toEqual({ turn: "completed", work: "completed", attempt: "completed" });
    threads.delete(thread.id, "delete");
    expect(() => threads.getThread(thread.id)).toThrow("not found");
  });

  it("retries enforced read-only work once before sealing unknown results", async () => {
    const { db, threads, thread, member } = setup();
    threads.accept({
      threadId: thread.id,
      memberId: member.id,
      text: "inspect",
      scope: "test",
      source: "unit",
      requestId: "request-1",
      sideEffectClass: "read-only",
      effectProvenance: "declared-enforced",
    });
    const first = threads.claim("owner-1")!;
    await threads.start(first);
    expire(db, first.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 1, indeterminate: 0 });
    const retryingTurn = db.transaction((sql) => sql.get<{ status: string }>(
      "SELECT status FROM turns WHERE thread_id = ?",
      [thread.id],
    )!.status, "deferred");
    expect(retryingTurn).toBe("running");

    const second = threads.claim("owner-2")!;
    expect(second.generation).toBe(3);
    await threads.start(second);
    expire(db, second.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 0, indeterminate: 1 });
  });

  it("enforces removal barriers at accept, route, claim, and start", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    expect(() => accept(threads, thread.id, member.id, "request-1")).not.toThrow();
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-2");
    db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [secondProfile.id]));
    await expect(threads.route(turn.turnId, [member.id, secondMember.id])).rejects.toThrow("removal barrier");

    db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [profile.id]));
    expect(() => accept(threads, thread.id, member.id, "request-3")).toThrow("removal barrier");
    await expect(threads.route(turn.turnId, [member.id])).rejects.toThrow("removal barrier");
    expect(threads.claim("owner-1")).toBeUndefined();
  });

  it("rechecks the removal barrier after the before-turn hook", async () => {
    const { db, threads, thread, member, profile } = setup();
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [profile.id]));
    await expect(threads.start(claim)).rejects.toThrow("removal barrier");
  });

  it("rejects start after clear advances the thread epoch", async () => {
    const { threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    threads.clear(thread.id);
    await expect(threads.start(claim)).rejects.toThrow("stale claim epoch");
  });

  it("claims post-clear work without starving on stale pending attempts", () => {
    const { threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    threads.clear(thread.id);
    const fresh = accept(threads, thread.id, member.id, "request-2");
    expect(threads.claim("owner-1")?.turnId).toBe(fresh.turnId);
  });

  it("skips blocked threads instead of starving healthy work", () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    accept(threads, thread.id, member.id, "request-1");
    db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [profile.id]));
    const healthyThread = threads.createThread({ kind: "session", title: "Healthy", workspaceId: workspace.id });
    const healthyProfile = threads.createProfile({ id: "healthy-profile", name: "Healthy", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const healthyMember = threads.addMember({ id: "healthy-member", threadId: healthyThread.id, profileId: healthyProfile.id });
    const healthyTurn = accept(threads, healthyThread.id, healthyMember.id, "request-2");
    expect(threads.claim("owner-1")?.turnId).toBe(healthyTurn.turnId);
  });

  it("seals started work with corrupt metadata instead of replaying it", async () => {
    const { db, threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    db.transaction((sql) => sql.run("UPDATE attempts SET result_json = 'not-json' WHERE id = ?", [claim.attemptId]));
    expire(db, claim.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 0, indeterminate: 1 });
  });

  it("validates the full claim identity before settlement", async () => {
    const { threads, thread, member } = setup();
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    await expect(threads.settle({ claim: { ...claim, workItemId: "wrong" }, status: "completed" }))
      .rejects.toThrow("claim identity mismatch");
    await expect(threads.settle({ claim, status: "completed" })).resolves.toBeUndefined();
  });

  it("keeps a turn running while a failed item has live siblings", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    const turnStatus = () => db.transaction((sql) => sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status, "deferred");
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [member.id, secondMember.id]);

    const first = threads.claim("owner-1")!;
    await threads.start(first);
    await threads.settle({ claim: first, status: "failed" });
    expect(turnStatus()).toBe("running");
    expect(lastPayload(db, turn.turnId, "turn.settled")).toMatchObject({
      status: "failed",
      turnStatus: "running",
      turnTerminal: false,
    });

    const second = threads.claim("owner-2")!;
    await threads.start(second);
    expect(() => threads.delete(thread.id, "delete")).toThrow("active work");
    await threads.settle({ claim: second, status: "cancelled" });
    expect(turnStatus()).toBe("failed");
    expect(lastPayload(db, turn.turnId, "turn.settled")).toMatchObject({
      status: "cancelled",
      turnStatus: "failed",
      turnTerminal: true,
    });
    threads.delete(thread.id, "delete");
  });

  it("aggregates a group turn from a successful first item to a failed terminal item", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [member.id, secondMember.id]);

    const first = threads.claim("owner-1")!;
    await threads.start(first);
    await threads.settle({ claim: first, status: "completed" });
    expect(lastPayload(db, turn.turnId, "turn.settled")).toMatchObject({
      status: "completed",
      turnStatus: "running",
      turnTerminal: false,
    });

    const second = threads.claim("owner-2")!;
    await threads.start(second);
    await threads.settle({ claim: second, status: "failed" });
    expect(lastPayload(db, turn.turnId, "turn.settled")).toMatchObject({
      status: "failed",
      turnStatus: "failed",
      turnTerminal: true,
    });
  });

  it("keeps a turn running when an indeterminate item has queued siblings", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [member.id, secondMember.id]);
    const first = threads.claim("owner-1")!;
    await threads.start(first);
    expire(db, first.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 0, indeterminate: 1 });
    const turnStatus = db.transaction((sql) => sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status, "deferred");
    expect(turnStatus).toBe("running");
    const second = threads.claim("owner-2")!;
    await expect(threads.start(second)).resolves.toMatchObject({ status: "started" });
  });

  it("completes a turn with cancelled and completed siblings", async () => {
    const { db, threads, thread, member, profile, workspace } = setup();
    const turnStatus = () => db.transaction((sql) => sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status, "deferred");
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [member.id, secondMember.id]);

    const first = threads.claim("owner-1")!;
    await threads.start(first);
    await threads.settle({ claim: first, status: "cancelled" });
    expect(turnStatus()).toBe("running");

    const second = threads.claim("owner-2")!;
    await threads.start(second);
    await threads.settle({ claim: second, status: "completed" });
    expect(turnStatus()).toBe("completed");
    expect(threads.archive(thread.id).archived).toBe(true);
  });

  it("does not consume the started retry during unstarted recovery", async () => {
    const { db, threads, thread, member } = setup();
    threads.accept({
      threadId: thread.id,
      memberId: member.id,
      text: "inspect",
      scope: "test",
      source: "unit",
      requestId: "request-1",
      sideEffectClass: "read-only",
      effectProvenance: "declared-enforced",
    });
    const unstarted = threads.claim("owner-1")!;
    expire(db, unstarted.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 1, indeterminate: 0 });

    const firstStarted = threads.claim("owner-2")!;
    await threads.start(firstStarted);
    expire(db, firstStarted.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 1, indeterminate: 0 });

    const secondStarted = threads.claim("owner-3")!;
    await threads.start(secondStarted);
    expire(db, secondStarted.attemptId);
    expect(threads.recoverExpired()).toEqual({ requeued: 0, indeterminate: 1 });
  });

  it("validates the claim before recording a post-hook veto", async () => {
    let services!: ReturnType<typeof setup>;
    services = setup({
      beforeTurn: () => {
        services.threads.clear(services.thread.id);
        return { veto: "blocked" };
      },
    });
    accept(services.threads, services.thread.id, services.member.id, "request-1");
    const claim = services.threads.claim("owner-1")!;
    await expect(services.threads.start(claim)).rejects.toThrow("stale claim epoch");
    const status = services.db.transaction((sql) => sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [claim.turnId])!.status, "deferred");
    expect(status).not.toBe("failed");
  });

  it("rechecks the removal barrier before recording a post-hook veto", async () => {
    let services!: ReturnType<typeof setup>;
    services = setup({
      beforeTurn: () => {
        services.db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [services.profile.id]));
        return { veto: "blocked" };
      },
    });
    accept(services.threads, services.thread.id, services.member.id, "request-1");
    const claim = services.threads.claim("owner-1")!;
    await expect(services.threads.start(claim)).rejects.toThrow("removal barrier");
  });

  it("records terminal turn metadata when a claim is vetoed", async () => {
    const services = setup({ beforeTurn: () => ({ veto: "blocked" }) });
    const turn = accept(services.threads, services.thread.id, services.member.id, "request-1");
    const claim = services.threads.claim("owner-1")!;
    await expect(services.threads.start(claim)).rejects.toThrow("blocked");
    expect(lastPayload(services.db, turn.turnId, "turn.failed")).toMatchObject({
      reason: "blocked",
      turnStatus: "failed",
      turnTerminal: true,
    });
  });

  it("cancels an entire turn and its physical attempts", async () => {
    const { db, threads, thread, member } = setup();
    const turn = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    threads.cancel(turn.turnId);
    const statuses = db.transaction((sql) => ({
      turn: sql.get<{ status: string }>("SELECT status FROM turns WHERE id = ?", [turn.turnId])!.status,
      work: sql.get<{ status: string }>("SELECT status FROM work_items WHERE id = ?", [claim.workItemId])!.status,
      attempt: sql.get<{ status: string }>("SELECT status FROM attempts WHERE id = ?", [claim.attemptId])!.status,
    }), "deferred");
    expect(statuses).toEqual({ turn: "cancelled", work: "cancelled", attempt: "cancelled" });
    expect(lastPayload(db, turn.turnId, "turn.cancelled")).toEqual({
      turnStatus: "cancelled",
      turnTerminal: true,
    });
  });
});
