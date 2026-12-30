import { expect, test } from "bun:test";

import { boot, cleanupRoot, createThread, INSTANCE, tempRoot } from "./wave3-helpers.js";

test("topic manager lists bot and group topics with progress, impact and safe delete", async () => {
  const root = tempRoot("xacpx-wave3-topics-");
  const instance = await boot(root);
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Topic bot", botId: "topic-bot" });
    const group = await createThread(instance, { kind: "group", title: "Topic group", workspace: "home" });
    const botTopic = await createThread(instance, { kind: "topic", title: "Bot topic", workspace: "home", parentThreadId: bot });
    const groupTopic = await createThread(instance, { kind: "topic", title: "Group topic", workspace: "home", parentThreadId: group });
    await instance.rpc.dispatch("threads.archive", {
      instanceId: INSTANCE, threadId: groupTopic, archived: true,
    });

    const botList = await instance.rpc.dispatch("plugin.topics.list", {
      instanceId: INSTANCE, parentThreadId: bot,
    }) as { topics: Array<{ threadId: string; pendingApprovals: number; activeTurnCount: number }> };
    expect(botList.topics).toHaveLength(1);
    expect(botList.topics[0]).toMatchObject({
      threadId: botTopic,
      pendingApprovals: 0,
      activeTurnCount: 0,
      revision: 1,
      autoTitlePending: false,
      autoTitleUntitled: false,
    });

    const groupList = await instance.rpc.dispatch("plugin.topics.list", {
      instanceId: INSTANCE, parentThreadId: group, includeArchived: true,
    }) as { topics: Array<{ threadId: string; archived: boolean }> };
    expect(groupList.topics).toHaveLength(1);
    expect(groupList.topics[0]).toMatchObject({ threadId: groupTopic, archived: true });
    const visible = await instance.rpc.dispatch("plugin.topics.list", {
      instanceId: INSTANCE, parentThreadId: group,
    }) as { topics: unknown[] };
    expect(visible.topics).toHaveLength(0);

    const impact = await instance.rpc.dispatch("plugin.topics.impact", {
      instanceId: INSTANCE, threadId: botTopic, action: "delete",
    }) as { activeTurnCount: number; eventCount: number; worktree: { bound: boolean } };
    expect(impact.activeTurnCount).toBe(0);
    expect(impact.eventCount).toBeGreaterThan(0);
    expect(impact.worktree.bound).toBe(false);

    const deleted = await instance.rpc.dispatch("plugin.topics.delete", {
      instanceId: INSTANCE, threadId: botTopic,
    }) as { deleted: boolean; cancelledTurns: number };
    expect(deleted).toEqual({ deleted: true, cancelledTurns: 0 });
    await expect(instance.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: botTopic }))
      .rejects.toThrow("thread not found");
    await expect(instance.rpc.dispatch("plugin.topics.list", {
      instanceId: INSTANCE, parentThreadId: group,
    })).resolves.toMatchObject({ topics: [] });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});

test("topic manager rejects a cross-instance parent and a non-topic delete", async () => {
  const root = tempRoot("xacpx-wave3-topics-scope-");
  const instance = await boot(root);
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Scoped bot", botId: "scoped-bot" });
    await expect(instance.rpc.dispatch("plugin.topics.list", {
      instanceId: "another-instance", parentThreadId: bot,
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    await expect(instance.rpc.dispatch("plugin.topics.delete", {
      instanceId: INSTANCE, threadId: bot,
    })).rejects.toMatchObject({ code: "conflict" });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});
