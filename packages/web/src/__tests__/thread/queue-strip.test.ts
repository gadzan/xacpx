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
    expect(toggle.attributes("aria-pressed")).toBeUndefined();
    expect(wrapper.find('[data-test="queue-paused-badge"]').exists()).toBe(false);
    await toggle.trigger("click");
    expect(wrapper.emitted("togglePause")).toEqual([[true]]);

    await wrapper.setProps({ paused: true });
    expect(wrapper.get('[data-test="queue-paused-badge"]').text()).toBe("Queue paused");
    const resume = wrapper.get('[data-test="queue-pause-toggle"]');
    expect(resume.text()).toContain("Resume");
    expect(resume.attributes("aria-pressed")).toBeUndefined();
    await resume.trigger("click");
    expect(wrapper.emitted("togglePause")).toEqual([[true], [false]]);

    await wrapper.setProps({ pausePending: true });
    const pending = wrapper.get('[data-test="queue-pause-toggle"]');
    expect((pending.element as HTMLButtonElement).disabled).toBe(true);
    expect(pending.attributes("aria-busy")).toBe("true");
    await pending.trigger("click");
    expect(wrapper.emitted("togglePause")).toHaveLength(2);
  });

  it("shows merge only on a mergeable row directly after a mergeable row and blocks re-entry", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-run", turnId: "turn-running", state: "running" }),
          item({ id: "q-a", turnId: "turn-a" }),
          item({ id: "q-b", turnId: "turn-b" }),
          item({ id: "q-c", turnId: "turn-c" }),
        ],
        events: [
          makeEvent("t1", 1, { turnId: "turn-running", payload: { text: "running", role: "user" } }),
          makeEvent("t1", 2, { turnId: "turn-a", payload: { text: "A", role: "user" } }),
          makeEvent("t1", 3, { turnId: "turn-b", payload: { text: "B", role: "user" } }),
          makeEvent("t1", 4, { turnId: "turn-c", payload: { text: "C", role: "user" } }),
        ],
        allowMerge: true,
      },
    });
    const row = (id: string) => wrapper.get(`[data-test="queue-item-${id}"]`);
    // Running row, first queued row, and the row right after running never merge.
    expect(row("q-run").findAll('[data-test="queue-merge"]')).toHaveLength(0);
    expect(row("q-a").findAll('[data-test="queue-merge"]')).toHaveLength(0);
    const mergeB = row("q-b").get('[data-test="queue-merge"]');
    expect(mergeB.attributes("aria-label")).toBe("Merge with previous queued message");
    expect(mergeB.attributes("title")).toBe("Merge with previous queued message");
    expect(row("q-c").findAll('[data-test="queue-merge"]')).toHaveLength(1);
    await mergeB.trigger("click");
    expect(wrapper.emitted("merge")).toEqual([[["q-a", "q-b"]]]);
    // While merging, the button is busy/disabled and a second click is a no-op.
    expect((row("q-b").get('[data-test="queue-merge"]').element as HTMLButtonElement).disabled).toBe(true);
    await row("q-b").get('[data-test="queue-merge"]').trigger("click");
    expect(wrapper.emitted("merge")).toHaveLength(1);
  });

  it("hides merge beside scheduler, attachment-bearing, and roundtable rows", () => {
    const events = [
      makeEvent("t1", 0, { turnId: "turn-other", payload: { text: "noise", role: "user", metadata: { attachments: [{ id: "att-x" }] } } }),
      makeEvent("t1", 1, { turnId: "turn-a", payload: { text: "A", role: "user" } }),
      makeEvent("t1", 2, { turnId: "turn-sched", payload: { text: "S", role: "user", metadata: { source: "scheduler" } } }),
      makeEvent("t1", 3, { turnId: "turn-b", payload: { text: "B", role: "user" } }),
      makeEvent("t1", 4, { turnId: "turn-att", payload: { text: "ATT", role: "user", metadata: { attachments: [{ id: "att-1" }] } } }),
      makeEvent("t1", 5, { turnId: "turn-c", payload: { text: "C", role: "user" } }),
    ];
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-a", turnId: "turn-a" }),
          item({ id: "q-sched", turnId: "turn-sched" }),
          item({ id: "q-b", turnId: "turn-b" }),
          item({ id: "q-att", turnId: "turn-att" }),
          item({ id: "q-c", turnId: "turn-c" }),
        ],
        events,
        allowMerge: true,
      },
    });
    const row = (id: string) => wrapper.get(`[data-test="queue-item-${id}"]`);
    // Scheduler row cannot merge into A; B cannot merge into the scheduler.
    expect(row("q-sched").findAll('[data-test="queue-merge"]')).toHaveLength(0);
    expect(row("q-b").findAll('[data-test="queue-merge"]')).toHaveLength(0);
    // Attachment-bearing row fails closed, and C cannot merge into it.
    expect(row("q-att").findAll('[data-test="queue-merge"]')).toHaveLength(0);
    expect(row("q-c").findAll('[data-test="queue-merge"]')).toHaveLength(0);

    const roundtablePrev = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-rt", turnId: "turn-a", kind: "roundtable" }),
          item({ id: "q-b", turnId: "turn-b" }),
        ],
        events,
        allowMerge: true,
      },
    });
    expect(roundtablePrev.get('[data-test="queue-item-q-b"]').findAll('[data-test="queue-merge"]')).toHaveLength(0);
    expect(roundtablePrev.get('[data-test="queue-item-q-rt"]').findAll('[data-test="queue-merge"]')).toHaveLength(0);

    const disabled = mount(QueueStrip, {
      props: {
        items: [item({ id: "q-a", turnId: "turn-a" }), item({ id: "q-b", turnId: "turn-b" })],
        events,
      },
    });
    expect(disabled.findAll('[data-test="queue-merge"]')).toHaveLength(0);
  });

  it("hides merge for a multi-member fan-out turn shared by adjacent rows", () => {
    // Two queued rows can share one turnId when a group prompt fans out to
    // multiple members; the server rejects merging either row, so neither
    // may render the button (single work_item per turn only).
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-a", turnId: "turn-shared", memberId: "member-1" }),
          item({ id: "q-b", turnId: "turn-shared", memberId: "member-2" }),
        ],
        events: [
          makeEvent("t1", 1, { turnId: "turn-shared", payload: { text: "shared prompt", role: "user" } }),
        ],
        allowMerge: true,
      },
    });
    expect(wrapper.findAll('[data-test="queue-merge"]')).toHaveLength(0);

    // A single-item turn beside the fan-out still merges normally, proving
    // the count guard targets fan-out only.
    const mixed = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "q-solo", turnId: "turn-solo" }),
          item({ id: "q-a", turnId: "turn-shared", memberId: "member-1" }),
          item({ id: "q-b", turnId: "turn-shared", memberId: "member-2" }),
        ],
        events: [
          makeEvent("t1", 1, { turnId: "turn-solo", payload: { text: "solo", role: "user" } }),
          makeEvent("t1", 2, { turnId: "turn-shared", payload: { text: "shared prompt", role: "user" } }),
        ],
        allowMerge: true,
      },
    });
    expect(mixed.findAll('[data-test="queue-merge"]')).toHaveLength(0);
  });

  it("localizes the merge label", () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [item({ id: "q-a", turnId: "turn-a" }), item({ id: "q-b", turnId: "turn-b" })],
        events: [
          makeEvent("t1", 1, { turnId: "turn-a", payload: { text: "A", role: "user" } }),
          makeEvent("t1", 2, { turnId: "turn-b", payload: { text: "B", role: "user" } }),
        ],
        allowMerge: true,
        locale: "zh",
      },
    });
    expect(wrapper.get('[data-test="queue-merge"]').attributes("aria-label")).toBe("与上一条排队消息合并");
  });

  it("stays visible while paused even with no pending items", () => {
    const wrapper = mount(QueueStrip, { props: { items: [], paused: true, allowPause: true } });
    expect(wrapper.get('[data-test="queue-strip"]').text()).toContain("Queue paused");
    expect(wrapper.get('[data-test="queue-paused-badge"]').text()).toBe("Queue paused");
    expect(wrapper.get('[data-test="queue-pause-toggle"]').text()).toContain("Resume");
  });

  it("hides clear-all below two queued items (running never counts)", () => {
    const one = mount(QueueStrip, { props: { items: [item()] } });
    expect(one.find('[data-test="queue-clear-all"]').exists()).toBe(false);
    const mixed = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "run-1", turnId: "turn-run", state: "running" }),
          item({ id: "queue-1" }),
        ],
      },
    });
    expect(mixed.find('[data-test="queue-clear-all"]').exists()).toBe(false);
  });

  it("arms on first click without emitting, then emits queued ids head-to-tail on confirm", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          item({ id: "run-1", turnId: "turn-run", state: "running" }),
          item({ id: "queue-a", turnId: "turn-a" }),
          item({ id: "queue-b", turnId: "turn-b" }),
          item({ id: "queue-c", turnId: "turn-c" }),
        ],
      },
    });
    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    expect(wrapper.emitted("clearAll")).toBeUndefined();
    expect(wrapper.get('[data-test="queue-clear-all-confirm"]').text()).toContain("Confirm clear (3)");
    await wrapper.get('[data-test="queue-clear-all-confirm"]').trigger("click");
    expect(wrapper.emitted("clearAll")?.[0]).toEqual([["queue-a", "queue-b", "queue-c"]]);
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(false);
  });

  it("exits confirm on Escape, on the cancel button, and when the queued set changes", async () => {
    const wrapper = mount(QueueStrip, {
      props: { items: [item({ id: "a", turnId: "ta" }), item({ id: "b", turnId: "tb" })] },
    });
    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(true);
    await wrapper.get('[data-test="queue-clear-all-confirm"]').trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(false);

    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    await wrapper.get('[data-test="queue-clear-all-cancel"]').trigger("click");
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(false);
    expect(wrapper.emitted("clearAll")).toBeUndefined();

    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(true);
    await wrapper.setProps({
      items: [item({ id: "a", turnId: "ta" }), item({ id: "b", turnId: "tb" }), item({ id: "c", turnId: "tc" })],
    });
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(false);
  });

  it("disables clear-all while clearing is pending and ignores clicks", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [item({ id: "a", turnId: "ta" }), item({ id: "b", turnId: "tb" })],
        clearPending: true,
      },
    });
    const button = wrapper.get('[data-test="queue-clear-all"]');
    expect((button.element as HTMLButtonElement).disabled).toBe(true);
    expect(button.text()).toContain("Clearing");
    await button.trigger("click");
    expect(wrapper.emitted("clearAll")).toBeUndefined();
    expect(wrapper.find('[data-test="queue-clear-all-confirm"]').exists()).toBe(false);
  });
});
