import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotEditPanel from "../../components/BotEditPanel.vue";
import BotEmptyState from "../../components/BotEmptyState.vue";
import BotRemovalDialog from "../../components/BotRemovalDialog.vue";
import GroupMemberDialog from "../../components/GroupMemberDialog.vue";
import GroupMemberPanel from "../../components/GroupMemberPanel.vue";
import GroupPolicyPanel from "../../components/GroupPolicyPanel.vue";
import GroupRemovalDialog from "../../components/GroupRemovalDialog.vue";
import RoundStrip from "../../components/RoundStrip.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import UsagePopover from "../../components/UsagePopover.vue";
import { createThreadEngine } from "../../thread/store";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest } from "../../thread/plugin-ui";
import { ThreadRpcError } from "../../thread/client";
import PluginSlot from "../../thread/PluginSlot.vue";
import {
  botDisabled,
  botStarterPrompts,
  normalizeBotRemovalResult,
  normalizeRoundState,
  updateBot,
  type RoundState,
} from "../../lib/bot-group-api";
import {
  deferred,
  fakeClient,
  makeEvent,
  makeRuntimeStatus,
  makeMember,
  makePolicy,
  makeThread,
  makeTurn,
  makeWorkspace,
} from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function botThread(overrides: Partial<Thread> = {}): Thread {
  const thread = makeThread({
    id: "t1",
    kind: "direct",
    title: "Helper Bot",
    profileId: "pf-1",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
  return thread;
}

function groupThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "group",
    title: "Review crew",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

function engineWith(handlers: Record<string, (input: unknown) => unknown>) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

beforeEach(() => {
  wrappers.splice(0);
  vi.clearAllMocks();
});

describe("Bot and Group plugin API", () => {
  it("routes lifecycle calls to the plugin with instance-scoped routing and separates a missing plugin", async () => {
    const calls: Array<{ name: string; input: unknown; routing?: unknown }> = [];
    const caller = {
      async rpc<T>(name: string, input: unknown, routing?: unknown): Promise<T> {
        calls.push({ name, input, routing });
        if (name === "plugin.bots.setDisabled") throw new ThreadRpcError("unknown-rpc", 404);
        return { bot: {} } as T;
      },
    };

    const updated = await updateBot(caller, {
      instanceId: "i1",
      threadId: "t1",
      name: "Renamed",
      starterPrompts: ["Review the diff"],
    });
    expect(updated.ok).toBe(true);
    expect(calls[0]).toEqual({
      name: "plugin.bots.update",
      input: {
        instanceId: "i1",
        threadId: "t1",
        name: "Renamed",
        starterPrompts: ["Review the diff"],
      },
      routing: { instanceId: "i1" },
    });

    const missing = await updateBot({ async rpc() { throw new ThreadRpcError("unknown-rpc", 404); } }, {
      instanceId: "i1",
      threadId: "t1",
    });
    expect(missing).toMatchObject({ ok: false, unavailable: true });
  });

  it("reads disabled Bots and starter prompts from Thread settings", () => {
    const disabled = botThread({ settings: { botDisabled: true, starterPrompts: ["One", { title: "Plan", prompt: "Two" }] } });
    expect(botDisabled(disabled)).toBe(true);
    expect(botStarterPrompts(disabled)).toEqual([{ prompt: "One" }, { title: "Plan", prompt: "Two" }]);
    expect(botStarterPrompts(botThread({ settings: { enabled: false } }))).toEqual([]);
    expect(botDisabled(botThread({ settings: { bot: { disabled: true } } }))).toBe(true);
    expect(botDisabled(botThread({ settings: { disabled: true } }))).toBe(true);
  });

  it("normalizes partial plugin results without inventing impact or round state", () => {
    expect(normalizeBotRemovalResult({ removed: true, warnings: ["kept workspace", 3 as unknown as string] }))
      .toEqual({
        removed: true,
        archived: false,
        topicsArchived: 0,
        topicsDeleted: 0,
        groupsDetached: 0,
        workspaceDeleted: false,
        warnings: ["kept workspace"],
      });
    expect(normalizeRoundState({ state: "running", rounds: 3, members: [] })).toMatchObject({
      roundtable: false,
      rounds: 3,
      state: "running",
      members: [],
    });
    expect(normalizeRoundState({
      roundtable: true,
      rounds: 0,
      state: "failed",
      members: [{ round: 1, memberId: "m1", name: "Ada", role: "lead", status: "failed" }],
    })).toMatchObject({
      rounds: 0,
      state: "failed",
      members: [{ participantId: "m1", round: 1, name: "Ada", role: "lead", status: "failed", state: "failed" }],
    });
  });
});

describe("BotEditPanel", () => {
  it("edits Bot identity, instructions, starters and model target through the lifecycle plugin", async () => {
    const thread = botThread({
      switchTarget: { agent: "codex", model: "gpt-5", effort: "high" },
      executionDriver: "codex",
      settings: { persona: "Reviewer", instructions: "Be exact", starterPrompts: ["Start"] },
    });
    const { store, fake } = engineWith({
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true, installed: "yes" }] }),
      "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }, { modelId: "gpt-6", name: "GPT-6" }] }),
      "runtime.capabilities.get": () => ({
        models: [],
        efforts: { available: ["low", "medium", "high"], current: "high", known: true },
        commands: {},
      }),
      "plugin.bots.update": () => ({ bot: { threadId: "t1" } }),
      "threads.switch.set": (input) => ({ thread: { ...thread, title: "Renamed", revision: 3, switchTarget: (input as { target: typeof thread.switchTarget }).target } }),
      "threads.get": () => ({ thread: { ...thread, title: "Renamed", revision: 2 } }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;

    const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await flushPromises();

    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="bot-edit-name"]').element).toHaveProperty("value", "Helper Bot");
    await wrapper.get('[data-test="bot-edit-name"]').setValue("Renamed");
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="bot-settings-nav-personality"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-instructions"]').setValue("Review carefully");
    await wrapper.findAll('[data-test="bot-starter-item"]')[0]!.setValue("First");
    await wrapper.get('[data-test="bot-starter-new"]').setValue("Second");
    await wrapper.get('[data-test="bot-starter-add"]').trigger("click");
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="bot-settings-nav-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="bot-edit-effort"] option').map((option) => (option.element as HTMLOptionElement).value)).toEqual([
      "", "low", "medium", "high",
    ]);
    await wrapper.get('[data-test="bot-edit-model"]').trigger("focus");
    await flushPromises();
    await wrapper.get('[data-test="model-option"][data-model-id="gpt-6"]').trigger("click");
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();

    const updates = fake.calls.filter((call) => call.name === "plugin.bots.update");
    expect(updates.at(-1)?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      name: "Renamed",
      instructions: "Review carefully",
      starterPrompts: ["First", "Second"],
      agent: "codex",
    });
    expect(updates.at(-1)?.routing).toEqual({ instanceId: "i1" });
    expect(fake.calls.find((call) => call.name === "threads.switch.set")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      expectedRevision: 2,
      target: { agent: "codex", model: "gpt-6", effort: "high" },
    });
  });

  it("falls back to core Thread settings when the lifecycle plugin is absent", async () => {
    const thread = botThread();
    const { store, fake } = engineWith({
      "remote.agents.list": () => ({ agents: [] }),
      "runtime.models.get": () => ({ models: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "plugin.bots.update": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "threads.update": () => ({ thread: { ...thread, title: "Core saved", revision: 2 } }),
      "threads.get": () => ({ thread: { ...thread, title: "Core saved", revision: 2 } }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;

    const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-profile"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-name"]').setValue("Core saved");
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();

    const fallback = fake.calls.find((call) => call.name === "threads.update")?.input as {
      title?: string;
      settings?: Record<string, unknown>;
    };
    expect(fallback.title).toBe("Core saved");
    expect(fallback.settings).toMatchObject({ persona: "", instructions: "", starterPrompts: [], linkedWorkspaces: [] });
    expect(wrapper.get('[data-test="bot-edit-notice"]').text()).toContain("core Thread settings");
  });

  it("reads a dedicated workspace persisted under settings.botWorkspace", async () => {
    const thread = botThread({
      settings: { botWorkspace: { workspaceId: "w2", name: "bots/helper", path: "D:/bots/helper", managed: true } },
    });
    const { store } = engineWith({
      "remote.agents.list": () => ({ agents: [] }),
      "runtime.models.get": () => ({ models: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "threads.get": () => ({ thread }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-workspace"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="bot-edit-workspace"]').text()).toContain("bots/helper");
    expect(wrapper.find('[data-test="bot-edit-workspace"] button').exists()).toBe(false);
  });

  it("allocates a dedicated workspace and toggles enabled state without hiding a plugin failure", async () => {
    const thread = botThread();
    const { store, fake } = engineWith({
      "remote.agents.list": () => ({ agents: [] }),
      "runtime.models.get": () => ({ models: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "plugin.bots.allocateWorkspace": () => ({ workspace: { id: "w2", name: "bots/helper", managed: true } }),
      "plugin.bots.setDisabled": () => ({ bot: { disabled: true } }),
      "threads.get": () => ({ thread: { ...thread, revision: 2 } }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;

    const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await flushPromises();
    await wrapper.get('[data-test="bot-settings-nav-workspace"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-workspace"] button').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.bots.allocateWorkspace")?.input).toMatchObject({ instanceId: "i1", threadId: "t1" });

    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-disable"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.bots.setDisabled")?.input).toEqual({
      instanceId: "i1",
      threadId: "t1",
      disabled: true,
    });
    expect(wrapper.emitted("disabled-changed")?.at(-1)).toEqual([true]);
  });
  it("re-probes model + effort choices live on refresh, keeping what is on screen", async () => {
    const thread = botThread({ workspaceId: "w1", title: "Helper Bot", executionDriver: "codex" });
    const scope = { instanceId: "i1", threadId: thread.id };
    let modelCalls = 0;
    let capabilityCalls = 0;
    const fake = fakeClient({
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "runtime.models.get": () => {
        modelCalls += 1;
        return { models: [{ modelId: "gpt-6", name: "GPT-6" }] };
      },
      "runtime.capabilities.get": () => {
        capabilityCalls += 1;
        return { models: [{ modelId: "gpt-6" }], efforts: { available: ["low", "high"], current: "low", known: true }, commands: {} };
      },
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;

    const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await flushPromises();
    await flushPromises();

    const beforeModels = fake.calls.filter((call) => call.name === "runtime.models.get");
    const beforeCaps = fake.calls.filter((call) => call.name === "runtime.capabilities.get");
    expect(modelCalls).toBeGreaterThan(0);
    expect(capabilityCalls).toBeGreaterThan(0);
    for (const call of [...beforeModels, ...beforeCaps]) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);

    await wrapper.get('[data-test="bot-settings-nav-model"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="bot-edit-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="gpt-6"]').exists()).toBe(true);

    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "runtime.models.get").at(-1)?.input).toMatchObject({
      agent: "codex",
      workspace: "w1",
      refresh: true,
    });
    expect(fake.calls.filter((call) => call.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({
      agent: "codex",
      workspace: "w1",
      refresh: true,
    });
    expect(wrapper.find('[data-test="model-option"][data-model-id="gpt-6"]').exists()).toBe(true);
  });
});

describe("BotRemovalDialog", () => {
  it("shows impact, offers workspace deletion only for a managed workspace, and reports warnings", async () => {
    const thread = botThread();
    const { store, fake } = engineWith({
      "plugin.bots.removeImpact": () => ({
        topicCount: 2,
        groups: [{ threadId: "g1", title: "Review crew" }],
        activeTurnCount: 1,
        workspace: { workspaceId: "w2", name: "bots/helper", path: "D:/bots/helper", managed: true, occupiedByThreads: 0 },
      }),
      "plugin.bots.remove": () => ({
        removed: true,
        topicsArchived: 2,
        groupsDetached: 1,
        workspaceDeleted: true,
        warnings: ["workspace kept"],
      }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();

    expect(document.querySelector('[data-test="bot-removal-impact"]')?.textContent).toContain("2");
    expect(document.querySelector('[data-test="bot-removal-delete-workspace"]')).not.toBeNull();
    const workspace = document.querySelector('[data-test="bot-removal-delete-workspace"] input') as HTMLInputElement;
    workspace.click();
    await nextTick();
    const confirm = document.querySelector('[data-test="bot-removal-confirm"]') as HTMLButtonElement;
    confirm.click();
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugin.bots.remove")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      topics: "keep",
      detachGroups: true,
      deleteWorkspace: true,
    });
    expect(document.querySelector('[data-test="bot-removal-warnings"]')?.textContent).toContain("workspace kept");
    (document.querySelector('[data-test="bot-removal-done"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.emitted("removed")?.[0]?.[0]).toMatchObject({ warnings: ["workspace kept"] });
  });

  it("keeps a managed workspace while other threads occupy it", async () => {
    const thread = botThread();
    const { store } = engineWith({
      "plugin.bots.removeImpact": () => ({
        topicCount: 0,
        groups: [],
        activeTurnCount: 0,
        workspace: { workspaceId: "w2", name: "bots/helper", path: "D:/bots/helper", managed: true, occupiedByThreads: 2 },
      }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();
    expect(document.querySelector('[data-test="bot-removal-delete-workspace"]')).toBeNull();
    expect(document.querySelector('[data-test="bot-removal-workspace-in-use"]')?.textContent).toContain("still in use");
  });

  it("ignores a removal impact response that belongs to the previous scope", async () => {
    const thread = botThread();
    const stale = deferred<{ topicCount: number; groups: []; activeTurnCount: number }>();
    let calls = 0;
    const { store } = engineWith({
      "plugin.bots.removeImpact": () => {
        calls += 1;
        return calls === 1 ? stale.promise : { topicCount: 1, groups: [], activeTurnCount: 0 };
      },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();
    await wrapper.setProps({
      scope: { instanceId: "i2", threadId: "t2" },
      thread: { ...thread, id: "t2" },
    });
    await flushPromises();
    stale.resolve({ topicCount: 99, groups: [], activeTurnCount: 0 });
    await flushPromises();
    expect(document.querySelector('[data-test="bot-removal-impact"]')?.textContent).toContain("1");
  });

  it("does not apply a removal result after the account changes", async () => {
    const thread = botThread();
    const pending = deferred<Record<string, unknown>>();
    const { store } = engineWith({
      "plugin.bots.removeImpact": () => ({ topicCount: 0, groups: [], activeTurnCount: 0 }),
      "plugin.bots.remove": () => pending.promise,
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();
    (document.querySelector('[data-test="bot-removal-confirm"]') as HTMLButtonElement).click();
    await flushPromises();
    store.setRecentNamespace("other-account");
    pending.resolve({ removed: true, warnings: [] });
    await flushPromises();
    expect(document.querySelector('[data-test="bot-removal-done"]')).toBeNull();
    expect(document.querySelector('[data-test="bot-removal-error"]')).toBeNull();
  });

  it("archives instead of deleting when the lifecycle plugin is unavailable", async () => {
    const thread = botThread({ revision: 4 });
    const { store, fake } = engineWith({
      "plugin.bots.removeImpact": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "plugin.bots.remove": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "threads.archive": () => ({ thread: { ...thread, status: "archived", revision: 5 } }),
      "threads.delete": () => ({ ok: true }),
      "participants.list": () => ({ members: [] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();

    expect(document.querySelector('[data-test="bot-removal-delete-workspace"]')).toBeNull();
    expect(document.querySelector('[data-test="bot-removal-topics"]')).toBeNull();
    expect(document.querySelector('[data-test="bot-removal-plugin-required"]')).not.toBeNull();
    (document.querySelector('[data-test="bot-removal-confirm"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.archive")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      archived: true,
      expectedRevision: 4,
    });
    expect(fake.calls.some((call) => call.name === "threads.delete")).toBe(false);
    (document.querySelector('[data-test="bot-removal-done"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(wrapper.emitted("removed")?.[0]?.[0]).toMatchObject({ removed: false, archived: true });
  });
});

describe("ThreadPane Bot empty state", () => {
  it("shows starters for a new Bot whose timeline only has thread.created", async () => {
    const thread = botThread();
    const { store } = engineWith({});
    const pane = store.ensurePane(scope);
    pane.thread = thread;
    pane.events = [makeEvent("t1", 1, {
      kind: "lifecycle",
      payload: { action: "thread.created" },
    })];
    pane.nextSeq = 1;
    pane.timelineLoaded = true;
    const wrapper = track(mount(ThreadPane, { props: { scope, store, autoLoad: false } }));
    await flushPromises();
    expect(wrapper.find('[data-test="bot-empty-state"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="bot-starters"]').text()).toContain("Introduce yourself");
  });
  it("opens the shared group drawer from a Group Topic header", async () => {
    const members = [
      makeMember("t1", { id: "m1", profileId: "pf-1" }),
      makeMember("t1", { id: "m2", profileId: "pf-2" }),
    ];
    const parent = makeThread({ id: "group-1", kind: "group", title: "Review crew", workspaceId: "w1" });
    const { store } = engineWith({
      "threads.get": (input: unknown) => {
        const threadId = (input as { threadId?: string }).threadId;
        return { thread: threadId === "group-1" ? parent : makeThread({ id: "t1", kind: "topic", title: "Topic", workspaceId: "w1", profileId: "pf-1", parentThreadId: "group-1" }) };
      },
      "participants.list": () => ({ members }),
    });
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", kind: "topic", title: "Topic", workspaceId: "w1", profileId: "pf-1", parentThreadId: "group-1" });
    pane.members = members;
    pane.timelineLoaded = true;
    pane.nextSeq = 0;
    const wrapper = track(mount(ThreadPane, { props: { scope, store, autoLoad: false } }));
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="thread-members"]').trigger("click");
    await flushPromises();
    // A Group Topic uses the same drawer as a Group — never an inline panel.
    expect(document.querySelector('[data-test="group-settings-drawer"]')).not.toBeNull();
    expect(wrapper.find('[data-test="thread-policy-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-members-panel"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("hides every group surface for a Bot sub-topic", async () => {
    const members = [makeMember("t1", { id: "m1", profileId: "pf-1" })];
    const { store } = engineWith({ "participants.list": () => ({ members }) });
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", kind: "topic", parentThreadId: "bot-1", title: "Topic", workspaceId: "w1" });
    pane.members = members;
    pane.timelineLoaded = true;
    const wrapper = track(mount(ThreadPane, { props: { scope, store, autoLoad: false } }));
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await nextTick();
    expect(document.querySelector('[data-test="thread-roundtable"]')).toBeNull();
    expect(document.querySelector('[data-test="group-settings-drawer"]')).toBeNull();
    wrapper.unmount();
  });
});

describe("BotEmptyState", () => {
  it("renders starter prompts and submits one; disabled Bots cannot start work", async () => {
    const thread = botThread({ settings: { starterPrompts: ["Review the diff", { title: "Plan", prompt: "Plan it" }] } });
    const wrapper = track(mount(BotEmptyState, { props: { scope, store: engineWith({}).store, thread } }));
    expect(wrapper.get('[data-test="bot-starters"]').text()).toContain("Review the diff");
    await wrapper.findAll('[data-test^="bot-starter-"]')[0]!.trigger("click");
    expect(wrapper.emitted("starter")?.[0]).toEqual(["Review the diff"]);

    const disabled = track(mount(BotEmptyState, { props: { scope, store: engineWith({}).store, thread, disabled: true } }));
    expect(disabled.get('[data-test="bot-empty-state"]').text()).toContain("Enable this bot");
    expect(disabled.findAll('[data-test^="bot-starter-"]')[0]!.attributes("disabled")).toBeDefined();
  });
});

describe("GroupMemberDialog", () => {
  it("adds an existing Bot profile as an observer and closes", async () => {
    const group = groupThread();
    const candidate = makeThread({ id: "bot-2", kind: "direct", title: "Reviewer", profileId: "pf-2" });
    const { store, fake } = engineWith({
      "threads.list": () => ({ items: [candidate] }),
      "participants.mutate": (input) => ({ member: makeMember("t1", { id: "m2", profileId: (input as { botId: string }).botId, role: "observer" }) }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupMemberDialog, {
      props: { scope, store, thread: group, existingProfileIds: ["pf-1"] },
      attachTo: document.body,
    }));
    await flushPromises();

    (document.querySelector('[data-test="group-member-candidate-pf-2"]') as HTMLButtonElement).click();
    await nextTick();
    (document.querySelector('[data-test="group-member-role"]') as HTMLSelectElement).value = "observer";
    document.querySelector('[data-test="group-member-role"]')?.dispatchEvent(new Event("change"));
    await nextTick();
    (document.querySelector('[data-test="group-member-add"]') as HTMLButtonElement).click();
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "participants.mutate")?.input).toEqual({
      instanceId: "i1",
      threadId: "t1",
      action: "add",
      botId: "pf-2",
      role: "observer",
    });
    expect(wrapper.emitted("added")).toHaveLength(1);
  });
});

describe("GroupRemovalDialog", () => {
  it("shows delete impact and archives through the core Thread RPC", async () => {
    const group = groupThread({ revision: 2 });
    const { store, fake } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 3, activeMemberCount: 2, activeTurnCount: 1, worktreeCount: 0 }),
      "threads.archive": () => ({ thread: { ...group, status: "archived", revision: 3 } }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();

    expect(document.querySelector('[data-test="group-removal-impact"]')?.textContent).toContain("3");
    (document.querySelector('[data-test="group-removal-archive"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.archive")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      archived: true,
      expectedRevision: 2,
    });
    expect(wrapper.emitted("removed")?.[0]).toEqual(["archived"]);
  });

  it("blocks permanent deletion while member worktrees still exist", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 1, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 1 }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();
    expect((document.querySelector('[data-test="group-removal-delete"]') as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-test="group-removal-worktrees"]')?.textContent).toContain("worktrees");
  });

  it("permanently deletes with delete mode and blocks deletion while members are active", async () => {
    const group = groupThread({ revision: 5 });
    const { store, fake } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 1, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 }),
      "threads.delete": () => ({ ok: true }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();
    (document.querySelector('[data-test="group-removal-delete"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.delete")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      mode: "delete",
      expectedRevision: 5,
    });
    expect(wrapper.emitted("removed")?.[0]).toEqual(["deleted"]);
    wrapper.unmount();

    const active = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 1, activeMemberCount: 1, activeTurnCount: 1, worktreeCount: 0 }),
    });
    active.store.ensurePane(scope);
    active.store.pane(scope)!.thread = group;
    track(mount(GroupRemovalDialog, { props: { scope, store: active.store, thread: group }, attachTo: document.body }));
    await flushPromises();
    const buttons = document.querySelectorAll('[data-test="group-removal-delete"]');
    expect((buttons[buttons.length - 1] as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-test="group-removal-worktrees"]')?.textContent).toContain("Stop running");
  });

  it("keeps permanent Group deletion behind the orchestrator impact check", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.removeImpact": () => { throw new ThreadRpcError("unknown-rpc", 404); },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();
    expect((document.querySelector('[data-test="group-removal-delete"]') as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-test="group-removal-worktrees"]')?.textContent).toContain("Enable the Group orchestrator");
  });

  it("ignores an impact response that belongs to the previous scope", async () => {
    const group = groupThread();
    let calls = 0;
    let resolveStale: ((value: { topicCount: number; activeMemberCount: number; activeTurnCount: number; worktreeCount: number }) => void) | undefined;
    const fresh = { topicCount: 1, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 };
    const { store } = engineWith({
      "plugin.groups.removeImpact": () => {
        calls += 1;
        if (calls === 1) return new Promise((resolve) => { resolveStale = resolve as typeof resolveStale; });
        return fresh;
      },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await nextTick();
    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t2" }, thread: { ...group, id: "t2" } });
    await flushPromises();
    resolveStale?.({ topicCount: 99, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 });
    await flushPromises();
    expect(document.querySelector('[data-test="group-removal-impact"]')?.textContent).toContain("1");
    expect(document.querySelector('[data-test="group-removal-impact"]')?.textContent).not.toContain("99");
  });
});

describe("Wave 3A plugin slots", () => {
  it("renders bot.empty, bot.starters, group.members and group.round-strip from a Web plugin", async () => {
    const manifest: WebPluginManifest = {
      id: "wave3a-ui",
      name: "Wave 3A UI",
      version: "1.0.0",
      enabled: true,
      revision: 1,
      webRevision: 1,
      webAssetUrl: "/api/plugins/wave3a-ui/web/asset.js",
      rpcs: [],
    };
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest] }),
      "plugin.market.catalog": () => ({ plugins: [] }),
      "plugin.groups.roundState": () => ({ roundtable: true, rounds: 1, state: "running", members: [] }),
      "participants.list": () => ({ members: [] }),
    });
    const store = createThreadEngine(fake.client);
    const names = ["bot.empty", "bot.starters", "group.members", "group.round-strip"];
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui) {
          for (const name of names) ui.slot(name, (el) => { el.textContent = `plugin:${name}`; });
        },
      }),
    });
    await host.refresh();
    const provide = { [PLUGIN_UI_HOST_KEY]: host };
    const thread = botThread();
    const group = groupThread();
    const empty = track(mount(BotEmptyState, { props: { scope, store, thread }, global: { provide } }));
    const members = track(mount(GroupMemberPanel, { props: { scope, store, thread: group }, global: { provide } }));
    const strip = track(mount(RoundStrip, { props: { scope, store, thread: group }, global: { provide } }));
    await flushPromises();
    expect(empty.text()).toContain("plugin:bot.empty");
    expect(empty.text()).toContain("plugin:bot.starters");
    expect(members.text()).toContain("plugin:group.members");
    expect(strip.text()).toContain("plugin:group.round-strip");
    host.dispose();
  });
});

describe("UsagePopover", () => {
  it("clears its deferred outside-click listener when unmounted before the timer fires", () => {
    vi.useFakeTimers();
    const add = vi.spyOn(document, "addEventListener");
    const wrapper = mount(UsagePopover, {
      props: { usage: { contextTokens: 10, contextWindow: 100, percent: 10, eventSeq: 1, at: "2026-12-04T00:00:00.000Z" } },
    });
    wrapper.unmount();
    vi.runAllTimers();
    expect(add.mock.calls.some(([type]) => type === "pointerdown")).toBe(false);
    add.mockRestore();
    vi.useRealTimers();
  });
});

describe("GroupMemberPanel", () => {
  it("renders visual members, updates roles, stops one member through the plugin, and stops all", async () => {
    const group = groupThread({ settings: { description: "Ships releases" } });
    const lead = makeMember("t1", { id: "m1", profileId: "pf-1", role: "lead" });
    const reviewer = makeMember("t1", { id: "m2", profileId: "pf-2", role: "member", enabled: false });
    const { store, fake } = engineWith({
      "participants.list": () => ({ members: [lead, reviewer] }),
      "participants.mutate": (input) => ({ member: { ...lead, ...(input as object) } }),
      "participants.remove": () => ({ ok: true }),
      "plugin.groups.roundState": () => ({
        roundtable: true,
        rounds: 2,
        currentRound: 1,
        state: "running",
        members: [{ round: 1, memberId: "m1", name: "Ada", role: "lead", status: "running" }],
      }),
      "plugin.groups.stopMember": () => ({ cancelled: 1 }),
      "plugin.groups.stopAll": () => ({ cancelled: 2 }),
    });
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = group;
    pane.members = [lead, reviewer];
    const wrapper = track(mount(GroupMemberPanel, { props: { scope, store, thread: group } }));
    await flushPromises();

    expect(wrapper.get('[data-test="group-description"]').text()).toBe("Ships releases");
    expect(wrapper.get('[data-test="group-member-count"]').text()).toContain("2");
    expect(wrapper.get('[data-test="group-member-m2"]').classes()).toContain("disabled");
    const slot = wrapper.findAllComponents(PluginSlot).find((component) => component.props("name") === "group.members");
    expect(slot?.props("contextKey")).toContain("\"members\"");

    await wrapper.get('[data-test="group-member-role-m1"]').setValue("member");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "participants.mutate")?.input).toMatchObject({
      action: "update",
      participantId: "m1",
      role: "member",
    });

    await wrapper.get('[data-test="group-member-stop-m1"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.groups.stopMember")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      participantId: "m1",
    });

    await wrapper.get('[data-test="group-member-stop-all"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.groups.stopAll")?.input).toEqual({ instanceId: "i1", threadId: "t1" });
  });

  it("falls back to cancelling the Group run when the orchestrator plugin is disabled", async () => {
    const group = groupThread();
    const member = makeMember("t1", { id: "m1", profileId: "pf-1" });
    const { store, fake } = engineWith({
      "participants.list": () => ({ members: [member] }),
      "plugin.groups.roundState": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "plugin.groups.stopAll": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "turns.cancel": () => ({ turn: makeTurn("t1", { id: "turn-1", state: "terminal" }) }),
    });
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = group;
    pane.members = [member];
    pane.turns = [makeTurn("t1", { id: "turn-1", state: "running" })];
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1, {
        kind: "lifecycle",
        turnId: "turn-1",
        payload: { action: "turn.started" },
      }),
    });
    const wrapper = track(mount(GroupMemberPanel, { props: { scope, store, thread: group } }));
    await flushPromises();
    expect(wrapper.find('[data-test="group-member-stop-all"]').exists()).toBe(true);
    await wrapper.get('[data-test="group-member-stop-all"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "turns.cancel")?.input).toMatchObject({ runId: "turn-1" });
  });
});

describe("GroupPolicyPanel", () => {
  it("saves description, core policy and roundtable settings through the orchestrator plugin", async () => {
    const group = groupThread();
    const { store, fake } = engineWith({
      "policies.update": (input) => ({ policy: { ...makePolicy(), ...(input as object) } }),
      "policies.get": () => ({ policy: makePolicy() }),
      "plugin.groups.update": () => ({ description: "Updated", collaboration: "roundtable", rounds: 3, revision: 2 }),
      "threads.get": () => ({ thread: { ...group, revision: 2 } }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    store.pane(scope)!.policy = makePolicy();

    const wrapper = track(mount(GroupPolicyPanel, { props: { scope, store, thread: group, policy: makePolicy() } }));
    await wrapper.get('[data-test="group-policy-description"]').setValue("Updated");
    await wrapper.get('[data-test="group-policy-roundtable-toggle"]').setValue(true);
    await wrapper.get('[data-test="group-policy-rounds"]').setValue("3");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "policies.update")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      collaboration: "roundtable",
    });
    expect(fake.calls.find((call) => call.name === "plugin.groups.update")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      description: "Updated",
      roundtable: { enabled: true, rounds: 3 },
    });
  });

  it("falls back to Thread settings when the Group plugin is not available", async () => {
    const group = groupThread();
    const { store, fake } = engineWith({
      "policies.update": (input) => ({ policy: { ...makePolicy(), ...(input as object) } }),
      "plugin.groups.update": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "threads.update": () => ({ thread: group }),
      "threads.get": () => ({ thread: group }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupPolicyPanel, { props: { scope, store, thread: group, policy: makePolicy() } }));
    await wrapper.get('[data-test="group-policy-description"]').setValue("Core description");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.update")?.input).toMatchObject({
      settings: { description: "Core description", rounds: 2, roundtable: { enabled: true, rounds: 2 } },
    });
    expect(wrapper.get('[data-test="group-policy-notice"]').text()).toContain("core Thread settings");
  });
});

describe("RoundStrip", () => {
  it("shows orchestration state and member progress", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.roundState": () => ({
        roundtable: true,
        rounds: 2,
        currentRound: 2,
        state: "running",
        members: [{ participantId: "m1", name: "Ada", state: "running" }],
      }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(RoundStrip, { props: { scope, store, thread: group } }));
    await flushPromises();
    expect(wrapper.get('[data-test="round-progress"]').text()).toBe("2/2");
    expect(wrapper.get('[data-test="round-strip"]').attributes("data-state")).toBe("running");
    expect(wrapper.text()).toContain("Ada");
    expect(wrapper.findComponent(PluginSlot).props("contextKey")).toContain("\"members\"");
  });

  it("keeps a failed backend round and maps memberId/status into the live strip", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.roundState": () => ({
        roundtable: true,
        rounds: 2,
        currentRound: 1,
        state: "failed",
        turnId: "turn-1",
        members: [{ round: 1, memberId: "m1", name: "Ada", role: "lead", status: "failed" }],
      }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(RoundStrip, { props: { scope, store, thread: group } }));
    await flushPromises();
    expect(wrapper.get('[data-test="round-strip"]').attributes("data-state")).toBe("failed");
    expect(wrapper.get('[data-test="round-state-failed"]').text()).toBe("Failed");
    expect(wrapper.text()).toContain("Ada");
    expect(wrapper.get('[data-test="round-progress"]').text()).toBe("1/2");
  });

  it("derives a useful strip from trace events and ignores a stale roundState response", async () => {
    const group = groupThread();
    let resolveFirst: ((value: RoundState) => void) | undefined;
    let calls = 0;
    const { store } = engineWith({
      "plugin.groups.roundState": () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => { resolveFirst = resolve as (value: RoundState) => void; });
        }
        return { roundtable: false, rounds: 2, state: "idle", members: [] };
      },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const first = track(mount(RoundStrip, { props: { scope, store, thread: group } }));
    await nextTick();
    const stale = { roundtable: true, rounds: 9, state: "running", members: [] } as RoundState;
    await first.setProps({ scope: { instanceId: "i2", threadId: "t2" }, thread: { ...group, id: "t2" } });
    resolveFirst?.(stale);
    await flushPromises();
    expect(first.find('[data-test="round-strip"]').exists()).toBe(false);

    const fallback = track(mount(RoundStrip, {
      props: {
        scope,
        store: engineWith({
          "plugin.groups.roundState": () => { throw new ThreadRpcError("unknown-rpc", 404); },
        }).store,
        thread: group,
        events: [makeEvent("t1", 1, {
          kind: "trace",
          turnId: "turn-1",
          payload: { round: 1, rounds: 2, memberId: "Ada", status: "running" },
        })],
      },
    }));
    await flushPromises();
    expect(fallback.get('[data-test="round-progress"]').text()).toBe("1/2");
    expect(fallback.text()).toContain("Ada");
  });

  it("derives a failed round from a durable round.completed trace", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.roundState": () => { throw new ThreadRpcError("unknown-rpc", 404); },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(RoundStrip, {
      props: {
        scope,
        store,
        thread: group,
        events: [makeEvent("t1", 1, {
          kind: "trace",
          turnId: "turn-1",
          payload: { round: 1, rounds: 2, statuses: ["failed"], status: "failed" },
        })],
      },
    }));
    await flushPromises();
    expect(wrapper.get('[data-test="round-strip"]').attributes("data-state")).toBe("failed");
    expect(wrapper.get('[data-test="round-state-failed"]').text()).toBe("Failed");
    expect(wrapper.get('[data-test="round-progress"]').text()).toBe("1/2");
  });
});
