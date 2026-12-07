import { describe, expect, it } from "vitest";
import type { Interaction, Thread } from "@ganglion/xacpx-relay-protocol";
import {
  avatarForThread,
  avatarHasOpenInteraction,
  botAvatarState,
  rememberThreadAvatar,
  threadAvatarMembers,
  threadSettings,
} from "../lib/bot-avatar-state";
import type { CharacterAvatarConfig } from "../lib/bot-avatar/types";
import { makeEvent, makeThread } from "./thread/helpers";

const avatarA: CharacterAvatarConfig = { version: 1, kind: "character", shape: "cercle", color: "bleu", expression: "neutre", motion: "auto" };
const avatarB: CharacterAvatarConfig = { version: 1, kind: "character", shape: "galet", color: "rouge", expression: "curieux", motion: "auto" };
const avatarC: CharacterAvatarConfig = { version: 1, kind: "character", shape: "nuage", color: "vert", expression: "heureux", motion: "off" };

function withSettings(id: string, settings: unknown, revision = 1) {
  return makeThread({ id, revision, settings: settings as Thread["settings"] });
}


const interaction: Interaction = {
  id: "interaction-1", instanceId: "instance-1", threadId: "thread-1", turnId: "run-1", workItemId: "member-1",
  kind: "question", status: "open", prompt: "Continue?", createdAt: "2026-10-14T00:00:00Z",
};
const scope = { instanceId: "instance-1", threadId: "thread-1", runId: "run-1", memberTurnId: "member-1" };

describe("Bot avatar settings", () => {
  it("prefers thread.settings.avatar over cached and lifecycle values", () => {
    const thread = withSettings("avatar-settings-thread", { avatar: avatarB }, 3);
    rememberThreadAvatar(thread.id, avatarA, 1);
    expect(avatarForThread(thread)).toEqual(avatarB);
  });

  it("reads the latest detail.settings.avatar event and ignores an older one", () => {
    const thread = makeThread({ id: "avatar-event-thread" });
    const events = [
      makeEvent(thread.id, 1, { kind: "lifecycle", payload: { detail: { settings: { avatar: avatarA } } } as never }),
      makeEvent(thread.id, 2, { kind: "lifecycle", payload: { detail: { settings: { avatar: avatarB } } } as never }),
      makeEvent(thread.id, 3, { kind: "message", payload: { text: "later output" } }),
    ];
    expect(avatarForThread(thread, events)).toEqual(avatarB);
    expect(threadSettings(thread, events)).toMatchObject({ avatar: avatarB });

    const legacy = [...events, makeEvent(thread.id, 4, { kind: "lifecycle", payload: { settings: { avatar: avatarC } } as never })];
    expect(avatarForThread(thread, legacy)).toEqual(avatarC);
  });

  it("keeps the freshest local save without letting an older cached avatar win", () => {
    const thread = withSettings("avatar-cache-thread", { avatar: avatarB }, 3);
    rememberThreadAvatar(thread.id, avatarA, 1);
    expect(avatarForThread(thread)).toEqual(avatarB);
    rememberThreadAvatar(thread.id, avatarC, 4);
    expect(avatarForThread(thread)).toEqual(avatarC);
  });

  it("resolves group member avatars from settings and pane profiles", () => {
    const thread = withSettings("avatar-group-thread", {
      members: [
        { id: "m1", name: "Ada", avatar: avatarA, enabled: true },
        { id: "m2", profileId: "p2", name: "Lin", enabled: false },
      ],
    });
    expect(threadAvatarMembers(thread)).toMatchObject([
      { id: "m1", name: "Ada", avatar: avatarA, enabled: true },
      { id: "m2", name: "Lin", enabled: false },
    ]);

    const profileThread = withSettings("avatar-profile-thread", {
      profiles: { p1: { name: "Grace", avatar: avatarB, driver: "codex" } },
    });
    expect(threadAvatarMembers(profileThread, [{ id: "m1", profileId: "p1", enabled: true }])).toMatchObject([
      { id: "m1", name: "Grace", avatar: avatarB, driver: "codex" },
    ]);
  });
});

describe("Bot avatar activity", () => {
  it("does not let stale output or an open question override a terminal task", () => {
    expect(botAvatarState({ outcome: "failed", liveStatus: "streaming", waiting: true })).toBe("failed");
    expect(botAvatarState({ outcome: "cancelled", memberState: "running", liveStatus: "streaming" })).toBe("cancelled");
  });

  it("keeps a completed outcome distinct from stale live output", () => {
    expect(botAvatarState({ outcome: "completed", runState: "running", liveStatus: "streaming" })).toBe("completed");
    expect(botAvatarState({ runState: "running", memberState: "queued", liveStatus: "streaming" })).toBe("queued");
  });

  it("only displays text output while the owning task is running", () => {
    expect(botAvatarState({ runState: "running", liveStatus: "working" })).toBe("working");
    expect(botAvatarState({ runState: "running", liveStatus: "streaming" })).toBe("streaming");
    expect(botAvatarState({ liveStatus: "streaming" })).toBe("idle");
  });

  it("leaves Router waiting at the run level rather than waiting every member", () => {
    expect(botAvatarState({ runState: "waiting-human", memberState: "running" })).toBe("working");
    expect(botAvatarState({ runState: "waiting-human" })).toBe("waiting");
    expect(botAvatarState({ runState: "running", memberState: "running", waiting: true })).toBe("waiting");
  });

  it("stops activity when the instance disconnects and retains removal priority", () => {
    expect(botAvatarState({ online: false, runState: "running", liveStatus: "streaming" })).toBe("offline");
    expect(botAvatarState({ retired: true, online: false, runState: "running" })).toBe("retired");
  });

  it("requires an open interaction for the exact instance, Thread and WorkItem", () => {
    expect(avatarHasOpenInteraction(interaction, scope)).toBe(true);
    expect(avatarHasOpenInteraction({ ...interaction, instanceId: "instance-2" }, scope)).toBe(false);
    expect(avatarHasOpenInteraction({ ...interaction, threadId: "thread-2" }, scope)).toBe(false);
    expect(avatarHasOpenInteraction(interaction, { ...scope, memberTurnId: "member-2" })).toBe(false);
    expect(avatarHasOpenInteraction({ ...interaction, status: "answered" }, scope)).toBe(false);
  });

  it("rejects a different run and an interaction without product attribution", () => {
    expect(avatarHasOpenInteraction(interaction, { ...scope, runId: "run-2" })).toBe(false);
    expect(avatarHasOpenInteraction({ ...interaction, turnId: undefined }, { ...scope, runId: undefined })).toBe(true);
    expect(avatarHasOpenInteraction({ ...interaction, workItemId: undefined }, { ...scope, memberTurnId: undefined })).toBe(true);
  });
});
