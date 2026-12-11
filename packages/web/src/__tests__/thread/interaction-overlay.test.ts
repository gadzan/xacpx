import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import { modalLayers, pushModal } from "../../lib/mobile-back";
import { fakeClient, makeInteraction, makeThread } from "./helpers";

const wrappers: Array<{ unmount: () => void }> = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  modalLayers.value = [];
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

async function pressEscapeIn(target: HTMLElement): Promise<void> {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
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

  it("shows a localized receipt after a confirmed answer instead of the raw outcome", async () => {
    const zh = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1", { id: "int-zh", kind: "question", prompt: "Which branch?" }), agentName: "Codex", locale: "zh" },
    });
    wrappers.push(zh);
    await zh.get('[data-test="thread-question-answer"]').setValue("main");
    await zh.get('[data-test="thread-question-submit"]').trigger("click");
    (zh.vm as unknown as { finish: (value: "accepted" | "declined" | "cancelled" | "withdrawn" | "gone", id?: string) => void }).finish("accepted", "int-zh");
    await flushPromises();
    expect(zh.get('[data-test="thread-interaction-outcome"]').text()).toBe("已提交");
    expect(zh.get('[data-test="thread-interaction-outcome"]').attributes("role")).toBe("status");

    const en = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1", { id: "int-en", kind: "permission", prompt: "Run tests?" }), agentName: "Codex", locale: "en" },
    });
    wrappers.push(en);
    await en.get('[data-test="thread-permission-allow_once"]').trigger("click");
    (en.vm as unknown as { finish: (value: "accepted" | "declined" | "cancelled" | "withdrawn" | "gone", id?: string) => void }).finish("declined", "int-en");
    await flushPromises();
    expect(en.get('[data-test="thread-interaction-outcome"]').text()).toBe("Declined");
  });

  it("keeps a confirmed answer visible in the pane until the next interaction arrives", async () => {
    const first = makeInteraction("t1", { id: "int-first", kind: "question", prompt: "First?", status: "open" });
    const answeredFirst = { ...first, status: "answered" as const, answer: "main" };
    let responds = 0;
    const fake = fakeClient({
      "interactions.respond": () => {
        responds += 1;
        return { interaction: answeredFirst };
      },
      "interactions.list": () => ({ interactions: [answeredFirst] }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1" });
    pane.interactions = [first];
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, locale: "zh", autoLoad: false },
    });
    wrappers.push(wrapper);
    await flushPromises();
    await wrapper.get('[data-test="thread-question-answer"]').setValue("main");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(responds).toBe(1);
    expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-interaction-submitted-answer"]').text()).toBe("main");
    expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("已提交");
    expect(wrapper.find('[data-test="thread-question-submit"]').exists()).toBe(false);
  });

  it("expands a truncated submitted answer in place and collapses it again", async () => {
    const longAnswer = "x".repeat(4000);
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: {
        interaction: makeInteraction("t1", { id: "int-long", kind: "question", prompt: "Long?", status: "answered", answer: longAnswer }),
        agentName: "Codex",
        locale: "en",
        settledOutcome: "accepted",
      },
    });
    wrappers.push(wrapper);
    await flushPromises();
    // Touch users cannot use the title tooltip: the clamped echo gets a
    // real disclosure button, and the full text lives in an expanded region.
    const toggle = wrapper.get('[data-test="thread-interaction-submitted-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="thread-interaction-submitted-full"]').exists()).toBe(false);
    await toggle.trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="thread-interaction-submitted-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="thread-interaction-submitted-full"]').text()).toBe(longAnswer);
    await wrapper.get('[data-test="thread-interaction-submitted-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="thread-interaction-submitted-toggle"]').attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="thread-interaction-submitted-full"]').exists()).toBe(false);
  });

  it("offers no expand toggle for a short submitted answer", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: {
        interaction: makeInteraction("t1", { id: "int-short", kind: "question", prompt: "Short?", status: "answered", answer: "main" }),
        agentName: "Codex",
        locale: "en",
        settledOutcome: "accepted",
      },
    });
    wrappers.push(wrapper);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-interaction-submitted-toggle"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-interaction-submitted-answer"]').text()).toBe("main");
  });

  it("returns focus to the composer after keyboard dismissing the receipt", async () => {
    const composer = document.createElement("textarea");
    composer.setAttribute("data-test", "thread-composer-text");
    document.body.append(composer);
    composer.focus();
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: {
        interaction: makeInteraction("t1", { id: "int-focus", kind: "question", prompt: "Short?", status: "answered", answer: "main" }),
        agentName: "Codex",
        locale: "en",
        settledOutcome: "accepted",
      },
    });
    wrappers.push(wrapper);
    await flushPromises();
    const close = wrapper.get('[data-test="thread-interaction-receipt-close"]').element as HTMLElement;
    close.focus();
    expect(document.activeElement).toBe(close);
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    // Focus must not fall to <body>: it returns to the composer surface.
    expect(document.activeElement).toBe(composer);
  });

  it("renders a settled receipt without a dialog and collapses it in place", async () => {
    const longAnswer = "x".repeat(4000);
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: {
        interaction: makeInteraction("t1", { id: "int-settled", kind: "question", prompt: "Long?", status: "answered", answer: longAnswer }),
        agentName: "Codex",
        locale: "en",
        settledOutcome: "accepted",
      },
    });
    wrappers.push(wrapper);
    await flushPromises();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-interaction-receipt"]').text()).toContain("Submitted");
    expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Submitted");
    expect(wrapper.get('[data-test="thread-interaction-submitted-answer"]').attributes("title")).toBe(longAnswer);
    await wrapper.get('[data-test="thread-interaction-receipt-close"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-interaction-receipt"]').exists()).toBe(false);
  });

  it("reads a permission receipt from the kernel-confirmed answer code", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: {
        interaction: makeInteraction("t1", { id: "int-perm", kind: "permission", prompt: "Run?", status: "answered", answer: "reject_once" }),
        agentName: "Codex",
        locale: "en",
        settledOutcome: "accepted",
      },
    });
    wrappers.push(wrapper);
    await flushPromises();
    expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Reject");
    expect(wrapper.find('[data-test="thread-permission-allow_once"]').exists()).toBe(false);
  });

  it("Escape cancels a permission instead of allowing it", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    await flushPromises();
    const card = wrapper.get('[data-test="thread-permission"]').element as HTMLElement;
    card.focus();
    await pressEscapeIn(card);
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("does not steal focus from a composer input when the overlay appears", async () => {
    const composer = document.createElement("input");
    composer.setAttribute("data-test", "fake-composer");
    document.body.append(composer);
    composer.focus();
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    try {
      await flushPromises();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(document.activeElement).toBe(composer);
    } finally {
      composer.remove();
    }
  });

  it.each([
    { name: "code editor", className: "cm-editor" },
    { name: "terminal", className: "xterm" },
  ])("does not steal focus from the $name when the overlay appears", async ({ className }) => {
    const host = document.createElement("div");
    host.className = className;
    host.tabIndex = 0;
    document.body.append(host);
    host.focus();
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    try {
      await flushPromises();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(document.activeElement).toBe(host);
    } finally {
      host.remove();
    }
  });

  it("a second overlay does not steal focus from the first", async () => {
    const first = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { id: "int-a", kind: "question", prompt: "First?" }), agentName: "Codex" },
    });
    wrappers.push(first);
    await flushPromises();
    const firstAnswer = first.get('[data-test="thread-question-answer"]').element as HTMLElement;
    firstAnswer.focus();
    expect(document.activeElement).toBe(firstAnswer);

    const second = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t2", { id: "int-b", kind: "permission", prompt: "Second?" }), agentName: "Codex" },
    });
    wrappers.push(second);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(firstAnswer);
  });

  it("with a top-level layer open, Escape closes that layer only", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      attachTo: document.body,
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },
    });
    wrappers.push(wrapper);
    let closed = 0;
    const remove = pushModal({ id: "test-top-layer-2", close: () => { closed += 1; } });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && modalLayers.value.length) {
        closed += 1;
        remove();
      }
    };
    document.addEventListener("keydown", onKey, true);
    try {
      const cardEl = wrapper.get('[data-test="thread-permission"]').element as HTMLElement;
      cardEl.focus();
      await pressEscapeIn(cardEl);
      expect(closed).toBe(1);
      expect(wrapper.emitted("cancel")).toBeUndefined();
      expect(wrapper.emitted("submit")).toBeUndefined();
    } finally {
      document.removeEventListener("keydown", onKey, true);
      remove();
    }
  });
});
