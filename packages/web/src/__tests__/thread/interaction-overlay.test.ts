import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeInteraction, makeThread } from "./helpers";

const wrappers: Array<{ unmount: () => void }> = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
});

function mountPane(interactions: ReturnType<typeof makeInteraction>[]) {
  const fake = fakeClient({
    "interactions.respond": () => ({ interaction: interactions[0] }),
  });
  const store = createThreadEngine(fake.client);
  const scope = { instanceId: "i1", threadId: "t1" };
  const pane = store.ensurePane(scope);
  pane.thread = makeThread({ id: "t1" });
  pane.interactions = interactions;
  const wrapper = mount(ThreadPane, {
    attachTo: document.body,
    props: { scope, store, locale: "en", autoLoad: false },
  });
  wrappers.push(wrapper);
  return { wrapper, fake, store, scope };
}

async function pressEscape(): Promise<void> {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await flushPromises();
}

describe("ThreadInteractionForm overlay", () => {
  it("renders nothing when there is no open interaction", async () => {
    const { wrapper } = mountPane([]);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-permission"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-question"]').exists()).toBe(false);
  });

  it("renders only the first open interaction per pane", async () => {
    const first = makeInteraction("t1", { id: "int-first", kind: "permission", prompt: "Run tests?", status: "open" });
    const second = makeInteraction("t1", { id: "int-second", kind: "question", prompt: "Which branch?", status: "open" });
    const { wrapper } = mountPane([first, second]);
    await flushPromises();
    expect(wrapper.findAll('[data-test="thread-interaction"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-interaction"]').attributes("data-kind")).toBe("permission");
    expect(wrapper.get('[data-test="thread-permission"]').text()).toContain("Run tests?");
  });

  it("keeps the canonical permission values for all three outcomes", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    await wrapper.get('[data-test="thread-permission-allow_once"]').trigger("click");
    expect(wrapper.emitted("submit")?.[0]).toEqual(["allow_once"]);
  });

  it("emits allow_always and reject values unchanged", async () => {
    for (const value of ["allow_always", "reject_once", "reject_always", "cancel"] as const) {
      const wrapper = mount(ThreadInteractionForm, {
        props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
      });
      wrappers.push(wrapper);
      await wrapper.get(`[data-test="thread-permission-${value}"]`).trigger("click");
      expect(wrapper.emitted("submit")?.[0]).toEqual([value]);
      wrapper.unmount();
    }
  });

  it("submits a question once and blocks double submits", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "question", prompt: "Which branch?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    await wrapper.get('[data-test="thread-question-answer"]').setValue("main");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    expect(wrapper.emitted("submit")).toHaveLength(1);
    expect(wrapper.emitted("submit")?.[0]).toEqual(["main"]);
  });

  it("Escape cancels a permission instead of allowing it", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    await pressEscape();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("Escape cancels a question instead of submitting an answer", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "question", prompt: "Which branch?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    await wrapper.get('[data-test="thread-question-answer"]').setValue("main");
    await pressEscape();
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });
});
