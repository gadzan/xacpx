import { expect, test } from "bun:test";

import type { EnginePromptInput } from "../../../src/bridge/engine/runtime-engine-contract.js";
import { appendEvent } from "../../../src/threads/plugin/store.js";
import { boot, cleanupRoot, createThread, engine, INSTANCE, tempRoot, waitForTerminal } from "./wave3-helpers.js";

test("trace pages a long turn and bounds tool summaries to the response schema", async () => {
  const root = tempRoot("xacpx-wave3-trace-pages-");
  const instance = await boot(root, () => engine(async () => ({ text: "done" })));
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Long trace bot", botId: "long-trace-bot" });
    const sent = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: bot, text: "long", requestId: "long-trace-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, bot, sent.turn.id);
    instance.threads.db.transaction((session) => {
      for (let index = 0; index < 600; index += 1) {
        appendEvent(session, bot, {
          turnId: sent.turn.id, kind: "trace", actor: "runtime",
          payload: { stream: { type: "prompt.segment", text: `segment-${index}` } },
        });
      }
      appendEvent(session, bot, {
        turnId: sent.turn.id, kind: "trace", actor: "runtime",
        payload: {
          stream: {
            type: "prompt.tool_event",
            event: { toolCallId: "late-tool", toolName: "Read", kind: "read", status: "success", summary: "s".repeat(5_000) },
          },
        },
      });
    }, "immediate");
    const detail = await instance.rpc.dispatch("plugin.trace.runDetail", {
      instanceId: INSTANCE, threadId: bot, turnId: sent.turn.id,
    }) as { detail: { toolSteps: Array<{ toolCallId: string; summary?: string }> } };
    expect(detail.detail.toolSteps.map((step) => step.toolCallId)).toContain("late-tool");
    expect(detail.detail.toolSteps.find((step) => step.toolCallId === "late-tool")?.summary).toHaveLength(4_000);
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});

test("trace projects turn detail, usage, subagent tree and dispatched sessions", async () => {
  const root = tempRoot("xacpx-wave3-trace-");
  const instance = await boot(root, () => engine(async (_input: EnginePromptInput, emit) => {
    emit({ type: "prompt.tool_event", event: { toolCallId: "root", isSubagent: true, toolName: "Agent", kind: "other", status: "running" } });
    emit({ type: "prompt.tool_event", event: { toolCallId: "child", parentToolCallId: "root", toolName: "Read", kind: "read", status: "success", summary: "read file", durationMs: 7 } });
    emit({ type: "prompt.tool_event", event: { toolCallId: "root", isSubagent: true, toolName: "Agent", kind: "other", status: "success", durationMs: 21 } });
    emit({ type: "prompt.usage", used: 100, size: 1000, breakdown: { inputTokens: 60, outputTokens: 40 } });
    return { text: "done" };
  }));
  try {
    const bot = await createThread(instance, { kind: "direct", title: "Trace bot", botId: "trace-bot" });
    const sent = await instance.rpc.dispatch("turns.send", {
      instanceId: INSTANCE, threadId: bot, text: "work", requestId: "trace-turn",
    }) as { turn: { id: string } };
    await waitForTerminal(instance, bot, sent.turn.id);

    instance.threads.db.transaction((session) => session.run(
      `INSERT INTO threads(id, kind, parent_thread_id, title, workspace_id, policy_json, created_at, updated_at)
       SELECT ?, 'topic', ?, 'Dispatched child', workspace_id, ?, ?, ? FROM threads WHERE id = ?`,
      ["th_child_subagent", bot, JSON.stringify({ instanceId: INSTANCE, subagent: { turnId: sent.turn.id } }),
        new Date().toISOString(), new Date().toISOString(), bot],
    ), "immediate");

    const detail = await instance.rpc.dispatch("plugin.trace.runDetail", {
      instanceId: INSTANCE, threadId: bot, turnId: sent.turn.id,
    }) as {
      detail: {
        turn: { id: string; status: string; durationMs?: number };
        members: Array<{ memberId: string; status: string; attempts: unknown[] }>;
        toolSteps: Array<{ toolCallId: string; isSubagent: boolean; status: string }>;
        usage?: { contextTokens: number; contextWindow: number; inputTokens?: number };
      };
    };
    expect(detail.detail.turn).toMatchObject({ id: sent.turn.id, status: "completed" });
    expect(detail.detail.members).toHaveLength(1);
    expect(detail.detail.members[0]?.attempts).toHaveLength(1);
    expect(detail.detail.toolSteps.find((step) => step.toolCallId === "child")).toMatchObject({ isSubagent: false, status: "success" });
    expect(detail.detail.toolSteps.find((step) => step.toolCallId === "root")).toMatchObject({ isSubagent: true, status: "success" });
    expect(detail.detail.usage).toMatchObject({ contextTokens: 100, contextWindow: 1000, inputTokens: 60 });

    const projected = await instance.rpc.dispatch("plugin.trace.subagents", {
      instanceId: INSTANCE, threadId: bot, turnId: sent.turn.id,
    }) as {
      subagents: Array<{ toolCallId: string; status: string; durationMs?: number; steps: Array<{ toolCallId: string }> }>;
      sessions: Array<{ threadId: string; title: string }>;
    };
    expect(projected.subagents).toHaveLength(1);
    expect(projected.subagents[0]).toMatchObject({ toolCallId: "root", status: "success", durationMs: 21 });
    expect(projected.subagents[0]?.steps.map((step) => step.toolCallId)).toEqual(["child"]);
    expect(projected.sessions).toEqual([{ threadId: "th_child_subagent", title: "Dispatched child", status: "active", updatedAt: expect.any(String) } as never]);

    const other = await createThread(instance, { kind: "direct", title: "Other", botId: "other-trace-bot" });
    await expect(instance.rpc.dispatch("plugin.trace.runDetail", {
      instanceId: INSTANCE, threadId: other, turnId: sent.turn.id,
    })).rejects.toMatchObject({ code: "not-found" });
  } finally {
    await instance.stop();
    await cleanupRoot(root);
  }
});
