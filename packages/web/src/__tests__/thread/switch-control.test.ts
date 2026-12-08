import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread, makeRuntimeStatus } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const mounted: VueWrapper[] = [];

function mountControl() {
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
    },
  });
  mounted.push(wrapper);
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
