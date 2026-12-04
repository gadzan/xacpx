import { describe, expect, it } from "bun:test";
import { accept, setup } from "./helpers";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("thread hooks", () => {
  it("never holds a SQLite transaction across an async before-turn hook", async () => {
    const entered = deferred();
    const release = deferred();
    const { threads, thread, member } = setup({
      beforeTurn: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    const starting = threads.start(claim);
    await entered.promise;
    expect(() => threads.switchSet(thread.id, { model: "gpt-5" })).not.toThrow();
    release.resolve();
    await expect(starting).resolves.toMatchObject({ status: "started" });
  });

  it("revalidates claim CAS after an async before-turn hook", async () => {
    const entered = deferred();
    const release = deferred();
    const { db, threads, thread, member } = setup({
      beforeTurn: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    const starting = threads.start(claim);
    starting.catch(() => {});
    await entered.promise;
    db.transaction((sql) => sql.run("UPDATE attempts SET generation = generation + 1 WHERE id = ?", [claim.attemptId]));
    release.resolve();
    await expect(starting).rejects.toThrow("stale claim");
  });

  it("uses the route hook and persists its work plan", async () => {
    const { db, threads, thread, member, workspace } = setup({
      route: () => ({ memberIds: ["member-2"] }),
    });
    const profile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    threads.addMember({ id: "member-2", threadId: thread.id, profileId: profile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    const routed = await threads.route(turn.turnId);
    expect(routed.workItemIds).toHaveLength(1);
    const memberIds = db.transaction((sql) => sql.all<{ member_id: string; status: string }>(
      "SELECT member_id, status FROM work_items WHERE turn_id = ? ORDER BY member_id",
      [turn.turnId],
    ), "deferred");
    expect(memberIds).toEqual([
      { member_id: "member", status: "cancelled" },
      { member_id: "member-2", status: "queued" },
    ]);
  });

  it("never holds a SQLite transaction across an async route hook", async () => {
    const entered = deferred();
    const release = deferred();
    const { threads, thread, member } = setup({
      route: async () => {
        entered.resolve();
        await release.promise;
        return { memberIds: [member.id] };
      },
    });
    const turn = accept(threads, thread.id, member.id, "request-1");
    const routing = threads.route(turn.turnId);
    await entered.promise;
    expect(() => threads.switchSet(thread.id, { model: "gpt-5" })).not.toThrow();
    expect(threads.claim("owner-1")).toBeUndefined();
    release.resolve();
    await expect(routing).resolves.toMatchObject({ turnId: turn.turnId });
    expect(threads.claim("owner-1")).toBeDefined();
  });

  it("rechecks the removal barrier after an async route hook", async () => {
    const entered = deferred();
    const release = deferred();
    let services!: ReturnType<typeof setup>;
    services = setup({
      route: async () => {
        entered.resolve();
        await release.promise;
        services.db.transaction((sql) => sql.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", [services.profile.id]));
        return { memberIds: [services.member.id] };
      },
    });
    const turn = accept(services.threads, services.thread.id, services.member.id, "request-1");
    const routing = services.threads.route(turn.turnId);
    routing.catch(() => {});
    await entered.promise;
    release.resolve();
    await expect(routing).rejects.toThrow("removal barrier");
  });

  it("runs after-turn only after settlement is committed", async () => {
    let observed = "";
    const { db, threads, thread, member } = setup({
      afterTurn: ({ turn }) => {
        observed = db.transaction((sql) => sql.get<{ status: string }>(
          "SELECT status FROM turns WHERE id = ?",
          [turn.id],
        )!.status, "deferred");
      },
    });
    const accepted = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    await threads.settle({ claim, status: "completed" });
    expect(observed).toBe("completed");
  });

  it("does not reject committed settlement when after-turn throws", async () => {
    const { db, threads, thread, member } = setup({
      afterTurn: () => { throw new Error("observer failed"); },
    });
    const turn = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    await expect(threads.settle({ claim, status: "completed" })).resolves.toBeUndefined();
    const status = db.transaction((sql) => sql.get<{ status: string }>(
      "SELECT status FROM turns WHERE id = ?",
      [turn.turnId],
    )!.status, "deferred");
    expect(status).toBe("completed");
  });

  it("does not let hook annotations forge retry provenance", async () => {
    const { db, threads, thread, member } = setup({
      beforeTurn: () => ({ annotations: { effectProvenance: "declared-enforced" } }),
    });
    threads.accept({
      threadId: thread.id,
      memberId: member.id,
      text: "inspect",
      scope: "test",
      source: "unit",
      requestId: "request-1",
      sideEffectClass: "read-only",
    });
    const claim = threads.claim("owner-1")!;
    await threads.start(claim);
    db.transaction((sql) => sql.run("UPDATE attempts SET lease_expires_at = ? WHERE id = ?", ["2000-01-01T00:00:00.000Z", claim.attemptId]));
    expect(threads.recoverExpired()).toEqual({ requeued: 0, indeterminate: 1 });
  });

  it("does not invoke before-turn for an already cancelled claim", async () => {
    let calls = 0;
    const { threads, thread, member } = setup({ beforeTurn: () => { calls++; } });
    const turn = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    threads.cancel(turn.turnId);
    await expect(threads.start(claim)).rejects.toThrow();
    expect(calls).toBe(0);
  });

  it("fails a claim instead of starving later work when before-turn throws", async () => {
    let calls = 0;
    const { threads, thread, member, workspace } = setup({
      beforeTurn: () => {
        if (calls++ === 0) throw new Error("hook failed");
      },
    });
    const secondProfile = threads.createProfile({ id: "profile-2", name: "Second", agent: "codex", driver: "codex", workspaceId: workspace.id });
    const secondMember = threads.addMember({ id: "member-2", threadId: thread.id, profileId: secondProfile.id });
    const turn = accept(threads, thread.id, member.id, "request-1");
    await threads.route(turn.turnId, [member.id, secondMember.id]);
    const failing = threads.claim("owner-1")!;
    await expect(threads.start(failing)).rejects.toThrow("hook failed");
    const next = threads.claim("owner-2")!;
    expect(next.workItemId).not.toBe(failing.workItemId);
    await expect(threads.start(next)).resolves.toMatchObject({ status: "started" });
  });

  it("fails a claimed turn when before-turn vetoes", async () => {
    const { db, threads, thread, member } = setup({ beforeTurn: () => ({ veto: "blocked" }) });
    const turn = accept(threads, thread.id, member.id, "request-1");
    const claim = threads.claim("owner-1")!;
    await expect(threads.start(claim)).rejects.toThrow("blocked");
    const status = db.transaction((sql) => sql.get<{ status: string }>(
      "SELECT status FROM turns WHERE id = ?",
      [turn.turnId],
    )!.status, "deferred");
    expect(status).toBe("failed");
    const attempt = db.transaction((sql) => sql.get<{ status: string }>(
      "SELECT status FROM attempts WHERE id = ?",
      [claim.attemptId],
    )!.status, "deferred");
    expect(attempt).toBe("failed");
  });
});
