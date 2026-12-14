import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import PeerChipGroup from "../../components/PeerChipGroup.vue";
import RoundStrip from "../../components/RoundStrip.vue";
import { createThreadEngine, scopeKey } from "../../thread/store";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "g1" };
const group = makeThread({ id: "g1", kind: "group", title: "Crew" });
function strip(reply: () => unknown, events = [] as ReturnType<typeof makeEvent>[]) {
  const { client } = fakeClient({ "plugin.groups.roundState": reply });
  const store = createThreadEngine(client);
  store.ensurePane(scope).thread = group;
  return mount(RoundStrip, { props: { scope, store, thread: group, events, locale: "en" } });
}
afterEach(() => vi.useRealTimers());

describe("group live status", () => {
  it("ticks elapsed time from the round event and freezes it on completion", async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 9, 12, 0, 0);
    vi.setSystemTime(now);
    let status = "running";
    const start = makeEvent("g1", 1, { kind: "trace", turnId: "turn-1", createdAt: new Date(now - 12_000).toISOString(), payload: { action: "round.started", round: 1, rounds: 2 } });
    const wrapper = strip(() => ({ roundtable: true, rounds: 2, currentRound: 1, state: status, turnId: "turn-1", members: [] }), [start]);
    await flushPromises();
    expect(wrapper.get('[data-test="round-elapsed"]').text()).toBe("12s");
    await vi.advanceTimersByTimeAsync(68_000);
    expect(wrapper.get('[data-test="round-elapsed"]').text()).toBe("1m 20s");
    status = "completed";
    await wrapper.setProps({ events: [start, makeEvent("g1", 2, { kind: "trace", turnId: "turn-1", payload: { action: "round.completed", round: 1, rounds: 2 } })] });
    await flushPromises();
    const final = wrapper.get('[data-test="round-elapsed"]').text();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wrapper.get('[data-test="round-elapsed"]').text()).toBe(final);
    expect(wrapper.get('[data-test="round-state-completed"]').text()).toBe("Completed");
    wrapper.unmount();
  });

  it("clears a running timer on unmount", async () => {
    vi.useFakeTimers();
    const wrapper = strip(() => ({ roundtable: true, rounds: 2, currentRound: 1, state: "running", members: [] }));
    await flushPromises();
    expect(wrapper.find('[data-test="round-elapsed"]').exists()).toBe(true);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops ticking as soon as its active turn disappears, before the round RPC settles", async () => {
    vi.useFakeTimers();
    const { client } = fakeClient({ "plugin.groups.roundState": () => ({ roundtable: true, rounds: 2, currentRound: 1, state: "running", turnId: "turn-1", members: [] }) });
    const store = createThreadEngine(client);
    store.ensurePane(scope).thread = group;
    store.data.activeTurns[scopeKey(scope)] = { scope, turnId: "turn-1", state: "running", startedAt: new Date(Date.now() - 12_000).toISOString() };
    const wrapper = mount(RoundStrip, { props: { scope, store, thread: group, locale: "en" } });
    await flushPromises();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    delete store.data.activeTurns[scopeKey(scope)];
    await flushPromises();
    expect(vi.getTimerCount()).toBe(0);
    wrapper.unmount();
  });

  it("shows each member's running, completed, cancelled and failed state", async () => {
    const wrapper = strip(() => ({
      roundtable: true, rounds: 2, currentRound: 2, state: "running",
      members: [
        { name: "Ada", status: "running" }, { name: "Ben", status: "completed" },
        { name: "Cia", status: "cancelled" }, { name: "Dan", status: "failed" },
      ],
    }));
    await flushPromises();
    expect(wrapper.get('[data-test="round-progress"]').text()).toBe("2/2");
    expect(wrapper.findAll(".round-strip-member").map((node) => node.attributes("data-state"))).toEqual(["running", "completed", "cancelled", "failed"]);
    expect(wrapper.text()).toContain("Speaking");
    expect(wrapper.text()).toContain("Done");
    expect(wrapper.text()).toContain("Cancelled");
    expect(wrapper.text()).toContain("Failed");
    wrapper.unmount();
  });

  it("announces Lead and speaking status, dims offline/disabled, and preserves mention/inspect", async () => {
    vi.useFakeTimers();
    const members = [
      { id: "lead", name: "Lead", enabled: true },
      { id: "speaker", name: "A very long teammate name that should be shortened", enabled: true },
      { id: "remote", name: "Remote", enabled: true },
      { id: "disabled", name: "Disabled", enabled: false },
    ];
    const wrapper = mount(PeerChipGroup, { props: { members, leadId: "lead", runningIds: ["speaker"], onlineIds: ["lead", "speaker"], locale: "en" } });
    expect(wrapper.get('[data-test="peer-chip-group"]').attributes("aria-live")).toBe("polite");
    // Idle and reachable is the normal case: no dot and no "Online" in the label.
    expect(wrapper.get('[data-test="peer-chip-lead"]').attributes("aria-label")).toBe("Lead · Lead");
    expect(wrapper.find('[data-test="peer-chip-lead"] .peer-chip-dot').exists()).toBe(false);
    expect(wrapper.get('[data-test="peer-chip-speaker"]').attributes("aria-label")).toContain("Speaking");
    expect(wrapper.get('[data-test="peer-chip-speaker"] .peer-chip-dot').classes()).toContain("running");
    expect(wrapper.get('[data-test="peer-chip-remote"]').attributes("data-state")).toBe("offline");
    expect(wrapper.get('[data-test="peer-chip-remote"] .peer-chip-dot').classes()).toContain("offline");
    expect(wrapper.get('[data-test="peer-chip-disabled"]').attributes("data-state")).toBe("disabled");
    expect(wrapper.get('[data-test="peer-chip-disabled"] .peer-chip-dot').classes()).toContain("disabled");
    expect(wrapper.get('[data-test="peer-chip-speaker"] .peer-chip-name').classes()).toContain("peer-chip-name");
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("click");
    expect(wrapper.emitted("mention")?.[0]?.[0]).toMatchObject({ id: "speaker" });
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("contextmenu");
    expect(wrapper.emitted("inspect")?.[0]?.[0]).toMatchObject({ id: "speaker" });
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("pointerdown");
    await vi.advanceTimersByTimeAsync(450);
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("pointerup");
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("click");
    expect(wrapper.emitted("inspect")).toHaveLength(2);
    expect(wrapper.emitted("mention")).toHaveLength(1);
    // Long-pressing speaker without a following click on speaker must not swallow the first click on another member.
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("pointerdown");
    await vi.advanceTimersByTimeAsync(450);
    await wrapper.get('[data-test="peer-chip-speaker"]').trigger("pointerup");
    await wrapper.get('[data-test="peer-chip-lead"]').trigger("click");
    expect(wrapper.emitted("mention")).toHaveLength(2);
    expect(wrapper.emitted("mention")?.[1]?.[0]).toMatchObject({ id: "lead" });
    await wrapper.get('[data-test="peer-chip-disabled"]').trigger("click");
    expect(wrapper.emitted("mention")).toHaveLength(2);
    wrapper.unmount();
  });

  it("shows only current-round member entries in multi-round roundtables and labels indeterminate distinctly", async () => {
    const scope = { instanceId: "i1", threadId: "g-multi" };
    const thread = makeThread({ id: "g-multi", kind: "group", title: "Crew", settings: { roundtable: { enabled: true, rounds: 2 } } });
    const fake = fakeClient({
      "plugin.groups.roundState": () => ({
        roundtable: true,
        rounds: 2,
        currentRound: 2,
        state: "running",
        turnId: "turn-2",
        members: [
          { memberId: "m1", name: "Ada", round: 1, status: "completed" },
          { memberId: "m2", name: "Ben", round: 1, status: "completed" },
          { memberId: "m1", name: "Ada", round: 2, status: "running" },
          { memberId: "m2", name: "Ben", round: 2, status: "indeterminate" },
        ],
      }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = mount(RoundStrip, { props: { scope, store, thread, locale: "en" } });
    await flushPromises();

    const chips = wrapper.findAll(".round-strip-member");
    expect(chips).toHaveLength(2);
    expect(chips.map((c) => c.attributes("data-state"))).toEqual(["running", "indeterminate"]);
    expect(chips[0]!.text()).toContain("Ada");
    expect(chips[0]!.text()).toContain("Speaking");
    expect(chips[1]!.text()).toContain("Ben");
    expect(chips[1]!.text()).toContain("Unknown");
    expect(chips[1]!.text()).not.toContain("Waiting");
    wrapper.unmount();
  });
});
