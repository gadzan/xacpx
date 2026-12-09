import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotAvatarEditor from "../../components/BotAvatarEditor.vue";
import BotEditPanel from "../../components/BotEditPanel.vue";
import {
  BOT_AVATAR_COLORS,
  BOT_AVATAR_EXPRESSIONS,
  BOT_AVATAR_SHAPES,
  type CharacterAvatarConfig,
} from "../../lib/bot-avatar/types";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient, makeThread, makeWorkspace } from "./helpers";

interface PanelOptions {
  handlers?: Record<string, (input: unknown) => unknown>;
  thread?: Thread;
  locale?: string;
}

function botThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "direct",
    title: "Helper Bot",
    profileId: "pf-1",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

function memoryEntry(title: string) {
  return {
    filename: `${title}.md`,
    type: "user",
    title,
    preview: `${title} preview`,
    updatedAt: "2026-12-09T00:00:00.000Z",
  };
}

function automationJob(id: string, enabled: boolean, threadId = "t1") {
  return {
    id,
    name: id,
    threadId,
    text: "Run the scheduled check",
    trigger: { type: "cron", expression: "0 9 * * *" },
    nextRunAt: 1_800_000_000_000,
    enabled,
  };
}

function mountPanel(options: PanelOptions = {}) {
  const thread = options.thread ?? botThread();
  const scope = { instanceId: "i1", threadId: thread.id };
  const handlers: Record<string, (input: unknown) => unknown> = {
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true }] }),
    "runtime.models.get": () => ({ models: [{ modelId: "gpt-5", name: "GPT-5" }] }),
    "runtime.capabilities.get": () => ({
      models: [],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.memory.list": () => ({ threadId: thread.id, enabled: true, aboutMe: "", entries: [] }),
    "plugin.scheduler.list": () => ({ jobs: [] }),
    "threads.get": () => ({ thread }),
    ...options.handlers,
  };
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.ensurePane(scope);
  store.pane(scope)!.thread = thread;
  const wrapper = mount(BotEditPanel, {
    props: {
      scope,
      store,
      thread,
      ...(options.locale ? { locale: options.locale } : {}),
    },
  });
  return { fake, store, wrapper, thread, scope };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Bot settings live summaries", () => {
  it("counts this Bot's memories and active automations on the home rows", async () => {
    const { wrapper } = mountPanel({
      handlers: {
        "plugin.memory.list": () => ({
          threadId: "t1",
          enabled: true,
          aboutMe: "",
          entries: [memoryEntry("one"), memoryEntry("two"), memoryEntry("three")],
        }),
        "plugin.scheduler.list": () => ({
          jobs: [
            automationJob("a", true),
            automationJob("b", false),
            automationJob("c", true),
            automationJob("other-bot", true, "t2"),
          ],
        }),
      },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("3 memories");
    expect(wrapper.get('[data-test="bot-settings-nav-automations"]').text()).toContain("2 active / 3 total");
    expect(wrapper.find('[data-test="bot-edit-error"]').exists()).toBe(false);
  });

  it("marks paused memory and renders the Chinese summary copy", async () => {
    const { wrapper } = mountPanel({
      locale: "zh-CN",
      handlers: {
        "plugin.memory.list": () => ({
          threadId: "t1",
          enabled: false,
          aboutMe: "",
          entries: [memoryEntry("one"), memoryEntry("two")],
        }),
        "plugin.scheduler.list": () => ({ jobs: [{ id: "a", threadId: "t1", enabled: true }] }),
      },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("已停用 · 2 条记忆");
    expect(wrapper.get('[data-test="bot-settings-nav-automations"]').text()).toContain("1 项启用 / 共 1 项");
  });

  it("distinguishes a dedicated workspace from an unassigned one", async () => {
    const dedicated = mountPanel({
      thread: botThread({
        settings: {
          botWorkspace: { managed: true, name: "bots/helper" },
          linkedWorkspaces: ["w2", "w3"],
        },
      }),
    });
    await flushPromises();
    expect(dedicated.wrapper.get('[data-test="bot-settings-nav-workspace"]').text()).toContain("Private workspace · 2 linked projects");

    const shared = mountPanel({
      locale: "zh-CN",
      thread: botThread({ settings: { linkedWorkspaces: [] } }),
    });
    await flushPromises();
    expect(shared.wrapper.get('[data-test="bot-settings-nav-workspace"]').text()).toContain("未分配专属工作区 · 暂无关联项目");
  });

  it("falls back to the existing copy silently when the plugins are unavailable", async () => {
    const { wrapper } = mountPanel({
      handlers: {
        "plugin.memory.list": () => { throw new Error("unknown-rpc"); },
        "plugin.scheduler.list": () => { throw new Error("unknown-rpc"); },
      },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("About you and long-term notes for this Bot");
    expect(wrapper.get('[data-test="bot-settings-nav-automations"]').text()).toContain("Schedule work for this Bot");
    expect(wrapper.find('[data-test="bot-edit-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="bot-settings-save-status"]').text()).toBe("");
  });

  it("ignores late summary responses from the Bot it just left", async () => {
    const first = deferred<{ enabled: boolean; entries: unknown[] }>();
    const second = deferred<{ enabled: boolean; entries: unknown[] }>();
    const botA = botThread({ id: "t1", title: "Bot A" });
    const botB = botThread({ id: "t2", title: "Bot B", profileId: "pf-2" });
    const { store, wrapper } = mountPanel({
      thread: botA,
      handlers: {
        "plugin.memory.list": (input) => (input as { threadId?: string }).threadId === "t1" ? first.promise : second.promise,
        "plugin.scheduler.list": () => ({ jobs: [] }),
      },
    });
    await flushPromises();
    store.ensurePane({ instanceId: "i1", threadId: "t2" });
    store.pane({ instanceId: "i1", threadId: "t2" })!.thread = botB;
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" }, thread: botB });
    await flushPromises();

    second.resolve({ enabled: true, entries: [memoryEntry("new-one"), memoryEntry("new-two")] });
    await flushPromises();
    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("2 memories");

    first.resolve({ enabled: true, entries: Array.from({ length: 9 }, (_, index) => memoryEntry(`old-${index}`)) });
    await flushPromises();
    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("2 memories");
    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).not.toContain("9 memories");
  });

  it("refreshes the corresponding summary after returning from a subpage", async () => {
    let memories = [memoryEntry("one"), memoryEntry("two")];
    let jobs = [automationJob("a", true), automationJob("b", false)];
    const { wrapper } = mountPanel({
      handlers: {
        "plugin.memory.list": () => ({ threadId: "t1", enabled: true, aboutMe: "", entries: memories }),
        "plugin.scheduler.list": () => ({ jobs }),
      },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("2 memories");
    expect(wrapper.get('[data-test="bot-settings-nav-automations"]').text()).toContain("1 active / 2 total");

    await wrapper.get('[data-test="bot-settings-nav-memory"]').trigger("click");
    await flushPromises();
    memories = [memoryEntry("one"), memoryEntry("two"), memoryEntry("three")];
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="bot-settings-nav-memory"]').text()).toContain("3 memories");

    await wrapper.get('[data-test="bot-settings-nav-automations"]').trigger("click");
    await flushPromises();
    jobs = [automationJob("a", true), automationJob("b", true), automationJob("c", false)];
    await wrapper.get('[data-test="bot-settings-back"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="bot-settings-nav-automations"]').text()).toContain("2 active / 3 total");
  });
});

describe("Bot avatar editor randomize", () => {
  it("never repeats the current character and keeps the motion preference", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const current: CharacterAvatarConfig = {
      version: 1,
      kind: "character",
      shape: "cercle",
      color: "encre",
      expression: "neutre",
      motion: "off",
    };
    const wrapper = mount(BotAvatarEditor, { props: { modelValue: current } });
    expect(wrapper.find('[data-test="avatar-randomize"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="avatar-reset"]').exists()).toBe(true);

    await wrapper.get('[data-test="avatar-randomize"]').trigger("click");
    const emitted = wrapper.emitted("update:modelValue")?.at(-1)?.[0] as CharacterAvatarConfig;
    expect(emitted).toMatchObject({ version: 1, kind: "character", motion: "off" });
    expect(BOT_AVATAR_SHAPES).toContain(emitted.shape);
    expect(BOT_AVATAR_COLORS).toContain(emitted.color);
    expect(BOT_AVATAR_EXPRESSIONS).toContain(emitted.expression);
    expect(`${emitted.shape}|${emitted.color}|${emitted.expression}`).not.toBe("cercle|encre|neutre");

    await wrapper.get('[data-test="avatar-reset"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")?.at(-1)?.[0]).toBeUndefined();
  });
});
