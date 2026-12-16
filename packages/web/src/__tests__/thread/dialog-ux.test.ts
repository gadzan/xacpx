import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import BotAvatar from "../../components/BotAvatar.vue";
import BotAvatarEditor from "../../components/BotAvatarEditor.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";
import {
  fakeClient,
  makeMember,
  makePolicy,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
} from "./helpers";

type Kind = "session" | "direct" | "group";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function bots(count: number) {
  return Array.from({ length: count }, (_, index) => makeThread({
    id: `bot-${index + 1}`,
    kind: "direct",
    title: `Bot ${index + 1}`,
    profileId: `bot-${index + 1}`,
    executionDriver: "codex",
  }));
}

interface DialogOptions {
  instances?: string[];
  bots?: number;
  instanceId?: string;
  locale?: string;
  host?: { config?: () => Promise<{ hostMode?: "local" | "relay"; defaultInstanceId?: string }> };
  handlers?: Record<string, (input: unknown) => unknown>;
}

function dialog(kind: Kind, options: DialogOptions = {}) {
  const instances = options.instances ?? ["i1"];
  const direct = bots(options.bots ?? 0);
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: instances.map((id) => makeRuntimeStatus(id)) }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "threads.list": () => ({ items: direct }),
    "runtime.models.get": () => ({ models: [] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: { available: [], current: "", known: false }, commands: {} }),
    "threads.create": () => ({ thread: makeThread({ id: "t-new", kind }) }),
    "threads.get": () => ({ thread: makeThread({ id: "t-new", kind, revision: 3, workspaceId: "w-bot" }) }),
    "threads.update": () => ({ thread: makeThread({ id: "t-new", kind, revision: 3, workspaceId: "w-bot" }) }),
    "threads.switch.set": () => ({ thread: makeThread({ id: "t-new", kind, revision: 2, workspaceId: "w-bot" }) }),
    "plugin.bots.allocateWorkspace": () => ({
      workspace: { id: "w-bot", name: "bot-t-new", cwd: "/plugins/plugin-bot-lifecycle/workspaces/t-new" },
      bot: { revision: 2, workspaceId: "w-bot" },
    }),
    "participants.mutate": () => ({ member: makeMember("t-new") }),
    "policies.update": () => ({ policy: makePolicy(), revision: 1 }),
    ...options.handlers,
  }, options.host ? { config: options.host.config } : {});
  const store = createThreadEngine(fake.client);
  const wrapper = mount(ThreadDialog, {
    props: {
      open: true,
      kind,
      store,
      locale: options.locale ?? "en",
      ...(options.instanceId === undefined ? {} : { instanceId: options.instanceId }),
    },
  });
  wrappers.push(wrapper);
  return { fake, store, wrapper };
}

async function settle(): Promise<void> {
  await flushPromises();
  await flushPromises();
}

function placeholderOf(wrapper: VueWrapper): string | undefined {
  return wrapper.get('[data-test="thread-dialog-persona"]').attributes("placeholder");
}

describe("Thread dialog identity and avatar", () => {
  it("opens a new Bot on a random, animated, friendly avatar shown at the top of the form", async () => {
    const { wrapper } = dialog("direct", { instanceId: "i1" });
    await settle();

    const identity = wrapper.get('[data-test="thread-dialog-identity"]');
    expect(identity.find('[data-test="bot-avatar"]').exists()).toBe(true);
    const avatar = identity.findComponent(BotAvatar).props("avatar") as { kind: string; motion: string; expression: string };
    expect(avatar.kind).toBe("character");
    expect(avatar.motion).toBe("auto");
    // A brand-new Bot never opens angry or frightened.
    expect(["colere", "triste", "effraye", "mefiant", "blase"]).not.toContain(avatar.expression);
    expect(identity.find('[data-test="thread-dialog-avatar-shuffle"]').exists()).toBe(true);
    expect(identity.find('[data-test="thread-dialog-avatar-edit"]').exists()).toBe(true);
  });

  it("shuffles to a fresh random character without leaving the form", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.99);
    const { wrapper } = dialog("direct", { instanceId: "i1" });
    await settle();

    await wrapper.get('[data-test="thread-dialog-avatar-shuffle"]').trigger("click");
    await nextTick();

    expect(random).toHaveBeenCalled();
    expect(wrapper.findComponent(BotAvatar).props("avatar")).toMatchObject({
      version: 1,
      kind: "character",
      shape: "goutte",
      color: "creme",
      expression: "excite",
      motion: "auto",
    });
  });

  it("opens the avatar editor as its own view and keeps the pick on the way back", async () => {
    const { wrapper } = dialog("direct", { instanceId: "i1" });
    await settle();

    // The editor is never dumped into the main form body.
    expect(wrapper.findComponent(BotAvatarEditor).exists()).toBe(false);
    await wrapper.get('[data-test="thread-dialog-avatar-edit"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="thread-dialog-avatar-view"]').exists()).toBe(true);
    expect(wrapper.findComponent(BotAvatarEditor).exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-dialog-identity"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-dialog-submit"]').exists()).toBe(false);

    await wrapper.get('[data-test="avatar-color-rouge"]').trigger("click");
    await nextTick();
    const picked = wrapper.findComponent(BotAvatarEditor).props("modelValue") as { color: string };

    await wrapper.get('[data-test="thread-dialog-avatar-back"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="thread-dialog-avatar-view"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-dialog-identity"]').exists()).toBe(true);
    expect(wrapper.findComponent(BotAvatar).props("avatar")).toMatchObject({ color: picked.color });
    expect(wrapper.find('[data-test="thread-dialog-submit"]').exists()).toBe(true);
  });

  it("keeps the bot id and group id out of the form while still accepting them from plugins", async () => {
    const direct = dialog("direct", { instanceId: "i1" });
    await settle();
    expect(direct.wrapper.find('[data-test="thread-dialog-bot"]').exists()).toBe(false);
    const group = dialog("group", { instanceId: "i1" });
    await settle();
    expect(group.wrapper.find('[data-test="thread-dialog-group"]').exists()).toBe(false);
  });

  it("names the field after the thing it creates", async () => {
    const session = dialog("session", { instanceId: "i1" });
    await settle();
    expect(session.wrapper.text()).toContain("Title");
    expect(session.wrapper.get('[data-test="thread-dialog-title"]').attributes("placeholder")).toBe("Optional title");

    const direct = dialog("direct", { instanceId: "i1" });
    await settle();
    expect(direct.wrapper.text()).toContain("Bot name");
    expect(direct.wrapper.get('[data-test="thread-dialog-title"]').attributes("placeholder")).toBe("e.g. Code Reviewer");

    const group = dialog("group", { instanceId: "i1" });
    await settle();
    expect(group.wrapper.text()).toContain("Group name");
    expect(group.wrapper.get('[data-test="thread-dialog-title"]').attributes("placeholder")).toBe("e.g. Release Team");
  });

  it("localizes the names, examples and placeholders in zh", async () => {
    const zh = dialog("group", { instanceId: "i1", locale: "zh" });
    await settle();
    expect(zh.wrapper.text()).toContain("群聊名称");
    expect(zh.wrapper.get('[data-test="thread-dialog-title"]').attributes("placeholder")).toBe("例如：发布小组");

    const direct = dialog("direct", { instanceId: "i1", locale: "zh" });
    await settle();
    expect(direct.wrapper.text()).toContain("Bot 名称");
    expect(placeholderOf(direct.wrapper)).toBe("一个会把每一行改动都读完的沉稳审查员");
  });
});

describe("Thread dialog persona guidance", () => {
  it("rotates persona examples, then stops while the reader types", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { wrapper } = dialog("direct", { instanceId: "i1" });
    await settle();

    expect(placeholderOf(wrapper)).toBe("A calm reviewer who reads every diff line by line");
    vi.advanceTimersByTime(3500);
    await nextTick();
    expect(placeholderOf(wrapper)).toBe("A blunt release engineer who ships early and often");
    vi.advanceTimersByTime(3500);
    await nextTick();
    expect(placeholderOf(wrapper)).toBe("A patient mentor who explains the why, not just the how");

    const persona = wrapper.get('[data-test="thread-dialog-persona"]');
    await persona.setValue("Typing right now");
    vi.advanceTimersByTime(3500 * 4);
    await nextTick();
    expect(placeholderOf(wrapper)).toBe("");
  });

  it("stops rotating once the dialog closes and never rotates under reduced motion", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { wrapper } = dialog("direct", { instanceId: "i1" });
    await settle();
    await wrapper.setProps({ open: false });
    vi.advanceTimersByTime(3500 * 3);
    await nextTick();
    expect(wrapper.find('[data-test="thread-dialog-persona"]').exists()).toBe(false);

    vi.useRealTimers();
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })));
    const still = dialog("direct", { instanceId: "i1" });
    await settle();
    expect(placeholderOf(still.wrapper)).toBe("A calm reviewer who reads every diff line by line");
  });

  it("explains persona and instructions in plain language behind an info button", async () => {
    const { wrapper } = dialog("direct", { instanceId: "i1" });
    await settle();
    const labels = wrapper.findAll(".thread-info").map((button) => button.attributes("aria-label"));
    expect(labels).toContain("How this Bot talks and what kind of teammate it is. It shapes tone and habits, not rules.");
    expect(labels).toContain("Standing orders this Bot carries into every turn: what to do, and what never to touch.");

    await wrapper.get(".thread-info").trigger("focusin");
    await flushPromises();
    const bubble = document.body.querySelector('[data-test="tooltip"]');
    expect(bubble?.textContent?.trim()).toBe(labels[0]);
    expect(bubble?.className).toContain("z-[90]");
  });
});

describe("Thread dialog instance and machine display", () => {
  it("hides a locked or single-instance dropdown behind a header badge carrying the full id", async () => {
    const locked = dialog("session", { instanceId: "i1", instances: ["i1", "i2"] });
    await settle();
    expect(locked.wrapper.find('[data-test="thread-dialog-instance"]').exists()).toBe(false);
    const badge = locked.wrapper.get('[data-test="thread-dialog-instance-badge"]');
    expect(badge.attributes("data-instance-id")).toBe("i1");
    expect(badge.attributes("title")).toBe("i1");

    const single = dialog("session", { instances: ["i1"] });
    await settle();
    expect(single.wrapper.find('[data-test="thread-dialog-instance"]').exists()).toBe(false);
    expect(single.wrapper.get('[data-test="thread-dialog-instance-badge"]').attributes("data-instance-id")).toBe("i1");

    const multiple = dialog("session", { instances: ["i1", "i2"] });
    await settle();
    expect(multiple.wrapper.find('[data-test="thread-dialog-instance"]').exists()).toBe(true);
    expect(multiple.wrapper.find('[data-test="thread-dialog-instance-badge"]').exists()).toBe(false);
  });

  it("tags the local execution machine in local mode, and never in relay mode", async () => {
    const local = dialog("session", {
      instances: ["i1", "i2"],
      host: { config: async () => ({ hostMode: "local", defaultInstanceId: "i1" }) },
    });
    await settle();
    await local.wrapper.get('[data-test="thread-dialog-execution"]').trigger("click");
    await flushPromises();
    expect(local.wrapper.get('[data-test="machine-option"][data-value="i1"]').text()).toBe("i1 (Local)");
    expect(local.wrapper.get('[data-test="machine-option"][data-value="i2"]').text()).toBe("i2");

    const relay = dialog("session", {
      instances: ["i1", "i2"],
      host: { config: async () => ({ hostMode: "relay", defaultInstanceId: "i1" }) },
    });
    await settle();
    await relay.wrapper.get('[data-test="thread-dialog-execution"]').trigger("click");
    await flushPromises();
    expect(relay.wrapper.get('[data-test="machine-option"][data-value="i1"]').text()).toBe("i1");
  });

  it("uses the zh local tag", async () => {
    const zh = dialog("session", {
      instances: ["i1", "i2"],
      locale: "zh",
      host: { config: async () => ({ hostMode: "local", defaultInstanceId: "i1" }) },
    });
    await settle();
    await zh.wrapper.get('[data-test="thread-dialog-execution"]').trigger("click");
    await flushPromises();
    expect(zh.wrapper.get('[data-test="machine-option"][data-value="i1"]').text()).toBe("i1（本机）");
  });
});

describe("Thread dialog group members and policy", () => {
  it("picks Bot members visually instead of asking for ids", async () => {
    const { wrapper } = dialog("group", { instanceId: "i1", bots: 3 });
    await settle();

    expect(wrapper.find("textarea").exists()).toBe(false);
    const rows = wrapper.findAll(".thread-member");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.find('[data-test="bot-avatar"]').exists()).toBe(true);
    expect(rows[0]!.text()).toContain("Bot 1");
    expect(rows[0]!.text()).toContain("codex");

    await wrapper.get('[data-test="thread-dialog-member-bot-1"]').trigger("click");
    expect(wrapper.get('[data-test="thread-dialog-member-bot-1"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-test="thread-dialog-members-count"]').text()).toBe("1 selected");
    await wrapper.get('[data-test="thread-dialog-member-bot-3"]').trigger("click");
    expect(wrapper.get('[data-test="thread-dialog-members-count"]').text()).toBe("2 selected");
    await wrapper.get('[data-test="thread-dialog-member-bot-1"]').trigger("click");
    expect(wrapper.get('[data-test="thread-dialog-members-count"]').text()).toBe("1 selected");
  });

  it("searches a long Bot list and explains an empty instance", async () => {
    const many = dialog("group", { instanceId: "i1", bots: 7 });
    await settle();
    expect(many.wrapper.find('[data-test="thread-dialog-members-search"]').exists()).toBe(true);
    await many.wrapper.get('[data-test="thread-dialog-members-search"]').setValue("Bot 2");
    expect(many.wrapper.findAll(".thread-member")).toHaveLength(1);
    expect(many.wrapper.get(".thread-member").text()).toContain("Bot 2");

    const empty = dialog("group", { instanceId: "i1", bots: 0 });
    await settle();
    expect(empty.wrapper.find('[data-test="thread-dialog-members-empty"]').text()).toContain("add members later");
    expect(empty.wrapper.find('[data-test="thread-dialog-submit"]').exists()).toBe(true);
  });

  it("defaults to Lead (Recommended), Dispatch, Shared and memory on", async () => {
    const { wrapper } = dialog("group", { instanceId: "i1", bots: 2 });
    await settle();

    expect(wrapper.get('[data-test="thread-dialog-routing"]').text()).toContain("Lead (Recommended)");
    expect(wrapper.get('[data-test="thread-dialog-collaboration"]').text()).toContain("Dispatch");
    expect(wrapper.get('[data-test="thread-dialog-isolation"]').text()).toContain("Shared");
    expect(wrapper.get('[data-test="thread-dialog-memory"]').text()).toContain("On");
  });

  it("explains every policy choice and the execution machine", async () => {
    const { wrapper } = dialog("group", { instanceId: "i1", bots: 2 });
    await settle();
    const labels = wrapper.findAll(".thread-info").map((button) => button.attributes("aria-label"));
    expect(labels).toHaveLength(5);
    for (const text of labels) expect(text!.length).toBeGreaterThan(10);
    expect(labels.join(" ")).toContain("machine that actually runs the Agent");
  });

  it("does not treat a missing direct Bot list as a failure", async () => {
    const { wrapper } = dialog("group", {
      instanceId: "i1",
      handlers: { "threads.list": () => { throw new ThreadRpcError("unknown-rpc", 400); } },
    });
    await settle();
    expect(wrapper.find('[data-test="thread-dialog-members-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
  });
});

describe("Thread dialog dedicated Bot workspace", () => {
  it("gives a new Bot its own workspace instead of asking for one", async () => {
    const direct = dialog("direct", { instanceId: "i1" });
    await settle();
    expect(direct.wrapper.find('[data-test="thread-dialog-workspace"]').exists()).toBe(false);
    const note = direct.wrapper.get('[data-test="thread-dialog-dedicated-workspace"]');
    expect(note.text()).toContain("Dedicated workspace");
    expect(note.text()).toContain("Only this Bot can use it");
    expect(note.text()).toContain("never appears as a shared workspace");

    const session = dialog("session", { instanceId: "i1" });
    await settle();
    expect(session.wrapper.find('[data-test="thread-dialog-workspace"]').exists()).toBe(true);
    expect(session.wrapper.find('[data-test="thread-dialog-dedicated-workspace"]').exists()).toBe(false);

    const group = dialog("group", { instanceId: "i1" });
    await settle();
    expect(group.wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("w1");
    expect(group.wrapper.find('[data-test="thread-dialog-dedicated-workspace"]').exists()).toBe(false);
  });

  it("explains the private workspace in zh", async () => {
    const zh = dialog("direct", { instanceId: "i1", locale: "zh" });
    await settle();
    const note = zh.wrapper.get('[data-test="thread-dialog-dedicated-workspace"]');
    expect(note.text()).toContain("专属工作区");
    expect(note.text()).toContain("仅这个 Bot 可以使用");
    expect(note.text()).toContain("不会作为公共工作区");
  });

  it("never offers a dedicated workspace to a session or group picker", async () => {
    const dedicated = makeWorkspace("bot-private", {
      name: "bot-private",
      cwd: "/private",
      kind: "dedicated",
    });
    const handlers = { "workspaces.list": () => ({ workspaces: [makeWorkspace("w1"), dedicated] }) };
    const session = dialog("session", { instanceId: "i1", handlers });
    await settle();
    expect(session.wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("w1");
    await session.wrapper.get('[data-test="thread-dialog-workspace"]').trigger("click");
    await settle();
    expect(session.wrapper.findAll('[data-test="workspace-option"]').map((option) => option.attributes("data-value"))).toEqual(["w1"]);
  });

  it("still requires a workspace for a session and a group", async () => {
    const session = dialog("session", { instanceId: "i1", handlers: { "workspaces.list": () => ({ workspaces: [] }) } });
    await settle();
    expect(session.wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeDefined();

    const group = dialog("group", { instanceId: "i1", handlers: { "workspaces.list": () => ({ workspaces: [] }) } });
    await settle();
    expect(group.wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeDefined();
  });

  it("creates a Bot with no registered workspace and allocates one", async () => {
    const { fake, wrapper } = dialog("direct", {
      instanceId: "i1",
      handlers: { "workspaces.list": () => ({ workspaces: [] }) },
    });
    await settle();
    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeUndefined();

    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "direct",
      agent: "codex",
      target: { agent: "codex" },
    });
    expect(fake.calls.find((call) => call.name === "plugin.bots.allocateWorkspace")?.input).toEqual({
      instanceId: "i1",
      threadId: "t-new",
    });
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect((wrapper.emitted("created")?.[0]?.[0] as { thread: { id: string; workspaceId?: string } }).thread)
      .toMatchObject({ id: "t-new", workspaceId: "w-bot" });
  });

  it("does not fail a new Bot when the workspace list is unavailable", async () => {
    const { wrapper } = dialog("direct", {
      instanceId: "i1",
      handlers: { "workspaces.list": () => { throw new ThreadRpcError("boom", 500); } },
    });
    await settle();
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeUndefined();
  });

  it("probes model choices on a registered workspace and creates with the initial target", async () => {
    const { fake, wrapper } = dialog("direct", {
      instanceId: "i1",
      handlers: {
        "runtime.models.get": () => ({ models: [{ modelId: "m1", name: "One" }] }),
        "runtime.capabilities.get": () => ({
          models: [{ modelId: "m1", name: "One" }],
          efforts: { available: ["low", "medium", "high"], current: "medium", known: true },
          commands: {},
        }),
      },
    });
    await settle();
    expect(fake.calls.find((call) => call.name === "runtime.models.get")?.input).toMatchObject({ workspace: "w1" });

    await wrapper.get('[data-test="thread-dialog-model"]').setValue("m1");
    await wrapper.get('[data-test="thread-dialog-effort"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="effort-option"]').map((option) => option.attributes("data-value"))).toEqual([
      "low", "medium", "high",
    ]);
    await wrapper.get('[data-test="effort-option"][data-value="high"]').trigger("mousedown");
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
      instanceId: "i1",
      kind: "direct",
      agent: "codex",
      target: { agent: "codex", model: "m1", effort: "high" },
    });
    expect(fake.calls.some((call) => call.name === "threads.switch.set")).toBe(false);
    const order = fake.calls.map((call) => call.name);
    expect(order.indexOf("plugin.bots.allocateWorkspace")).toBeLessThan(order.indexOf("threads.update"));
    expect(fake.calls.find((call) => call.name === "threads.update")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t-new",
      settings: { avatar: expect.objectContaining({ kind: "character" }) },
    });
  });

  it("keeps the Bot open on an allocation failure and retries the same Bot", async () => {
    let attempts = 0;
    const { fake, wrapper } = dialog("direct", {
      instanceId: "i1",
      handlers: {
        "plugin.bots.allocateWorkspace": () => {
          attempts += 1;
          if (attempts === 1) throw new ThreadRpcError("allocate-workspace-failed", 500);
          return {
            workspace: { id: "w-bot", name: "bot-t-new", cwd: "/plugins/plugin-bot-lifecycle/workspaces/t-new" },
            bot: { revision: 2, workspaceId: "w-bot" },
          };
        },
      },
    });
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(true);
    expect(wrapper.emitted("created")).toBeUndefined();
    expect(fake.calls.some((call) => call.name === "threads.update")).toBe(false);

    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.filter((call) => call.name === "threads.create")).toHaveLength(1);
    expect(fake.calls.filter((call) => call.name === "plugin.bots.allocateWorkspace").map((call) => call.input)).toEqual([
      { instanceId: "i1", threadId: "t-new" },
      { instanceId: "i1", threadId: "t-new" },
    ]);
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect(wrapper.emitted("created")).toBeTruthy();
  });

  it("names the missing lifecycle plugin when the workspace capability is gone", async () => {
    const { wrapper } = dialog("direct", {
      instanceId: "i1",
      handlers: { "plugin.bots.allocateWorkspace": () => { throw new ThreadRpcError("unknown-rpc", 400); } },
    });
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(wrapper.get('[data-test="thread-dialog-error"]').text()).toContain("lifecycle plugin");
    expect(wrapper.emitted("created")).toBeUndefined();
  });
});
