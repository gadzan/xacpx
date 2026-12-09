import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import AgentPicker from "../../components/AgentPicker.vue";
import DirectoryPicker from "../../components/DirectoryPicker.vue";
import ModelPicker from "../../components/ModelPicker.vue";
import SelectMenu from "../../components/SelectMenu.vue";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient } from "./helpers";

const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");

function stubScrollIntoView(): ReturnType<typeof vi.fn> {
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: scroll });
  return scroll;
}

afterEach(() => {
  if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

function directoryResult(currentPath: string, parentPath?: string) {
  return {
    currentPath,
    ...(parentPath ? { parentPath } : {}),
    home: currentPath,
    roots: ["/"],
    entries: [
      { name: "child", path: `${currentPath}/child`, isDir: true, readable: true },
      { name: "file.txt", path: `${currentPath}/file.txt`, isDir: false, readable: true },
    ],
    truncated: false,
  };
}

describe("Model and Agent pickers", () => {
  it("keeps the full model id in titles and shows a clear selected check", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "gpt-5",
        models: [
          { modelId: "gpt-5", name: "GPT-5" },
          { modelId: "claude-sonnet-4-5-20250929", name: "Claude Sonnet long" },
        ],
        candidates: ["candidate-model-with-a-long-identifier"],
        locale: "en",
      },
    });
    await wrapper.get('[data-test="model-picker"]').trigger("focus");
    await flushPromises();

    const longRow = wrapper.get('[data-test="model-option"][data-model-id="claude-sonnet-4-5-20250929"]');
    expect(longRow.attributes("title")).toBe("Claude Sonnet long — claude-sonnet-4-5-20250929");
    expect(longRow.text()).toContain("claude-sonnet-4-5-20250929");
    const suggestion = wrapper.get('[data-test="model-suggestion"]');
    expect(suggestion.attributes("title")).toBe("candidate-model-with-a-long-identifier");
    expect(wrapper.get('[data-test="model-option"][data-model-id="gpt-5"]').find(".lucide-check").exists()).toBe(true);
    expect(wrapper.find('[data-test="model-picker-empty"]').exists()).toBe(false);
  });

  it("keeps the full Agent name and driver in titles and shows a clear selected check", async () => {
    const wrapper = mount(AgentPicker, {
      props: {
        modelValue: "codex",
        agents: [
          { name: "codex", driver: "codex", configured: true, installed: "builtin" },
          { name: "claude-sonnet-4-5", driver: "claude", configured: true, installed: "yes" },
        ],
        locale: "en",
      },
    });
    await wrapper.get('[data-test="agent-picker"]').trigger("focus");
    await flushPromises();

    const row = wrapper.get('[data-test="agent-option-claude-sonnet-4-5"]');
    expect(row.attributes("title")).toBe("claude-sonnet-4-5 — claude");
    expect(row.text()).toContain("claude");
    expect(wrapper.get('[data-test="agent-option-codex"]').find(".lucide-check").exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-picker-empty"]').exists()).toBe(false);
  });

  it("visibly highlights AgentPicker options as arrow keys move before Enter", async () => {
    const wrapper = mount(AgentPicker, {
      props: {
        modelValue: "codex",
        agents: [
          { name: "codex", driver: "codex", configured: true },
          { name: "claude", driver: "claude", configured: true },
        ],
        locale: "en",
      },
      attachTo: document.body,
    });
    const input = wrapper.get('[data-test="agent-picker"]');
    (input.element as HTMLInputElement).focus();
    await flushPromises();
    await input.trigger("keydown", { key: "ArrowDown" });
    await flushPromises();
    expect(wrapper.get('[data-test="agent-option-codex"]').attributes("data-highlighted")).toBe("true");
    expect(wrapper.get('[data-test="agent-option-codex"]').classes()).toContain("bg-fill-hover");

    await input.trigger("keydown", { key: "ArrowDown" });
    await flushPromises();
    expect(wrapper.get('[data-test="agent-option-codex"]').attributes("data-highlighted")).toBeUndefined();
    expect(wrapper.get('[data-test="agent-option-claude"]').attributes("data-highlighted")).toBe("true");
    expect(wrapper.get('[data-test="agent-option-claude"]').classes()).toContain("bg-fill-hover");

    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("select")?.at(-1)).toEqual(["claude"]);
    wrapper.unmount();
  });

  it("scrolls the highlighted model into view as the keyboard moves", async () => {
    const scroll = stubScrollIntoView();
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "",
        models: Array.from({ length: 24 }, (_, index) => ({ modelId: `model-${index}`, name: `Model ${index}` })),
        locale: "en",
      },
      attachTo: document.body,
    });
    const input = wrapper.get('[data-test="model-picker"]');
    (input.element as HTMLInputElement).focus();
    await flushPromises();
    await input.setValue("model");
    await input.trigger("keydown", { key: "ArrowDown" });
    await flushPromises();

    expect(scroll).toHaveBeenCalled();
    expect(scroll).toHaveBeenLastCalledWith({ block: "nearest" });
    wrapper.unmount();
  });

  it("does not select a model while an IME composition is active", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "",
        models: [{ modelId: "gpt-5", name: "GPT-5" }],
        locale: "en",
      },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();
    const search = wrapper.get('[data-test="model-picker-search"]');
    await search.trigger("compositionstart");
    await search.setValue("gpt");
    await search.trigger("keydown", { key: "ArrowDown" });
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();

    await search.trigger("compositionend");
    await search.trigger("keydown", { key: "ArrowDown" });
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["gpt-5"]);
    wrapper.unmount();
  });

  it("does not commit an Agent while an IME composition is active", async () => {
    const wrapper = mount(AgentPicker, {
      props: {
        modelValue: "codex",
        agents: [{ name: "codex", driver: "codex", configured: true }],
        locale: "en",
      },
      attachTo: document.body,
    });
    const input = wrapper.get('[data-test="agent-picker"]');
    (input.element as HTMLInputElement).focus();
    await flushPromises();
    await input.trigger("compositionstart");
    await input.setValue("clau");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("commit")).toBeUndefined();
    expect(wrapper.emitted("select")).toBeUndefined();

    await input.trigger("compositionend");
    await input.trigger("blur");
    expect(wrapper.emitted("commit")?.at(-1)).toEqual(["clau"]);
    wrapper.unmount();
  });

  it("closes a searched model panel with Escape and returns focus", async () => {
    const wrapper = mount(ModelPicker, {
      props: {
        modelValue: "gpt-5",
        models: [{ modelId: "gpt-5", name: "GPT-5" }, { modelId: "o3", name: "O3" }],
        locale: "en",
      },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();
    const search = wrapper.get('[data-test="model-picker-search"]');
    await search.setValue("gpt");
    await search.trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    expect(document.activeElement).toBe(wrapper.get('[data-test="model-picker"]').element);
    wrapper.unmount();
  });

  it("keeps refresh single-flight and exposes a busy refresh state", async () => {
    const wrapper = mount(ModelPicker, {
      props: { modelValue: "", models: [{ modelId: "gpt-5" }], locale: "en" },
    });
    const button = wrapper.get('[data-test="model-picker-refresh"]');
    (button.element as HTMLButtonElement).click();
    (button.element as HTMLButtonElement).click();
    expect(wrapper.emitted("refresh")).toHaveLength(1);
    await nextTick();
    await wrapper.setProps({ refreshing: true });
    expect(button.attributes("aria-busy")).toBe("true");
    expect(button.attributes("disabled")).toBeDefined();
    expect(button.find('[data-test="model-picker-refreshing"]').exists()).toBe(true);
  });
});

describe("SelectMenu", () => {
  it("moves Home and End through the list, scrolls the highlight, selects, and returns focus", async () => {
    const scroll = stubScrollIntoView();
    const options = Array.from({ length: 9 }, (_, index) => ({
      value: `e${index}`,
      label: `Effort ${index}`,
      testId: `effort-${index}`,
      disabled: index === 1,
    }));
    const wrapper = mount(SelectMenu, {
      props: { modelValue: "", groups: [{ label: "Efforts", options }], ariaLabel: "Effort", dataTest: "effort" },
      attachTo: document.body,
    });
    const trigger = wrapper.get('[data-test="effort"]');
    await trigger.trigger("click");
    await flushPromises();
    const search = wrapper.get('[data-test="select-menu-search"]');
    await search.trigger("keydown", { key: "ArrowDown" });
    await search.trigger("keydown", { key: "ArrowDown" });
    await flushPromises();
    // Index 1 is disabled, so the second navigable row is e2, visibly highlighted.
    expect(wrapper.get('[data-test="effort-1"]').attributes("data-highlighted")).toBeUndefined();
    expect(wrapper.get('[data-test="effort-2"]').attributes("data-highlighted")).toBe("true");
    expect(wrapper.get('[data-test="effort-2"]').classes()).toContain("bg-fill-hover");

    await search.trigger("keydown", { key: "End" });
    await flushPromises();
    expect(scroll).toHaveBeenCalled();
    expect(scroll).toHaveBeenLastCalledWith({ block: "nearest" });
    expect(wrapper.get('[data-test="effort-8"]').attributes("data-highlighted")).toBe("true");
    expect(wrapper.get('[data-test="effort-8"]').classes()).toContain("bg-fill-hover");
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["e8"]);
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);

    await trigger.trigger("click");
    await flushPromises();
    const reopened = wrapper.get('[data-test="select-menu-search"]');
    await reopened.trigger("keydown", { key: "Home" });
    await flushPromises();
    expect(wrapper.get('[data-test="effort-0"]').attributes("data-highlighted")).toBe("true");
    expect(wrapper.get('[data-test="effort-0"]').classes()).toContain("bg-fill-hover");
    await reopened.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["e0"]);
    wrapper.unmount();
  });

  it("closes on Escape and returns focus without selecting", async () => {
    const wrapper = mount(SelectMenu, {
      props: {
        modelValue: "",
        groups: [{ options: [{ value: "a", label: "Alpha", testId: "alpha" }] }],
        ariaLabel: "Choice",
        dataTest: "choice",
      },
      attachTo: document.body,
    });
    const trigger = wrapper.get('[data-test="choice"]');
    await trigger.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="alpha"]').trigger("keydown", { key: "Escape" });
    await flushPromises();
    expect(wrapper.find('[data-dd-panel]').exists()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    wrapper.unmount();
  });

  it("renders a clear empty state and keeps the full option title", async () => {
    const wrapper = mount(SelectMenu, {
      props: {
        modelValue: "",
        groups: [{ options: [{ value: "a", label: "Alpha", sub: "/very/long/path/to/alpha", testId: "alpha" }] }],
        ariaLabel: "Choice",
        dataTest: "choice",
        searchable: true,
        locale: "en",
      },
    });
    await wrapper.get('[data-test="choice"]').trigger("click");
    await flushPromises();
    const row = wrapper.get('[data-test="alpha"]');
    expect(row.attributes("title")).toBe("Alpha — /very/long/path/to/alpha");
    expect(row.find(".lucide-check").exists()).toBe(false);
    await wrapper.get('[data-test="select-menu-search"]').setValue("missing");
    expect(wrapper.find('[data-test="select-menu-empty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="select-menu-empty"]').text()).toContain("No matches");
  });
});

describe("DirectoryPicker", () => {
  it("renders breadcrumbs, navigates from a crumb, and goes up to the parent", async () => {
    const fake = fakeClient({
      "plugin.admin.browseDir": (input) => {
        const path = (input as { path?: string }).path ?? "/root/sub";
        if (path === "/root/sub") return directoryResult("/root/sub", "/root");
        if (path === "/root") return directoryResult("/root", "/");
        return directoryResult("/");
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DirectoryPicker, {
      props: { store, instanceId: "i1", initialPath: "/root/sub" },
      global: { stubs: { teleport: true } },
    });
    await flushPromises();

    const crumbs = wrapper.findAll('[data-test="dp-crumb"]');
    expect(crumbs).toHaveLength(3);
    expect(crumbs[0].attributes("data-crumb-path")).toBe("/");
    expect(crumbs[1].attributes("data-crumb-path")).toBe("/root");
    expect(crumbs[2].attributes("aria-current")).toBe("page");
    expect(crumbs[2].attributes("title")).toBe("/root/sub");

    await wrapper.get('[data-test="dp-crumb"][data-crumb-path="/root"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="dp-path"]').element).toHaveProperty("value", "/root");
    await wrapper.get('[data-test="dp-up"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="dp-path"]').element).toHaveProperty("value", "/");
    expect(fake.calls.filter((call) => call.name === "plugin.admin.browseDir").map((call) => (call.input as { path?: string }).path))
      .toEqual(["/root/sub", "/root", "/"]);
  });

  it("retries a failed directory load in place", async () => {
    let attempts = 0;
    const fake = fakeClient({
      "plugin.admin.browseDir": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("boom");
        return directoryResult("/root", "/");
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DirectoryPicker, {
      props: { store, instanceId: "i1", initialPath: "/root" },
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="dp-error"]').text()).toContain("boom");
    await wrapper.get('[data-test="dp-retry"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="dp-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="dp-path"]').element).toHaveProperty("value", "/root");
    expect(attempts).toBe(2);
  });

  it("renders Windows drive crumbs without splitting the drive letter", async () => {
    const fake = fakeClient({
      "plugin.admin.browseDir": (input) => {
        const path = (input as { path?: string }).path ?? "C:\\work\\app";
        return directoryResult(path, path === "C:\\work\\app" ? "C:\\work" : undefined);
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DirectoryPicker, {
      props: { store, instanceId: "i1", initialPath: "C:\\work\\app" },
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    const crumbs = wrapper.findAll('[data-test="dp-crumb"]');
    expect(crumbs.map((crumb) => crumb.text())).toEqual(["C:", "work", "app"]);
    expect(crumbs.map((crumb) => crumb.attributes("data-crumb-path"))).toEqual(["C:\\", "C:\\work", "C:\\work\\app"]);
  });

  it("drops a late response after the instance path changed", async () => {
    const first = deferred<ReturnType<typeof directoryResult>>();
    let calls = 0;
    const fake = fakeClient({
      "plugin.admin.browseDir": () => {
        calls += 1;
        return calls === 1 ? first.promise : directoryResult("/two", "/");
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(DirectoryPicker, {
      props: { store, instanceId: "i1" },
      global: { stubs: { teleport: true } },
    });
    await flushPromises();
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    expect(wrapper.get('[data-test="dp-path"]').element).toHaveProperty("value", "/two");

    first.resolve(directoryResult("/stale", "/"));
    await flushPromises();
    expect(wrapper.get('[data-test="dp-path"]').element).toHaveProperty("value", "/two");
  });
});
