import { mount, type DOMWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

// MessageList imports AgentIcon at module evaluation time. Stub the raw SVG catalog so
// this suite does not depend on Windows being able to open every optional @lobehub icon
// file (some hosts return EPERM for openclaw-color.svg).
vi.mock("../lib/agent-icons", () => ({ agentIconSvg: () => null }));

import MessageList from "../components/MessageList.vue";
import type { ChatMessage, LiveTurn } from "../stores/chat";
import ToolCallPanel from "../components/ToolCallPanel.vue";
import ToolStepCard from "../components/ToolStepCard.vue";
import CopyButton from "../components/CopyButton.vue";
import TurnParts from "../components/TurnParts.vue";
import { expandedTraces } from "../lib/trace-expansion";

// StreamMarkdown (rendered for "out" messages) reads useThemeStore() to re-hydrate mermaid
// diagrams on theme change, so every mount here needs an active Pinia instance.
beforeEach(() => {
  setActivePinia(createPinia());
});

function msg(partial: Partial<ChatMessage>): ChatMessage {
  return {
    instanceId: "i1",
    sessionAlias: "s1",
    direction: "out",
    text: "",
    createdAt: "2026-06-13T00:00:00.000Z",
    ...partial,
  };
}
function live(parts: LiveTurn["parts"]): LiveTurn {
  return { parts, status: "streaming", startedAt: 0 };
}

// Peer-message fixtures: a SENT card row (as the store/hub persist it) and an
// assistant turn whose agent_send step carries the receipt's messageId.
const sentCard = (messageId: string): ChatMessage => msg({
  direction: "out",
  text: `hello ${messageId}`,
  structured: {
    agentMessage: {
      kind: "agent_message",
      direction: "sent",
      messageId,
      conversationId: `conv_${messageId}`,
      peer: { handle: "agent:node_2:endpoint_b", displayName: "Worker B", agent: "codex" },
      content: `hello ${messageId}`,
      createdAt: 1771234567890,
      status: "sent",
    },
  },
});

// Echo/forward topologies keep ONE messageId across both directions: the peer's
// copy of a locally-sent message arrives as a received entry with the SAME id.
const receivedCard = (messageId: string): ChatMessage => msg({
  direction: "in",
  text: `hello ${messageId}`,
  structured: {
    agentMessage: {
      kind: "agent_message",
      direction: "received",
      messageId,
      conversationId: `conv_${messageId}`,
      peer: { handle: "agent:node_1:endpoint_a", displayName: "Worker A", agent: "claude" },
      content: `hello ${messageId}`,
      createdAt: 1771234567891,
      status: "delivered",
    },
  },
});

const sendStep = (toolCallId: string, messageId?: string) => ({
  toolCallId,
  toolName: "agent_send",
  kind: "other" as const,
  status: "success" as const,
  title: "agent_send",
  ...(messageId ? { agentMessageId: messageId } : {}),
});

const turnWithSend = (messageId?: string): ChatMessage => msg({
  direction: "out",
  text: "done",
  status: "done",
  structured: {
    parts: [
      { type: "text", text: "before\n\n" },
      { type: "tool", step: sendStep("send-1", messageId) },
      { type: "text", text: "after" },
    ],
  },
});

// Finished turns collapse their activity trace behind a summary header (spec
// 2026-09-07); tests that assert inline trace items expand it first.
async function expandTrace(wrapper: { find(selector: string): DOMWrapper<Element> }): Promise<void> {
  const toggle = wrapper.find('[data-test="trace-toggle"]');
  if (toggle.exists()) await toggle.trigger("click");
}

describe("MessageList", () => {
  it("renders an agent switch as a safe divider, never as an assistant bubble", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [msg({
          direction: "out",
          text: "INTERNAL HANDOFF MUST NOT RENDER",
          agentSwitch: {
            switchId: "switch-1",
            fromTarget: { agent: "codex", model: "gpt-5", effort: "low" },
            toTarget: { agent: "claude", model: "sonnet", effort: "high" },
            handoffMode: "full",
            clearEpoch: 0,
            resumeUsed: false,
          },
        })],
        liveTurn: null,
      },
    });
    expect(wrapper.get('[data-test="msg-agent-switch"]').text()).toContain("codex · gpt-5 · low");
    expect(wrapper.get('[data-test="msg-agent-switch"]').text()).toContain("claude · sonnet · high");
    expect(wrapper.text()).not.toContain("INTERNAL HANDOFF");
    expect(wrapper.find('[data-test="msg-out"]').exists()).toBe(false);
  });

  it("shows agent text immediately while keeping inline tool details collapsed by default", async () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [msg({
          direction: "out",
          text: "**finished**",
          structured: {
            parts: [
              {
                type: "tool",
                step: {
                  toolCallId: "t1",
                  toolName: "Bash",
                  kind: "execute",
                  status: "success",
                  title: "npm test",
                  detail: { type: "command", command: "npm test", output: "passed" },
                },
              },
              { type: "text", text: "**finished**" },
            ],
          },
        })],
        liveTurn: null,
      },
    });

    // Finished turn: the trace folds behind a header, the reply text stays visible.
    expect(wrapper.find('[data-test="msg-content"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="msg-out"]').html()).toContain("<strong>finished</strong>");
    expect(wrapper.find('[data-test="trace-toggle"]').exists()).toBe(true);
    expect(wrapper.findComponent(ToolStepCard).exists()).toBe(false);

    // Expanding restores the inline trace with its detail collapsed by default.
    await expandTrace(wrapper);
    expect(wrapper.findComponent(ToolStepCard).exists()).toBe(true);
    expect(wrapper.find('[data-test="cmd-output"]').exists()).toBe(false);
  });

  it("reports what a working Bot is doing in the transcript, and only while it works", async () => {
    const parts = [{
      type: "tool" as const,
      step: {
        toolCallId: "t1",
        toolName: "Bash",
        kind: "execute" as const,
        status: "running" as const,
        title: "npm test",
        detail: { type: "command" as const, command: "npm test", output: "" },
      },
    }];
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: { parts, startedAt: "now" } as never,
      },
    });
    await wrapper.vm.$nextTick();

    // The live stack sits in the transcript, so the reader does not have to open
    // the run drawer to see the Bot working.
    const stack = wrapper.find('[data-test="trace-live-stack"]');
    expect(stack.exists()).toBe(true);
    expect(stack.attributes("data-variant")).toBe("inline");
    expect(wrapper.find('[data-test="trace-live-row"]').exists()).toBe(true);

    // Clicking it opens the drawer, which owns the full process and Run controls.
    await wrapper.find('[data-test="trace-live-row"]').trigger("click");
    expect(wrapper.emitted("openDetail")).toBeTruthy();
  });

  it("renders agent output as markdown without a message-level expand step", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "out", text: "**bold**" })], liveTurn: null },
    });
    const out = wrapper.find('[data-test="msg-out"]');
    expect(out.find('[data-test="msg-content"]').exists()).toBe(true);
    expect(out.find('[data-test="msg-toggle"]').exists()).toBe(false);
    expect(out.html()).toContain("<strong>bold</strong>");
  });

  it("renders user input as markdown, same as agent output", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "**bold input**" })], liveTurn: null },
    });
    const inEl = wrapper.find('[data-test="msg-in"]');
    expect(inEl.exists()).toBe(true);
    expect(inEl.html()).toContain("<strong>bold input</strong>");
  });

  it("escapes raw HTML from user input instead of dropping it", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "<script>alert(1)</script>" })], liveTurn: null },
    });
    const inEl = wrapper.find('[data-test="msg-in"]');
    expect(inEl.text()).toContain("alert(1)");
    expect(wrapper.find("script").exists()).toBe(false);
  });

  it("wraps user code fences and tables in scrollable containers", () => {
    const text = "```js\nconst x = 1\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |";
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text })], liveTurn: null },
    });
    const inEl = wrapper.find('[data-test="msg-in"]');
    expect(inEl.find("pre").exists()).toBe(true);
    expect(inEl.find(".md-table-wrap").exists()).toBe(true);
  });

  it("offers a copy button on user messages carrying the verbatim source text", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "**raw source**" })], liveTurn: null },
    });
    const copy = wrapper.findComponent(CopyButton);
    expect(copy.exists()).toBe(true);
    expect(copy.props("text")).toBe("**raw source**");
  });

  it("copies only the final reply on collapsed assistant rows, suppressing hidden process text", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "out",
            text: "I'll inspect this.Fixed. The issue was X.",
            status: "done",
            structured: {
              parts: [
                { type: "text", text: "I'll inspect this." },
                { type: "tool", step: sendStep("read-1") },
                { type: "text", text: "Fixed. The issue was X." },
              ],
            },
          }),
        ],
        liveTurn: null,
      },
    });
    const copy = wrapper.find('[data-test="msg-out"] [data-test="msg-actions"]').findComponent(CopyButton);
    expect(copy.exists()).toBe(true);
    expect(copy.props("text")).toBe("Fixed. The issue was X.");
  });

  it("shares precomputed collapsed reply text with TurnParts and caches it across renders", () => {
    const assistantMessage = msg({
      direction: "out",
      text: "I'll inspect this.Fixed. The issue was X.",
      status: "done",
      structured: {
        parts: [
          { type: "text", text: "I'll inspect this." },
          { type: "tool", step: sendStep("read-1") },
          { type: "text", text: "Fixed. The issue was X." },
        ],
      },
    });
    const wrapper = mount(MessageList, {
      props: {
        messages: [assistantMessage],
        liveTurn: null,
      },
    });

    const turnParts = wrapper.findComponent(TurnParts);
    expect(turnParts.exists()).toBe(true);
    const presentation = turnParts.props("presentation");
    if (!presentation) throw new Error("expected a precomputed presentation");
    expect(presentation.finalReplyNodes.map((node: { source: string }) => node.source).join(""))
      .toBe("Fixed. The issue was X.");
    expect(presentation.toolCount).toBe(1);
    expect(presentation.thoughtCount).toBe(0);
    const copy = wrapper.find('[data-test="msg-out"] [data-test="msg-actions"]').findComponent(CopyButton);
    expect(copy.exists()).toBe(true);
  });

  it("keeps cached collapsed presentations when unrelated transcript rows arrive", async () => {
    const messages = ["a", "b"].map((label) => msg({
      direction: "out",
      text: `${label} final.`,
      status: "done",
      structured: {
        parts: [
          { type: "text", text: `${label} working.` },
          { type: "tool", step: sendStep(`read-${label}`) },
          { type: "text", text: `${label} final.` },
        ],
      },
    }));
    const wrapper = mount(MessageList, {
      props: { messages, liveTurn: null },
    });
    const before = wrapper.findAllComponents(TurnParts).map((parts) => parts.props("presentation"));
    expect(before).toHaveLength(2);

    // An unrelated user prompt plus an unrelated sent card rebuild the global
    // sent-message map, but neither turn anchors the new id — both cached
    // presentations (and their layouts) must survive untouched.
    await wrapper.setProps({
      messages: [
        ...messages,
        msg({ direction: "in", text: "unrelated question" }),
        sentCard("unrelated-id"),
      ],
    });
    const after = wrapper.findAllComponents(TurnParts).map((parts) => parts.props("presentation"));
    for (const [index, presentation] of after.entries()) {
      if (!presentation) throw new Error("expected a precomputed presentation");
      expect(presentation).toBe(before[index]);
      expect(presentation.layout).toBe(before[index]!.layout);
    }
  });

  it("omits the assistant copy button when the turn ends on a process item with no final reply", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "out",
            text: "running the checks",
            status: "done",
            structured: {
              parts: [
                { type: "text", text: "running the checks" },
                { type: "tool", step: sendStep("read-1") },
              ],
            },
          }),
        ],
        liveTurn: null,
      },
    });
    const copy = wrapper.find('[data-test="msg-out"] [data-test="msg-actions"]').findComponent(CopyButton);
    expect(copy.exists()).toBe(false);
  });

  it("omits the assistant copy button when trailing content is only reference link definitions", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "out",
            text: "See [docs][ref]\n\n[ref]: https://example.com",
            status: "done",
            structured: {
              parts: [
                { type: "text", text: "See [docs][ref]" },
                { type: "tool", step: sendStep("read-1") },
                { type: "text", text: "\n\n[ref]: https://example.com" },
              ],
            },
          }),
        ],
        liveTurn: null,
      },
    });
    const copy = wrapper.find('[data-test="msg-out"] [data-test="msg-actions"]').findComponent(CopyButton);
    expect(copy.exists()).toBe(false);
  });

  it("copies the expanded final reply on failed assistant turns without hiding their trace", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "out",
            text: "I'll inspect this.Error occurred.",
            status: "error",
            structured: {
              turnStatus: "error",
              parts: [
                { type: "text", text: "I'll inspect this." },
                { type: "tool", step: sendStep("read-1") },
                { type: "text", text: "Error occurred." },
              ],
            },
          }),
        ],
        liveTurn: null,
      },
    });
    const copy = wrapper.find('[data-test="msg-out"] [data-test="msg-actions"]').findComponent(CopyButton);
    expect(copy.exists()).toBe(true);
    expect(copy.props("text")).toBe("Error occurred.");
  });

  it("badges an inbound prompt from a fired scheduled task (live origin)", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "summarize commits", scheduled: { taskId: "ab12", executeAt: "2026-06-16T09:00:00.000Z" } })], liveTurn: null },
    });
    expect(wrapper.find('[data-test="msg-scheduled-badge"]').exists()).toBe(true);
    expect(wrapper.find('[data-scheduled-task="ab12"]').exists()).toBe(true);
  });

  it("badges a persisted scheduled prompt from history (structured.scheduled)", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "ran", structured: { scheduled: { taskId: "cd34", executeAt: "2026-06-16T09:00:00.000Z" } } })], liveTurn: null },
    });
    expect(wrapper.find('[data-test="msg-scheduled-badge"]').exists()).toBe(true);
    expect(wrapper.find('[data-scheduled-task="cd34"]').exists()).toBe(true);
  });

  it("a normal user message carries no schedule badge", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "hi there" })], liveTurn: null },
    });
    expect(wrapper.find('[data-test="msg-scheduled-badge"]').exists()).toBe(false);
  });

  it("does not render raw HTML from agent output", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "out", text: "<script>alert(1)</script>" })], liveTurn: null },
    });
    expect(wrapper.html()).not.toContain("<script>alert(1)</script>");
  });

  it("renders the live streaming bubble as healed markdown", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: live([{ type: "text", text: "answer **important" }]) },
    });
    const bubble = wrapper.find('[data-test="msg-streaming"]');
    expect(bubble.exists()).toBe(true);
    expect(bubble.html()).toContain("<strong>important</strong>");
    expect(bubble.find(".stream-md.caret").exists()).toBe(true);
  });

  it("does not create a table by splitting pipe prose around live activity", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: live([
          { type: "text", text: "Progress: " },
          {
            type: "tool",
            step: {
              toolCallId: "read-1",
              toolName: "Read",
              kind: "read",
              status: "success",
              title: "index.css",
            },
          },
          { type: "text", text: "| a | b |\n| 1 | 2 |" },
        ]),
      },
    });

    const bubble = wrapper.find('[data-test="msg-streaming"]');
    const narratives = bubble.findAll(".stream-md");
    const tool = bubble.find('[data-test="tool-step-header"]');
    expect(narratives).toHaveLength(2);
    expect(bubble.find("table").exists()).toBe(false);
    expect(
      narratives[0]!.element.compareDocumentPosition(tool.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      tool.element.compareDocumentPosition(narratives[1]!.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps activity inside a streaming strong span without changing wire order", async () => {
    const incompleteParts: LiveTurn["parts"] = [
      { type: "text", text: "Working **carefully " },
      {
        type: "tool",
        step: {
          toolCallId: "read-1",
          toolName: "Read",
          kind: "read",
          status: "success",
          title: "index.css",
        },
      },
      { type: "text", text: "now" },
    ];
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: live(incompleteParts) },
    });

    let bubble = wrapper.find('[data-test="msg-streaming"]');
    let narratives = bubble.findAll(".stream-md");
    let tool = bubble.find('[data-test="tool-step-header"]');
    expect(narratives).toHaveLength(2);
    expect(narratives[0]!.html()).toContain("<strong>carefully </strong>");
    expect(narratives[1]!.html()).toContain("<strong>now</strong>");
    expect(
      narratives[0]!.element.compareDocumentPosition(tool.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      tool.element.compareDocumentPosition(narratives[1]!.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await wrapper.setProps({
      liveTurn: live([
        ...incompleteParts.slice(0, -1),
        { type: "text", text: "now** done" },
      ]),
    });
    await vi.waitFor(() => {
      const updated = wrapper.findAll('[data-test="msg-streaming"] .stream-md');
      expect(updated).toHaveLength(2);
      expect(updated[0]!.html()).toContain("<strong>carefully </strong>");
      expect(updated[1]!.html()).toContain("<strong>now</strong> done");
    });
    bubble = wrapper.find('[data-test="msg-streaming"]');
    narratives = bubble.findAll(".stream-md");
    tool = bubble.find('[data-test="tool-step-header"]');
    expect(
      narratives[0]!.element.compareDocumentPosition(tool.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      tool.element.compareDocumentPosition(narratives[1]!.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps a caret host when streaming Markdown ends with a horizontal rule", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: live([{ type: "text", text: "---" }]) },
    });

    const narrative = wrapper.find(".stream-md.caret");
    expect(narrative.exists()).toBe(true);
    expect(narrative.find(":scope > hr:last-child").exists()).toBe(true);
  });

  it("keeps plain-text progress updates interleaved with activity", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: live([
          { type: "text", text: "先检查这一层的 flex，" },
          {
            type: "tool",
            step: {
              toolCallId: "read-1",
              toolName: "Read",
              kind: "read",
              status: "success",
              title: "index.css",
            },
          },
          { type: "reasoning", text: "确认 Android 的约束行为。" },
          { type: "text", text: "再确认间接约束行高。" },
        ]),
      },
    });

    const bubble = wrapper.find('[data-test="msg-streaming"]');
    const narratives = bubble.findAll(".stream-md");
    expect(narratives).toHaveLength(2);
    expect(narratives.map((item) => item.text())).toEqual([
      "先检查这一层的 flex，",
      "再确认间接约束行高。",
    ]);
    const toolHeader = bubble.find('[data-test="tool-step-header"]');
    const reasoningPanel = bubble.findComponent({ name: "ReasoningPanel" });
    expect(toolHeader.exists()).toBe(true);
    expect(reasoningPanel.exists()).toBe(true);
    expect(
      narratives[0]!.element.compareDocumentPosition(toolHeader.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      toolHeader.element.compareDocumentPosition(reasoningPanel.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      reasoningPanel.element.compareDocumentPosition(narratives[1]!.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("places live activity between explicit Markdown paragraphs", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: live([
          { type: "text", text: "before\n\n" },
          {
            type: "tool",
            step: {
              toolCallId: "read-1",
              toolName: "Read",
              kind: "read",
              status: "success",
              title: "index.css",
            },
          },
          { type: "text", text: "after" },
        ]),
      },
    });

    const bubble = wrapper.find('[data-test="msg-streaming"]');
    const paragraphs = bubble.findAll(".stream-md");
    const tool = bubble.find('[data-test="tool-step-header"]');
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].text()).toBe("before");
    expect(paragraphs[1].text()).toBe("after");
    expect(paragraphs[0].classes()).not.toContain("caret");
    expect(paragraphs[1].classes()).toContain("caret");
    expect(
      paragraphs[0].element.compareDocumentPosition(tool.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      tool.element.compareDocumentPosition(paragraphs[1].element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps a leading tool before narrative when only whitespace preceded it", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: live([
          { type: "text", text: " \n" },
          {
            type: "tool",
            step: {
              toolCallId: "read-1",
              toolName: "Read",
              kind: "read",
              status: "success",
              title: "index.css",
            },
          },
          { type: "text", text: "after" },
        ]),
      },
    });

    const bubble = wrapper.find('[data-test="msg-streaming"]');
    const tool = bubble.find('[data-test="tool-step-header"]');
    const narrative = bubble.find(".stream-md");
    expect(narrative.text()).toBe("after");
    expect(
      tool.element.compareDocumentPosition(narrative.element)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps the live indicator on the latest visible reasoning activity", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: live([
          { type: "text", text: "partial answer" },
          { type: "reasoning", text: "checking one more thing" },
          { type: "reasoning", text: "   " },
          { type: "text", text: " \n" },
        ]),
      },
    });

    const bubble = wrapper.find('[data-test="msg-streaming"]');
    expect(bubble.find('[data-test="reasoning-shimmer"]').exists()).toBe(true);
    expect(bubble.find('[data-test="turn-narrative"]').classes()).not.toContain("caret");
  });

  it("does not render an empty narrative lane for whitespace-only text", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: live([
          { type: "reasoning", text: "checking" },
          { type: "text", text: " \n" },
        ]),
      },
    });

    const bubble = wrapper.find('[data-test="msg-streaming"]');
    expect(bubble.findComponent({ name: "ReasoningPanel" }).exists()).toBe(true);
    expect(bubble.find('[data-test="turn-narrative"]').exists()).toBe(false);
  });

  it("marks failed output messages", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "out", text: "boom", failed: true })], liveTurn: null },
    });
    expect(wrapper.find('[data-test="msg-failed"]').exists()).toBe(true);
  });

  it("offers a copy button on agent messages and hides jump-latest while pinned", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "out", text: "copy me" })], liveTurn: null },
    });
    expect(wrapper.find('[data-test="copy-button"]').exists()).toBe(true);
    // atBottom defaults true → the jump-latest affordance is hidden (v-show).
    const jump = wrapper.find('[data-test="jump-latest"]');
    expect(jump.exists() && jump.isVisible()).toBe(false);
  });

  it("puts copy + time in a dedicated action row at the bottom of the record", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "out", text: "hi", createdAt: "2026-06-13T08:30:00.000Z" })], liveTurn: null },
    });
    const actions = wrapper.find('[data-test="msg-actions"]');
    expect(actions.exists()).toBe(true);
    expect(actions.find('[data-test="copy-button"]').exists()).toBe(true);
    expect(actions.find('[data-test="msg-time"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="msg-out"]').element.lastElementChild?.getAttribute("data-test")).toBe("msg-actions");
  });

  it("shows a history skeleton while the initial page loads, then swaps in the transcript", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: null, loadingHistory: true },
    });
    const skeleton = wrapper.find('[data-test="history-skeleton"]');
    expect(skeleton.exists()).toBe(true);
    expect(skeleton.attributes("aria-hidden")).toBe("true");
    expect(wrapper.find('[data-test="msg-out"]').exists()).toBe(false);

    await wrapper.setProps({ messages: [msg({ direction: "out", text: "hi" })], loadingHistory: false });
    expect(wrapper.find('[data-test="history-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="msg-out"]').exists()).toBe(true);
  });

  it("keeps the skeleton hidden once messages exist, even if a reload is in flight", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "in", text: "hey" })], liveTurn: null, loadingHistory: true },
    });
    expect(wrapper.find('[data-test="history-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="msg-in"]').exists()).toBe(true);
  });

  it("prefers live streaming content over the skeleton", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: live([{ type: "text", text: "working" }]), loadingHistory: true },
    });
    expect(wrapper.find('[data-test="history-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="msg-streaming"]').exists()).toBe(true);
  });

  it("renders AgentMessageCard when message has structured.agentMessage", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "out",
            text: "Hello peer",
            structured: {
              agentMessage: {
                kind: "agent_message",
                direction: "sent",
                messageId: "msg_peer_1",
                conversationId: "conv_peer_1",
                peer: {
                  handle: "agent:node_2:endpoint_b",
                  displayName: "Worker B",
                  agent: "codex",
                },
                content: "Hello peer",
                createdAt: 1771234567890,
                status: "sent",
              },
            },
          }),
        ],
        liveTurn: null,
      },
    });

    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="peer-name"]').text()).toBe("Worker B");
    expect(wrapper.text()).toContain("Hello peer");
    expect(wrapper.find('[data-test="msg-out"]').exists()).toBe(false);
  });

  it("renders a standalone AgentMessageCard row for an inbound peer message", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "in",
            text: "Review requested",
            structured: {
              agentMessage: {
                kind: "agent_message",
                direction: "received",
                messageId: "msg_peer_2",
                conversationId: "conv_peer_2",
                peer: {
                  handle: "agent:node_1:endpoint_a",
                  displayName: "Worker A",
                  agent: "claude",
                },
                content: "Review requested",
                createdAt: 1771234567890,
                status: "delivered",
              },
            },
          }),
        ],
        liveTurn: null,
      },
    });

    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-message-card"]').attributes("data-direction")).toBe("received");
    expect(wrapper.find('[data-test="peer-name"]').text()).toBe("Worker A");
    expect(wrapper.text()).toContain("Review requested");
    expect(wrapper.find('[data-test="msg-in"]').exists()).toBe(false);
  });

  it("anchors a sent card after its agent_send step and suppresses the standalone row (Gate A)", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [turnWithSend("m1"), sentCard("m1")], liveTurn: null },
    });

    // The anchored card is process: it folds with the collapsed trace and appears
    // on expand (the standalone m1 row is suppressed either way).
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
    await expandTrace(wrapper);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    const anchored = wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]');
    expect(anchored.exists()).toBe(true);
    expect(wrapper.text()).toContain("hello m1");

    // Rendered order inside the turn: narrative → tool card → anchored card → narrative.
    const out = wrapper.find('[data-test="msg-out"]');
    const mds = out.findAll(".stream-md");
    expect(mds).toHaveLength(3); // "before", card body, "after"
    const tool = wrapper.find('[data-test="tool-step-card"]');
    expect(mds[0]!.element.compareDocumentPosition(tool.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tool.element.compareDocumentPosition(anchored.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(anchored.element.compareDocumentPosition(mds[2]!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("late-joins the anchored card when the terminal step arrives after the standalone row (running → receipt update, same toolCallId)", async () => {
    // The transport seam reality: while the MCP agent_send call is in flight the
    // step is running with NO agentMessageId, so the sent card renders standalone.
    const runningStep = { ...sendStep("send-late"), status: "running" as const, agentMessageId: undefined };
    const runningTurn = msg({
      direction: "out",
      text: "running",
      status: "streaming",
      structured: { parts: [{ type: "tool", step: runningStep }] },
    });
    const wrapper = mount(MessageList, {
      props: { messages: [runningTurn, sentCard("m1")], liveTurn: null },
    });
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    // Standalone row is visible BEFORE correlation exists.
    expect(wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]').exists()).toBe(false);

    // The sparse terminal update replaces the running step with one carrying
    // agentMessageId (upsertTool semantics) — the standalone row must be
    // suppressed and the card re-anchored after the exact toolCallId.
    await wrapper.setProps({
      messages: [turnWithSend("m1"), sentCard("m1")],
    });
    // The re-anchored card is process: folded with the collapsed trace, visible on expand.
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
    await expandTrace(wrapper);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    const anchored = wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]');
    expect(anchored.exists()).toBe(true);
    const tool = wrapper.find('[data-test="tool-step-card"]');
    expect(tool.exists()).toBe(true);
    expect(tool.element.compareDocumentPosition(anchored.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps a received card standalone even when a turn step references its message id (Gate B)", async () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          turnWithSend("m_peer"),
          msg({
            direction: "in",
            text: "ping",
            structured: {
              agentMessage: {
                kind: "agent_message",
                direction: "received",
                messageId: "m_peer",
                conversationId: "conv_peer",
                peer: { handle: "agent:node_1:endpoint_a", displayName: "Worker A", agent: "claude" },
                content: "ping",
                createdAt: 1771234567890,
                status: "delivered",
              },
            },
          }),
        ],
        liveTurn: null,
      },
    });

    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="agent-message-card"]').attributes("data-direction")).toBe("received");
    expect(wrapper.find('[data-test="turn-agent-message"]').exists()).toBe(false);
    // The assistant turn itself renders unchanged (trace expanded).
    await expandTrace(wrapper);
    expect(wrapper.find('[data-test="tool-step-card"]').exists()).toBe(true);
  });

  it("never suppresses a received card whose id is also an anchored sent card (echo topology)", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [turnWithSend("m1"), sentCard("m1"), receivedCard("m1")], liveTurn: null },
    });

    // Both render after expanding the folded trace: the sent twin anchors inside the
    // turn; the received twin keeps its own standalone row — the anchored id must not
    // swallow the receiver's copy.
    expect(wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    await expandTrace(wrapper);
    expect(wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(2);
    const received = wrapper.find('[data-test="agent-message-card"][data-direction="received"]');
    expect(received.exists()).toBe(true);
    expect(received.text()).toContain("hello m1");
    // The received card renders as its own transcript row, outside the assistant turn.
    expect(received.element.closest('[data-test="msg-out"]')).toBeNull();
  });

  it("keeps an unjoinable sent card standalone — legacy history with no matching step (Gate C)", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [turnWithSend("other"), sentCard("m1")], liveTurn: null },
    });

    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="turn-agent-message"]').exists()).toBe(false);
  });

  it("folds a compact toolSteps-only OMP history row into the sent capsule", async () => {
    const compactRow = msg({
      id: 10,
      direction: "out",
      text: "done",
      status: "done",
      structured: {
        compact: true,
        toolSteps: [sendStep("send-1", "m1")],
      },
    });
    const wrapper = mount(MessageList, {
      props: { messages: [compactRow, sentCard("m1")], liveTurn: null },
    });

    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
    const capsule = wrapper.get('[data-test="turn-peer-summary"]');
    expect(capsule.find('[data-test="turn-peer-chip"]').attributes("data-arrow")).toBe("right");
    await capsule.trigger("click");
    expect(wrapper.get('[data-test="msg-out"] [data-test="turn-agent-message"]').text()).toContain("hello m1");
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    wrapper.unmount();
    expandedTraces.delete("i1:s1:id:10");
  });

  it("anchors two sends in one turn in tool order (no swap)", async () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          msg({
            direction: "out",
            text: "done",
            status: "done",
            structured: {
              parts: [
                { type: "tool", step: sendStep("send-1", "m1") },
                { type: "tool", step: sendStep("send-2", "m2") },
              ],
            },
          }),
          sentCard("m1"),
          sentCard("m2"),
        ],
        liveTurn: null,
      },
    });

    // Both anchored cards are process: folded until the trace expands, then rendered
    // in tool order (no swap).
    expect(wrapper.findAll('[data-test="turn-agent-message"]')).toHaveLength(0);
    await expandTrace(wrapper);
    const anchoredCards = wrapper.findAll('[data-test="turn-agent-message"]');
    expect(anchoredCards).toHaveLength(2);
    expect(anchoredCards[0]!.text()).toContain("hello m1");
    expect(anchoredCards[1]!.text()).toContain("hello m2");
    expect(anchoredCards[0]!.element.compareDocumentPosition(anchoredCards[1]!.element)
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(2);
  });

  it("keeps sent cards isolated across two sending turns and an ordinary third turn", async () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [
          turnWithSend("m1"),
          sentCard("m1"),
          turnWithSend("m2"),
          sentCard("m2"),
          msg({
            direction: "out",
            text: "Turn 3 ordinary",
            status: "done",
            structured: { parts: [{ type: "text", text: "Turn 3 ordinary" }] },
          }),
        ],
        liveTurn: null,
      },
    });

    for (const toggle of wrapper.findAll('[data-test="trace-toggle"]')) await toggle.trigger("click");
    const rows = wrapper.findAll('[data-test="msg-out"]');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.findAll('[data-test="turn-agent-message"]')).toHaveLength(1);
    expect(rows[0]!.find('[data-test="turn-agent-message"]').text()).toContain("hello m1");
    expect(rows[0]!.text()).not.toContain("hello m2");
    expect(rows[1]!.findAll('[data-test="turn-agent-message"]')).toHaveLength(1);
    expect(rows[1]!.find('[data-test="turn-agent-message"]').text()).toContain("hello m2");
    expect(rows[1]!.text()).not.toContain("hello m1");
    expect(rows[2]!.findAll('[data-test="turn-agent-message"]')).toHaveLength(0);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(2);
  });

  it("anchors a sent card that arrives after its tool event without manual refresh (live append)", async () => {
    const assistant = turnWithSend("m1");
    const wrapper = mount(MessageList, { props: { messages: [assistant], liveTurn: null } });
    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
    // The agent-message ControlEvent lands after the tool event: the store pushes the
    // row, and the reactive join moves the card into the turn — no manual refresh.
    // The turn is finished, so the anchored card is folded; it shows once expanded.
    await wrapper.setProps({ messages: [assistant, sentCard("m1")] });
    expect(wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]').exists()).toBe(false);
    await expandTrace(wrapper);
    expect(wrapper.find('[data-test="msg-out"] [data-test="turn-agent-message"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
  });

  it("anchors a sent card inside the live streaming turn", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [sentCard("m1")],
        liveTurn: live([{ type: "tool", step: sendStep("send-1", "m1") }]),
      },
    });

    expect(wrapper.find('[data-test="msg-streaming"] [data-test="turn-agent-message"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
  });
});

describe("live turn slot", () => {
  it("renders the live turn between the triggering received card and a later received card", () => {
    const card1 = receivedCard("card1");
    const card2 = receivedCard("card2");
    const wrapper = mount(MessageList, {
      props: {
        messages: [card1, card2],
        liveTurn: { parts: [{ type: "text", text: "working on it" }], status: "streaming", startedAt: 0, slotAfterIndex: 0 },
      },
    });
    const streaming = wrapper.find('[data-test="msg-streaming"]');
    const cards = wrapper.findAll('[data-test="agent-message-card"]');
    expect(cards).toHaveLength(2);
    expect(streaming.exists()).toBe(true);
    expect(cards[0]!.element.compareDocumentPosition(streaming.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(streaming.element.compareDocumentPosition(cards[1]!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the live stack when its anchor is above the progressive visible window", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const wrapper = mount(MessageList, {
      props: {
        messages: [],
        liveTurn: {
          parts: [{
            type: "tool",
            step: {
              toolCallId: "t1",
              toolName: "Bash",
              kind: "execute",
              status: "running",
              title: "npm test",
              detail: { type: "command", command: "npm test", output: "" },
            },
          }],
          status: "streaming",
          startedAt: 0,
          slotAfterIndex: 0,
        },
      },
    });
    await wrapper.setProps({
      messages: Array.from({ length: 40 }, (_, i) => msg({ direction: "in", text: `m${i}`, id: i + 1 })),
    });
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="msg-streaming"] [data-test="trace-live-stack"]').exists()).toBe(true);
    wrapper.unmount();
    vi.unstubAllGlobals();
  });

  it("occupies the live slot with a working spinner when parts are empty", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [receivedCard("card1"), receivedCard("card2")],
        liveTurn: { parts: [], status: "working", startedAt: 0, slotAfterIndex: 0 },
      },
    });
    expect(wrapper.find('[data-test="msg-streaming"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(true);
    const streaming = wrapper.find('[data-test="msg-streaming"]');
    const cards = wrapper.findAll('[data-test="agent-message-card"]');
    expect(cards[0]!.element.compareDocumentPosition(streaming.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(streaming.element.compareDocumentPosition(cards[1]!.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("never suppresses a received card while the live turn occupies its slot (Gate B)", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [receivedCard("card1"), receivedCard("card2")],
        liveTurn: { parts: [{ type: "text", text: "stream" }], status: "streaming", startedAt: 0, slotAfterIndex: 0 },
      },
    });
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(2);
    expect(wrapper.find('[data-test="turn-agent-message"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="agent-message-card"][data-direction="received"]')).toHaveLength(2);
  });

  it("hides the history skeleton when a live turn exists even with empty parts", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: { parts: [], status: "working", startedAt: 0, slotAfterIndex: -1 }, loadingHistory: true },
    });
    expect(wrapper.find('[data-test="history-skeleton"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(true);
  });
});

it("folds legacy persisted tool steps (no parts) through the shared trace", async () => {
  const wrapper = mount(MessageList, {
    props: {
      messages: [msg({ direction: "out", text: "done", status: "done", structured: { toolSteps: [{ toolCallId: "t1", toolName: "Bash", kind: "execute", status: "success", title: "ls" }] } })],
      liveTurn: null,
    },
  });
  expect(wrapper.findComponent(ToolCallPanel).exists()).toBe(false);
  expect(wrapper.find('[data-test="trace-toggle"]').exists()).toBe(true);
  expect(wrapper.findComponent(ToolStepCard).exists()).toBe(false);
  expect(wrapper.text()).toContain("done");
  await expandTrace(wrapper);
  expect(wrapper.findComponent(ToolStepCard).exists()).toBe(true);
});

it("replays persisted activity inside marker-aware continuous prose", async () => {
  const wrapper = mount(MessageList, {
    props: {
      messages: [msg({
        direction: "out", text: "**continuous prose**", status: "done",
        structured: {
          toolSteps: [{ toolCallId: "t1", toolName: "Bash", kind: "execute", status: "success", title: "ls" }],
          parts: [
            { type: "text", text: "**continuous" },
            { type: "tool", step: { toolCallId: "t1", toolName: "Bash", kind: "execute", status: "success", title: "ls" } },
            { type: "reasoning", text: "checking" },
            { type: "text", text: " prose**" },
          ],
        },
      })],
      liveTurn: null,
    },
  });
  await expandTrace(wrapper);
  const output = wrapper.find('[data-test="msg-out"]');
  const narratives = output.findAll(".stream-md");
  expect(narratives).toHaveLength(2);
  expect(narratives[0]!.html()).toContain("<strong>continuous</strong>");
  expect(narratives[1]!.html()).toContain("<strong> prose</strong>");
  const tool = wrapper.findComponent(ToolStepCard);
  const reasoning = wrapper.findComponent({ name: "ReasoningPanel" });
  expect(tool.exists()).toBe(true);
  expect(wrapper.findComponent(ToolCallPanel).exists()).toBe(false);
  expect(reasoning.exists()).toBe(true);
  expect(
    narratives[0]!.element.compareDocumentPosition(tool.element)
    & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    tool.element.compareDocumentPosition(reasoning.element)
    & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    reasoning.element.compareDocumentPosition(narratives[1]!.element)
    & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("shows a failed tool's error message in red when its card is expanded", async () => {
  const wrapper = mount(MessageList, {
    props: {
      messages: [msg({
        direction: "out", text: "", status: "done",
        structured: {
          toolSteps: [],
          parts: [{ type: "tool", step: { toolCallId: "t1", toolName: "read", kind: "read", status: "error", title: "missing.txt", error: "Error: File not found: missing.txt" } }],
        },
      })],
      liveTurn: null,
    },
  });
  expect(wrapper.find('[data-test="tool-step-error"]').exists()).toBe(false);
  await expandTrace(wrapper);
  await wrapper.find('[data-test="tool-step-header"]').trigger("click");
  const err = wrapper.find('[data-test="tool-step-error"]');
  expect(err.exists()).toBe(true);
  expect(err.text()).toContain("File not found");
});

it("shows a resend control on a failed user message and emits the message on click", async () => {
  const failed = msg({ direction: "in", text: "retry me", failed: true });
  const wrapper = mount(MessageList, { props: { messages: [failed], liveTurn: null } });
  const btn = wrapper.find('[data-test="msg-resend"]');
  expect(btn.exists()).toBe(true);
  expect(wrapper.find('[data-test="msg-failed"]').exists()).toBe(true);
  await btn.trigger("click");
  expect(wrapper.emitted("resend")?.[0]?.[0]).toMatchObject({ text: "retry me", failed: true });
});

it("shows no resend control on a successful user message", () => {
  const wrapper = mount(MessageList, { props: { messages: [msg({ direction: "in", text: "ok" })], liveTurn: null } });
  expect(wrapper.find('[data-test="msg-resend"]').exists()).toBe(false);
});

it("emits load-older when scrolled near the top with older history available", async () => {
  const wrapper = mount(MessageList, {
    props: { messages: [msg({ direction: "out", text: "x" })], liveTurn: null, hasMoreOlder: true, loadingOlder: false },
  });
  const scroller = wrapper.find('[data-test="msg-scroller"]');
  const el = scroller.element as HTMLElement;
  // jsdom doesn't lay out, so fake the scroll metrics: near the top of a tall scroller.
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 800 });
  el.scrollTop = 10; // within TOP_THRESHOLD
  await scroller.trigger("scroll");
  expect(wrapper.emitted("loadOlder")).toBeTruthy();
});

it("does not emit load-older when already loading or no older history", async () => {
  const wrapper = mount(MessageList, {
    props: { messages: [msg({ direction: "out", text: "x" })], liveTurn: null, hasMoreOlder: false, loadingOlder: false },
  });
  const scroller = wrapper.find('[data-test="msg-scroller"]');
  const el = scroller.element as HTMLElement;
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 800 });
  el.scrollTop = 0;
  await scroller.trigger("scroll");
  expect(wrapper.emitted("loadOlder")).toBeFalsy();
});

it("re-pins to the bottom when the session changes (atBottom reset)", async () => {
  const wrapper = mount(MessageList, {
    props: { messages: [msg({ direction: "out", text: "hi" })], liveTurn: null, sessionKey: "a\0one" },
  });
  const scroller = wrapper.find('[data-test="msg-scroller"]');
  const el = scroller.element as HTMLElement;
  // User scrolls up in session "one" → detached from bottom, jump-latest shows.
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 800 });
  el.scrollTop = 100;
  await scroller.trigger("scroll");
  // Detached from the bottom → the jump-latest affordance is shown (v-show, not display:none).
  expect(wrapper.find('[data-test="jump-latest"]').attributes("style") ?? "").not.toContain("display: none");
  // Switching to another session re-pins to the bottom (new session opens at newest).
  await wrapper.setProps({ sessionKey: "a\0two" });
  await wrapper.vm.$nextTick();
  expect(el.scrollTop).toBe(5000); // jumped to scrollHeight
  expect(wrapper.find('[data-test="jump-latest"]').attributes("style") ?? "").toContain("display: none");
});


it("shows a spinner while an older page is loading", () => {
  const wrapper = mount(MessageList, {
    props: { messages: [msg({ direction: "out", text: "x" })], liveTurn: null, hasMoreOlder: true, loadingOlder: true },
  });
  expect(wrapper.find('[data-test="loading-older"]').exists()).toBe(true);
});

it("renders a cancelled marker on a stopped message", () => {
  const wrapper = mount(MessageList, {
    props: { messages: [msg({ direction: "out", text: "partial", status: "cancelled" })], liveTurn: null },
  });
  expect(wrapper.find('[data-test="msg-cancelled"]').exists()).toBe(true);
});

it("marks a recovered reply whose connector-side buffer was truncated", () => {
  const wrapper = mount(MessageList, {
    props: {
      messages: [msg({
        direction: "out",
        text: "capped…",
        structured: { truncated: true },
      })],
      liveTurn: null,
    },
  });
  expect(wrapper.find('[data-test="msg-truncated"]').exists()).toBe(true);
  expect(wrapper.find('[data-test="msg-truncated"]').text()).toContain("truncated");
});

it("does not mark an ordinary reply as truncated", () => {
  const wrapper = mount(MessageList, {
    props: { messages: [msg({ direction: "out", text: "complete reply" })], liveTurn: null },
  });
  expect(wrapper.find('[data-test="msg-truncated"]').exists()).toBe(false);
});

it("renders live tool steps inline in the streaming bubble", () => {
  const wrapper = mount(MessageList, {
    props: {
      messages: [],
      liveTurn: live([
        { type: "tool", step: { toolCallId: "t1", toolName: "R", kind: "read", status: "running", title: "a.ts" } },
        { type: "text", text: "thinking" },
      ]),
    },
  });
  expect(wrapper.findComponent(ToolStepCard).exists()).toBe(true);
  expect(wrapper.find('[data-test="msg-streaming"]').text()).toContain("thinking");
});

describe("progressive tail-first mounting", () => {
  let rafQueue: FrameRequestCallback[];

  beforeEach(() => {
    rafQueue = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => vi.unstubAllGlobals());

  const many = (n: number): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => msg({ direction: "in", text: `m${i}`, id: i + 1 }));

  async function flushFrames(wrapper: ReturnType<typeof mount>): Promise<void> {
    while (rafQueue.length) {
      for (const cb of rafQueue.splice(0)) cb(0);
      await wrapper.vm.$nextTick();
    }
  }

  it("mounts only the newest rows when a large history lands, then reveals the rest in batches", async () => {
    const wrapper = mount(MessageList, { props: { messages: [], liveTurn: null, sessionKey: "a\0one" } });
    await wrapper.setProps({ messages: many(80) });
    // Only the tail is mounted immediately; older rows come in over later frames.
    expect(wrapper.findAll(".cv-row").length).toBe(30);
    expect(wrapper.text()).toContain("m79"); // newest row visible from frame one
    await flushFrames(wrapper);
    expect(wrapper.findAll(".cv-row").length).toBe(80);
    expect(wrapper.text()).toContain("m0");
  });

  it("suppresses load-older while older rows are still revealing locally", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: null, hasMoreOlder: true, loadingOlder: false },
    });
    await wrapper.setProps({ messages: many(80) });
    const scroller = wrapper.find('[data-test="msg-scroller"]');
    const el = scroller.element as HTMLElement;
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: 5000 });
    Object.defineProperty(el, "clientHeight", { configurable: true, value: 800 });
    el.scrollTop = 10; // within TOP_THRESHOLD
    await scroller.trigger("scroll");
    // Rows are still mounting locally — nothing to fetch yet.
    expect(wrapper.emitted("loadOlder")).toBeFalsy();
    await flushFrames(wrapper);
    // The reveal/settle passes re-pin the scroller to the bottom; scroll back near the top.
    el.scrollTop = 10;
    await scroller.trigger("scroll");
    expect(wrapper.emitted("loadOlder")).toBeTruthy();
  });

  it("mounts everything synchronously when rAF is unavailable (jsdom fallback)", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    const wrapper = mount(MessageList, { props: { messages: [], liveTurn: null } });
    await wrapper.setProps({ messages: many(80) });
    expect(wrapper.findAll(".cv-row").length).toBe(80);
  });

  it("does not re-hide rows on an in-place history replace (turn-finished convergence)", async () => {
    const wrapper = mount(MessageList, { props: { messages: [], liveTurn: null } });
    await wrapper.setProps({ messages: many(80) });
    await flushFrames(wrapper);
    expect(wrapper.findAll(".cv-row").length).toBe(80);
    // Same-session reload replaces the array with fresh row objects (stable keys).
    await wrapper.setProps({ messages: many(81) });
    expect(wrapper.findAll(".cv-row").length).toBe(81);
  });

  // Spec #205: a cache-seeded transcript (≤30 stale rows) is replaced by the full
  // authoritative page without passing through 0 — the arming must still trigger so
  // the ~70 prepended older rows mount in rAF batches, not one synchronous tick.
  it("re-arms progressive mounting when a cache-seeded tail is replaced by the full page", async () => {
    const wrapper = mount(MessageList, { props: { messages: [], liveTurn: null } });
    await wrapper.setProps({ messages: many(20) }); // cached tail seed (< INITIAL_ROWS)
    expect(wrapper.findAll(".cv-row").length).toBe(20);
    await wrapper.setProps({ messages: many(100) }); // authoritative replace
    expect(wrapper.findAll(".cv-row").length).toBe(30); // only the tail mounts immediately
    await flushFrames(wrapper);
    expect(wrapper.findAll(".cv-row").length).toBe(100);
  });
});

// Entrance choreography: a freshly selected session must not paint its intermediate
// scroll states (flash at the top, then a yank to the bottom). The transcript HOLDs
// invisible until the first content is pinned, then PLAYs a staggered rise.
describe("entrance choreography", () => {
  let rafQueue: FrameRequestCallback[];

  beforeEach(() => {
    vi.useFakeTimers();
    rafQueue = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const many = (n: number): ChatMessage[] =>
    Array.from({ length: n }, (_, i) => msg({ direction: "in", text: `m${i}`, id: i + 1 }));

  async function flushFrames(wrapper: ReturnType<typeof mount>): Promise<void> {
    while (rafQueue.length) {
      for (const cb of rafQueue.splice(0)) cb(0);
      await wrapper.vm.$nextTick();
    }
  }

  it("holds a fresh selection hidden until content lands, then plays a staggered rise", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: null, sessionKey: "a\0one" },
    });
    // Mounted with a selection and no rows yet → the transcript wrapper is held.
    expect(wrapper.find(".enter-hold").exists()).toBe(true);

    await wrapper.setProps({ messages: many(5) });
    // Rows exist but the bottom pin hasn't run — still hidden. (The ready watcher
    // queues its rAF inside its own nextTick, one microtask after setProps.)
    expect(wrapper.find(".enter-hold").exists()).toBe(true);
    await wrapper.vm.$nextTick();
    await flushFrames(wrapper);
    // Revealed: the hold lifts and rows cascade toward the newest message.
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
    const rows = wrapper.findAll(".enter-row");
    expect(rows.length).toBe(5);
    expect(rows[4]!.attributes("style")).toContain("--enter-delay: 275ms"); // newest lands last
    expect(rows[3]!.attributes("style")).toContain("--enter-delay: 220ms");

    // After the play window the animation classes drop back to pristine rows.
    vi.advanceTimersByTime(700);
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".enter-row").length).toBe(0);
    expect(wrapper.findAll(".cv-row").length).toBe(5);
  });

  it("re-holds on a session switch and releases an empty session when its load settles", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: many(3), liveTurn: null, sessionKey: "a\0one" },
    });
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
    // Switching sessions re-arms the hold (select() empties the transcript).
    await wrapper.setProps({ messages: [], sessionKey: "a\0two" });
    expect(wrapper.find(".enter-hold").exists()).toBe(true);
    // While the initial page is in flight the skeleton branch takes over the pane.
    await wrapper.setProps({ loadingHistory: true });
    expect(wrapper.find('[data-test="history-skeleton"]').exists()).toBe(true);
    // The page resolves empty → nothing to position, release immediately.
    await wrapper.setProps({ loadingHistory: false });
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
  });

  it("never holds longer than the safety window even without a ready signal", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: null, sessionKey: "a\0one" },
    });
    expect(wrapper.find(".enter-hold").exists()).toBe(true);
    vi.advanceTimersByTime(800);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
  });

  it("keeps the hold armed through a slow initial load and still plays on arrival", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: null, sessionKey: "a\0one" },
    });
    // The initial page goes in flight → the skeleton owns the pane and the safety
    // cap suspends, so a >800ms load cannot burn the hold prematurely.
    await wrapper.setProps({ loadingHistory: true });
    vi.advanceTimersByTime(2000);
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="history-skeleton"]').exists()).toBe(true);
    // The late page lands with rows → still held until the bottom pin settles.
    await wrapper.setProps({ messages: many(5), loadingHistory: false });
    expect(wrapper.find(".enter-hold").exists()).toBe(true);
    await wrapper.vm.$nextTick();
    await flushFrames(wrapper);
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
    expect(wrapper.findAll(".enter-row").length).toBe(5);
  });

  // Spec #205 SWR: the cached tail renders instantly (with the entrance), and the
  // later authoritative replace must not re-hold the pane or replay the animation.
  it("does not re-hold or replay the entrance when a cache seed is replaced by the authoritative page", async () => {
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: null, sessionKey: "a\0one" },
    });
    await wrapper.setProps({ messages: many(20) }); // cached tail seed
    await wrapper.vm.$nextTick();
    await flushFrames(wrapper);
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
    vi.advanceTimersByTime(700); // entrance fully played → idle
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".enter-row").length).toBe(0);
    // Authoritative page replaces the seed (loadHistory) — no second entrance.
    await wrapper.setProps({ loadingHistory: true });
    await wrapper.setProps({ messages: many(100), loadingHistory: false });
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
    expect(wrapper.findAll(".enter-row").length).toBe(0);
    await flushFrames(wrapper); // progressive reveal of the prepended older rows
    expect(wrapper.find(".enter-hold").exists()).toBe(false);
    expect(wrapper.findAll(".enter-row").length).toBe(0);
    expect(wrapper.findAll(".cv-row").length).toBe(100);
  });
});

// The thinking bubble renders in the live row BODY — a plain ••• pill that is the
// only liveness signal until streamed content replaces it. The avatar carries none.
describe("thinking bubble", () => {
  it("stays out of the transcript once streamed content owns the live row", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [msg({ direction: "out", text: "earlier reply" })],
        liveTurn: { parts: [{ type: "text", text: "working" }], status: "streaming", startedAt: 0, slotAfterIndex: 0 },
      },
    });
    expect(wrapper.find('[data-avatar-key="live"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(false);
  });

  it("is absent when no turn is live", () => {
    const wrapper = mount(MessageList, {
      props: { messages: [msg({ direction: "out", text: "done" })], liveTurn: null },
    });
    expect(wrapper.find('[data-avatar-key="live"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(false);
  });

  // Liveness lives in the bubble. A spinner anywhere would say "working" twice and
  // vanish the moment text arrives.
  it("carries the only running indicator: three dots, no spinner", () => {
    const wrapper = mount(MessageList, {
      props: {
        messages: [msg({ direction: "out", text: "earlier reply" })],
        liveTurn: { parts: [], status: "working", startedAt: 0, slotAfterIndex: 0 },
      },
    });
    const slot = wrapper.find('[data-test="live-working"]');
    expect(slot.exists()).toBe(true);
    expect(slot.attributes("role")).toBe("status");
    expect(slot.element.children).toHaveLength(3);
    expect(wrapper.findAll(".animate-spin")).toHaveLength(0);
  });

  it("keeps exactly one bubble while older rows are still revealing", async () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const wrapper = mount(MessageList, {
      props: { messages: [], liveTurn: { parts: [], status: "working", startedAt: 0, slotAfterIndex: 0 } },
    });
    await wrapper.setProps({
      messages: Array.from({ length: 40 }, (_, i) => msg({ direction: "in", text: `m${i}`, id: i + 1 })),
    });
    await wrapper.vm.$nextTick();
    // Live slot above the visible window: the bubble rides the live row at the top of
    // the window, not the one after its anchor row.
    expect(wrapper.findAll('[data-test="live-working"]')).toHaveLength(1);
    // Drain the reveal: the live row moves after its anchor row — still one bubble.
    while (rafQueue.length) {
      for (const cb of rafQueue.splice(0)) cb(0);
      await wrapper.vm.$nextTick();
    }
    expect(wrapper.findAll('[data-test="live-working"]')).toHaveLength(1);
    wrapper.unmount();
    vi.unstubAllGlobals();
  });

  it("swaps the bubble for content as soon as parts stream in", async () => {
    const wrapper = mount(MessageList, { props: { messages: [], liveTurn: live([]) } });
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(true);
    await wrapper.setProps({ liveTurn: { ...live([]), parts: [{ type: "text", text: "hi" }] } });
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="msg-streaming"]').text()).toContain("hi");
  });

  it("removes the bubble when the live turn ends", async () => {
    const wrapper = mount(MessageList, { props: { messages: [msg({ direction: "in", text: "go" })], liveTurn: live([]) } });
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(true);
    await wrapper.setProps({ liveTurn: null, messages: [msg({ direction: "in", text: "go" }), msg({ direction: "out", text: "done" })] });
    expect(wrapper.find('[data-test="live-working"]').exists()).toBe(false);
    expect(wrapper.find('[data-avatar-key="live"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("moves to the new live row when a later turn starts", async () => {
    const first = [msg({ direction: "in", text: "p1" })];
    const wrapper = mount(MessageList, { props: { messages: first, liveTurn: { ...live([]), startedAt: 1, slotAfterIndex: 0 } } });
    const next = [...first, msg({ direction: "out", text: "r1" }), msg({ direction: "in", text: "p2" })];
    await wrapper.setProps({ messages: next, liveTurn: { ...live([]), startedAt: 2, slotAfterIndex: 2 } });
    expect(wrapper.findAll('[data-test="live-working"]')).toHaveLength(1);
    // The one live slot sits after the newest prompt, not on the earlier turn.
    expect(wrapper.findAll('[data-test="msg-streaming"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="msg-streaming"] [data-test="live-working"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

function peerTurn(opts: {
  startedAt: number;
  triggerMessageId: string;
  sentMessageId?: string;
}): ChatMessage {
  return msg({
    direction: "out",
    text: "reply",
    status: "done",
    startedAt: opts.startedAt,
    createdAt: new Date(opts.startedAt + 5_000).toISOString(),
    structured: {
      peerTriggerMessageId: opts.triggerMessageId,
      parts: [
        { type: "text", text: "reply" },
        ...(opts.sentMessageId
          ? [{ type: "tool" as const, step: sendStep("send-1", opts.sentMessageId) }]
          : []),
      ],
    },
  });
}

describe("turn peer slot", () => {
  it("summarizes a collapsed turn as ←/→ chips and folds the cards away", () => {
    const turn = peerTurn({ startedAt: 11_000, triggerMessageId: "m_recv", sentMessageId: "m_sent" });
    const wrapper = mount(MessageList, {
      props: { messages: [receivedCard("m_recv"), turn, sentCard("m_sent")], liveTurn: null },
    });

    const chips = wrapper.findAll('[data-test="turn-peer-chip"]');
    expect(chips.map((c) => c.attributes("data-direction"))).toEqual(["received", "sent"]);
    expect(chips.map((c) => c.attributes("data-arrow"))).toEqual(["left", "right"]);
    expect(chips.map((c) => c.text())).toEqual(["Worker A", "Worker B"]);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
    wrapper.unmount();
  });

  it("expanding restores the received card at the turn top and the sent card after its step", () => {
    expandedTraces.add("i1:s1:t:12000");
    try {
      const turn = peerTurn({ startedAt: 12_000, triggerMessageId: "m_recv", sentMessageId: "m_sent" });
      const wrapper = mount(MessageList, {
        props: { messages: [receivedCard("m_recv"), turn, sentCard("m_sent")], liveTurn: null },
      });

      expect(wrapper.findAll('[data-test="turn-peer-chip"]')).toHaveLength(0);
      const trigger = wrapper.find('[data-test="turn-peer-trigger"]');
      expect(trigger.find('[data-test="agent-message-card"]').attributes("data-direction")).toBe("received");
      expect(wrapper.find('[data-test="msg-out"] [data-test="turn-peer-trigger"]').exists()).toBe(false);
      const cards = wrapper.findAll('[data-test="agent-message-card"]');
      expect(cards.map((c) => c.attributes("data-direction"))).toEqual(["received", "sent"]);
      wrapper.unmount();
    } finally {
      expandedTraces.delete("i1:s1:t:12000");
    }
  });

  it("clicking the chip line expands the turn", async () => {
    const turn = peerTurn({ startedAt: 13_000, triggerMessageId: "m_recv", sentMessageId: "m_sent" });
    const wrapper = mount(MessageList, {
      props: { messages: [receivedCard("m_recv"), turn, sentCard("m_sent")], liveTurn: null },
    });
    await wrapper.find('[data-test="turn-peer-summary"]').trigger("click");
    expect(wrapper.findAll('[data-test="turn-peer-chip"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="turn-peer-trigger"]').exists()).toBe(true);
    wrapper.unmount();
    expandedTraces.delete("i1:s1:t:13000");
  });

  it("suppresses only the owned card and keeps an unowned one standalone in the same transcript", () => {
    const turn = peerTurn({ startedAt: 16_000, triggerMessageId: "m_owned" });
    const wrapper = mount(MessageList, {
      props: {
        messages: [receivedCard("m_orphan"), receivedCard("m_owned"), turn],
        liveTurn: null,
      },
    });
    const cards = wrapper.findAll('[data-test="agent-message-card"]');
    const standalone = cards.filter((card) => !card.element.closest('[data-test="turn-peer-trigger"]'));
    expect(standalone).toHaveLength(1);
    expect(standalone[0]!.text()).toContain("m_orphan");
    expect(wrapper.find('[data-test="turn-peer-trigger"]').text()).toContain("m_owned");
    wrapper.unmount();
  });
});

describe("turn peer slot — sent only", () => {
  it("summarizes a human turn's sent peer message as a → chip while folded", () => {
    const turn = msg({
      direction: "out",
      text: "done",
      status: "done",
      startedAt: 14_000,
      createdAt: new Date(14_000 + 5_000).toISOString(),
      structured: {
        parts: [
          { type: "text", text: "done" },
          { type: "tool", step: sendStep("send-1", "m_sent") },
        ],
      },
    });
    const wrapper = mount(MessageList, {
      props: { messages: [sentCard("m_sent"), turn], liveTurn: null },
    });
    const chips = wrapper.findAll('[data-test="turn-peer-chip"]');
    expect(chips.map((c) => [c.attributes("data-direction"), c.attributes("data-arrow"), c.text()]))
      .toEqual([["sent", "right", "Worker B"]]);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(0);
    wrapper.unmount();
  });
});

describe("turn peer slot — failed turn", () => {
  it("keeps the error ring on the reply and the trigger card outside it", () => {
    const turn = msg({
      direction: "out",
      text: "boom",
      status: "error",
      failed: true,
      startedAt: 15_000,
      createdAt: new Date(15_000 + 5_000).toISOString(),
      structured: {
        peerTriggerMessageId: "m_recv",
        turnStatus: "error",
        parts: [
          { type: "text", text: "boom" },
          { type: "tool", step: sendStep("send-1") },
        ],
      },
    });
    const wrapper = mount(MessageList, {
      props: { messages: [receivedCard("m_recv"), turn], liveTurn: null },
    });
    expect(wrapper.findAll('[data-test="turn-peer-chip"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="turn-peer-trigger"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="msg-out"] [data-test="turn-peer-trigger"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="msg-out"]').classes()).toContain("ring-danger/40");
    wrapper.unmount();
  });
});

describe("turn peer slot — redelivered trigger", () => {
  it("renders the shared trigger card once, in the first turn that owns it", () => {
    const first = peerTurn({ startedAt: 20_000, triggerMessageId: "m_shared" });
    const second = peerTurn({ startedAt: 30_000, triggerMessageId: "m_shared" });
    const wrapper = mount(MessageList, {
      props: { messages: [receivedCard("m_shared"), first, second], liveTurn: null },
    });
    const slots = wrapper.findAll('[data-test="turn-peer-trigger"]');
    expect(slots).toHaveLength(1);
    expect(wrapper.findAll('[data-test="agent-message-card"]')).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("turn peer slot — card separated from its turn", () => {
  it("keeps the card in its own place when another row arrived before the turn started", () => {
    const turn = peerTurn({ startedAt: 22_000, triggerMessageId: "m_trigger" });
    const wrapper = mount(MessageList, {
      props: {
        messages: [receivedCard("m_trigger"), receivedCard("m_other"), turn],
        liveTurn: null,
      },
    });
    expect(wrapper.findAll('[data-test="turn-peer-trigger"]')).toHaveLength(0);
    const cards = wrapper.findAll('[data-test="agent-message-card"]');
    expect(cards.map((card) => card.text())).toEqual([
      expect.stringContaining("m_trigger"),
      expect.stringContaining("m_other"),
    ]);
    wrapper.unmount();
  });
});

describe("ordinary-session node fork entry", () => {
  const prompt = msg({ id: 7, direction: "in", text: "fork here", nodeId: "node-7" });

  it("offers the row control only for a persisted prompt with a node id and a handler", () => {
    const handler = vi.fn();
    const withEntry = mount(MessageList, { props: { messages: [prompt], liveTurn: null, forkNode: handler } });
    expect(withEntry.findAll('[data-test="msg-fork-node"]')).toHaveLength(1);
    withEntry.unmount();

    const withoutCapability = mount(MessageList, { props: { messages: [prompt], liveTurn: null } });
    expect(withoutCapability.findAll('[data-test="msg-fork-node"]')).toHaveLength(0);
    withoutCapability.unmount();

    const withoutNode = mount(MessageList, {
      props: { messages: [{ ...prompt, nodeId: undefined }], liveTurn: null, forkNode: handler },
    });
    expect(withoutNode.findAll('[data-test="msg-fork-node"]')).toHaveLength(0);
    withoutNode.unmount();

    const reply = mount(MessageList, {
      props: {
        messages: [{ ...prompt, direction: "out" as const }],
        liveTurn: null,
        forkNode: handler,
      },
    });
    expect(reply.findAll('[data-test="msg-fork-node"]')).toHaveLength(0);
    reply.unmount();
  });

  it("sends the clicked row to the parent handler", async () => {
    const handler = vi.fn();
    const wrapper = mount(MessageList, { props: { messages: [prompt], liveTurn: null, forkNode: handler } });
    await wrapper.find('[data-test="msg-fork-node"]').trigger("click");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0]?.[0]).toMatchObject({ nodeId: "node-7", direction: "in" });
    wrapper.unmount();
  });
});
