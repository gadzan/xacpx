import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import type { WorkItem } from "@ganglion/xacpx-relay-protocol";
import QueueStrip from "../../components/QueueStrip.vue";
import { makeEvent } from "./helpers";

function item(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: "queue-1",
    threadId: "t1",
    turnId: "turn-queued",
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
    ...overrides,
  };
}

describe("QueueStrip", () => {
  it("shows the queued prompt, its state and cancels that exact item", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [item(), item({ id: "queue-2", turnId: "turn-running", state: "running", memberId: "member-1" })],
        events: [
          makeEvent("t1", 1, { turnId: "turn-queued", payload: { text: "Run the tests", role: "user" } }),
          makeEvent("t1", 2, { turnId: "turn-running", payload: { text: "Review the diff", role: "user" } }),
        ],
      },
    });

    expect(wrapper.get('[data-test="queue-strip"]').text()).toContain("1 queued message");
    expect(wrapper.get('[data-test="queue-item-queue-1"]').text()).toContain("Run the tests");
    expect(wrapper.get('[data-test="queue-item-queue-1"]').text()).toContain("Queued");
    expect(wrapper.get('[data-test="queue-item-queue-2"]').text()).toContain("Running");
    expect(wrapper.get('[data-test="queue-item-queue-2"]').text()).toContain("Review the diff");
    expect(wrapper.findAll('[data-test="queue-cancel"]')).toHaveLength(1);

    await wrapper.findAll('[data-test="queue-cancel"]')[0]!.trigger("click");
    expect(wrapper.emitted("cancel")).toEqual([["queue-1"]]);
  });

  it("renders nothing for an empty queue", () => {
    const wrapper = mount(QueueStrip, { props: { items: [] } });
    expect(wrapper.find('[data-test="queue-strip"]').exists()).toBe(false);
  });

  it("renders nothing when the only work item is already running", () => {
    const wrapper = mount(QueueStrip, {
      props: { items: [item({ state: "running", memberId: "member-1" })] },
    });
    expect(wrapper.find('[data-test="queue-strip"]').exists()).toBe(false);
  });

  it("shows a readable member name and omits the raw internal member id", () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [item(), item({ id: "queue-2", turnId: "turn-running", state: "running", memberId: "mb_ffdebfe" })],
        members: [{ id: "mb_ffdebfe", name: "Reviewer" }, { id: "mb_unused" }],
      },
    });

    const running = wrapper.get('[data-test="queue-item-queue-2"]');
    expect(running.text()).toContain("Reviewer");
    expect(running.text()).not.toContain("mb_ffdebfe");
  });

  it("hides move buttons for a single queued item", () => {
    const wrapper = mount(QueueStrip, { props: { items: [item()], allowMove: true } });
    expect(wrapper.findAll('[data-test="queue-move-up"]')).toHaveLength(0);
    expect(wrapper.findAll('[data-test="queue-move-down"]')).toHaveLength(0);
  });

  it("shows move buttons for 2+ queued items with end items disabled", () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-run", turnId: "turn-running", state: "running" }),
          item({ id: "q-a", turnId: "turn-a" }),
          item({ id: "q-b", turnId: "turn-b" }),
          item({ id: "q-c", turnId: "turn-c" }),
        ],
        allowMove: true,
      },
    });
    // Running row carries no move buttons.
    expect(wrapper.get('[data-test="queue-item-q-run"]').findAll('[data-test^="queue-move"]')).toHaveLength(0);
    const row = (id: string) => wrapper.get(`[data-test="queue-item-${id}"]`);
    // First movable cannot go up, last movable cannot go down.
    expect((row("q-a").get('[data-test="queue-move-up"]').element as HTMLButtonElement).disabled).toBe(true);
    expect((row("q-a").get('[data-test="queue-move-down"]').element as HTMLButtonElement).disabled).toBe(false);
    expect((row("q-c").get('[data-test="queue-move-up"]').element as HTMLButtonElement).disabled).toBe(false);
    expect((row("q-c").get('[data-test="queue-move-down"]').element as HTMLButtonElement).disabled).toBe(true);
    expect(row("q-b").get('[data-test="queue-move-up"]').attributes("aria-label")).toBe("Move queued message up");
    expect(row("q-b").get('[data-test="queue-move-down"]').attributes("aria-label")).toBe("Move queued message down");
  });

  it("emits movable-relative target indexes and blocks re-entry while moving", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-run", turnId: "turn-running", state: "running" }),
          item({ id: "q-a", turnId: "turn-a" }),
          item({ id: "q-b", turnId: "turn-b" }),
          item({ id: "q-c", turnId: "turn-c" }),
        ],
        allowMove: true,
      },
    });
    const row = (id: string) => wrapper.get(`[data-test="queue-item-${id}"]`);
    // C is movable index 2 (running row does not count): up targets 1.
    await row("q-c").get('[data-test="queue-move-up"]').trigger("click");
    expect(wrapper.emitted("move")).toEqual([[{ queueItemId: "q-c", targetIndex: 1 }]]);
    // While the move is in flight every move button is disabled.
    expect((row("q-b").get('[data-test="queue-move-down"]').element as HTMLButtonElement).disabled).toBe(true);
    await row("q-b").get('[data-test="queue-move-down"]').trigger("click");
    expect(wrapper.emitted("move")).toHaveLength(1);
  });

  it("keeps roundtable rows out of move buttons and target indexes", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-a", turnId: "turn-a" }),
          item({ id: "q-rt", turnId: "turn-rt", kind: "roundtable" }),
          item({ id: "q-b", turnId: "turn-b" }),
        ],
        allowMove: true,
      },
    });
    const row = (id: string) => wrapper.get(`[data-test="queue-item-${id}"]`);
    // Roundtable row renders no move affordance...
    expect(row("q-rt").findAll('[data-test^="queue-move"]')).toHaveLength(0);
    // ...and does not consume a movable slot: B is movable index 1, not 2.
    await row("q-b").get('[data-test="queue-move-up"]').trigger("click");
    expect(wrapper.emitted("move")).toEqual([[{ queueItemId: "q-b", targetIndex: 0 }]]);
  });

  it("renders pause/resume toggle, paused badge, and blocks re-entry while pending", async () => {
    const wrapper = mount(QueueStrip, {
      props: { items: [item({ id: "q-a", turnId: "turn-a" })], allowPause: true },
    });
    const toggle = wrapper.get('[data-test="queue-pause-toggle"]');
    expect(toggle.text()).toContain("Pause queue");
    expect(toggle.attributes("aria-pressed")).toBe("false");
    expect(wrapper.find('[data-test="queue-paused-badge"]').exists()).toBe(false);
    await toggle.trigger("click");
    expect(wrapper.emitted("togglePause")).toEqual([[true]]);

    await wrapper.setProps({ paused: true });
    expect(wrapper.get('[data-test="queue-paused-badge"]').text()).toBe("Queue paused");
    const resume = wrapper.get('[data-test="queue-pause-toggle"]');
    expect(resume.text()).toContain("Resume");
    expect(resume.attributes("aria-pressed")).toBe("true");
    await resume.trigger("click");
    expect(wrapper.emitted("togglePause")).toEqual([[true], [false]]);

    await wrapper.setProps({ pausePending: true });
    const pending = wrapper.get('[data-test="queue-pause-toggle"]');
    expect((pending.element as HTMLButtonElement).disabled).toBe(true);
    expect(pending.attributes("aria-busy")).toBe("true");
    await pending.trigger("click");
    expect(wrapper.emitted("togglePause")).toHaveLength(2);
  });

  it("stays visible while paused even with no pending items", () => {
    const wrapper = mount(QueueStrip, { props: { items: [], paused: true, allowPause: true } });
    expect(wrapper.get('[data-test="queue-strip"]').text()).toContain("Queue paused");
    expect(wrapper.get('[data-test="queue-paused-badge"]').text()).toBe("Queue paused");
    expect(wrapper.get('[data-test="queue-pause-toggle"]').text()).toContain("Resume");
  });
});
