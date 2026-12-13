import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createXacpxKernel } from "../../../src/kernel/index";
import type { XacpxKernel } from "../../../src/kernel/context";
import { DbPlugin } from "../../../src/threads/plugin/db-plugin";
import { ThreadsPlugin } from "../../../src/threads/plugin/threads-plugin";
import {
  openThreadServices,
  SqliteDbService,
  SqliteThreadService,
  type CreateThreadBundleInput,
  type DbService,
  type DbSession,
} from "../../../src/threads";
import { rmTemp } from "../../helpers/rm-temp";

const kernels: XacpxKernel[] = [];
afterEach(async () => { await Promise.all(kernels.splice(0).map((kernel) => kernel.stop())); });

/** Injects a failure on any statement the target predicate matches. */
class InjectingDb implements DbService {
  constructor(private readonly inner: DbService, private readonly shouldFail: (sql: string) => boolean) {}
  open(path: string): void { this.inner.open(path); }
  close(): void { this.inner.close(); }
  transaction<T>(fn: (session: DbSession) => T, mode?: "deferred" | "immediate"): T {
    return this.inner.transaction((session) => fn({
      exec: (sql) => session.exec(sql),
      run: (sql, params) => this.guard(sql, () => session.run(sql, params)),
      get: (sql, params) => this.guard(sql, () => session.get(sql, params)),
      all: (sql, params) => session.all(sql, params),
    }), mode);
  }
  private guard<T>(sql: string, run: () => T): T {
    if (this.shouldFail(sql)) throw new Error("injected failure");
    return run();
  }
}

function bundle(overrides: Partial<CreateThreadBundleInput> = {}): CreateThreadBundleInput {
  return {
    ownerInstanceId: "i1",
    thread: { kind: "direct", title: "Direct" },
    workspace: { ensure: { id: "ws", name: "ws", path: "/tmp/ws" } },
    members: [{ profile: { ensure: { id: "pf", name: "Agent", agent: "codex", driver: "codex" } }, role: "lead" }],
    ...overrides,
  };
}

function counts(db: DbService) {
  return db.transaction((session) => ({
    workspaces: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM workspaces")!.n,
    threads: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM threads")!.n,
    profiles: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM profiles")!.n,
    members: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM members")!.n,
    events: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM events")!.n,
  }), "deferred");
}

describe("atomic thread creation", () => {
  test("commits thread, workspace, profile, member and the creation event together", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle());
      expect(created.thread).toMatchObject({ kind: "direct", title: "Direct", workspaceId: "ws", policy: { instanceId: "i1" } });
      expect(created.thread.nextSeq).toBe(1);
      expect(created.members).toHaveLength(1);
      expect(created.members[0]).toMatchObject({ threadId: created.thread.id, profileId: "pf", role: "lead", enabled: true });
      expect(created.event).toMatchObject({ kind: "thread.created", actor: "human", seq: 1, payload: { action: "thread.created" } });
      expect(counts(services.db)).toEqual({ workspaces: 1, threads: 1, profiles: 1, members: 1, events: 1 });
      const stored = services.threads.timeline({ threadId: created.thread.id }).events;
      expect(stored.map((event) => event.kind)).toEqual(["thread.created"]);
    } finally {
      services.threads.close();
    }
  });

  test("reuses referenced workspaces and profiles instead of duplicating them", () => {
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws", name: "Workspace", path: "/tmp/ws" });
      services.threads.createProfile({ id: "existing", name: "Existing", agent: "claude", driver: "claude", workspaceId: "ws" });
      const created = services.threads.createBundle(bundle({
        workspace: { id: "ws" },
        members: [
          { profile: { profileId: "existing" }, role: "member" },
          { profile: { ensure: { id: "fresh", name: "Fresh", agent: "codex", driver: "codex" } }, role: "lead" },
        ],
      }));
      expect(created.members.map((member) => member.profileId).sort()).toEqual(["existing", "fresh"]);
      expect(counts(services.db)).toEqual({ workspaces: 1, threads: 1, profiles: 2, members: 2, events: 1 });
    } finally {
      services.threads.close();
    }
  });

  test("refuses invalid input before writing anything", () => {
    const services = openThreadServices(":memory:");
    try {
      expect(() => services.threads.createBundle(bundle({ workspace: { id: "missing" } }))).toThrow("workspace not found: missing");
      expect(() => services.threads.createBundle(bundle({ thread: { kind: "topic", title: "Topic" } }))).toThrow("topic requires parentThreadId");
      expect(() => services.threads.createBundle(bundle({ thread: { kind: "direct", title: "Child", parentThreadId: "missing" } })))
        .toThrow("thread not found: missing");
      expect(counts(services.db)).toEqual({ workspaces: 0, threads: 0, profiles: 0, members: 0, events: 0 });
    } finally {
      services.threads.close();
    }
  });

  test("a removal barrier or a duplicate member rolls the whole bundle back", () => {
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws", name: "ws", path: "/tmp/ws" });
      services.threads.createProfile({ id: "retiring", name: "Retiring", agent: "codex", driver: "codex", workspaceId: "ws" });
      services.db.transaction((session) => session.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", ["retiring"]));
      expect(() => services.threads.createBundle(bundle({
        workspace: { id: "ws" },
        members: [{ profile: { profileId: "retiring" }, role: "lead" }],
      }))).toThrow("profile removal barrier");
      expect(counts(services.db)).toEqual({ workspaces: 1, threads: 0, profiles: 1, members: 0, events: 0 });

      expect(() => services.threads.createBundle(bundle({
        workspace: { id: "ws" },
        members: [
          { profile: { ensure: { id: "same", name: "Same", agent: "codex", driver: "codex" } }, role: "lead" },
          { profile: { profileId: "same" }, role: "member" },
        ],
      }))).toThrow("duplicate member profile: same");
      expect(counts(services.db)).toEqual({ workspaces: 1, threads: 0, profiles: 1, members: 0, events: 0 });
    } finally {
      services.threads.close();
    }
  });

  test("every write step fails closed and leaves the reopened database empty", async () => {
    const columns = ["INSERT INTO workspaces", "INSERT INTO profiles", "INSERT INTO threads", "INSERT INTO members", "INSERT INTO events"];
    for (const column of columns) {
      const dir = await mkdtemp(join(tmpdir(), "xacpx-bundle-"));
      const path = join(dir, "threads.db");
      try {
        const services = openThreadServices(path);
        const injected = new SqliteThreadService(new InjectingDb(services.db, (sql) => sql.includes(column)));
        expect(() => injected.createBundle(bundle())).toThrow("injected failure");
        expect(counts(services.db)).toEqual({ workspaces: 0, threads: 0, profiles: 0, members: 0, events: 0 });
        services.threads.close();

        const reopened = new SqliteDbService();
        reopened.open(path);
        try {
          expect(counts(reopened)).toEqual({ workspaces: 0, threads: 0, profiles: 0, members: 0, events: 0 });
        } finally {
          reopened.close();
        }
      } finally {
        await rmTemp(dir);
      }
    }
  }, 15_000);

  test("the RPC reuses the primitive and publishes its event only after the commit", async () => {
    let threadsPlugin!: ThreadsPlugin;
    const events: Array<{ type: string; event: { kind: string; seq: number } }> = [];
    const kernel = await createXacpxKernel({
      runtime: { createEngine: () => ({ start: () => {}, dispose: async () => {} }) },
      setup: async (ctx) => {
        await ctx.plugin(DbPlugin);
        await ctx.plugin(ThreadsPlugin, { instanceId: "i1" });
        threadsPlugin = (ctx as unknown as { threads: ThreadsPlugin }).threads;
      },
    });
    kernels.push(kernel);
    kernel.on("thread.event", (event) => { events.push(event as { type: string; event: { kind: string; seq: number } }); });

    const created = await kernel.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "alpha", title: "Created",
    }) as { thread: { id: string; title: string; profileId?: string; status: string; nextSeq: number } };
    expect(created.thread).toMatchObject({ title: "Created", profileId: "alpha", status: "active", nextSeq: 1 });
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("thread.event");
    expect(events[0]?.event).toMatchObject({ kind: "lifecycle", seq: 1 });
    const members = await kernel.rpc.dispatch("participants.list", { instanceId: "i1", threadId: created.thread.id }) as {
      members: Array<{ profileId: string; role: string }>;
    };
    expect(members.members).toEqual([{ profileId: "alpha", role: "lead", id: expect.any(String), threadId: created.thread.id, enabled: true, memoryCursor: "0", revision: 0 }]);

    threadsPlugin.core.createProfile({ id: "retiring", name: "Retiring", agent: "codex", driver: "codex", workspaceId: `ws_i1` });
    threadsPlugin.db.transaction((session) => session.run("UPDATE profiles SET removal_phase = 'deleting' WHERE id = ?", ["retiring"]));
    const before = events.length;
    await expect(kernel.rpc.dispatch("threads.create", {
      instanceId: "i1", kind: "direct", agent: "retiring",
    })).rejects.toThrow("profile removal barrier");
    expect(events).toHaveLength(before);
    const listed = await kernel.rpc.dispatch("threads.list", { instanceId: "i1" }) as { items: Array<{ id: string }> };
    expect(listed.items.map((thread) => thread.id)).toEqual([created.thread.id]);
  });

  test("migrates a legacy work_items table without queue_order idempotently", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xacpx-queue-order-migration-"));
    const path = join(dir, "legacy.db");
    try {
      // A pre-queue_order database: work_items exists without the column.
      const legacy = new Database(path);
      legacy.exec(`CREATE TABLE work_items (
        id TEXT PRIMARY KEY,
        turn_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        status TEXT NOT NULL,
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        round INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      legacy.close();

      const opened = new SqliteDbService();
      opened.open(path);
      try {
        const columns = opened.transaction((session) => session.all<{ name: string }>("PRAGMA table_info(work_items)"), "deferred");
        expect(columns.map((column) => column.name)).toContain("queue_order");
        expect(columns.find((column) => column.name === "queue_order")).toMatchObject({ type: "INTEGER", notnull: 1, dflt_value: "0" });
      } finally {
        opened.close();
      }

      // Reopening an already-migrated database must not throw or duplicate.
      const reopened = new SqliteDbService();
      reopened.open(path);
      try {
        const columns = reopened.transaction((session) => session.all<{ name: string }>("PRAGMA table_info(work_items)"), "deferred");
        expect(columns.filter((column) => column.name === "queue_order")).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      await rmTemp(dir);
    }
  });

  test("migrates a legacy threads table without queue_paused idempotently", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xacpx-queue-paused-migration-"));
    const path = join(dir, "legacy.db");
    try {
      const legacy = new Database(path);
      legacy.exec(`CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        parent_thread_id TEXT,
        title TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      legacy.close();

      const opened = new SqliteDbService();
      opened.open(path);
      try {
        const columns = opened.transaction((session) => session.all<{ name: string }>("PRAGMA table_info(threads)"), "deferred");
        expect(columns.map((column) => column.name)).toContain("queue_paused");
        expect(columns.find((column) => column.name === "queue_paused")).toMatchObject({ type: "INTEGER", notnull: 1, dflt_value: "0" });
      } finally {
        opened.close();
      }

      const reopened = new SqliteDbService();
      reopened.open(path);
      try {
        const columns = reopened.transaction((session) => session.all<{ name: string }>("PRAGMA table_info(threads)"), "deferred");
        expect(columns.filter((column) => column.name === "queue_paused")).toHaveLength(1);
      } finally {
        reopened.close();
      }
    } finally {
      await rmTemp(dir);
    }
  });
});
