import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import AgentMessageCard from "../../components/AgentMessageCard.vue";
import DispatchedSessionCard from "../../components/DispatchedSessionCard.vue";
import SubagentStepCard from "../../components/SubagentStepCard.vue";
import type { AgentMessageView } from "../../lib/turn-parts";
import type { DispatchedTraceSession, TraceSubagent } from "../../lib/topic-worktree-trace-api";

function message(overrides: Partial<AgentMessageView> = {}): AgentMessageView {
  return {
    id: "message-1",
    direction: "received",
    peer: {
      handle: "reviewer",
      displayName: "Reviewer",
      agent: "claude",
      workspace: "/repo/a-very-long-workspace-name/that/keeps/going/and/going",
    },
    text: "A short peer message",
    ...overrides,
  };
}

function session(status: string): DispatchedTraceSession {
  return {
    threadId: "child-1",
    title: "Spawned review",
    status,
    updatedAt: "2026-12-04T00:00:00.000Z",
  };
}

function subagent(status: string): TraceSubagent {
  return {
    toolCallId: "sub-1",
    title: "A long subagent title that should wrap",
    status,
    depth: 2,
    durationMs: 62_000,
    steps: [{ toolCallId: "tool-1", isSubagent: false, toolName: "Edit", kind: "edit", status: "completed", durationMs: 1_200 }],
  };
}

describe("Bot collaboration cards", () => {
  it("keeps short peer messages open and folds long ones until requested", async () => {
    const short = mount(AgentMessageCard, { props: { message: message() } });
    expect(short.find('[data-test="agent-message-toggle"]').exists()).toBe(false);

    const longByLength = mount(AgentMessageCard, { props: { message: message({ text: "x".repeat(421) }) } });
    expect(longByLength.find('[data-test="agent-message-toggle"]').exists()).toBe(true);

    const longText = "Line one of the dispatch\nLine two\nLine three\nLine four\nLine five\nLine six\nLine seven";
    const wrapper = mount(AgentMessageCard, { props: { message: message({ text: longText, direction: "sent" }) } });
    const toggle = wrapper.get('[data-test="agent-message-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get(".agent-message-body").classes()).toContain("collapsed");

    await toggle.trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="agent-message-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.get(".agent-message-body").classes()).not.toContain("collapsed");
    expect(wrapper.get('.agent-message-body').text()).toBe(longText);
    expect(wrapper.get('[data-test="direction-sent"]').text()).toContain("Sent to");
  });

  it("retains direction, peer identity and completion status on the agent message", () => {
    const wrapper = mount(AgentMessageCard, {
      props: { message: message({ direction: "sent", completion: "notify", completionStatus: "pending", durationMs: 1000 }) },
    });
    expect(wrapper.get('[data-test="direction-sent"]').text()).toContain("Sent to");
    expect(wrapper.get('[data-test="peer-name"]').text()).toBe("Reviewer");
    expect(wrapper.get('[data-test="peer-workspace"] span').attributes("title")).toContain("/repo/a-very-long-workspace-name");
    expect(wrapper.get('[data-test="msg-status-waiting"]').text()).toContain("Waiting");
    expect(wrapper.get('[data-test="peer-duration"]').text()).toBe("1.0s");
    expect(wrapper.get('.agent-message-body').text()).toContain("A short peer message");
  });

  it("localizes dispatched session statuses and fires open once from the card and button", async () => {
    const wrapper = mount(DispatchedSessionCard, { props: { session: session("running"), instanceId: "i1", locale: "en" } });
    expect(wrapper.get('[data-test="dispatched-session-status"]').text()).toContain("Running");
    expect(wrapper.find(".spinning").exists()).toBe(true);

    await wrapper.get('[data-test="dispatched-session-open"]').trigger("click");
    expect(wrapper.emitted("open")).toHaveLength(1);
    await wrapper.get('[data-test="dispatched-session-card"]').trigger("click");
    expect(wrapper.emitted("open")).toHaveLength(2);
    await wrapper.get('[data-test="dispatched-session-card"]').trigger("keydown", { key: "Enter" });
    await wrapper.get('[data-test="dispatched-session-card"]').trigger("keydown", { key: " " });
    expect(wrapper.emitted("open")).toHaveLength(4);
    await wrapper.get('[data-test="dispatched-session-open"]').trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("open")).toHaveLength(4);
    expect(wrapper.emitted("open")?.at(-1)).toEqual([{ instanceId: "i1", threadId: "child-1" }]);

    const zh = mount(DispatchedSessionCard, { props: { session: session("failed"), instanceId: "i1", locale: "zh-CN" } });
    expect(zh.get('[data-test="dispatched-session-status"]').text()).toContain("失败");
    expect(zh.get('[data-test="dispatched-session-card"]').attributes("data-status")).toBe("failed");

    const unknown = mount(DispatchedSessionCard, { props: { session: session("paused"), instanceId: "i1", locale: "en" } });
    expect(unknown.get('[data-test="dispatched-session-status"]').text()).toBe("Unknown");
  });

  it("renders subagent state chips, steps and nested depth", () => {
    const wrapper = mount(SubagentStepCard, { props: { subagent: subagent("running"), locale: "en" } });
    expect(wrapper.get('[data-test="subagent-step-card"]').attributes("data-status")).toBe("running");
    expect(wrapper.get('[data-test="subagent-status"]').text()).toBe("Running");
    expect(wrapper.get('[data-test="subagent-step-tool-1"]').text()).toContain("Edit");
    expect(wrapper.get('[data-test="subagent-step-card"]').attributes("data-depth")).toBe("2");

    const failed = mount(SubagentStepCard, { props: { subagent: subagent("failed"), locale: "zh-CN" } });
    expect(failed.get('[data-test="subagent-status"]').text()).toBe("失败");
    expect(failed.get('[data-test="subagent-step-card"]').classes()).toContain("subagent-card");
  });
});
