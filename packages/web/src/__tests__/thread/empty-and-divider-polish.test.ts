import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import EmptySessionState from "../../components/EmptySessionState.vue";
import AgentSwitchDivider from "../../components/AgentSwitchDivider.vue";
import BotEmptyState from "../../components/BotEmptyState.vue";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import { fakeClient, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function emptyStore() {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [] }),
  });
  return createThreadEngine(fake.client);
}

function botThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "direct",
    title: "Helper Bot",
    executionDriver: "codex",
    settings: { starterPrompts: ["Review the diff", "Plan it"] },
    ...overrides,
  });
}

function botStore() {
  const fake = fakeClient({});
  return createThreadEngine(fake.client);
}

beforeEach(() => {
  i18n.global.locale.value = "en";
});

afterEach(() => {
  vi.useRealTimers();
  i18n.global.locale.value = "en";
});

describe("EmptySessionState shortcuts", () => {
  it("adds localized command and switch keycaps without moving the existing anchors", () => {
    const store = emptyStore();
    const en = mount(EmptySessionState, { props: { store } });
    expect(en.get('[data-test="empty-shortcut-commands"]').text()).toContain("/");
    expect(en.get('[data-test="empty-shortcut-commands"]').text()).toContain("Commands");
    expect(en.get('[data-test="empty-shortcut-switch"]').text()).toContain("⌘K");
    expect(en.get('[data-test="empty-shortcut-switch"]').text()).toContain("Switch threads");
    expect(en.findAll('[data-test="empty-create-session"]')).toHaveLength(1);
    expect(en.findAll('[data-test="recent-thread"]')).toHaveLength(0);

    const zh = mount(EmptySessionState, { props: { store, locale: "zh" } });
    expect(zh.get('[data-test="empty-shortcut-commands"]').text()).toContain("命令");
    expect(zh.get('[data-test="empty-shortcut-switch"]').text()).toContain("切换会话");
    expect(zh.get('[data-test="empty-state-title"]').text()).toBe("从这里继续你的工作");
  });
});

describe("AgentSwitchDivider semantic capsules", () => {
  it("renders agent, model, effort and machine segments with full tooltips", () => {
    const longModel = "claude-sonnet-4-5-20250929";
    const longMachine = "Remote Mac Studio in the lab";
    const wrapper = mount(AgentSwitchDivider, {
      props: {
        ownerInstanceId: "local",
        instanceName: (id) => id === "remote-1" ? longMachine : "Local machine",
        from: { agent: "codex", model: "gpt-5" },
        to: {
          agent: "claude",
          model: longModel,
          effort: "max",
          executionInstanceId: "remote-1",
        },
        compact: true,
      },
    });

    const to = wrapper.get('[data-test="agent-switch-to"]');
    const pills = to.findAll(".agent-switch-pill");
    expect(pills).toHaveLength(4);
    expect(to.findAll('[data-test="agent-icon"]')).toHaveLength(1);
    expect(to.get(".agent-switch-pill.is-machine").attributes("title")).toBe(longMachine);
    expect(to.get(".agent-switch-pill.is-model").attributes("title")).toBe(longModel);
    expect(to.get(".agent-switch-pill.is-effort").attributes("title")).toBe("max");
    expect(to.get(".agent-switch-pill.is-agent").text()).toContain("claude");
    expect(to.attributes("title")).toContain(longModel);
    expect(to.attributes("title")).toContain(longMachine);
    expect(to.text()).toContain("claude");
    expect(to.text()).toContain("max");
    expect(wrapper.get('[data-test="timeline-agent-switch"]').classes()).toContain("is-compact");

    const from = wrapper.get('[data-test="agent-switch-from"]');
    expect(from.text()).toContain("codex");
    expect(from.text()).toContain("gpt-5");
    expect(from.findAll('[data-test="agent-icon"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="agent-icon"]')).toHaveLength(2);
  });

  it("keeps the message divider id and omits the arrow when there is no previous target", () => {
    const wrapper = mount(AgentSwitchDivider, {
      props: { to: { agent: "codex", model: "gpt-5", effort: "high" } },
    });
    expect(wrapper.find('[data-test="msg-agent-switch"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-switch-from"]').exists()).toBe(false);
    expect(wrapper.find(".agent-switch-arrow").exists()).toBe(false);
    expect(wrapper.get('[data-test="agent-switch-to"]').text()).toContain("codex");
    expect(wrapper.get('[data-test="agent-switch-to"]').text()).toContain("gpt-5");
    expect(wrapper.get('[data-test="agent-switch-to"]').text()).toContain("high");
  });
});

describe("BotEmptyState starter lock hygiene", () => {
  it("resets the lock when the visible scope switches threads", async () => {
    vi.useFakeTimers();
    const store = botStore();
    const wrapper = mount(BotEmptyState, { props: { scope, store, thread: botThread() } });
    await flushPromises();

    await wrapper.findAll('button[data-test^="bot-starter-"]')[0]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(1);
    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(true);

    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      thread: botThread({ id: "t2", title: "Second Bot" }),
    });
    await nextTick();

    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(false);
    const nextStarters = wrapper.findAll('button[data-test^="bot-starter-"]');
    expect(nextStarters[0]!.attributes("disabled")).toBeUndefined();
    await nextStarters[0]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(2);
  });

  it("shows an explicit busy label and disables every starter while one is sending", async () => {
    const wrapper = mount(BotEmptyState, {
      props: { scope, store: botStore(), thread: botThread(), locale: "zh" },
    });
    await flushPromises();

    const starters = wrapper.findAll('button[data-test^="bot-starter-"]');
    await starters[0]!.trigger("click");
    await nextTick();

    expect(wrapper.get('[data-test="bot-starter-busy"]').text()).toBe("发送中…");
    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(true);
    expect(starters[0]!.attributes("aria-busy")).toBe("true");
    for (const starter of starters) expect(starter.attributes("disabled")).toBeDefined();
    await starters[1]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(1);
  });

  it("clears the busy lock when the Bot becomes disabled and allows a retry after re-enabling", async () => {
    vi.useFakeTimers();
    const wrapper = mount(BotEmptyState, { props: { scope, store: botStore(), thread: botThread() } });
    await flushPromises();

    const starters = wrapper.findAll('button[data-test^="bot-starter-"]');
    await starters[0]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(1);
    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(true);

    await wrapper.setProps({ disabled: true });
    await nextTick();
    expect(wrapper.find('[data-test="bot-starter-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bot-starter-busy"]').exists()).toBe(false);
    expect(starters[0]!.attributes("disabled")).toBeDefined();

    await wrapper.setProps({ disabled: false });
    await nextTick();
    expect(starters[0]!.attributes("disabled")).toBeUndefined();
    await starters[0]!.trigger("click");
    expect(wrapper.emitted("starter")).toHaveLength(2);
  });

  it("drops a lock timer on unmount instead of leaving a late callback behind", async () => {
    vi.useFakeTimers();
    const wrapper = mount(BotEmptyState, { props: { scope, store: botStore(), thread: botThread() } });
    await flushPromises();

    const before = vi.getTimerCount();
    await wrapper.findAll('button[data-test^="bot-starter-"]')[0]!.trigger("click");
    const during = vi.getTimerCount();
    expect(during).toBeGreaterThan(before);
    wrapper.unmount();
    expect(vi.getTimerCount()).toBeLessThan(during);
  });
});
