import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import TeamPartnerPicker from "../../thread/right-sidebar/tabs/TeamPartnerPicker.vue";
import { createThreadEngine } from "../../thread/store";
import type { ThreadScope } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";
import type { TeamMember } from "../../thread/team-client";
import { i18n } from "../../i18n";

const LEAD_SCOPE: ThreadScope = { instanceId: "i1", threadId: "lead-1" };
const THREADS = [
  makeThread({ id: "bot-1", kind: "direct", title: "Support Bot", executionDriver: "codex" }),
  makeThread({ id: "grp-1", kind: "group", title: "Ops Group" }),
  makeThread({ id: "topic-1", kind: "topic", title: "Ops Topic" }),
  makeThread({ id: "sess-1", kind: "session", title: "Fix tests" }),
  makeThread({ id: "lead-1", kind: "session", title: "Lead" }),
  makeThread({ id: "arch-1", kind: "session", title: "Archived", status: "archived" }),
];

const EXISTING: TeamMember = {
  id: "existing",
  instanceId: "i1",
  leadThreadId: "lead-1",
  memberThreadId: "bot-1",
  kind: "partner",
  label: "Support Bot",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function setup(attachHandler?: (input: unknown) => unknown) {
  const fake = fakeClient({
    "threads.list": (input) => {
      const { kind } = input as { kind: string };
      return { items: THREADS.filter((thread) => thread.kind === kind) };
    },
    "team.members.attach": attachHandler ?? ((input) => {
      const { memberThreadId, label } = input as { memberThreadId: string; label: string };
      return {
        member: {
          id: "new-member",
          instanceId: "i1",
          leadThreadId: "lead-1",
          memberThreadId,
          kind: "partner",
          label,
          createdAt: "",
          updatedAt: "",
        },
        alreadyMember: false,
      };
    }),
  });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

function mountPicker(store: ReturnType<typeof createThreadEngine>, members: TeamMember[] = [EXISTING]) {
  return mount(TeamPartnerPicker, {
    attachTo: document.body,
    props: { store, scope: LEAD_SCOPE, locale: "en", members },
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("TeamPartnerPicker", () => {
  it("lists only supported Bot and session candidates, excludes the Lead and archived threads, and marks existing members", async () => {
    const { fake, store } = setup();
    const wrapper = mountPicker(store);
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "threads.list").map((call) => (call.input as { kind: string }).kind).sort())
      .toEqual(["direct", "session"]);
    expect(wrapper.get('[data-test="team-partner-title"]').text()).toBe("Add an existing partner");
    expect(document.activeElement).toBe(wrapper.get('[data-test="team-partner-search"]').element);
    const partners = wrapper.get('[data-test="team-partner-group-partners"]');
    expect(partners.findAll('[role="option"]').map((option) => option.text())).toEqual([
      expect.stringContaining("Support Bot"),
    ]);
    const sessions = wrapper.get('[data-test="team-partner-group-sessions"]');
    expect(sessions.findAll('[role="option"]').map((option) => option.text())).toEqual([
      expect.stringContaining("Fix tests"),
    ]);
    expect(wrapper.find('[data-test="team-partner-option-lead-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-option-arch-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-option-grp-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-option-topic-1"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="team-partner-option-bot-1"]').text()).toContain("Bot · Idle");
    expect(wrapper.get('[data-test="team-partner-option-bot-1"] [data-test="team-partner-member-badge"]').text()).toBe("In team");
    expect(wrapper.get('[data-test="team-partner-option-bot-1"] [data-test="team-partner-option-status"]').attributes("data-state")).toBe("idle");
    wrapper.unmount();
  });

  it("hides its own header and close control when embedded under an outer title, while Escape still closes", async () => {
    const { store } = setup();
    const wrapper = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store, scope: LEAD_SCOPE, locale: "en", members: [], showHeader: false },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="team-partner-title"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-close"]').exists()).toBe(false);
    const search = wrapper.get('[data-test="team-partner-search"]');
    expect(document.activeElement).toBe(search.element);
    await search.trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });

  it("filters by name or id and shows the empty note", async () => {
    const { store } = setup();
    const wrapper = mountPicker(store);
    await flushPromises();
    const search = wrapper.get('[data-test="team-partner-search"]');
    await search.setValue("support");
    expect(wrapper.find('[data-test="team-partner-option-bot-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-partner-option-sess-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-group-sessions"]').exists()).toBe(false);
    await search.setValue("sess-1");
    expect(wrapper.find('[data-test="team-partner-option-sess-1"]').exists()).toBe(true);
    await search.setValue("nothing matches");
    expect(wrapper.get('[data-test="team-partner-empty"]').text()).toBe("No matching Bots or conversations.");
    wrapper.unmount();
  });

  it("activates an existing member without re-attaching", async () => {
    const { fake, store } = setup();
    const wrapper = mountPicker(store);
    await flushPromises();
    await wrapper.get('[data-test="team-partner-option-bot-1"]').trigger("click");
    expect(wrapper.emitted("activate")?.[0]?.[0]).toMatchObject({
      member: { memberThreadId: "bot-1" },
      thread: { id: "bot-1" },
    });
    expect(wrapper.emitted("attached")).toBeUndefined();
    expect(fake.calls.some((call) => call.name === "team.members.attach")).toBe(false);
    wrapper.unmount();
  });

  it("attaches a new thread with its title as label and reports already-member responses as activate", async () => {
    const { fake, store } = setup();
    const wrapper = mountPicker(store);
    await flushPromises();
    await wrapper.get('[data-test="team-partner-option-sess-1"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "team.members.attach")?.input).toEqual({
      instanceId: "i1",
      leadThreadId: "lead-1",
      memberThreadId: "sess-1",
      label: "Fix tests",
    });
    expect(wrapper.emitted("attached")?.[0]?.[0]).toMatchObject({
      member: { memberThreadId: "sess-1", label: "Fix tests" },
      thread: { id: "sess-1" },
      alreadyMember: false,
    });
    wrapper.unmount();

    const already = setup((input) => {
      const { memberThreadId, label } = input as { memberThreadId: string; label: string };
      return {
        member: { ...EXISTING, id: "existing-2", memberThreadId, label },
        alreadyMember: true,
      };
    });
    const second = mountPicker(already.store);
    await flushPromises();
    await second.get('[data-test="team-partner-option-sess-1"]').trigger("click");
    await flushPromises();
    expect(second.emitted("attached")).toBeUndefined();
    expect(second.emitted("activate")?.[0]?.[0]).toMatchObject({ member: { memberThreadId: "sess-1" } });
    second.unmount();
  });

  it("surfaces attach failures without closing", async () => {
    const { store } = setup(() => {
      throw new Error("permission denied");
    });
    const wrapper = mountPicker(store);
    await flushPromises();
    await wrapper.get('[data-test="team-partner-option-sess-1"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="team-partner-error"]').text()).toContain("Could not add this partner.");
    expect(wrapper.get('[data-test="team-partner-error"]').text()).toContain("permission denied");
    expect(wrapper.emitted("attached")).toBeUndefined();
    wrapper.unmount();
  });

  it("starts a fresh load and drops old candidates when the scope instance changes mid-load", async () => {
    const pending = new Map<string, Array<{ kind: string; resolve: (value: unknown) => void }>>();
    const fake = fakeClient({
      "threads.list": (input) => new Promise((resolve) => {
        const { instanceId, kind } = input as { instanceId: string; kind: string };
        const list = pending.get(instanceId) ?? [];
        list.push({ kind, resolve });
        pending.set(instanceId, list);
      }),
      "team.members.attach": () => ({ alreadyMember: false, member: EXISTING }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(TeamPartnerPicker, {
      attachTo: document.body,
      props: { store, scope: { instanceId: "i1", threadId: "lead-1" }, locale: "en", members: [] },
    });
    await nextTick();
    expect(pending.get("i1")).toHaveLength(2);
    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "lead-2" } });
    await nextTick();
    expect(wrapper.find('[data-test="team-partner-option-old-1"]').exists()).toBe(false);
    expect(pending.get("i2")).toHaveLength(2);
    for (const entry of pending.get("i1") ?? []) {
      entry.resolve({ items: [makeThread({ id: "old-1", kind: entry.kind as never, title: "Old" })] });
    }
    await flushPromises();
    expect(wrapper.find('[data-test="team-partner-option-old-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-loading"]').exists()).toBe(true);
    for (const entry of pending.get("i2") ?? []) {
      entry.resolve({ items: [makeThread({ id: "new-1", kind: entry.kind as never, title: "New" })] });
    }
    await flushPromises();
    expect(wrapper.find('[data-test="team-partner-option-new-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="team-partner-option-old-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="team-partner-loading"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("discards a late attach result after the scope changes without emitting for the new scope", async () => {
    for (const alreadyMember of [false, true]) {
      let resolveAttach!: (value: unknown) => void;
      const fake = fakeClient({
        "threads.list": (input) => {
          const { kind } = input as { kind: string };
          return {
            items: kind === "session" ? [makeThread({ id: "sess-1", kind: "session", title: "Fix tests" })] : [],
          };
        },
        "team.members.attach": () => new Promise((resolve) => { resolveAttach = resolve; }),
      });
      const store = createThreadEngine(fake.client);
      const wrapper = mount(TeamPartnerPicker, {
        attachTo: document.body,
        props: { store, scope: { instanceId: "i1", threadId: "lead-1" }, locale: "en", members: [] },
      });
      await flushPromises();
      await wrapper.get('[data-test="team-partner-option-sess-1"]').trigger("click");
      await nextTick();
      expect(resolveAttach).toBeTypeOf("function");
      await wrapper.setProps({ scope: { instanceId: "i2", threadId: "lead-2" } });
      await flushPromises();
      resolveAttach({
        alreadyMember,
        member: { ...EXISTING, instanceId: "i1", leadThreadId: "lead-1", memberThreadId: "sess-1", label: "Fix tests" },
      });
      await flushPromises();
      expect(wrapper.emitted("attached")).toBeUndefined();
      expect(wrapper.emitted("activate")).toBeUndefined();
      expect(wrapper.find('[data-test="team-partner-error"]').exists()).toBe(false);
      wrapper.unmount();
    }
  });

  it("supports arrow/Home/End focus, Enter selection and Escape close", async () => {
    const { fake, store } = setup();
    const wrapper = mountPicker(store);
    await flushPromises();
    const search = wrapper.get('[data-test="team-partner-search"]');
    await search.trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    const sess = wrapper.get('[data-test="team-partner-option-sess-1"]');
    expect(document.activeElement).toBe(sess.element);
    expect(sess.attributes("aria-selected")).toBe("true");
    await sess.trigger("keydown", { key: "End" });
    await nextTick();
    expect(document.activeElement).toBe(sess.element);
    await sess.trigger("keydown", { key: "Home" });
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-test="team-partner-option-bot-1"]').element);
    await wrapper.get('[data-test="team-partner-option-bot-1"]').trigger("keydown", { key: "ArrowUp" });
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-test="team-partner-option-sess-1"]').element);
    await wrapper.get('[data-test="team-partner-option-sess-1"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "team.members.attach")?.input).toMatchObject({ memberThreadId: "sess-1" });
    expect(wrapper.emitted("attached")).toHaveLength(1);

    await search.trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });

  it("selects the active row on Enter from the search input and closes from the X button", async () => {
    const { fake, store } = setup();
    const wrapper = mountPicker(store);
    await flushPromises();
    const search = wrapper.get('[data-test="team-partner-search"]');
    await search.trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    // ArrowDown moves focus to the second option; return to the input to test input-Enter selection.
    (search.element as HTMLInputElement).focus();
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "team.members.attach")?.input).toMatchObject({ memberThreadId: "sess-1" });
    await wrapper.get('[data-test="team-partner-close"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });
});
