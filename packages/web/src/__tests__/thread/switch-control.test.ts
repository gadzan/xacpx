import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, makeRuntimeStatus } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const mounted: VueWrapper[] = [];
let lastFake: ReturnType<typeof fakeClient> | null = null;

function mountControl(overrides: Record<string, unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "fast", name: "Fast" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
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
    expect(wrapper.emitted("apply")?.[0]?.[0]).toEqual({ agent: "codex", model: "fast", effort: "high" });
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
    expect(document.querySelector('[data-test="thread-switch-model"]')?.textContent).toContain("No matching models");
  });

  it("pins the search and apply action inside the scrolling sheet", () => {
    const source = readFileSync(`${process.cwd()}/src/thread/ThreadSwitchControl.vue`, "utf8");
    expect(source).toMatch(/\.thread-switch-mobile-search \{[\s\S]*?position: sticky;/);
    expect(source).toMatch(/\.thread-switch-mobile-footer \{[\s\S]*?position: sticky;/);
    expect(source).toContain("scrollbar-width: none;");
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
