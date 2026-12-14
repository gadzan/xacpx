import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

async function rendered(): Promise<void> {
  await nextTick();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await nextTick();
}

async function settled(): Promise<void> {
  // find scroll/locate is debounced 120ms; wait past it, then flush renders.
  await new Promise((resolve) => setTimeout(resolve, 220));
  await rendered();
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

function caseButton(root: ParentNode): HTMLButtonElement {
  return need<HTMLButtonElement>(root, '[data-test="find-in-thread-case"]');
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function makeTimeline(events: ThreadEvent[], scope: ThreadScope = { instanceId: "i1", threadId: "t1" }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const wrapper = mount(ThreadTimeline, {
    props: { events, scope, kind: "session", locale: "en" },
    attachTo: host,
  });
  wrappers.push(wrapper);
  const scroller = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
  scroller.getClientRects = visibleRects;
  return { wrapper, host, scroller };
}

async function openAndType(query: string): Promise<void> {
  press(document, { key: "f", ctrlKey: true });
  await rendered();
  const field = input(bar(document.body)!);
  field.value = query;
  field.dispatchEvent(new InputEvent("input", { bubbles: true, data: query, inputType: "insertText" }));
  await rendered();
}

describe("find in thread case sensitivity and clear", () => {
  it("matches case-insensitively by default, then exactly after clicking Aa", async () => {
    makeTimeline([
      event("a1", 1, "Error handling failed"),
      event("a2", 2, "the error was logged"),
      event("a3", 3, "ERROR everywhere"),
    ]);
    await openAndType("Error");

    expect(count(document.body)).toBe("1 / 3");
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(3);
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("false");

    caseButton(document.body).click();
    await rendered();

    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("true");
    expect(count(document.body)).toBe("1 / 1");
    const matched = document.body.querySelectorAll('[data-find-match="true"]');
    expect(matched).toHaveLength(1);
    expect(matched[0]?.getAttribute("data-event-id")).toBe("a1");

    caseButton(document.body).click();
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("false");
    expect(count(document.body)).toBe("1 / 3");
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(3);
  });

  it("toggles match case with Alt+C, and ignores Alt+C with Ctrl or Meta held", async () => {
    makeTimeline([event("a1", 1, "Error case"), event("a2", 2, "error case")]);
    await openAndType("Error");
    expect(count(document.body)).toBe("1 / 2");

    press(input(bar(document.body)!), { key: "c", altKey: true, ctrlKey: true });
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("false");

    press(input(bar(document.body)!), { key: "C", altKey: true });
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("true");
    expect(count(document.body)).toBe("1 / 1");

    press(input(bar(document.body)!), { key: "c", altKey: true });
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("false");
    expect(count(document.body)).toBe("1 / 2");
  });

  it("toggles on macOS Option+C where the key reads ç but the code is KeyC", async () => {
    makeTimeline([event("a1", 1, "Error case"), event("a2", 2, "error case")]);
    await openAndType("Error");
    expect(count(document.body)).toBe("1 / 2");

    press(input(bar(document.body)!), { key: "ç", code: "KeyC", altKey: true });
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("true");
    expect(count(document.body)).toBe("1 / 1");
  });

  it("expands only the collapsed message whose case matches exactly", async () => {
    const filler = Array.from({ length: 20 }, () => "filler").join("\n");
    makeTimeline([
      event("u1", 1, `${filler}\nError at end`, "user"),
      event("u2", 2, `${filler}\nerror at end`, "user"),
      event("a3", 3, "Error"),
    ]);
    await openAndType("Error");
    caseButton(document.body).click();
    await settled();

    expect(count(document.body)).toBe("1 / 2");
    const toggles = document.body.querySelectorAll('[data-test="timeline-user-collapse-toggle"]');
    expect(toggles).toHaveLength(2);
    expect(toggles[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(toggles[1]?.getAttribute("aria-expanded")).toBe("false");
    const matchedIds = [...document.body.querySelectorAll('[data-find-match="true"]')]
      .map((el) => el.getAttribute("data-event-id"));
    expect(matchedIds).toEqual(["u1", "a3"]);
  });

  it("load-earlier lands on the exact-case hit only while Aa is on", async () => {
    const loaded = [event("a1", 5, "the error was logged")];
    const { wrapper } = makeTimeline(loaded);
    await wrapper.setProps({ hasMore: true });
    await rendered();
    await openAndType("Error");
    // Insensitive first: the loaded lowercase hit matches, no affordance.
    expect(count(document.body)).toBe("1 / 1");
    expect(document.body.querySelector('[data-test="find-in-thread-load-earlier"]')).toBeNull();

    caseButton(document.body).click();
    await rendered();
    // Sensitive now: loaded window has no exact hit, affordance appears.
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
      await new Promise((resolve) => setTimeout(resolve, 350));
      await wrapper.setProps({
        events: [
          event("a0lower", 1, "an error in the older page"),
          event("a0exact", 2, "an Error in the older page"),
          ...loaded,
        ],
      });
      await rendered();
      await new Promise((resolve) => setTimeout(resolve, 300));
      await rendered();
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
    expect(count(document.body)).toBe("1 / 1");
    const active = need(document.body, '[data-find-active="true"]');
    expect(active.getAttribute("data-event-id")).toBe("a0exact");
    expect(document.body.querySelectorAll('[data-find-active="true"]')).toHaveLength(1);
    expect(scrolledRows).toContain("a0exact");
    expect(scrolledRows).not.toContain("a0lower");
  });

  it("clears the query with the clear button, drops highlights and refocuses the input", async () => {
    makeTimeline([event("a1", 1, "alpha beta"), event("a2", 2, "alpha again")]);
    await openAndType("alpha");
    expect(count(document.body)).toBe("1 / 2");

    const clear = need<HTMLButtonElement>(document.body, '[data-test="find-in-thread-clear"]');
    expect(clear.getAttribute("aria-label")).toBe("Clear search");
    clear.click();
    await rendered();

    expect(input(bar(document.body)!).value).toBe("");
    expect(count(document.body)).toBe("0 / 0");
    expect(document.body.querySelectorAll('[data-find-match="true"]')).toHaveLength(0);
    expect(document.activeElement).toBe(input(bar(document.body)!));
    expect(document.body.querySelector('[data-test="find-in-thread-clear"]')).toBeNull();
  });

  it("hides the clear button for an empty query", async () => {
    makeTimeline([event("a1", 1, "alpha")]);
    press(document, { key: "f", ctrlKey: true });
    await rendered();
    expect(document.body.querySelector('[data-test="find-in-thread-clear"]')).toBeNull();
  });

  it("resets match case when the thread scope changes", async () => {
    const { wrapper } = makeTimeline(
      [event("a1", 1, "Error one"), event("a2", 2, "error two")],
      { instanceId: "i1", threadId: "t1" },
    );
    await openAndType("Error");
    caseButton(document.body).click();
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("true");
    expect(count(document.body)).toBe("1 / 1");

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t2" } });
    await rendered();
    expect(bar(document.body)).toBeNull();

    press(document, { key: "f", ctrlKey: true });
    await rendered();
    expect(caseButton(document.body).getAttribute("aria-pressed")).toBe("false");
    expect(count(document.body)).toBe("0 / 0");
  });
});
