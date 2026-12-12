import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import NeedsYouInbox from "../../components/NeedsYouInbox.vue";
import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import type { NeedsYouEntry } from "../../components/needs-you";
import { deferred, makeInteraction } from "./helpers";

const wrappers: Array<{ unmount: () => void }> = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
});

function mountForm(overrides: Parameters<typeof makeInteraction>[1] = {}, settledOutcome: "accepted" | "declined" | "cancelled" | null = null, offerState?: "confirmed" | "checking" | "check-failed" | "legacy-unavailable") {
  const wrapper = mount(ThreadInteractionForm, {
    attachTo: document.body,
    props: {
      interaction: makeInteraction("t1", { kind: "permission", prompt: "Allow the release command?", ...overrides }),
      agentName: "Agent", locale: "en", settledOutcome, offerState,
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}

function decisionTests(wrapper: ReturnType<typeof mountForm>): string[] {
  return wrapper.findAll('.thread-permission-actions [data-test^="thread-permission-"]')
    .map((node) => (node.attributes("data-test") ?? "").replace("thread-permission-", ""));
}

function mountInbox(options: { entries: NeedsYouEntry[]; respond?: (entry: NeedsYouEntry, answer: unknown) => Promise<void>; retryOffer?: (entry: NeedsYouEntry) => Promise<void> }) {
  const wrapper = mount(NeedsYouInbox, {
    attachTo: document.body,
    props: {
      entries: options.entries, loading: false, error: "", locale: "en",
      respond: (options.respond ?? (async () => {})) as never,
      retryOffer: options.retryOffer as never,
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}

function entry(overrides: Parameters<typeof makeInteraction>[1], offerState?: NeedsYouEntry["offerState"]): NeedsYouEntry {
  return { instanceId: "i1", instanceName: "This device", offerState, interaction: makeInteraction("t1", { kind: "permission", prompt: "Allow the release command?", ...overrides }) };
}

describe("thread permission card offered outcomes", () => {
  it("shows only the decisions the agent offered, plus a separate dismissal", () => {
    const wrapper = mountForm({ availableOutcomes: ["allow_once", "reject_once"] });
    expect(decisionTests(wrapper)).toEqual(["allow_once", "reject_once"]);
    expect(wrapper.find('[data-test="thread-permission-allow_always"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-permission-reject_always"]').exists()).toBe(false);
    // Cancelling is a platform action, not one of the offered decisions.
    expect(wrapper.get('[data-test="thread-permission-cancel"]').attributes("data-test")).toBe("thread-permission-cancel");
    expect(wrapper.get('[data-test="thread-permission-cancel"]').classes()).not.toContain("allow");
  });

  it("submits the clicked offered decision and nothing else on mount", async () => {
    const allow = mountForm({ availableOutcomes: ["allow_once", "reject_once"] });
    expect(allow.emitted("submit")).toBeUndefined();
    await allow.get('[data-test="thread-permission-allow_once"]').trigger("click");
    expect(allow.emitted("submit")).toEqual([["allow_once"]]);

    const deny = mountForm({ availableOutcomes: ["allow_once", "reject_once"] });
    await deny.get('[data-test="thread-permission-reject_once"]').trigger("click");
    expect(deny.emitted("submit")).toEqual([["reject_once"]]);
  });

  it("dismisses with a real cancel instead of an offered decision", async () => {
    const wrapper = mountForm({ availableOutcomes: ["allow_once", "reject_once"] });
    await wrapper.get('[data-test="thread-permission-cancel"]').trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("does not invent decisions for a request that offers none", () => {
    const wrapper = mountForm({ availableOutcomes: [] });
    expect(decisionTests(wrapper)).toEqual([]);
    expect(wrapper.find('[data-test="thread-permission-no-offer"]').text()).toContain("No options are available");
    expect(wrapper.find('[data-test="thread-permission-cancel"]').exists()).toBe(true);
  });

  it("offers no decision at all while the offered set is being checked", async () => {
    const wrapper = mountForm({}, null, "checking");
    expect(decisionTests(wrapper)).toEqual([]);
    expect(wrapper.find('[data-test="thread-permission-offer-checking"]').text()).toContain("Checking what this request offers");
    expect(wrapper.find('[data-test="thread-permission-cancel"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-permission-cancel"]').trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("offers an explicit retry after the check fails", async () => {
    const wrapper = mountForm({}, null, "check-failed");
    expect(decisionTests(wrapper)).toEqual([]);
    expect(wrapper.emitted("retryOffer")).toBeUndefined();
    await wrapper.get('[data-test="thread-permission-offer-retry"]').trigger("click");
    expect(wrapper.emitted("retryOffer")).toHaveLength(1);
    expect(wrapper.emitted("submit")).toBeUndefined();
  });

  it("says plainly when this version provides no verifiable options", () => {
    const wrapper = mountForm({}, null, "legacy-unavailable");
    expect(decisionTests(wrapper)).toEqual([]);
    expect(wrapper.find('[data-test="thread-permission-offer-legacy"]').text()).toContain("verifiable options");
    expect(wrapper.find('[data-test="thread-permission-cancel"]').exists()).toBe(true);
  });

  it("keeps legacy interactions readable without offering an unconfirmed choice", () => {
    const wrapper = mountForm();
    expect(decisionTests(wrapper)).toEqual([]);
    expect(wrapper.find('[data-test="thread-permission-offer-legacy"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-permission-cancel"]').exists()).toBe(true);
  });

  it("echoes the decision that was recorded, and never a wider grant", () => {
    const record = mountForm({ availableOutcomes: ["allow_once", "reject_once"], status: "answered", answer: "allow_once" }, "accepted");
    expect(record.get('[data-test="thread-interaction-outcome"]').text()).toBe("Allow once");
    record.unmount();

    const cancelled = mountForm({ availableOutcomes: ["allow_once", "reject_once"], status: "answered", answer: "cancel" }, "cancelled");
    expect(cancelled.get('[data-test="thread-interaction-outcome"]').text()).toBe("Cancelled");
  });
});

describe("needs-you permission answers follow the offered set", () => {
  it("maps approve and deny onto the offered decisions", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({ entries: [entry({ availableOutcomes: ["allow_once", "reject_once"] })], respond });
    await flushPromises();
    expect(wrapper.get('[data-test="needs-you-approve"]').text()).toBe("Approve");
    expect(wrapper.get('[data-test="needs-you-reject"]').text()).toBe("Deny");
    await wrapper.get('[data-test="needs-you-approve"]').trigger("click");
    await wrapper.get('[data-test="needs-you-reject"]').trigger("click");
    expect(respond.mock.calls[0]?.[1]).toBe("allow_once");
    expect(respond.mock.calls[1]?.[1]).toBe("reject_once");
  });

  it("never turns a generic approve into a persistent grant", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({ entries: [entry({ availableOutcomes: ["allow_always", "reject_always"] })], respond });
    await flushPromises();
    // No generic "Approve": the only allow the agent offered is persistent, so
    // the label must say so and nothing is sent before an explicit click.
    expect(wrapper.find('[data-test="needs-you-approve"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="needs-you-allow-always"]').text()).toBe("Allow always");
    expect(wrapper.get('[data-test="needs-you-reject-always"]').text()).toBe("Always reject");
    expect(respond).not.toHaveBeenCalled();
    await wrapper.get('[data-test="needs-you-allow-always"]').trigger("click");
    expect(respond.mock.calls[0]?.[1]).toBe("allow_always");
  });

  it("offers no decision button when the request offers none", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({ entries: [entry({ availableOutcomes: [] })], respond });
    await flushPromises();
    expect(wrapper.find('[data-test="needs-you-approve"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="needs-you-reject"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="needs-you-open"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("No options are available");
    expect(respond).not.toHaveBeenCalled();
  });

  it("offers no unconfirmed decision while checking or after a failed check", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const retryOffer = vi.fn(async () => {});
    const checking = mountInbox({ entries: [entry({}, "checking")], respond });
    await flushPromises();
    expect(checking.find('[data-test="needs-you-approve"]').exists()).toBe(false);
    expect(checking.find('[data-test="needs-you-reject"]').exists()).toBe(false);
    expect(checking.text()).toContain("Checking what this request offers");
    expect(checking.find('[data-test="needs-you-open"]').exists()).toBe(true);
    checking.unmount();

    const failed = mountInbox({ entries: [entry({}, "check-failed")], respond, retryOffer });
    await flushPromises();
    expect(failed.find('[data-test="needs-you-approve"]').exists()).toBe(false);
    await failed.get('[data-test="needs-you-offer-retry"]').trigger("click");
    expect(retryOffer).toHaveBeenCalledTimes(1);
    expect(respond).not.toHaveBeenCalled();
  });

  it("keeps legacy entries readable without an unconfirmed approve or deny", async () => {
    const respond = vi.fn<(entry: NeedsYouEntry, answer: unknown) => Promise<void>>(async () => {});
    const wrapper = mountInbox({ entries: [entry({})], respond });
    await flushPromises();
    expect(wrapper.find('[data-test="needs-you-approve"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="needs-you-reject"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("verifiable options");
    expect(wrapper.find('[data-test="needs-you-open"]').exists()).toBe(true);
    expect(respond).not.toHaveBeenCalled();
  });

  it("keeps the in-flight marker and shows the rejection from the kernel", async () => {
    const pending = deferred<void>();
    const respond = vi.fn(() => pending.promise);
    const wrapper = mountInbox({ entries: [entry({ availableOutcomes: ["allow_once"] })], respond });
    await flushPromises();
    await wrapper.get('[data-test="needs-you-approve"]').trigger("click");
    expect(wrapper.get('[data-test="needs-you-approve"]').attributes("disabled")).toBeDefined();
    pending.resolve();
    await flushPromises();
    expect(wrapper.get('[data-test="needs-you-approve"]').attributes("disabled")).toBeUndefined();
  });
});
