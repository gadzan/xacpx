import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { boot, cleanupRoot, createThread, engine, INSTANCE, tempRoot, waitForTerminal } from "./wave3-helpers.js";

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
    expect(allocated.workspace.cwd.startsWith(join(root, "plugin-data", "plugin-bots", "workspaces"))).toBe(true);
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

test("bot workspace allocation clones shared profiles and refuses to delete another bot's directory", async () => {
  const root = tempRoot("xacpx-wave3-bot-workspace-");
  const instance = await boot(root);
  try {
    const first = await createThread(instance, { kind: "direct", title: "First workspace bot", botId: "workspace-bot" });
    const second = await createThread(instance, { kind: "direct", title: "Second workspace bot", botId: "workspace-bot" });
    const firstProfileBefore = (await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: first,
    }) as { members: Array<{ profileId: string }> }).members[0]!.profileId;
    const secondProfileBefore = (await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: second,
    }) as { members: Array<{ profileId: string }> }).members[0]!.profileId;
    expect(secondProfileBefore).toBe(firstProfileBefore);

    const firstWorkspace = await instance.rpc.dispatch("plugin.bots.allocateWorkspace", {
      instanceId: INSTANCE, threadId: first,
    }) as { workspace: { id: string; cwd: string } };
    const secondWorkspace = await instance.rpc.dispatch("plugin.bots.allocateWorkspace", {
      instanceId: INSTANCE, threadId: second,
    }) as { workspace: { id: string; cwd: string } };
    const firstProfileAfter = (await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: first,
    }) as { members: Array<{ profileId: string }> }).members[0]!.profileId;
    const secondProfileAfter = (await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: second,
    }) as { members: Array<{ profileId: string }> }).members[0]!.profileId;
    expect(firstProfileAfter).not.toBe(secondProfileAfter);
    expect(secondProfileAfter).toBe(secondProfileBefore);
    const secondThread = await instance.rpc.dispatch("threads.get", {
      instanceId: INSTANCE, threadId: second,
    }) as { thread: { workspaceId: string } };
    expect(secondThread.thread.workspaceId).toBe(secondWorkspace.workspace.id);
    expect(secondWorkspace.workspace.id).not.toBe(firstWorkspace.workspace.id);

    const workspaces = (await instance.rpc.dispatch("workspaces.list", {
      instanceId: INSTANCE,
    }) as { workspaces: Array<{ id: string; name: string; cwd: string; kind: string }> }).workspaces;
    expect(workspaces.map((entry) => entry.id)).not.toContain(firstWorkspace.workspace.id);
    expect(workspaces.map((entry) => entry.id)).not.toContain(secondWorkspace.workspace.id);
    const home = workspaces.find((entry) => entry.name === "home")!;
    const managedRoot = join(root, "plugin-data", "plugin-bots", "workspaces");
    await instance.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: first,
      settings: { botWorkspace: { managed: true, path: managedRoot, workspaceId: home.id } },
    });
    const rootAttempt = await instance.rpc.dispatch("plugin.bots.remove", {
      instanceId: INSTANCE, threadId: first, deleteWorkspace: true,
    }) as { workspaceDeleted: boolean; warnings: string[] };
    expect(rootAttempt.workspaceDeleted).toBe(false);
    expect(rootAttempt.warnings.join(" ")).toContain("managed root");
    expect(existsSync(managedRoot)).toBe(true);

    await instance.rpc.dispatch("threads.update", {
      instanceId: INSTANCE, threadId: second,
      settings: {
        botWorkspace: {
          managed: true, path: firstWorkspace.workspace.cwd,
          workspaceId: firstWorkspace.workspace.id,
        },
      },
    });
    const siblingAttempt = await instance.rpc.dispatch("plugin.bots.remove", {
      instanceId: INSTANCE, threadId: second, deleteWorkspace: true,
    }) as { workspaceDeleted: boolean; warnings: string[] };
    expect(siblingAttempt.workspaceDeleted).toBe(false);
    expect(siblingAttempt.warnings.join(" ")).toContain("dedicated workspace directory");
    expect(existsSync(firstWorkspace.workspace.cwd)).toBe(true);
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});

test("a disabled bot blocks its topics and group member dispatch", async () => {
  const root = tempRoot("xacpx-wave3-bot-disabled-");
  const prompts: string[] = [];
  const instance = await boot(root, () => engine(async (input) => {
    prompts.push(input.text);
    return { text: "should not run" };
  }));
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Disabled bot", botId: "disabled-bot" });
    const profileId = (await instance.rpc.dispatch("participants.list", {
      instanceId: INSTANCE, threadId: bot,
    }) as { members: Array<{ profileId: string }> }).members[0]!.profileId;
    const topic = await createThread(instance, {
      kind: "topic", title: "Disabled topic", workspace: "home", parentThreadId: bot,
    });
    const group = await createThread(instance, { kind: "group", title: "Disabled group", workspace: "home", withAgent: false });
    await instance.rpc.dispatch("participants.mutate", {
      instanceId: INSTANCE, threadId: group, action: "add", botId: profileId, role: "lead",
    });
    await instance.rpc.dispatch("plugin.bots.setDisabled", {
      instanceId: INSTANCE, threadId: bot, disabled: true,
    });
    await expect(instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: topic, text: "blocked topic", requestId: "disabled-topic",
    })).rejects.toMatchObject({ code: "bot-disabled" });

    const sent = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: group, text: "blocked group", requestId: "disabled-group",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, group, sent.turn.id);
    expect(prompts).toEqual([]);
    const state = await instance.rpc.dispatch("plugin.groups.roundState", {
      instanceId: INSTANCE, threadId: group, turnId: sent.turn.id,
    }) as { state: string; members: Array<{ status: string }> };
    expect(state.state).toBe("failed");
    expect(state.members.every((member) => member.status === "failed")).toBe(true);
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
test("manual topic create trims the title without a marker while blank create marks pending", async () => {
  const root = tempRoot("xacpx-wave3-topic-autotitle-");
  const instance = await boot(root);
  try {
    const parent = await createThread(instance, { kind: "direct", title: "Auto-title bot", botId: "auto-title-bot" });
    const manual = await instance.rpc.dispatch("plugin.topic.create", {
      parentThreadId: parent,
      title: "  Release checklist  ",
    }) as { thread: { id: string; title: string } };
    const blank = await instance.rpc.dispatch("plugin.topic.create", {
      parentThreadId: parent,
    }) as { thread: { id: string; title: string } };
    const empty = await instance.rpc.dispatch("plugin.topic.create", {
      parentThreadId: parent,
      title: "   ",
    }) as { thread: { id: string; title: string } };

    expect(manual.thread.title).toBe("Release checklist");
    expect(blank.thread.title).toBe("Topic");
    expect(empty.thread.title).toBe("Topic");
    const raw = (instance as unknown as {
      threads: { core: { getThread(id: string): { policy: Record<string, unknown>; revision: number } } };
    }).threads.core;
    expect(raw.getThread(manual.thread.id).policy.autoTitle).toBeUndefined();
    expect(raw.getThread(blank.thread.id).policy.autoTitle).toEqual({ pending: true, reservedRev: 1 });
    expect(raw.getThread(empty.thread.id).policy.autoTitle).toEqual({ pending: true, reservedRev: 1 });

    const listed = await instance.rpc.dispatch("plugin.topics.list", {
      instanceId: INSTANCE, parentThreadId: parent,
    }) as { topics: Array<Record<string, unknown>> };
    const byId = new Map(listed.topics.map((item) => [item.threadId, item]));
    expect(byId.get(manual.thread.id)).toMatchObject({
      title: "Release checklist", revision: 1, autoTitlePending: false, autoTitleUntitled: false,
    });
    expect(byId.get(blank.thread.id)).toMatchObject({
      title: "Topic", revision: 1, autoTitlePending: true, autoTitleUntitled: false,
    });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});
