import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";
import { fakeClient, makeMember, makePolicy, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const PLUGIN_PRESETS = [
  {
    id: "architect",
    name: "Architect",
    description: "Designs boundaries, interfaces, and trade-offs before implementation.",
    instructions: "You are the Architect. Start from constraints and invariants.",
  },
  {
    id: "reviewer",
    name: "Reviewer",
    description: "Reviews changes for correctness, security, regressions, and missing evidence.",
    instructions: "You are the Reviewer. Find concrete defects before style issues.",
  },
  {
    id: "researcher",
    name: "Researcher",
    description: "Gathers evidence, compares sources, and summarizes uncertainty.",
    instructions: "You are the Researcher. Separate verified facts from inference.",
  },
  {
    id: "debugger",
    name: "Debugger",
    description: "Reproduces failures, narrows causes, and verifies the fix.",
    instructions: "You are the Debugger. Reproduce the failure first.",
  },
];

interface DialogOptions {
  locale?: string;
  workspaces?: ReturnType<typeof makeWorkspace>[];
  handlers?: Record<string, (input: unknown) => unknown>;
}

function dialog(options: DialogOptions = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "workspaces.list": () => ({ workspaces: options.workspaces ?? [makeWorkspace("w1"), makeWorkspace("w2")] }),
    "threads.list": () => ({ items: [] }),
    "runtime.models.get": () => ({ models: [] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: { available: [], current: "", known: false }, commands: {} }),
    "plugin.persona_bot.presets": () => ({ presets: PLUGIN_PRESETS }),
    "threads.create": () => ({ thread: makeThread({ id: "t-new", kind: "direct" }) }),
    "threads.get": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 3, workspaceId: "w-bot" }) }),
    "threads.update": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 3, workspaceId: "w-bot" }) }),
    "threads.switch.set": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 2, workspaceId: "w-bot" }) }),
    "plugin.bots.allocateWorkspace": () => ({
      workspace: { id: "w-bot", name: "bot-t-new", cwd: "/plugins/plugin-bot-lifecycle/workspaces/t-new" },
      bot: { revision: 2, workspaceId: "w-bot" },
    }),
    "participants.mutate": () => ({ member: makeMember("t-new") }),
    "policies.update": () => ({ policy: makePolicy(), revision: 1 }),
    ...options.handlers,
  });
  const store = createThreadEngine(fake.client);
  const wrapper = mount(ThreadDialog, {
    props: {
      open: true,
      kind: "direct",
      store,
      locale: options.locale ?? "en",
      instanceId: "i1",
    },
  });
  wrappers.push(wrapper);
  return { fake, wrapper };
}

async function settle(): Promise<void> {
  await flushPromises();
  await flushPromises();
  await flushPromises();
}

function title(wrapper: VueWrapper): string {
  return (wrapper.get('[data-test="thread-dialog-title"]').element as HTMLInputElement).value;
}

describe("Bot create templates", () => {
  it("loads the plugin presets and fills the draft, while protecting a hand-written name", async () => {
    const { fake, wrapper } = dialog({
      handlers: {
        "plugin.persona_bot.presets": () => ({
          presets: PLUGIN_PRESETS.map((preset) => ({
            ...preset,
            name: `Plugin ${preset.name}`,
            description: `From the plugin: ${preset.description}`,
          })),
        }),
      },
    });
    await settle();

    expect(fake.calls.find((call) => call.name === "plugin.persona_bot.presets")?.routing).toEqual({ instanceId: "i1" });
    const strip = wrapper.get('[data-test="bot-preset-strip"]');
    expect(strip.text()).toContain("Start from a teammate template");
    expect(wrapper.get('[data-test="bot-preset-blank"]').attributes("aria-pressed")).toBe("true");
    expect(strip.findAll('[data-test^="bot-preset-"]').map((card) => card.attributes("data-test"))).toEqual([
      "bot-preset-blank",
      "bot-preset-architect",
      "bot-preset-reviewer",
      "bot-preset-researcher",
      "bot-preset-debugger",
    ]);

    await wrapper.get('[data-test="bot-preset-reviewer"]').trigger("click");
    expect(title(wrapper)).toBe("Plugin Reviewer");
    expect((wrapper.get('[data-test="thread-dialog-persona"]').element as HTMLTextAreaElement).value)
      .toContain("From the plugin: Reviews changes");
    expect((wrapper.get('[data-test="thread-dialog-instructions"]').element as HTMLTextAreaElement).value)
      .toBe("You are the Reviewer. Find concrete defects before style issues.");
    expect((wrapper.get('[data-test="thread-dialog-starter"]').element as HTMLInputElement).value)
      .toBe("Review the current diff for correctness and missing evidence.");
    expect(wrapper.get('[data-test="bot-preset-reviewer"]').attributes("aria-pressed")).toBe("true");

    await wrapper.get('[data-test="thread-dialog-title"]').setValue("My own reviewer");
    await wrapper.get('[data-test="bot-preset-architect"]').trigger("click");
    expect(title(wrapper)).toBe("My own reviewer");
    expect((wrapper.get('[data-test="thread-dialog-persona"]').element as HTMLTextAreaElement).value)
      .toContain("From the plugin: Designs boundaries");
    expect(wrapper.get('[data-test="bot-preset-architect"]').attributes("aria-pressed")).toBe("true");

    await wrapper.get('[data-test="bot-preset-blank"]').trigger("click");
    expect(title(wrapper)).toBe("My own reviewer");
    expect((wrapper.get('[data-test="thread-dialog-persona"]').element as HTMLTextAreaElement).value).toBe("");
    expect((wrapper.get('[data-test="thread-dialog-instructions"]').element as HTMLTextAreaElement).value).toBe("");
    expect((wrapper.get('[data-test="thread-dialog-starter"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.get('[data-test="bot-preset-blank"]').attributes("aria-pressed")).toBe("true");
  });

  it("clears an untouched template name when starting from scratch", async () => {
    const { wrapper } = dialog();
    await settle();

    await wrapper.get('[data-test="bot-preset-debugger"]').trigger("click");
    expect(title(wrapper)).toBe("Debugger");
    await wrapper.get('[data-test="bot-preset-blank"]').trigger("click");
    expect(title(wrapper)).toBe("");
    expect((wrapper.get('[data-test="thread-dialog-persona"]').element as HTMLTextAreaElement).value).toBe("");
  });

  it("falls back to the four built-ins when the preset plugin is unavailable, without an error", async () => {
    const { wrapper } = dialog({
      handlers: {
        "plugin.persona_bot.presets": () => { throw new ThreadRpcError("unknown-rpc", 400); },
      },
    });
    await settle();

    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bot-preset-strip"]').exists()).toBe(true);
    for (const id of ["architect", "reviewer", "researcher", "debugger"]) {
      expect(wrapper.find(`[data-test="bot-preset-${id}"]`).exists()).toBe(true);
    }
    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeUndefined();

    await wrapper.get('[data-test="bot-preset-researcher"]').trigger("click");
    expect(title(wrapper)).toBe("Researcher");
    expect((wrapper.get('[data-test="thread-dialog-persona"]').element as HTMLTextAreaElement).value)
      .toContain("Gathers evidence");
    expect((wrapper.get('[data-test="thread-dialog-instructions"]').element as HTMLTextAreaElement).value)
      .toContain("You are the Researcher.");
  });

  it("localizes the template strip and workspace guidance in zh", async () => {
    const { wrapper } = dialog({ locale: "zh" });
    await settle();

    expect(wrapper.get('[data-test="bot-preset-strip"]').text()).toContain("从伙伴模板开始");
    expect(wrapper.get('[data-test="bot-preset-blank"]').text()).toContain("从零自定义");
    expect(wrapper.get('[data-test="bot-preset-blank"]').attributes("aria-pressed")).toBe("true");
    await wrapper.get('[data-test="bot-workspace-public"]').trigger("click");
    expect(wrapper.get('[data-test="bot-workspace-public"]').text()).toBe("公共工作区");
    expect(wrapper.get('[data-test="bot-public-workspace-note"]').text()).toContain("只列出已注册的公共工作区");
  });
});

describe("Bot create workspace scope", () => {
  it("defaults to the private workspace and offers only public workspaces when asked", async () => {
    const dedicated = makeWorkspace("bot-private", {
      name: "bot-private",
      cwd: "/repo/.xacpx/bots/private",
      kind: "dedicated",
    });
    const { wrapper } = dialog({ workspaces: [makeWorkspace("w1"), dedicated, makeWorkspace("w2")] });
    await settle();

    expect(wrapper.get('[data-test="bot-workspace-private"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-test="bot-workspace-public"]').attributes("aria-pressed")).toBe("false");
    expect(wrapper.get('[data-test="thread-dialog-dedicated-workspace"]').text()).toContain("Dedicated workspace");
    expect(wrapper.find('[data-test="thread-dialog-workspace"]').exists()).toBe(false);

    await wrapper.get('[data-test="bot-workspace-public"]').trigger("click");
    expect(wrapper.get('[data-test="bot-workspace-public"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.find('[data-test="thread-dialog-dedicated-workspace"]').exists()).toBe(false);
    const picker = wrapper.get('[data-test="thread-dialog-workspace"]');
    expect(picker.attributes("data-selected")).toBe("w1");
    expect(wrapper.get('[data-test="bot-public-workspace-note"]').text()).toContain("Only registered workspaces appear here");

    await picker.trigger("click");
    await flushPromises();
    const values = wrapper.findAll('[data-test="workspace-option"]').map((option) => option.attributes("data-value"));
    expect(values).toEqual(["w1", "w2"]);
    expect(wrapper.find('[data-test="workspace-option"][data-value="bot-private"]').exists()).toBe(false);

    await wrapper.get('[data-test="bot-workspace-private"]').trigger("click");
    expect(wrapper.find('[data-test="thread-dialog-workspace"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-dialog-dedicated-workspace"]').exists()).toBe(true);
  });

  it("keeps a public selection required, so an empty registration list cannot create silently", async () => {
    const { wrapper } = dialog({ workspaces: [] });
    await settle();

    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeUndefined();
    await wrapper.get('[data-test="bot-workspace-public"]').trigger("click");
    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeDefined();

    await wrapper.get('[data-test="bot-workspace-private"]').trigger("click");
    expect(wrapper.get('[data-test="thread-dialog-submit"]').attributes("disabled")).toBeUndefined();
  });
});

describe("Bot create submission", () => {
  it("creates a private Bot with the selected template content in its settings", async () => {
    const { fake, wrapper } = dialog();
    await settle();

    await wrapper.get('[data-test="bot-preset-reviewer"]').trigger("click");
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
      instanceId: "i1",
      kind: "direct",
      title: "Reviewer",
      agent: "codex",
    });
    expect(fake.calls.find((call) => call.name === "threads.create")?.input).not.toHaveProperty("workspace");
    expect(fake.calls.find((call) => call.name === "plugin.bots.allocateWorkspace")?.input).toEqual({
      instanceId: "i1",
      threadId: "t-new",
    });
    expect(fake.calls.find((call) => call.name === "threads.update")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t-new",
      settings: {
        persona: "Reviews changes for correctness, security, regressions, and missing evidence.",
        instructions: "You are the Reviewer. Find concrete defects before style issues.",
        starterPrompts: ["Review the current diff for correctness and missing evidence."],
      },
    });
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect(wrapper.emitted("created")).toBeTruthy();
  });

  it("uses a chosen public workspace and does not allocate a private one", async () => {
    const { fake, wrapper } = dialog({
      handlers: {
        "threads.get": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 3, workspaceId: "w2" }) }),
        "threads.update": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 3, workspaceId: "w2" }) }),
      },
    });
    await settle();

    await wrapper.get('[data-test="bot-workspace-public"]').trigger("click");
    const picker = wrapper.get('[data-test="thread-dialog-workspace"]');
    await picker.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workspace-option"][data-value="w2"]').trigger("mousedown");
    await wrapper.get('[data-test="bot-preset-architect"]').trigger("click");
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
      instanceId: "i1",
      kind: "direct",
      title: "Architect",
      workspace: "w2",
    });
    expect(fake.calls.some((call) => call.name === "plugin.bots.allocateWorkspace")).toBe(false);
    expect(fake.calls.find((call) => call.name === "threads.update")?.input).toMatchObject({
      settings: { starterPrompts: ["Sketch the design for the next feature and call out its trade-offs."] },
    });
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect(wrapper.emitted("created")).toBeTruthy();
  });

  it("allows switching to a public workspace and succeeding after private workspace allocation fails", async () => {
    const { fake, wrapper } = dialog({
      handlers: {
        "plugin.bots.allocateWorkspace": () => { throw new Error("disk full"); },
        "threads.get": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 2, workspaceId: "w2" }) }),
        "threads.update": () => ({ thread: makeThread({ id: "t-new", kind: "direct", revision: 2, workspaceId: "w2" }) }),
      },
    });
    await settle();

    await wrapper.get('[data-test="bot-preset-reviewer"]').trigger("click");
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(true);
    expect(wrapper.emitted("created")).toBeFalsy();
    expect(fake.calls.filter((call) => call.name === "plugin.bots.allocateWorkspace")).toHaveLength(1);

    await wrapper.get('[data-test="bot-workspace-public"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);

    const picker = wrapper.get('[data-test="thread-dialog-workspace"]');
    await picker.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workspace-option"][data-value="w2"]').trigger("mousedown");
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.filter((call) => call.name === "plugin.bots.allocateWorkspace")).toHaveLength(1);
    expect(fake.calls.filter((call) => call.name === "threads.create").at(-1)?.input).toMatchObject({
      workspace: "w2",
    });
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect(wrapper.emitted("created")).toBeTruthy();
  });
});
