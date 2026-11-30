import { botPaneKeyFor, useDirectBotsStore } from "../stores/direct-bots";
import { useChatStore } from "../stores/chat";
import type { SplitPaneTarget } from "../stores/split-layout";
import { botColumnBusy } from "./split-pager";

/**
 * Is this pane working right now? One answer for every surface that shows a
 * split pane — column headers, the mobile page pill, the page manager rows.
 * Reads the stores lazily so callers stay plain components.
 */
export function splitColumnBusy(target: SplitPaneTarget): boolean {
  if (target.kind === "session") return useChatStore().busyFor(target.instanceId, target.sessionAlias);
  const directBots = useDirectBotsStore();
  // The selected Bot's own state lives in the top-level refs, not in the pane map:
  // a background pane resolves through its conversation and topic instead.
  if (directBots.isBotSelected && directBots.instanceId === target.instanceId && directBots.selectedBotId === target.botId) {
    return botColumnBusy(directBots.activeConversationId, directBots.activeRun?.state ?? null);
  }
  const pane = directBots.botPanesByKey[botPaneKeyFor(target.instanceId, target.botId)];
  if (!pane?.conversationId) return false;
  const run = pane.topicId
    ? directBots.activeRunForTopic(target.instanceId, pane.conversationId, pane.topicId)
    : null;
  return botColumnBusy(pane.conversationId, run?.state ?? null);
}
