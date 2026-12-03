import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import type { ConversationMessageDto } from "@ganglion/xacpx-relay-protocol";
import TimelineRow from "../components/TimelineRow.vue";
import { i18n } from "../i18n";
import type { RoomView, TimelineRow as TimelineRowModel } from "../lib/room-view";

const NOW = "2026-11-12T00:00:00.000Z";
const CONVERSATION = "conversation_1";
const TOPIC = "topic_1";

const ROOM: RoomView = {
  conversationId: CONVERSATION,
  topicId: TOPIC,
  participants: [{ botId: "bot_a", name: "Ada", role: "Lead", enabled: true }],
};

function message(role: "human" | "bot" | "system", seq: number): ConversationMessageDto {
  return {
    id: `message_${seq}`,
    conversationId: CONVERSATION,
    topicId: TOPIC,
    seq,
    role,
    content: `row ${seq}`,
    createdAt: NOW,
    ...(role === "bot" ? { senderBotId: "bot_a" } : {}),
  };
}

function rowOf(source: ConversationMessageDto): TimelineRowModel {
  return {
    kind: "message",
    key: `message:${source.id}`,
    anchorSeq: source.seq,
    entry: { kind: "message", key: `message:${source.id}`, anchorSeq: source.seq, message: source },
  };
}

/**
 * The per-row fork control is a capability surface: it exists only when the
 * parent hands a callback. Everything else about the row is unchanged, so the
 * gating test mounts the same row twice and compares the operations slot.
 */
function mountRow(
  source: ConversationMessageDto,
  forkMessage?: (messageId: string) => void,
  extra: Record<string, unknown> = {},
) {
  return mount(TimelineRow, {
    props: {
      row: rowOf(source),
      room: ROOM,
      ...(forkMessage ? { forkMessage } : {}),
      ...extra,
    },
    global: { plugins: [i18n] },
  });
}

describe("TimelineRow agent switch", () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("renders the safe boundary without speech, ownership, or handoff text", () => {
    const source: ConversationMessageDto = {
      ...message("system", 3),
      content: "INTERNAL HANDOFF MUST NOT RENDER",
      agentSwitch: {
        switchId: "switch-1",
        fromTarget: { agent: "codex", model: "gpt-5" },
        toTarget: { agent: "claude", model: "sonnet" },
        handoffMode: "delta",
        clearEpoch: 0,
        resumeUsed: false,
      },
    };
    const wrapper = mountRow(source);
    expect(wrapper.get('[data-test="timeline-agent-switch"]').text()).toContain("codex · gpt-5");
    expect(wrapper.get('[data-test="timeline-agent-switch"]').text()).toContain("claude · sonnet");
    expect(wrapper.text()).not.toContain("INTERNAL HANDOFF");
    expect(wrapper.find('[data-test="timeline-bot-message"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="copy-button"]').exists()).toBe(false);
  });
});

describe("TimelineRow fork control", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("renders no fork control without a callback", () => {
    for (const role of ["human", "bot"] as const) {
      const wrapper = mountRow(message(role, role === "human" ? 1 : 2));
      expect(wrapper.find('[data-test="timeline-fork-message"]').exists()).toBe(false);
      // The copy action is the baseline operation: the slot still renders.
      expect(wrapper.find('[data-test="copy-button"]').exists()).toBe(true);
      wrapper.unmount();
    }
  });

  it("hands the row's own message id to the callback", async () => {
    for (const role of ["human", "bot"] as const) {
      const forkMessage = vi.fn();
      const source = message(role, role === "human" ? 1 : 2);
      const wrapper = mountRow(source, forkMessage);
      const control = wrapper.find('[data-test="timeline-fork-message"]');
      expect(control.exists()).toBe(true);
      expect(control.attributes("aria-label")).toBe("Fork from this message");
      await control.trigger("click");
      expect(forkMessage).toHaveBeenCalledWith(source.id);
      wrapper.unmount();
    }
  });
});

describe("TimelineRow speaker identity", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("hides the avatar and speaker below lg for a Direct room", () => {
    const wrapper = mountRow(message("bot", 2));
    expect(wrapper.get(".agent-avatar").classes()).toContain("hidden");
    expect(wrapper.get('[data-test="transcript-speaker"]').element.parentElement?.className).toContain("hidden");
    wrapper.unmount();
  });

  it("keeps the avatar and speaker at every breakpoint for a Group room", () => {
    const wrapper = mountRow(message("bot", 2), undefined, { keepMobileIdentity: true });
    expect(wrapper.get(".agent-avatar").classes()).not.toContain("hidden");
    expect(wrapper.get('[data-test="transcript-speaker"]').element.parentElement?.className).not.toContain("hidden");
    wrapper.unmount();
  });
});
