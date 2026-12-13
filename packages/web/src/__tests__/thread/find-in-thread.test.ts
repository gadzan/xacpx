import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { modalLayers } from "../../lib/mobile-back";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import type { ThreadScope } from "../../thread/store";

const wrappers: VueWrapper[] = [];

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  (document.activeElement as HTMLElement | null)?.blur();
  vi.restoreAllMocks();
});

beforeEach(() => {
  setActivePinia(createPinia());
  window.innerWidth = 390;
  window.innerHeight = 844;
  modalLayers.value = [];
});

function event(id: string, seq: number, text: string, role = "assistant"): ThreadEvent {
  return {
    id,
    threadId: "t1",
    kind: "message",
    payload: { text, role },
    createdAt: new Date(seq * 1000).toISOString(),
    seq,
  } as ThreadEvent;
}

function rect(): DOMRect {
  return {
    x: 0, y: 0, width: 120, height: 32, top: 100, left: 100, right: 220, bottom: 132,
    toJSON() { return {}; },
  } as DOMRect;
}

function visibleRects(): DOMRectList {
  return {
    length: 1,
    item: () => rect(),
    [Symbol.iterator]: function* () { yield rect(); },
  } as unknown as DOMRectList;
}

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

async function rendered(): Promise<void> {
  await nextTick();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await nextTick();
}

function need<T extends Element>(root: ParentNode, selector: string): T {
  const found = root.querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

function bar(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>('[data-test="find-in-thread-bar"]');
}

function count(root: ParentNode): string {
  return need(root, '[data-test="find-in-thread-count"]').textContent?.trim() ?? "";
}

function input(root: ParentNode): HTMLInputElement {
  return need<HTMLInputElement>(root, '[data-test="find-in-thread-input"]');
}

function makeTimeline(events: ThreadEvent[], scope: ThreadScope = { instanceId: "i1", threadId: "t1" }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = track(mount(ThreadTimeline, {
    props: { events, scope, kind: "session", locale: "en" },
    attachTo: host,
  }));
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  scroller.getClientRects = visibleRects;
  return { wrapper, host, scroller };
}

function makePane(events: ThreadEvent[], scope: ThreadScope) {
  const pane = document.createElement("section");
  pane.className = "workbench-pane";
  const host = document.createElement("div");
  pane.appendChild(host);
  document.body.appendChild(pane);
  const wrapper = track(mount(ThreadTimeline, {
    props: { events, scope, kind: "session", locale: "en" },
    attachTo: host,
  }));
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  scroller.getClientRects = visibleRects;
  scroller.tabIndex = -1;
  return { pane, wrapper, scroller };
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function ctrlF(target: EventTarget, meta = false): KeyboardEvent {
  return press(target, meta ? { key: "f", metaKey: true } : { key: "f", ctrlKey: true });
}

function type(query: string): HTMLElement {
  const root = document.body;
  const field = input(bar(root)!);
  field.value = query;
  field.dispatchEvent(new InputEvent("input", { bubbles: true, data: query, inputType: "insertText" }));
  return field;
}

describe("find in thread", () => {
  it("opens with Ctrl+F and Cmd+F, focuses and selects the field, and keeps bilingual copy", async () => {
    const { wrapper } = makeTimeline([event("a1", 1, "alpha")]);
    const first = ctrlF(document);
    expect(first.defaultPrevented).toBe(true);
    await rendered();

    const rootBar = bar(document.body)!;
    expect(rootBar).not.toBeNull();
    const field = input(rootBar);
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("placeholder")).toBe("Find in conversation");
    expect(need(rootBar, '[data-test="find-in-thread-close"]').getAttribute("aria-label")).toBe("Close find");

    type("alpha");
    await rendered();
    expect(field.value).toBe("alpha");
    expect(count(document.body)).toBe("1 / 1");

    field.blur();
    const refocus = ctrlF(document);
    expect(refocus.defaultPrevented).toBe(true);
    await rendered();
    const selected = input(bar(document.body)!);
    expect(document.activeElement).toBe(selected);
    expect(selected.value.length).toBeGreaterThan(0);
    expect(selected.selectionStart).toBe(0);
    expect(selected.selectionEnd).toBe(selected.value.length);

    need<HTMLButtonElement>(rootBar, '[data-test="find-in-thread-close"]').click();
    await rendered();
    expect(bar(document.body)).toBeNull();

    const second = ctrlF(document, true);
    expect(second.defaultPrevented).toBe(true);
    await rendered();
    expect(bar(document.body)).not.toBeNull();
  });

  it("counts case-insensitive occurrences, highlights matching rows, and cycles Enter/Shift+Enter with wrap", async () => {
    const events = [
      event("u1", 1, "Alpha beta alpha", "user"),
      event("a1", 2, "unrelated", "assistant"),
      event("u2", 3, "alpha", "user"),
      event("a2", 4, "ALPHA again", "assistant"),
    ];
    makeTimeline(events);
    ctrlF(document);
    await rendered();
    type("alpha");
    await rendered();

    expect(count(document.body)).toBe("1 / 4");
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(3);
    expect(document.body.querySelectorAll('[data-find-active="true"]')).toHaveLength(1);
    expect(need(document.body, '[data-find-active="true"]').getAttribute("data-event-id")).toBe("u1");

    press(input(bar(document.body)!), { key: "Enter" });
    await rendered();
    expect(count(document.body)).toBe("2 / 4");
    expect(need(document.body, '[data-find-active="true"]').getAttribute("data-event-id")).toBe("u1");

    press(input(bar(document.body)!), { key: "Enter" });
    await rendered();
    expect(count(document.body)).toBe("3 / 4");
    expect(need(document.body, '[data-find-active="true"]').getAttribute("data-event-id")).toBe("u2");

    press(input(bar(document.body)!), { key: "Enter" });
    await rendered();
    expect(count(document.body)).toBe("4 / 4");
    expect(need(document.body, '[data-find-active="true"]').getAttribute("data-event-id")).toBe("a2");

    press(input(bar(document.body)!), { key: "Enter" });
    await rendered();
    expect(count(document.body)).toBe("1 / 4");
    expect(need(document.body, '[data-find-active="true"]').getAttribute("data-event-id")).toBe("u1");

    press(input(bar(document.body)!), { key: "Enter", shiftKey: true });
    await rendered();
    expect(count(document.body)).toBe("4 / 4");
    expect(need(document.body, '[data-find-active="true"]').getAttribute("data-event-id")).toBe("a2");
  });

  it("shows a red 0 / 0 state with disabled controls when nothing matches, then clears highlights", async () => {
    makeTimeline([event("a1", 1, "alpha"), event("a2", 2, "beta")]);
    ctrlF(document);
    await rendered();
    type("missing");
    await rendered();

    expect(count(document.body)).toBe("0 / 0");
    expect(need(document.body, '[data-test="find-in-thread-count"]').getAttribute("data-tone")).toBe("danger");
    expect(need<HTMLButtonElement>(document.body, '[data-test="find-in-thread-previous"]').disabled).toBe(true);
    expect(need<HTMLButtonElement>(document.body, '[data-test="find-in-thread-next"]').disabled).toBe(true);
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(0);

    input(bar(document.body)!).value = "";
    input(bar(document.body)!).dispatchEvent(new InputEvent("input", { bubbles: true, data: "", inputType: "deleteContentBackward" }));
    await rendered();
    expect(count(document.body)).toBe("0 / 0");
    expect(need(document.body, '[data-test="find-in-thread-count"]').getAttribute("data-tone")).toBe("muted");
  });

  it("offers loading earlier messages only with a query, no loaded match, and more pages", async () => {
    const { wrapper } = makeTimeline([event("a1", 5, "alpha")]);
    await wrapper.setProps({ hasMore: true });
    await rendered();
    ctrlF(document);
    await rendered();
    // No query yet: no load-earlier affordance.
    expect(document.body.querySelector('[data-test="find-in-thread-load-earlier"]')).toBeNull();
    type("zebraquill-4815");
    await rendered();
    expect(count(document.body)).toBe("0 / 0");
    const loadBtn = need<HTMLButtonElement>(document.body, '[data-test="find-in-thread-load-earlier"]');
    expect(loadBtn.disabled).toBe(false);
    loadBtn.click();
    await rendered();
    expect(wrapper.emitted("loadOlder")).toHaveLength(1);
    // A match in the loaded window hides the entry again (existing navigation stays).
    type("alpha");
    await rendered();
    expect(count(document.body)).toBe("1 / 1");
    expect(document.body.querySelector('[data-test="find-in-thread-load-earlier"]')).toBeNull();
  });

  it("after one load-earlier click, an async page landing past the find debounce auto-jumps to the unique hit without retyping", async () => {
    const loaded = [event("a1", 5, "alpha")];
    const { wrapper } = makeTimeline(loaded);
    await wrapper.setProps({ hasMore: true });
    await rendered();
    ctrlF(document);
    await rendered();
    type("zebraquill-4815");
    await rendered();
    expect(count(document.body)).toBe("0 / 0");
    const scrolledRows: Array<string | null> = [];
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolledRows.push(this.getAttribute("data-event-id"));
    };
    try {
      need<HTMLButtonElement>(document.body, '[data-test="find-in-thread-load-earlier"]').click();
      await rendered();
      expect(wrapper.emitted("loadOlder")).toHaveLength(1);
      // Parent page fetch resolves well past scheduleFindScroll's 120ms debounce:
      // prepend the older page carrying the unique phrase, without retyping.
      await new Promise((resolve) => setTimeout(resolve, 350));
      await wrapper.setProps({ events: [event("a0", 1, "early zebraquill-4815 here"), ...loaded] });
      await rendered();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await rendered();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
    expect(count(document.body)).toBe("1 / 1");
    const active = need(document.body, '[data-find-active="true"]');
    expect(active.getAttribute("data-event-id")).toBe("a0");
    expect(document.body.querySelectorAll('[data-find-active="true"]')).toHaveLength(1);
    expect(scrolledRows).toContain("a0");
  });

  it("an ordinary top load-earlier keeps the prepend anchor and does not steal the view to a loaded hit", async () => {
    const loaded = [event("a1", 5, "alpha zebraquill-4815")];
    const { wrapper, scroller } = makeTimeline(loaded);
    await wrapper.setProps({ hasMore: true });
    await rendered();
    ctrlF(document);
    await rendered();
    type("zebraquill-4815");
    await rendered();
    expect(count(document.body)).toBe("1 / 1");
    // Settle the pending 120ms find debounce first (explicit next-match
    // navigation consumes it), so its later firing cannot be mistaken for
    // the ordinary pagination's scroll below.
    press(input(bar(document.body)!), { key: "Enter" });
    await rendered();
    await new Promise((resolve) => setTimeout(resolve, 250));
    await rendered();
    const scrolledRows: Array<string | null> = [];
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolledRows.push(this.getAttribute("data-event-id"));
    };
    try {
      // Ordinary top-of-timeline entry (not the find-bar click).
      const topBtn = document.querySelector<HTMLButtonElement>('[data-test="thread-timeline-older"]');
      if (!topBtn) throw new Error("top load-earlier button not found");
      (topBtn as HTMLButtonElement).click();
      await rendered();
      expect(wrapper.emitted("loadOlder")).toHaveLength(1);
      await wrapper.setProps({ events: [event("a0", 1, "older zebraquill-4815 page"), ...loaded] });
      await rendered();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await rendered();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
    // Anchor kept: no find-locate scroll was issued for the newly loaded hit.
    expect(scrolledRows).not.toContain("a0");
    // findActive is an ordinal index the prepend does not renumber: the
    // original hit was 1st of 1, so it stays displayed as 1st of 2.
    expect(count(document.body)).toBe("1 / 2");
  });

  it("a failed find-bar load leaves no intent behind for the next ordinary top load", async () => {
    const loaded = [event("a1", 5, "alpha")];
    const { wrapper } = makeTimeline(loaded);
    await wrapper.setProps({ hasMore: true });
    await rendered();
    ctrlF(document);
    await rendered();
    type("zebraquill-4815");
    await rendered();
    expect(count(document.body)).toBe("0 / 0");
    // Find-bar click: intent armed, but this page fetch never lands (no prepend).
    need<HTMLButtonElement>(document.body, '[data-test="find-in-thread-load-earlier"]').click();
    await rendered();
    expect(wrapper.emitted("loadOlder")).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await rendered();
    const scrolledRows: Array<string | null> = [];
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolledRows.push(this.getAttribute("data-event-id"));
    };
    try {
      // Ordinary top entry now starts its own load: it must clear the stale
      // find intent at entry so this landing cannot steal the scroll.
      const topBtn = document.querySelector<HTMLButtonElement>('[data-test="thread-timeline-older"]');
      if (!topBtn) throw new Error("top load-earlier button not found");
      (topBtn as HTMLButtonElement).click();
      await rendered();
      expect(wrapper.emitted("loadOlder")).toHaveLength(2);
      await wrapper.setProps({ events: [event("a0", 1, "older zebraquill-4815 page"), ...loaded] });
      await rendered();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await rendered();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
    expect(scrolledRows).not.toContain("a0");
    expect(count(document.body)).toBe("1 / 1");
  });

  it("ignores composition input and IME Enter until the composition ends", async () => {
    makeTimeline([event("a1", 1, "alpha"), event("a2", 2, "beta")]);
    ctrlF(document);
    await rendered();
    const field = input(bar(document.body)!);

    field.value = "alp";
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    field.value = "alpha";
    field.dispatchEvent(new InputEvent("input", { bubbles: true, data: "alpha", inputType: "insertCompositionText", isComposing: true }));
    await rendered();
    expect(count(document.body)).toBe("0 / 0");

    const enter = press(field, { key: "Enter", isComposing: true });
    expect(enter.defaultPrevented).toBe(false);
    await rendered();
    expect(count(document.body)).toBe("0 / 0");

    field.value = "alpha";
    field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "alpha" }));
    await rendered();
    expect(count(document.body)).toBe("1 / 1");

    field.dispatchEvent(new InputEvent("input", { bubbles: true, data: "alpha", inputType: "insertText" }));
    await rendered();
    expect(count(document.body)).toBe("1 / 1");
  });

  it("closes only the find bar on Escape, restores focus, and does not leak the key event", async () => {
    const { wrapper } = makeTimeline([event("a1", 1, "alpha")]);
    const previous = document.createElement("button");
    previous.textContent = "previous";
    document.body.appendChild(previous);
    previous.focus();

    ctrlF(previous);
    await rendered();
    type("alpha");
    await rendered();
    expect(count(document.body)).toBe("1 / 1");
    const bubble = vi.fn();
    document.addEventListener("keydown", bubble);

    const escape = press(input(bar(document.body)!), { key: "Escape" });
    await rendered();
    expect(escape.defaultPrevented).toBe(true);
    expect(bubble).not.toHaveBeenCalled();
    expect(bar(document.body)).toBeNull();
    expect(document.activeElement).toBe(previous);

    const second = press(previous, { key: "Escape" });
    expect(second.defaultPrevented).toBe(false);
    document.removeEventListener("keydown", bubble);
    wrapper.unmount();
    wrappers.splice(wrappers.indexOf(wrapper), 1);
    previous.remove();
  });

  it("resets the active match and closes the bar when the thread scope changes", async () => {
    const { wrapper } = makeTimeline(
      [event("a1", 1, "alpha"), event("a2", 2, "beta")],
      { instanceId: "i1", threadId: "t1" },
    );
    ctrlF(document);
    await rendered();
    type("alpha");
    await rendered();
    expect(count(document.body)).toBe("1 / 1");

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t2" } });
    await rendered();
    expect(bar(document.body)).toBeNull();
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(0);

    ctrlF(document);
    await rendered();
    expect(input(bar(document.body)!).value).toBe("");
    expect(count(document.body)).toBe("0 / 0");
  });

  it("does not steal Ctrl+F from CodeMirror, a terminal, an input, or an open modal", async () => {
    makeTimeline([event("a1", 1, "alpha")]);
    const editor = document.createElement("div");
    editor.className = "cm-editor";
    editor.tabIndex = 0;
    document.body.appendChild(editor);
    editor.focus();
    const editorKey = ctrlF(editor);
    expect(editorKey.defaultPrevented).toBe(false);
    expect(bar(document.body)).toBeNull();

    const terminal = document.createElement("div");
    terminal.className = "xterm";
    terminal.tabIndex = 0;
    document.body.appendChild(terminal);
    terminal.focus();
    const terminalKey = ctrlF(terminal);
    expect(terminalKey.defaultPrevented).toBe(false);
    expect(bar(document.body)).toBeNull();

    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();
    const inputKey = ctrlF(field);
    expect(inputKey.defaultPrevented).toBe(false);

    const viewer = document.createElement("div");
    viewer.className = "file-viewer";
    viewer.tabIndex = 0;
    viewer.getClientRects = visibleRects;
    document.body.appendChild(viewer);
    viewer.focus();
    const viewerKey = ctrlF(viewer);
    expect(viewerKey.defaultPrevented).toBe(false);
    expect(bar(document.body)).toBeNull();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = 0;
    dialog.getClientRects = visibleRects;
    document.body.appendChild(dialog);
    dialog.focus();
    const dialogKey = ctrlF(dialog);
    expect(dialogKey.defaultPrevented).toBe(false);
    expect(bar(document.body)).toBeNull();

    dialog.remove();
    document.body.focus();
    modalLayers.value = [{ kind: "modal", id: "test-modal", close: vi.fn() }];
    const layerKey = ctrlF(document);
    expect(layerKey.defaultPrevented).toBe(false);
    expect(bar(document.body)).toBeNull();
    modalLayers.value = [];
  });

  it("closes an open bar when a modal layer appears", async () => {
    makeTimeline([event("a1", 1, "alpha")]);
    ctrlF(document);
    await rendered();
    expect(bar(document.body)).not.toBeNull();

    modalLayers.value = [{ kind: "modal", id: "late-modal", close: vi.fn() }];
    await rendered();
    expect(bar(document.body)).toBeNull();
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(0);
  });

  it("only wakes the focused, visible split pane; hidden panes never open", async () => {
    const a = makePane([event("a1", 1, "alpha")], { instanceId: "i1", threadId: "t1" });
    const b = makePane([event("b1", 1, "beta")], { instanceId: "i2", threadId: "t2" });

    (document.activeElement as HTMLElement | null)?.blur();
    a.pane.classList.add("focused");
    expect(ctrlF(a.scroller).defaultPrevented).toBe(true);
    await rendered();
    expect(bar(a.pane)).not.toBeNull();
    expect(bar(b.pane)).toBeNull();
    expect(document.activeElement).toBe(input(a.pane));

    a.pane.classList.remove("focused");
    b.pane.classList.add("focused");
    b.scroller.focus();
    await rendered();
    expect(bar(a.pane)).toBeNull();

    expect(ctrlF(b.scroller).defaultPrevented).toBe(true);
    await rendered();
    expect(bar(b.pane)).not.toBeNull();
    expect(bar(a.pane)).toBeNull();

    need<HTMLButtonElement>(b.pane, '[data-test="find-in-thread-close"]').click();
    await rendered();
    expect(bar(b.pane)).toBeNull();

    b.pane.style.display = "none";
    expect(ctrlF(b.scroller).defaultPrevented).toBe(false);
    await rendered();
    expect(bar(b.pane)).toBeNull();
    expect(bar(a.pane)).toBeNull();

    b.pane.style.display = "";
    expect(ctrlF(b.scroller).defaultPrevented).toBe(true);
    await rendered();
    expect(bar(b.pane)).not.toBeNull();
  });

  it("does not open over a modal or compose another pane's open bar", async () => {
    const a = makePane([event("a1", 1, "alpha")], { instanceId: "i1", threadId: "t1" });
    const b = makePane([event("b1", 1, "beta")], { instanceId: "i2", threadId: "t2" });
    a.pane.classList.add("focused");
    ctrlF(a.scroller);
    await rendered();
    expect(bar(a.pane)).not.toBeNull();

    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.tabIndex = 0;
    dialog.getClientRects = visibleRects;
    document.body.appendChild(dialog);
    dialog.focus();
    await rendered();
    expect(bar(a.pane)).toBeNull();
    expect(ctrlF(dialog).defaultPrevented).toBe(false);

    dialog.remove();
    b.pane.classList.add("focused");
    b.scroller.focus();
    ctrlF(b.scroller);
    await rendered();
    expect(bar(b.pane)).not.toBeNull();
    expect(bar(a.pane)).toBeNull();
  });

  it("types Chinese copy when locale is zh and keeps the compact search surface accessible", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wrapper = track(mount(ThreadTimeline, {
      props: { events: [event("a1", 1, "alpha")], kind: "session", locale: "zh" },
      attachTo: host,
    }));
    const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
    scroller.getClientRects = visibleRects;
    ctrlF(document);
    await rendered();

    const rootBar = bar(document.body)!;
    expect(input(rootBar).getAttribute("placeholder")).toBe("在对话中查找");
    expect(need(rootBar, '[data-test="find-in-thread-close"]').getAttribute("aria-label")).toBe("关闭查找");
    expect(need(rootBar, '[data-test="find-in-thread-next"]').getAttribute("aria-label")).toBe("下一个匹配");
  });

  it("uses the defined accent-text channel in the search and switch surfaces", () => {
    for (const file of ["FindInThreadBar.vue", "PendingSwitchStrip.vue", "SessionModelBanner.vue"]) {
      const source = readFileSync(`${process.cwd()}/src/components/${file}`, "utf8");
      expect(source).toContain("rgb(var(--c-accent-text))");
      expect(source).not.toContain("var(--accent-text)");
    }
  });
});
