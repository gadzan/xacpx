import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { compileStyle, parse } from "@vue/compiler-sfc";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ThreadHeader from "../../thread/ThreadHeader.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import SelectMenu from "../../components/SelectMenu.vue";
import TopicSwitcher from "../../components/TopicSwitcher.vue";
import { modalLayers, pushModal } from "../../lib/mobile-back";
import { KIND_ADAPTERS } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function readSource(rel: string): string {
  return readFileSync(`${process.cwd()}/${rel}`, "utf8");
}

function compiledStyle(rel: string): string {
  const { descriptor } = parse(readSource(rel));
  const style = descriptor.styles[0];
  expect(style, rel).toBeTruthy();
  return compileStyle({ source: style!.content, filename: rel, id: "wave18", scoped: true }).code;
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
});

describe("wave18 shell polish — CSS contracts", () => {
  it("keeps the narrow-docked drawers flush with their leave position", () => {
    const css = compiledStyle("src/thread/WorkbenchShell.vue");
    // Docked top is declared before the narrow leave override, and the override
    // keeps that same top so the exit does not jump. The dock is the topbar plus
    // the measured being-controlled notice height.
    const dockTop = "calc(3.25rem + var(--remote-control-notice-height, 0px))";

    // Innermost rule bodies, so a `top` can be read per selector.
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
      selector: match[1].trim().split("\n").pop()!.trim(),
      body: match[2],
    }));
    const topOf = (selector: string, mustInclude: string): string => {
      const rule = rules.find((entry) => entry.selector.includes(selector) && entry.body.includes(mustInclude));
      expect(rule, `${selector} ${mustInclude}`).toBeTruthy();
      const top = /top:\s*([^;]+);/.exec(rule!.body)?.[1]?.trim();
      expect(top, `${selector} top`).toBeTruthy();
      return top!;
    };

    // No lease held: the shell declares the variable at 0px, and the var()
    // fallback is 0px too, so the dock is the plain 3.25rem topbar offset.
    const shell = rules.find((entry) => entry.selector.startsWith(".workbench-shell[data-v-wave18]"));
    expect(shell?.body).toContain("--remote-control-notice-height: 0px");
    expect(dockTop).toContain("var(--remote-control-notice-height, 0px)");

    const filesOpen = topOf(".workbench-files[data-v-wave18]", "left: 14.5rem");
    const filesLeave = topOf(".workbench-files.ui-drawer-left-leave-active[data-v-wave18]", "top:");
    const filesLeaveCollapsed = topOf(
      ".workbench-shell.sidebar-collapsed .workbench-files.ui-drawer-left-leave-active[data-v-wave18]",
      "top:",
    );
    const pluginsOpen = topOf(".workbench-plugins[data-v-wave18]", "right: 0");
    const pluginsLeave = topOf(".workbench-plugins.ui-drawer-right-leave-active[data-v-wave18]", "top:");

    expect(filesOpen).toBe(dockTop);
    expect(pluginsOpen).toBe(dockTop);
    // Collapsing must not jump: the leave position is the open position.
    expect(filesLeave).toBe(filesOpen);
    expect(filesLeaveCollapsed).toBe(filesOpen);
    expect(pluginsLeave).toBe(pluginsOpen);
  });

  it("clears the toolbar press transform under reduced motion", () => {
    const css = compiledStyle("src/thread/WorkbenchShell.vue");
    const reduceIndex = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reduceIndex).toBeGreaterThan(-1);
    const slice = css.slice(reduceIndex);
    expect(slice).toContain(".workbench-toolbar button[data-v-wave18]:active:not(:disabled)");
    expect(slice).toContain("transform: none");
    // Reduced motion stays last.
    expect(css.indexOf("@media", reduceIndex + 1)).toBe(-1);
  });

  it("tokenizes the worktree close transition on the spring vocabulary", () => {
    const css = compiledStyle("src/thread/ThreadPane.vue");
    const closeIndex = css.indexOf(".thread-worktree-close[data-v-wave18]");
    expect(closeIndex).toBeGreaterThan(-1);
    const rule = css.slice(closeIndex, closeIndex + 900);
    expect(rule).toContain("var(--dur-fast");
    expect(rule).toContain("var(--ease-spring");
    expect(rule).not.toContain("140ms ease");
  });
});

describe("wave18 shell polish — command palette focus", () => {
  it("returns focus to the real opener, falling back to ··· only when it is gone", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    const wrapper = track(mount(WorkbenchShell, {
      props: { store, autoLoad: false },
      attachTo: document.body,
    }));
    await flushPromises();

    const jump = wrapper.get('[data-test="workbench-command-open"]');
    (jump.element as HTMLElement).focus();
    expect(document.activeElement).toBe(jump.element);

    await jump.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);

    // Close via Escape on the document (the palette's own close path).
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    if (wrapper.find('[data-test="command-palette"]').exists()) {
      await wrapper.get('[data-test="command-palette"]').trigger("keydown", { key: "Escape" });
      await flushPromises();
    }
    expect(document.activeElement).toBe(jump.element);
  });

  it("records the invoker when opened from the keyboard shortcut", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    const wrapper = track(mount(WorkbenchShell, {
      props: { store, autoLoad: false },
      attachTo: document.body,
    }));
    await flushPromises();
    const composer = wrapper.get('[data-test="workbench-command-open"]');
    (composer.element as HTMLElement).focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(composer.element);
  });
});

describe("wave18 shell polish — thread more menu layers", () => {
  it("registers the menu layer with its scopeKey so split panes do not collide", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    const mountHeader = (threadId: string) => track(mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId },
        store,
        thread: makeThread({ id: threadId, kind: "session", title: threadId }),
        adapter: KIND_ADAPTERS.session,
        locale: "en",
      },
      attachTo: document.body,
    }));
    const a = mountHeader("t-a");
    const b = mountHeader("t-b");
    await a.get('[data-test="thread-more-toggle"]').trigger("click");
    await b.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    const ids = modalLayers.value.map((layer) => layer.id);
    expect(ids).toContain("thread-more-menu:i1:t-a");
    expect(ids).toContain("thread-more-menu:i1:t-b");
  });

  it("only the pane whose menu is on top claims Escape", async () => {
    const fake = fakeClient({ "plugin.topics.list": () => ({ topics: [] }) });
    const store = createThreadEngine(fake.client);
    const a = track(mount(ThreadHeader, {
      props: {
        scope: { instanceId: "i1", threadId: "t-a" },
        store,
        thread: makeThread({ id: "t-a", kind: "session", title: "A" }),
        adapter: KIND_ADAPTERS.session,
        locale: "en",
      },
      attachTo: document.body,
    }));
    await a.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    expect(a.get('[data-test="thread-more-toggle"]').attributes("aria-expanded")).toBe("true");
    // A higher layer (palette) owns Escape; the menu must stay quiet.
    const unregister = pushModal({ id: "command-palette", close: () => {} });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(a.get('[data-test="thread-more-toggle"]').attributes("aria-expanded")).toBe("true");
    unregister();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    await flushPromises();
    expect(a.get('[data-test="thread-more-toggle"]').attributes("aria-expanded")).toBe("false");
  });
});

describe("wave18 shell polish — dropdown origins", () => {
  it("anchors SelectMenu's spring to the bottom edge when flipped upward", async () => {
    const source = readSource("src/components/SelectMenu.vue");
    expect(source).toContain('data-origin');
    expect(source).toContain("upward ? 'bottom' : 'top'");
    expect(source).toContain('.select-panel[data-origin="bottom"]');
    expect(source).toContain("transform-origin: bottom center");
  });

  it("anchors TopicSwitcher's panel to the bottom edge when flipped upward", async () => {
    const source = readSource("src/components/TopicSwitcher.vue");
    expect(source).toContain('transformOrigin: useAbove ? "bottom center" : "top center"');
  });

  it("flips SelectMenu origin bottom on a short viewport", async () => {
    const heightDescriptor = Object.getOwnPropertyDescriptor(window, "innerHeight");
    Object.defineProperty(window, "innerHeight", { value: 200, configurable: true });
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rectFor = (el: Element) => ({ x: 0, y: 150, top: 150, left: 0, bottom: 180, right: 120, width: 120, height: 30, toJSON: () => ({}) } as DOMRect);
    HTMLElement.prototype.getBoundingClientRect = function () {
      const testId = this.getAttribute?.("data-test");
      return testId === "pick-menu" ? rectFor(this) : originalRect.call(this);
    };
    try {
      const wrapper = track(mount(SelectMenu, {
        props: {
          modelValue: "a",
          dataTest: "pick-menu",
          groups: [{ label: "G", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] }],
          ariaLabel: "Pick",
        },
        attachTo: document.body,
      }));
      const triggerEl = wrapper.get('[data-test="pick-menu"]').element as HTMLElement;
      triggerEl.click();
      await flushPromises();
      await nextTick();
      const panel = document.querySelector(".select-panel");
      expect(panel?.getAttribute("data-origin")).toBe("bottom");
      expect((panel as HTMLElement | null)?.style.transformOrigin ?? "").toBe("");
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect;
      if (heightDescriptor) Object.defineProperty(window, "innerHeight", heightDescriptor);
    }
  });
});

describe("wave18 shell polish — cold group topic dedupe", () => {
  it("coalesces duplicate participants/policy loads for one cold opening", async () => {
    const parent = makeThread({ id: "group-1", kind: "group", title: "Crew", workspaceId: "w1" });
    const fake = fakeClient({
      "threads.get": (input: unknown) => {
        const threadId = (input as { threadId?: string }).threadId;
        return { thread: threadId === "group-1" ? parent : makeThread({ id: "t1", kind: "topic", title: "Topic", workspaceId: "w1", parentThreadId: "group-1" }) };
      },
      "participants.list": () => ({ members: [] }),
      "policies.get": () => ({ policy: { routing: "lead" }, revision: 1 }),
      "interactions.list": () => ({ items: [] }),
      "turns.queue.list": () => ({ items: [] }),
      "threads.events.list": () => ({ items: [] }),
    });
    const store = createThreadEngine(fake.client);
    const topicScope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(topicScope);
    store.pane(topicScope)!.thread = makeThread({ id: "t1", kind: "topic", title: "Topic", workspaceId: "w1", parentThreadId: "group-1" });
    const wrapper = track(mount(ThreadPane, {
      props: { scope: topicScope, store, autoLoad: true, locale: "en" },
      attachTo: document.body,
    }));
    await flushPromises();
    await flushPromises();
    const membersCalls = fake.calls.filter((call) => call.name === "participants.list");
    const policyCalls = fake.calls.filter((call) => call.name === "policies.get");
    expect(membersCalls.length).toBeLessThanOrEqual(1);
    expect(policyCalls.length).toBeLessThanOrEqual(1);
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);
  });
});
