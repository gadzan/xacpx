import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { compileStyle, parse } from "@vue/compiler-sfc";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { modalLayers } from "../../lib/mobile-back";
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
    // The two Bot actions explain themselves.
    expect(wrapper.get('[data-test="bot-glance-button"]').text()).toContain("Overview");
    expect(wrapper.get('[data-test="thread-persona"]').text()).toContain("Settings");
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
    const members = [makeMember("t1", { id: "m1", profileId: "pf-1" }), makeMember("t1", { id: "m2", profileId: "pf-2" })];
    const { wrapper, pane } = mountPane({ kind: "topic", title: "Group topic" });
    pane.members = members;
    await flushPromises();
    expect(wrapper.find('[data-test="thread-members"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-members"]').trigger("click");
    await flushPromises();
    expect(document.querySelector('[data-test="group-settings-drawer"]')).not.toBeNull();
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
