import { expect, test } from "bun:test";

import type { AgentSwitchRecord } from "../../../src/conversations/conversation-store";
import type { ConversationTopic } from "../../../src/conversations/conversation-types";
import { toTopicSummary } from "../../../src/control/conversation-control-dtos";

const topic: ConversationTopic = {
  id: "topic-1",
  conversationId: "conversation-1",
  title: "Direct",
  status: "active",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const latestSwitch: AgentSwitchRecord = {
  switchId: "switch-1",
  topicId: topic.id,
  fromTarget: { agent: "codex" },
  toTarget: { agent: "claude" },
  handoffText: "handoff",
  handoffMode: "full",
  consumed: false,
  clearEpoch: 0,
  resumeUsed: false,
  createdAt: "2026-12-02T00:00:00.000Z",
  seq: 42,
  revision: 1,
};

test("TopicSummary carries the latest committed switch sequence with its generation", () => {
  expect(toTopicSummary(topic, { latestSwitch })).toMatchObject({
    contextGeneration: 1,
    latestSwitchSeq: 42,
  });
  expect(toTopicSummary({ ...topic, contextGeneration: 3 }, { latestSwitch })).toMatchObject({
    contextGeneration: 3,
    latestSwitchSeq: 42,
  });
});

test("an unswitched Topic keeps the legacy optional generation projection", () => {
  expect(toTopicSummary(topic)).not.toHaveProperty("latestSwitchSeq");
  expect(toTopicSummary(topic)).not.toHaveProperty("contextGeneration");
  expect(toTopicSummary({ ...topic, contextGeneration: 2 })).toMatchObject({ contextGeneration: 2 });
});
