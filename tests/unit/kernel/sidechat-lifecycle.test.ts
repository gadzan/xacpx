import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { bootXacpxKernel } from "../../../src/kernel/bootstrap.js";
import type { RuntimeEngineLike } from "../../../src/kernel/runtime-service.js";
import { sideChatCreateRequest } from "../../../packages/web/src/thread/right-sidebar/tabs/side-chat-rows.ts";

const INSTANCE = "local-uuid";

type Booted = Awaited<ReturnType<typeof bootXacpxKernel>>;
type ThreadDto = {
  id: string;
  kind: string;
  title: string;
  status?: string;
  archived?: boolean;
  workspaceId?: string;
  parentThreadId?: string;
  policy?: Record<string, unknown>;
};

function tempRoot(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

async function cleanupRoot(root: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try { rmSync(root, { recursive: true, force: true }); return; } catch { await Bun.sleep(25); }
  }
}

let root = "";
let kernel: Booted;

async function bootIsolated(): Promise<void> {
  root = tempRoot("xacpx-sidechat-lifecycle-");
  kernel = await bootXacpxKernel({
    instanceId: INSTANCE,
    stateDir: root,
    dbPath: join(root, "xacpx.sqlite"),
    workspaces: [{ name: "home", cwd: root }],
    runtime: {
      createEngine: () => ({
        start() {},
        async dispose() {},
        async prompt(input: EnginePromptInput) {
          const marker = ["side-first", "side-two", "side-three", "legacy-before"]
            .find((entry) => input.text.includes(entry));
          return { text: marker ? `reply:${marker}` : "reply:ok" };
        },
        async cancel() { return { cancelled: true, message: "cancelled" }; },
      }) as unknown as RuntimeEngineLike,
    },
    scheduler: { intervalMs: 5 },
    schedulerPlugin: false,
    mcpPlugin: false,
    marketPlugin: false,
    webShellPlugin: false,
  });
}

async function teardown(): Promise<void> {
  await kernel.stop();
  await cleanupRoot(root);
}

beforeEach(async () => {
  await bootIsolated();
});

afterEach(async () => {
  await teardown();
});

async function rpc(name: string, input: Record<string, unknown> = {}): Promise<any> {
  return kernel.rpc.dispatch(name, { instanceId: INSTANCE, ...input });
}

async function createThread(input: {
  kind: "session" | "direct" | "group" | "topic";
  title: string;
  botId?: string;
  parentThreadId?: string;
}): Promise<ThreadDto> {
  const created = await rpc("threads.create", {
    kind: input.kind,
    agent: "codex",
    ...(input.botId ? { botId: input.botId } : {}),
    ...(input.parentThreadId ? { parentThreadId: input.parentThreadId } : {}),
    workspace: "home",
    title: input.title,
  }) as { thread: ThreadDto };
  return created.thread;
}

async function waitTerminal(threadId: string, runId: string): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const run = await rpc("turns.runs.get", { threadId, runId }) as { turn: { state: string } };
    if (run.turn.state === "terminal") return;
    await Bun.sleep(5);
  }
  throw new Error(`turn ${runId} did not reach terminal`);
}

async function sendAndSettle(threadId: string, text: string, requestId: string): Promise<string> {
  const accepted = await rpc("turns.send", { threadId, text, requestId }) as { turn: { id: string } };
  await waitTerminal(threadId, accepted.turn.id);
  return accepted.turn.id;
}

async function messageTexts(threadId: string): Promise<string[]> {
  const page = await rpc("threads.timeline.get", { threadId, limit: 200 }) as {
    events: Array<{ kind: string; payload?: { text?: string } }>;
  };
  return page.events
    .filter((event) => event.kind === "message" && typeof event.payload?.text === "string")
    .map((event) => event.payload!.text!);
}

async function archive(threadId: string, archived: boolean): Promise<ThreadDto> {
  const current = await rpc("threads.get", { threadId }) as { thread: ThreadDto };
  const result = await rpc("threads.archive", {
    threadId,
    archived,
    expectedRevision: (current.thread as unknown as { revision: number }).revision,
  }) as { thread: ThreadDto };
  return result.thread;
}

describe("side chat thread lifecycle on a real kernel", () => {
  test("reproduces the old parentThreadId candidate: parent archive blocks the child and parent delete cascades it away", async () => {
    const parent = await createThread({ kind: "direct", title: "Legacy parent", botId: "legacy-parent" });
    const child = await createThread({
      kind: "session",
      title: "Side chat · Legacy parent",
      parentThreadId: parent.id,
    });
    expect(child.parentThreadId).toBe(parent.id);

    await sendAndSettle(child.id, "legacy-before", "legacy-before");
    expect(await messageTexts(child.id)).toContain("legacy-before");

    const archivedParent = await archive(parent.id, true);
    expect(archivedParent.archived === true || archivedParent.status === "archived").toBe(true);

    // assertThreadUsable walks up parentThreadId, so the archived parent makes
    // the old-candidate child unusable for new work.
    let archiveError: unknown;
    try {
      await rpc("turns.send", { threadId: child.id, text: "legacy-after-archive", requestId: "legacy-after-archive" });
    } catch (error) {
      archiveError = error;
    }
    expect(String((archiveError as { message?: string } | undefined)?.message ?? archiveError)).toContain("archived");

    // ON DELETE CASCADE on threads.parent_thread_id removes the old candidate
    // together with its parent; its history disappears.
    await rpc("threads.delete", { threadId: parent.id, mode: "delete" });
    let childError: unknown;
    try {
      await rpc("threads.get", { threadId: child.id });
    } catch (error) {
      childError = error;
    }
    expect(String((childError as { message?: string } | undefined)?.message ?? childError)).toContain("thread not found");
  });

  test("a side conversation created through the production request shape survives parent archive and delete with history and members intact", async () => {
    const parent = await createThread({ kind: "direct", title: "Lifecycle parent", botId: "lifecycle-parent" });
    const parentMembersBefore = (await rpc("participants.list", { threadId: parent.id })).members as Array<{
      id: string; role: string; profileId: string;
    }>;
    expect(parentMembersBefore).toHaveLength(1);

    // Ordinary nested sessions stay normal visible sessions too.
    const nestedParent = await createThread({ kind: "direct", title: "Nested parent", botId: "nested-parent" });
    const nested = await createThread({
      kind: "session",
      title: "Normal nested session",
      parentThreadId: nestedParent.id,
    });
    expect(nested.parentThreadId).toBe(nestedParent.id);

    const request = sideChatCreateRequest({
      instanceId: INSTANCE,
      workspaceId: parent.workspaceId ?? "home",
      agent: "codex",
      title: "Side chat · Lifecycle parent",
    });
    expect(request.kind).toBe("session");
    expect(request.parentThreadId).toBeUndefined();
    const sideResult = await rpc("threads.create", request as unknown as Record<string, unknown>) as { thread: ThreadDto };
    const side = sideResult.thread;
    expect(side).toMatchObject({
      kind: "session",
      title: "Side chat · Lifecycle parent",
      workspaceId: parent.workspaceId,
    });
    expect(side.parentThreadId).toBeUndefined();

    // Original parent members stay untouched, and the side conversation is a
    // normal session (not a Bot/direct thread).
    const parentMembersAfter = (await rpc("participants.list", { threadId: parent.id })).members as Array<{
      id: string; role: string; profileId: string;
    }>;
    expect(parentMembersAfter).toEqual(parentMembersBefore);
    const sessionList = (await rpc("threads.list", { kind: "session" })).items as ThreadDto[];
    expect(sessionList.map((thread) => thread.id)).toEqual(expect.arrayContaining([side.id, nested.id]));
    const botList = (await rpc("threads.list", { kind: "direct" })).items as ThreadDto[];
    expect(botList.map((thread) => thread.id)).not.toContain(side.id);

    const firstTurn = await sendAndSettle(side.id, "side-first", "side-first");
    expect(await messageTexts(side.id)).toContain("side-first");

    // Archiving the parent must not affect the independent side conversation.
    await archive(parent.id, true);
    const membersOnArchivedParent = (await rpc("participants.list", { threadId: parent.id })).members as Array<{
      id: string; role: string; profileId: string;
    }>;
    expect(membersOnArchivedParent).toEqual(parentMembersBefore);
    expect((await rpc("threads.get", { threadId: side.id })).thread).toMatchObject({
      id: side.id,
      kind: "session",
      status: "active",
    });
    await sendAndSettle(side.id, "side-two", "side-two");
    expect(await messageTexts(side.id)).toEqual(expect.arrayContaining(["side-first", "side-two"]));

    // Deleting the parent must not cascade-delete the side conversation or
    // drop its history; it remains usable and readable on its own.
    await rpc("threads.delete", { threadId: parent.id, mode: "delete" });
    let parentError: unknown;
    try {
      await rpc("threads.get", { threadId: parent.id });
    } catch (error) {
      parentError = error;
    }
    expect(String((parentError as { message?: string } | undefined)?.message ?? parentError)).toContain("thread not found");

    const sideAfterParentDelete = (await rpc("threads.get", { threadId: side.id })).thread as ThreadDto;
    expect(sideAfterParentDelete).toMatchObject({
      id: side.id,
      kind: "session",
      title: "Side chat · Lifecycle parent",
      status: "active",
    });
    expect(sideAfterParentDelete.parentThreadId).toBeUndefined();
    expect(await messageTexts(side.id)).toEqual(expect.arrayContaining(["side-first", "side-two"]));

    await sendAndSettle(side.id, "side-three", "side-three");
    expect(await messageTexts(side.id)).toEqual(expect.arrayContaining(["side-first", "side-two", "side-three"]));
    const runs = (await rpc("turns.runs.list", { threadId: side.id, limit: 50 })).items as Array<{ id: string; state: string }>;
    expect(runs.some((run) => run.id === firstTurn)).toBe(true);
    expect(runs.length).toBeGreaterThanOrEqual(3);
  });
});
