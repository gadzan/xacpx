import { describe, expect, test } from "bun:test";

import {
  MSG,
  errorPayload,
  isErrorPayload,
  parseControlPayload,
  parseDesktopEventPayload,
  parseTerminalEventPayload,
} from "../../../../packages/relay-protocol/src/index.js";

describe("relay tunnel protocol", () => {
  test("exports only live tunnel message families", () => {
    expect(MSG.terminalOpen).toBe("instance.terminal.open");
    expect(MSG.instanceRegister).toBe("instance.register");
    expect(MSG.instanceEvent).toBe("instance.event");
    expect(MSG.desktopPrepare).toBe("instance.desktop.prepare");
    expect(MSG.remoteSessionOpen).toBe("instance.remote-session.open");
    expect(MSG).not.toHaveProperty("sessionsCreate");
    expect(MSG).not.toHaveProperty("conversationPrompt");
    expect(isErrorPayload(errorPayload("bad", "broken"))).toBe(true);
    expect(isErrorPayload({ error: { code: "bad" } })).toBe(false);
  });

  test("validates terminal control requests", () => {
    expect(parseControlPayload(MSG.terminalOpen, {
      chatKey: "chat-1",
      sessionAlias: "main",
      viewerId: "viewer-1",
      cols: 120,
      rows: 40,
    })).toMatchObject({ viewerId: "viewer-1" });
    expect(parseControlPayload(MSG.terminalOpen, {
      chatKey: "chat-1",
      sessionAlias: "main",
      viewerId: "viewer-1",
      cols: 0,
      rows: 40,
    })).toBeNull();
    expect(parseControlPayload(MSG.terminalTerminate, { terminalId: "term-1", generation: "g1" })).toEqual({
      terminalId: "term-1",
      generation: "g1",
    });
  });

  test("validates terminal viewer and resource events", () => {
    expect(parseTerminalEventPayload(MSG.terminalInput, {
      attachmentId: "a1",
      generation: "g1",
      viewerId: "v1",
      dataBase64: "aGk=",
    })).toMatchObject({ attachmentId: "a1" });
    expect(parseTerminalEventPayload(MSG.terminalInput, {
      attachmentId: "a1",
      generation: "g1",
      viewerId: "v1",
      dataBase64: "not base64",
    })).toBeNull();
    expect(parseTerminalEventPayload(MSG.terminalViewerEvent, {
      attachmentId: "a1",
      viewerId: "v1",
      event: { kind: "terminal-role-changed", terminalId: "t1", role: "spectator", viewerCount: 2 },
    })).toMatchObject({ event: { role: "spectator" } });
    expect(parseTerminalEventPayload(MSG.terminalResourceExit, {
      terminalId: "t1",
      generation: "g1",
      reason: "closed",
      code: 0,
    })).toMatchObject({ terminalId: "t1" });
  });

  test("validates desktop prepare and cancel frames", () => {
    expect(parseControlPayload(MSG.desktopPrepare, {
      streamId: "s1",
      ticket: "ticket",
      expiresAt: 1,
      credential: { kind: "ard", username: "user", password: "pass" },
    })).toMatchObject({ streamId: "s1", credential: { kind: "ard" } });
    expect(parseControlPayload(MSG.desktopPrepare, { streamId: "s1", ticket: "", expiresAt: 1 })).toBeNull();
    expect(parseDesktopEventPayload(MSG.desktopCancel, { streamId: "s1" })).toEqual({ streamId: "s1" });
  });
});
