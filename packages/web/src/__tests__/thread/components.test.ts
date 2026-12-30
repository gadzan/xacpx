import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadComposer from "../../components/ThreadComposer.vue";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import { adapterFor, KIND_ADAPTERS } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import TranscriptRow from "../../components/TranscriptRow.vue";
import StreamMarkdown from "../../components/StreamMarkdown.vue";
import { fakeClient, makeEvent, makeInteraction, makeMember, makeRuntimeStatus, makeThread, makeTurn } from "./helpers";

beforeEach(() => setActivePinia(createPinia()));

describe("thread kind adapters", () => {
  it("declares the four kinds without duplicating pane logic", () => {
    expect(Object.keys(KIND_ADAPTERS)).toEqual(["session", "direct", "group", "topic"]);
    expect(adapterFor("session").capabilities.participants).toBe(false);
    expect(adapterFor("direct").capabilities.persona).toBe(true);
    expect(adapterFor("direct").capabilities.policies).toBe(false);
    expect(adapterFor("group").capabilities.roundtable).toBe(true);
    expect(adapterFor("group").capabilities.mentions).toBe(true);
    expect(adapterFor("group").capabilities.stopAll).toBe(true);
    expect(adapterFor("topic").capabilities.policies).toBe(true);
    expect(adapterFor(undefined).kind).toBe("session");
  });
});

describe("ThreadInteractionForm", () => {
  it("submits a text answer for a kernel question", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1"), agentName: "Codex" },
    });
    await wrapper.get('[data-test="thread-question-answer"]').setValue("yes");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    expect(wrapper.emitted("submit")?.[0]).toEqual(["yes"]);
  });

  it("routes decline and cancel without inventing an answer", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1"), agentName: "Codex" },
    });
    await wrapper.get('[data-test="thread-question-decline"]').trigger("click");
    expect(wrapper.emitted("decline")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("turns a permission into one canonical ACP decision", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: {
        interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?", availableOutcomes: ["allow_once"] }),
        agentName: "Codex",
      },
    });
    expect(wrapper.find('[data-test="thread-question-answer"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-permission-allow_once"]').trigger("click");
    expect(wrapper.emitted("submit")?.[0]).toEqual(["allow_once"]);
  });
});

describe("ThreadComposer", () => {
  it("sends text and extracts group mentions with UTF-16 ranges", async () => {
    const wrapper = mount(ThreadComposer, { props: { adapter: adapterFor("group") } });
    await wrapper.get('[data-test="thread-composer-text"]').setValue("hello @alice and @bob");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("send")?.[0]?.[0]).toEqual({
      text: "hello @alice and @bob",
      mentions: [
        { range: [6, 12], handle: "alice" },
        { range: [17, 21], handle: "bob" },
      ],
    });
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("");
  });

  it("does not send empty text and offers stop controls while streaming", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("group"), streaming: true },
    });
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(wrapper.find('[data-test="thread-composer-stop"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-composer-stop-all"]').trigger("click");
    expect(wrapper.emitted("stopAll")).toHaveLength(1);
  });

  it("shows slash-command hints and completes the selected command", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [
          { name: "/help", aliases: [], description: "List every registered command" },
          { name: "/status", aliases: [], description: "Show runtime health" },
        ],
      },
    });
    await wrapper.get('[data-test="thread-composer-text"]').setValue("/he");
    await nextTick();
    await flushPromises();
    expect(wrapper.emitted("commandsNeeded")).toHaveLength(1);
    const items = wrapper.findAll('[data-test="thread-command-item"]');
    expect(items).toHaveLength(1);
    expect(items[0]?.text()).toContain("/help");
    await items[0]!.trigger("click");
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("/help ");
  });

  it("keeps drafts isolated by instance+thread and clears the sent draft", async () => {
    localStorage.clear();
    const first = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "i1:t1" },
    });
    await first.get('[data-test="thread-composer-text"]').setValue("unfinished thought");
    await nextTick();
    first.unmount();

    const same = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "i1:t1" },
    });
    expect((same.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("unfinished thought");

    const other = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), draftKey: "i2:t1" },
    });
    expect((other.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("");

    await same.get("form").trigger("submit");
    expect(localStorage.getItem("xacpx.thread.draft:i1:t1")).toBeNull();
  });
});

describe("ThreadTimeline", () => {
  it("reuses TranscriptRow/StreamMarkdown for messages and folds trace events", async () => {
    const events = [
      makeEvent("t1", 1, { payload: { text: "hello", role: "assistant", speaker: "codex" } }),
      makeEvent("t1", 2, { kind: "trace", payload: { agent: "codex", summary: "ran tests" } }),
    ];
    const wrapper = mount(ThreadTimeline, {
      props: { events, kind: "group", hasMore: true },
    });
    expect(wrapper.findAllComponents(TranscriptRow)).toHaveLength(1);
    expect(wrapper.findComponent(StreamMarkdown).props("text")).toBe("hello");
    expect(wrapper.find('[data-test="thread-timeline"] [data-test="bot-avatar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-event"]').text()).toContain("ran tests");
    await wrapper.get('[data-test="thread-timeline-older"]').trigger("click");
    expect(wrapper.emitted("loadOlder")).toHaveLength(1);
  });

  it("renders an empty state and hides identity for session rows", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: { events: [], kind: "session" },
    });
    expect(wrapper.find('[data-test="thread-timeline-empty"]').exists()).toBe(true);
    await wrapper.setProps({ events: [makeEvent("t1", 1)], kind: "session" });
    expect(wrapper.findComponent(TranscriptRow).props("hideIdentityOnMobile")).toBe(true);
  });
});

describe("ThreadHeader", () => {
  it("shows session actions without group-only controls", async () => {
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store: createThreadEngine(fakeClient({}).client),
        thread: makeThread({ id: "t1", title: "Minimal" }),
        adapter: adapterFor("session"),
      },
    });
    expect(wrapper.find('[data-test="thread-kind"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-title"]').text()).toBe("Minimal");
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await nextTick();
    expect(document.querySelector('[data-test="thread-fork"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("shows group participants and policy controls", async () => {
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store: createThreadEngine(fakeClient({}).client),
        thread: makeThread({ id: "t1", kind: "group", title: "Crew" }),
        adapter: adapterFor("group"),
      },
    });
    expect(wrapper.get('[data-test="thread-members"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-members"]').attributes("title")).toBe("Members 0");
    expect(wrapper.get('[data-test="thread-members"]').attributes("aria-label")).toBe("Members 0");
    expect(wrapper.get('[data-test="thread-policy"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-policy"]').attributes("title")).toBe("Group settings");
    expect(wrapper.get('[data-test="thread-policy"]').attributes("aria-label")).toBe("Group settings");
    expect(wrapper.find('[data-test="group-avatar-stack"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await nextTick();
    expect(document.querySelector('[data-test="thread-worktree"]')).not.toBeNull();
    expect(document.querySelector('[data-test="thread-roundtable"]')).not.toBeNull();
    wrapper.unmount();
  });

  it("shows direct persona and the topic switcher for Bot panes", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store: createThreadEngine(fake.client),
        thread: makeThread({ id: "t1", kind: "direct", title: "Helper" }),
        adapter: adapterFor("direct"),
      },
    });
    expect(wrapper.get('[data-test="thread-persona"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-persona"]').attributes("title")).toBe("Bot settings");
    expect(wrapper.get('[data-test="thread-persona"]').attributes("aria-label")).toBe("Bot settings");
    expect(wrapper.find('[data-test="topic-switcher"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-worktree"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-kind"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bot-avatar"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await nextTick();
    expect(document.querySelector('[data-test="thread-delete"]')).toBeNull();
    expect(document.querySelector('[data-test="thread-worktree"]')).toBeNull();
    wrapper.unmount();
  });
});

describe("ThreadSwitchControl", () => {
  it("loads the selected machine's agents and applies a remote model change", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [
        { instanceId: "i1", online: true, capabilities: [] },
        { instanceId: "i2", online: true, capabilities: [] },
      ] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }),
      "runtime.capabilities.get": () => ({
        models: [{ modelId: "fast", name: "Fast" }],
        efforts: {
          available: ["low", "medium", "high", "xhigh", "max", "ultra"],
          current: "medium",
          known: true,
        },
        commands: {},
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const wrapper = mount(ThreadSwitchControl, {
      props: {
        store,
        scope,
        thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
        agent: "codex",
        executionInstanceId: "i1",
      },
    });

    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="thread-switch-machine"]').setValue("i2");
    await flushPromises();
    await wrapper.get('[data-test="thread-switch-agent"]').setValue("claude");
    await flushPromises();
    await wrapper.get('[data-test="thread-switch-model"]').setValue("fast");
    await wrapper.get('[data-test="thread-switch-effort"]').trigger("click");
    expect(wrapper.findAll('[data-test="effort-option"]').map((option) => option.attributes("data-value"))).toEqual([
      "low", "medium", "high", "xhigh", "max", "ultra",
    ]);
    await wrapper.get('[data-test="effort-option"][data-value="high"]').trigger("mousedown");
    await wrapper.get('[data-test="thread-switch-apply"]').trigger("click");

    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({
      agent: "claude",
      model: "fast",
      effort: "high",
      executionInstanceId: "i2",
    });
  });

  it("does not switch or clear model and effort when the agent only gains and loses focus", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "runtime.capabilities.get": () => ({
        models: [{ modelId: "fast", name: "Fast" }],
        efforts: { available: ["low", "medium", "high"], current: "high", known: true },
        commands: {},
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadSwitchControl, {
      props: {
        store,
        scope: { instanceId: "i1", threadId: "t1" },
        thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
        agent: "codex",
        executionInstanceId: "i1",
        model: "fast",
        effort: "high",
      },
    });
    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await flushPromises();
    const agentInput = wrapper.get('[data-test="thread-switch-agent"]');
    await agentInput.trigger("focus");
    await agentInput.trigger("blur");
    await flushPromises();

    expect(wrapper.emitted("apply")).toBeUndefined();
    expect((wrapper.get('[data-test="thread-switch-model"]').element as HTMLInputElement).value).toBe("fast");
    expect(wrapper.get('[data-test="thread-switch-effort"]').attributes("data-selected")).toBe("high");
  });

  it("model-picker refresh forces re-probe with refresh: true; normal probes omit it; lists are kept", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "runtime.capabilities.get": () => ({
        models: [{ modelId: "fast", name: "Fast" }],
        efforts: { available: ["low", "high"], current: "low", known: true },
        commands: {},
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadSwitchControl, {
      props: {
        store,
        scope: { instanceId: "i1", threadId: "t1" },
        thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
        agent: "codex",
        executionInstanceId: "i1",
      },
    });

    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await flushPromises();

    const normalCalls = fake.calls.filter((entry) => entry.name === "runtime.capabilities.get");
    expect(normalCalls.length).toBeGreaterThan(0);
    for (const call of normalCalls) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);

    // Existing lists remain while refresh runs.
    await wrapper.get('[data-test="thread-switch-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="fast"]').exists()).toBe(true);

    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="fast"]').exists()).toBe(true);
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({ refresh: true });
    await flushPromises();
  });
});

describe("ThreadPane", () => {
  it("executes a handled slash command and publishes its local reply", async () => {
    const fake = fakeClient({
      "plugin.commands.exec": () => ({ handled: true, reply: "Available commands: /help" }),
      "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Scoped" }) }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", title: "Scoped" });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="thread-composer-text"]').setValue("/help");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.commands.exec")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      text: "/help",
    });
    expect(fake.calls.some((entry) => entry.name === "turns.send")).toBe(false);
    expect(wrapper.get('[data-test="thread-command-reply"]').text()).toContain("Available commands: /help");
  });

  it("falls back to a prompt when the command is not handled", async () => {
    const fake = fakeClient({
      "plugin.commands.exec": () => ({ handled: false }),
      "turns.send": (input) => ({
        turn: makeTurn("t1", { id: "turn-new", state: "running" }),
        event: makeEvent("t1", 2, { payload: { text: (input as { text: string }).text, role: "user" } }),
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", title: "Scoped" });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="thread-composer-text"]').setValue("/etc/hosts");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "turns.send")?.input).toMatchObject({
      threadId: "t1",
      text: "/etc/hosts",
    });
  });

  it("opens the trace overlay for the newest run", async () => {
    const fake = fakeClient({
      "turns.runs.list": () => ({ items: [makeTurn("t1", { id: "run-1", state: "terminal" })], hasMore: false }),
      "plugin.trace.runDetail": () => ({
        detail: {
          turn: { id: "run-1", threadId: "t1", status: "terminal" },
          members: [],
          pendingInteractions: [],
          toolSteps: [
            { toolCallId: "tool-1", toolName: "read", kind: "read", status: "completed", summary: "ran tests" },
          ],
        },
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", title: "Scoped" });
    pane.runs = [makeTurn("t1", { id: "run-1", state: "terminal" })];

    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await nextTick();
    (document.querySelector('[data-test="thread-trace-open"]') as HTMLElement).click();
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.trace.runDetail")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      turnId: "run-1",
    });
    const detail = document.body.querySelector('[data-test="conversation-run-detail"]');
    expect(detail).not.toBeNull();
    expect(detail?.textContent).toContain("ran tests");
  });

  it("routes an interaction answer through the scoped engine", async () => {
    const fake = fakeClient({
      "interactions.respond": () => ({
        interaction: makeInteraction("t1", { id: "ask-1", status: "answered", answer: "yes" }),
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", title: "Scoped" });
    pane.interactions = [makeInteraction("t1", { id: "ask-1" })];

    const wrapper = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
    });
    await wrapper.get('[data-test="thread-question-answer"]').setValue("yes");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "interactions.respond")?.input).toMatchObject({
      instanceId: "i1",
      interactionId: "ask-1",
      answer: "yes",
    });
    expect(store.pane(scope)?.interactions[0]?.status).toBe("answered");
  });

  it("creates a topic from the header switcher and opens it", async () => {
    const fake = fakeClient({
      "plugin.topics.list": () => ({ topics: [] }),
      "plugin.topic.create": () => ({
        thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "t1", title: "Plan" }),
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", kind: "direct", title: "Parent" });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    await wrapper.get('[data-test="topic-new-input"]').trigger("keydown", { key: "Enter" });
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.input).toEqual({
      parentThreadId: "t1",
    });
    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.routing).toEqual({ instanceId: "i1" });
    expect(wrapper.emitted("open")?.[0]?.[0]).toEqual({ instanceId: "i1", threadId: "topic-1" });
  });

  it("routes topic creation through the parent Thread instance", async () => {
    const fake = fakeClient({
      "plugin.topics.list": () => ({ topics: [] }),
      "plugin.topic.create": () => ({ thread: makeThread({ id: "topic-2", kind: "topic" }) }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "relay-parent", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", kind: "direct" });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    await wrapper.get('[data-test="topic-new"]').trigger("click");
    await wrapper.get('[data-test="topic-new-confirm"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.routing).toEqual({ instanceId: "relay-parent" });
  });

  it("shows the topic unavailable note when the Topic plugin is disabled", async () => {
    const fake = fakeClient({
      "plugin.topics.list": () => {
        throw Object.assign(new Error("missing"), { code: "METHOD_NOT_FOUND" });
      },
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.pane(scope)!.thread = makeThread({ id: "t1", kind: "direct" });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="topic-switcher-trigger"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="topic-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="topic-new"]').exists()).toBe(false);
  });

  it("never loads or shows a policy for a Direct Bot", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t-direct", kind: "direct", title: "My Bot" }) }),
      "threads.events.list": () => ({ items: [] }),
      "interactions.list": () => ({ items: [] }),
      "policies.get": () => ({
        policy: { routing: "lead", collaboration: "roundtable", memory: "on", isolation: "worktree" },
        revision: 1,
      }),
      "participants.list": () => ({ members: [makeMember("t-direct", { id: "m-lead", profileId: "codex", role: "lead", enabled: true })] }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t-direct" };

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: true } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy-panel"]').exists()).toBe(false);
    expect(fake.calls.filter((call) => call.name === "policies.get")).toHaveLength(0);
    expect(fake.calls.filter((call) => call.name === "participants.list")).toHaveLength(0);
  });
});
