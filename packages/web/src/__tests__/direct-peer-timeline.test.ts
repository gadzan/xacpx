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
  return { kind: "message", key: `message:${row.id}`, anchorSeq: seq, message: row };
}

function botEntry(seq: number): ConversationTimelineEntryDto {
  const row = message(seq, { id: `m${seq}`, role: "bot", senderBotId: "bot_a", content: "on it" });
  return { kind: "message", key: `message:${row.id}`, anchorSeq: seq, message: row, ownership: "exact" };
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

  function mountRow(entry: ConversationTimelineEntryDto) {
    return mount(TimelineRow, {
      props: { row: rowOf(entry), room: DIRECT_ROOM },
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
