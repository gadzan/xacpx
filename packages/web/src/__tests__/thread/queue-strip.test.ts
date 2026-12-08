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
});
