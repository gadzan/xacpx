import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient, makeThread, makeRuntimeStatus } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const mounted: VueWrapper[] = [];

function makeControl(handlers: Record<string, (input: unknown) => unknown> = {}, propOverrides: Record<string, unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "fast", name: "Fast" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    ...handlers,
  });
  const wrapper = mount(ThreadSwitchControl, {
    attachTo: document.body,
    props: {
      store: createThreadEngine(fake.client),
      scope,
      thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
      agent: "codex",
      executionInstanceId: "i1",
      model: "fast",
      effort: "low",
      locale: "en",
      ...propOverrides,
    },
  });
  mounted.push(wrapper);
  return { wrapper, fake };
}

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
}

async function openPanel(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
  await settle();
}

async function chooseAgent(wrapper: VueWrapper, name: string): Promise<void> {
  await wrapper.get('[data-test="thread-switch-agent"]').trigger("focus");
  await settle();
  await wrapper.get(`[data-test="agent-option-${name}"]`).trigger("mousedown");
  await settle();
}

function findByTest(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-test="${id}"]`);
}

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.replaceChildren();
  window.innerWidth = 1280;
});

describe("seamless switch status and parked engines", () => {
  it("requests status on open and renders parked chips; clicking one selects that engine", async () => {
    const { wrapper, fake } = makeControl({
      "plugin.seamless_switch.status": () => ({
        threadId: "t1",
        activeEngine: null,
        parkedSessions: [
          { threadId: "t1", memberId: "m1", agentKey: "claude", agent: "claude", driver: "claude", model: "claude-fast", executionInstanceId: "i1", clearEpoch: 0, logicalSessionId: "s1", watermarkSeq: 42, estimatedContextTokens: 1200, nativeResumeSupported: true, parkedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
        ],
        recentHandoffs: [{ id: "h1", threadId: "t1", memberId: "m1", toAgent: "claude", mode: "native", reason: "switch", fromSeq: 1, toSeq: 42, includedMessages: 41, charCount: 100, utf8Bytes: 100, estimatedTokens: 100, status: "delivered", createdAt: "2026-01-01T00:00:00Z" }],
        policy: {},
      }),
      "plugin.seamless_switch.preview": () => ({ threadId: "t1", fromAgent: "codex", toAgent: "claude", mode: "native", reason: "native resume", deltaMessages: 0, totalMessages: 42, estimatedTokens: 0, estimatedUtf8Bytes: 0, parkedSession: null, budgetCapped: false }),
    });

    await openPanel(wrapper);
    const statusCalls = fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.status");
    expect(statusCalls).toHaveLength(1);
    expect(statusCalls[0]?.input).toEqual({ threadId: "t1" });
    expect(findByTest("thread-switch-parked-claude")?.textContent).toContain("claude");
    expect(findByTest("thread-switch-parked-claude")?.textContent).toContain("claude-fast");
    expect(findByTest("thread-switch-parked-claude")?.textContent).toContain("42");
    expect(wrapper.get('[data-test="thread-switch-trigger"]').attributes("title")).toContain("Last handoff: Native");

    findByTest("thread-switch-parked-claude")?.click();
    await settle();
    const previewCalls = fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.preview");
    expect(previewCalls.at(-1)?.input).toEqual({ threadId: "t1", targetAgent: "claude", targetModel: "claude-fast" });
    expect(wrapper.get('[data-test="thread-switch-apply"]').attributes("disabled")).toBeUndefined();
  });

  it("renders native, delta, full and budget-capped previews above Apply", async () => {
    const scenarios = [
      { mode: "native", deltaMessages: 0, totalMessages: 42, estimatedTokens: 0, budgetCapped: false, expect: "Native resume" },
      { mode: "delta", deltaMessages: 3, totalMessages: 42, estimatedTokens: 2400, budgetCapped: false, expect: "Delta handoff · 3 new messages (~2.4k tokens)" },
      { mode: "full", deltaMessages: 42, totalMessages: 42, estimatedTokens: 12000, budgetCapped: true, expect: "Full handoff · 42 messages (~12k tokens)" },
    ] as const;

  for (const scenario of scenarios) {
      const { wrapper, fake } = makeControl({
        "plugin.seamless_switch.status": () => { throw new Error("not installed on this machine"); },
        "plugin.seamless_switch.preview": () => ({
          threadId: "t1", fromAgent: "codex", toAgent: "claude", mode: scenario.mode, reason: scenario.mode,
          deltaMessages: scenario.deltaMessages, totalMessages: scenario.totalMessages,
          estimatedTokens: scenario.estimatedTokens, estimatedUtf8Bytes: 100, parkedSession: null, budgetCapped: scenario.budgetCapped,
        }),
      });
      await openPanel(wrapper);
      await chooseAgent(wrapper, "claude");
      await settle();
      const text = findByTest("thread-switch-preview")?.textContent ?? "";
      expect(text).toContain(scenario.expect);
      if (scenario.budgetCapped) expect(text).toContain("Trimmed to budget");
      expect(fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.preview").at(-1)?.input).toEqual({ threadId: "t1", targetAgent: "claude" });
      wrapper.unmount();
      mounted.pop();
      document.body.replaceChildren();
    }
  });

  it("does not let a stale preview overwrite the latest target", async () => {
    const first = deferred<unknown>();
    let previewCount = 0;
    const { wrapper } = makeControl({
      "plugin.seamless_switch.status": () => ({ threadId: "t1", activeEngine: null, parkedSessions: [], recentHandoffs: [], policy: {} }),
      "plugin.seamless_switch.preview": () => {
        previewCount += 1;
        if (previewCount === 1) return first.promise;
        return { threadId: "t1", fromAgent: "codex", toAgent: "claude", mode: "delta", reason: "delta", deltaMessages: 2, totalMessages: 10, estimatedTokens: 1000, estimatedUtf8Bytes: 10, parkedSession: null, budgetCapped: false };
      },
    });

    await openPanel(wrapper);
    await chooseAgent(wrapper, "claude");
    await settle();
    // Second selection (model) issues the fresh preview; the first stays pending.
    await wrapper.get('[data-test="thread-switch-model"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="model-option"][data-model-id="fast"]').trigger("click");
    await settle();
    expect(findByTest("thread-switch-preview")?.textContent ?? "").toContain("Delta handoff");

    first.resolve({ threadId: "t1", fromAgent: "codex", toAgent: "claude", mode: "full", reason: "full", deltaMessages: 9, totalMessages: 9, estimatedTokens: 9000, estimatedUtf8Bytes: 10, parkedSession: null, budgetCapped: false });
    await settle();
    expect(findByTest("thread-switch-preview")?.textContent ?? "").toContain("Delta handoff");
    expect(findByTest("thread-switch-preview")?.textContent ?? "").not.toContain("Full handoff");
  });

  it("degrades silently when the seamless plugin is unavailable", async () => {
    const { wrapper, fake } = makeControl({
      "plugin.seamless_switch.status": () => { throw new Error("unknown rpc"); },
      "plugin.seamless_switch.preview": () => { throw new Error("unknown rpc"); },
    });

    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await flushPromises();
    await nextTick();
    expect(findByTest("thread-switch-parked")).toBeNull();
    expect(findByTest("thread-switch-preview")).toBeNull();
    expect(findByTest("thread-switch-panel")).not.toBeNull();
    expect(wrapper.get('[data-test="thread-switch-trigger"]').attributes("title")).not.toContain("Last handoff");
    expect(fake.calls.some((entry) => entry.name === "plugin.seamless_switch.status")).toBe(true);
  });

  it("clears the previous effort when a parked engine is chosen", async () => {
    const { wrapper } = makeControl({
      "plugin.seamless_switch.status": () => ({
        threadId: "t1",
        parkedSessions: [
          { threadId: "t1", memberId: "m1", agentKey: "claude", agent: "claude", driver: "claude", model: "claude-fast", executionInstanceId: "i1", clearEpoch: 0, logicalSessionId: "s1", watermarkSeq: 42, estimatedContextTokens: 1200, nativeResumeSupported: true, parkedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
        ],
        recentHandoffs: [],
        policy: {},
      }),
      "plugin.seamless_switch.preview": () => ({ threadId: "t1", fromAgent: "codex", toAgent: "claude", mode: "native", reason: "native", deltaMessages: 0, totalMessages: 42, estimatedTokens: 0, estimatedUtf8Bytes: 0, parkedSession: null, budgetCapped: false }),
    });

    await openPanel(wrapper);
    await wrapper.get('[data-test="thread-switch-effort"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="effort-option"][data-value="high"]').trigger("mousedown");
    await settle();

    findByTest("thread-switch-parked-claude")?.click();
    await settle();
    await wrapper.get('[data-test="thread-switch-apply"]').trigger("click");
    await settle();

    const payload = wrapper.emitted("apply")?.[0]?.[0] as Record<string, unknown> | undefined;
    expect(payload).toEqual({ agent: "claude", model: "claude-fast", executionInstanceId: "i1" });
    expect(payload).not.toHaveProperty("effort");
  });

  it("passes memberId through to status and preview", async () => {
    const { wrapper, fake } = makeControl({
      "plugin.seamless_switch.status": () => ({ threadId: "t1", parkedSessions: [], recentHandoffs: [], policy: {} }),
      "plugin.seamless_switch.preview": () => ({ threadId: "t1", fromAgent: "codex", toAgent: "claude", mode: "delta", reason: "delta", deltaMessages: 1, totalMessages: 5, estimatedTokens: 350, estimatedUtf8Bytes: 10, parkedSession: null, budgetCapped: false }),
    }, { memberId: "m9" });

    await openPanel(wrapper);
    expect(fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.status").at(-1)?.input).toEqual({ threadId: "t1", memberId: "m9" });

    await chooseAgent(wrapper, "claude");
    await settle();
    expect(fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.preview").at(-1)?.input).toEqual({ threadId: "t1", targetAgent: "claude", memberId: "m9" });
    expect(findByTest("thread-switch-preview")?.textContent ?? "").toContain("~350 tokens");
    expect(findByTest("thread-switch-preview")?.textContent ?? "").not.toContain("0k tokens");
  });

  it("skips seamless RPC entirely for a group thread without memberId", async () => {
    const { wrapper, fake } = makeControl({
      "plugin.seamless_switch.status": () => ({ threadId: "t1", parkedSessions: [{ threadId: "t1", memberId: "m1", agent: "claude", model: "claude-fast", watermarkSeq: 1 }], recentHandoffs: [], policy: {} }),
      "plugin.seamless_switch.preview": () => ({ threadId: "t1", mode: "native", deltaMessages: 0, totalMessages: 1, estimatedTokens: 0, estimatedUtf8Bytes: 0, parkedSession: null, budgetCapped: false }),
    }, { thread: makeThread({ id: "t1", kind: "group", workspaceId: "w1", executionDriver: "codex" }) });

    await openPanel(wrapper);
    await chooseAgent(wrapper, "claude");
    await settle();
    expect(fake.calls.filter((entry) => entry.name.startsWith("plugin.seamless_switch"))).toEqual([]);
    expect(findByTest("thread-switch-parked")).toBeNull();
    expect(findByTest("thread-switch-preview")).toBeNull();
  });

  it("keeps a parked chip for the same agent with a different model", async () => {
    const parked = (model: string, seq: number) => ({ threadId: "t1", memberId: "m1", agentKey: "codex", agent: "codex", driver: "codex", model, executionInstanceId: "i1", clearEpoch: 0, logicalSessionId: "s1", watermarkSeq: seq, estimatedContextTokens: 100, nativeResumeSupported: true, parkedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });
    const { wrapper } = makeControl({
      "plugin.seamless_switch.status": () => ({ threadId: "t1", parkedSessions: [parked("fast", 9), parked("slow", 5)], recentHandoffs: [], policy: {} }),
      "plugin.seamless_switch.preview": () => ({ threadId: "t1", mode: "delta", deltaMessages: 1, totalMessages: 5, estimatedTokens: 500, estimatedUtf8Bytes: 10, parkedSession: null, budgetCapped: false }),
    });

    await openPanel(wrapper);
    const chips = document.querySelectorAll('[data-test="thread-switch-parked-codex"]');
    expect(chips).toHaveLength(1);
    expect(chips[0]?.textContent).toContain("slow");
  });

  it("skips seamless RPC for a topic thread without memberId, and passes it through when present", async () => {
    const status = () => ({ threadId: "t1", parkedSessions: [{ threadId: "t1", memberId: "m1", agent: "claude", model: "claude-fast", watermarkSeq: 1 }], recentHandoffs: [], policy: {} });
    const preview = () => ({ threadId: "t1", mode: "delta", deltaMessages: 1, totalMessages: 5, estimatedTokens: 1_200_000, estimatedUtf8Bytes: 10, parkedSession: null, budgetCapped: false });

    const silent = makeControl({
      "plugin.seamless_switch.status": status,
      "plugin.seamless_switch.preview": preview,
    }, { thread: makeThread({ id: "t1", kind: "topic", workspaceId: "w1", executionDriver: "codex" }) });
    await openPanel(silent.wrapper);
    await chooseAgent(silent.wrapper, "claude");
    await settle();
    expect(silent.fake.calls.filter((entry) => entry.name.startsWith("plugin.seamless_switch"))).toEqual([]);
    expect(findByTest("thread-switch-parked")).toBeNull();
    silent.wrapper.unmount();
    mounted.pop();
    document.body.replaceChildren();

    const scoped = makeControl({
      "plugin.seamless_switch.status": status,
      "plugin.seamless_switch.preview": preview,
    }, { thread: makeThread({ id: "t1", kind: "topic", workspaceId: "w1", executionDriver: "codex" }), memberId: "m-topic" });
    await openPanel(scoped.wrapper);
    expect(scoped.fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.status").at(-1)?.input).toEqual({ threadId: "t1", memberId: "m-topic" });
    await chooseAgent(scoped.wrapper, "claude");
    await settle();
    expect(scoped.fake.calls.filter((entry) => entry.name === "plugin.seamless_switch.preview").at(-1)?.input).toEqual({ threadId: "t1", targetAgent: "claude", memberId: "m-topic" });
    expect(findByTest("thread-switch-preview")?.textContent ?? "").toContain("~1.2M tokens");
  });

  it("refreshes the target machine agents before locking a cross-machine parked selection", async () => {
    const { wrapper, fake } = makeControl({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true }), makeRuntimeStatus("i2", { online: true })] }),
      "remote.agents.list": (input) => {
        const machine = (input as { executionInstanceId?: string }).executionInstanceId;
        return machine === "i2"
          ? { agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }
          : { agents: [{ name: "codex", driver: "codex" }] };
      },
      "plugin.seamless_switch.status": () => ({
        threadId: "t1",
        parkedSessions: [
          { threadId: "t1", memberId: "m1", agentKey: "claude", agent: "claude", driver: "claude", model: "claude-fast", executionInstanceId: "i2", clearEpoch: 0, logicalSessionId: "s1", watermarkSeq: 7, estimatedContextTokens: 100, nativeResumeSupported: true, parkedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
        ],
        recentHandoffs: [],
        policy: {},
      }),
      "plugin.seamless_switch.preview": () => ({ threadId: "t1", mode: "native", reason: "native", deltaMessages: 0, totalMessages: 7, estimatedTokens: 0, estimatedUtf8Bytes: 0, parkedSession: null, budgetCapped: false }),
    });

    await openPanel(wrapper);
    const before = fake.calls.filter((entry) => entry.name === "remote.agents.list");
    expect(before.every((entry) => (entry.input as { executionInstanceId?: string }).executionInstanceId !== "i2")).toBe(true);

    findByTest("thread-switch-parked-claude")?.click();
    await settle();

    const agentCalls = fake.calls.filter((entry) => entry.name === "remote.agents.list");
    expect(agentCalls.some((entry) => (entry.input as { executionInstanceId?: string }).executionInstanceId === "i2")).toBe(true);
    // Selection was not clobbered to the first agent of the refreshed list.
    await wrapper.get('[data-test="thread-switch-apply"]').trigger("click");
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "claude", model: "claude-fast", executionInstanceId: "i2" });
  });
});
