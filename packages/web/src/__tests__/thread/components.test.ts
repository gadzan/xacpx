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
    expect(adapterFor("direct").capabilities.policies).toBe(true);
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
        interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }),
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
  it("shows session actions without group-only controls", () => {
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store: createThreadEngine(fakeClient({}).client),
        thread: makeThread({ id: "t1", title: "Minimal" }),
        adapter: adapterFor("session"),
      },
    });
    expect(wrapper.get('[data-test="thread-kind"]').text()).toBe("session");
    expect(wrapper.get('[data-test="thread-title"]').text()).toBe("Minimal");
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-fork"]').exists()).toBe(true);
  });

  it("shows group participants and policy controls", () => {
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store: createThreadEngine(fakeClient({}).client),
        thread: makeThread({ id: "t1", kind: "group", title: "Crew" }),
        adapter: adapterFor("group"),
      },
    });
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-worktree"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-roundtable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="group-avatar-stack"]').exists()).toBe(true);
  });

  it("shows direct persona and topic drawers only for direct panes", () => {
    const wrapper = mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        store: createThreadEngine(fakeClient({}).client),
        thread: makeThread({ id: "t1", kind: "direct", title: "Helper" }),
        adapter: adapterFor("direct"),
      },
    });
    expect(wrapper.find('[data-test="thread-persona"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-topic"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-worktree"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bot-avatar"]').exists()).toBe(true);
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
        efforts: { low: {}, high: {} },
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
        efforts: { low: {}, high: {} },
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

  it("opens the trace drawer for the newest run and loads its events", async () => {
    const fake = fakeClient({
      "turns.trace.get": () => ({
        events: [makeEvent("t1", 9, { kind: "trace", payload: { summary: "ran tests" } })],
        hasMore: false,
        recordingState: "complete",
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
    });
    await wrapper.get('[data-test="thread-trace-open"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "turns.trace.get")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      runId: "run-1",
    });
    expect(wrapper.find('[data-test="thread-trace"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-trace"]').text()).toContain("ran tests");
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

  it("creates a topic from the drawer with inherited members and opens the new topic", async () => {
    const fake = fakeClient({
      "plugin.topic.create": () => ({
        thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "t1", title: "Plan" }),
      }),
      "threads.get": (input) => ({
        thread: makeThread({
          id: (input as { threadId: string }).threadId,
          kind: "topic",
          parentThreadId: "t1",
          title: "Plan",
        }),
      }),
      "threads.list": () => ({ items: [makeThread({ id: "t1", kind: "direct", title: "Parent" })] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1" });
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", kind: "direct", title: "Parent" });
    pane.members = [makeMember("t1", { id: "m1", profileId: "profile-1", role: "lead" })];

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="thread-topic"]').trigger("click");
    await wrapper.get('[data-test="thread-topic-title"]').setValue("Plan");
    await wrapper.get('[data-test="thread-topic-form"]').trigger("submit");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.input).toEqual({
      parentThreadId: "t1",
      title: "Plan",
    });
    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.routing).toEqual({ instanceId: "i1" });
    expect(wrapper.emitted("open")?.[0]?.[0]).toEqual({ instanceId: "i1", threadId: "topic-1" });
    expect(store.pane({ instanceId: "i1", threadId: "topic-1" })?.thread?.title).toBe("Plan");
    expect(store.threadsFor("i1").map((thread) => thread.id)).toContain("topic-1");
  });

  it("routes through the parent Thread instance and submits only checked members", async () => {
    const fake = fakeClient({
      "plugin.topic.create": () => ({ thread: makeThread({ id: "topic-2", kind: "topic" }) }),
      "threads.get": () => ({ thread: makeThread({ id: "topic-2", kind: "topic" }) }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "relay-parent", threadId: "t1" };
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = makeThread({ id: "t1", kind: "direct" });
    pane.members = [
      makeMember("t1", { id: "m1", profileId: "profile-1", role: "lead" }),
      makeMember("t1", { id: "m2", profileId: "profile-2", role: "member" }),
      makeMember("t1", { id: "m3", profileId: "profile-3", role: "observer", enabled: false }),
    ];

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await wrapper.get('[data-test="thread-topic"]').trigger("click");
    await wrapper.get('[data-test="thread-topic-title"]').setValue("Plan");
    await wrapper.get('[data-test="thread-topic-inherit"]').setValue(false);

    expect(wrapper.find('[data-test="thread-topic-members"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-topic-member-m3"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-topic-create"]').attributes("disabled")).toBeDefined();

    await wrapper.get('[data-test="thread-topic-member-m1"]').setValue(true);
    expect(wrapper.get('[data-test="thread-topic-create"]').attributes("disabled")).toBeUndefined();
    await wrapper.get('[data-test="thread-topic-form"]').trigger("submit");
    await flushPromises();

    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.input).toEqual({
      parentThreadId: "t1",
      title: "Plan",
      members: [{ profileId: "profile-1", role: "lead" }],
    });
    expect(fake.calls.find((entry) => entry.name === "plugin.topic.create")?.routing).toEqual({ instanceId: "relay-parent" });
  });

  it("hides the topic form when the Topic plugin is disabled", async () => {
    const store = createThreadEngine(fakeClient({}).client);
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    store.data.pluginStates["plugin-topic"] = { pluginId: "plugin-topic", enabled: false, revision: 2 };
    store.pane(scope)!.thread = makeThread({ id: "t1", kind: "direct" });

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    expect(wrapper.find('[data-test="thread-topic"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-topic"]').trigger("click");
    expect(wrapper.find('[data-test="thread-topic-form"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-topic-disabled"]').exists()).toBe(true);
  });

  it("loads Direct policy panel and lazily fetches parent members for Topic member selection", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t-direct", kind: "direct", title: "My Bot" }) }),
      "threads.events.list": () => ({ items: [] }),
      "interactions.list": () => ({ items: [] }),
      "policies.get": () => ({
        policy: { routing: "lead", collaboration: "roundtable", memory: "on", isolation: "worktree" },
        revision: 1,
      }),
      "participants.list": () => ({
        members: [makeMember("t-direct", { id: "m-lead", profileId: "codex", role: "lead", enabled: true })],
      }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t-direct" };

    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: true } });
    await flushPromises();
    await flushPromises();

    // Direct thread exposes the Policy toggle and loads its policy automatically.
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-policy"]').trigger("click");
    expect(wrapper.get('[data-test="thread-policy-panel"]').text()).toContain("on");

    // participants.list was not fetched on mount for Direct, but loads when opening Topic drawer.
    expect(fake.calls.filter((call) => call.name === "participants.list")).toHaveLength(0);
    await wrapper.get('[data-test="thread-topic"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="thread-topic-inherit"]').setValue(false);
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "participants.list")).toHaveLength(1);
    expect(wrapper.find('[data-test="thread-topic-member-m-lead"]').exists()).toBe(true);
  });
});
