import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingTopicSwitchDto, SwitchIntentDto, SwitchTargetDto, WebServerEvent } from "@ganglion/xacpx-relay-protocol";

const rpc = vi.fn();
const apiGet = vi.fn();
vi.mock("../api/client", () => ({
  ApiError: class extends Error {},
  api: {
    rpc: (instanceId: string, type: string, payload?: unknown) => rpc(instanceId, type, payload),
    get: (path: string) => apiGet(path),
  },
}));

import { useInstancesStore } from "../stores/instances";
import { useSessionControlsStore } from "../stores/session-controls";
import { useDirectBotsStore } from "../stores/direct-bots";
import { dismissToast, useToasts } from "../lib/use-toasts";

const target: SwitchTargetDto = { agent: "claude", model: "sonnet", effort: "high" };
const pending: SwitchIntentDto = { target, revision: 2, clearEpoch: 0, createdAt: "2026-12-03T00:00:00.000Z" };
const topicPending: PendingTopicSwitchDto = { topicId: "topic-1", target, revision: 2, clearEpoch: 0, requestedAt: "2026-12-03T00:00:00.000Z" };

beforeEach(() => {
  setActivePinia(createPinia());
  rpc.mockReset();
  apiGet.mockReset();
  apiGet.mockRejectedValue(new Error("not configured"));
  for (const toast of [...useToasts().value]) dismissToast(toast.id);
  useInstancesStore().instances = [{
    id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true,
    agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }], workspaces: [], agentCatalog: [],
    sessions: [{ alias: "backend", agent: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false }],
  }] as never;
});

describe("seamless session switch store", () => {
  it("registers a next-send target without mutating current model/effort", async () => {
    rpc.mockResolvedValueOnce({ pending });
    const controls = useSessionControlsStore();
    controls.modelCurrent = "gpt-5";
    controls.effortCurrent = "low";
    await expect(controls.setSessionSwitch("i1", "backend", target)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("i1", "control.session.switch.set", { sessionAlias: "backend", target });
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending);
    expect(controls.modelCurrent).toBe("gpt-5");
    expect(controls.effortCurrent).toBe("low");
  });

  it("cancels with the observed revision and clears only that intent", async () => {
    const row = useInstancesStore().findSessionRow("i1", "backend")!;
    row.pendingSwitch = pending;
    rpc.mockResolvedValueOnce({ cancelled: true });
    const controls = useSessionControlsStore();
    await expect(controls.cancelSessionSwitch("i1", "backend", 2)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("i1", "control.session.switch.cancel", { sessionAlias: "backend", controlRevision: 2 });
    expect(controls.sessionPendingSwitch("i1", "backend")).toBeUndefined();
  });

  it("a stale cancel adopts the newer pending revision instead of erasing it", async () => {
    const row = useInstancesStore().findSessionRow("i1", "backend")!;
    row.pendingSwitch = pending;
    const newer = { ...pending, revision: 3, target: { agent: "codex", model: "gpt-5.2" } };
    rpc.mockResolvedValueOnce({ cancelled: false, pending: newer });
    const controls = useSessionControlsStore();
    await expect(controls.cancelSessionSwitch("i1", "backend", 2)).resolves.toBe(false);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(newer);
  });

  it("falls back to legacy model/effort RPCs on an older core", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    rpc.mockResolvedValueOnce({ ok: true, current: "sonnet" });
    rpc.mockResolvedValueOnce({ ok: true, current: "high" });
    const controls = useSessionControlsStore();
    controls.modelCurrent = "gpt-5";
    controls.modelAvailable = ["gpt-5", "sonnet"];
    controls.effortCurrent = "low";
    controls.effortAvailable = ["low", "high"];
    await expect(controls.setSessionSwitch("i1", "backend", { agent: "codex", model: "sonnet", effort: "high" })).resolves.toBe(true);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual([
      "control.session.switch.set", "control.session.model.set", "control.session.effort.set",
    ]);
  });

  it("does not pretend an Agent change worked on an older core", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    const controls = useSessionControlsStore();
    await expect(controls.setSessionSwitch("i1", "backend", target)).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("turn-started retires the consumed pending badge", async () => {
    const row = useInstancesStore().findSessionRow("i1", "backend")!;
    row.pendingSwitch = pending;
    const controls = useSessionControlsStore();
    await controls.applyLiveEvent({
      kind: "control-event", instanceId: "i1",
      event: { type: "turn-started", chatKey: "relay:a", sessionAlias: "backend" },
    } as WebServerEvent);
    expect(controls.sessionPendingSwitch("i1", "backend")).toBeUndefined();
  });
});

describe("seamless Direct Bot topic switch store", () => {
  it("sets and cancels a topic intent with revision CAS", async () => {
    const store = useDirectBotsStore();
    store.topicsByConversation["i1:conv-1"] = [{ id: "topic-1", conversationId: "conv-1", title: "T", status: "active", createdAt: "now", updatedAt: "now" }];
    rpc.mockResolvedValueOnce(topicPending);
    await expect(store.setTopicSwitch("i1", "conv-1", "topic-1", target)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("i1", "control.topics.switch.set", { conversationId: "conv-1", topicId: "topic-1", target });
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(topicPending);
    rpc.mockResolvedValueOnce({ cancelled: true });
    await expect(store.cancelTopicSwitch("i1", "conv-1", "topic-1", 2)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("i1", "control.topics.switch.cancel", { conversationId: "conv-1", topicId: "topic-1", controlRevision: 2 });
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toBeUndefined();
  });

  it("keeps a newer topic selection when a stale cancel loses", async () => {
    const store = useDirectBotsStore();
    store.topicsByConversation["i1:conv-1"] = [{ id: "topic-1", conversationId: "conv-1", title: "T", status: "active", createdAt: "now", updatedAt: "now", pendingSwitch: topicPending }];
    const newer = { ...topicPending, revision: 3 };
    rpc.mockResolvedValueOnce({ cancelled: false, pending: newer });
    await expect(store.cancelTopicSwitch("i1", "conv-1", "topic-1", 2)).resolves.toBe(false);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(newer);
  });
});
