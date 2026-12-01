import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type {
  ConversationMessageDto,
  ConversationTimelineDto,
  ConversationTimelineEntryDto,
  DirectPeerReceiptDto,
} from "@ganglion/xacpx-relay-protocol";
import { i18n } from "../i18n";
import ConversationTimeline from "../components/ConversationTimeline.vue";
import TimelineRow from "../components/TimelineRow.vue";
import { peerReceiptToHistoryEntry } from "../lib/peer-receipt";
import type { RoomView, TimelineRow as TimelineRowType } from "../lib/room-view";
import { buildTimelineRows } from "../lib/room-view";

const NOW = "2026-11-07T00:00:00.000Z";
const CONVERSATION = "conversation_1";
const TOPIC = "topic_1";

const DIRECT_ROOM: RoomView = {
  conversationId: CONVERSATION,
  topicId: TOPIC,
  participants: [{ botId: "bot_a", name: "Ada", enabled: true }],
};

function receipt(patch: Partial<DirectPeerReceiptDto> = {}): DirectPeerReceiptDto {
  return {
    messageId: "msg_direct_1",
    direction: "sent",
    peer: { handle: "handle-b", displayName: "Bob", agent: "codex", workspace: "backend" },
    content: "sync the schema",
    createdAt: NOW,
    peerBotId: "bot_b",
    ...patch,
  };
}

function message(seq: number, patch: Partial<ConversationMessageDto> = {}): ConversationMessageDto {
  return {
    id: `m${seq}`,
    conversationId: CONVERSATION,
    topicId: TOPIC,
    seq,
    role: "system",
    content: "Sent peer message to Bob.",
    createdAt: NOW,
    ...patch,
  };
}

function peerEntry(seq: number, patch: Partial<DirectPeerReceiptDto> = {}): ConversationTimelineEntryDto {
  const row = message(seq, { peerReceipt: receipt(patch) });
  return {
    kind: "message", key: `message:${row.id}`, anchorSeq: seq, message: row,
    ...(row.peerReceipt?.runId ? { runId: row.peerReceipt.runId } : {}),
    ...(row.peerReceipt?.memberTurnId ? { memberTurnId: row.peerReceipt.memberTurnId, ownership: "exact" as const } : {}),
  };
}

function botEntry(seq: number, patch: Partial<ConversationMessageDto> = {}): ConversationTimelineEntryDto {
  const row = message(seq, { id: `m${seq}`, role: "bot", senderBotId: "bot_a", content: "on it", ...patch });
  return { kind: "message", key: `message:${row.id}`, anchorSeq: seq, message: row, ownership: "exact" };
}

function activityEntry(seq: number, state: "queued" | "running"): ConversationTimelineEntryDto {
  return {
    kind: "activity", key: `activity:turn1:${state}`, anchorSeq: seq, runId: "run1", live: state === "running",
    memberTurn: {
      id: "turn1", runId: "run1", conversationId: CONVERSATION, topicId: TOPIC, botId: "bot_a",
      batch: 1, memberIndex: 0, attempt: 1, origin: "handoff", state, createdAt: NOW,
    },
  };
}

function timeline(entries: ConversationTimelineEntryDto[]): ConversationTimelineDto {
  return {
    conversationId: CONVERSATION,
    topicId: TOPIC,
    entries,
    hasMoreBefore: false,
    hasMoreAfter: false,
  };
}

/** Wrap a durable entry the way buildTimelineRows does for the renderer. */
function rowOf(entry: ConversationTimelineEntryDto): TimelineRowType {
  if (entry.kind !== "message") throw new Error("peer test builds message rows only");
  return { kind: "message", key: `row:${entry.key}`, anchorSeq: entry.anchorSeq, entry };
}

describe("peerReceiptToHistoryEntry", () => {
  it("maps a sent receipt onto the session card shape", () => {
    const entry = peerReceiptToHistoryEntry({ conversationId: CONVERSATION, peerReceipt: receipt() });
    expect(entry).toMatchObject({
      kind: "agent_message",
      direction: "sent",
      messageId: "msg_direct_1",
      conversationId: CONVERSATION,
      status: "sent",
      completion: "none",
      peer: { handle: "handle-b", displayName: "Bob", agent: "codex", workspace: "backend" },
      content: "sync the schema",
    });
    expect(entry.createdAt).toBe(Date.parse(NOW));
  });

  it("maps a received receipt with delivered status and replyTo", () => {
    const entry = peerReceiptToHistoryEntry({
      conversationId: CONVERSATION,
      peerReceipt: receipt({ direction: "received", replyTo: "orig-1" }),
    });
    expect(entry.direction).toBe("received");
    expect(entry.status).toBe("delivered");
    expect(entry.replyTo).toBe("orig-1");
  });
});

describe("TimelineRow peer notice", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  function mountRow(entry: ConversationTimelineEntryDto, peerMessageFolded = false) {
    return mount(TimelineRow, {
      props: { row: rowOf(entry), room: DIRECT_ROOM, peerMessageFolded },
      global: { plugins: [i18n] },
    });
  }

  it("renders the sent card with the session skin", () => {
    const wrapper = mountRow(peerEntry(1));
    const card = wrapper.find('[data-test="agent-message-card"]');
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(card.exists()).toBe(true);
    expect(card.attributes("data-direction")).toBe("sent");
    expect(card.text()).toContain("Bob");
    expect(card.text()).toContain("sync the schema");
  });

  it("renders the received card", () => {
    const wrapper = mountRow(peerEntry(1, { direction: "received" }));
    const card = wrapper.find('[data-test="agent-message-card"]');
    expect(card.exists()).toBe(true);
    expect(card.attributes("data-direction")).toBe("received");
  });

  it.each(["received", "sent"] as const)("consumes a folded %s receipt without fallback content", (direction) => {
    const wrapper = mountRow(peerEntry(1, { direction }), true);
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("sync the schema");
    expect(wrapper.text()).not.toContain("Sent peer message");
  });

  it.each(["received", "sent"] as const)("omits folded %s rows from timeline spacing", (direction) => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { direction, runId: "run1", memberTurnId: "turn1" }),
          botEntry(2, { runId: "run1", memberTurnId: "turn1" }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-row-key="message:m1"]').exists()).toBe(false);
    expect(wrapper.find('[data-row-key="message:m2"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("sync the schema");
    expect(wrapper.text()).not.toContain("Sent peer message");
  });

  it("folds a same-turn sent receipt into a clickable capsule on the public reply", async () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { runId: "run1", memberTurnId: "turn1" }),
          botEntry(2, { runId: "run1", memberTurnId: "turn1" }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
    const chip = wrapper.get('[data-test="turn-peer-summary"]');
    expect(chip.find('[data-test="turn-peer-chip"]').attributes("data-arrow")).toBe("right");
    expect(chip.text()).toContain("Bob");
    expect(chip.find('[data-test="timeline-bot-message"]').exists()).toBe(false);
    await chip.trigger("click");
    expect(wrapper.emitted("openDetail")).toEqual([[{ runId: "run1", memberTurnId: "turn1" }]]);
  });

  it("folds the received trigger and groups repeated peer sends with a count", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { messageId: "received1", direction: "received", runId: "run1" }),
          peerEntry(2, { messageId: "sent1", runId: "run1", memberTurnId: "turn1" }),
          peerEntry(3, { messageId: "sent2", runId: "run1", memberTurnId: "turn1" }),
          botEntry(4, { runId: "run1", memberTurnId: "turn1" }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
    expect(wrapper.findAll('[data-test="turn-peer-chip"]').map((chip) => chip.attributes("data-direction"))).toEqual(["received", "sent"]);
    expect(wrapper.findAll('[data-test="turn-peer-chip"]')[1]!.text()).toContain("×2");
  });

  it("keeps a received card visible while its turn is queued without a live overlay", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { messageId: "received1", direction: "received", runId: "run1" }),
          activityEntry(2, "queued"),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-message-card"]').attributes("data-direction")).toBe("received");
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(false);
  });

  it("folds a received trigger into the capsule while its turn is running", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { messageId: "received1", direction: "received", runId: "run1", memberTurnId: "turn1" }),
          activityEntry(2, "running"),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="timeline-activity"]').find('[data-test="turn-peer-summary"]').exists()).toBe(true);
  });

  it("keeps a received card visible when its turn failed without public speech", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { messageId: "received1", direction: "received", runId: "run1" }),
          { kind: "notice", key: "notice:failed", anchorSeq: 2, runId: "run1", tone: "failed", text: "Run failed" },
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-message-card"]').attributes("data-direction")).toBe("received");
    expect(wrapper.text()).toContain("Run failed");
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(false);
  });

  it("keeps the live activity bubble after a sent receipt lands and moves the capsule onto it", () => {
    const entries = [
      peerEntry(1, { messageId: "sent1", runId: "run1", memberTurnId: "turn1" }),
      activityEntry(2, "running"),
    ];
    const rendered = buildTimelineRows({
      entries,
      liveOverlay: [{ memberTurnId: "turn1", botId: "bot_a", text: "composing final reply", status: "streaming" }],
    });
    expect(rendered.map((row) => row.kind)).toEqual(["message", "activity"]);
    expect(rendered[1]).toMatchObject({ kind: "activity", live: expect.objectContaining({ text: "composing final reply" }) });

    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline(entries),
        liveOverlay: [{ memberTurnId: "turn1", botId: "bot_a", text: "composing final reply", status: "streaming" }],
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
    const activity = wrapper.get('[data-test="timeline-activity"]');
    expect(activity.find('[data-test="turn-peer-summary"]').exists()).toBe(true);
    expect(activity.get('[data-test="timeline-live-bubble"]').text()).toContain("composing final reply");
    expect(activity.get('[data-test="turn-peer-summary"]').text()).toContain("Bob");
  });

  it("keeps a received card standalone on terminal failed activity", () => {
    const failed: ConversationTimelineEntryDto = {
      kind: "activity", key: "activity:turn1:failed", anchorSeq: 2, runId: "run1",
      memberTurn: {
        id: "turn1", runId: "run1", conversationId: CONVERSATION, topicId: TOPIC, botId: "bot_a",
        batch: 1, memberIndex: 0, attempt: 1, origin: "handoff", state: "failed", createdAt: NOW,
      },
    };
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { messageId: "received1", direction: "received", runId: "run1", memberTurnId: "turn1" }),
          failed,
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-message-card"]').attributes("data-direction")).toBe("received");
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(false);
  });

  it("lets an attachment-only Bot reply own the peer capsule", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { runId: "run1", memberTurnId: "turn1" }),
          botEntry(2, {
            runId: "run1", memberTurnId: "turn1", content: "",
            attachments: [{ id: "a1", filename: "proof.png", mimeType: "image/png", size: 10, kind: "image" }],
          }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(true);
  });

  it("keeps a sent-only card when the public evidence bubble is suppressed", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { runId: "run1", memberTurnId: "turn1" }),
          botEntry(2, { runId: "run1", memberTurnId: "turn1", content: "" }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(false);
  });

  it("shows one capsule when a turn has several public bubbles", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { runId: "run1", memberTurnId: "turn1" }),
          botEntry(2, { runId: "run1", memberTurnId: "turn1", content: "first half" }),
          botEntry(3, { runId: "run1", memberTurnId: "turn1", content: "second half" }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.findAll('[data-test="timeline-bot-message"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="turn-peer-summary"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
  });

  it("does not fold a receipt from another member turn of the same run", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([
          peerEntry(1, { runId: "run1", memberTurnId: "turn1" }),
          botEntry(2, { runId: "run1", memberTurnId: "turn2" }),
        ]),
      },
      global: { plugins: [i18n] },
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="turn-peer-summary"]').exists()).toBe(false);
  });

  it("keeps the one-line fallback for system rows without a receipt", () => {
    const wrapper = mountRow({
      kind: "message",
      key: "message:m1",
      anchorSeq: 1,
      message: message(1),
    });
    expect(wrapper.find('[data-test="timeline-peer-message"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Sent peer message to Bob.");
  });
});

describe("ConversationTimeline peer projection", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it("interleaves peer cards with speech in anchor order", () => {
    const wrapper = mount(ConversationTimeline, {
      props: {
        room: DIRECT_ROOM,
        timeline: timeline([botEntry(1), peerEntry(2), botEntry(3)]),
      },
      global: { plugins: [i18n] },
    });
    const cards = wrapper.findAll('[data-test="agent-message-card"]');
    expect(cards).toHaveLength(1);
    const rows = wrapper.findAll("[data-row-key]");
    expect(rows.map((r) => r.attributes("data-row-key"))).toEqual([
      "message:m1",
      "message:m2",
      "message:m3",
    ]);
  });
});
