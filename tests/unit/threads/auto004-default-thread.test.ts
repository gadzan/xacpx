import { describe, expect, it } from "bun:test";
import { openThreadServices, type CreateThreadBundleInput } from "../../../src/threads";
import { resolveThreadPermissionOverride } from "../../../src/threads/plugin/turn-scheduler";

// AUTO-004 PR-1 default landing: NEW chat threads persist the `auto` gear;
// existing persisted threads are never rewritten by the new default.
function bundle(overrides: Partial<CreateThreadBundleInput> = {}): CreateThreadBundleInput {
  return {
    ownerInstanceId: "i1",
    thread: { kind: "direct", title: "Direct" },
    workspace: { ensure: { id: "ws", name: "ws", path: "C:/Users/gadzan/AppData/Local/Temp/ws" } },
    members: [{ profile: { ensure: { id: "pf", name: "Agent", agent: "codex", driver: "codex" } }, role: "lead" }],
    ...overrides,
  };
}

describe("AUTO-004 new-thread default gear", () => {
  it("a new chat thread persists permissionMode=auto and resolves to the auto gear", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle());
      const settings = (created.thread.policy as { settings?: Record<string, unknown> }).settings;
      expect(settings?.permissionMode).toBe("auto");
      expect(resolveThreadPermissionOverride(settings)).toEqual({
        permissionMode: "approve-reads",
        threadPermissionMode: "auto",
      });
    } finally {
      services.threads.close();
    }
  });

  it("an explicit gear at creation wins over the default (never overwritten)", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle({
        thread: { kind: "direct", title: "Direct", policy: { settings: { permissionMode: "plan" } } },
      }));
      const settings = (created.thread.policy as { settings?: Record<string, unknown> }).settings;
      expect(settings?.permissionMode).toBe("plan");
    } finally {
      services.threads.close();
    }
  });

  it("group lead threads do not receive the interactive default (AUTO-012)", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle({
        thread: { kind: "group", title: "Lead", usage: "chat" },
      }));
      const settings = (created.thread.policy as { settings?: Record<string, unknown> }).settings;
      expect(settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });

  it("session-kind worker threads do not receive the interactive default (AUTO-012)", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle({
        thread: { kind: "session", title: "Worker", usage: "chat" },
      }));
      const settings = (created.thread.policy as { settings?: Record<string, unknown> }).settings;
      expect(settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });

  it("team-internal threads do not receive the interactive default", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle({
        thread: { kind: "direct", title: "Internal", usage: "team-internal" },
      }));
      const settings = (created.thread.policy as { settings?: Record<string, unknown> }).settings;
      expect(settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });

  it("other settings keys survive the default injection", () => {
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle(bundle({
        thread: { kind: "direct", title: "Direct", policy: { settings: { model: "gpt-x" } } },
      }));
      expect((created.thread.policy as { settings?: Record<string, unknown> }).settings).toEqual({
        model: "gpt-x",
        permissionMode: "auto",
      });
    } finally {
      services.threads.close();
    }
  });
});

describe("AUTO-008 createThread direct-insert parity", () => {
  it("a direct-inserted chat thread also persists the auto default", async () => {
    const { openThreadServices } = await import("../../../src/threads");
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws2", name: "ws2", path: "C:/Users/gadzan/AppData/Local/Temp/ws2" });
      const thread = services.threads.createThread({ kind: "direct", title: "Direct", workspaceId: "ws2" });
      expect((thread.policy as { settings?: Record<string, unknown> }).settings?.permissionMode).toBe("auto");
    } finally {
      services.threads.close();
    }
  });

  it("a direct-inserted group thread does not receive the auto default (AUTO-012 R2)", async () => {
    const { openThreadServices } = await import("../../../src/threads");
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws2", name: "ws2", path: "C:/Users/gadzan/AppData/Local/Temp/ws2" });
      const thread = services.threads.createThread({ kind: "group", title: "Lead", workspaceId: "ws2" });
      expect((thread.policy as { settings?: Record<string, unknown> }).settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });

  it("a direct-inserted session thread does not receive the auto default (AUTO-012 R2)", async () => {
    const { openThreadServices } = await import("../../../src/threads");
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws2", name: "ws2", path: "C:/Users/gadzan/AppData/Local/Temp/ws2" });
      const thread = services.threads.createThread({ kind: "session", title: "Worker", workspaceId: "ws2" });
      expect((thread.policy as { settings?: Record<string, unknown> }).settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });

  it("a direct-inserted topic thread does not receive the auto default (AUTO-012 R2)", async () => {
    const { openThreadServices } = await import("../../../src/threads");
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws2", name: "ws2", path: "C:/Users/gadzan/AppData/Local/Temp/ws2" });
      const parent = services.threads.createThread({ kind: "direct", title: "Parent", workspaceId: "ws2" });
      const thread = services.threads.createThread({ kind: "topic", title: "Topic", workspaceId: "ws2", parentThreadId: parent.id });
      expect((thread.policy as { settings?: Record<string, unknown> }).settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });

  it("a direct-inserted team-internal thread does not receive the auto default (AUTO-012 R2)", async () => {
    const { openThreadServices } = await import("../../../src/threads");
    const services = openThreadServices(":memory:");
    try {
      services.threads.createWorkspace({ id: "ws2", name: "ws2", path: "C:/Users/gadzan/AppData/Local/Temp/ws2" });
      const thread = services.threads.createThread({ kind: "direct", title: "Internal", workspaceId: "ws2", usage: "team-internal" });
      expect((thread.policy as { settings?: Record<string, unknown> }).settings?.permissionMode).toBeUndefined();
    } finally {
      services.threads.close();
    }
  });
});
