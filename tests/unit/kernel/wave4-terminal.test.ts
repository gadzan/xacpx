import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";

import type { TerminalAttachResult, TerminalCreateInput, TerminalService, TerminalSessionInfo } from "../../../src/kernel/ports/terminal-service.js";
import { cleanupRoot, bootWave4, INSTANCE, tempRoot } from "./wave4-helpers.js";

const roots: string[] = [];

afterEach(async () => {
  while (roots.length > 0) await cleanupRoot(roots.pop()!);
});

class FakeTerminal implements TerminalService {
  readonly sessions = new Map<string, TerminalSessionInfo>();
  readonly buffers = new Map<string, string>();
  readonly writes: string[] = [];
  readonly resizes: Array<{ cols: number; rows: number }> = [];
  /** Session whose buffer is still empty: its attach must report lastSeq -1. */
  emptyId = "";
  private next = 1;

  create(input: TerminalCreateInput): { terminalId: string } {
    const terminalId = `t${this.next++}`;
    this.sessions.set(terminalId, {
      terminalId,
      cwd: input.cwd,
      alive: true,
      bufferBytes: Buffer.byteLength(this.buffers.get(terminalId) ?? "", "utf8"),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      createdAt: new Date().toISOString(),
    });
    return { terminalId };
  }

  attach(terminalId: string): TerminalAttachResult {
    if (!this.sessions.has(terminalId)) return { ok: false };
    const buffer = this.buffers.get(terminalId) ?? "";
    return { ok: true, buffer, lastSeq: terminalId === this.emptyId ? -1 : 7 };
  }

  write(_terminalId: string, data: string): void { this.writes.push(data); }
  resize(_terminalId: string, cols: number, rows: number): void { this.resizes.push({ cols, rows }); }
  close(terminalId: string): void { this.sessions.delete(terminalId); }
  disposeAll(): void { this.sessions.clear(); }
  listSessions(): TerminalSessionInfo[] { return [...this.sessions.values()]; }
}

async function bootTerminal() {
  const root = tempRoot("xacpx-wave4-terminal-");
  roots.push(root);
  mkdirSync(join(root, "ws"), { recursive: true });
  const terminal = new FakeTerminal();
  const instance = await bootWave4(root, { terminal: { service: terminal } });
  instance.threads.db.transaction((session) => session.run(
    `INSERT INTO threads(id, kind, title, workspace_id, policy_json, created_at, updated_at)
     VALUES (?, 'session', 'Terminal test', 'home', '{}', ?, ?)`,
    ["thread-1", new Date().toISOString(), new Date().toISOString()],
  ), "immediate");
  const opened = await instance.rpc.dispatch("terminal.open", {
    instanceId: INSTANCE, threadId: "thread-1", cols: 80, rows: 24,
  }) as { terminalId: string };
  terminal.buffers.set(opened.terminalId, "x".repeat(2000));
  return { root, terminal, instance, sessionId: opened.terminalId };
}

async function bootTerminalEmpty() {
  const root = tempRoot("xacpx-wave4-terminal-empty-");
  roots.push(root);
  mkdirSync(join(root, "ws"), { recursive: true });
  const terminal = new FakeTerminal();
  const instance = await bootWave4(root, { terminal: { service: terminal } });
  instance.threads.db.transaction((session) => session.run(
    `INSERT INTO threads(id, kind, title, workspace_id, policy_json, created_at, updated_at)
     VALUES (?, 'session', 'Empty terminal', 'home', '{}', ?, ?)`,
    ["thread-1", new Date().toISOString(), new Date().toISOString()],
  ), "immediate");
  const opened = await instance.rpc.dispatch("terminal.open", {
    instanceId: INSTANCE, threadId: "thread-1", cols: 80, rows: 24,
  }) as { terminalId: string };
  terminal.emptyId = opened.terminalId;
  return { root, terminal, instance, sessionId: opened.terminalId };
}

describe("Wave 4 terminal sessions", () => {
  test("resolves a Bot-private workspace for its own terminal and fails closed for unknown threads", async () => {
    const root = tempRoot("xacpx-wave4-terminal-private-");
    roots.push(root);
    const privateCwd = join(root, "private");
    mkdirSync(privateCwd, { recursive: true });
    const terminal = new FakeTerminal();
    const instance = await bootWave4(root, { terminal: { service: terminal } });
    try {
      const timestamp = new Date().toISOString();
      instance.threads.db.transaction((session) => {
        session.run(
          `INSERT INTO workspaces (id, name, path, kind, created_at, updated_at)
           VALUES ('bot-private', 'bot-private', ?, 'dedicated', ?, ?)`,
          [privateCwd, timestamp, timestamp],
        );
        session.run(
          `INSERT INTO threads (id, kind, title, workspace_id, policy_json, created_at, updated_at)
           VALUES ('bot-thread', 'direct', 'Bot', 'bot-private', '{}', ?, ?)`,
          [timestamp, timestamp],
        );
      }, "immediate");
      const opened = await instance.rpc.dispatch("terminal.open", {
        instanceId: INSTANCE, threadId: "bot-thread", cols: 80, rows: 24,
      }) as { terminalId: string };
      expect(terminal.sessions.get(opened.terminalId)?.cwd).toBe(privateCwd);
      await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId: opened.terminalId, viewerId: "private-viewer",
      });
      const closedPrivate = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId: opened.terminalId, viewerId: "private-viewer",
      }) as { closed: boolean; outcome: string; viewerCount: number };
      expect(closedPrivate).toMatchObject({ closed: true, outcome: "closed", viewerCount: 0 });
      expect(terminal.sessions.has(opened.terminalId)).toBe(false);
      await expect(instance.rpc.dispatch("terminal.open", {
        instanceId: INSTANCE, threadId: "missing-thread", cols: 80, rows: 24,
      })).rejects.toMatchObject({ code: "unknown-thread" });
    } finally {
      await instance.stop();
    }
  });

  test("empty PTY attach/replay keep lastSeq -1 instead of failing schema validation", async () => {
    const { terminal, instance } = await bootTerminalEmpty();
    try {
      const attached = await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId: terminal.emptyId, viewerId: "viewer-1",
      }) as { buffer: string; replay: string; lastSeq: number; canWrite: boolean };
      expect(attached).toMatchObject({ buffer: "", replay: "", lastSeq: -1, canWrite: true });
      const replay = await instance.rpc.dispatch("plugin.terminal.replay", {
        instanceId: INSTANCE, sessionId: terminal.emptyId,
      }) as { buffer: string; lastSeq: number; bufferBytes: number };
      expect(replay).toMatchObject({ buffer: "", lastSeq: -1, bufferBytes: 0 });
    } finally {
      await instance.stop();
    }
  });

  test("lists thread-bound sessions and replays a bounded tail to multiple viewers", async () => {
    const { terminal, instance, sessionId } = await bootTerminal();
    try {
      const list = await instance.rpc.dispatch("plugin.terminal.sessions", {
        instanceId: INSTANCE, threadId: "thread-1",
      }) as { sessions: Array<{ id: string; threadId?: string; viewerCount: number; bufferBytes: number }> };
      expect(list.sessions).toHaveLength(1);
      expect(list.sessions[0]).toMatchObject({ id: sessionId, threadId: "thread-1", viewerCount: 0 });

      const first = await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-1", maxBytes: 1024,
      }) as { canWrite: boolean; controllerId?: string; viewerCount: number; truncated: boolean; buffer: string; lastSeq: number };
      expect(first).toMatchObject({ canWrite: true, controllerId: "viewer-1", viewerCount: 1, truncated: true, lastSeq: 7 });
      expect(Buffer.byteLength(first.buffer, "utf8")).toBe(1024);

      const observer = await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2",
      }) as { canWrite: boolean; controllerId?: string; viewerCount: number; truncated: boolean };
      expect(observer).toMatchObject({ canWrite: false, controllerId: "viewer-1", viewerCount: 2, truncated: false });
      await expect(instance.rpc.dispatch("plugin.terminal.write", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2", dataBase64: Buffer.from("nope").toString("base64"),
      })).rejects.toMatchObject({ code: "not-controller" });
      await instance.rpc.dispatch("plugin.terminal.write", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-1", dataBase64: Buffer.from("yes").toString("base64"),
      });
      await expect(instance.rpc.dispatch("plugin.terminal.resize", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2", cols: 100, rows: 30,
      })).rejects.toMatchObject({ code: "not-controller" });
      await instance.rpc.dispatch("plugin.terminal.resize", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-1", cols: 120, rows: 40,
      });
      expect(terminal.writes).toEqual(["yes"]);
      expect(terminal.resizes).toEqual([{ cols: 120, rows: 40 }]);

      const stolen = await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-3", takeover: true, maxBytes: 512,
      }) as { canWrite: boolean; controllerId?: string; viewerCount: number; viewers: string[] };
      expect(stolen).toMatchObject({ canWrite: true, controllerId: "viewer-3", viewerCount: 3 });
      expect(stolen.viewers).toEqual(["viewer-1", "viewer-2", "viewer-3"]);

      const replay = await instance.rpc.dispatch("plugin.terminal.replay", {
        instanceId: INSTANCE, sessionId, maxBytes: 2048,
      }) as { buffer: string; truncated: boolean; bufferBytes: number };
      expect(replay.buffer).toHaveLength(2000);
      expect(replay.truncated).toBe(false);

      const takeover = await instance.rpc.dispatch("plugin.terminal.takeover", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2",
      }) as { controllerId: string; previousControllerId?: string; viewerCount: number };
      expect(takeover).toMatchObject({ controllerId: "viewer-2", previousControllerId: "viewer-3", viewerCount: 3 });
      await expect(instance.rpc.dispatch("plugin.terminal.write", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-1", dataBase64: Buffer.from("no").toString("base64"),
      })).rejects.toMatchObject({ code: "not-controller" });
      await instance.rpc.dispatch("plugin.terminal.write", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2", dataBase64: Buffer.from("controller").toString("base64"),
      });
      expect(terminal.writes).toContain("controller");

      const detached = await instance.rpc.dispatch("plugin.terminal.detach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2",
      }) as { detached: boolean; controllerId?: string; viewerCount: number; viewers: string[] };
      expect(detached).toMatchObject({ detached: true, controllerId: "viewer-1", viewerCount: 2 });
      expect(detached.viewers).toEqual(["viewer-1", "viewer-3"]);
      const detachedAgain = await instance.rpc.dispatch("plugin.terminal.detach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-2",
      }) as { detached: boolean };
      expect(detachedAgain.detached).toBe(false);

      const after = await instance.rpc.dispatch("plugin.terminal.sessions", {
        instanceId: INSTANCE,
      }) as { sessions: Array<{ viewerCount: number; controllerId?: string }> };
      expect(after.sessions[0]).toMatchObject({ viewerCount: 2, controllerId: "viewer-1" });
      expect(terminal.sessions.size).toBe(1);

      await expect(instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId: "missing", viewerId: "viewer-4",
      })).rejects.toMatchObject({ code: "unknown-session" });
      await expect(instance.rpc.dispatch("plugin.terminal.replay", {
        instanceId: "other", sessionId,
      })).rejects.toMatchObject({ code: "instance-mismatch" });
      await expect(instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, viewerId: "viewer-4",
      })).rejects.toMatchObject({ code: "invalid-session" });
    } finally {
      await instance.stop();
    }
  });

  test("caps viewers at 200 and keeps the controller", async () => {
    const { instance, sessionId } = await bootTerminal();
    try {
      await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-0",
      });
      for (let index = 1; index <= 200; index += 1) {
        await instance.rpc.dispatch("plugin.terminal.attach", {
          instanceId: INSTANCE, sessionId, viewerId: `viewer-${index}`,
        });
      }
      const list = await instance.rpc.dispatch("plugin.terminal.sessions", {
        instanceId: INSTANCE,
      }) as { sessions: Array<{ viewerCount: number; controllerId?: string }> };
      expect(list.sessions[0]).toMatchObject({ viewerCount: 200, controllerId: "viewer-0" });
      const attached = await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-200",
      }) as { viewers: string[]; viewerCount: number };
      expect(attached.viewerCount).toBe(200);
      expect(attached.viewers).toHaveLength(200);
      expect(attached.viewers).toContain("viewer-0");
      expect(attached.viewers).toContain("viewer-200");
      expect(attached.viewers).not.toContain("viewer-1");
    } finally {
      await instance.stop();
    }
  }, 15_000);

  test("closeIfUnwatched detaches only the asking viewer and closes atomically when the last viewer leaves", async () => {
    const { terminal, instance, sessionId } = await bootTerminal();
    try {
      await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-a",
      });
      const second = await instance.rpc.dispatch("plugin.terminal.attach", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-b",
      }) as { canWrite: boolean; controllerId?: string };
      expect(second).toMatchObject({ canWrite: false, controllerId: "viewer-a" });

      // A leaves while B is still attached: only A is detached and the PTY survives for B.
      const stillWatched = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-a",
      }) as Record<string, unknown>;
      expect(stillWatched).toMatchObject({
        sessionId,
        viewerId: "viewer-a",
        detached: true,
        viewers: ["viewer-b"],
        viewerCount: 1,
        controllerId: "viewer-b",
        closed: false,
        outcome: "still-watched",
      });
      expect(terminal.sessions.has(sessionId)).toBe(true);
      await instance.rpc.dispatch("plugin.terminal.write", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-b",
        dataBase64: Buffer.from("b-still-owns-it").toString("base64"),
      });
      expect(terminal.writes).toContain("b-still-owns-it");

      // No viewerId only closes when the viewer table is genuinely empty.
      const noViewer = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId,
      }) as Record<string, unknown>;
      expect(noViewer).toMatchObject({
        detached: false,
        viewerCount: 1,
        closed: false,
        outcome: "still-watched",
      });
      expect(terminal.sessions.has(sessionId)).toBe(true);

      // Last viewer detaches and the PTY closes in the same synchronous handler turn.
      const closed = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-b",
      }) as Record<string, unknown>;
      expect(closed).toMatchObject({
        viewerId: "viewer-b",
        detached: true,
        viewers: [],
        viewerCount: 0,
        closed: true,
        outcome: "closed",
      });
      expect(terminal.sessions.has(sessionId)).toBe(false);

      const absent = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId, viewerId: "viewer-b",
      }) as Record<string, unknown>;
      expect(absent).toMatchObject({ closed: false, outcome: "absent", viewerCount: 0 });
    } finally {
      await instance.stop();
    }
  });

  test("closeIfUnwatched closes an unviewed session and reports a retryable close failure", async () => {
    const { terminal, instance, sessionId } = await bootTerminal();
    try {
      let failOnce = true;
      const realClose = terminal.close.bind(terminal);
      terminal.close = (terminalId: string) => {
        if (failOnce) {
          failOnce = false;
          throw new Error("PTY kill failed");
        }
        realClose(terminalId);
      };
      const failed = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId,
      }) as Record<string, unknown>;
      expect(failed).toMatchObject({
        sessionId,
        closed: false,
        outcome: "close-failed",
        viewerCount: 0,
        error: "PTY kill failed",
      });
      expect(terminal.sessions.has(sessionId)).toBe(true);

      // Retrying the same conditional close still has the handle and succeeds once the PTY closes.
      const closed = await instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId,
      }) as Record<string, unknown>;
      expect(closed).toMatchObject({ sessionId, closed: true, outcome: "closed", viewerCount: 0 });
      expect(terminal.sessions.has(sessionId)).toBe(false);

      await expect(instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: "other", sessionId,
      })).rejects.toMatchObject({ code: "instance-mismatch" });
      await expect(instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, viewerId: "viewer-a",
      })).rejects.toMatchObject({ code: "invalid-session" });
    } finally {
      await instance.stop();
    }
  });

  test("disabling the block removes its RPCs without touching live PTYs", async () => {
    const { terminal, instance, sessionId } = await bootTerminal();
    try {
      await instance.plugins.set("plugin-terminal-session", false);
      await expect(instance.rpc.dispatch("plugin.terminal.sessions", {
        instanceId: INSTANCE,
      })).rejects.toMatchObject({ code: "unknown-rpc" });
      await expect(instance.rpc.dispatch("plugin.terminal.closeIfUnwatched", {
        instanceId: INSTANCE, sessionId,
      })).rejects.toMatchObject({ code: "unknown-rpc" });
      expect(terminal.sessions.has(sessionId)).toBe(true);
      await instance.plugins.set("plugin-terminal-session", true);
      const list = await instance.rpc.dispatch("plugin.terminal.sessions", {
        instanceId: INSTANCE,
      }) as { sessions: unknown[] };
      expect(list.sessions).toHaveLength(1);
    } finally {
      await instance.stop();
    }
  });
});
