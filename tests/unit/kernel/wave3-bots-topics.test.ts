import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { boot, cleanupRoot, createThread, INSTANCE, tempRoot } from "./wave3-helpers.js";

test("bot lifecycle isolates shared profiles, blocks disabled dispatch and removes selected references", async () => {
  const root = tempRoot("xacpx-wave3-bot-");
  const instance = await boot(root);
  try {
    const first = await createThread(instance, { kind: "direct", title: "First bot", botId: "shared-bot" });
    const second = await createThread(instance, { kind: "direct", title: "Second bot", botId: "shared-bot" });
    const updated = await instance.rpc.dispatch("plugin.bots.update", {
      instanceId: INSTANCE, threadId: first, name: "Renamed bot", persona: "concise", starterPrompts: ["Start"],
    }) as { bot: { name: string; profileId: string; persona?: string; starterPrompts?: string[] } };
    expect(updated.bot).toMatchObject({ name: "Renamed bot", persona: "concise", starterPrompts: ["Start"] });
    expect(updated.bot.profileId).not.toBe("shared-bot");

    const secondBot = await instance.rpc.dispatch("plugin.bots.removeImpact", {
      instanceId: INSTANCE, threadId: second,
    }) as { topicCount: number };
    await expect(instance.rpc.dispatch("plugin.bots.update", {
      instanceId: "another-instance", threadId: second, name: "Denied",
    })).rejects.toMatchObject({ code: "instance-mismatch" });
    expect(secondBot.topicCount).toBe(0);
    const secondParticipants = await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: second,
    }) as { members: Array<{ profileId: string }> };
    expect(secondParticipants.members[0]?.profileId).toBe("shared-bot");

    await instance.rpc.dispatch("plugin.bots.setDisabled", {
      instanceId: INSTANCE, threadId: first, disabled: true,
    });
    await expect(instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: first, text: "hello", requestId: "disabled-bot",
    })).rejects.toMatchObject({ code: "bot-disabled" });
    await instance.rpc.dispatch("plugin.bots.setDisabled", {
      instanceId: INSTANCE, threadId: first, disabled: false,
    });

    const allocated = await instance.rpc.dispatch("plugin.bots.allocateWorkspace", {
      instanceId: INSTANCE, threadId: first,
    }) as { workspace: { id: string; name: string; cwd: string } };
    expect(allocated.workspace.cwd.startsWith(join(root, "plugin-data", "plugin-bot-lifecycle", "workspaces"))).toBe(true);
    expect(existsSync(allocated.workspace.cwd)).toBe(true);

    const topic = await createThread(instance, {
      kind: "topic", title: "Bot topic", workspace: "home", parentThreadId: first,
    });
    const group = await createThread(instance, { kind: "group", title: "Bot group", workspace: "home" });
    await instance.rpc.dispatch("participants.mutate", {
      instanceId: INSTANCE, threadId: group, action: "add", botId: updated.bot.profileId, role: "member",
    });

    const impact = await instance.rpc.dispatch("plugin.bots.removeImpact", {
      instanceId: INSTANCE, threadId: first,
    }) as { topicCount: number; groups: Array<{ threadId: string }>; workspace: { managed: boolean } };
    expect(impact.topicCount).toBe(1);
    expect(impact.groups.map((entry) => entry.threadId)).toContain(group);
    expect(impact.workspace.managed).toBe(true);

    const removed = await instance.rpc.dispatch("plugin.bots.remove", {
      instanceId: INSTANCE, threadId: first, topics: "delete", detachGroups: true, deleteWorkspace: true,
    }) as { removed: boolean; archived: boolean; topicsDeleted: number; groupsDetached: number; workspaceDeleted: boolean };
    expect(removed).toMatchObject({ removed: true, archived: false, topicsDeleted: 1, groupsDetached: 1, workspaceDeleted: true });
    expect(existsSync(allocated.workspace.cwd)).toBe(false);
    const groupParticipants = await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: group,
    }) as { members: Array<{ profileId: string; enabled: boolean }> };
    expect(groupParticipants.members.find((member) => member.profileId === updated.bot.profileId)?.enabled).toBe(false);
    await expect(instance.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: topic })).rejects.toThrow("thread not found");
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});

test("bot removal keeps the bot archived when topics are retained", async () => {
  const root = tempRoot("xacpx-wave3-bot-retain-");
  const instance = await boot(root);
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Retain bot", botId: "retain-bot" });
    const topic = await createThread(instance, { kind: "topic", title: "Kept topic", workspace: "home", parentThreadId: bot });
    const removed = await instance.rpc.dispatch("plugin.bots.remove", {
      instanceId: INSTANCE, threadId: bot, topics: "archive",
    }) as { archived: boolean; topicsArchived: number };
    expect(removed).toMatchObject({ archived: true, topicsArchived: 1 });
    const retained = await instance.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: topic }) as { thread: { status: string } };
    expect(retained.thread.status).toBe("archived");
    const parent = await instance.rpc.dispatch("threads.get", { instanceId: INSTANCE, threadId: bot }) as { thread: { status: string } };
    expect(parent.thread.status).toBe("archived");
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});
