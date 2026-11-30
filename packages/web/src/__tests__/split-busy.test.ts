import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useChatStore } from "../stores/chat";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useInstancesStore } from "../stores/instances";
import { splitColumnBusy } from "../lib/split-busy";

const sessionTarget = (alias: string) => ({ kind: "session" as const, instanceId: "i1", sessionAlias: alias });
const botTarget = (botId: string) => ({ kind: "bot" as const, instanceId: "i1", botId });

function seed(): void {
  useInstancesStore().instances = [
    {
      id: "i1",
      name: "pc",
      online: true,
      lastSeenAt: null,
      sessions: [{ alias: "a1", agent: "codex", workspace: "w" }, { alias: "a2", agent: "codex", workspace: "w" }],
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "w", cwd: "/w" }],
      agentCatalog: [],
    } as never,
  ];
}

/** Mark a Session's turn as running without going through the WS client. */
function sessionBusy(alias: string, busy: boolean): void {
  const chat = useChatStore();
  if (!busy) return;
  chat.seedActiveTurns([{
    instanceId: "i1",
    sessionAlias: alias,
    parts: [],
    status: "running",
    startedAt: 1,
  } as never]);
}

/** Start a run on a Bot pane's own topic through the normal event path. */
function botRun(botId: string, conversationId: string, topicId: string, state: string): void {
  useDirectBotsStore().applyEvent({
    kind: "control-event",
    instanceId: "i1",
    event: { type: "conversation-run-changed", run: { id: `r-${botId}`, state, conversationId, topicId } },
  } as never);
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  seed();
});

describe("splitColumnBusy", () => {
  it("reads a Session pane's own run state", () => {
    sessionBusy("a1", true);
    sessionBusy("a2", false);
    expect(splitColumnBusy(sessionTarget("a1"))).toBe(true);
    expect(splitColumnBusy(sessionTarget("a2"))).toBe(false);
    // Another instance's session never resolves through this pane.
    expect(splitColumnBusy({ kind: "session", instanceId: "i9", sessionAlias: "a1" })).toBe(false);
  });  it("reads the SELECTED Bot from the top-level selection, not the pane map", () => {
    const directBots = useDirectBotsStore();
    directBots.instanceId = "i1";
    directBots.selectedBotId = "b1";
    directBots.activeConversationId = "c1";
    directBots.activeTopicId = "t1";
    // No pane-map entry exists for the selected Bot — that is the primary pane.
    expect(useDirectBotsStore().getBotPaneState("i1", "b1").conversationId).toBeNull();
    expect(splitColumnBusy(botTarget("b1"))).toBe(false);

    directBots.activeRun = { id: "r1", state: "running", conversationId: "c1" } as never;
    expect(splitColumnBusy(botTarget("b1"))).toBe(true);

    directBots.activeRun = { id: "r1", state: "completed", conversationId: "c1" } as never;
    expect(splitColumnBusy(botTarget("b1"))).toBe(false);
  });

  it("reads a background Bot pane through its resolved conversation", () => {
    const directBots = useDirectBotsStore();
    // Another Bot is selected, so b2 resolves through its pane map entry.
    directBots.instanceId = "i1";
    directBots.selectedBotId = "b1";
    directBots.activeConversationId = "c1";
    directBots.activeTopicId = "t1";
    directBots.getBotPaneState("i1", "b2").conversationId = "c2";
    directBots.getBotPaneState("i1", "b2").topicId = "t2";

    expect(splitColumnBusy(botTarget("b2"))).toBe(false);
    botRun("b2", "c2", "t2", "running");
    expect(splitColumnBusy(botTarget("b2"))).toBe(true);
    botRun("b2", "c2", "t2", "cancelled");
    expect(splitColumnBusy(botTarget("b2"))).toBe(false);
  });

  it("a selected Bot's run does not light a different Bot's dot", () => {
    const directBots = useDirectBotsStore();
    directBots.instanceId = "i1";
    directBots.selectedBotId = "b1";
    directBots.activeConversationId = "c1";
    directBots.activeTopicId = "t1";
    directBots.activeRun = { id: "r1", state: "running", conversationId: "c1" } as never;
    directBots.getBotPaneState("i1", "b2").conversationId = "c2";
    directBots.getBotPaneState("i1", "b2").topicId = "t2";
    expect(splitColumnBusy(botTarget("b1"))).toBe(true);
    expect(splitColumnBusy(botTarget("b2"))).toBe(false);
  });
});
