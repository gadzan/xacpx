import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import GroupMemberPanel from "../../components/GroupMemberPanel.vue";
import GroupPolicyPanel from "../../components/GroupPolicyPanel.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
import { confirm } from "../../lib/use-confirm";
import { fakeClient, makeMember, makePolicy, makeThread } from "./helpers";

vi.mock("../../lib/use-confirm", () => ({
  confirm: vi.fn().mockResolvedValue(true),
}));

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function groupThread(id = "t1", overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id,
    kind: "group",
    title: id === "t1" ? "Review crew" : "Release crew",
    workspaceId: "w1",
    settings: { description: id === "t1" ? "Review the diff" : "Ship the release", roundtable: { enabled: true, rounds: 2 } },
    ...overrides,
  });
}

function engineWith(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

beforeEach(() => {
  wrappers.splice(0);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
});

describe("Group member cards", () => {
  it("searches by name, role and agent, reports live counts and keeps a friendly empty state", async () => {
    const ada = makeThread({ id: "bot-ada", kind: "direct", title: "Ada", profileId: "pf-1", executionDriver: "codex" });
    const lin = makeThread({ id: "bot-lin", kind: "direct", title: "Lin", profileId: "pf-2", executionDriver: "claude" });
    const group = groupThread();
    const { store } = engineWith({
      "threads.list": () => ({ items: [ada, lin], nextCursor: null }),
      "participants.list": () => ({
        members: [
          makeMember("t1", { id: "m1", profileId: "pf-1", role: "lead" }),
          makeMember("t1", { id: "m2", profileId: "pf-2", role: "observer", enabled: false }),
        ],
      }),
      "plugin.groups.roundState": () => ({ roundtable: true, rounds: 2, state: "running", members: [{ participantId: "m1", state: "running" }] }),
    });
    await store.loadThreads({ instanceId: "i1", kind: "direct", limit: 100 });
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = group;
    pane.members = [
      makeMember("t1", { id: "m1", profileId: "pf-1", role: "lead" }),
      makeMember("t1", { id: "m2", profileId: "pf-2", role: "observer", enabled: false }),
    ];
    const wrapper = track(mount(GroupMemberPanel, { props: { scope, store, thread: group, locale: "en" } }));
    await flushPromises();

    expect(wrapper.get('[data-test="group-member-stats"]').text()).toContain("2 members");
    expect(wrapper.get('[data-test="group-member-running"]').text()).toContain("1 running");
    expect(wrapper.get('[data-test="group-member-disabled-count"]').text()).toContain("1 disabled");
    expect(wrapper.get('[data-test="group-member-m1"]').text()).toContain("codex");
    expect(wrapper.get('[data-test="group-member-m1"]').text()).toContain("Running");
    expect(wrapper.get('[data-test="group-member-m2"]').text()).toContain("claude");

    await wrapper.get('[data-test="group-member-search"]').setValue("ada");
    expect(wrapper.find('[data-test="group-member-m1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="group-member-m2"]').exists()).toBe(false);

    await wrapper.get('[data-test="group-member-search"]').setValue("observer");
    expect(wrapper.find('[data-test="group-member-m1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="group-member-m2"]').exists()).toBe(true);

    await wrapper.get('[data-test="group-member-search"]').setValue("claude");
    expect(wrapper.find('[data-test="group-member-m2"]').exists()).toBe(true);

    await wrapper.get('[data-test="group-member-search"]').setValue("nobody");
    expect(wrapper.get('[data-test="group-member-no-results"]').text()).toContain("nobody");
    expect(wrapper.find('[data-test="group-member-m1"]').exists()).toBe(false);

    await wrapper.get('[data-test="group-member-search-clear"]').trigger("click");
    expect(wrapper.findAll('[data-test^="group-member-m"]')).toHaveLength(2);
  });

  it("keeps add, enable and remove working with the existing anchors", async () => {
    const group = groupThread();
    const lead = makeMember("t1", { id: "m1", profileId: "pf-1", role: "lead" });
    const reviewer = makeMember("t1", { id: "m2", profileId: "pf-2", role: "member", enabled: false });
    const { store, fake } = engineWith({
      "participants.list": () => ({ members: [lead, reviewer] }),
      "participants.mutate": (input) => ({ member: { ...reviewer, ...(input as object) } }),
      "participants.remove": () => ({ ok: true }),
      "plugin.groups.roundState": () => ({ roundtable: false, rounds: 2, state: "idle", members: [] }),
    });
    store.ensurePane(scope);
    const pane = store.pane(scope)!;
    pane.thread = group;
    pane.members = [lead, reviewer];
    const wrapper = track(mount(GroupMemberPanel, { props: { scope, store, thread: group, locale: "en" } }));
    await flushPromises();

    expect(wrapper.find('[data-test="group-member-add-open"]').exists()).toBe(true);
    // Ready members stay quiet; only running and disabled states carry a marker dot.
    expect(wrapper.find('[data-test="group-member-m1"] .group-member-presence-dot').exists()).toBe(false);
    expect(wrapper.get('[data-test="group-member-m2"] .group-member-presence-dot').classes()).toContain("is-off");
    await wrapper.get('[data-test="group-member-enable-m2"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "participants.mutate")?.input).toMatchObject({
      action: "update",
      participantId: "m2",
      enabled: true,
    });

    await wrapper.get('[data-test="group-member-remove-m1"]').trigger("click");
    await flushPromises();
    expect(confirm).toHaveBeenCalled();
    expect(fake.calls.find((call) => call.name === "participants.remove")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      participantId: "m1",
    });
  });

  it("shows the empty state when a Group has no members", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "participants.list": () => ({ members: [] }),
      "plugin.groups.roundState": () => ({ roundtable: false, rounds: 2, state: "idle", members: [] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupMemberPanel, { props: { scope, store, thread: group, locale: "en" } }));
    await flushPromises();
    expect(wrapper.get('[data-test="group-member-empty"]').text()).toContain("No members yet");
  });
});

function policyEngine(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "policies.update": (input) => ({ policy: { ...makePolicy(), ...(input as object) } }),
    "policies.get": () => ({ policy: makePolicy() }),
    "threads.get": (input) => ({ thread: groupThread((input as { threadId?: string }).threadId === "t2" ? "t2" : "t1") }),
    "plugin.groups.update": () => ({ revision: 2 }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  store.pane(scope)!.thread = groupThread();
  store.pane(scope)!.policy = makePolicy();
  return { fake, store };
}

function mountPolicy(store: ReturnType<typeof policyEngine>["store"], thread = groupThread()) {
  return track(mount(GroupPolicyPanel, {
    props: { scope, store, thread, policy: makePolicy(), locale: "en" },
  }));
}

describe("Group policy autosave", () => {
  it("debounces the description through IME and saves it through the group plugin", async () => {
    vi.useFakeTimers();
    const { store, fake } = policyEngine();
    const wrapper = mountPolicy(store);

    await wrapper.get('[data-test="group-policy-description"]').trigger("compositionstart");
    await wrapper.get('[data-test="group-policy-description"]').setValue("新的简介");
    await vi.advanceTimersByTimeAsync(1200);
    expect(fake.calls.some((call) => call.name === "plugin.groups.update")).toBe(false);

    await wrapper.get('[data-test="group-policy-description"]').trigger("compositionend");
    await vi.advanceTimersByTimeAsync(599);
    expect(fake.calls.some((call) => call.name === "plugin.groups.update")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await nextTick();
    const update = fake.calls.find((call) => call.name === "plugin.groups.update");
    expect(update?.input).toMatchObject({ instanceId: "i1", threadId: "t1", description: "新的简介" });
    expect(update?.input).not.toHaveProperty("members");
    expect(wrapper.get('[data-test="group-policy-save-status"]').text()).toContain("Saved");
  });

  it("saves routing changes immediately and keeps the save status visible", async () => {
    vi.useFakeTimers();
    const { store, fake } = policyEngine();
    const wrapper = mountPolicy(store);
    expect(wrapper.get('[data-test="group-policy-save-status"]').text()).toContain("save automatically");

    await wrapper.get('[data-test="group-policy-routing"]').setValue("automatic");
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(fake.calls.find((call) => call.name === "policies.update")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      routing: "automatic",
    });
    expect(wrapper.get('[data-test="group-policy-save-status"]').text()).toContain("Saved");
  });

  it("shows a retry action after a failed save and succeeds on retry", async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const { store } = policyEngine({
      "plugin.groups.update": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("group update failed");
        return { revision: 2 };
      },
    });
    const wrapper = mountPolicy(store);
    await wrapper.get('[data-test="group-policy-description"]').setValue("Retry me");
    await vi.advanceTimersByTimeAsync(600);
    await nextTick();
    expect(wrapper.get('[data-test="group-policy-save-status"]').text()).toContain("Save failed");
    expect(wrapper.get('[data-test="group-policy-error"]').text()).toContain("group update failed");

    await wrapper.get('[data-test="group-policy-save-retry"]').trigger("click");
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(attempts).toBe(2);
    expect(wrapper.get('[data-test="group-policy-save-status"]').text()).toContain("Saved");
  });

  it("keeps the old scope when a draft is pending across a scope switch", async () => {
    const { store, fake } = policyEngine();
    const wrapper = mountPolicy(store);
    await wrapper.get('[data-test="group-policy-description"]').setValue("Old group edit");

    const nextThread = groupThread("t2");
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" }, thread: nextThread, policy: makePolicy() });
    await flushPromises();

    const update = fake.calls.find((call) => call.name === "plugin.groups.update");
    expect(update?.input).toMatchObject({ threadId: "t1", description: "Old group edit" });
    expect(fake.calls.filter((call) => call.name === "plugin.groups.update").every((call) => (call.input as { threadId?: string }).threadId === "t1")).toBe(true);
    expect(wrapper.attributes("data-draft-thread-id")).toBe("t2");
  });

  it("flushes a pending draft to the old scope on unmount", async () => {
    const { store, fake } = policyEngine();
    const wrapper = mount(GroupPolicyPanel, {
      props: { scope, store, thread: groupThread(), policy: makePolicy(), locale: "en" },
    });
    await wrapper.get('[data-test="group-policy-description"]').setValue("Save before close");
    wrapper.unmount();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.groups.update")?.input).toMatchObject({
      threadId: "t1",
      description: "Save before close",
    });
  });

  it("falls back to core Thread settings when the orchestrator plugin is unavailable", async () => {
    vi.useFakeTimers();
    const { store, fake } = policyEngine({
      "plugin.groups.update": () => { throw new ThreadRpcError("unknown-rpc", 404); },
      "threads.update": () => ({ thread: groupThread() }),
    });
    const wrapper = mountPolicy(store);
    await wrapper.get('[data-test="group-policy-description"]').setValue("Core description");
    await vi.advanceTimersByTimeAsync(600);
    await nextTick();
    expect(fake.calls.find((call) => call.name === "threads.update")?.input).toMatchObject({
      settings: { description: "Core description", rounds: 2, roundtable: { enabled: true, rounds: 2 } },
    });
    expect(wrapper.get('[data-test="group-policy-notice"]').text()).toContain("core Thread settings");
  });
});
