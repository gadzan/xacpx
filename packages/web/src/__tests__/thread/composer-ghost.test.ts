import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComposerGhostController,
  ComposerGhostRegistry,
  GHOST_COMPLETION_SETTLE_MS,
  GHOST_RETRY_DELAYS_MS,
  type GhostSuggestionContext,
} from "../../lib/composer-ghost";
import { promptPredictionActivations } from "../../workbench/prompt-prediction-activation";
import { promptPredictionProbeErrorKey } from "../../thread/prompt-prediction-copy";

function ctx(overrides: Partial<GhostSuggestionContext> = {}): GhostSuggestionContext {
  return {
    instanceId: "i1", threadId: "t1", kind: "session", agent: "codex",
    workspaceId: "w1", executionInstanceId: "i1", revision: 7, clearEpoch: 0,
    resurfaceSeq: 0, ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("ComposerGhostRegistry (F1.1)", () => {
  it("elects by priority, ties keep the earlier registration, when-throws hide only their entry", () => {
    const registry = new ComposerGhostRegistry();
    registry.register("plugin-a", { id: "g", priority: 1, suggest: async () => "a" });
    registry.register("plugin-b", { id: "g", priority: 5, suggest: async () => "b" });
    registry.register("plugin-c", { id: "g", priority: 5, suggest: async () => "c" });
    expect(registry.winner(ctx())?.pluginId).toBe("plugin-b");
    registry.register("plugin-d", { id: "h", when: () => { throw new Error("boom"); }, suggest: async () => "d" });
    expect(registry.winner(ctx())?.pluginId).toBe("plugin-b");
    expect(registry.revision.value).toBeGreaterThanOrEqual(4);
  });

  it("same owner + same id replaces; unregister is idempotent", () => {
    const registry = new ComposerGhostRegistry();
    const first = registry.register("plugin-a", { id: "g", suggest: async () => "old" });
    registry.register("plugin-a", { id: "g", suggest: async () => "new" });
    first();
    first();
    // `first` was replaced by the second registration, so its unregister is a no-op for it.
    expect(registry.providers(ctx())).toHaveLength(1);
    expect(registry.winner(ctx())?.pluginId).toBe("plugin-a");
    const off = registry.register("plugin-b", { id: "x", suggest: async () => "x" });
    const rev = registry.revision.value;
    off();
    off();
    expect(registry.revision.value).toBe(rev + 1);
    expect(registry.providers(ctx()).some((e) => e.id === "x")).toBe(false);
  });
});

describe("ComposerGhostController (F1.2/F2.1/F2.6/F2.9)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("settles exactly 500ms after completion, not a tick earlier", async () => {
    const registry = new ComposerGhostRegistry();
    const suggest = vi.fn(async () => "next message");
    registry.register("plugin-prompt-prediction", { id: "prompt-prediction", suggest });
    const controller = new ComposerGhostController(registry, () => ctx());
    controller.scheduleSettledFetch();
    await vi.advanceTimersByTimeAsync(GHOST_COMPLETION_SETTLE_MS - 1);
    expect(suggest).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(suggest).toHaveBeenCalledTimes(1);
    expect((suggest.mock.calls[0] as unknown as [{ cacheOnly?: boolean }])[0]!.cacheOnly).toBe(false);
    expect(controller.candidate.value).toBe("next message");
    controller.dispose();
  });

  it("drops a late response after the registry revision moved (hot-disable)", async () => {
    const registry = new ComposerGhostRegistry();
    const pending = deferred<string>();
    const off = registry.register("plugin-prompt-prediction", { id: "prompt-prediction", suggest: () => pending.promise });
    const controller = new ComposerGhostController(registry, () => ctx());
    const fetchPromise = controller.fetch({ cacheOnly: false });
    off(); // plugins.set(false) -> fiber dispose -> unregister
    pending.resolve("too late");
    await fetchPromise;
    expect(controller.candidate.value).toBeNull();
    controller.dispose();
  });

  it("a consumed or dismissed revision never resurrects", async () => {
    const registry = new ComposerGhostRegistry();
    const suggest = vi.fn(async () => "hello next");
    registry.register("plugin-prompt-prediction", { id: "prompt-prediction", suggest });
    const controller = new ComposerGhostController(registry, () => ctx());
    await controller.fetch({ cacheOnly: true });
    expect(controller.consume()).toBe("hello next");
    await controller.fetch({ cacheOnly: true });
    await controller.fetch({ cacheOnly: false });
    expect(suggest).toHaveBeenCalledTimes(1);
    expect(controller.candidate.value).toBeNull();
    controller.dispose();
  });

  it("retryable misses retry with cacheOnly on the bounded backoff, then stop", async () => {
    const registry = new ComposerGhostRegistry();
    const suggest = vi.fn(async () => ({ prediction: null, retryable: true }));
    registry.register("plugin-prompt-prediction", { id: "prompt-prediction", suggest });
    const controller = new ComposerGhostController(registry, () => ctx());
    await controller.fetch({ cacheOnly: true });
    expect(suggest).toHaveBeenCalledTimes(1);
    for (const delay of GHOST_RETRY_DELAYS_MS) {
      await vi.advanceTimersByTimeAsync(delay);
    }
    // 1 initial + 3 bounded retries, all retries cacheOnly.
    expect(suggest).toHaveBeenCalledTimes(1 + GHOST_RETRY_DELAYS_MS.length);
    expect((suggest.mock.calls.slice(1) as unknown as Array<[{ cacheOnly?: boolean }]>).every(([c]) => c!.cacheOnly === true)).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(suggest).toHaveBeenCalledTimes(1 + GHOST_RETRY_DELAYS_MS.length);
    controller.dispose();
  });

  it("dismiss spends the revision and notifies the provider once", async () => {
    const registry = new ComposerGhostRegistry();
    const onDismiss = vi.fn();
    registry.register("plugin-prompt-prediction", { id: "prompt-prediction", suggest: async () => "soon", onDismiss });
    const controller = new ComposerGhostController(registry, () => ctx());
    await controller.fetch({ cacheOnly: true });
    controller.dismiss();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(controller.candidate.value).toBeNull();
    expect(controller.isSpentForCurrent()).toBe(true);
    controller.dispose();
  });
});

describe("terminal queue guard (B-1)", () => {
  it("a stale running queue item never resurrects a terminal turn", async () => {
    const { createThreadEngine } = await import("../../thread/store");
    const { fakeClient, makeThread } = await import("./helpers");
    const staleItem = {
      id: "wi-1", threadId: "t1", turnId: "turn-1", kind: "member-turn",
      state: "running", dependsOn: [], attempt: 0, revision: 1,
    };
    const fake = fakeClient({
      "turns.queue.list": () => ({ items: [staleItem] }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", kind: "session" });
    pane.turns = [{ id: "turn-1", threadId: "t1", state: "terminal", source: "prompt", requestId: "r1", routingGeneration: 0, createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" } as never];
    expect(store.activeTurn(scope)).toBeUndefined();
    await store.loadQueue(scope);
    expect(store.activeTurn(scope)).toBeUndefined();
  });
});

describe("ghost registration host isolation (R3 CI)", () => {
  it("activating the prediction provider does not bump the host revision", async () => {
    const { PluginUIHost } = await import("../../thread/plugin-ui");
    const { fakeClient } = await import("./helpers");
    const { createThreadEngine } = await import("../../thread/store");
    const store = createThreadEngine(fakeClient({}).client);
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" }),
    });
    const { promptPredictionActivations } = await import("../../workbench/prompt-prediction-activation");
    const beforeSync = host.revision.value;
    await host.syncBuiltInPlugins(promptPredictionActivations());
    // syncBuiltInPlugins bumps exactly once per activation; the ghost
    // registration inside activate() must not add a second bump.
    expect(host.revision.value).toBe(beforeSync + 1);
    // syncBuiltInPlugins bumps once per activation by design; record it, then
    // prove the ghost registration itself added nothing on top.
    const afterSync = host.revision.value;
    expect(host.composerGhostRegistry.winner({ revision: 1, clearEpoch: 0, resurfaceSeq: 0, threadId: "t1", agent: "codex" })?.id).toBe("prompt-prediction");
    host.deactivate("prompt-prediction-ui");
    // Settings cards key their remount off host.revision; a ghost deregister
    // must not move it (R3 root cause: machine cards re-read the old machine).
    // deactivate() itself bumps once (pre-existing sync semantics); the
    // ghost deregister must not add a SECOND bump on top of it.
    expect(host.revision.value).toBe(afterSync + 1); // deactivate's own single bump only
    expect(host.composerGhostRegistry.winner({ revision: 1, clearEpoch: 0, resurfaceSeq: 0, threadId: "t1", agent: "codex" })).toBeNull();
  });
});

describe("prompt-prediction activation mapping (PRED-001 \u00a74.4 / PRED-006)", () => {
  it("registers a data-only provider that maps the fenced RPC and surfaces retryable", async () => {
    const rpc = vi.fn(async () => ({ prediction: null, revision: 7, retryable: true }));
    const registrations: Array<{ suggest: (c: GhostSuggestionContext) => Promise<unknown> }> = [];
    const ui = {
      rpc,
      registerComposerGhostSuggestion: (reg: { suggest: (c: GhostSuggestionContext) => Promise<unknown> }) => { registrations.push(reg); return () => {}; },
    };
    const [activation] = promptPredictionActivations();
    activation!.activate(ui as never);
    expect(registrations).toHaveLength(1);
    const result = await registrations[0]!.suggest(ctx({ cacheOnly: true }));
    expect(result).toEqual({ prediction: null, retryable: true });
    expect(rpc).toHaveBeenCalledWith("plugin.prompt_prediction.get", expect.objectContaining({
      threadId: "t1", revision: 7, clearEpoch: 0, agent: "codex", cacheOnly: true,
    }));
  });

  it("probe error keys stay on the backend four-state outcomes (no invented quota state)", () => {
    expect(promptPredictionProbeErrorKey("auth_failed")).toBe("probeAuthFailed");
    expect(promptPredictionProbeErrorKey("model_unavailable")).toBe("probeModelUnavailable");
    expect(promptPredictionProbeErrorKey("network_error")).toBe("probeNetworkError");
    expect(promptPredictionProbeErrorKey("quota_exhausted")).toBe("probeNetworkError");
  });
});
