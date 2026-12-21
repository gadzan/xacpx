import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient, makeThread, makeRuntimeStatus } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const mounted: VueWrapper[] = [];
let lastFake: ReturnType<typeof fakeClient> | null = null;

function mountControl(overrides: Record<string, unknown> = {}, handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "fast", name: "Fast" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    ...handlers,
  });
  const wrapper = mount(ThreadSwitchControl, {
    attachTo: document.body,
    props: {
      store: createThreadEngine(fake.client),
      scope,
      thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
      agent: "codex",
      executionInstanceId: "i1",
      model: "fast",
      effort: "low",
      locale: "en",
      ...overrides,
    },
  });
  mounted.push(wrapper);
  lastFake = fake;
  return wrapper;
}

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
}

async function openPanel(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
  await settle();
  expect(document.querySelector('[data-test="thread-switch-panel"]')).not.toBeNull();
}

async function pressEscape(): Promise<void> {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  (document.activeElement ?? document).dispatchEvent(event);
  await settle();
}

async function pointerDown(target: EventTarget): Promise<void> {
  target.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  await settle();
}

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.replaceChildren();
  window.innerWidth = 1280;
});

describe("ThreadSwitchControl dismissal", () => {
  it("closes on an outside pointerdown but stays open for clicks inside the panel", async () => {
    const wrapper = mountControl();
    await openPanel(wrapper);

    await pointerDown(wrapper.get('[data-test="thread-switch-panel"]').element);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);

    await pointerDown(wrapper.get('[data-test="thread-switch-machine"]').element);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);

    const outside = document.createElement("button");
    outside.textContent = "Outside";
    document.body.appendChild(outside);
    await pointerDown(outside);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(false);
  });

  it("does not dismiss when interacting with nested dropdowns, including their panels", async () => {
    const wrapper = mountControl();
    await openPanel(wrapper);

    // Agent picker.
    await wrapper.get('[data-test="thread-switch-agent"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="agent-option-claude"]').exists()).toBe(true);
    await pointerDown(wrapper.get('[data-test="agent-option-claude"]').element);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-option-claude"]').exists()).toBe(true);

    await pressEscape();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-option-claude"]').exists()).toBe(false);

    // Model picker.
    await wrapper.get('[data-test="thread-switch-model"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="model-picker-search"]').exists()).toBe(true);
    await pointerDown(wrapper.get('[data-test="model-picker-search"]').element);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-picker-search"]').exists()).toBe(true);
    await pressEscape();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-picker-search"]').exists()).toBe(false);

    // Effort menu.
    await wrapper.get('[data-test="thread-switch-effort"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(true);
    await pointerDown(wrapper.get('[data-test="effort-option"]').element);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(true);
    await pressEscape();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(false);
  });

  it("clicking inside ThreadSwitchControl only dismisses the innermost open dropdown", async () => {
    const wrapper = mountControl();
    await openPanel(wrapper);
    await wrapper.get('[data-test="thread-switch-effort"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(true);

    // Blank space inside the outer panel, outside the effort popover.
    await pointerDown(wrapper.get('[data-test="thread-switch-panel"]').element);
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(false);
  });

  it("Escape closes inner first, then outer, and returns focus to the trigger", async () => {
    const wrapper = mountControl();
    const trigger = wrapper.get('[data-test="thread-switch-trigger"]');
    await openPanel(wrapper);
    await wrapper.get('[data-test="thread-switch-effort"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(true);

    await pressEscape();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="effort-option"]').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-test="thread-switch-effort"]').element);

    await pressEscape();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);
  });

  it("ignores Escape that an inner handler has already consumed", async () => {
    const wrapper = mountControl();
    await openPanel(wrapper);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    event.preventDefault();
    (document.activeElement ?? document).dispatchEvent(event);
    await settle();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(true);
  });

  it("opens a native bottom sheet on mobile and keeps the same fields", async () => {
    window.innerWidth = 700;
    const wrapper = mountControl();
    await openPanel(wrapper);

    expect(document.querySelector('[data-test="thread-switch-sheet"]')).not.toBeNull();
    expect(document.querySelector('[data-test="thread-switch-panel"]')?.classList.contains("is-sheet")).toBe(true);
    expect(document.querySelector('[data-test="thread-switch-machine"]')).not.toBeNull();
    expect(document.querySelector('[data-test="thread-switch-agent"]')).not.toBeNull();
    expect(document.querySelector('[data-test="thread-switch-model"]')).not.toBeNull();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")).toBeUndefined();
  });

  it("closes when the session id or instance id changes", async () => {
    const wrapper = mountControl();
    await openPanel(wrapper);
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await settle();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(false);

    await openPanel(wrapper);
    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t2" } });
    await settle();
    expect(wrapper.find('[data-test="thread-switch-panel"]').exists()).toBe(false);
  });
});

describe("ThreadSwitchControl desktop agent changes", () => {
  it("probes a new agent chosen from the picker instead of returning early", async () => {
    const slow = deferred<{
      models: Array<{ modelId: string; name?: string }>;
      efforts: { available: string[]; current: string; known: boolean };
      commands: Record<string, unknown>;
    }>();
    const wrapper = mountControl({}, {
      "runtime.capabilities.get": (input) => {
        if ((input as { agent?: string }).agent === "claude") return slow.promise;
        return {
          models: [{ modelId: "fast", name: "Fast" }],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        };
      },
    });
    await openPanel(wrapper);
    const modelInput = wrapper.get('[data-test="thread-switch-model"]').element as HTMLInputElement;
    expect(modelInput.value).toBe("fast");

    await wrapper.get('[data-test="thread-switch-agent"]').trigger("focus");
    await settle();
    await wrapper.get('[data-test="agent-option-claude"]').trigger("mousedown");
    await nextTick();
    await flushPromises();

    expect(lastFake!.calls.filter((call) => call.name === "runtime.capabilities.get")
      .some((call) => (call.input as { agent?: string }).agent === "claude")).toBe(true);
    expect(modelInput.value).toBe("");
    expect((document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).disabled).toBe(true);

    slow.resolve({
      models: [{ modelId: "slow", name: "Slow" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    });
    await settle();
    expect(modelInput.value).toBe("");
    expect(document.querySelector('[data-test="model-option"][data-model-id="fast"]')).toBeNull();

    await wrapper.get('[data-test="thread-switch-model"]').trigger("click");
    await settle();
    expect(document.querySelector('[data-test="model-option"][data-model-id="slow"]')).not.toBeNull();
    (document.querySelector('[data-test="model-option"][data-model-id="slow"]') as HTMLButtonElement).click();
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "claude", model: "slow", executionInstanceId: "i1" });
  });

  it("probes an agent typed into the picker and committed with Enter", async () => {
    const slow = deferred<{
      models: Array<{ modelId: string; name?: string }>;
      efforts: { available: string[]; current: string; known: boolean };
      commands: Record<string, unknown>;
    }>();
    const wrapper = mountControl({}, {
      "runtime.capabilities.get": (input) => {
        if ((input as { agent?: string }).agent === "claude") return slow.promise;
        return {
          models: [{ modelId: "fast", name: "Fast" }],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        };
      },
    });
    await openPanel(wrapper);
    const picker = wrapper.get('[data-test="thread-switch-agent"]');
    await picker.setValue("claude");
    await picker.trigger("keydown", { key: "Enter" });
    await nextTick();
    await flushPromises();

    expect(lastFake!.calls.filter((call) => call.name === "runtime.capabilities.get")
      .some((call) => (call.input as { agent?: string }).agent === "claude")).toBe(true);
    expect((wrapper.get('[data-test="thread-switch-model"]').element as HTMLInputElement).value).toBe("");
    expect((document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).disabled).toBe(true);

    slow.resolve({
      models: [{ modelId: "claude-slow", name: "Claude slow" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    });
    await settle();
    expect(document.querySelector('[data-test="model-option"][data-model-id="fast"]')).toBeNull();
  });
});

describe("ThreadSwitchControl compact trigger", () => {
  it("shows the real Agent glyph, the model short name, and an effort badge", async () => {
    const wrapper = mountControl({ model: "openai/gpt-5-codex", effort: "high" });
    const trigger = wrapper.get('[data-test="thread-switch-trigger"]');
    expect(trigger.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("codex");
    expect(trigger.text()).toContain("gpt-5-codex");
    expect(trigger.text()).toContain("high");
    expect(trigger.attributes("title")).toContain("openai/gpt-5-codex");
    expect(trigger.text()).not.toContain("openai/");
  });

  it("prefers the runtime model name once capabilities arrive", async () => {
    const wrapper = mountControl();
    await openPanel(wrapper);
    expect(wrapper.get('[data-test="thread-switch-trigger"]').text()).toContain("Fast");
  });

  it("keeps the committed target on the trigger after a draft is cancelled", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl();
    const trigger = wrapper.get('[data-test="thread-switch-trigger"]');
    await openPanel(wrapper);

    (document.querySelector('[data-test="model-option"][data-model-id=""]') as HTMLButtonElement).click();
    (document.querySelector('[data-test="thread-switch-effort"] [data-value="high"]') as HTMLButtonElement).click();
    await settle();
    await pressEscape();

    expect(trigger.text()).toContain("Fast");
    expect(trigger.text()).toContain("low");
    expect(trigger.text()).not.toContain("high");
    expect(trigger.text()).not.toContain("Default");
  });

  it("follows the parent target when props change", async () => {
    const wrapper = mountControl();
    const trigger = wrapper.get('[data-test="thread-switch-trigger"]');
    await openPanel(wrapper);
    await wrapper.setProps({ agent: "claude", model: "claude/opus", effort: "xhigh" });
    await settle();

    expect(trigger.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("claude");
    expect(trigger.text()).toContain("opus");
    expect(trigger.text()).toContain("xhigh");
    expect(trigger.attributes("title")).toContain("claude/opus");
  });
});

describe("ThreadSwitchControl mobile picker", () => {
  it("renders search, machine, agent, model, effort and a sticky apply action", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl();
    await openPanel(wrapper);

    const sheet = document.querySelector('[data-test="thread-switch-sheet"]');
    expect(sheet).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-model-search"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="model-picker-refresh"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-machine"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-agent"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-model"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-effort"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-apply"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-machine"] [data-machine-id="i1"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-agent"] [data-agent-name="codex"]')).not.toBeNull();
    expect(sheet?.querySelector('[data-test="thread-switch-effort"] [data-value="high"]')).not.toBeNull();
    expect((sheet?.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).disabled).toBe(true);

    (sheet?.querySelector('[data-test="model-option"][data-model-id="fast"]') as HTMLButtonElement).click();
    (sheet?.querySelector('[data-test="thread-switch-effort"] [data-value="high"]') as HTMLButtonElement).click();
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "codex", model: "fast", effort: "high", executionInstanceId: "i1" });
    expect(wrapper.get('[data-test="thread-switch-trigger"]').text()).toContain("Fast");
  });

  it("filters the model list from the sticky search field", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl();
    await openPanel(wrapper);
    const search = document.querySelector('[data-test="thread-switch-model-search"]') as HTMLInputElement;
    search.value = "zzz";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    expect(document.querySelector('[data-test="model-option"]')).toBeNull();
    expect(document.querySelector('[data-test="thread-switch-custom-model"][data-model-id="zzz"]')).not.toBeNull();
    expect(document.querySelector('[data-test="thread-switch-model"]')?.textContent).not.toContain("No matching models");
  });

  it("clears the previous target's models while a new agent probe is pending", async () => {
    window.innerWidth = 390;
    const slow = deferred<{
      models: Array<{ modelId: string; name?: string }>;
      efforts: { available: string[]; current: string; known: boolean };
      commands: Record<string, unknown>;
    }>();
    const wrapper = mountControl({}, {
      "runtime.capabilities.get": (input) => {
        const agent = (input as { agent?: string }).agent;
        if (agent === "claude") return slow.promise;
        return {
          models: [{ modelId: "fast", name: "Fast" }],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        };
      },
    });
    await openPanel(wrapper);
    expect(document.querySelector('[data-test="model-option"][data-model-id="fast"]')).not.toBeNull();

    (document.querySelector('[data-test="thread-switch-agent"] [data-agent-name="claude"]') as HTMLButtonElement).click();
    await nextTick();
    await flushPromises();
    expect(document.querySelector('[data-test="model-option"][data-model-id="fast"]')).toBeNull();
    expect((document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).disabled).toBe(true);

    slow.resolve({
      models: [{ modelId: "slow", name: "Slow" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    });
    await settle();
    expect(document.querySelector('[data-test="model-option"][data-model-id="fast"]')).toBeNull();
    expect(document.querySelector('[data-test="model-option"][data-model-id="slow"]')).not.toBeNull();

    (document.querySelector('[data-test="model-option"][data-model-id="slow"]') as HTMLButtonElement).click();
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "claude", model: "slow", executionInstanceId: "i1" });
  });

  it("clears models when the machine changes and keeps the new machine on apply", async () => {
    window.innerWidth = 390;
    const slow = deferred<{
      models: Array<{ modelId: string; name?: string }>;
      efforts: { available: string[]; current: string; known: boolean };
      commands: Record<string, unknown>;
    }>();
    const wrapper = mountControl({}, {
      "remote.instances.list": () => ({
        instances: [makeRuntimeStatus("i1", { online: true }), makeRuntimeStatus("i2", { online: true })],
      }),
      "runtime.capabilities.get": (input) => {
        if ((input as { executionInstanceId?: string }).executionInstanceId === "i2") return slow.promise;
        return {
          models: [{ modelId: "fast", name: "Fast" }],
          efforts: { available: ["low", "high"], current: "low", known: true },
          commands: {},
        };
      },
    });
    await openPanel(wrapper);

    (document.querySelector('[data-test="thread-switch-machine"] [data-machine-id="i2"]') as HTMLButtonElement).click();
    await nextTick();
    await flushPromises();
    expect(document.querySelector('[data-test="model-option"][data-model-id="fast"]')).toBeNull();
    expect((document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).disabled).toBe(true);

    slow.resolve({
      models: [{ modelId: "remote-model", name: "Remote model" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    });
    await settle();
    (document.querySelector('[data-test="model-option"][data-model-id="remote-model"]') as HTMLButtonElement).click();
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({
      agent: "codex",
      model: "remote-model",
      executionInstanceId: "i2",
    });
  });

  it("keeps the current remote machine when only the model changes", async () => {
    const wrapper = mountControl({
      executionInstanceId: "i2",
      model: "fast",
    }, {
      "remote.instances.list": () => ({
        instances: [makeRuntimeStatus("i1", { online: true }), makeRuntimeStatus("i2", { online: true })],
      }),
      "runtime.capabilities.get": () => ({
        models: [{ modelId: "fast", name: "Fast" }, { modelId: "slow", name: "Slow" }],
        efforts: { available: ["low", "high"], current: "low", known: true },
        commands: {},
      }),
    });
    await openPanel(wrapper);
    await wrapper.get('[data-test="thread-switch-model"]').trigger("click");
    await settle();
    (document.querySelector('[data-test="model-option"][data-model-id="slow"]') as HTMLButtonElement).click();
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({
      agent: "codex",
      model: "slow",
      effort: "low",
      executionInstanceId: "i2",
    });
  });

  it("keeps all candidates and highlights the configured candidate", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl({ model: "candidate/one" }, {
      "remote.agents.list": () => ({
        agents: [{
          name: "codex",
          driver: "codex",
          modelCandidates: ["candidate/one", "candidate/two"],
        }],
      }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    });
    await openPanel(wrapper);

    const first = document.querySelector('[data-test="model-option"][data-model-id="candidate/one"]');
    const second = document.querySelector('[data-test="model-option"][data-model-id="candidate/two"]');
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(first?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector('[data-test="thread-switch-custom-model"][data-model-id="candidate/one"]')).toBeNull();
  });

  it("offers a typed custom model id when the catalog has no exact match", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl();
    await openPanel(wrapper);
    const search = document.querySelector('[data-test="thread-switch-model-search"]') as HTMLInputElement;
    search.value = "route/private-model";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();

    const custom = document.querySelector('[data-test="thread-switch-custom-model"][data-model-id="route/private-model"]') as HTMLButtonElement;
    expect(custom).not.toBeNull();
    custom.click();
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "codex", model: "route/private-model", effort: "low", executionInstanceId: "i1" });
  });

  it("keeps the configured custom model visible without a search", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl({ model: "route/private-model" });
    await openPanel(wrapper);
    expect(document.querySelector('[data-test="thread-switch-custom-model"][data-model-id="route/private-model"]')).not.toBeNull();
    expect(wrapper.get('[data-test="thread-switch-trigger"]').text()).toContain("private-model");
  });

  it("keeps a manual effort input when capabilities expose no levels", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl({}, {
      "runtime.capabilities.get": () => ({
        models: [{ modelId: "fast", name: "Fast" }],
        efforts: {},
        commands: {},
      }),
    });
    await openPanel(wrapper);
    const effort = document.querySelector('[data-test="thread-switch-effort"]') as HTMLInputElement;
    expect(effort.tagName).toBe("INPUT");
    effort.value = "max";
    effort.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    (document.querySelector('[data-test="thread-switch-apply"]') as HTMLButtonElement).click();
    await settle();
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "codex", model: "fast", effort: "max", executionInstanceId: "i1" });
  });

  it("refreshes capabilities from the sheet header", async () => {
    window.innerWidth = 390;
    const wrapper = mountControl();
    await openPanel(wrapper);
    const before = lastFake!.calls.filter((call) => call.name === "runtime.capabilities.get").length;
    (document.querySelector('[data-test="model-picker-refresh"]') as HTMLButtonElement).click();
    await settle();
    const calls = lastFake!.calls.filter((call) => call.name === "runtime.capabilities.get");
    expect(calls.length).toBeGreaterThan(before);
    expect(calls.at(-1)?.input).toMatchObject({ refresh: true });
  });
});
