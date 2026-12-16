import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { Bot, Hash, MessageSquare, Users } from "lucide-vue-next";
import WindowTabStrip from "../../components/WindowTabStrip.vue";
import type { WindowTabItem } from "../../components/WindowTabStrip.vue";
import {
  clearWindowTabsStorage,
  readWindowTabs,
  writeWindowTabs,
} from "../../lib/window-tabs";
import type { ThreadScope } from "../../thread/store";

const PREFIX = "xacpx.windowTabs.v1.";

function storageKey(account: string): string {
  return `${PREFIX}${encodeURIComponent(account)}`;
}

function validScopes(count: number, instanceId = "i1"): ThreadScope[] {
  return Array.from({ length: count }, (_, index) => ({
    instanceId,
    threadId: `t${index}`,
  }));
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("window tabs persistence", () => {
  it("never touches storage for an unidentified or blank account", () => {
    localStorage.setItem(`${PREFIX}null`, "seed-null");
    localStorage.setItem(PREFIX, "seed-empty");
    localStorage.setItem(`${PREFIX}%20`, "seed-space");
    const before = Object.fromEntries(Object.entries(localStorage));

    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");

    for (const account of [null, "", "   ", "\t\n"]) {
      expect(readWindowTabs(account)).toEqual({ tabs: [], activeKey: null });
      writeWindowTabs(account, [{ instanceId: "i1", threadId: "t1" }], "i1:t1");
      clearWindowTabsStorage(account);
    }

    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(Object.fromEntries(Object.entries(localStorage))).toEqual(before);
  });

  it("round-trips tabs and the active key under a versioned payload", () => {
    const tabs = [
      { instanceId: "i1", threadId: "t1" },
      { instanceId: "i2", threadId: "t2" },
    ];
    writeWindowTabs("local", tabs, "i2:t2");
    const raw = JSON.parse(localStorage.getItem(storageKey("local"))!) as Record<string, unknown>;
    expect(raw).toEqual({ version: 1, tabs, activeKey: "i2:t2" });
    expect(readWindowTabs("local")).toEqual({ tabs, activeKey: "i2:t2" });
  });

  it("dedupes, caps at 32, rejects malformed entries, and falls back on a bad activeKey", () => {
    const stored = {
      version: 1,
      tabs: [
        null,
        "nope",
        [],
        { instanceId: "", threadId: "t1" },
        { instanceId: "i1", threadId: "  " },
        { instanceId: 5, threadId: "t1" },
        { instanceId: "i1", threadId: "t1", extra: "ignored" },
        { instanceId: "i1", threadId: "t1" },
        ...validScopes(40, "i2"),
      ],
      activeKey: "missing:key",
    };
    localStorage.setItem(storageKey("local"), JSON.stringify(stored));
    const read = readWindowTabs("local");
    expect(read.tabs).toHaveLength(32);
    expect(read.tabs[0]).toEqual({ instanceId: "i1", threadId: "t1" });
    expect(new Set(read.tabs.map((tab) => `${tab.instanceId}:${tab.threadId}`)).size).toBe(32);
    expect(read.activeKey).toBe("i1:t1");

    writeWindowTabs(
      "local",
      [
        { instanceId: "i1", threadId: "t1" },
        { instanceId: "i1", threadId: "t1" },
        ...validScopes(40, "i3"),
      ],
      "not-there",
    );
    const written = JSON.parse(localStorage.getItem(storageKey("local"))!) as {
      version: number;
      tabs: ThreadScope[];
      activeKey: string | null;
    };
    expect(written.version).toBe(1);
    expect(written.tabs).toHaveLength(32);
    expect(written.activeKey).toBe("i1:t1");
    expect(readWindowTabs("local")).toEqual({ tabs: written.tabs, activeKey: "i1:t1" });

    // No tabs means no active key, even when one was requested.
    writeWindowTabs("local", [], "i1:t1");
    expect(readWindowTabs("local")).toEqual({ tabs: [], activeKey: null });
  });

  it("isolates accounts and encodes special characters into the storage key", () => {
    const account = "relay:alice 张三/100%";
    const tabs = [{ instanceId: "i1", threadId: "t1" }];
    writeWindowTabs(account, tabs, "i1:t1");
    expect(localStorage.getItem(`${PREFIX}${encodeURIComponent(account)}`)).toBeTruthy();
    expect(localStorage.getItem(`${PREFIX}${account}`)).toBeNull();
    expect(readWindowTabs(account)).toEqual({ tabs, activeKey: "i1:t1" });
    expect(readWindowTabs("relay:bob")).toEqual({ tabs: [], activeKey: null });

    writeWindowTabs("relay:bob", [{ instanceId: "i2", threadId: "t2" }], "i2:t2");
    clearWindowTabsStorage(account);
    expect(localStorage.getItem(`${PREFIX}${encodeURIComponent(account)}`)).toBeNull();
    expect(readWindowTabs("relay:bob")).toEqual({
      tabs: [{ instanceId: "i2", threadId: "t2" }],
      activeKey: "i2:t2",
    });
  });

  it("degrades safely on corrupt, missing, or wrong-shaped storage", () => {
    expect(readWindowTabs("local")).toEqual({ tabs: [], activeKey: null });
    const key = storageKey("local");
    for (const raw of ["{not json", "null", "[]", JSON.stringify({ version: 2, tabs: [] }), JSON.stringify({ version: 1, tabs: "x" })]) {
      localStorage.setItem(key, raw);
      expect(readWindowTabs("local")).toEqual({ tabs: [], activeKey: null });
    }
  });

  it("swallows throwing localStorage methods", () => {
    const key = storageKey("local");
    localStorage.setItem(key, JSON.stringify({ version: 1, tabs: [{ instanceId: "i1", threadId: "t1" }], activeKey: "i1:t1" }));

    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readWindowTabs("local")).toEqual({ tabs: [], activeKey: null });
    getItem.mockRestore();

    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => writeWindowTabs("local", [{ instanceId: "i1", threadId: "t1" }], "i1:t1")).not.toThrow();
    setItem.mockRestore();

    const removeItem = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => clearWindowTabsStorage("local")).not.toThrow();
    removeItem.mockRestore();
  });
});

const baseTabs = (): WindowTabItem[] => [
  { key: "i1:t1", title: "Ship release", hint: "Ship release detail", kind: "direct", dirty: true, activity: "running" },
  { key: "i1:t2", title: "Review", kind: "group", activity: "pending" },
  { key: "i1:t3", title: "Topic", kind: "topic" },
  { key: "i1:t4", title: "Plain" },
];

function mountStrip(overrides: Record<string, unknown> = {}) {
  return mount(WindowTabStrip, {
    props: {
      tabs: baseTabs(),
      activeKey: "i1:t1",
      locale: "en",
      ...overrides,
    },
  });
}

describe("WindowTabStrip", () => {
  it("renders tab identity, kinds, active state, titles, and status dots", () => {
    const wrapper = mountStrip();
    expect(wrapper.find('[data-test="workbench-window-tabs"]').exists()).toBe(true);
    const tabs = wrapper.findAll('[data-test="workbench-window-tab"]');
    expect(tabs).toHaveLength(4);
    expect(tabs.map((tab) => tab.attributes("data-scope-key"))).toEqual(["i1:t1", "i1:t2", "i1:t3", "i1:t4"]);
    expect(tabs.map((tab) => tab.attributes("data-kind"))).toEqual(["direct", "group", "topic", "session"]);
    expect(tabs.map((tab) => tab.attributes("aria-selected"))).toEqual(["true", "false", "false", "false"]);
    expect(tabs[0]!.classes()).toContain("is-active");
    expect(tabs[1]!.classes()).not.toContain("is-active");
    expect(tabs.map((tab) => tab.attributes("draggable"))).toEqual(["true", "true", "true", "true"]);

    expect(tabs[0]!.findComponent(Bot).exists()).toBe(true);
    expect(tabs[1]!.findComponent(Users).exists()).toBe(true);
    expect(tabs[2]!.findComponent(Hash).exists()).toBe(true);
    expect(tabs[3]!.findComponent(MessageSquare).exists()).toBe(true);

    expect(tabs[0]!.get(".window-tab-label").classes()).toContain("window-tab-label");
    expect(tabs[0]!.get(".window-tab-label").attributes("title")).toBe("Ship release detail");
    expect(tabs[0]!.get(".window-tab-icon").attributes("title")).toBe("Ship release detail");
    expect(tabs[1]!.get(".window-tab-label").attributes("title")).toBe("Review");

    const running = tabs[0]!.get(".window-tab-activity");
    expect(running.classes()).toContain("is-running");
    expect(running.attributes("data-activity")).toBe("running");
    expect(running.attributes("title")).toBe("Running");
    expect(tabs[0]!.get(".window-tab-dirty").attributes("title")).toBe("Unsaved");

    const pending = tabs[1]!.get(".window-tab-activity");
    expect(pending.classes()).toContain("is-pending");
    expect(pending.attributes("data-activity")).toBe("pending");
    expect(pending.attributes("title")).toBe("Pending");
    expect(tabs[2]!.find(".window-tab-activity").exists()).toBe(false);

    for (const tab of tabs) {
      const close = tab.get('[data-test="workbench-window-tab-close"]');
      expect(close.attributes("title")).toBeTruthy();
      expect(close.attributes("aria-label")).toBeTruthy();
    }
    wrapper.unmount();
  });

  it("selects on root/main click, closes from the button and middle click, and ignores other buttons", async () => {
    const wrapper = mountStrip();
    const tabs = wrapper.findAll('[data-test="workbench-window-tab"]');

    await tabs[0]!.trigger("click");
    expect(wrapper.emitted("select")?.at(-1)).toEqual(["i1:t1"]);
    await tabs[1]!.get('button[role="tab"]').trigger("click");
    expect(wrapper.emitted("select")?.at(-1)).toEqual(["i1:t2"]);

    const close = tabs[0]!.get('[data-test="workbench-window-tab-close"]');
    expect(close.attributes("aria-label")).toContain("Ship release");
    const selectsBeforeClose = wrapper.emitted("select")?.length ?? 0;
    await close.trigger("click");
    expect(wrapper.emitted("close")?.at(-1)).toEqual(["i1:t1"]);
    expect(wrapper.emitted("select")?.length ?? 0).toBe(selectsBeforeClose);

    const wrongButton = new MouseEvent("auxclick", { button: 0, bubbles: true, cancelable: true });
    tabs[2]!.element.dispatchEvent(wrongButton);
    expect(wrongButton.defaultPrevented).toBe(false);
    expect(wrapper.emitted("close")).toHaveLength(1);

    const middle = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
    tabs[2]!.element.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    expect(wrapper.emitted("close")?.at(-1)).toEqual(["i1:t3"]);

    const zh = mountStrip({ locale: "zh" });
    const zhClose = zh.findAll('[data-test="workbench-window-tab-close"]')[0]!;
    expect(zhClose.attributes("title")).toContain("关闭");
    expect(zhClose.attributes("aria-label")).toContain("Ship release");
    zh.unmount();
    wrapper.unmount();
  });

  it("offers localized context-menu actions and closes the menu after an action", async () => {
    const wrapper = mountStrip();
    let tabs = wrapper.findAll('[data-test="workbench-window-tab"]');

    await tabs[1]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="workbench-window-menu-close"]').text()).toBe("Close tab");
    expect(wrapper.get('[data-test="workbench-window-menu-close-others"]').text()).toBe("Close others");
    expect(wrapper.get('[data-test="workbench-window-menu-close-all"]').text()).toBe("Close all");
    await wrapper.get('[data-test="workbench-window-menu-close"]').trigger("click");
    expect(wrapper.emitted("close")?.at(-1)).toEqual(["i1:t2"]);
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(false);

    await tabs[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    await wrapper.get('[data-test="workbench-window-menu-close-others"]').trigger("click");
    expect(wrapper.emitted("close-others")?.at(-1)).toEqual(["i1:t1"]);
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(false);

    await tabs[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    await wrapper.get('[data-test="workbench-window-menu-close-all"]').trigger("click");
    expect(wrapper.emitted("close-all")).toHaveLength(1);
    expect(wrapper.emitted("close-all")?.[0]).toEqual([]);
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(false);

    const zh = mountStrip({ locale: "zh" });
    tabs = zh.findAll('[data-test="workbench-window-tab"]');
    await tabs[0]!.trigger("contextmenu", { clientX: 4, clientY: 4 });
    expect(zh.get('[data-test="workbench-window-menu-close"]').text()).toContain("关闭标签页");
    expect(zh.get('[data-test="workbench-window-menu-close-others"]').text()).toContain("关闭其他");
    expect(zh.get('[data-test="workbench-window-menu-close-all"]').text()).toContain("关闭全部");
    zh.unmount();
    wrapper.unmount();
  });

  it("closes the menu on Escape and outside pointerdown, but keeps it for inside presses", async () => {
    const wrapper = mountStrip();
    const tabs = wrapper.findAll('[data-test="workbench-window-tab"]');

    await tabs[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(false);

    await tabs[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    const menu = wrapper.get('[data-test="workbench-window-tab-menu"]').element as HTMLElement;
    menu.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await nextTick();
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(true);
    await wrapper.get('[data-test="workbench-window-menu-close"]').trigger("click");
    expect(wrapper.emitted("close")?.at(-1)).toEqual(["i1:t1"]);

    await tabs[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await nextTick();
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("clamps the fixed menu inside the viewport with an 8px margin", async () => {
    const innerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth");
    const innerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 160, bottom: 120, width: 160, height: 120, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    try {
      const wrapper = mountStrip();
      const tabs = wrapper.findAll('[data-test="workbench-window-tab"]');
      await tabs[0]!.trigger("contextmenu", { clientX: 490, clientY: 390 });
      await nextTick();
      await flushPromises();
      let menu = wrapper.get('[data-test="workbench-window-tab-menu"]').element as HTMLElement;
      expect(Number.parseFloat(menu.style.left)).toBe(500 - 160 - 8);
      expect(Number.parseFloat(menu.style.top)).toBe(400 - 120 - 8);

      await tabs[1]!.trigger("contextmenu", { clientX: 1, clientY: 2 });
      await nextTick();
      await flushPromises();
      menu = wrapper.get('[data-test="workbench-window-tab-menu"]').element as HTMLElement;
      expect(Number.parseFloat(menu.style.left)).toBe(8);
      expect(Number.parseFloat(menu.style.top)).toBe(8);
      wrapper.unmount();
    } finally {
      rect.mockRestore();
      if (innerWidth) Object.defineProperty(window, "innerWidth", innerWidth);
      if (innerHeight) Object.defineProperty(window, "innerHeight", innerHeight);
    }
  });

  it("reorders tabs by drag and clears drag state, ignoring same-tab drops", async () => {
    const wrapper = mountStrip();
    const tabs = wrapper.findAll('[data-test="workbench-window-tab"]');
    const setData = vi.fn();

    await tabs[0]!.trigger("dragstart", { dataTransfer: { setData, effectAllowed: "" } });
    expect(setData).toHaveBeenCalledWith("text/x-xacpx-window-tab", "i1:t1");
    expect(tabs[0]!.classes()).toContain("is-dragging");
    await tabs[2]!.trigger("dragover");
    expect(tabs[2]!.classes()).toContain("is-over");
    await tabs[2]!.trigger("drop");
    expect(wrapper.emitted("reorder")?.at(-1)).toEqual([{ from: 0, to: 2 }]);

    await tabs[0]!.trigger("dragstart", { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
    expect(tabs[0]!.classes()).toContain("is-dragging");
    await tabs[0]!.trigger("drop");
    expect(wrapper.emitted("reorder")).toHaveLength(1);
    expect(tabs[0]!.classes()).not.toContain("is-dragging");
    expect(tabs[2]!.classes()).not.toContain("is-over");

    await tabs[0]!.trigger("dragstart", { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
    await tabs[1]!.trigger("dragover");
    await tabs[1]!.trigger("dragend");
    expect(tabs[0]!.classes()).not.toContain("is-dragging");
    expect(tabs[1]!.classes()).not.toContain("is-over");
    wrapper.unmount();
  });

  it("scrolls horizontally on wheel from the strip or a tab and prevents the default", () => {
    const wrapper = mountStrip();
    const scroller = wrapper.get(".window-tab-scroller").element as HTMLElement;
    scroller.scrollLeft = 10;
    const tab = wrapper.get('[data-test="workbench-window-tab"]').element;

    const vertical = new WheelEvent("wheel", { deltaX: 10, deltaY: 120, bubbles: true, cancelable: true });
    tab.dispatchEvent(vertical);
    expect(vertical.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(130);

    const horizontal = new WheelEvent("wheel", { deltaX: 80, deltaY: 5, bubbles: true, cancelable: true });
    wrapper.get('[data-test="workbench-window-tabs"]').element.dispatchEvent(horizontal);
    expect(horizontal.defaultPrevented).toBe(true);
    expect(scroller.scrollLeft).toBe(210);

    const idle = new WheelEvent("wheel", { deltaX: 0, deltaY: 0, bubbles: true, cancelable: true });
    tab.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);
    expect(scroller.scrollLeft).toBe(210);
    wrapper.unmount();
  });

  it("scrolls the active tab into view when the active key changes or tabs populate", async () => {
    const original = Element.prototype.scrollIntoView;
    const scrollSpy = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollSpy,
    });
    try {
      const wrapper = mountStrip();
      await nextTick();
      await flushPromises();
      expect(scrollSpy).toHaveBeenCalledWith({ inline: "nearest" });
      expect(scrollSpy.mock.contexts.at(-1)).toBe(wrapper.get('[data-scope-key="i1:t1"]').element);

      scrollSpy.mockClear();
      await wrapper.setProps({ activeKey: "i1:t3" });
      await nextTick();
      await flushPromises();
      expect(scrollSpy).toHaveBeenCalledWith({ inline: "nearest" });
      expect(scrollSpy.mock.contexts.at(-1)).toBe(wrapper.get('[data-scope-key="i1:t3"]').element);
      wrapper.unmount();

      scrollSpy.mockClear();
      const empty = mount(WindowTabStrip, { props: { tabs: [], activeKey: null, locale: "en" } });
      await flushPromises();
      expect(scrollSpy).not.toHaveBeenCalled();
      await empty.setProps({ tabs: baseTabs(), activeKey: "i1:t2" });
      await nextTick();
      await flushPromises();
      expect(scrollSpy).toHaveBeenCalledWith({ inline: "nearest" });
      expect(scrollSpy.mock.contexts.at(-1)).toBe(empty.get('[data-scope-key="i1:t2"]').element);
      empty.unmount();
    } finally {
      if (original) {
        Object.defineProperty(Element.prototype, "scrollIntoView", {
          configurable: true,
          writable: true,
          value: original,
        });
      } else {
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }
    }
  });

  it("closes the menu when tabs change and removes window listeners on unmount", async () => {
    const wrapper = mountStrip();
    const tabs = wrapper.findAll('[data-test="workbench-window-tab"]');
    await tabs[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(true);
    await wrapper.setProps({ tabs: baseTabs().slice(1), activeKey: "i1:t2" });
    await nextTick();
    expect(wrapper.find('[data-test="workbench-window-tab-menu"]').exists()).toBe(false);

    const remove = vi.spyOn(window, "removeEventListener");
    await wrapper.findAll('[data-test="workbench-window-tab"]')[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    wrapper.unmount();
    expect(remove).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("pointerdown", expect.any(Function));
    expect(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      window.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    }).not.toThrow();
  });
});
