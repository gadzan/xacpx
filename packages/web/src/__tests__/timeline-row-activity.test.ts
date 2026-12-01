import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { i18n } from "../i18n";
import BotAvatar from "../components/BotAvatar.vue";
import StreamMarkdown from "../components/StreamMarkdown.vue";
import ThinkingDots from "../components/ThinkingDots.vue";
import TimelineRow from "../components/TimelineRow.vue";
import type { RoomView, TimelineActivityEntry, TimelineLiveTurn, TimelineRow as TimelineRowType } from "../lib/room-view";

const room: RoomView = {
  conversationId: "c1",
  topicId: "t1",
  participants: [{ botId: "b1", name: "Ada", enabled: true }],
};

function activityRow(state: TimelineActivityEntry["memberTurn"]["state"], live?: TimelineLiveTurn): TimelineRowType {
  return {
    kind: "activity",
    key: `activity:turn1:${state}`,
    anchorSeq: 1,
    entry: {
      kind: "activity",
      key: `activity:turn1:${state}`,
      anchorSeq: 1,
      runId: "run1",
      memberTurn: {
        id: "turn1",
        runId: "run1",
        conversationId: "c1",
        topicId: "t1",
        botId: "b1",
        batch: 1,
        memberIndex: 0,
        attempt: 1,
        origin: "human-explicit",
        state,
        createdAt: "2026-11-07T00:00:00.000Z",
      },
    },
    ...(live ? { live } : {}),
  };
}

function mountRow(state: TimelineActivityEntry["memberTurn"]["state"], live?: TimelineLiveTurn) {
  return mount(TimelineRow, {
    props: { row: activityRow(state, live), room },
    global: { plugins: [i18n] },
  });
}

describe("TimelineRow activity presentation", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it.each(["queued", "running"] as const)("keeps %s activity inside the live bubble", (state) => {
    const wrapper = mountRow(state);
    const bubble = wrapper.get('[data-test="timeline-live-bubble"]');
    expect(bubble.classes()).toContain("conversation-bubble");
    expect(bubble.classes()).toContain("agent-bubble");
    expect(bubble.findComponent(ThinkingDots).exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-activity-state"]').exists()).toBe(false);
    expect(wrapper.findComponent(BotAvatar).props("static")).toBe(false);
  });

  it("renders live streamed text inside the agent bubble", () => {
    const wrapper = mountRow("running", {
      memberTurnId: "turn1",
      botId: "b1",
      text: "composing the reply",
      status: "streaming",
    });
    const bubble = wrapper.get('[data-test="timeline-live-bubble"]');
    expect(bubble.findComponent(StreamMarkdown).exists()).toBe(true);
    expect(bubble.text()).toContain("composing the reply");
    expect(bubble.findComponent(ThinkingDots).exists()).toBe(false);
    expect(wrapper.find('[data-test="timeline-activity-state"]').exists()).toBe(false);
  });

  it("keeps working dots inside the bubble when a live turn has no text", () => {
    const wrapper = mountRow("running", {
      memberTurnId: "turn1",
      botId: "b1",
      text: "",
      status: "working",
    });
    const bubble = wrapper.get('[data-test="timeline-live-bubble"]');
    expect(bubble.findComponent(ThinkingDots).exists()).toBe(true);
    expect(bubble.findComponent(StreamMarkdown).exists()).toBe(false);
  });

  it.each(["failed", "cancelled"] as const)("renders %s as terminal without a bubble or spinner", (state) => {
    const wrapper = mountRow(state);
    expect(wrapper.find('[data-test="timeline-live-bubble"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="timeline-activity-state"]').text()).not.toBe("");
    expect(wrapper.findComponent(ThinkingDots).exists()).toBe(false);
    expect(wrapper.findComponent(BotAvatar).props("static")).toBe(true);
  });

  it("still renders a supplied live overlay while the turn is terminal", () => {
    const wrapper = mountRow("failed", {
      memberTurnId: "turn1",
      botId: "b1",
      text: "last streamed text",
      status: "streaming",
    });
    expect(wrapper.get('[data-test="timeline-live-bubble"]').text()).toContain("last streamed text");
    expect(wrapper.find('[data-test="timeline-activity-state"]').exists()).toBe(true);
    expect(wrapper.findComponent(BotAvatar).props("static")).toBe(true);
  });
});
