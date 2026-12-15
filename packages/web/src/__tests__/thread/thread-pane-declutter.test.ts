import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { compileStyle, parse } from "@vue/compiler-sfc";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { modalLayers, pushModal } from "../../lib/mobile-back";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeMember, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function engine(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "plugin.topics.list": () => ({ topics: [] }),
    "plugin.worktree.status": () => ({
      isGit: true,
      bound: false,
      dirtyFiles: [],
      conflicts: [],
      ahead: 0,
      behind: 0,
      merging: false,
    }),
    ...handlers,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

function mountPane(overrides: Partial<ReturnType<typeof makeThread>> = {}, handlers: Record<string, (input: unknown) => unknown> = {}) {
  const { store, fake } = engine(handlers);
  const pane = store.ensurePane(scope);
  pane.thread = makeThread({ id: "t1", title: "Scoped", ...overrides });
  pane.timelineLoaded = true;
  const wrapper = track(mount(ThreadPane, {
    props: { scope, store, autoLoad: false, locale: "en" },
    attachTo: document.body,
  }));
  return { wrapper, store, pane, fake };
}

async function openMore(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
  await nextTick();
}

function bodyEl(testId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-test="${testId}"]`);
  if (!element) throw new Error(`missing ${testId}`);
  return element;
}

async function expectTraceClosed(wrapper: VueWrapper): Promise<void> {
  const toggle = wrapper.get('[data-test="thread-more-toggle"]');
  const close = wrapper.find('[data-test="thread-trace-close"]');
  if (close.exists()) await close.trigger("click");
  else if (document.querySelector('[data-test="trace-overlay-drawer"]')) {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  }
  await flushPromises();
  expect(document.activeElement).toBe(toggle.element);
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
  document.body.innerHTML = "";
});

describe("thread pane declutter", () => {
  it("gives a Direct Bot a labelled header and no policy surface at all", async () => {
    const { wrapper } = mountPane({ kind: "direct", title: "Helper Bot" });
    await flushPromises();

    // No bare uppercase kind badge and no shield that opens a raw <dl> policy block.
    expect(wrapper.find('[data-test="thread-kind"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-policy-panel"]').exists()).toBe(false);
    expect(wrapper.find(".thread-pane-panel").exists()).toBe(false);
    // The two Bot actions explain themselves on hover and to assistive tech.
    expect(wrapper.get('[data-test="bot-glance-button"]').text()).toBe("");
    expect(wrapper.get('[data-test="bot-glance-button"]').attributes("title")).toBe("Bot overview");
    expect(wrapper.get('[data-test="bot-glance-button"]').attributes("aria-label")).toBe("Bot overview");
    expect(wrapper.get('[data-test="thread-persona"]').text()).toBe("");
    expect(wrapper.get('[data-test="thread-persona"]').attributes("title")).toBe("Bot settings");
    expect(wrapper.get('[data-test="thread-persona"]').attributes("aria-label")).toBe("Bot settings");
  });

  it("opens the worktree as a body-level drawer and closes it with Escape or the backdrop", async () => {
    const { wrapper } = mountPane({ kind: "topic", title: "Topic" });
    await flushPromises();
    await openMore(wrapper);
    bodyEl("thread-worktree").click();
    await flushPromises();

    const drawer = bodyEl("thread-worktree-panel");
    // The drawer lives outside the pane, so the message flow is never pushed down.
    expect(drawer.closest(".thread-pane")).toBeNull();
    expect(wrapper.find(".thread-pane-panel").exists()).toBe(false);
    expect(bodyEl("thread-worktree-close")).toBeTruthy();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-test="thread-worktree-panel"]')).toBeNull();

    await openMore(wrapper);
    bodyEl("thread-worktree").click();
    await flushPromises();
    expect(document.querySelector('[data-test="thread-worktree-panel"]')).not.toBeNull();
    bodyEl("thread-worktree-backdrop").click();
    await nextTick();
    expect(document.querySelector('[data-test="thread-worktree-panel"]')).toBeNull();
  });

  it("folds every destructive action into its own menu section and closes on a second press", async () => {
    const { wrapper } = mountPane({ kind: "topic", title: "Topic" });
    await flushPromises();

    // Nothing destructive sits next to the ordinary icons.
    expect(wrapper.find('[data-test="thread-clear"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-archive"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-delete"]').exists()).toBe(false);

    const toggle = wrapper.get('[data-test="thread-more-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    await openMore(wrapper);
    expect(toggle.attributes("aria-expanded")).toBe("true");

    const menu = bodyEl("thread-more-menu");
    const danger = menu.querySelector(".thread-more-section.is-danger");
    expect(danger).not.toBeNull();
    expect(danger?.querySelector('[data-test="thread-clear"]')).not.toBeNull();
    expect(danger?.querySelector('[data-test="thread-archive"]')).not.toBeNull();
    expect(danger?.querySelector('[data-test="thread-delete"]')).not.toBeNull();
    expect(menu.querySelector(".thread-more-divider")).not.toBeNull();

    // Pressing the toggle again takes the menu back.
    await toggle.trigger("click");
    await nextTick();
    expect(toggle.attributes("aria-expanded")).toBe("false");
  });

  it("shows group surfaces only for a Group Topic", async () => {
    const { wrapper, pane, store, fake } = mountPane(
      { kind: "topic", title: "Group topic", parentThreadId: "group-1" },
      {
        "threads.get": (input: unknown) => {
          const threadId = (input as { threadId?: string }).threadId;
          return { thread: makeThread({ id: threadId ?? "", kind: threadId === "group-1" ? "group" : "topic", title: "Group" }) };
        },
        "participants.list": () => ({ members: [makeMember("t1", { id: "m1", profileId: "pf-1" })] }),
      },
    );
    // The parent Group is absent from the loaded sidebar page and the Topic's
    // own roster is empty: the cold-open path must still find the group.
    expect(store.threadsForKinds("i1", ["direct", "group"]).some((thread) => thread.id === "group-1")).toBe(false);
    await (wrapper.vm as unknown as { $forceUpdate?: () => void }).$forceUpdate?.();
    void (wrapper.vm as { resolveParentKind?: () => Promise<void> }).resolveParentKind?.();
    await flushPromises();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "threads.get" && (call.input as { threadId?: string })?.threadId === "group-1")).toBe(true);
    expect(fake.calls.some((call) => call.name === "participants.list")).toBe(true);
    expect(wrapper.get('[data-test="thread-members"]').attributes("title")).toContain("Members");
    expect(wrapper.get('[data-test="thread-members"]').attributes("aria-label")).toContain("Members");
    void pane;
    await wrapper.get('[data-test="thread-members"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="group-settings-drawer"]')).not.toBeNull();
    expect(pane.members).toHaveLength(1);
  });

  it("restores focus to the more toggle when a drawer opened from the menu closes", async () => {
    const { wrapper } = mountPane({ kind: "topic", title: "Topic" });
    await flushPromises();
    const toggle = wrapper.get('[data-test="thread-more-toggle"]');
    (toggle.element as HTMLElement).focus();
    await openMore(wrapper);
    bodyEl("thread-trace-open").click();
    await flushPromises();
    // The trace drawer captured the toggle as its restore target, not the dying row.
    await expectTraceClosed(wrapper);
  });

  it("yields Escape to a layer above the more menu instead of swallowing it", async () => {
    const { wrapper } = mountPane({ kind: "topic", title: "Topic" });
    await flushPromises();
    await openMore(wrapper);
    expect(document.querySelector('[data-test="thread-more-menu"]')).not.toBeNull();
    const unregister = pushModal({ id: "command-palette", close: () => {} });
    const before = document.activeElement;
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-test="thread-more-menu"]')).not.toBeNull();
    expect(document.activeElement).toBe(before);
    unregister();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.querySelector('[data-test="thread-more-menu"]')).toBeNull();
    expect(document.activeElement).toBe(wrapper.get('[data-test="thread-more-toggle"]').element);
  });

  it("drags the mobile worktree sheet by the gesture's own offset and springs back", async () => {
    const { wrapper } = mountPane({ kind: "topic", title: "Topic" });
    await flushPromises();
    await openMore(wrapper);
    bodyEl("thread-worktree").click();
    await flushPromises();
    const drawer = bodyEl("thread-worktree-panel");
    const grabber = bodyEl("thread-worktree-grabber");
    const pointer = (type: string, clientY: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientY, pointerId: 9, pointerType: "touch", isPrimary: true, button: 0 });
      return event;
    };
    grabber.dispatchEvent(pointer("pointerdown", 100));
    grabber.dispatchEvent(pointer("pointermove", 160));
    await nextTick();
    expect(drawer.style.getPropertyValue("--thread-worktree-drag-y")).toBe("60px");
    expect(drawer.classList.contains("dragging")).toBe(true);
    expect(drawer.classList.contains("worktree-gestured")).toBe(true);
    grabber.dispatchEvent(pointer("pointerup", 160));
    await nextTick();
    expect(drawer.style.getPropertyValue("--thread-worktree-drag-y")).toBe("");
    expect(drawer.classList.contains("dragging")).toBe(false);
    // The entrance must not replay on release: the gestured class stays until close.
    expect(drawer.classList.contains("worktree-gestured")).toBe(true);
    expect(document.querySelector('[data-test="thread-worktree-panel"]')).not.toBeNull();
    // 190px: past the 88px dismissal threshold, the drawer must go.
    grabber.dispatchEvent(pointer("pointerdown", 100));
    grabber.dispatchEvent(pointer("pointermove", 290));
    await nextTick();
    expect(drawer.style.getPropertyValue("--thread-worktree-drag-y")).toBe("190px");
    grabber.dispatchEvent(pointer("pointerup", 290));
    await flushPromises();
    expect(document.querySelector('[data-test="thread-worktree-panel"]')).toBeNull();
  });

  it("keeps reduced-motion last in every touched stylesheet", () => {
    for (const file of [
      "src/thread/ThreadHeader.vue",
      "src/thread/ThreadPane.vue",
      "src/components/BotGlancePopover.vue",
      "src/components/MobileSessionDetailsSheet.vue",
    ]) {
      const source = readFileSync(`${process.cwd()}/${file}`, "utf8");
      const { descriptor } = parse(source);
      const style = descriptor.styles[0];
      expect(style, file).toBeTruthy();
      const compiled = compileStyle({ source: style!.content, filename: file, id: "declutter", scoped: true }).code;
      const reduceIndex = compiled.indexOf("@media (prefers-reduced-motion: reduce)");
      expect(reduceIndex, file).toBeGreaterThan(-1);
      // Nothing may re-introduce motion after the reduced-motion block.
      expect(compiled.indexOf("@media", reduceIndex + 1), file).toBe(-1);
    }
  });
});
