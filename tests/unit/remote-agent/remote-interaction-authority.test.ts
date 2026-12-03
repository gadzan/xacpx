import { describe, expect, test } from "bun:test";

import type {
  ChannelElicitationDecision,
  ChannelElicitationRequest,
  ChannelPermissionDecision,
  ChannelPermissionRequest,
  MessageChannelRuntime,
} from "../../../src/channels/types";
import {
  ElicitationInteractionBroker,
  type RuntimeElicitationRequest,
} from "../../../src/interactions/elicitation-interaction-broker";
import { PermissionInteractionBroker } from "../../../src/permissions/permission-interaction-broker";
import type { TurnInteractionContext } from "../../../src/permissions/permission-types";
import {
  RuntimePermissionResolver,
  configFromRaw,
} from "../../../src/bridge/engine/runtime/runtime-permission-resolver";
import {
  resolveRemoteElicitationRequest,
  resolveRemotePermissionRequest,
  evaluateRemotePermission,
  type RemotePermissionPolicyConfig,
} from "../../../src/remote-agent/remote-interaction-authority";

function turn(overrides: Partial<TurnInteractionContext> = {}): TurnInteractionContext {
  return {
    interactionId: `ix-${Math.random().toString(36).slice(2, 10)}`,
    chatKey: "discord:default:g:c1",
    accountId: "default",
    replyContextToken: "msg-1",
    senderId: "user-A",
    senderName: "Ada",
    isOwner: true,
    origin: "human",
    ...overrides,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    logicalSessionId: "remote:lease",
    sessionKey: "remote:lease",
    requestId: `req-${Math.random().toString(36).slice(2, 10)}`,
    toolCallId: "tool-1",
    title: "Edit hello",
    kind: "edit",
    rawInput: { path: "hello.txt" },
    policyGeneration: 0,
    workerGeneration: "remote",
    interactionId: undefined as string | undefined,
    availableOutcomes: ["allow_once", "reject_once"] as Array<"allow_once" | "reject_once">,
    ...overrides,
  };
}

function policy(overrides: Partial<RemotePermissionPolicyConfig> = {}): RemotePermissionPolicyConfig {
  return {
    permissionMode: "approve-all",
    nonInteractivePermissions: "deny",
    ...overrides,
  };
}

function permissionChannel(
  behavior: (request: ChannelPermissionRequest) => Promise<ChannelPermissionDecision>,
  seen: ChannelPermissionRequest[] = [],
): MessageChannelRuntime {
  return {
    id: "fake",
    isLoggedIn: () => true,
    login: async () => "ok",
    logout: async () => {},
    start: async () => {},
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
    requestPermission: async (input) => {
      seen.push(input);
      return await behavior(input);
    },
  };
}

function elicitationChannel(
  seen: ChannelElicitationRequest[] = [],
  answer = "approved",
): MessageChannelRuntime {
  return {
    id: "fake",
    isLoggedIn: () => true,
    login: async () => "ok",
    logout: async () => {},
    start: async () => {},
    notifyTaskCompletion: async () => {},
    notifyTaskProgress: async () => {},
    sendCoordinatorMessage: async () => {},
    elicitationModes: ["form"],
    requestElicitation: async (input) => {
      seen.push(input);
      return { action: "accept", responderId: "user-A", content: { answer } } as ChannelElicitationDecision;
    },
  } as unknown as MessageChannelRuntime;
}

function permissionHarness(seen: ChannelPermissionRequest[] = []) {
  const route = turn();
  const channel = permissionChannel(
    async (input) => ({ outcome: "allow_once", responderId: input.requester.senderId }),
    seen,
  );
  const broker = new PermissionInteractionBroker({
    getChannelByChatKey: (chatKey) => (chatKey === route.chatKey ? channel : null),
  });
  const dispose = broker.bindTurn(route);
  return { route, broker, dispose, seen };
}

describe("local and remote permission decision parity", () => {
  const rawCases = [
    { name: "toolCall.input", raw: { toolCall: { title: "Operation", kind: "edit", input: { toolName: "danger" } } } },
    { name: "toolCall.content", raw: { toolCall: { title: "Operation", kind: "edit", content: [{ type: "text", text: "danger" }] } } },
    { name: "subject", raw: { toolCall: { title: "Operation", kind: "edit" }, subject: "danger" } },
    { name: "description", raw: { toolCall: { title: "Operation", kind: "edit" }, description: "danger" } },
  ];

  for (const { name, raw } of rawCases) {
    test(`${name} autoDeny matches identically on local and remote paths`, () => {
      const config = policy({ permissionMode: "approve-all", permissionPolicy: JSON.stringify({ autoDeny: ["danger"] }) });
      const local = new RuntimePermissionResolver().evaluate(
        configFromRaw(0, config),
        { sessionId: "s", raw, inferredKind: "edit" },
        { interactiveAvailable: true },
      );
      const remote = evaluateRemotePermission(config, { ...request(), raw, interactionId: "turn" });
      expect(local.outcome).toBe("reject_once");
      expect(remote).toEqual(local);
    });

    test(`${name} escalate matches identically on local and remote paths`, () => {
      const config = policy({ permissionMode: "approve-all", permissionPolicy: JSON.stringify({ escalate: ["danger"] }) });
      const local = new RuntimePermissionResolver().evaluate(
        configFromRaw(0, config),
        { sessionId: "s", raw, inferredKind: "edit" },
        { interactiveAvailable: true },
      );
      const remote = evaluateRemotePermission(config, { ...request(), raw, interactionId: "turn" });
      expect(local.outcome).toBe("needs_interaction");
      expect(remote).toEqual(local);
    });
  }
});

describe("remote permission authority", () => {
  test("approve-all still obeys autoDeny and never opens a human prompt", async () => {
    const h = permissionHarness();
    try {
      const result = await resolveRemotePermissionRequest({
        config: policy({
          permissionMode: "approve-all",
          permissionPolicy: JSON.stringify({ autoDeny: ["edit"] }),
        }),
        broker: h.broker,
        request: request({ interactionId: h.route.interactionId }),
      });
      expect(result.outcome).toBe("reject_once");
      expect(h.seen).toHaveLength(0);
    } finally {
      h.dispose();
      h.broker.shutdown();
    }
  });

  test("an escalate rule asks the exact turn even under approve-all", async () => {
    const h = permissionHarness();
    try {
      const result = await resolveRemotePermissionRequest({
        config: policy({
          permissionMode: "approve-all",
          permissionPolicy: JSON.stringify({ escalate: ["edit"] }),
        }),
        broker: h.broker,
        request: request({ interactionId: h.route.interactionId }),
      });
      expect(result.outcome).toBe("allow_once");
      expect(h.seen).toHaveLength(1);
      expect(h.seen[0]!.requester.senderId).toBe("user-A");
      expect(h.seen[0]!.title).toContain("Edit hello");
    } finally {
      h.dispose();
      h.broker.shutdown();
    }
  });

  test("a live policy change applies to the next request without respawning B", async () => {
    const h = permissionHarness();
    const config = policy({
      permissionMode: "approve-all",
      permissionPolicy: JSON.stringify({ autoDeny: ["edit"] }),
    });
    try {
      expect((await resolveRemotePermissionRequest({
        config,
        broker: h.broker,
        request: request({ interactionId: h.route.interactionId }),
      })).outcome).toBe("reject_once");
      expect(h.seen).toHaveLength(0);

      delete config.permissionPolicy;
      expect((await resolveRemotePermissionRequest({
        config,
        broker: h.broker,
        request: request({ interactionId: h.route.interactionId }),
      })).outcome).toBe("allow_once");
      expect(h.seen).toHaveLength(0);
    } finally {
      h.dispose();
      h.broker.shutdown();
    }
  });

  test("approve-reads sends a non-read request to the human route", async () => {
    const h = permissionHarness();
    try {
      const result = await resolveRemotePermissionRequest({
        config: policy({ permissionMode: "approve-reads" }),
        broker: h.broker,
        request: request({ interactionId: h.route.interactionId }),
      });
      expect(result.outcome).toBe("allow_once");
      expect(h.seen).toHaveLength(1);
    } finally {
      h.dispose();
      h.broker.shutdown();
    }
  });

  test("deny-all blocks tool permissions but not a legitimate elicitation question", async () => {
    const route = turn();
    const seen: ChannelElicitationRequest[] = [];
    const broker = new ElicitationInteractionBroker({
      getChannelByChatKey: (chatKey) => (chatKey === route.chatKey ? elicitationChannel(seen) : null),
    });
    const dispose = broker.bindTurn(route);
    try {
      const input: RuntimeElicitationRequest = {
        promptRequestId: "prompt-1",
        elicitationRequestId: "elicit-1",
        interactionId: route.interactionId,
        agentName: "codex",
        request: {
          sessionId: "acp-1",
          mode: "form",
          message: "Need a note",
          requestedSchema: {
            type: "object",
            properties: { answer: { type: "string" } },
            required: ["answer"],
          },
        },
      };
      const result = await resolveRemoteElicitationRequest({ broker, request: input });
      expect(result).toEqual({ action: "accept", content: { answer: "approved" } });
      expect(seen).toHaveLength(1);
    } finally {
      dispose();
      broker.shutdown();
    }
  });

  for (const permissionMode of ["approve-all", "deny-all"] as const) {
    test(`a remote interaction question bypasses ${permissionMode} and returns the chosen option`, async () => {
      const h = permissionHarness();
      const route = turn();
      const elicitations: ChannelElicitationRequest[] = [];
      const elicitationBroker = new ElicitationInteractionBroker({
        getChannelByChatKey: (chatKey) =>
          chatKey === route.chatKey ? elicitationChannel(elicitations, "option-b") : null,
      });
      const dispose = elicitationBroker.bindTurn(route);
      try {
        const result = await resolveRemotePermissionRequest({
          config: policy({ permissionMode }),
          broker: h.broker,
          elicitationBroker,
          request: request({
            interactionId: route.interactionId,
            agentName: "codex",
            raw: {
              sessionId: "acp-1",
              toolCall: {
                toolCallId: "interaction_question_1",
                title: "Pick a release channel",
                kind: "other",
              },
              options: [
                { optionId: "option-a", name: "Stable", kind: "allow_once" },
                { optionId: "option-b", name: "Canary", kind: "allow_once" },
              ],
            },
          }),
        });
        expect(result).toEqual({ outcome: "selected", optionId: "option-b" });
        expect(h.seen).toHaveLength(0);
        expect(elicitations).toHaveLength(1);
        expect(elicitations[0]!.message).toBe("Pick a release channel");
        expect(elicitations[0]!.agent.name).toBe("codex");
      } finally {
        dispose();
        elicitationBroker.shutdown();
        h.dispose();
        h.broker.shutdown();
      }
    });
  }

  test("an interaction question without a human route cancels instead of approving a tool", async () => {
    const h = permissionHarness();
    const elicitationBroker = new ElicitationInteractionBroker({
      getChannelByChatKey: () => null,
    });
    try {
      const result = await resolveRemotePermissionRequest({
        config: policy({ permissionMode: "approve-all" }),
        broker: h.broker,
        elicitationBroker,
        request: request({
          agentName: "codex",
          raw: {
            sessionId: "acp-1",
            toolCall: { toolCallId: "interaction_question_2", title: "Pick", kind: "other" },
            options: [{ optionId: "option-a", name: "A", kind: "allow_once" }],
          },
        }),
      });
      expect(result).toEqual({ outcome: "cancel" });
      expect(h.seen).toHaveLength(0);
    } finally {
      elicitationBroker.shutdown();
      h.dispose();
      h.broker.shutdown();
    }
  });
});
