import { describe, expect, test } from "bun:test";

import {
  MSG,
  RELAY_PROTOCOL_VERSION,
  type RelayEnvelope,
} from "@ganglion/xacpx-relay-protocol";

import { createControlBridge } from "../src/index";

const req = (type: string, payload: unknown): RelayEnvelope => ({
  protocolVersion: RELAY_PROTOCOL_VERSION,
  kind: "req",
  id: "request-1",
  type,
  payload,
});

function dispatch(
  bridge: ReturnType<typeof createControlBridge>,
  type: string,
  payload: unknown,
): Promise<unknown> {
  return new Promise((resolve) => bridge(req(type, payload), resolve));
}

const target = { instanceId: "instance-b", agent: "codex", model: "gpt-5", effort: "high" };

describe("switch intent control bridge", () => {
  test("dispatches Session set/cancel with scope, target, reason, and revision", async () => {
    const calls: unknown[][] = [];
    const session = {
      alias: "work",
      agent: "codex",
      workspace: "workspace",
      transportSession: "transport-1",
      running: false,
      archived: false,
      pendingSwitch: {
        target,
        revision: 2,
        clearEpoch: 0,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const control = {
      setSessionSwitchIntent: async (...args: unknown[]) => {
        calls.push(["set", ...args]);
        return session;
      },
      cancelSessionSwitchIntent: async (...args: unknown[]) => {
        calls.push(["cancel", ...args]);
        return { ...session, pendingSwitch: undefined };
      },
    };
    const bridge = createControlBridge(control as never);

    expect(await dispatch(bridge, MSG.sessionSwitchSet, {
      chatKey: "relay:account",
      sessionAlias: "work",
      target,
      reason: "switch engine",
    })).toBe(session);
    expect(await dispatch(bridge, MSG.sessionSwitchCancel, {
      chatKey: "relay:account",
      sessionAlias: "work",
      expectedRevision: 2,
    })).toEqual({ ...session, pendingSwitch: undefined });
    expect(await dispatch(bridge, MSG.sessionSwitchCancel, {
      chatKey: "relay:account",
      sessionAlias: "work",
      controlRevision: 3,
    })).toEqual({ ...session, pendingSwitch: undefined });
    expect(calls).toEqual([
      ["set", "relay:account", "work", target, "switch engine"],
      ["cancel", "relay:account", "work", 2],
      ["cancel", "relay:account", "work", 3],
    ]);
  });

  test("forwards execution instance aliases and create/update fields", async () => {
    const calls: unknown[][] = [];
    const control = {
      setSessionSwitchIntent: async (...args: unknown[]) => { calls.push(["session-switch", ...args]); return {}; },
      setTopicSwitchIntent: async (...args: unknown[]) => { calls.push(["topic-switch", ...args]); return {}; },
      createSession: async (...args: unknown[]) => { calls.push(["session-create", ...args]); return {}; },
      createBot: async (...args: unknown[]) => { calls.push(["bot-create", ...args]); return {}; },
      updateBot: async (...args: unknown[]) => { calls.push(["bot-update", ...args]); return {}; },
    };
    const bridge = createControlBridge(control as never);
    await dispatch(bridge, MSG.sessionSwitchSet, {
      chatKey: "relay:account", sessionAlias: "work", target, targetInstanceId: "instance-b",
    });
    await dispatch(bridge, MSG.topicsSwitchSet, {
      conversationId: "conversation-1", topicId: "topic-1", target, targetInstanceId: "instance-b",
    });
    await dispatch(bridge, MSG.sessionsCreate, {
      chatKey: "relay:account", alias: "work", agent: "codex", workspace: "backend", executionInstanceId: "instance-b",
    });
    await dispatch(bridge, MSG.botsCreate, {
      name: "Reviewer", agent: "codex", workspace: "backend", executionInstanceId: "instance-b",
    });
    await dispatch(bridge, MSG.botsUpdate, { id: "bot-1", executionInstanceId: null });
    expect(calls).toEqual([
      ["session-switch", "relay:account", "work", target, undefined],
      ["topic-switch", "conversation-1", "topic-1", target, undefined],
      ["session-create", "relay:account", "work", "codex", "backend", undefined, undefined, "instance-b"],
      ["bot-create", { name: "Reviewer", agent: "codex", workspace: "backend", executionInstanceId: "instance-b" }],
      ["bot-update", "bot-1", { executionInstanceId: null }],
    ]);
  });

  test("dispatches Topic set/cancel with Conversation scope and revision", async () => {
    const calls: unknown[][] = [];
    const topic = {
      id: "topic-1",
      conversationId: "conversation-1",
      title: "Work",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      pendingSwitch: {
        topicId: "topic-1",
        target,
        revision: 4,
        clearEpoch: 1,
        requestedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const control = {
      setTopicSwitchIntent: async (...args: unknown[]) => {
        calls.push(["set", ...args]);
        return topic;
      },
      cancelTopicSwitchIntent: async (...args: unknown[]) => {
        calls.push(["cancel", ...args]);
        return { ...topic, pendingSwitch: undefined };
      },
    };
    const bridge = createControlBridge(control as never);

    expect(await dispatch(bridge, MSG.topicsSwitchSet, {
      conversationId: "conversation-1",
      topicId: "topic-1",
      target,
      reason: "switch engine",
    })).toBe(topic);
    expect(await dispatch(bridge, MSG.topicsSwitchCancel, {
      conversationId: "conversation-1",
      topicId: "topic-1",
      expectedRevision: 4,
    })).toEqual({ ...topic, pendingSwitch: undefined });
    expect(calls).toEqual([
      ["set", "conversation-1", "topic-1", target, "switch engine"],
      ["cancel", "conversation-1", "topic-1", 4],
    ]);
  });

  test("rejects malformed payloads and missing set targets before calling core", async () => {
    let calls = 0;
    const control = {
      setSessionSwitchIntent: async () => { calls++; },
      setTopicSwitchIntent: async () => { calls++; },
    };
    const bridge = createControlBridge(control as never);

    expect(await dispatch(bridge, MSG.sessionSwitchSet, {
      chatKey: "relay:account",
      sessionAlias: "work",
      target: { model: "gpt-5" },
    })).toMatchObject({ error: { code: "invalid-payload" } });
    expect(await dispatch(bridge, MSG.topicsSwitchSet, {
      conversationId: "conversation-1",
      topicId: "topic-1",
      target: { ...target, effort: 1 },
    })).toMatchObject({ error: { code: "invalid-payload" } });
    expect(await dispatch(bridge, MSG.sessionSwitchSet, {
      chatKey: "relay:account",
      sessionAlias: "work",
    })).toMatchObject({ error: { code: "invalid-payload" } });
    expect(await dispatch(bridge, MSG.topicsSwitchSet, {
      conversationId: "conversation-1",
      topicId: "topic-1",
    })).toMatchObject({ error: { code: "invalid-payload" } });
    expect(calls).toBe(0);
  });

  test("returns unsupported-rpc for each intent method on an older core", async () => {
    const bridge = createControlBridge({} as never);
    for (const [type, payload] of [
      [MSG.sessionSwitchSet, { chatKey: "relay:account", sessionAlias: "work", target }],
      [MSG.sessionSwitchCancel, { chatKey: "relay:account", sessionAlias: "work" }],
      [MSG.topicsSwitchSet, { conversationId: "conversation-1", topicId: "topic-1", target }],
      [MSG.topicsSwitchCancel, { conversationId: "conversation-1", topicId: "topic-1" }],
    ] as const) {
      expect(await dispatch(bridge, type, payload)).toMatchObject({
        error: { code: "unsupported-rpc" },
      });
    }
  });
});
