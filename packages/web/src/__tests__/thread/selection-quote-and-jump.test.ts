import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import SelectionQuoteButton from "../../components/SelectionQuoteButton.vue";
import TranscriptJumpLatest from "../../components/TranscriptJumpLatest.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { adapterFor } from "../../thread/kind-adapters";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
beforeEach(() => {
  setActivePinia(createPinia());
  window.innerWidth = 390;
  window.innerHeight = 844;
});

function selectionButton(): HTMLElement | null {
  return document.body.querySelector('[data-test="selection-quote"]');
}

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

async function rendered(): Promise<void> {
  await nextTick();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await nextTick();
}

function rect(overrides: Partial<DOMRect> = {}): DOMRect {
  return {
    x: 0, y: 0, width: 20, height: 18, top: 120, left: 120, right: 140, bottom: 138,
    toJSON() { return {}; },
    ...overrides,
  } as DOMRect;
}

function selectInside(container: HTMLElement, tag = "p", bounds: Partial<DOMRect> = {}): Range {
  const paragraph = document.createElement(tag);
  paragraph.textContent = "hello\nworld";
  container.appendChild(paragraph);
  const range = document.createRange();
  range.selectNodeContents(paragraph);
  range.getBoundingClientRect = () => rect(bounds);
  range.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {}, }) as unknown as DOMRectList;
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
}

async function mouseUpSelection(): Promise<void> {
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  await rendered();
}

async function mountSelection(locale = "zh", bounds: Partial<DOMRect> = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = track(mount(SelectionQuoteButton, { props: { container: null, locale }, attachTo: host }));
  const container = document.createElement("div");
  container.className = "thread-timeline";
  container.innerHTML = "<p>hello world</p>";
  document.body.appendChild(container);
  await wrapper.setProps({ container });
  selectInside(container, "p", bounds);
  return { wrapper, container };
}

describe("SelectionQuoteButton", () => {
  it("does not render for empty or outside selections, but appears above selected text after mouseup", async () => {
    const { wrapper, container } = await mountSelection("en");
    window.getSelection()?.removeAllRanges();
    await mouseUpSelection();
    expect(selectionButton()).toBeNull();

    const outside = document.createElement("p");
    outside.textContent = "outside";
    document.body.appendChild(outside);
    const outsideRange = document.createRange();
    outsideRange.selectNodeContents(outside);
    outsideRange.getBoundingClientRect = () => rect();
    const selection = window.getSelection()!;
    selection.addRange(outsideRange);
    await mouseUpSelection();
    expect(selectionButton()).toBeNull();

    window.getSelection()?.removeAllRanges();
    selectInside(container, "span", { top: 120, left: 120, width: 20 });
    await mouseUpSelection();

    const button = selectionButton()!;
    expect(button.textContent).toContain("Quote in reply");
    expect(button.parentElement).toBe(document.body);
    const top = Number.parseFloat(button.style.top);
    expect(top).toBeLessThan(120);
  });

  it("renders the Chinese label and clamps horizontally and to the viewport top", async () => {
    const { container } = await mountSelection("zh", { top: -10, left: -30, width: 20 });
    await mouseUpSelection();
    const leftButton = selectionButton()!;
    expect(leftButton.textContent).toContain("引用到对话");
    expect(Number.parseFloat(leftButton.style.left)).toBeGreaterThanOrEqual(8);
    expect(Number.parseFloat(leftButton.style.top)).toBe(8);

    window.getSelection()?.removeAllRanges();
    container.querySelector("span, p")?.remove();
    selectInside(container, "p", { top: 80, left: 380, width: 20 });
    await mouseUpSelection();
    const rightButton = selectionButton()!;
    expect(Number.parseFloat(rightButton.style.left) + 8).toBeLessThanOrEqual(390 + 1);
    expect(Number.parseFloat(rightButton.style.left)).toBeLessThanOrEqual(390 - 8);
  });

  it("keeps the selection on mousedown, emits clean per-line Markdown quote plus blank line, clears and hides", async () => {
    const { wrapper, container } = await mountSelection("en");
    window.getSelection()?.removeAllRanges();
    selectInside(container, "p");
    await mouseUpSelection();
    const button = selectionButton()!;

    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(mousedown);
    expect(mousedown.defaultPrevented).toBe(true);
    expect(window.getSelection()?.isCollapsed).toBe(false);

    await button.click();

    const emitted = wrapper.emitted("quote")?.at(-1)?.[0];
    expect(emitted).toBe("> hello\n> world\n\n");
    expect(window.getSelection()?.isCollapsed).toBe(true);
    expect(selectionButton()).toBeNull();
  });

  it("also schedules from touch selectionchange, hides on scroll, collapse and Escape", async () => {
    vi.useFakeTimers();
    const { container } = await mountSelection("en");
    window.getSelection()?.removeAllRanges();
    selectInside(container, "p");
    document.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(150);
    await nextTick();
    expect(selectionButton()).not.toBeNull();

    container.dispatchEvent(new Event("scroll"));
    await nextTick();
    expect(selectionButton()).toBeNull();

    selectInside(container, "p");
    document.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(150);
    await nextTick();
    expect(selectionButton()).not.toBeNull();
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    await nextTick();
    expect(selectionButton()).toBeNull();

    selectInside(container, "p");
    document.dispatchEvent(new Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(150);
    await nextTick();
    expect(selectionButton()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(selectionButton()).toBeNull();
  });

  it("gives a shared selection one owner across split panes and re-checks ownership on click", async () => {
    const makePane = (name: string): { pane: HTMLElement; timeline: HTMLElement } => {
      const pane = document.createElement("section");
      pane.className = "thread-pane";
      const timeline = document.createElement("div");
      timeline.className = "thread-timeline";
      timeline.innerHTML = `<p>${name}</p>`;
      pane.appendChild(timeline);
      document.body.appendChild(pane);
      return { pane, timeline };
    };
    const paneA = makePane("pane a");
    const paneB = makePane("pane b");
    const wrapperA = track(mount(SelectionQuoteButton, { props: { container: paneA.timeline, locale: "en" } }));
    const wrapperB = track(mount(SelectionQuoteButton, { props: { container: paneB.timeline, locale: "en" } }));

    selectInside(paneA.timeline);
    await mouseUpSelection();
    let buttons = [...document.body.querySelectorAll('[data-test="selection-quote"]')];
    expect(buttons).toHaveLength(1);
    expect(wrapperA.emitted("quote")).toBeUndefined();

    (buttons[0] as HTMLElement).click();
    expect(wrapperA.emitted("quote")).toHaveLength(1);
    expect(wrapperB.emitted("quote")).toBeUndefined();

    window.getSelection()?.removeAllRanges();
    selectInside(paneB.timeline);
    await mouseUpSelection();
    buttons = [...document.body.querySelectorAll('[data-test="selection-quote"]')];
    expect(buttons).toHaveLength(1);
    (buttons[0] as HTMLElement).click();
    expect(wrapperB.emitted("quote")).toHaveLength(1);
    expect(wrapperA.emitted("quote")).toHaveLength(1); // unchanged from pane A
  });

  it("preserves ordinary native selection and copying", async () => {
    const { container } = await mountSelection();
    const styles = getComputedStyle(container.querySelector("p")!);
    expect(styles.userSelect === "" || styles.userSelect === "text").toBe(true);
    expect(styles.userSelect).not.toBe("none");
  });
});

describe("ThreadComposer.insertQuote", () => {
  it("appends blockquotes cleanly, preserves existing drafts, puts the caret at the end and focuses", async () => {
    const wrapper = track(mount(ThreadComposer, { props: { adapter: adapterFor("group") }, attachTo: document.body }));
    const textarea = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    await wrapper.get('[data-test="thread-composer-text"]').setValue("My reply");
    const insertQuote = (wrapper.vm as unknown as { insertQuote(text: string): void }).insertQuote;

    insertQuote("> hello\n> world\n\n");
    await nextTick();
    expect(textarea.value).toBe("My reply\n\n> hello\n> world\n\n");
    expect(textarea.value.startsWith("My reply")).toBe(true);
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(textarea.value.length);
    expect(textarea.selectionEnd).toBe(textarea.value.length);

    insertQuote("> next\n\n");
    await nextTick();
    expect(textarea.value.endsWith("> world\n\n> next\n\n")).toBe(true);
  });
});

function event(id: string, seq: number, text: string): ThreadEvent {
  return {
    id,
    threadId: "t1",
    kind: "message",
    payload: { text, role: "assistant" },
    createdAt: new Date(seq * 1000).toISOString(),
    seq,
  } as ThreadEvent;
}

describe("TranscriptJumpLatest + jump to latest", () => {
  it("keeps the soft scrim and renders one circular arrow button with title copy", async () => {
    const wrapper = track(mount(TranscriptJumpLatest, {
      props: { visible: true, unread: 3 },
      global: { stubs: { Transition: true } },
    }));
    expect(wrapper.find(".jump-scrim").exists()).toBe(true);
    const button = wrapper.get('[data-test="jump-latest"]');
    const first = button.element.firstElementChild!;
    expect(first.tagName.toLowerCase()).toBe("svg");
    expect(first.getAttribute("width")).toBe("16");
    expect(wrapper.find('[data-test="jump-latest-count"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="jump-latest-label"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="jump-latest-new"]').exists()).toBe(false);
    expect(button.text()).toBe("3");
    expect(button.attributes("aria-label")).toBe("3 new messages · Back to bottom");
    expect(button.attributes("title")).toBe("3 new messages · Back to bottom");
    await button.trigger("click");
    expect(wrapper.emitted("jump")).toHaveLength(1);
  });

  it("uses only the arrow and its title when there are no unread messages", async () => {
    const wrapper = track(mount(TranscriptJumpLatest, { props: { visible: true }, global: { stubs: { Transition: true } } }));
    expect(wrapper.find('[data-test="jump-latest-label"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="jump-latest-new"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="jump-latest-count"]').exists()).toBe(false);
    const button = wrapper.get('[data-test="jump-latest"]');
    expect(button.text()).toBe("");
    expect(button.attributes("aria-label")).toBe("Back to bottom");
    expect(button.attributes("title")).toBe("Back to bottom");
    expect(button.element.firstElementChild?.tagName.toLowerCase()).toBe("svg");
  });

  it("routes Ctrl+End only to the currently active visible pane in split mode", async () => {
    const makePane = (): { pane: HTMLElement; scroller: HTMLElement; getScrollTop(): number; reset(): void; setScrollTop(value: number): void } => {
      const pane = document.createElement("section");
      pane.className = "workbench-pane";
      const host = document.createElement("div");
      pane.appendChild(host);
      document.body.appendChild(pane);
      const wrapper = track(mount(ThreadTimeline, { props: { events: [event("a", 1, "hello")], kind: "session" }, attachTo: host }));
      const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
      let scrollTop = 100;
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
      Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
      Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value; } });
      scroller.getClientRects = () => ({ length: 1, item: () => rect(), [Symbol.iterator]: function* () { yield rect(); }, }) as unknown as DOMRectList;
      return { pane, scroller, getScrollTop: () => scrollTop, reset: () => { scrollTop = 100; }, setScrollTop: (value: number) => { scrollTop = value; } };
    };
    const a = makePane();
    const b = makePane();
    (document.activeElement as HTMLElement | null)?.blur();

    a.pane.classList.add("focused");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(a.getScrollTop()).toBe(1000);
    expect(b.getScrollTop()).toBe(100);

    a.reset();
    b.reset();
    a.pane.classList.remove("focused");
    b.pane.classList.add("focused");
    b.pane.style.display = "none";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(a.getScrollTop()).toBe(100);
    expect(b.getScrollTop()).toBe(100);

    b.pane.style.display = "";
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    dialog.getClientRects = () => ({ length: 1, item: () => rect(), [Symbol.iterator]: function* () { yield rect(); }, }) as unknown as DOMRectList;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(b.getScrollTop()).toBe(100);

    dialog.remove();
    const composing = new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true, isComposing: true });
    document.dispatchEvent(composing);
    expect(b.getScrollTop()).toBe(100);
    expect(composing.defaultPrevented).toBe(false);

    b.setScrollTop(100);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(b.getScrollTop()).toBe(1000);
  });

  it("Ctrl+End scrolls back to latest when focus is not in an input or editing surface", async () => {
    const wrapper = track(mount(ThreadTimeline, { props: { events: [event("a", 1, "hello"), event("b", 2, "world")], kind: "session" }, attachTo: document.body }));
    const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
    let scrollTop = 100;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value; } });
    scroller.getClientRects = () => ({ length: 1, item: () => rect(), [Symbol.iterator]: function* () { yield rect(); }, }) as unknown as DOMRectList;
    scrollTop = 100;
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.focus();

    const jump = new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(jump);
    expect(scrollTop).toBe(1000);

    scrollTop = 100;
    const editing = document.createElement("textarea");
    document.body.appendChild(editing);
    editing.focus();
    editing.dispatchEvent(new KeyboardEvent("keydown", { key: "End", ctrlKey: true, bubbles: true, cancelable: true }));
    expect(scrollTop).toBe(100);
  });
});
