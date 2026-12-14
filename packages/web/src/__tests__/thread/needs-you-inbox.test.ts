import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import NeedsYouInbox from "../../components/NeedsYouInbox.vue";
import type { NeedsYouEntry } from "../../components/needs-you";
import { pushModal } from "../../lib/mobile-back";
import { deferred, makeInteraction } from "./helpers";

const wrappers: VueWrapper[] = [];
const extras: HTMLElement[] = [];

function entry(instanceName: string, threadId: string, overrides: Parameters<typeof makeInteraction>[1] = {}): NeedsYouEntry {
  const interaction = makeInteraction(threadId, overrides);
  return {
    instanceId: overrides.instanceId ?? "i1",
    instanceName,
    interaction: interaction.kind === "question" || interaction.availableOutcomes !== undefined
      ? interaction
      : { ...interaction, availableOutcomes: ["allow_once", "allow_always", "reject_once", "reject_always"] as const },
  };
}

function mountInbox(options: {
  entries?: NeedsYouEntry[];
  loading?: boolean;
  error?: string;
  locale?: string;
  respond?: (entry: NeedsYouEntry, answer: unknown) => Promise<void>;
} = {}) {
  const wrapper = mount(NeedsYouInbox, {
    attachTo: document.body,
    props: {
      entries: options.entries ?? [],
      loading: options.loading ?? false,
      error: options.error ?? "",
      locale: options.locale ?? "en",
      respond: (options.respond ?? (async () => {})) as never,
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) {
    if (wrapper.vm) wrapper.unmount();
  }
  for (const extra of extras.splice(0)) extra.remove();
});

describe("NeedsYouInbox", () => {
  it("filters by type with counts, searches prompts and machines, and keeps a friendly no-match state", async () => {
    const wrapper = mountInbox({
      entries: [
        entry("Gadzan-LEGION", "t1", { id: "p1", kind: "permission", prompt: "Allow npm install", createdAt: "2026-12-04T08:00:00.000Z" }),
        entry("Office-Runner", "t2", { id: "a1", kind: "approval", prompt: "Approve the plan", createdAt: "2026-12-04T08:10:00.000Z" }),
        entry("Gadzan-LEGION", "t3", { id: "q1", kind: "question", prompt: "Which branch?", createdAt: "2026-12-04T08:20:00.000Z" }),
        entry("Office-Runner", "t4", { id: "q2", kind: "question", prompt: "Ship it?", createdAt: "2026-12-04T08:30:00.000Z" }),
      ],
    });
    await flushPromises();

    expect(wrapper.get('[data-test="needs-you-count"]').text()).toBe("4 open");
    expect(wrapper.get('[data-test="needs-you-filter-all"]').text()).toContain("4");
    expect(wrapper.get('[data-test="needs-you-filter-permission"]').text()).toContain("2");
    expect(wrapper.get('[data-test="needs-you-filter-question"]').text()).toContain("2");
    expect(wrapper.get('[data-test="needs-you-filter-all"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-test="needs-you-kind-p1"]').text()).toBe("Permission");
    expect(wrapper.get('[data-test="needs-you-kind-a1"]').text()).toBe("Approval");
    expect(wrapper.get('[data-test="needs-you-time-q1"]').attributes("title")).toContain("2026");
    expect(wrapper.text()).toContain("Gadzan-LEGION");

    await wrapper.get('[data-test="needs-you-filter-permission"]').trigger("click");
    expect(wrapper.findAll('[data-test="needs-you-entry"]')).toHaveLength(2);
    expect(wrapper.find('[data-test="needs-you-answer-q1"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="needs-you-filter-permission"]').attributes("aria-pressed")).toBe("true");

    await wrapper.get('[data-test="needs-you-filter-question"]').trigger("click");
    expect(wrapper.findAll('[data-test="needs-you-entry"]')).toHaveLength(2);
    await wrapper.get('[data-test="needs-you-search"]').setValue("branch");
    expect(wrapper.findAll('[data-test="needs-you-entry"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="needs-you-answer-q1"]').exists()).toBe(true);

    await wrapper.get('[data-test="needs-you-search"]').setValue("Office-Runner");
    expect(wrapper.findAll('[data-test="needs-you-entry"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="needs-you-answer-q2"]').exists()).toBe(true);

    await wrapper.get('[data-test="needs-you-search"]').setValue("nothing here");
    expect(wrapper.get('[data-test="needs-you-no-results"]').text()).toContain("Nothing matches");
    await wrapper.get('[data-test="needs-you-clear-filters"]').trigger("click");
    expect(wrapper.findAll('[data-test="needs-you-entry"]')).toHaveLength(4);
    expect(wrapper.get('[data-test="needs-you-filter-all"]').attributes("aria-pressed")).toBe("true");
  });

  it("shows loading, empty, error, close and open-thread contracts", async () => {
    const loading = mountInbox({ loading: true, error: "Lost the connection" });
    await flushPromises();
    expect(loading.get('[data-test="needs-you-error"]').text()).toContain("Lost the connection");
    expect(loading.get('[data-test="needs-you-loading"]').text()).toContain("Loading");
    expect(loading.find('[data-test="needs-you-empty"]').exists()).toBe(false);
    expect(loading.find('[data-test="needs-you-filter-all"]').exists()).toBe(false);

    const empty = mountInbox();
    await flushPromises();
    expect(empty.get('[data-test="needs-you-empty"]').text()).toContain("Nothing needs you");
    await empty.get('[data-test="needs-you-close"]').trigger("click");
    expect(empty.emitted("close")).toHaveLength(1);

    const withEntry = mountInbox({ entries: [entry("Gadzan-LEGION", "t1", { id: "p1", kind: "permission" })] });
    await flushPromises();
    expect(withEntry.find('[data-plugin-slot="inbox"]').exists()).toBe(true);
    await withEntry.get('[data-test="needs-you-open"]').trigger("click");
    expect(withEntry.emitted("open-scope")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "t1" }]);
  });

  it("closes on Escape, traps Tab, and restores the trigger focus", async () => {
    const removeLayer = pushModal({ id: "needs-you", close: () => {} });
    const trigger = document.createElement("button");
    trigger.textContent = "Open inbox";
    document.body.append(trigger);
    extras.push(trigger);
    trigger.focus();

    const wrapper = mountInbox({ entries: [entry("Gadzan-LEGION", "t1", { id: "p1", kind: "permission" })] });
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('[data-test="needs-you-search"]').element);

    const last = wrapper.get('[data-test="needs-you-reject"]').element as HTMLElement;
    last.focus();
    expect(document.activeElement).toBe(last);
    await wrapper.get('[data-test="needs-you-inbox"]').trigger("keydown", { key: "Tab" });
    expect(document.activeElement).toBe(wrapper.get('[data-test="needs-you-close"]').element);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(wrapper.emitted("close")).toHaveLength(1);

    wrapper.unmount();
    wrappers.splice(wrappers.indexOf(wrapper), 1);
    removeLayer();
    expect(document.activeElement).toBe(trigger);
  });

  it("submits a question with Enter but never while the IME is composing", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({
      entries: [entry("Gadzan-LEGION", "t1", { id: "q1", kind: "question", prompt: "Which branch?" })],
      respond,
    });
    await flushPromises();
    const input = wrapper.get('[data-test="needs-you-answer-q1"]');
    await input.setValue("main");

    await input.trigger("keydown", { key: "Enter", isComposing: true });
    await input.trigger("compositionstart");
    await input.trigger("keydown", { key: "Enter" });
    expect(respond).not.toHaveBeenCalled();

    await input.trigger("compositionend");
    await input.trigger("keydown", { key: "Enter", isComposing: false });
    await flushPromises();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond.mock.calls[0]?.[1]).toBe("main");
    expect((input.element as HTMLInputElement).value).toBe("");
  });

  it("locks only the submitting permission entry and prevents duplicate approval", async () => {
    const pending = deferred<void>();
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>((entry) => entry.interaction.id === "p1" ? pending.promise : Promise.resolve());
    const wrapper = mountInbox({
      entries: [
        entry("Gadzan-LEGION", "t1", { id: "p1", kind: "permission", prompt: "Allow npm install" }),
        entry("Office-Runner", "t2", { id: "p2", kind: "permission", prompt: "Allow git push" }),
      ],
      respond,
    });
    await flushPromises();
    const cards = wrapper.findAll('[data-test="needs-you-entry"]');
    const firstApprove = cards[0]!.get('[data-test="needs-you-approve"]');
    await firstApprove.trigger("click");
    await firstApprove.trigger("click");
    expect(respond).toHaveBeenCalledTimes(1);
    expect(firstApprove.attributes("disabled")).toBeDefined();
    expect(firstApprove.text()).toContain("Sending");
    expect(cards[1]!.get('[data-test="needs-you-approve"]').attributes("disabled")).toBeUndefined();

    pending.resolve();
    await flushPromises();
    expect(firstApprove.attributes("disabled")).toBeUndefined();
    expect(respond.mock.calls[0]?.[1]).toBe("allow_once");

    await cards[1]!.get('[data-test="needs-you-reject"]').trigger("click");
    await flushPromises();
    expect(respond.mock.calls[1]?.[1]).toBe("reject_once");
  });

  it("keeps the answer draft and shows an inline error when sending fails, then clears it on retry", async () => {
    let attempts = 0;
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("machine offline");
    });
    const wrapper = mountInbox({
      entries: [entry("Gadzan-LEGION", "t1", { id: "q1", kind: "question", prompt: "Which branch?" })],
      respond,
    });
    await flushPromises();
    const input = wrapper.get('[data-test="needs-you-answer-q1"]');
    await input.setValue("keep me");
    await wrapper.get('[data-test="needs-you-submit"]').trigger("click");
    await flushPromises();

    const error = wrapper.get('[data-test="needs-you-entry-error-q1"]');
    expect(error.text()).toContain("Your draft is safe");
    expect(error.text()).toContain("machine offline");
    expect((input.element as HTMLInputElement).value).toBe("keep me");

    await wrapper.get('[data-test="needs-you-submit"]').trigger("click");
    await flushPromises();
    expect(respond).toHaveBeenCalledTimes(2);
    expect(wrapper.find('[data-test="needs-you-entry-error-q1"]').exists()).toBe(false);
    expect((input.element as HTMLInputElement).value).toBe("");
  });

  it("keeps a permission card actionable with an inline error when approval fails", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {
      throw new Error("permission service unavailable");
    });
    const wrapper = mountInbox({
      entries: [entry("Gadzan-LEGION", "t1", { id: "p1", kind: "permission", prompt: "Allow npm install" })],
      respond,
    });
    await flushPromises();
    const approve = wrapper.get('[data-test="needs-you-approve"]');
    await approve.trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="needs-you-entry-error-p1"]').text()).toContain("permission service unavailable");
    expect(approve.attributes("disabled")).toBeUndefined();
  });

  it("navigates with arrows from null through a wrap, syncing activedescendant and data-active", async () => {
    const wrapper = mountInbox({
      entries: [
        entry("LEGION", "t1", { id: "p1", kind: "permission", prompt: "Allow npm install" }),
        entry("LEGION", "t2", { id: "q1", kind: "question", prompt: "Which branch?" }),
        entry("LEGION", "t3", { id: "p2", kind: "permission", prompt: "Allow git push" }),
      ],
    });
    await flushPromises();
    const search = wrapper.get('[data-test="needs-you-search"]').element as HTMLInputElement;
    const drawer = wrapper.get('[data-test="needs-you-inbox"]').element as HTMLElement;
    const activeId = () => wrapper.find('[data-active="true"]').attributes("id");

    expect(wrapper.find('[data-active="true"]').exists()).toBe(false);
    expect(search.getAttribute("aria-activedescendant")).toBeNull();

    await wrapper.get('[data-test="needs-you-search"]').trigger("keydown", { key: "ArrowDown" });
    expect(activeId()).toBe("needs-you-entry-i1-p1");
    expect(search.getAttribute("aria-activedescendant")).toBe("needs-you-entry-i1-p1");
    expect(document.activeElement).toBe(search);

    await wrapper.get('[data-test="needs-you-search"]').trigger("keydown", { key: "ArrowDown" });
    expect(activeId()).toBe("needs-you-entry-i1-q1");
    await wrapper.get('[data-test="needs-you-search"]').trigger("keydown", { key: "ArrowUp" });
    expect(activeId()).toBe("needs-you-entry-i1-p1");
    await wrapper.get('[data-test="needs-you-search"]').trigger("keydown", { key: "ArrowUp" });
    expect(activeId()).toBe("needs-you-entry-i1-p2");
    await wrapper.get('[data-test="needs-you-search"]').trigger("keydown", { key: "ArrowDown" });
    expect(activeId()).toBe("needs-you-entry-i1-p1");
    expect(drawer).toBeTruthy();
  });

  it("Enter in the search box focuses a question answer and opens a permission without responding", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({
      entries: [
        entry("LEGION", "t1", { id: "p1", kind: "permission", prompt: "Allow npm install" }),
        entry("LEGION", "t2", { id: "q1", kind: "question", prompt: "Which branch?" }),
      ],
      respond,
    });
    await flushPromises();
    const searchVm = wrapper.get('[data-test="needs-you-search"]');

    await searchVm.trigger("keydown", { key: "ArrowDown" });
    await searchVm.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("open-scope")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "t1" }]);
    expect(respond).not.toHaveBeenCalled();

    await searchVm.trigger("keydown", { key: "ArrowDown" });
    await searchVm.trigger("keydown", { key: "Enter" });
    await flushPromises();
    const answerInput = wrapper.get('[data-test="needs-you-answer-q1"]').element as HTMLInputElement;
    expect(document.activeElement).toBe(answerInput);
    expect(respond).not.toHaveBeenCalled();
  });

  it("moves focus off a stale card button on ArrowDown, then Enter acts on the new card", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({
      entries: [
        entry("LEGION", "t1", { id: "p1", kind: "permission", prompt: "Allow npm install" }),
        entry("LEGION", "t2", { id: "q1", kind: "question", prompt: "Which branch?" }),
      ],
      respond,
    });
    await flushPromises();
    const approve = wrapper.get('[data-test="needs-you-approve"]').element as HTMLElement;
    approve.focus();
    expect(document.activeElement).toBe(approve);
    await flushPromises();
    // Focus entering the card already synced the highlight to p1.
    expect(wrapper.find('[data-active="true"]').attributes("id")).toBe("needs-you-entry-i1-p1");

    await wrapper.get('[data-test="needs-you-inbox"]').trigger("keydown", { key: "ArrowDown" });
    const active = wrapper.get('[data-active="true"]').element as HTMLElement;
    expect(active.id).toBe("needs-you-entry-i1-q1");
    expect(document.activeElement).toBe(active);
    expect(document.activeElement).not.toBe(approve);

    await wrapper.get('[data-test="needs-you-inbox"]').trigger("keydown", { key: "Enter" });
    // Focus is on the question card itself: Enter moves into its answer
    // field — the stale approve button never fires.
    await flushPromises();
    expect(wrapper.emitted("open-scope")).toBeUndefined();
    expect(document.activeElement).toBe(wrapper.get('[data-test="needs-you-answer-q1"]').element);
    expect(respond).not.toHaveBeenCalled();
  });

  it("clamps the highlight when the active entry leaves, and clears it when the list empties", async () => {
    const all = [
      entry("LEGION", "t1", { id: "p1", kind: "permission", prompt: "One" }),
      entry("LEGION", "t2", { id: "p2", kind: "permission", prompt: "Two" }),
      entry("LEGION", "t3", { id: "p3", kind: "permission", prompt: "Three" }),
    ];
    const wrapper = mountInbox({ entries: all });
    await flushPromises();
    const searchVm = wrapper.get('[data-test="needs-you-search"]');
    await searchVm.trigger("keydown", { key: "ArrowDown" });
    await searchVm.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.find('[data-active="true"]').attributes("id")).toBe("needs-you-entry-i1-p2");

    // Active (index 1) removed: clamp keeps position 1, now the third item.
    await wrapper.setProps({ entries: [all[0]!, all[2]!] });
    await flushPromises();
    expect(wrapper.find('[data-active="true"]').attributes("id")).toBe("needs-you-entry-i1-p3");

    // Active was the last item and the list shrinks past it: last item wins.
    await wrapper.setProps({ entries: [all[0]!] });
    await flushPromises();
    expect(wrapper.find('[data-active="true"]').attributes("id")).toBe("needs-you-entry-i1-p1");

    // Filtering the visible list to empty clears the highlight (and the
    // search box's activedescendant) while the controls stay mounted.
    await wrapper.get('[data-test="needs-you-search"]').setValue("no-match-zz");
    await flushPromises();
    expect(wrapper.find('[data-active="true"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="needs-you-search"]').element as HTMLInputElement).getAttribute("aria-activedescendant")).toBeNull();

    await wrapper.setProps({ entries: [] });
    await flushPromises();
    expect(wrapper.find('[data-active="true"]').exists()).toBe(false);
  });

  it("does not hijack arrows or Enter inside an answer input or during IME composition", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({
      entries: [
        entry("LEGION", "t1", { id: "q1", kind: "question", prompt: "Which branch?" }),
        entry("LEGION", "t2", { id: "p1", kind: "permission", prompt: "Allow npm install" }),
      ],
      respond,
    });
    await flushPromises();
    const answerInput = wrapper.get('[data-test="needs-you-answer-q1"]');
    (answerInput.element as HTMLElement).focus();
    await flushPromises();
    // Entering the field syncs the highlight to this card; the arrow
    // guard below keys off the field itself and must never move it.
    const highlighted = wrapper.find('[data-active="true"]').attributes("id");
    expect(highlighted).toBe("needs-you-entry-i1-q1");

    await answerInput.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.find('[data-active="true"]').attributes("id")).toBe(highlighted);
    expect(document.activeElement).toBe(answerInput.element);

    await answerInput.trigger("keydown", { key: "ArrowDown", isComposing: true });
    expect(wrapper.find('[data-active="true"]').attributes("id")).toBe(highlighted);

    await answerInput.trigger("keydown", { key: "Enter" });
    expect(respond).not.toHaveBeenCalled();
    expect(wrapper.emitted("open-scope")).toBeUndefined();
  });

  it("clears the search on first Escape from the box and closes on the second", async () => {
    const removeLayer = pushModal({ id: "needs-you", close: () => {} });
    try {
      const wrapper = mountInbox({ entries: [entry("LEGION", "t1", { id: "p1", kind: "permission" })] });
      await flushPromises();
      const search = wrapper.get('[data-test="needs-you-search"]');
      await search.setValue("npm");
      expect((search.element as HTMLInputElement).value).toBe("npm");
      // setValue re-renders the input node; refocus the live node.
      const liveSearch = wrapper.get('[data-test="needs-you-search"]').element as HTMLElement;
      liveSearch.focus();
      expect(document.activeElement).toBe(liveSearch);

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await flushPromises();
      expect(wrapper.emitted("close")).toBeUndefined();
      expect((wrapper.get('[data-test="needs-you-search"]').element as HTMLInputElement).value).toBe("");
      expect(document.activeElement).toBe(wrapper.get('[data-test="needs-you-search"]').element);

      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      expect(wrapper.emitted("close")).toHaveLength(1);
    } finally {
      removeLayer();
    }
  });

  it("refocuses the search box after clicking its clear button", async () => {
    const wrapper = mountInbox({ entries: [entry("LEGION", "t1", { id: "p1", kind: "permission" })] });
    await flushPromises();
    const search = wrapper.get('[data-test="needs-you-search"]');
    await search.setValue("npm");
    await wrapper.get('[data-test="needs-you-search-clear"]').trigger("click");
    await flushPromises();
    expect((search.element as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(search.element);
  });

  it("renders Chinese copy and relative times", async () => {
    const wrapper = mountInbox({
      locale: "zh-CN",
      entries: [entry("LEGION", "t1", { id: "q1", kind: "question", prompt: "用哪个分支？" })],
    });
    await flushPromises();
    expect(wrapper.get('[data-test="needs-you-inbox"]').attributes("aria-label")).toBe("待你处理");
    expect(wrapper.get('[data-test="needs-you-filter-question"]').text()).toContain("提问回答");
    expect(wrapper.text()).toContain("用哪个分支？");
  });
});
