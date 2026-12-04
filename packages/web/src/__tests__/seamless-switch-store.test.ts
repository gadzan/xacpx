import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationMessageDto, PendingTopicSwitchDto, SwitchIntentDto, SwitchTargetDto, WebServerEvent } from "@ganglion/xacpx-relay-protocol";

const rpc = vi.fn();
const apiGet = vi.fn();
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {
    constructor(public code: string, message = code) { super(message); }
  },
  api: {
    rpc: (instanceId: string, type: string, payload?: unknown) => rpc(instanceId, type, payload),
    get: (path: string) => apiGet(path),
  },
}));

import { ApiError } from "../api/client";
import { useInstancesStore } from "../stores/instances";
import { useSessionControlsStore } from "../stores/session-controls";
import { useDirectBotsStore } from "../stores/direct-bots";
import { dismissToast, useToasts } from "../lib/use-toasts";

const target: SwitchTargetDto = { agent: "claude", model: "sonnet", effort: "high" };
const pending: SwitchIntentDto = { target, revision: 2, clearEpoch: 0, createdAt: "2026-12-03T00:00:00.000Z" };
const pending3: SwitchIntentDto = { ...pending, revision: 3, target: { agent: "codex", model: "gpt-5.2" } };
const topicPending: PendingTopicSwitchDto = { topicId: "topic-1", target, revision: 2, clearEpoch: 0, requestedAt: "2026-12-03T00:00:00.000Z" };
const topicPending3: PendingTopicSwitchDto = { ...topicPending, revision: 3, target: { agent: "codex", model: "gpt-5.2" } };

function seedInstances(): void {
  useInstancesStore().instances = [{
    id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true,
    agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }], workspaces: [], agentCatalog: [],
    sessions: [
      { alias: "backend", agent: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false },
      { alias: "other", agent: "codex", workspace: "repo", transportSession: "t2", running: true, archived: false },
    ],
  }] as never;
}

beforeEach(() => {
  setActivePinia(createPinia());
  rpc.mockReset();
  apiGet.mockReset();
  apiGet.mockRejectedValue(new Error("not configured"));
  for (const toast of [...useToasts().value]) dismissToast(toast.id);
  seedInstances();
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
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending);
    rpc.mockResolvedValueOnce({ cancelled: true });
    const controls = useSessionControlsStore();
    await expect(controls.cancelSessionSwitch("i1", "backend", 2)).resolves.toBe(true);
    expect(rpc).toHaveBeenCalledWith("i1", "control.session.switch.cancel", { sessionAlias: "backend", controlRevision: 2 });
    expect(controls.sessionPendingSwitch("i1", "backend")).toBeUndefined();
  });

  it("a stale cancel adopts the newer pending revision instead of erasing it", async () => {
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending);
    rpc.mockResolvedValueOnce({ cancelled: false, pending: pending3 });
    const controls = useSessionControlsStore();
    await expect(controls.cancelSessionSwitch("i1", "backend", 2)).resolves.toBe(false);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending3);
  });

  it("ignores an older Set response that arrives after revision 3", async () => {
    let resolveSet!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveSet = resolve; }));
    const controls = useSessionControlsStore();
    const setting = controls.setSessionSwitch("i1", "backend", target);
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending3);
    resolveSet({ pending });
    await expect(setting).resolves.toBe(false);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending3);
  });

  it("ignores an older successful Cancel response after a newer Set", async () => {
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending);
    let resolveCancel!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveCancel = resolve; }));
    const controls = useSessionControlsStore();
    const cancelling = controls.cancelSessionSwitch("i1", "backend", 2);
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending3);
    resolveCancel({ cancelled: true });
    await expect(cancelling).resolves.toBe(false);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending3);
  });

  it("does not let an older sessions list snapshot erase a newer local intent", async () => {
    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = useInstancesStore().loadSessions("i1");
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending3);
    resolveList({ sessions: [{ alias: "backend", agent: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false }], hasMore: false });
    await loading;
    expect(useInstancesStore().findSessionRow("i1", "backend")?.pendingSwitch).toEqual(pending3);
  });

  it("rejects a slower Set response for the exact revision a Cancel already retired", async () => {
    let resolveSet!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveSet = resolve; }));
    const controls = useSessionControlsStore();
    const setting = controls.setSessionSwitch("i1", "backend", target);
    rpc.mockResolvedValueOnce({ cancelled: true });
    await expect(controls.cancelSessionSwitch("i1", "backend", 2)).resolves.toBe(true);
    resolveSet({ pending });
    await expect(setting).resolves.toBe(false);
    expect(controls.sessionPendingSwitch("i1", "backend")).toBeUndefined();
  });

  it("does not resurrect a cancelled revision from a list snapshot taken before the cancel", async () => {
    const store = useInstancesStore();
    store.writeSessionPendingSwitch("i1", "backend", pending);
    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadSessions("i1");
    rpc.mockResolvedValueOnce({ cancelled: true });
    const controls = useSessionControlsStore();
    await expect(controls.cancelSessionSwitch("i1", "backend", 2)).resolves.toBe(true);
    resolveList({ sessions: [{ alias: "backend", agent: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false, pendingSwitch: pending }], hasMore: false });
    await loading;
    expect(store.findSessionRow("i1", "backend")?.pendingSwitch).toBeUndefined();
  });

  it("does not let an authoritative event overwrite a newer local revision or effective target", () => {
    const store = useInstancesStore();
    const row = store.findSessionRow("i1", "backend")!;
    const pending4 = { ...pending3, revision: 4, target: { agent: "claude", model: "sonnet-4" } };
    const effective4 = { agent: "claude", model: "sonnet-4", effort: "high" };
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 3, effectiveTarget: effective4 });
    store.writeSessionPendingSwitch("i1", "backend", pending4);
    row.effectiveTarget = effective4;
    row.executionInstanceId = "i2";
    store.applySessionSwitchSnapshot("i1", "backend", {
      consumedRevision: 2,
      pendingSwitch: pending3,
      effectiveTarget: pending3.target,
    });
    expect(row.pendingSwitch).toEqual(pending4);
    expect(row.effectiveTarget).toEqual(effective4);
    expect(row.executionInstanceId).toBe("i2");
  });

  it("merges a sparse authoritative local target and clears the old remote execution id", () => {
    const store = useInstancesStore();
    const row = store.findSessionRow("i1", "backend")!;
    row.effectiveTarget = { agent: "codex", model: "gpt-5", effort: "high" };
    row.executionInstanceId = "i2";
    store.applySessionSwitchSnapshot("i1", "backend", {
      consumedRevision: 1,
      effectiveTarget: { agent: "codex" },
    });
    expect(row.effectiveTarget).toEqual({ agent: "codex", model: "gpt-5", effort: "high" });
    expect(row.executionInstanceId).toBeUndefined();
  });

  it("discards an in-flight sessions.list snapshot that predates a local switch-back", async () => {
    const store = useInstancesStore();
    let resolveFirst!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
    const loading = store.loadSessions("i1");
    const localTarget = { agent: "claude", model: "sonnet-5", effort: "high" };
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 3, effectiveTarget: localTarget });
    const base = { alias: "backend", agent: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false };
    resolveFirst({ sessions: [{ ...base, effectiveTarget: { instanceId: "i2", agent: "codex", model: "gpt-5" }, executionInstanceId: "i2" }], hasMore: false });
    await loading;
    expect(store.findSessionRow("i1", "backend")?.agent).toBe("claude");
    expect(store.findSessionRow("i1", "backend")?.effectiveTarget).toEqual(localTarget);
    expect(store.findSessionRow("i1", "backend")?.executionInstanceId).toBeUndefined();
  });

  it("discards a stale archived sessions.list snapshot and keeps the newer Agent with its target", async () => {
    const store = useInstancesStore();
    const localTarget = { agent: "claude", model: "sonnet-5", effort: "high" };
    let resolveOld!: (value: unknown) => void;
    let resolveFresh!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const loading = store.loadArchivedSessions("i1");
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 3, effectiveTarget: localTarget });
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveFresh = resolve; }));
    const oldRow = { alias: "backend", agent: "codex", workspace: "repo", transportSession: "t1", running: false, archived: true, effectiveTarget: { instanceId: "i2", agent: "codex", model: "gpt-5" }, executionInstanceId: "i2" };
    resolveOld({ sessions: [oldRow], hasMore: false });
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(store.findSessionRow("i1", "backend")?.agent).toBe("claude");
    expect(store.findSessionRow("i1", "backend")?.effectiveTarget).toEqual(localTarget);
    resolveFresh({ sessions: [{ ...oldRow, agent: "claude", effectiveTarget: localTarget, executionInstanceId: undefined }], hasMore: false });
    await loading;
    expect(store.findSessionRow("i1", "backend")?.agent).toBe("claude");
    expect(store.findSessionRow("i1", "backend")?.effectiveTarget).toEqual(localTarget);
  });

  it("discards a stale grouped sessions.list snapshot before publishing old rows", async () => {
    const store = useInstancesStore();
    const inst = store.byId("i1")!;
    const targetB = { agent: "claude", model: "sonnet-5", effort: "high" };
    inst.groupArchived = {
      "agent:claude": {
        loaded: true, hasMore: false, nextOffset: 1,
        sessions: [{ alias: "sleeping", agent: "claude", workspace: "repo", transportSession: "t9", running: false, archived: true, effectiveTarget: targetB }],
      },
    };
    let resolveOld!: (value: unknown) => void;
    let resolveFresh!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const loading = store.loadGroupArchivedSessions("i1", "agent", "claude");
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 3, effectiveTarget: targetB });
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveFresh = resolve; }));
    const oldRow = { alias: "sleeping", agent: "codex", workspace: "repo", transportSession: "t9", running: false, archived: true, effectiveTarget: { agent: "codex", model: "gpt-5" } };
    resolveOld({ sessions: [oldRow], hasMore: false });
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    expect(inst.groupArchived["agent:claude"].sessions[0]?.agent).toBe("claude");
    expect(inst.groupArchived["agent:claude"].sessions[0]?.effectiveTarget).toEqual(targetB);
    resolveFresh({ sessions: [{ ...oldRow, agent: "claude", effectiveTarget: targetB }], hasMore: false });
    await loading;
    expect(inst.groupArchived["agent:claude"].sessions[0]?.agent).toBe("claude");
    expect(inst.groupArchived["agent:claude"].sessions[0]?.effectiveTarget).toEqual(targetB);
  });

  it("synchronizes or clears the row driver when a switch event changes the effective Agent", () => {
    const store = useInstancesStore();
    const row = store.findSessionRow("i1", "backend")!;
    row.driver = "codex";
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 1, effectiveTarget: { agent: "claude", model: "sonnet" } });
    expect(row.driver).toBe("claude");
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 2, effectiveTarget: { agent: "future-agent" } });
    expect(row.driver).toBeUndefined();
  });

  it("never restores a stale DTO driver when the current Agent driver is missing", async () => {
    const store = useInstancesStore();
    const row = store.findSessionRow("i1", "backend")!;
    row.driver = "codex";
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 1, effectiveTarget: { agent: "claude", model: "sonnet" } });
    delete row.driver;
    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadSessions("i1");
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 2, effectiveTarget: { agent: "claude", model: "sonnet" } });
    delete row.driver;
    resolveList({ sessions: [{ alias: "backend", agent: "codex", driver: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false, effectiveTarget: { instanceId: "i2", agent: "codex", model: "gpt-5" }, executionInstanceId: "i2" }], hasMore: false });
    await loading;
    const latest = store.findSessionRow("i1", "backend")!;
    expect(latest.agent).toBe("claude");
    expect(latest.driver).toBe("claude");
    expect(latest.effectiveTarget).toEqual({ agent: "claude", model: "sonnet" });
  });

  it("resolves a same-name remote Agent driver from the target machine and keeps it across stale rows", async () => {
    const store = useInstancesStore();
    store.byId("i1")!.agents.push({ name: "shared", driver: "owner-adapter" });
    const row = store.findSessionRow("i1", "backend")!;
    row.agent = "shared";
    row.driver = "owner-adapter";
    row.effectiveTarget = { instanceId: "i1", agent: "shared" };
    row.executionInstanceId = "i1";
    rpc.mockResolvedValueOnce({ agents: [{ name: "shared", driver: "remote-adapter" }] });
    await store.loadExecutionAgents("i1", "i2");
    expect(rpc).toHaveBeenCalledWith("i1", "control.agents.list", { instanceId: "i2" });
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 1, effectiveTarget: { instanceId: "i2", agent: "shared" } });
    expect(row.driver).toBe("remote-adapter");

    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadSessions("i1");
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 2, effectiveTarget: { instanceId: "i2", agent: "shared" } });
    resolveList({ sessions: [{ alias: "backend", agent: "shared", driver: "owner-adapter", workspace: "repo", transportSession: "t1", running: true, archived: false, effectiveTarget: { instanceId: "i1", agent: "shared" }, executionInstanceId: "i1" }], hasMore: false });
    await loading;
    const latest = store.findSessionRow("i1", "backend")!;
    expect(latest.effectiveTarget).toEqual({ instanceId: "i2", agent: "shared" });
    expect(latest.driver).toBe("remote-adapter");
  });

  it("clears an unconfirmed remote same-name driver instead of retaining the owner adapter", async () => {
    const store = useInstancesStore();
    store.byId("i1")!.agents.push({ name: "shared", driver: "owner-adapter" });
    const row = store.findSessionRow("i1", "backend")!;
    row.agent = "shared";
    row.driver = "owner-adapter";
    row.effectiveTarget = { instanceId: "i1", agent: "shared" };
    row.executionInstanceId = "i1";
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 1, effectiveTarget: { instanceId: "i2", agent: "shared" } });
    expect(row.driver).toBeUndefined();

    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadSessions("i1");
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 2, effectiveTarget: { instanceId: "i2", agent: "shared" } });
    resolveList({ sessions: [{ alias: "backend", agent: "shared", driver: "owner-adapter", workspace: "repo", transportSession: "t1", running: true, archived: false, effectiveTarget: { instanceId: "i1", agent: "shared" }, executionInstanceId: "i1" }], hasMore: false });
    await loading;
    expect(store.findSessionRow("i1", "backend")?.driver).toBeUndefined();
  });

  it("resolves session drivers by execution machine instead of the owner same-name Agent", async () => {
    const store = useInstancesStore();
    store.byId("i1")!.agents.push({ name: "shared", driver: "codex" });
    const row = store.findSessionRow("i1", "backend")!;
    row.agent = "shared";
    row.driver = "codex";
    row.executionInstanceId = "i2";
    row.effectiveTarget = { instanceId: "i2", agent: "shared" };
    expect(store.sessionDriver("i1", row)).toBeUndefined();
    rpc.mockResolvedValueOnce({ agents: [{ name: "shared", driver: "omp" }] });
    await store.loadExecutionAgents("i1", "i2");
    expect(store.sessionDriver("i1", row)).toBe("omp");
    row.effectiveTarget = { agent: "shared" };
    expect(store.sessionDriver("i1", row)).toBe("codex");
  });

  it("normalizes a cold remote sessions.list row against the target directory", async () => {
    const store = useInstancesStore();
    store.byId("i1")!.agents.push({ name: "alpha", driver: "codex" });
    rpc.mockResolvedValueOnce({ agents: [{ name: "alpha", driver: "omp" }] });
    await store.loadExecutionAgents("i1", "i2");
    rpc.mockResolvedValueOnce({ sessions: [{
      alias: "backend", agent: "alpha", driver: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false,
      executionInstanceId: "i2", effectiveTarget: { instanceId: "i2", agent: "alpha" },
    }], hasMore: false });
    await store.loadSessions("i1");
    expect(store.findSessionRow("i1", "backend")?.driver).toBe("omp");
  });

  it("clears a polluted cold remote sessions.list driver when the target directory is unknown", async () => {
    const store = useInstancesStore();
    store.byId("i1")!.agents.push({ name: "alpha", driver: "codex" });
    rpc.mockResolvedValueOnce({ sessions: [{
      alias: "backend", agent: "alpha", driver: "codex", workspace: "repo", transportSession: "t1", running: true, archived: false,
      executionInstanceId: "i2", effectiveTarget: { instanceId: "i2", agent: "alpha" },
    }], hasMore: false });
    await store.loadSessions("i1");
    expect(store.findSessionRow("i1", "backend")?.driver).toBeUndefined();
  });

  it("allows engine r2 to settle after a newer pending r4 was registered", () => {
    const store = useInstancesStore();
    const pending4 = { ...pending3, revision: 4, target: { instanceId: "i1", agent: "codex", model: "gpt-5.4" } };
    store.writeSessionPendingSwitch("i1", "backend", pending4);
    const engine2 = { instanceId: "i2", agent: "claude", model: "sonnet", effort: "high" };
    store.applySessionSwitchSnapshot("i1", "backend", { consumedRevision: 2, effectiveTarget: engine2 });
    const row = store.findSessionRow("i1", "backend")!;
    expect(row.pendingSwitch).toEqual(pending4);
    expect(row.effectiveTarget).toEqual(engine2);
    expect(row.executionInstanceId).toBe("i2");
  });

  it("falls back to legacy model/effort RPCs on HTTP 200 unsupported-rpc", async () => {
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

  it("also falls back when ApiError rejects with unsupported-rpc", async () => {
    rpc.mockRejectedValueOnce(new ApiError("unsupported-rpc", 400));
    rpc.mockResolvedValueOnce({ ok: true, current: "sonnet" });
    const controls = useSessionControlsStore();
    controls.modelCurrent = "gpt-5";
    controls.modelAvailable = ["gpt-5", "sonnet"];
    await expect(controls.setSessionSwitch("i1", "backend", { agent: "codex", model: "sonnet" })).resolves.toBe(true);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual(["control.session.switch.set", "control.session.model.set"]);
  });

  it("does not pretend an Agent change worked on an older core", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    const controls = useSessionControlsStore();
    await expect(controls.setSessionSwitch("i1", "backend", target)).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("reports Default reset as unsupported instead of skipping the RPC and faking success", async () => {
    const controls = useSessionControlsStore();
    rpc.mockResolvedValueOnce({ current: "gpt-5", available: ["gpt-5"] });
    await controls.loadModel("i1", "backend");
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    await expect(controls.setSessionSwitch("i1", "backend", { agent: "codex", resetModel: true })).resolves.toBe(false);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual(["control.session.model.get", "control.session.switch.set"]);
  });

  it("never degrades a cross-machine target into a local model switch", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    const controls = useSessionControlsStore();
    await expect(controls.setSessionSwitch("i1", "backend", { ...target, instanceId: "i2" })).resolves.toBe(false);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("refuses a local model downgrade while the session is executing on another machine", async () => {
    const row = useInstancesStore().findSessionRow("i1", "backend")!;
    row.executionInstanceId = "i2";
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    const controls = useSessionControlsStore();
    await expect(controls.setSessionSwitch("i1", "backend", { instanceId: "i1", agent: "codex", model: "gpt-5.2" })).resolves.toBe(false);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual(["control.session.switch.set"]);
  });

  it("compares against the addressed split pane, not the globally selected model", async () => {
    const controls = useSessionControlsStore();
    rpc.mockResolvedValueOnce({ current: "other-model", available: ["other-model"] });
    await controls.loadModel("i1", "other");
    controls.modelCurrent = "gpt-5";
    rpc.mockResolvedValueOnce({ error: { code: "unsupported-rpc", message: "old core" } });
    await expect(controls.setSessionSwitch("i1", "other", { agent: "codex", model: "other-model" })).resolves.toBe(true);
    expect(rpc.mock.calls.map((call) => call[1])).toEqual(["control.session.model.get", "control.session.switch.set"]);
  });

  it("keeps pending until the server reports the matching consumed revision", async () => {
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending);
    const controls = useSessionControlsStore();
    const started = { kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "relay:a", sessionAlias: "backend" } } as WebServerEvent;
    await controls.applyLiveEvent(started);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending);
    await controls.applyLiveEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-finished", chatKey: "relay:a", sessionAlias: "backend", ok: false } } as WebServerEvent);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending);
    await controls.applyLiveEvent(started);
    await controls.applyLiveEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-finished", chatKey: "relay:a", sessionAlias: "backend", ok: true, consumedRevision: 2, pendingSwitch: undefined, effectiveTarget: target } } as WebServerEvent);
    expect(controls.sessionPendingSwitch("i1", "backend")).toBeUndefined();
    expect(controls.sessionEffectiveTarget("i1", "backend")).toMatchObject(target);
  });

  it("does not consume a newer selection when an older turn finishes", async () => {
    const controls = useSessionControlsStore();
    await controls.applyLiveEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-started", chatKey: "relay:a", sessionAlias: "backend" } } as WebServerEvent);
    useInstancesStore().writeSessionPendingSwitch("i1", "backend", pending3);
    await controls.applyLiveEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-finished", chatKey: "relay:a", sessionAlias: "backend", ok: true, consumedRevision: 2, effectiveTarget: target } } as WebServerEvent);
    expect(controls.sessionPendingSwitch("i1", "backend")).toEqual(pending3);
  });
});

describe("seamless Direct Bot topic switch store", () => {
  function seedTopic(pendingSwitch?: PendingTopicSwitchDto): void {
    useDirectBotsStore().topicsByConversation["i1:conv-1"] = [{ id: "topic-1", conversationId: "conv-1", title: "T", status: "active", createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z", ...(pendingSwitch ? { pendingSwitch } : {}) }];
  }

  it("sets and cancels a topic intent with revision CAS", async () => {
    const store = useDirectBotsStore();
    seedTopic();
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
    seedTopic(topicPending);
    rpc.mockResolvedValueOnce({ cancelled: false, pending: topicPending3 });
    await expect(store.cancelTopicSwitch("i1", "conv-1", "topic-1", 2)).resolves.toBe(false);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(topicPending3);
  });

  it("ignores an older topic Set response after revision 3", async () => {
    const store = useDirectBotsStore();
    seedTopic();
    let resolveSet!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveSet = resolve; }));
    rpc.mockResolvedValueOnce(topicPending3);
    const older = store.setTopicSwitch("i1", "conv-1", "topic-1", target);
    await expect(store.setTopicSwitch("i1", "conv-1", "topic-1", topicPending3.target)).resolves.toBe(true);
    resolveSet(topicPending);
    await expect(older).resolves.toBe(false);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(topicPending3);
  });

  it("ignores an older successful topic Cancel after a newer Set", async () => {
    const store = useDirectBotsStore();
    seedTopic(topicPending);
    let resolveCancel!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveCancel = resolve; }));
    const cancelling = store.cancelTopicSwitch("i1", "conv-1", "topic-1", 2);
    rpc.mockResolvedValueOnce(topicPending3);
    await store.setTopicSwitch("i1", "conv-1", "topic-1", topicPending3.target);
    resolveCancel({ cancelled: true });
    await expect(cancelling).resolves.toBe(false);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(topicPending3);
  });

  it("does not let an older topics list erase a newer local intent", async () => {
    const store = useDirectBotsStore();
    seedTopic();
    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadTopics("i1", "conv-1");
    rpc.mockResolvedValueOnce(topicPending3);
    await store.setTopicSwitch("i1", "conv-1", "topic-1", topicPending3.target);
    resolveList({ topics: [{ id: "topic-1", conversationId: "conv-1", title: "T", status: "active", createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z" }] });
    await loading;
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(topicPending3);
  });

  it("rejects a slower topic Set response for the revision a Cancel already retired", async () => {
    const store = useDirectBotsStore();
    seedTopic();
    let resolveSet!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveSet = resolve; }));
    const setting = store.setTopicSwitch("i1", "conv-1", "topic-1", target);
    rpc.mockResolvedValueOnce({ cancelled: true });
    await expect(store.cancelTopicSwitch("i1", "conv-1", "topic-1", 2)).resolves.toBe(true);
    resolveSet(topicPending);
    await expect(setting).resolves.toBe(false);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toBeUndefined();
  });

  it("does not resurrect a cancelled topic revision from an older list snapshot", async () => {
    const store = useDirectBotsStore();
    seedTopic(topicPending);
    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadTopics("i1", "conv-1");
    rpc.mockResolvedValueOnce({ cancelled: true });
    await expect(store.cancelTopicSwitch("i1", "conv-1", "topic-1", 2)).resolves.toBe(true);
    resolveList({ topics: [{ id: "topic-1", conversationId: "conv-1", title: "T", status: "active", createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z", pendingSwitch: topicPending }] });
    await loading;
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toBeUndefined();
  });

  it("applies a real-time boundary to the reactive Topic effective target immediately", () => {
    const store = useDirectBotsStore();
    store.topicsByConversation["i1:conv-1"] = [{
      id: "topic-1", conversationId: "conv-1", title: "T", status: "active",
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z",
      effectiveTarget: { agent: "codex", model: "old", effort: "low" },
    }];
    const message: ConversationMessageDto = {
      id: "boundary-reactive", conversationId: "conv-1", topicId: "topic-1", seq: 2, role: "system", content: "private", createdAt: "2026-12-03T00:00:20.000Z",
      agentSwitch: { switchId: "new-reactive", fromTarget: { agent: "codex" }, toTarget: { agent: "claude", model: "sonnet" }, handoffMode: "full", clearEpoch: 0, resumeUsed: false },
    };
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-message", message } } as WebServerEvent);
    expect(store.topicsByConversation["i1:conv-1"]?.[0]?.effectiveTarget).toMatchObject({ agent: "claude", model: "sonnet" });
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "codex" })).toMatchObject({ agent: "claude", model: "sonnet" });
  });

  it("keeps the complete newer Topic row when an older list response lands", async () => {
    const store = useDirectBotsStore();
    seedTopic();
    let resolveList!: (value: unknown) => void;
    rpc.mockReturnValueOnce(new Promise((resolve) => { resolveList = resolve; }));
    const loading = store.loadTopics("i1", "conv-1");
    const latest = {
      id: "topic-1", conversationId: "conv-1", title: "Latest title", status: "archived" as const,
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:20.000Z",
      contextGeneration: 3, effectiveTarget: { agent: "claude", model: "sonnet" }, executionInstanceId: "i2",
    };
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-topic-changed", topic: latest } } as WebServerEvent);
    resolveList({ topics: [{ id: "topic-1", conversationId: "conv-1", title: "Old title", status: "active", createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:01.000Z", contextGeneration: 1, effectiveTarget: { agent: "codex", model: "old" } }] });
    await loading;
    expect(store.topicsByConversation["i1:conv-1"]?.[0]).toMatchObject(latest);
  });

  it("uses latestSwitchSeq and contextGeneration to reject replayed Topic boundaries", async () => {
    const store = useDirectBotsStore();
    const targetB = { instanceId: "i2", agent: "claude", model: "sonnet", effort: "high" };
    rpc.mockResolvedValueOnce({ topics: [{
      id: "topic-1", conversationId: "conv-1", title: "T", status: "active",
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:20.000Z",
      contextGeneration: 2, latestSwitchSeq: 5,
      effectiveTarget: targetB, executionInstanceId: "i2",
    }] });
    await store.loadTopics("i1", "conv-1");
    const boundary = (id: string, seq: number, generation: number, createdAt: string, to: SwitchTargetDto): ConversationMessageDto => ({
      id, conversationId: "conv-1", topicId: "topic-1", seq, role: "system", content: "private", createdAt,
      agentSwitch: { switchId: id, fromTarget: { agent: "claude" }, toTarget: to, handoffMode: "full", clearEpoch: generation, resumeUsed: false },
    });
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: {
      type: "conversation-message",
      message: boundary("old-same-generation", 3, 2, "2026-12-03T00:00:30.000Z", { agent: "codex", model: "gpt-5" }),
    } } as WebServerEvent);
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "codex" })).toMatchObject(targetB);
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: {
      type: "conversation-message",
      message: boundary("old-generation", 99, 1, "2026-12-03T00:00:40.000Z", { agent: "codex", model: "gpt-5" }),
    } } as WebServerEvent);
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "codex" })).toMatchObject(targetB);
    expect(store.topicsByConversation["i1:conv-1"]?.[0]?.effectiveTarget).toEqual(targetB);
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: {
      type: "conversation-message",
      message: boundary("new-boundary", 6, 2, "2026-12-03T00:00:50.000Z", { agent: "codex", model: "gpt-5" }),
    } } as WebServerEvent);
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "claude" })).toMatchObject({ agent: "codex", model: "gpt-5" });
  });

  it("keeps a same-seq rejected boundary in the timeline without regressing the Topic target", async () => {
    const store = useDirectBotsStore();
    store.instanceId = "i1";
    store.activeConversationId = "conv-1";
    store.activeTopicId = "topic-1";
    const targetB = { instanceId: "i2", agent: "claude", model: "sonnet", effort: "high" };
    const latestPending = { ...topicPending3, topicId: "topic-1", revision: 4 };
    rpc.mockResolvedValueOnce({ topics: [{
      id: "topic-1", conversationId: "conv-1", title: "T", status: "active",
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:20.000Z",
      contextGeneration: 2, latestSwitchSeq: 5, pendingSwitch: latestPending,
      effectiveTarget: targetB, executionInstanceId: "i2",
    }] });
    await store.loadTopics("i1", "conv-1");
    const message: ConversationMessageDto = {
      id: "duplicate-boundary", conversationId: "conv-1", topicId: "topic-1", seq: 5, role: "system", content: "private", createdAt: "2026-12-03T00:00:30.000Z",
      agentSwitch: { switchId: "duplicate", fromTarget: { agent: "codex" }, toTarget: { agent: "codex", model: "gpt-5" }, handoffMode: "full", clearEpoch: 2, resumeUsed: false },
    };
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-message", message } } as WebServerEvent);
    expect(store.messages.map((row) => row.id)).toEqual(["duplicate-boundary"]);
    expect(store.newestSeq).toBe(5);
    expect(store.contiguousNewestSeq).toBe(5);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toEqual(latestPending);
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "codex" })).toMatchObject(targetB);
    expect(store.topicsByConversation["i1:conv-1"]?.[0]?.effectiveTarget).toEqual(targetB);
  });

  it("rejects a gen-1 list snapshot after a live gen-2 boundary advanced the watermark before the Topic row", async () => {
    const storeTopic = useDirectBotsStore();
    const current = {
      id: "topic-1", conversationId: "conv-1", title: "Current", status: "active" as const,
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:20.000Z",
      contextGeneration: 1, effectiveTarget: { agent: "codex", model: "old" },
    };
    storeTopic.topicsByConversation["i1:conv-1"] = [current];
    const boundary: ConversationMessageDto = {
      id: "gen-2-boundary", conversationId: "conv-1", topicId: "topic-1", seq: 6, role: "system", content: "private", createdAt: "2026-12-03T00:00:30.000Z",
      agentSwitch: { switchId: "gen-2", fromTarget: { agent: "codex" }, toTarget: { agent: "claude", model: "sonnet" }, handoffMode: "full", clearEpoch: 2, resumeUsed: false },
    };
    storeTopic.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-message", message: boundary } } as WebServerEvent);
    const expected = { ...storeTopic.topicsByConversation["i1:conv-1"]![0]! };
    expect(expected.contextGeneration).toBe(1);
    rpc.mockResolvedValueOnce({ topics: [{
      id: "topic-1", conversationId: "conv-1", title: "Old", status: "archived",
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:40.000Z",
      contextGeneration: 1, pendingSwitch: topicPending,
      effectiveTarget: { agent: "codex", model: "gpt-5" },
    }] });
    const loaded = await storeTopic.loadTopics("i1", "conv-1");
    expect(loaded[0]).toEqual(expected);
  });

  it("rejects low-generation list and upsert rows without changing status, generation, target or pending", async () => {
    const store = useDirectBotsStore();
    const latestPending = { ...topicPending3, topicId: "topic-1", revision: 4 };
    const latest = {
      id: "topic-1", conversationId: "conv-1", title: "Latest", status: "archived" as const,
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:20.000Z",
      contextGeneration: 3, latestSwitchSeq: 5, pendingSwitch: latestPending,
      effectiveTarget: { instanceId: "i2", agent: "claude", model: "sonnet" }, executionInstanceId: "i2",
    };
    store.topicsByConversation["i1:conv-1"] = [latest];
    const lowGeneration = {
      id: "topic-1", conversationId: "conv-1", title: "Old", status: "active" as const,
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:30.000Z",
      contextGeneration: 2, latestSwitchSeq: 99, pendingSwitch: topicPending,
      effectiveTarget: { agent: "codex", model: "gpt-5" },
    };
    rpc.mockResolvedValueOnce({ topics: [lowGeneration] });
    const loaded = await store.loadTopics("i1", "conv-1");
    expect(loaded[0]).toEqual(latest);
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-topic-changed", topic: lowGeneration } } as WebServerEvent);
    expect(store.topicsByConversation["i1:conv-1"]?.[0]).toEqual(latest);
  });

  it("does not let an old A boundary replay overwrite a newer loaded B Topic snapshot", async () => {
    const store = useDirectBotsStore();
    const targetB = { instanceId: "i2", agent: "claude", model: "sonnet", effort: "high" };
    rpc.mockResolvedValueOnce({ topics: [{
      id: "topic-1", conversationId: "conv-1", title: "T", status: "active",
      createdAt: "2026-12-03T00:00:00.000Z", updatedAt: "2026-12-03T00:00:20.000Z",
      effectiveTarget: targetB, executionInstanceId: "i2",
    }] });
    await store.loadTopics("i1", "conv-1");
    const oldBoundary: ConversationMessageDto = {
      id: "old-a", conversationId: "conv-1", topicId: "topic-1", seq: 1, role: "system", content: "old", createdAt: "2026-12-03T00:00:10.000Z",
      agentSwitch: { switchId: "old-a", fromTarget: { agent: "codex" }, toTarget: { agent: "codex", model: "gpt-5" }, handoffMode: "full", clearEpoch: 0, resumeUsed: false },
    };
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-message", message: oldBoundary } } as WebServerEvent);
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "codex" })).toMatchObject(targetB);
    expect(store.topicsByConversation["i1:conv-1"]?.[0]?.effectiveTarget).toEqual(targetB);
  });

  it("updates topic switch state for a non-selected instance so split columns converge", () => {
    const store = useDirectBotsStore();
    store.instanceId = "i1";
    store.applyEvent({ kind: "control-event", instanceId: "i2", event: { type: "conversation-topic-changed", topic: { id: "topic-2", conversationId: "conv-2", title: "Other", status: "active", createdAt: "now", updatedAt: "now", pendingSwitch: { ...topicPending3, topicId: "topic-2" } } } } as WebServerEvent);
    expect(store.topicPendingSwitch("i2", "conv-2", "topic-2")?.revision).toBe(3);
  });

  it("an old replayed agent_switch message cannot erase a newer live intent", () => {
    const store = useDirectBotsStore();
    seedTopic({ ...topicPending3, requestedAt: "2026-12-03T00:00:10.000Z" });
    const message: ConversationMessageDto = {
      id: "old-boundary", conversationId: "conv-1", topicId: "topic-1", seq: 1, role: "system", content: "private handoff", createdAt: "2026-12-03T00:00:00.000Z",
      agentSwitch: { switchId: "old", fromTarget: { agent: "codex" }, toTarget: topicPending3.target, handoffMode: "full", clearEpoch: 0, resumeUsed: false },
    };
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-message", message } } as WebServerEvent);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")?.revision).toBe(3);
  });

  it("a matching boundary consumes the intent and becomes the effective Direct target", () => {
    const store = useDirectBotsStore();
    seedTopic(topicPending3);
    const message: ConversationMessageDto = {
      id: "boundary", conversationId: "conv-1", topicId: "topic-1", seq: 2, role: "system", content: "private handoff", createdAt: "2026-12-03T00:00:20.000Z",
      agentSwitch: { switchId: "new", fromTarget: { agent: "codex" }, toTarget: topicPending3.target, handoffMode: "full", clearEpoch: 0, resumeUsed: false },
    };
    store.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "conversation-message", message } } as WebServerEvent);
    expect(store.topicPendingSwitch("i1", "conv-1", "topic-1")).toBeUndefined();
    expect(store.topicEffectiveTarget("i1", "conv-1", "topic-1", { instanceId: "i1", agent: "codex", model: "old" })).toMatchObject(topicPending3.target);
  });
});
