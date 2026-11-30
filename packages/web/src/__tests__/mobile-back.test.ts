import { setActivePinia, createPinia } from "pinia";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { RELAY_CAPABILITIES } from "@ganglion/xacpx-relay-protocol";

const disconnect = vi.fn();
const captured: { onEvent?: (e: unknown) => void; onStatus?: (online: boolean) => void } = {};
vi.mock("../api/events", () => ({
  connectEvents: (onEvent: (e: unknown) => void, onStatus?: (online: boolean) => void) => {
    captured.onEvent = onEvent;
    captured.onStatus = onStatus;
    return disconnect;
  },
  subscribeWebEvents: () => () => {},
  sendSubscribe: vi.fn(),
  sendWebClientMessage: vi.fn(),
  isRetryableTerminalError: () => false,
  TerminalRequestError: class extends Error {},
}));
// A router stub with the two operations the back stack uses: push adds a history
// entry, replace overwrites the current one, and both write the state we pass.
vi.mock("vue-router", () => ({ useRouter: () => ({
  push: (to: { path?: string; state?: Record<string, unknown> }) => window.history.pushState(to.state ?? {}, "", to.path ?? window.location.pathname),
  replace: (to: { path?: string; state?: Record<string, unknown> }) => window.history.replaceState(to.state ?? {}, "", to.path ?? window.location.pathname),
}) }));

import DashboardView from "../views/DashboardView.vue";
import { useChatStore } from "../stores/chat";
import { triggerNotificationClick } from "../lib/local-notification";
import { navigateBack, pushModal } from "../lib/mobile-back";

const stubs = { ChatPane: true, FileViewer: true, TaskPanel: true, TerminalTab: true, "router-link": true };

const capableInstance = {
  id: "i1",
  name: "pc",
  online: true,
  lastSeenAt: null,
  capabilities: [RELAY_CAPABILITIES.terminalRmuxRecoveryV1, RELAY_CAPABILITIES.terminalMultiViewV1],
};

interface BackTag {
  layer: string;
  id: string;
  depth: number;
}

function isBackTag(value: unknown): value is BackTag {
  return typeof value === "object" && value !== null
    && "layer" in value && typeof value.layer === "string"
    && "id" in value && typeof value.id === "string"
    && "depth" in value && typeof value.depth === "number";
}

function tag(): BackTag | null {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null || !("xacpx" in state)) return null;
  const raw: unknown = state.xacpx;
  return isBackTag(raw) ? raw : null;
}

/** Await the popstate a back-driven action produces (jsdom delivers it on its own task). */
async function backAndSettle(action: () => Promise<void> | void): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  window.addEventListener("popstate", () => resolve(), { once: true });
  await action();
  await promise;
  await flushPromises();
}

/** Simulate the system back gesture (Android key / iOS swipe). */
async function systemBack(): Promise<void> {
  await backAndSettle(() => window.history.back());
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  sessionStorage.clear();
  captured.onEvent = undefined;
  // Mounts attach to <body> (that is where the app runs), so clear the DOM between
  // tests instead of letting one test's sheets answer the next test's queries.
  document.body.innerHTML = "";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ instances: [capableInstance] }), { status: 200 })));
});

function mountDash() {
  return mount(DashboardView, { global: { stubs }, attachTo: document.body });
}
/** The app is mounted into the document, so a sheet is read from there rather than
 *  from the wrapper. */
function sheetEl(testId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-test="${testId}"]`);
}

async function selectSession(alias = "demo") {
  const chat = useChatStore();
  chat.instanceId = "i1";
  chat.sessionAlias = alias;
  await flushPromises();
}

describe("mobile back navigation", () => {
  test("entering a session pushes one pane entry; ← pops it and returns home", async () => {
    const wrapper = mountDash();
    await flushPromises();
    expect(tag()).toBeNull(); // home owns no entry of its own

    await selectSession();
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });

    await backAndSettle(() => wrapper.find('[data-test="mobile-back"]').trigger("click"));
    expect(tag()).toBeNull();
    expect(useChatStore().instanceId).toBeNull();
    expect(wrapper.find('[data-test="fab-new-session"]').exists()).toBe(true);
  });

  test("a pane and sheet opened in one flush each own a history entry", async () => {
    const wrapper = mountDash();
    await flushPromises();
    const chat = useChatStore();
    chat.instanceId = "i1";
    chat.sessionAlias = "demo";
    const closed = vi.fn();
    const remove = pushModal({ id: "immediate-sheet", close: () => { closed(); remove(); } });
    await flushPromises();
    expect(tag()?.depth).toBe(2);
    await systemBack();
    expect(closed).toHaveBeenCalledOnce();
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });
    expect(chat.sessionAlias).toBe("demo");
    await systemBack();
    expect(tag()).toBeNull();
    expect(chat.sessionAlias).toBeNull();
  });

  test("opening and closing an overlay N times leaves no dead entry; one back returns home", async () => {
    const wrapper = mountDash();
    await flushPromises();
    await selectSession();

    for (let i = 0; i < 3; i++) {
      await wrapper.find('[data-test="mobile-more"]').trigger("click");
      await flushPromises();
      expect(sheetEl("mobile-more-sheet")).not.toBeNull();
      expect(tag()?.layer).toBe("modal");
      const depth = tag()!.depth;
      // Close through the sheet's own X: the entry is popped, not left behind.
      await backAndSettle(() => sheetEl("sheet-close")!.click());
      expect(sheetEl("mobile-more-sheet")).toBeNull();
      expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });
      expect(depth).toBe(2);
    }

    await backAndSettle(() => wrapper.find('[data-test="mobile-back"]').trigger("click"));
    expect(tag()).toBeNull();
    expect(useChatStore().instanceId).toBeNull();
  });

  test("an overlay stacked on a full-screen layer closes one layer per back", async () => {
    const wrapper = mountDash();
    await flushPromises();
    await selectSession();

    // Full-screen layer: the files drawer opened from the ⋯ sheet.
    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    sheetEl("sheet-files")!.click();
    await flushPromises();
    expect(wrapper.find('[data-drawer="right"]').classes()).toContain("translate-x-0");
    expect(tag()).toEqual({ layer: "full", id: "right", depth: 2 });

    // Overlay on top of it.
    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    expect(tag()?.layer).toBe("modal");
    expect(tag()?.depth).toBe(3);

    await systemBack();
    expect(sheetEl("mobile-more-sheet")).toBeNull();
    expect(wrapper.find('[data-drawer="right"]').classes()).toContain("translate-x-0");
    expect(tag()).toEqual({ layer: "full", id: "right", depth: 2 });

    await systemBack();
    expect(wrapper.find('[data-drawer="right"]').classes()).toContain("translate-x-full");
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });

    await systemBack();
    expect(tag()).toBeNull();
    expect(useChatStore().instanceId).toBeNull();
  });

  test("sheet over sheet: the first back closes only the top sheet", async () => {
    const wrapper = mountDash();
    await flushPromises();
    await selectSession();

    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    sheetEl("sheet-open-tabs")!.click();
    await flushPromises();
    // The tabs sheet REPLACED the ⋯ sheet (same kind): still one entry.
    expect(sheetEl("mobile-more-sheet")).toBeNull();
    expect(sheetEl("open-tabs-sheet")).not.toBeNull();
    expect(tag()).toEqual({ layer: "modal", id: "open-tabs-sheet", depth: 2 });

    await systemBack();
    expect(sheetEl("open-tabs-sheet")).toBeNull();
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });
  });

  test("deep-link cold start claims a home entry below the pane, so ← returns home", async () => {
    window.history.replaceState({}, "", "/?instanceId=i1&sessionAlias=demo");
    const wrapper = mountDash();
    await flushPromises();
    // The deep link opened the session and cleared the query.
    expect(window.location.search).toBe("");
    expect(useChatStore().sessionAlias).toBe("demo");
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });

    await backAndSettle(() => wrapper.find('[data-test="mobile-back"]').trigger("click"));
    expect(tag()).toBeNull();
    expect(useChatStore().instanceId).toBeNull();
    expect(window.location.search).toBe("");
  });

  test("a notification click switches target with replace, so one back returns home", async () => {
    // jsdom does not implement window.focus, which the notification path calls.
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const wrapper = mountDash();
    await flushPromises();
    await selectSession("demo");
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });

    triggerNotificationClick("i1", "other");
    await flushPromises();
    expect(useChatStore().sessionAlias).toBe("other");
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::other", depth: 1 });

    await backAndSettle(() => wrapper.find('[data-test="mobile-back"]').trigger("click"));
    expect(tag()).toBeNull();
    expect(useChatStore().instanceId).toBeNull();
    expect(wrapper.find('[data-test="fab-new-session"]').exists()).toBe(true);
  });

  test("a refresh on a modal entry silently returns to the pane entry", async () => {
    const wrapper = mountDash();
    await flushPromises();
    await selectSession();
    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    expect(tag()?.layer).toBe("modal");

    // A reload discards the sheet. Await its automatic history reclamation;
    // issuing another system back here would race that traversal.
    const reclaimed = Promise.withResolvers<void>();
    window.addEventListener("popstate", () => reclaimed.resolve(), { once: true });
    wrapper.unmount();
    await flushPromises();
    const fresh = mountDash();
    await flushPromises();
    await selectSession();
    await reclaimed.promise;
    await flushPromises();
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });
    expect(fresh.find('[data-test="mobile-session-bar"]').exists()).toBe(true);
  });

  test("desktop adds no entries at all", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: true,
      media: "(min-width: 1024px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    const wrapper = mountDash();
    await flushPromises();
    await selectSession();
    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    expect(sheetEl("mobile-more-sheet")).not.toBeNull();
    expect(tag()).toBeNull();
    vi.unstubAllGlobals();
  });

  test("a menu item that opens another layer keeps it open (⋯ → delete confirm)", async () => {
    mountDash();
    await flushPromises();
    await selectSession();
    const removeMenu = pushModal({ id: "menu", close: () => removeMenu() });
    await flushPromises();
    expect(tag()).toEqual({ layer: "modal", id: "menu", depth: 2 });

    // askDelete: closeMenu() drops the menu layer, confirm() stacks the dialog, and
    // the menu's requestClose consumes the menu entry with a history.back().
    const confirmClosed = vi.fn();
    await backAndSettle(() => {
      removeMenu();
      const removeConfirm = pushModal({ id: "confirm", close: () => { confirmClosed(); removeConfirm(); } });
      navigateBack();
    });
    expect(confirmClosed).not.toHaveBeenCalled();
    expect(tag()).toEqual({ layer: "modal", id: "confirm", depth: 2 });

    // Cancel pops exactly one layer; the next back returns home.
    await systemBack();
    expect(confirmClosed).toHaveBeenCalledOnce();
    expect(tag()).toEqual({ layer: "pane", id: "chat:i1::demo", depth: 1 });
    await systemBack();
    expect(tag()).toBeNull();
    expect(useChatStore().instanceId).toBeNull();
  });

  test("growing to desktop with a sheet open reclaims entries in one traversal", async () => {
    let matches = false;
    const listeners = new Set<(e: { matches: boolean }) => void>();
    vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
      get matches() { return matches; },
      media,
      addEventListener: (_type: string, cb: (e: { matches: boolean }) => void) => listeners.add(cb),
      removeEventListener: (_type: string, cb: (e: { matches: boolean }) => void) => listeners.delete(cb),
    })));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const wrapper = mountDash();
    await flushPromises();
    await selectSession();
    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    expect(tag()?.depth).toBe(2);

    const go = vi.spyOn(window.history, "go");
    await backAndSettle(() => {
      matches = true;
      for (const cb of [...listeners]) cb({ matches: true });
    });
    await flushPromises();
    expect(go).toHaveBeenCalledTimes(1);
    expect(go).toHaveBeenCalledWith(-2);
    expect(tag()).toBeNull();
    go.mockRestore();
  });

  test("popstate does not remount the dashboard", async () => {
    let mounts = 0;
    const counting = { name: "ChatPane", setup() { mounts++; }, template: "<div/>" };
    const wrapper = mount(DashboardView, {
      global: { stubs: { ...stubs, ChatPane: counting } },
      attachTo: document.body,
    });
    await flushPromises();
    await selectSession();
    // Selecting the session hands the pane to the workbench, so the legacy mount
    // is replaced once. What must not happen is a remount on back.
    const afterSelect = mounts;
    expect(afterSelect).toBeGreaterThan(0);

    await systemBack();
    expect(mounts).toBe(afterSelect);
    expect(useChatStore().instanceId).toBeNull();
  });
});
