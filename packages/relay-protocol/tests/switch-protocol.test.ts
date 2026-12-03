import { describe, expect, test } from "bun:test";

import {
  MSG,
  parseControlPayload,
  validControlEvent,
  type ConversationMessageDto,
  type SessionDto,
  type TopicSummaryDto,
} from "../src/index";

const target = {
  instanceId: "instance-b",
  agent: "codex",
  model: "gpt-5",
  effort: "high",
};

describe("switch intent protocol", () => {
  test("exports the Session and Topic set/cancel RPC names", () => {
    expect(MSG.sessionSwitchSet).toBe("control.session.switch.set");
    expect(MSG.sessionSwitchCancel).toBe("control.session.switch.cancel");
    expect(MSG.topicsSwitchSet).toBe("control.topics.switch.set");
    expect(MSG.topicsSwitchCancel).toBe("control.topics.switch.cancel");
  });

  test("validates Session switch payloads and both cancel revision names", () => {
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account",
      sessionAlias: "work",
      target,
      reason: "switch engine",
    })).toEqual({
      chatKey: "relay:account",
      sessionAlias: "work",
      target,
      reason: "switch engine",
    });
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account",
      sessionAlias: "work",
    })).toBeNull();
    expect(parseControlPayload(MSG.sessionSwitchCancel, {
      chatKey: "relay:account",
      sessionAlias: "work",
      expectedRevision: 2,
    })).not.toBeNull();
    expect(parseControlPayload(MSG.sessionSwitchCancel, {
      chatKey: "relay:account",
      sessionAlias: "work",
      controlRevision: 2,
    })).not.toBeNull();

    for (const payload of [
      { chatKey: "relay:account", sessionAlias: "work", target: { model: "gpt-5" } },
      { chatKey: "relay:account", sessionAlias: "work", target: { ...target, effort: 1 } },
      { chatKey: "relay:account", sessionAlias: "work", target: { ...target, extra: true } },
      { chatKey: "relay:account", sessionAlias: "work", extra: true },
      { chatKey: "relay:account", sessionAlias: "work", expectedRevision: -1 },
      { chatKey: "relay:account", sessionAlias: "work", controlRevision: 1.5 },
    ]) {
      const type = "expectedRevision" in payload || "controlRevision" in payload
        ? MSG.sessionSwitchCancel
        : MSG.sessionSwitchSet;
      expect(parseControlPayload(type, payload)).toBeNull();
    }
  });

  test("distinguishes omitted model and effort from explicit default resets", () => {
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account", sessionAlias: "work", target: { agent: "codex" },
    })).toMatchObject({ target: { agent: "codex" } });
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account", sessionAlias: "work", target: { agent: "codex", resetModel: true, resetEffort: true },
    })).toMatchObject({ target: { agent: "codex", resetModel: true, resetEffort: true } });
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account", sessionAlias: "work", target: { agent: "codex", model: "gpt-5", resetModel: true },
    })).toBeNull();
  });

  test("accepts optional execution instance fields without changing existing payloads", () => {
    expect(parseControlPayload(MSG.sessionsCreate, {
      chatKey: "relay:account", alias: "work", agent: "codex", workspace: "backend", executionInstanceId: "instance-b",
    })).toMatchObject({ executionInstanceId: "instance-b" });
    expect(parseControlPayload(MSG.botsCreate, {
      name: "Reviewer", agent: "codex", workspace: "backend", executionInstanceId: "instance-b",
    })).toMatchObject({ executionInstanceId: "instance-b" });
    expect(parseControlPayload(MSG.botsUpdate, {
      id: "bot-1", executionInstanceId: null,
    })).toMatchObject({ executionInstanceId: null });
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account", sessionAlias: "work", target, targetInstanceId: "instance-b",
    })).toMatchObject({ targetInstanceId: "instance-b" });
    expect(parseControlPayload(MSG.topicsSwitchSet, {
      conversationId: "conversation-1", topicId: "topic-1", target, targetInstanceId: "instance-b",
    })).toMatchObject({ targetInstanceId: "instance-b" });
    expect(parseControlPayload(MSG.sessionSwitchSet, {
      chatKey: "relay:account", sessionAlias: "work", target, targetInstanceId: "instance-c",
    })).toBeNull();
    expect(parseControlPayload(MSG.topicsSwitchSet, {
      conversationId: "conversation-1", topicId: "topic-1", target, targetInstanceId: "instance-c",
    })).toBeNull();
    expect(parseControlPayload(MSG.agentsList, { instanceId: "instance-b" })).toEqual({ instanceId: "instance-b" });
    expect(parseControlPayload(MSG.agentsCapabilitiesGet, {
      agent: "codex", workspace: "backend", instanceId: "instance-b",
    })).toMatchObject({ instanceId: "instance-b" });
  });

  test("validates Topic switch payloads and both cancel revision names", () => {
    expect(parseControlPayload(MSG.topicsSwitchSet, {
      conversationId: "conversation-1",
      topicId: "topic-1",
      target,
      reason: "switch engine",
    })).toEqual({
      conversationId: "conversation-1",
      topicId: "topic-1",
      target,
      reason: "switch engine",
    });
    expect(parseControlPayload(MSG.topicsSwitchSet, {
      conversationId: "conversation-1",
      topicId: "topic-1",
    })).toBeNull();
    expect(parseControlPayload(MSG.topicsSwitchCancel, {
      conversationId: "conversation-1",
      topicId: "topic-1",
      expectedRevision: 3,
    })).not.toBeNull();
    expect(parseControlPayload(MSG.topicsSwitchCancel, {
      conversationId: "conversation-1",
      topicId: "topic-1",
      controlRevision: 3,
    })).not.toBeNull();

    for (const payload of [
      { conversationId: "conversation-1", topicId: "topic-1", target: { agent: 1 } },
      { conversationId: "conversation-1", topicId: "topic-1", target: { ...target, instanceId: null } },
      { conversationId: "conversation-1", topicId: "topic-1", reason: 1 },
      { conversationId: "conversation-1", topicId: "topic-1", expectedRevision: -1 },
      { conversationId: "conversation-1", topicId: "topic-1", controlRevision: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const type = "expectedRevision" in payload || "controlRevision" in payload
        ? MSG.topicsSwitchCancel
        : MSG.topicsSwitchSet;
      expect(parseControlPayload(type, payload)).toBeNull();
    }
  });

  test("accepts pendingSwitch and agentSwitch metadata in validated DTO events", () => {
    const session: SessionDto = {
      alias: "work",
      agent: "codex",
      workspace: "workspace",
      transportSession: "transport-1",
      running: false,
      archived: false,
      pendingSwitch: {
        target,
        revision: 2,
        clearEpoch: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        reason: "switch engine",
      },
      consumedRevision: 1,
      effectiveTarget: target,
    };
    expect(session.pendingSwitch?.target).toEqual(target);
    expect(session.consumedRevision).toBe(1);

    const topic: TopicSummaryDto = {
      id: "topic-1",
      conversationId: "conversation-1",
      title: "Work",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      pendingSwitch: {
        topicId: "topic-1",
        target,
        revision: 3,
        clearEpoch: 1,
        requestedAt: "2026-01-01T00:00:00.000Z",
      },
      effectiveTarget: target,
      executionInstanceId: target.instanceId,
    };
    expect(validControlEvent({ type: "conversation-topic-changed", topic })).toBe(true);
    expect(validControlEvent({
      type: "conversation-topic-changed",
      topic: { ...topic, pendingSwitch: { ...topic.pendingSwitch!, revision: -1 } },
    })).toBe(false);
    expect(validControlEvent({
      type: "conversation-topic-changed",
      topic: { ...topic, effectiveTarget: { agent: 1 } },
    })).toBe(false);

    const message: ConversationMessageDto = {
      id: "message-1",
      conversationId: "conversation-1",
      topicId: "topic-1",
      seq: 4,
      role: "system",
      content: "Switched agent",
      createdAt: "2026-01-01T00:00:00.000Z",
      agentSwitch: {
        switchId: "switch-1",
        fromTarget: { agent: "claude" },
        toTarget: target,
        handoffMode: "delta",
        clearEpoch: 1,
        resumeUsed: true,
      },
    };
    expect(validControlEvent({ type: "conversation-message", message })).toBe(true);
    expect(validControlEvent({
      type: "conversation-message",
      message: { ...message, role: "bot" },
    })).toBe(false);
    expect(validControlEvent({
      type: "conversation-message",
      message: {
        ...message,
        agentSwitch: { ...message.agentSwitch!, handoffMode: "unknown" },
      },
    })).toBe(false);
    expect(validControlEvent({
      type: "session-agent-switch",
      chatKey: "relay:acct",
      sessionAlias: "work",
      text: "Session engine switched",
      agentSwitch: message.agentSwitch,
      consumedRevision: 2,
    })).toBe(true);
    expect(validControlEvent({
      type: "sessions-changed",
      sessionAlias: "work",
      consumedRevision: 2,
      pendingSwitch: session.pendingSwitch,
      effectiveTarget: target,
    })).toBe(true);
    expect(validControlEvent({
      type: "session-agent-switch",
      chatKey: "relay:acct",
      sessionAlias: "work",
      text: "Session engine switched",
      agentSwitch: { ...message.agentSwitch!, resumeUsed: "yes" },
    })).toBe(false);
  });
});
