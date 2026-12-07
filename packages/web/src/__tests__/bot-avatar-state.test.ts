import { describe, expect, it } from "vitest";
import type { Interaction } from "@ganglion/xacpx-relay-protocol";
import { avatarHasOpenInteraction, botAvatarState } from "../lib/bot-avatar-state";

const interaction: Interaction = {
  id: "interaction-1", instanceId: "instance-1", threadId: "thread-1", turnId: "run-1", workItemId: "member-1",
  kind: "question", status: "open", prompt: "Continue?", createdAt: "2026-10-14T00:00:00Z",
};
const scope = { instanceId: "instance-1", threadId: "thread-1", runId: "run-1", memberTurnId: "member-1" };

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
