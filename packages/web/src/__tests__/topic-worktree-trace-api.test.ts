import { describe, expect, it } from "vitest";
import { createThreadEngine } from "../thread/store";
import {
  continueMerge,
  createTopic,
  createWorktree,
  deleteTopic,
  listTopics,
  mergeWorktree,
  mergePreview,
  topicImpact,
  traceRunDetail,
  traceSubagents,
  worktreeStatus,
} from "../lib/topic-worktree-trace-api";
import { fakeClient } from "./thread/helpers";

describe("topic / worktree / trace api", () => {
  it("normalizes topic lists and routes explicitly", async () => {
    const fake = fakeClient({
      "plugin.topics.list": () => ({
        topics: [
          {
            threadId: "topic-1",
            title: "Tighten the parser",
            archived: false,
            activeTurnCount: 2,
            pendingApprovals: 1,
            latestTurnState: "running",
            lastActiveAt: "2026-12-04T00:00:00.000Z",
            extra: "dropped",
          },
          { threadId: "topic-2", title: 7, archived: "yes" },
        ],
      }),
    });
    const store = createThreadEngine(fake.client);

    const topics = await listTopics(store, { instanceId: "i1", threadId: "parent" }, true);

    expect(topics).toEqual([
      {
        threadId: "topic-1",
        title: "Tighten the parser",
        archived: false,
        workspaceId: "",
        activeTurnCount: 2,
        pendingApprovals: 1,
        lastActiveAt: "2026-12-04T00:00:00.000Z",
        latestTurnState: "running",
      },
      {
        threadId: "topic-2",
        title: "topic-2",
        archived: false,
        workspaceId: "",
        activeTurnCount: 0,
        pendingApprovals: 0,
        lastActiveAt: "",
      },
    ]);
    expect(fake.calls[0]).toMatchObject({
      name: "plugin.topics.list",
      input: { parentThreadId: "parent", includeArchived: true },
      routing: { instanceId: "i1" },
    });
  });

  it("normalizes impact and forwards the requested action", async () => {
    const fake = fakeClient({
      "plugin.topics.impact": () => ({
        activeTurnCount: 1,
        eventCount: 9,
        messageCount: 4,
        childTopicCount: 0,
        attachmentCount: 2,
        worktree: { bound: true, path: "/repo/.worktrees/t", exists: false, workspaceKind: "git" },
      }),
    });
    const store = createThreadEngine(fake.client);

    const impact = await topicImpact(store, { instanceId: "i1", threadId: "t" }, "delete");

    expect(impact).toEqual({
      activeTurnCount: 1,
      eventCount: 9,
      messageCount: 4,
      childTopicCount: 0,
      attachmentCount: 2,
      worktree: { bound: true, path: "/repo/.worktrees/t", exists: false, workspaceKind: "git" },
    });
    expect(fake.calls[0]).toMatchObject({
      name: "plugin.topics.impact",
      input: { threadId: "t", action: "delete" },
      routing: { instanceId: "i1" },
    });
  });

  it("creates a topic through the plugin wrapper", async () => {
    const fake = fakeClient({
      "plugin.topic.create": () => ({ thread: { id: "topic-9", kind: "topic", parentThreadId: "parent" } }),
    });
    const store = createThreadEngine(fake.client);

    const thread = await createTopic(store, { instanceId: "i1", threadId: "parent" }, { title: "Plan" });

    expect(thread).toMatchObject({ id: "topic-9", kind: "topic", parentThreadId: "parent" });
    expect(fake.calls[0]).toMatchObject({
      name: "plugin.topic.create",
      input: { parentThreadId: "parent", title: "Plan" },
      routing: { instanceId: "i1" },
    });
  });

  it("deletes a topic through the plugin", async () => {
    const fake = fakeClient({ "plugin.topics.delete": () => ({ deleted: true, cancelledTurns: 2 }) });
    const store = createThreadEngine(fake.client);

    await expect(deleteTopic(store, { instanceId: "i1", threadId: "t" })).resolves.toEqual({
      deleted: true,
      cancelledTurns: 2,
    });
    expect(fake.calls[0]).toMatchObject({ name: "plugin.topics.delete", input: { threadId: "t" } });
  });

  it("normalizes workspace and worktree status, including missing fields", async () => {
    const fake = fakeClient({
      "plugin.worktree.status": () => ({
        isGit: true,
        bound: true,
        path: "/repo/wt",
        branch: "feat/one",
        dirtyFiles: 1,
        conflicts: ["a.ts", 4],
        ahead: 2,
        behind: 0,
        merging: false,
      }),
    });
    const store = createThreadEngine(fake.client);

    const status = await worktreeStatus(store, { instanceId: "i1", threadId: "t" });

    expect(status).toMatchObject({
      isGit: true,
      bound: true,
      path: "/repo/wt",
      branch: "feat/one",
      dirtyFiles: [],
      conflicts: ["a.ts"],
      ahead: 2,
      behind: 0,
      merging: false,
    });
    expect(fake.calls[0]).toMatchObject({
      name: "plugin.worktree.status",
      input: { threadId: "t" },
      routing: { instanceId: "i1" },
    });
  });

  it("keeps optional worktree arguments out of the payload", async () => {
    const fake = fakeClient({
      "plugin.worktree.create": () => ({ worktree: { path: "/repo/wt", branch: "feat/x" } }),
      "plugin.worktree.mergePreview": () => ({ clean: true, changedFiles: 3, conflicts: [] }),
      "plugin.worktree.merge": () => ({ merged: false, conflicts: ["a.ts"] }),
      "plugin.worktree.continueMerge": () => ({ merged: true, commit: "abc" }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t" };

    await createWorktree(store, scope);
    await mergePreview(store, scope);
    await mergeWorktree(store, scope);
    await continueMerge(store, scope);

    expect(fake.calls.map((call) => call.input)).toEqual([
      { instanceId: "i1", threadId: "t" },
      { instanceId: "i1", threadId: "t" },
      { instanceId: "i1", threadId: "t" },
      { instanceId: "i1", threadId: "t" },
    ]);
  });

  it("normalizes run detail and subagent payloads", async () => {
    const fake = fakeClient({
      "plugin.trace.runDetail": () => ({
        detail: {
          turn: { id: "turn-1", threadId: "t", status: "running" },
          members: [{ workItemId: "w1", memberId: "m1", role: "member", round: 1, status: "running", attempts: [] }],
          toolSteps: [
            { toolCallId: "tool-1", title: "Read file", status: "completed", depth: 0, steps: [{ id: "s" }] },
          ],
          pendingInteractions: [{ id: "i1" }],
          usage: { inputTokens: 10, outputTokens: 4 },
        },
      }),
      "plugin.trace.subagents": () => ({
        subagents: [
          { toolCallId: "tool-1", title: "Scout", status: "done", depth: 1, steps: "bad" },
          { title: 4 },
        ],
        sessions: [{ threadId: "child-1", title: "Child", status: "active" }],
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t" };

    const detail = await traceRunDetail(store, scope, "turn-1");
    const subagents = await traceSubagents(store, scope, "turn-1");

    expect(detail.turn).toMatchObject({ id: "turn-1", threadId: "t", status: "running" });
    expect(detail.toolSteps).toHaveLength(1);
    expect(detail.usage).toEqual({ inputTokens: 10, outputTokens: 4 });
    expect(subagents.subagents).toEqual([
      { toolCallId: "tool-1", title: "Scout", status: "done", depth: 1, steps: [] },
    ]);
    expect(fake.calls.map((call) => call.name)).toEqual([
      "plugin.trace.runDetail",
      "plugin.trace.subagents",
    ]);
  });
});
