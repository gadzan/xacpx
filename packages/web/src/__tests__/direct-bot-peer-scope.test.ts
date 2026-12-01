import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { MSG, RELAY_CAPABILITIES, type ConversationRunDetailDto } from "@ganglion/xacpx-relay-protocol";
import { i18n } from "../i18n";
import DirectBotPane from "../components/DirectBotPane.vue";
import { api } from "../api/client";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useInstancesStore } from "../stores/instances";

const TimelineStub = defineComponent({
  emits: ["openDetail"],
  template: '<button data-test="open-scoped-trace" @click="$emit(\'openDetail\', { runId: \'scoped-run\', memberTurnId: \'scoped-turn\' })">open</button>',
});
const TraceStub = defineComponent({
  props: ["run", "parts", "topicTitle"],
  template: '<div data-test="trace-stub" :data-run-id="run.id" :data-topic="topicTitle" :data-has-parts="!!parts" />',
});

function seed(): ReturnType<typeof useDirectBotsStore> {
  useInstancesStore().instances = [{
    id: "i-scope", name: "Scoped", online: true, lastSeenAt: null,
    sessions: [], agents: [{ name: "codex", driver: "codex" }], workspaces: [],
    capabilities: [RELAY_CAPABILITIES.conversationTimelineV1],
  } as never];
  const store = useDirectBotsStore();
  store.instanceId = "i-global";
  store.selectedBotId = "global-bot";
  store.activeConversationId = "global-conversation";
  store.activeTopicId = "global-topic";
  store.botsByInstance["i-scope"] = [
    { id: "scope-bot", name: "Scoped Bot", agent: "codex", workspace: "repo", enabled: true, updatedAt: "now" },
  ];
  store.botsByInstance["i-global"] = [
    { id: "global-bot", name: "Global Bot", agent: "codex", workspace: "repo", enabled: true, updatedAt: "now" },
  ];
  store.topicsByConversation["i-scope:scoped-conversation"] = [
    { id: "scoped-topic", conversationId: "scoped-conversation", title: "Scoped Topic", status: "active", createdAt: "now", updatedAt: "now" },
  ];
  return store;
}

describe("DirectBotPane scoped peer Trace", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("keeps a mounted split column's trace cache when the primary scope changes", () => {
    const store = seed();
    const scope = "i-scope:scoped-conversation:scoped-topic";
    const key = store.directTracePageKey(scope, "scoped-run", "scoped-turn", 1);
    const release = store.protectDirectTraceScope(scope);
    store.directTracePages[key] = { events: [], loading: false } as never;

    store.clearDirectTracePages();
    expect(store.directTracePages[key]).toBeDefined();

    release();
    expect(store.directTracePages[key]).toBeUndefined();
  });

  it("opens the scoped Run and reads its trace page with the scoped scope", async () => {
    const store = seed();
    vi.spyOn(store, "ensureBotPaneScope").mockResolvedValue({ conversationId: "scoped-conversation", topicId: "scoped-topic" });
    const ensureTrace = vi.spyOn(store, "ensureDirectTracePage").mockImplementation(() => {});
    const followTrace = vi.spyOn(store, "setDirectTraceFollow").mockImplementation(() => {});
    const run = { id: "scoped-run", topicId: "scoped-topic", state: "completed" } as ConversationRunDetailDto;
    run.memberTurns = [{ id: "scoped-turn", runId: "scoped-run", attempt: 1, state: "completed" } as never];
    const rpc = vi.spyOn(api, "rpc").mockImplementation(async (_instanceId: string, type: string) => (
      type === MSG.conversationTimeline
        ? {
            conversationId: "scoped-conversation",
            topicId: "scoped-topic",
            entries: [],
            hasMoreBefore: false,
            hasMoreAfter: false,
          }
        : { run }
    ) as never);
    const wrapper = mount(DirectBotPane, {
      props: { instanceId: "i-scope", botId: "scope-bot", topicId: "scoped-topic", paneMode: "split" },
      global: {
        plugins: [i18n],
        stubs: { ConversationTimeline: TimelineStub, TraceOverlay: TraceStub },
      },
    });
    await flushPromises();
    await wrapper.get('[data-test="open-scoped-trace"]').trigger("click");
    await flushPromises();
    expect(rpc).toHaveBeenCalledWith("i-scope", MSG.runsGet, { runId: "scoped-run" });
    expect(rpc).toHaveBeenCalledWith("i-scope", MSG.conversationTimeline, expect.objectContaining({
      conversationId: "scoped-conversation",
      topicId: "scoped-topic",
    }));
    expect(ensureTrace).toHaveBeenCalledWith(
      "scoped-run", "scoped-turn", 1, undefined, "i-scope:scoped-conversation:scoped-topic",
    );
    expect(followTrace).toHaveBeenCalledWith(
      "scoped-run", "scoped-turn", 1, "i-scope:scoped-conversation:scoped-topic",
    );
    const trace = wrapper.get('[data-test="trace-stub"]');
    expect(trace.attributes("data-run-id")).toBe("scoped-run");
    expect(trace.attributes("data-topic")).toBe("Scoped Topic");
    expect(store.instanceId).toBe("i-global");
    expect(store.activeTopicId).toBe("global-topic");
    wrapper.unmount();
  });
});
