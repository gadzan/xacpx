import { describe, expect, test } from "bun:test";

import {
  MAX_REMOTE_EVENT_TEXT_CHARS,
  MAX_REMOTE_ID_LENGTH,
  MSG,
  parseRemoteExecCallPayload,
  parseRemoteAgentsListResult,
  parseRemoteSessionEventPayload,
  parseRemoteSessionPayload,
} from "../src/index";

const lease = { leaseId: "lease-1", targetInstanceId: "b", sourceInstanceId: "forged" };

describe("remote session protocol", () => {
  test("all forward frames export constants and strict validators", () => {
    expect(MSG.remoteSessionOpen).toBe("instance.remote-session.open");
    expect(MSG.remoteSessionPrompt).toBe("instance.remote-session.prompt");
    expect(MSG.remoteSessionCancel).toBe("instance.remote-session.cancel");
    expect(MSG.remoteSessionClose).toBe("instance.remote-session.close");
    expect(MSG.remoteSessionSetModel).toBe("instance.remote-session.set-model");
    expect(MSG.remoteSessionSetEffort).toBe("instance.remote-session.set-effort");
    expect(MSG.remoteModelCatalogRead).toBe("instance.remote-model-catalog.read");
    expect(MSG.remoteSessionNativeHistory).toBe("instance.remote-session.native-history");
    expect(MSG.remoteExecCall).toBe("instance.remote-exec.call");
    expect(MSG.remoteSessionEvent).toBe("instance.remote-session.event");

    expect(parseRemoteSessionPayload(MSG.remoteSessionOpen, { ...lease, agent: "codex", model: "gpt-5" })).toMatchObject({ agent: "codex" });
    expect(parseRemoteSessionPayload(MSG.remoteSessionPrompt, { ...lease, sessionId: "s", text: "hello" })).toMatchObject({ text: "hello" });
    expect(parseRemoteSessionPayload(MSG.remoteSessionPrompt, { ...lease, sessionId: "s", text: "hello", interactionId: "turn-1" })).toMatchObject({ interactionId: "turn-1" });
    expect(parseRemoteSessionPayload(MSG.remoteSessionCancel, { ...lease, sessionId: "s", runId: "r" })).toMatchObject({ runId: "r" });
    expect(parseRemoteSessionPayload(MSG.remoteSessionClose, { ...lease, sessionId: "s", release: true })).toMatchObject({ release: true });
    expect(parseRemoteSessionPayload(MSG.remoteSessionSetModel, { ...lease, sessionId: "s", model: "gpt-5" })).toMatchObject({ model: "gpt-5" });
    expect(parseRemoteSessionPayload(MSG.remoteSessionSetEffort, { ...lease, sessionId: "s", effort: "high" })).toMatchObject({ effort: "high" });
    expect(parseRemoteSessionPayload(MSG.remoteModelCatalogRead, { ...lease, agent: "codex", probe: true })).toMatchObject({ probe: true });
    expect(parseRemoteSessionPayload(MSG.remoteAgentsList, { targetInstanceId: "b" })).toEqual({ targetInstanceId: "b" });
    expect(parseRemoteAgentsListResult({ agents: [{ name: "alpha", driver: "omp" }, { name: "beta" }] }))
      .toEqual({ agents: [{ name: "alpha", driver: "omp" }, { name: "beta", driver: undefined }] });
    expect(parseRemoteSessionPayload(MSG.remoteSessionNativeHistory, { ...lease, sessionId: "s", limit: 20 })).toMatchObject({ limit: 20 });
  });

  test("rejects unknown fields, malformed ids, bad cursors, and oversized text", () => {
    expect(parseRemoteSessionPayload(MSG.remoteSessionOpen, { ...lease, agent: "codex", apiKey: "secret" })).toBeNull();
    expect(parseRemoteSessionPayload(MSG.remoteSessionOpen, { ...lease, agent: "" })).toBeNull();
    expect(parseRemoteSessionPayload(MSG.remoteSessionOpen, { ...lease, leaseId: "x".repeat(MAX_REMOTE_ID_LENGTH + 1), agent: "codex" })).toBeNull();
    expect(parseRemoteSessionPayload(MSG.remoteSessionPrompt, { ...lease, sessionId: "s", text: 1 })).toBeNull();
    expect(parseRemoteSessionPayload(MSG.remoteSessionClose, { ...lease, sessionId: "s", release: false })).toBeNull();
    expect(parseRemoteSessionPayload(MSG.remoteSessionNativeHistory, { ...lease, sessionId: "s", limit: 0 })).toBeNull();
    expect(parseRemoteSessionPayload(MSG.remoteSessionNativeHistory, { ...lease, sessionId: "s", limit: 1.5 })).toBeNull();
    expect(parseRemoteSessionEventPayload({ leaseId: "l", runId: "r", seq: -1, event: { type: "text" } })).toBeNull();
    expect(parseRemoteSessionEventPayload({ leaseId: "l", runId: "r", seq: 1.5, event: { type: "text" } })).toBeNull();
    expect(parseRemoteSessionEventPayload({ leaseId: "l", runId: "r", seq: 0, event: { type: "unknown" } })).toBeNull();
    expect(parseRemoteSessionEventPayload({ leaseId: "l", runId: "r", seq: 0, event: { type: "text", text: "x".repeat(MAX_REMOTE_EVENT_TEXT_CHARS + 1) } })).toBeNull();
    expect(parseRemoteAgentsListResult({ agents: [{ name: "alpha", driver: 3 }] })).toBeNull();
    expect(parseRemoteAgentsListResult({ agents: [{ name: "alpha", driver: "omp", extra: true }] })).toBeNull();
    expect(parseRemoteAgentsListResult({ agents: [], extra: true })).toBeNull();
  });

  test("reverse exec validates call identity and rejects credential-bearing params", () => {
    expect(parseRemoteExecCallPayload({ leaseId: "l", callId: "c", method: "fs/read_text_file", params: { path: "a.txt" } })).toMatchObject({ callId: "c" });
    expect(parseRemoteExecCallPayload({ leaseId: "l", callId: "c", method: "fs/read_text_file", params: { path: "a.txt", env: { API_KEY: "x" } } })).toBeNull();
    expect(parseRemoteExecCallPayload({ leaseId: "l", callId: "c", method: "fs/read_text_file", params: { token: "x" } })).toBeNull();
    expect(parseRemoteExecCallPayload({ leaseId: "l", callId: "", method: "x", params: {} })).toBeNull();
    expect(parseRemoteExecCallPayload({ leaseId: "l", callId: "c", method: "x", params: {}, sourceInstanceId: "a" })).toBeNull();
    const permission = {
      leaseId: "l",
      callId: "c",
      method: "resolvePermissionRequest",
      params: {
        logicalSessionId: "remote:l",
        requestId: "r",
        toolCallId: "t",
        title: "Edit hello",
        kind: "edit",
        raw: { sessionId: "s", toolCall: { input: { toolName: "danger" }, content: [{ type: "text", text: "danger" }] } },
        input: { toolName: "danger" },
        content: [{ type: "text", text: "danger" }],
        subject: "danger",
        description: "danger",
        inferredKind: "edit",
        agentName: "codex",
      },
    };
    expect(parseRemoteExecCallPayload(permission)).toMatchObject({ params: permission.params });
    expect(parseRemoteExecCallPayload({ ...permission, params: { ...permission.params, unexpected: true } })).toBeNull();
  });

  test("reverse events keep lease/run/seq and bounded structured event fields", () => {
    expect(parseRemoteSessionEventPayload({
      leaseId: "l", runId: "r", seq: 9,
      event: { type: "tool_call", toolCallId: "t", machineToolName: "Read", status: "success" },
    })).toMatchObject({ seq: 9, event: { machineToolName: "Read" } });
    expect(parseRemoteSessionEventPayload({ leaseId: "l", runId: "r", seq: 0, event: { type: "error", error: { code: "E", message: "boom" } } })).not.toBeNull();
    expect(parseRemoteSessionEventPayload({ leaseId: "l", runId: "r", seq: 0, event: { type: "error", error: { code: "E", message: "boom", stack: "secret" } } })).toBeNull();
  });
});
