import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ModelPicker from "../components/ModelPicker.vue";
import { readyCapability } from "@ganglion/xacpx-relay-protocol";
import { i18n } from "../i18n";

const prevWidth = window.innerWidth;
afterEach(() => {
  window.innerWidth = prevWidth;
  document.body.innerHTML = "";
});

function mountPicker(models = [{ modelId: "gpt-5.5", name: "GPT 5.5" }]) {
  return mount(ModelPicker, {
    props: {
      state: readyCapability("probe", models, { fetchedAt: "2026-10-09T00:00:00.000Z" }),
      model: "",
      effort: "",
      modelTestId: "ns-model",
      listTestId: "ns-model-list",
    },
    global: { plugins: [i18n] },
    attachTo: document.body,
  });
}

describe("ModelPicker dropdown contract", () => {
  it("closes on an outside pointerdown at desktop width, and that click still reaches the page", async () => {
    window.innerWidth = 1280;
    const covered = document.createElement("button");
    const onCovered = vi.fn();
    covered.addEventListener("click", onCovered);
    document.body.appendChild(covered);

    const w = mountPicker();
    await w.get('[data-test="ns-model"]').trigger("focus");
    await nextTick();
    expect(document.querySelector('[data-test="ns-model-list"]')).not.toBeNull();

    // The desktop popover has no scrim to tear down, so it closes on the
    // pointerdown itself and the click that follows belongs to the page.
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 5, clientY: 5 }));
    await nextTick();
    expect(document.querySelector('[data-test="ns-model-list"]')).toBeNull();

    covered.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(onCovered).toHaveBeenCalledTimes(1);
    covered.remove();
    w.unmount();
  });

  it("closes on Escape, like every other dropdown", async () => {
    window.innerWidth = 1280;
    const w = mountPicker();
    await w.get('[data-test="ns-model"]').trigger("focus");
    await nextTick();
    expect(document.querySelector('[data-test="ns-model-list"]')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(document.querySelector('[data-test="ns-model-list"]')).toBeNull();
    w.unmount();
  });

  it("keeps the panel open when its search field is clicked and resets on reopen", async () => {
    window.innerWidth = 1280;
    const w = mountPicker([
      { modelId: "gpt-5.5", name: "GPT 5.5" },
      { modelId: "claude-latest", name: "Claude Latest" },
    ]);
    const field = w.get('[data-test="ns-model"]');
    await field.trigger("focus");
    await nextTick();
    const search = w.get('[data-test="model-picker-search"]');
    await search.trigger("click");
    expect(w.find('[data-test="ns-model-list"]').exists()).toBe(true);
    await search.setValue("claude");
    expect(w.findAll('[data-test="model-option"]')).toHaveLength(1);

    (search.element as HTMLInputElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(w.find('[data-test="ns-model-list"]').exists()).toBe(false);

    await field.trigger("focus");
    await nextTick();
    expect((w.get('[data-test="model-picker-search"]').element as HTMLInputElement).value).toBe("");
    expect(w.findAll('[data-test="model-option"]')).toHaveLength(2);
    w.unmount();
  });

  it("closes on an outside pointerdown even while the search field has focus", async () => {
    window.innerWidth = 1280;
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const w = mountPicker();
    await w.get('[data-test="ns-model"]').trigger("focus");
    await w.get('[data-test="model-picker-search"]').setValue("gpt");
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 4, clientY: 4 }));
    await nextTick();
    expect(w.find('[data-test="ns-model-list"]').exists()).toBe(false);
    outside.remove();
    w.unmount();
  });

  it("closes when Tab moves focus out of the panel search", async () => {
    window.innerWidth = 1280;
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const w = mountPicker();
    await w.get('[data-test="ns-model"]').trigger("focus");
    const search = w.get('[data-test="model-picker-search"]');
    (search.element as HTMLInputElement).focus();
    (search.element as HTMLInputElement).dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    outside.focus();
    await nextTick();
    expect(w.find('[data-test="ns-model-list"]').exists()).toBe(false);
    outside.remove();
    w.unmount();
  });

  it("renders the model list as a glass surface", async () => {
    window.innerWidth = 1280;
    const w = mountPicker();
    await w.get('[data-test="ns-model"]').trigger("focus");
    await flushPromises();
    const list = document.querySelector<HTMLElement>('[data-test="ns-model-list"]')!;
    expect(list).not.toBeNull();
    const cls = list.className.split(/\s+/);
    expect(cls).toContain("bg-glass-strong");
    expect(cls).toContain("backdrop-blur-glass");
    expect(cls).toContain("shadow-glass-float");
    w.unmount();
  });
});
