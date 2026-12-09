import { describe, expect, test } from "bun:test";

import {
  openThreadServices,
  type CreateThreadBundleInput,
} from "../../../src/threads";

function rejection(run: () => unknown): unknown {
  try {
    run();
    throw new Error("expected rejection");
  } catch (error) {
    return error;
  }
}

function expectRestricted(error: unknown): void {
  expect(error).toMatchObject({ code: "dedicated-workspace-restricted" });
}

function bundle(overrides: Partial<CreateThreadBundleInput> = {}): CreateThreadBundleInput {
  return {
    ownerInstanceId: "i1",
    thread: { kind: "topic", title: "Child", parentThreadId: "bot" },
    workspace: { id: "dedicated" },
    members: [{
      profile: { ensure: { id: "child-profile", name: "Child", agent: "codex", driver: "codex" } },
      role: "lead",
    }],
    ...overrides,
  };
}

function ownedServices() {
  const services = openThreadServices(":memory:");
  services.threads.createWorkspace({ id: "public", name: "public", path: "/tmp/public" });
  services.threads.createWorkspace({ id: "dedicated", name: "bot-private", path: "/tmp/bot-private", kind: "dedicated" });
  services.threads.createProfile({ id: "profile", name: "Profile", agent: "codex", driver: "codex", workspaceId: "public" });
  services.threads.createThread({ id: "bot", kind: "direct", title: "Bot", workspaceId: "public" });
  services.threads.createThread({ id: "outsider", kind: "direct", title: "Outsider", workspaceId: "public" });
  services.db.transaction((session) => {
    session.run("UPDATE threads SET workspace_id = ? WHERE id = 'bot'", ["dedicated"]);
    session.run("UPDATE threads SET policy_json = ? WHERE id = 'bot'", [
      JSON.stringify({ settings: { botWorkspace: { managed: true, workspaceId: "dedicated", path: "/tmp/bot-private" } } }),
    ]);
  }, "immediate");
  return { services, thread: services.threads, db: services.db };
}

describe("Bot-private workspace binding", () => {
  test("only the owning Bot and its direct child topics may bind or join it", () => {
    const { services, thread } = ownedServices();
    try {
      expectRestricted(rejection(() => thread.createThread({
        id: "intruder", kind: "session", title: "Intruder", workspaceId: "dedicated",
      })));
      expectRestricted(rejection(() => thread.createThread({
        id: "other-bot", kind: "direct", title: "Other Bot", workspaceId: "dedicated",
      })));
      expectRestricted(rejection(() => thread.createThread({
        id: "group", kind: "group", title: "Group", workspaceId: "dedicated",
      })));
      expectRestricted(rejection(() => thread.createThread({
        id: "wrong-child", kind: "topic", title: "Wrong child", workspaceId: "dedicated", parentThreadId: "outsider",
      })));
      expectRestricted(rejection(() => thread.createBundle(bundle({
        thread: { kind: "session", title: "Bundle intruder" },
      }))));
      expectRestricted(rejection(() => thread.createBundle(bundle({
        thread: { kind: "direct", title: "Bundle bot" },
      }))));
      expectRestricted(rejection(() => thread.createBundle(bundle({
        thread: { kind: "topic", title: "Wrong bundle child", parentThreadId: "outsider" },
      }))));
      expectRestricted(rejection(() => thread.createBundle(bundle({
        thread: { kind: "topic", title: "Owned bundle child" },
        workspace: { ensure: { id: "new-private", name: "new-private", path: "/tmp/new-private", kind: "dedicated" } },
      }))));

      const topic = thread.createThread({
        id: "child", kind: "topic", title: "Owned child", workspaceId: "dedicated", parentThreadId: "bot",
      });
      expect(topic.workspaceId).toBe("dedicated");

      thread.createThread({ id: "thief", kind: "direct", title: "Thief", workspaceId: "public" });
      services.db.transaction((session) => session.run("UPDATE threads SET policy_json = ? WHERE id = 'thief'", [
        JSON.stringify({ settings: { botWorkspace: { managed: true, workspaceId: "dedicated", path: "/tmp/bot-private" } } }),
      ]));
      expectRestricted(rejection(() => thread.createThread({
        kind: "topic", title: "Forged child", workspaceId: "dedicated", parentThreadId: "thief",
      })));
      const ownedBundle = thread.createBundle(bundle({ thread: { kind: "topic", title: "Owned bundle child", parentThreadId: "bot" } }));
      expect(ownedBundle.thread.workspaceId).toBe("dedicated");
      expect(() => thread.addMember({ threadId: "bot", profileId: "profile" })).not.toThrow();

      const group = thread.createThread({ id: "shared-group", kind: "group", title: "Group", workspaceId: "public" });
      thread.createProfile({ id: "group-profile", name: "Group profile", agent: "claude", driver: "claude", workspaceId: "public" });
      services.db.transaction((session) => session.run("UPDATE threads SET workspace_id = ? WHERE id = ?", ["dedicated", group.id]));
      expectRestricted(rejection(() => thread.addMember({ threadId: group.id, profileId: "group-profile" })));
    } finally {
      thread.close();
    }
  });

  test("a historical managed marker blocks public reuse before the SQLite kind is migrated", () => {
    const { services, thread } = ownedServices();
    try {
      services.threads.createWorkspace({ id: "legacy", name: "legacy", path: "/tmp/legacy" });
      services.db.transaction((session) => {
        session.run("UPDATE threads SET workspace_id = ? WHERE id = 'bot'", ["legacy"]);
        session.run("UPDATE threads SET policy_json = ? WHERE id = 'bot'", [
          JSON.stringify({ settings: { botWorkspace: { managed: true, workspaceId: "legacy", path: "/tmp/legacy" } } }),
        ]);
      }, "immediate");
      expectRestricted(rejection(() => thread.createThread({
        kind: "session", title: "Reuse", workspaceId: "legacy",
      })));
      const topic = thread.createThread({
        kind: "topic", title: "Owned topic", workspaceId: "legacy", parentThreadId: "bot",
      });
      expect(topic.workspaceId).toBe("legacy");
    } finally {
      thread.close();
    }
  });

  test("forking the owning Bot itself is refused while its topic fork stays inside", () => {
    const { services, thread } = ownedServices();
    try {
      expectRestricted(rejection(() => thread.fork({ sourceThreadId: "bot", title: "Bot copy" })));
      const topic = thread.createThread({
        id: "topic-source", kind: "topic", title: "Topic", workspaceId: "dedicated", parentThreadId: "bot",
      });
      const fork = thread.fork({ sourceThreadId: topic.id, title: "Topic copy", parentThreadId: "bot" });
      expect(thread.getThread(fork.threadId).workspaceId).toBe("dedicated");
    } finally {
      thread.close();
    }
  });

  test("an ensured dedicated workspace is rejected before any row is written", () => {
    const services = openThreadServices(":memory:");
    try {
      expectRestricted(rejection(() => services.threads.createBundle(bundle({
        workspace: { ensure: { id: "new-private", name: "new-private", path: "/tmp/new-private", kind: "dedicated" } },
      }))));
      const counts = services.db.transaction((session) => ({
        threads: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM threads")!.n,
        workspaces: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM workspaces")!.n,
        members: session.get<{ n: number }>("SELECT COUNT(*) AS n FROM members")!.n,
      }), "deferred");
      expect(counts).toEqual({ threads: 0, workspaces: 0, members: 0 });
    } finally {
      services.threads.close();
    }
  });
});
