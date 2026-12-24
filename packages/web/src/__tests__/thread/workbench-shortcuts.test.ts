import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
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

import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ShortcutCheatSheetDialog from "../../components/ShortcutCheatSheetDialog.vue";
import { createThreadEngine } from "../../thread/store";
import { modalLayers, pushModal } from "../../lib/mobile-back";
import { buildWorkbenchPaletteCommands } from "../../lib/workbench-palette-commands";
import type { WorkbenchPaletteActions, WorkbenchPaletteState } from "../../lib/workbench-palette-commands";
import { i18n } from "../../i18n";
import {
  fakeClient,
  makeEvent,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

const wrappers: VueWrapper[] = [];
function track<T extends VueWrapper>(wrapper: T): T { wrappers.push(wrapper); return wrapper; }

beforeEach(() => { setActivePinia(createPinia()); });
afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.removeItem("relay-locale");
  localStorage.removeItem("relay-theme");
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
  modalLayers.value = [];
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function flush() { await flushPromises(); await nextTick(); }

function shellStore(extraHandlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
    "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Ship" }) }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    "runtime.models.get": () => ({ models: [], efforts: {}, commands: {} }),
    ...extraHandlers,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell(extraHandlers?: Record<string, (input: unknown) => unknown>) {
  const { fake, store } = shellStore(extraHandlers);
  const wrapper = track(mount(WorkbenchShell, {
    attachTo: document.body,
    props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false, locale: "en" },
  }));
  await flush(); await flush();
  return { wrapper, store, fake };
}

function press(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  window.dispatchEvent(event);
  return event;
}
const shellEl = () => document.querySelector<HTMLElement>('[data-test="workbench-shell"]');
const collapsed = () => Boolean(shellEl()?.classList.contains("sidebar-collapsed"));

// ----------------------------------------------------------------- Ctrl/Cmd+B

describe("WorkbenchShell Cmd/Ctrl+B sidebar toggle", () => {
  it("toggles the desktop sidebar collapsed class both ways", async () => {
    await mountShell();
    expect(collapsed()).toBe(false);
    press({ key: "b", ctrlKey: true });
    await flush();
    expect(collapsed()).toBe(true);
    press({ key: "b", metaKey: true });
    await flush();
    expect(collapsed()).toBe(false);
  });

  it("ignores Shift/Alt chords, repeats, composition, and default-prevented events", async () => {
    await mountShell();
    press({ key: "B", ctrlKey: true, shiftKey: true });
    press({ key: "b", ctrlKey: true, altKey: true });
    press({ key: "b", ctrlKey: true, repeat: true });
    press({ key: "b", ctrlKey: true, isComposing: true });
    const prevented = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true });
    prevented.preventDefault();
    window.dispatchEvent(prevented);
    await flush();
    expect(collapsed()).toBe(false);
  });

  it("does not toggle while a strict modal, the palette, or the cheat sheet is open", async () => {
    await mountShell();
    const remove = pushModal({ id: "foreign-strict-dialog", close: () => undefined });
    press({ key: "b", ctrlKey: true });
    await flush();
    expect(collapsed()).toBe(false);
    remove();
    press({ key: "k", ctrlKey: true });
    await flush();
    expect(document.querySelector('[data-test="command-palette"]')).not.toBeNull();
    press({ key: "b", ctrlKey: true });
    await flush();
    expect(collapsed()).toBe(false);
    press({ key: "Escape" });
    await flush();
    press({ key: "/", ctrlKey: true });
    await flush();
    expect(document.querySelector('[data-test="shortcut-cheatsheet-dialog"]')).not.toBeNull();
    press({ key: "b", ctrlKey: true });
    await flush();
    expect(collapsed()).toBe(false);
  });

  it("ignores the chord inside contenteditable but allows it in a textarea", async () => {
    const { wrapper } = await mountShell();
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    editable.contentEditable = "true";
    editable.textContent = "rich text";
    document.body.appendChild(editable);
    editable.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    expect(collapsed()).toBe(false);
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLElement;
    (document.activeElement as HTMLElement)?.blur?.();
    textarea.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true }));
    await flush();
    expect(collapsed()).toBe(true);
  });
});

// ------------------------------------------------------------- Ctrl/Cmd+Shift+O

describe("WorkbenchShell Cmd/Ctrl+Shift+O new thread", () => {
  it("opens the create dialog on Ctrl+Shift+O and Cmd+Shift+O", async () => {
    const { wrapper } = await mountShell();
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    press({ key: "Escape" });
    await flush();
    press({ key: "o", metaKey: true, shiftKey: true });
    await flush();
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
  });

  it("does not stack a second dialog when one is already open", async () => {
    const noInstances = fakeClient({ "remote.instances.list": () => ({ instances: [] }) });
    const noCreateStore = createThreadEngine(noInstances.client);
    const blocked = track(mount(WorkbenchShell, {
      attachTo: document.body,
      props: { store: noCreateStore, initialPanes: [], autoLoad: false, locale: "en" },
    }));
    await flush();
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    // With the default kind registry a creatable kind always exists, so
    // canCreateThread is true even with no instances (same predicate as the
    // palette's new-thread command). The dialog opens exactly once;
    // pressing again while open must not stack a second one.
    expect(blocked.find('[data-test="thread-dialog"]').exists()).toBe(true);

    await mountShell();
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(document.querySelectorAll('[data-test="thread-dialog"]').length).toBe(1);
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(document.querySelectorAll('[data-test="thread-dialog"]').length).toBe(1);
  });

  it("closes the palette yielding focus instead of restoring it to the opener", async () => {
    const { wrapper } = await mountShell();
    const jump = wrapper.get('[data-test="workbench-command-open"]').element as HTMLElement;
    jump.focus();
    press({ key: "k", ctrlKey: true });
    await flush();
    expect(document.querySelector('[data-test="command-palette"]')).not.toBeNull();
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(document.querySelector('[data-test="command-palette"]')).toBeNull();
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    // P2-1: CommandPalette.onBeforeUnmount must not bounce focus back to
    // the recorded opener — the exposed synchronous yieldFocus() wins.
    expect(document.activeElement).not.toBe(jump);
  });

  it("does not toggle or stack dialogs while manage-instance is open (P2-2)", async () => {
    const { wrapper } = await mountShell({
      "instances.manage.get": () => ({ instance: null }),
      "instances.manage.update": () => ({ ok: true }),
      "instances.manage.remove": () => ({ ok: true }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const remove = pushModal({ id: "manage-instance", close: () => undefined });
    press({ key: "b", ctrlKey: true });
    await flush();
    expect(collapsed()).toBe(false);
    press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(false);
    remove();
    press({ key: "b", ctrlKey: true });
    await flush();
    expect(collapsed()).toBe(true);
  });

  it("leaves defaultPrevented false when the chord is blocked (canCreate/strict contract)", async () => {
    const { wrapper } = await mountShell();
    const remove = pushModal({ id: "manage-instance", close: () => undefined });
    const blocked = press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(blocked.defaultPrevented).toBe(false);
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(false);
    remove();
    const allowed = press({ key: "O", ctrlKey: true, shiftKey: true });
    await flush();
    expect(allowed.defaultPrevented).toBe(true);
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
  });
});

// -------------------------------------------------------------- palette labels

function paletteState(overrides: Partial<WorkbenchPaletteState> = {}): WorkbenchPaletteState {
  return {
    locale: "en", canCreateThread: true, inboxCount: 0, pluginsOpen: false,
    sidebarCollapsed: false, mobileSidebarOpen: false, isMobile: false, dark: true,
    isApplePlatform: false, ...overrides,
  };
}
function paletteActions(): WorkbenchPaletteActions & { calls: string[] } {
  const calls: string[] = [];
  const record = (name: string) => () => { calls.push(name); };
  return {
    calls,
    closePalette: record("close"), openSurface: (action) => action(),
    openCreateThread: record("create"), openScheduledTasks: record("tasks"),
    openInbox: record("inbox"), togglePlugins: record("plugins"),
    toggleSidebar: record("sidebar"), toggleTheme: record("theme"),
    toggleLocale: record("locale"), openShortcuts: record("shortcuts"),
  };
}

describe("workbench palette shortcut labels", () => {
  it("shows Ctrl+B / Ctrl+Shift+O off Apple and ⌘B / ⌘⇧O on Apple", () => {
    const plain = buildWorkbenchPaletteCommands(paletteState(), paletteActions());
    expect(plain.find((c) => c.id === "toggle-sidebar")?.shortcut).toBe("Ctrl+B");
    expect(plain.find((c) => c.id === "new-thread")?.shortcut).toBe("Ctrl+Shift+O");
    const apple = buildWorkbenchPaletteCommands(paletteState({ isApplePlatform: true }), paletteActions());
    expect(apple.find((c) => c.id === "toggle-sidebar")?.shortcut).toBe("⌘B");
    expect(apple.find((c) => c.id === "new-thread")?.shortcut).toBe("⌘⇧O");
  });
});

// ----------------------------------------------------------------- cheat sheet

describe("ShortcutCheatSheetDialog new rows", () => {
  it("lists toggle-sidebar and new-thread in navigation on Apple (zh)", async () => {
    const wrapper = track(mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "zh", platform: "mac" }, attachTo: document.body,
    }));
    await nextTick();
    const rows = wrapper.findAll('[data-test="shortcut-cheatsheet-row"]').map((row) => row.text());
    expect(rows.some((row) => row.includes("切换侧边栏") && row.includes("⌘+B"))).toBe(true);
    expect(rows.some((row) => row.includes("新建会话") && row.includes("⌘") && row.includes("Shift") && row.includes("O"))).toBe(true);
  });

  it("lists the rows with Ctrl on non-Apple (en)", async () => {
    const wrapper = track(mount(ShortcutCheatSheetDialog, {
      props: { open: true, locale: "en", platform: "other" }, attachTo: document.body,
    }));
    await nextTick();
    const rows = wrapper.findAll('[data-test="shortcut-cheatsheet-row"]').map((row) => row.text());
    expect(rows.some((row) => row.includes("Toggle sidebar") && row.includes("Ctrl+B"))).toBe(true);
    expect(rows.some((row) => row.includes("New thread") && row.includes("Ctrl") && row.includes("Shift") && row.includes("O"))).toBe(true);
  });
});

// Reference helpers so tree-shaken imports stay honest in single-file runs.
void makeEvent;
