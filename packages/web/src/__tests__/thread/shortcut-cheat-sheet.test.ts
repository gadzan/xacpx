import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";

vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: () => ({
    ready: async () => {},
    write: async () => {},
    resize: () => {},
    resetAndReplay: async () => {},
    dispose: () => {},
    focus: () => {},
    getSelection: () => "",
    setTheme: () => {},
    scrollLines: () => {},
    fit: () => ({ cols: 80, rows: 24 }),
    localGeometry: () => null,
    cols: () => 80,
    rows: () => 24,
  }),
}));
vi.mock("../../lib/pwa-update", async () => {
  const { ref } = await import("vue");
  return { pwaUpdateReady: ref(false), applyPwaUpdate: vi.fn() };
});

import ShortcutCheatSheetDialog from "../../components/ShortcutCheatSheetDialog.vue";
import CommandPalette from "../../components/CommandPalette.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../../thread/store";
import { modalLayers, pushModal } from "../../lib/mobile-back";
import { i18n } from "../../i18n";
import {
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

function dialogRows(wrapper: ReturnType<typeof mount>): string[] {
  return wrapper.findAll('[data-test="shortcut-cheatsheet-row"]').map((row) => row.text());
}

function shellStore() {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
  });
  return createThreadEngine(fake.client);
}

async function mountShell() {
  const store = shellStore();
  const wrapper = mount(WorkbenchShell, {
    props: {
      store,
      initialPanes: [{ instanceId: "i1", threadId: "t1" }],
      autoLoad: false,
      locale: "en",
    },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  return { wrapper, store };
}

function pressWindowKey(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}

afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.removeItem("relay-locale");
  document.documentElement.lang = "en";
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
  modalLayers.value = [];
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("ShortcutCheatSheetDialog", () => {
  it("renders verified shortcut groups with platform keycaps on macOS", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "zh-CN", platform: "mac" },
      attachTo: document.body,
    });
    await nextTick();

    expect(wrapper.get('[data-test="shortcut-cheatsheet-dialog"]').attributes("role")).toBe("dialog");
    expect(wrapper.get('[data-test="shortcut-cheatsheet-dialog"]').attributes("aria-modal")).toBe("true");
    expect(wrapper.findAll('[data-test="shortcut-cheatsheet-group"]').map((group) => group.attributes("data-group"))).toEqual([
      "navigation",
      "conversation",
      "viewer",
    ]);
    expect(wrapper.text()).toContain("快捷键速查");
    expect(wrapper.text()).toContain("导航与窗口");
    expect(wrapper.text()).toContain("对话与输入");
    expect(wrapper.text()).toContain("查看器与工具");

    const rows = dialogRows(wrapper);
    expect(rows.some((row) => row.includes("快速跳转") && row.includes("⌘+K"))).toBe(true);
    expect(rows.some((row) => row.includes("打开快捷键速查") && row.includes("⌘+/") && row.includes("?"))).toBe(true);
    expect(rows.some((row) => row.includes("跳到最新消息") && row.includes("Ctrl+End"))).toBe(true);
    expect(rows.some((row) => row.includes("发送消息") && row.includes("Enter"))).toBe(true);
    expect(rows.some((row) => row.includes("输入换行") && row.includes("Shift+Enter"))).toBe(true);
    expect(rows.some((row) => row.includes("命令补全") && row.includes("/"))).toBe(true);
    expect(rows.some((row) => row.includes("提及成员") && row.includes("@"))).toBe(true);
    expect(rows.some((row) => row.includes("在文件中查找") && row.includes("⌘+F"))).toBe(true);
    const findRow = wrapper.get('[data-shortcut="find-conversation"]');
    expect(findRow.text()).toContain("在当前会话中查找");
    expect(findRow.text()).toContain("⌘+F");

    // Ctrl+End is the source's actual binding; it must never become a ⌘ chord on Mac.
    expect(rows.join(" ")).not.toContain("⌘+End");

    wrapper.unmount();
  });

  it("uses Ctrl and English copy on non-Apple platforms", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();

    expect(wrapper.text()).toContain("Keyboard shortcuts");
    expect(wrapper.text()).toContain("Navigation & window");
    expect(wrapper.text()).toContain("Conversation & input");
    expect(wrapper.text()).toContain("Viewers & tools");
    expect(wrapper.text()).toContain("Quick jump");
    const findRow = wrapper.get('[data-shortcut="find-conversation"]');
    expect(findRow.text()).toContain("Find in conversation");
    expect(findRow.text()).toContain("Ctrl+F");
    expect(wrapper.findAll('[data-test="shortcut-cheatsheet-kbd"]').map((key) => key.text())).toContain("Ctrl");
    expect(wrapper.text()).not.toContain("⌘");

    wrapper.unmount();
  });

  it("closes from the top layer on Escape and restores the opener, while a nested layer wins first", async () => {
    const opener = document.createElement("button");
    opener.dataset.test = "shortcut-opener";
    document.body.appendChild(opener);
    opener.focus();

    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(wrapper.get('[data-test="shortcut-cheatsheet-close"]').element);

    const tab = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(tab);
    // Focus ring still traps: Shift+Tab from the first focusable (search
    // input, now before the close button) wraps to the last focusable.
    expect(tab.defaultPrevented).toBe(true);

    let nestedClosed = false;
    const removeNested = pushModal({ id: "nested-shortcut-confirm", close: () => { nestedClosed = true; } });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(nestedClosed).toBe(false);
    removeNested();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(wrapper.emitted("close")).toHaveLength(1);

    await wrapper.setProps({ open: false });
    await nextTick();
    expect(document.activeElement).toBe(opener);

    opener.remove();
    wrapper.unmount();
  });

  it("closes from the backdrop but not from a click inside the panel", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();

    await wrapper.get('[data-test="shortcut-cheatsheet-dialog"]').trigger("click");
    expect(wrapper.emitted("close")).toBeUndefined();

    await wrapper.get('[data-test="shortcut-cheatsheet"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });

  it("keeps the mobile sheet and reduced-motion rules in the component itself", () => {
    const source = readFileSync(`${process.cwd()}/src/components/ShortcutCheatSheetDialog.vue`, "utf8");
    expect(source).toContain("@media (max-width: 640px)");
    expect(source).toContain("@media (pointer: coarse)");
    expect(source).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(source).toContain("min-height: 44px;");
    expect(source).toContain("overflow-x: hidden;");

    const reduceIndex = source.indexOf("@media (prefers-reduced-motion: reduce)");
    const mobileIndex = source.indexOf("@media (max-width: 640px)");
    const coarseIndex = source.indexOf("@media (pointer: coarse)");
    const fadeIndex = source.indexOf("@keyframes shortcut-fade");
    const riseIndex = source.indexOf("@keyframes shortcut-rise");
    expect(reduceIndex).toBeGreaterThan(mobileIndex);
    expect(reduceIndex).toBeGreaterThan(coarseIndex);
    expect(reduceIndex).toBeGreaterThan(fadeIndex);
    expect(reduceIndex).toBeGreaterThan(riseIndex);
    expect(source.slice(coarseIndex, reduceIndex)).toContain(".shortcut-close");
    expect(source.slice(coarseIndex, reduceIndex)).toContain("min-height: 44px;");
    expect(source.indexOf("@media", reduceIndex + 1)).toBe(-1);
    expect(source).toContain(".shortcut-backdrop,\n  .shortcut-dialog {\n    animation: none;");
  });
});

describe("CommandPalette keyboard shortcut entry", () => {
  it("shows the built-in shortcut command, searches it, and runs it when chosen", async () => {
    const run = vi.fn();
    const store = createThreadEngine(fakeClient({
      "remote.instances.list": () => ({ instances: [] }),
      "threads.list": () => ({ items: [] }),
    }).client);
    const wrapper = mount(CommandPalette, {
      props: {
        store,
        locale: "en",
        commands: [{
          id: "keyboard-shortcuts",
          label: "Keyboard shortcuts",
          description: "See all keyboard shortcuts",
          shortcut: "Ctrl+/",
          keywords: ["keyboard", "help"],
          run,
        }],
      },
    });
    await flushPromises();

    const shortcut = wrapper.get('[data-builtin-command="keyboard-shortcuts"]');
    expect(shortcut.text()).toContain("Keyboard shortcuts");
    expect(shortcut.text()).toContain("Ctrl+/");
    expect(shortcut.attributes("data-section")).toBe("commands");

    await wrapper.get('[data-test="command-palette-input"]').setValue("help");
    expect(wrapper.find('[data-builtin-command="keyboard-shortcuts"]').exists()).toBe(true);
    await wrapper.get('[data-builtin-command="keyboard-shortcuts"]').trigger("click");
    expect(run).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("WorkbenchShell shortcut gateway", () => {
  it("opens and toggles the cheat sheet with Ctrl+/ even while typing in the composer", async () => {
    const { wrapper } = await mountShell();
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.focus();

    const composing = new KeyboardEvent("keydown", { key: "/", ctrlKey: true, isComposing: true, bubbles: true, cancelable: true });
    window.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);

    const first = pressWindowKey({ key: "/", ctrlKey: true });
    expect(first.defaultPrevented).toBe(true);
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);

    const second = pressWindowKey({ key: "/", ctrlKey: true });
    expect(second.defaultPrevented).toBe(true);
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    textarea.remove();
    wrapper.unmount();
  });

  it("opens with ? outside inputs, but yields to text, IME, editors, terminals and top layers", async () => {
    const { wrapper } = await mountShell();
    const openWithQuestion = () => pressWindowKey({ key: "?", shiftKey: true });

    expect(openWithQuestion().defaultPrevented).toBe(true);
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);

    // Close the sheet before checking that each surface preserves the question mark.
    pressWindowKey({ key: "/", ctrlKey: true });
    await nextTick();
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    textarea.focus();
    expect(openWithQuestion().defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    textarea.blur();
    textarea.remove();

    const editor = document.createElement("div");
    editor.className = "cm-editor";
    editor.tabIndex = 0;
    document.body.appendChild(editor);
    editor.focus();
    expect(openWithQuestion().defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    editor.remove();

    const terminal = document.createElement("div");
    terminal.className = "xterm";
    terminal.tabIndex = 0;
    document.body.appendChild(terminal);
    terminal.focus();
    expect(openWithQuestion().defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    terminal.remove();

    const composing = new KeyboardEvent("keydown", { key: "?", isComposing: true, bubbles: true, cancelable: true });
    window.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);

    const consumed = new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true });
    consumed.preventDefault();
    window.dispatchEvent(consumed);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);

    const removeLayer = pushModal({ id: "test-top-layer", close: () => {} });
    expect(openWithQuestion().defaultPrevented).toBe(false);
    const blockedHelp = pressWindowKey({ key: "/", ctrlKey: true });
    expect(blockedHelp.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    removeLayer();
    wrapper.unmount();
  });

  it("does not stack ? over an open command palette", async () => {
    const { wrapper } = await mountShell();
    pressWindowKey({ key: "k", ctrlKey: true });

    // Both keys land in the same task, before the palette layer flushes into
    // modalLayers: paletteOpen alone must keep the question mark from stacking
    // the cheat sheet over the palette while focus is not in a field yet.
    const question = pressWindowKey({ key: "?", shiftKey: true });
    expect(question.defaultPrevented).toBe(false);
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("yields Ctrl+K while a stricter modal layer is on top, then resumes after it closes", async () => {
    const { wrapper } = await mountShell();
    const removeLayer = pushModal({ id: "strict-confirm", close: () => {} });

    const blocked = pressWindowKey({ key: "k", ctrlKey: true });
    expect(blocked.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);

    removeLayer();
    const allowed = pressWindowKey({ key: "k", ctrlKey: true });
    expect(allowed.defaultPrevented).toBe(true);
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("opens the cheat sheet from the command palette's built-in command", async () => {
    const { wrapper } = await mountShell();
    pressWindowKey({ key: "k", ctrlKey: true });
    await flushPromises();

    const shortcut = wrapper.get('[data-builtin-command="keyboard-shortcuts"]');
    expect(shortcut.text()).toContain("Keyboard shortcuts");
    expect(shortcut.text()).toContain("Ctrl+/");
    await shortcut.trigger("click");
    await nextTick();

    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("switches from an open command palette to the cheat sheet with Ctrl+/", async () => {
    const { wrapper } = await mountShell();
    pressWindowKey({ key: "k", ctrlKey: true });
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);

    const handedOff = pressWindowKey({ key: "/", ctrlKey: true });
    expect(handedOff.defaultPrevented).toBe(true);
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("search filters rows by label, keywords, and keycaps, hiding empty groups", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();
    const search = wrapper.get('[data-test="shortcut-cheatsheet-search"]');
    await search.setValue("code");
    await nextTick();
    const rows = dialogRows(wrapper);
    expect(rows.some((row) => row.includes("Toggle inline code"))).toBe(true);
    expect(rows.some((row) => row.includes("Quick jump"))).toBe(false);
    expect(wrapper.findAll('[data-test="shortcut-cheatsheet-group"]').map((g) => g.attributes("data-group"))).toEqual(["conversation"]);

    await search.setValue("ctrl+b");
    await nextTick();
    expect(dialogRows(wrapper).some((row) => row.includes("Toggle sidebar"))).toBe(true);
    expect(wrapper.findAll('[data-test="shortcut-cheatsheet-group"]').map((g) => g.attributes("data-group"))).toEqual(["navigation"]);

    await search.setValue("alt+c");
    await nextTick();
    expect(dialogRows(wrapper).some((row) => row.includes("Toggle match case in find"))).toBe(true);
    wrapper.unmount();
  });

  it("filters by Chinese keywords and shows the empty state with a reset", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "zh-CN", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();
    const search = wrapper.get('[data-test="shortcut-cheatsheet-search"]');
    await search.setValue("链接");
    await nextTick();
    expect(dialogRows(wrapper).some((row) => row.includes("粘贴网址生成链接"))).toBe(true);
    expect(dialogRows(wrapper).length).toBeLessThan(5);

    await search.setValue("zzz-no-match");
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-empty"]').text()).toContain("没有匹配的快捷键");
    await wrapper.get('[data-test="shortcut-cheatsheet-empty-reset"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-empty"]').exists()).toBe(false);
    expect(dialogRows(wrapper).length).toBeGreaterThan(10);
    wrapper.unmount();
  });

  it("Escape clears a non-empty search first, then closes on the second press", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();
    const search = wrapper.get('[data-test="shortcut-cheatsheet-search"]');
    await search.setValue("code");
    await nextTick();
    expect(dialogRows(wrapper).some((row) => row.includes("Toggle inline code"))).toBe(true);
    const inputEl = search.element as HTMLInputElement;
    inputEl.focus();
    inputEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    // First Escape: search cleared, dialog still open, no close emitted.
    expect((inputEl as HTMLInputElement).value).toBe("");
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(dialogRows(wrapper).length).toBeGreaterThan(10);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });

  it("resets the query on reopen", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();
    await wrapper.get('[data-test="shortcut-cheatsheet-search"]').setValue("code");
    await nextTick();
    expect(dialogRows(wrapper).length).toBeLessThan(5);
    await wrapper.setProps({ open: false });
    await nextTick();
    await wrapper.setProps({ open: true });
    await nextTick();
    expect((wrapper.get('[data-test="shortcut-cheatsheet-search"]').element as HTMLInputElement).value).toBe("");
    expect(dialogRows(wrapper).length).toBeGreaterThan(10);
    wrapper.unmount();
  });

  it("lists the four new shortcuts with platform keycaps (mac zh)", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "zh-CN", platform: "mac" },
      attachTo: document.body,
    });
    await nextTick();
    const rows = dialogRows(wrapper);
    expect(rows.some((row) => row.includes("行内代码") && row.includes("⌘+E"))).toBe(true);
    expect(rows.some((row) => row.includes("包裹选中文本"))).toBe(true);
    expect(rows.some((row) => row.includes("选中粘贴网址生成链接") && row.includes("⌘+V"))).toBe(true);
    expect(rows.some((row) => row.includes("区分大小写") && row.includes("⌥"))).toBe(true);
    wrapper.unmount();
  });

  it("lists the four new shortcuts with platform keycaps (other en)", async () => {
    const wrapper = mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" },
      attachTo: document.body,
    });
    await nextTick();
    const rows = dialogRows(wrapper);
    expect(rows.some((row) => row.includes("Toggle inline code") && row.includes("Ctrl+E"))).toBe(true);
    expect(rows.some((row) => row.includes("Surround selected text"))).toBe(true);
    expect(rows.some((row) => row.includes("Paste URL onto selection as link") && row.includes("Ctrl+V"))).toBe(true);
    expect(rows.some((row) => row.includes("Toggle match case in find") && row.includes("Alt+C"))).toBe(true);
    wrapper.unmount();
  });

  it("switches from the cheat sheet back to the command palette with Ctrl+K", async () => {
    const { wrapper } = await mountShell();
    pressWindowKey({ key: "/", ctrlKey: true });
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);

    pressWindowKey({ key: "k", ctrlKey: true });
    await nextTick();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
