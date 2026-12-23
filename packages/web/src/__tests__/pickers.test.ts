import { describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AgentPicker from "../components/AgentPicker.vue";
import ModelPicker from "../components/ModelPicker.vue";
import SelectMenu from "../components/SelectMenu.vue";
import { computeDropdownHorizontalPlacement, measureDropdownPlacement } from "../lib/use-dropdown";

describe("AgentPicker", () => {
  it("groups configured and discovered agents with installed state and keeps custom input", async () => {
    const wrapper = mount(AgentPicker, {
      props: {
        modelValue: "codex",
        agents: [
          { name: "codex", driver: "codex", configured: true, installed: "builtin" },
          { name: "claude", driver: "claude", configured: true, installed: "yes" },
          { name: "omp", driver: "omp", configured: false, installed: "unknown" },
        ],
        locale: "en",
      },
    });
    await wrapper.get('[data-test="agent-picker"]').trigger("focus");
    await flushPromises();
    expect(wrapper.text()).toContain("Configured Agents");
    expect(wrapper.text()).toContain("Available Agents");
    expect(wrapper.get('[data-test="agent-option-codex"]').text()).toContain("Installed");
    await wrapper.get('[data-test="agent-option-omp"]').trigger("mousedown");
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["omp"]);
    expect(wrapper.emitted("select")?.at(-1)).toEqual(["omp"]);

    await wrapper.get('[data-test="agent-picker"]').setValue("custom-agent");
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["custom-agent"]);
  });

  it("does not commit when focus leaves without a value change", async () => {
    const wrapper = mount(AgentPicker, {
      props: { modelValue: "codex", agents: [{ name: "codex", driver: "codex" }], locale: "en" },
    });
    const input = wrapper.get('[data-test="agent-picker"]');
    await input.trigger("focus");
    await input.trigger("blur");
    expect(wrapper.emitted("commit")).toBeUndefined();
  });

  it("marks every Agent row, and the closed field, with that Agent's own logo", async () => {
    const wrapper = mount(AgentPicker, {
      props: {
        modelValue: "codex",
        agents: [
          { name: "codex", driver: "codex", configured: true },
          { name: "claude", driver: "claude", configured: true },
        ],
        locale: "en",
      },
    });
    // Closed: the field carries the valuable mark, not a magnifier.
    const closed = wrapper.get('[data-test="agent-picker"]').element.parentElement!;
    const triggerMark = closed.querySelector('[data-test="agent-icon"]');
    expect(triggerMark?.getAttribute("data-driver")).toBe("codex");
    expect(closed.querySelector(".lucide-search")).toBeNull();

    await wrapper.get('[data-test="agent-picker"]').trigger("focus");
    await flushPromises();
    // Open: the field swaps the mark for the search glyph, and each row has its own.
    expect(closed.querySelector('[data-test="agent-icon"]')).toBeNull();
    expect(wrapper.find('[data-test="agent-option-codex"]').get('[data-test="agent-icon"]').attributes("data-driver")).toBe("codex");
    expect(wrapper.find('[data-test="agent-option-claude"]').get('[data-test="agent-icon"]').attributes("data-driver")).toBe("claude");
  });
});

describe("ModelPicker", () => {
  it("combines detected models and agent candidates without discarding a custom model", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "custom-model",
        models: [{ modelId: "gpt-5", name: "GPT-5" }],
        candidates: ["gpt-5", "o3"],
        locale: "en",
      },
    });
    await wrapper.get('[data-test="model-picker"]').trigger("focus");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="gpt-5"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-suggestion"][data-model-id="o3"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="model-picker"]').element as HTMLInputElement).value).toBe("custom-model");
    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    expect(wrapper.emitted("refresh")).toHaveLength(1);
  });

  it("moves the highlight with arrows and selects the highlighted model with Enter", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "",
        models: [{ modelId: "gpt-5", name: "GPT-5" }],
        candidates: ["o3"],
        locale: "en",
      },
      attachTo: document.body,
    });
    const input = wrapper.get('[data-test="model-picker"]');
    (input.element as HTMLInputElement).focus();
    await flushPromises();
    await input.setValue("gpt");
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["gpt-5"]);
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("selects the highlighted row with Space and returns focus on Escape", async () => {
    const wrapper = mount(ModelPicker, {
      props: { modelValue: "", models: [{ modelId: "gpt-5" }], candidates: ["o3"], locale: "en" },
      attachTo: document.body,
    });
    const input = wrapper.get('[data-test="model-picker"]');
    (input.element as HTMLInputElement).focus();
    await flushPromises();
    await input.setValue("o");
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: " " });
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["o3"]);

    await input.trigger("click");
    await flushPromises();
    await input.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    expect(document.activeElement).toBe(input.element);
    wrapper.unmount();
  });

  it("opens the toggle with Space and keeps Escape from reopening the panel on focus return", async () => {
    const wrapper = mount(ModelPicker, {
      props: { modelValue: "", models: [{ modelId: "gpt-5" }], locale: "en" },
      attachTo: document.body,
    });
    const toggle = wrapper.get('[data-test="model-picker-toggle"]');
    const input = wrapper.get('[data-test="model-picker"]');
    (toggle.element as HTMLElement).focus();
    await toggle.trigger("keydown", { key: " " });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(true);

    await toggle.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    expect(document.activeElement).toBe(input.element);
    wrapper.unmount();
  });

  it("selects with Space from the toggle without reopening the panel", async () => {
    const wrapper = mount(ModelPicker, {
      props: { modelValue: "", models: [{ modelId: "gpt-5" }], locale: "en" },
      attachTo: document.body,
    });
    const toggle = wrapper.get('[data-test="model-picker-toggle"]');
    (toggle.element as HTMLElement).focus();
    await toggle.trigger("keydown", { key: " " });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(true);

    await toggle.trigger("keydown", { key: "ArrowDown" });
    await toggle.trigger("keydown", { key: " " });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual([""]);
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("always shows a container-ringed filter when the panel opens, even for a short list", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "gpt-5",
        models: [{ modelId: "gpt-5", name: "GPT-5" }, { modelId: "o3-mini", name: "O3 Mini" }],
        locale: "en",
      },
    });
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();

    const search = wrapper.get('[data-test="model-picker-search"]');
    expect(search.attributes("type")).toBe("search");
    expect(search.attributes("data-ring")).toBe("container");
    expect(search.attributes("placeholder")).toBe("Filter options");
    expect(search.attributes("aria-label")).toBe("Filter options");
  });

  it("filters models and suggestions without committing, then clears the filter on reopen", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "gpt-5",
        models: [{ modelId: "gpt-5", name: "GPT-5" }, { modelId: "o3-mini", name: "O3 Mini" }],
        candidates: ["claude-sonnet"],
        locale: "en",
      },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();

    const search = wrapper.get('[data-test="model-picker-search"]');
    await search.setValue("MINI");
    expect(wrapper.find('[data-test="model-option"][data-model-id="gpt-5"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="model-option"][data-model-id="o3-mini"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-picker-default"]').exists()).toBe(false);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await search.setValue("CLAUDE");
    expect(wrapper.find('[data-test="model-option"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="model-suggestion"][data-model-id="claude-sonnet"]').exists()).toBe(true);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await search.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="model-picker-search"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.findAll('[data-test="model-option"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it("keeps the typed filter when the main input opens a closed panel", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "",
        models: [{ modelId: "gpt-5", name: "GPT-5" }, { modelId: "o3-mini", name: "O3 Mini" }],
        locale: "en",
      },
    });
    await wrapper.get('[data-test="model-picker"]').setValue("MINI");
    await flushPromises();

    expect(wrapper.find('[data-dd-panel]').exists()).toBe(true);
    expect((wrapper.get('[data-test="model-picker-search"]').element as HTMLInputElement).value).toBe("MINI");
    expect(wrapper.find('[data-test="model-option"][data-model-id="gpt-5"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="model-option"][data-model-id="o3-mini"]').exists()).toBe(true);
  });

  it("navigates and selects from the filter, ignores Space there, and returns focus on Escape", async () => {
    const wrapper = mount(ModelPicker, {
      props: { modelValue: "", models: [{ modelId: "gpt-5" }], candidates: ["o3"], locale: "en" },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();
    const input = wrapper.get('[data-test="model-picker"]');
    const search = wrapper.get('[data-test="model-picker-search"]');
    (search.element as HTMLInputElement).focus();

    await search.setValue("o");
    await search.trigger("keydown", { key: "ArrowDown" });
    await search.trigger("keydown", { key: " " });
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["o3"]);

    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();
    (wrapper.get('[data-test="model-picker-search"]').element as HTMLInputElement).focus();
    await wrapper.get('[data-test="model-picker-search"]').trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    expect(document.activeElement).toBe(input.element);
    wrapper.unmount();
  });

  it("always bounds dropdown height with overflow scrolling for long model lists", async () => {
    const models = Array.from({ length: 40 }, (_, index) => ({ modelId: `model-${index}`, name: `Model ${index}` }));
    const wrapper = mount(ModelPicker, {
      props: { modelValue: "", models, locale: "en" },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="model-picker"]').trigger("click");
    await flushPromises();
    const panel = wrapper.get('[data-dd-panel]');
    expect(panel.classes()).toContain("max-h-80");
    expect(panel.classes()).toContain("overflow-hidden");
    const list = panel.get('[data-test="model-picker-list"]');
    expect(list.classes()).toContain("overflow-y-auto");
    expect(list.classes()).toContain("overscroll-contain");
    expect((panel.element as HTMLElement).style.maxHeight).toBe("320px");
    wrapper.unmount();
  });
});

describe("SelectMenu", () => {
  it("selects grouped values and exposes a search field for long lists", async () => {
    const wrapper = mount(SelectMenu, {
      props: {
        modelValue: "",
        groups: [{ label: "Efforts", options: [
          { value: "", label: "Default", testId: "effort-default" },
          ...Array.from({ length: 8 }, (_, index) => ({ value: `e${index}`, label: `Effort ${index}`, testId: "effort-option" })),
        ] }],
        ariaLabel: "Effort",
      },
    });
    await wrapper.get("button").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="select-menu-search"]').exists()).toBe(true);
    await wrapper.get('[data-test="effort-option"][data-value="e3"]').trigger("mousedown");
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["e3"]);
  });

  it("localizes its empty state and its placeholder, and keeps the capped in-panel scroll", async () => {
    const zh = mount(SelectMenu, {
      props: { modelValue: "", groups: [], ariaLabel: "模型", locale: "zh" },
    });
    await zh.get("button").trigger("click");
    await flushPromises();
    expect(zh.get("button").text()).toContain("请选择…");
    expect(zh.text()).toContain("没有匹配项");
    const panel = zh.get('[data-dd-panel]');
    expect(panel.classes()).toEqual(expect.arrayContaining(["max-h-80", "overflow-hidden"]));
    expect(panel.get('[data-test="select-menu-list"]').classes()).toEqual(expect.arrayContaining(["overflow-y-auto", "overscroll-contain", "thin-scroll"]));
    expect((panel.element as HTMLElement).style.maxHeight).toBe("320px");

    const en = mount(SelectMenu, { props: { modelValue: "", groups: [], locale: "en" } });
    await en.get("button").trigger("click");
    await flushPromises();
    expect(en.text()).toContain("No matches");
  });
});

describe("computeDropdownHorizontalPlacement (UX-016 §5)", () => {
  it("keeps a left-aligned panel on the trigger edge when it fits", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 531, triggerWidth: 157, clipLeft: 478, clipRight: 962, minWidth: 240, maxWidth: 320,
    });
    expect(fit.width).toBe(240);
    expect(fit.align).toBe("start");
    expect(fit.offsetX).toBe(0);
    expect(fit.maxWidth).toBe(320);
    expect(fit.availWidth).toBe(484);
  });

  it("flips to end alignment when a left-aligned panel would cross the clip edge", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 848, triggerWidth: 105, clipLeft: 478, clipRight: 962, minWidth: 240, maxWidth: 384,
    });
    expect(fit.align).toBe("end");
    expect(fit.width).toBe(240);
    expect(fit.offsetX).toBe(-135);
    expect(fit.offsetX).toBe(fit.width * -1 + 105);
    // End-aligned right edge lands on the trigger's right edge, inside the band.
    expect(848 + fit.offsetX + fit.width).toBe(953);
    expect(848 + fit.offsetX).toBeGreaterThanOrEqual(478);
  });

  it("pins to the left clip edge when even end alignment would spill", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 100, triggerWidth: 200, clipLeft: 90, clipRight: 380, minWidth: 240, maxWidth: 360, desiredWidth: 290,
    });
    // The content's 290px natural width fills the whole 290px band, so the
    // panel pins to the band's left edge rather than overflowing either side.
    expect(fit.width).toBe(290);
    expect(fit.align).toBe("end");
    expect(fit.offsetX).toBe(-10);
    expect(100 + fit.offsetX).toBe(90);
    expect(100 + fit.offsetX + fit.width).toBeLessThanOrEqual(380);
  });

  it("keeps the minimum width inside a 320px phone band via end alignment", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 163, triggerWidth: 145, clipLeft: 8, clipRight: 312, minWidth: 260, maxWidth: 360,
    });
    expect(fit.availWidth).toBe(304);
    expect(fit.minWidth).toBe(260);
    expect(fit.maxWidth).toBe(304);
    expect(fit.width).toBe(260);
    expect(fit.align).toBe("end");
    expect(fit.offsetX).toBe(-115);
    expect(163 + fit.offsetX).toBe(48);
    expect(163 + fit.offsetX + fit.width).toBe(308);
  });

  it("degrades below the minimum when the band itself is narrower than it", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 120, triggerWidth: 120, clipLeft: 8, clipRight: 248, minWidth: 260, maxWidth: 360,
    });
    expect(fit.availWidth).toBe(240);
    expect(fit.minWidth).toBe(240);
    expect(fit.maxWidth).toBe(240);
    expect(fit.width).toBe(240);
    expect(fit.offsetX).toBe(-112);
    expect(120 + fit.offsetX).toBe(8);
    expect(120 + fit.offsetX + fit.width).toBe(248);
  });

  it("clamps a wider-than-cap content width to the component cap inside the band", () => {
    // Long model ids widen a `w-max` panel: a 420px natural width must not be
    // allowed to push the right edge past the clip edge.
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 696, triggerWidth: 144, clipLeft: 478, clipRight: 962, minWidth: 260, maxWidth: 360, desiredWidth: 420,
    });
    expect(fit.width).toBe(360);
    expect(fit.maxWidth).toBe(360);
    expect(696 + fit.offsetX + fit.width).toBeLessThanOrEqual(962);
  });

  it("keeps a wider trigger at its own width with no shift", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 100, triggerWidth: 294, clipLeft: 8, clipRight: 1432, minWidth: 240, maxWidth: 384,
    });
    expect(fit.width).toBe(294);
    expect(fit.align).toBe("start");
    expect(fit.offsetX).toBe(0);
  });

  it("honours a preferred end alignment through the shared computation", () => {
    // SelectMenu bottom-end: the panel right-aligns to the trigger even
    // though a start-aligned panel would also fit (CR-014 P3-1).
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 848, triggerWidth: 105, clipLeft: 478, clipRight: 962, minWidth: 240, maxWidth: 384, desiredWidth: 300, preferredAlign: "end",
    });
    expect(fit.align).toBe("end");
    expect(fit.width).toBe(300);
    expect(fit.offsetX).toBe(-195);
    expect(848 + fit.offsetX + fit.width).toBe(953);
    expect(848 + fit.offsetX).toBeGreaterThanOrEqual(478);
  });

  it("pins a preferred end alignment to the left clip edge instead of spilling past it", () => {
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 100, triggerWidth: 105, clipLeft: 95, clipRight: 400, minWidth: 240, maxWidth: 384, desiredWidth: 304, preferredAlign: "end",
    });
    // End-aligned, the left edge would land at 100 + (105-304) = -99, past the
    // 95 clip edge: the shared computation pins it to clipLeft.
    expect(fit.align).toBe("end");
    expect(fit.width).toBe(304);
    expect(fit.offsetX).toBe(-5);
    expect(100 + fit.offsetX).toBe(95);
    expect(100 + fit.offsetX + fit.width).toBeLessThanOrEqual(400);
  });

  it("does not shrink a full-width mobile trigger below its own width", () => {
    // A 366px mobile Agent trigger must keep 366px even though the component
    // cap is 320px (UX-016 §4.2: trigger整行时即 366/296，无偏移).
    const fit = computeDropdownHorizontalPlacement({
      triggerLeft: 12, triggerWidth: 366, clipLeft: 8, clipRight: 382, minWidth: 240, maxWidth: 320,
    });
    expect(fit.width).toBe(366);
    expect(fit.align).toBe("start");
    expect(fit.offsetX).toBe(0);
    // The cap the panel wears never drops below its own width.
    expect(fit.maxWidth).toBe(366);
  });
});

describe("measureDropdownPlacement horizontal band", () => {
  it("stays neutral under jsdom's zeroed geometry", () => {
    const el = document.createElement("button");
    const fit = measureDropdownPlacement(el);
    expect(fit.upward).toBe(false);
    expect(fit.maxHeight).toBeNull();
    expect(fit.clipLeft).toBe(8);
    expect(fit.clipRight).toBe(window.innerWidth - 8);
    expect(fit.availWidth).toBe(Math.max(0, window.innerWidth - 16));
  });
});
