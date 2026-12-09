import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import type { TraceRunDetail, TraceToolStep } from "../../lib/topic-worktree-trace-api";
import ConversationRunDetailContent from "../../components/ConversationRunDetailContent.vue";
import GroupRunDetailContent from "../../components/GroupRunDetailContent.vue";
import GroupTraceTimeline from "../../components/GroupTraceTimeline.vue";
import TraceOverlayDrawer from "../../components/TraceOverlayDrawer.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeThread } from "./helpers";

function step(overrides: Partial<TraceToolStep> & Pick<TraceToolStep, "toolCallId">): TraceToolStep {
  return {
    toolName: "Read",
    kind: "read",
    status: "completed",
    isSubagent: false,
    ...overrides,
  };
}

function detail(overrides: Partial<TraceRunDetail> = {}): TraceRunDetail {
  return {
    turn: {
      id: "turn-1",
      threadId: "thread-1",
      status: "waiting-human",
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:02.000Z",
      durationMs: 62_000,
    },
    members: [
      {
        workItemId: "wi-lead",
        memberId: "lead",
        name: "Ada",
        role: "lead",
        round: 2,
        status: "running",
        durationMs: 12_000,
        attempts: [],
      },
      {
        workItemId: "wi-reviewer",
        memberId: "reviewer",
        name: "Reviewer",
        role: "member",
        round: 2,
        status: "completed",
        durationMs: 50_000,
        attempts: [],
      },
    ],
    toolSteps: [step({ toolCallId: "tool-1", summary: "src/app.ts" })],
    pendingInteractions: [],
    usage: { inputTokens: 21, outputTokens: 8 },
    ...overrides,
  };
}

function mountConversation(run: TraceRunDetail, locale = "en") {
  return mount(ConversationRunDetailContent, {
    props: { detail: run, locale, canStop: true },
    global: {
      stubs: {
        BotAvatar: {
          props: ["name", "size", "static"],
          template: '<span data-test="run-member-avatar" :data-name="name" :data-size="size" :data-static="static" />',
        },
        ToolDetail: true,
      },
    },
  });
}

describe("ConversationRunDetailContent", () => {
  it("localizes turn, member and lead labels while preserving state anchors", async () => {
    const wrapper = mountConversation(detail());

    const turnState = wrapper.get("[data-test='run-detail-summary'] .run-state");
    expect(turnState.attributes("data-state")).toBe("waiting-human");
    expect(turnState.text()).toContain("Waiting for you");
    expect(turnState.classes()).toContain("is-warning");

    const members = wrapper.findAll("[data-test='run-member']");
    expect(members).toHaveLength(2);
    expect(members[0].get("[data-test='run-member-avatar']").attributes()).toMatchObject({
      "data-name": "Ada",
      "data-size": "20",
    });
    expect(members[0].text()).toContain("Lead");
    expect(members[0].get(".run-member-state").text()).toContain("Running");
    expect(members[1].text()).toContain("Member");
    expect(members[1].text()).toContain("Round 2");
    expect(members[1].text()).toContain("50 s");

    await wrapper.setProps({ locale: "zh-CN" });
    expect(wrapper.get(".run-state").text()).toContain("等待你处理");
    expect(wrapper.findAll("[data-test='run-member']")[0].text()).toContain("主持");
    expect(wrapper.findAll("[data-test='run-member']")[1].text()).toContain("已完成");
  });

  it("holds Enter during IME composition and accepts each interaction only once", async () => {
    const wrapper = mountConversation(detail({
      pendingInteractions: [
        { id: "question-1", kind: "question", prompt: "Which branch?", createdAt: "2026-12-09T00:00:01.000Z" },
        { id: "permission-1", kind: "permission", prompt: "Allow write?", createdAt: "2026-12-09T00:00:01.000Z" },
      ],
    }));

    const input = wrapper.get("[data-test='run-answer-question-1']");
    await input.setValue("主分支");
    await input.trigger("compositionstart");
    await input.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("respond")).toBeUndefined();

    await input.trigger("compositionend");
    await input.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("respond")).toEqual([["question-1", "主分支"]]);

    const approve = wrapper.get("[data-test='run-approve-permission-1']");
    await approve.trigger("click");
    await approve.trigger("click");
    expect(wrapper.emitted("respond")).toEqual([
      ["question-1", "主分支"],
      ["permission-1", "allow_once"],
    ]);

    await wrapper.setProps({
      detail: detail({
        turn: { ...detail().turn, id: "turn-2", status: "running" },
        pendingInteractions: [
          { id: "permission-2", kind: "approval", prompt: "Allow test?", createdAt: "2026-12-09T00:00:03.000Z" },
        ],
      }),
    });
    const nextApprove = wrapper.get("[data-test='run-approve-permission-2']");
    expect(nextApprove.attributes("disabled")).toBeUndefined();
    await nextApprove.trigger("click");
    expect(wrapper.emitted("respond")?.at(-1)).toEqual(["permission-2", "allow_once"]);
  });
});

describe("GroupRunDetailContent", () => {
  it("renders one localized group rounds card and no duplicate trace rounds header", async () => {
    const run = detail({
      rounds: { roundtable: true, rounds: 3, currentRound: 2, state: "waiting-human" },
    });
    const wrapper = mount(GroupRunDetailContent, {
      props: { detail: run, locale: "en" },
      global: {
        stubs: {
          BotAvatar: true,
          ToolDetail: true,
        },
      },
    });

    expect(wrapper.findAll("[data-test='group-run-rounds']")).toHaveLength(1);
    expect(wrapper.findAll("[data-test='trace-rounds']")).toHaveLength(0);
    const rounds = wrapper.get("[data-test='group-run-rounds']");
    expect(rounds.text()).toContain("2 / 3");
    expect(rounds.text()).toContain("Waiting for you");
    expect(rounds.text()).toContain("1 running");
    expect(rounds.text()).toContain("1 completed");
    expect(rounds.get("[data-state='waiting-human']").text()).toBe("Waiting for you");

    await wrapper.setProps({ locale: "zh-CN" });
    expect(wrapper.get("[data-test='group-run-rounds']").text()).toContain("等待你处理");
    expect(wrapper.get("[data-test='group-run-rounds']").text()).toContain("运行中");
  });
});

describe("GroupTraceTimeline", () => {
  const steps = [
    step({ toolCallId: "root", summary: "Root task" }),
    step({ toolCallId: "child", parentToolCallId: "root", toolName: "Search", status: "failed", summary: "Timed out" }),
    step({ toolCallId: "nested", parentToolCallId: "child", toolName: "Read", isSubagent: true, durationMs: 1200 }),
  ];

  it("localizes round state and filters failed or subagent steps", async () => {
    const wrapper = mount(GroupTraceTimeline, {
      props: {
        steps,
        rounds: { roundtable: true, rounds: 2, currentRound: 1, state: "indeterminate" },
        locale: "en",
      },
      global: { stubs: { ToolDetail: true } },
    });

    const rounds = wrapper.get("[data-test='trace-rounds']");
    expect(rounds.text()).toContain("Unknown");
    expect(rounds.text()).not.toContain("indeterminate");
    expect(rounds.get("[data-state='indeterminate']").classes()).toContain("is-unknown");
    expect(wrapper.get("[data-test='trace-step-stats']").text()).toContain("3 steps");
    expect(wrapper.get("[data-test='trace-step-stats']").text()).toContain("1 failed");

    await wrapper.get("[data-test='trace-filter-failed']").trigger("click");
    expect(wrapper.findAll("[data-status='failed']")).toHaveLength(1);
    expect(wrapper.find("[data-test='trace-step-root']").exists()).toBe(false);

    await wrapper.get("[data-test='trace-filter-subagents']").trigger("click");
    expect(wrapper.findAll(".trace-step")).toHaveLength(1);
    expect(wrapper.find("[data-test='trace-step-nested']").exists()).toBe(true);

    await wrapper.get("[data-test='trace-filter-all']").trigger("click");
    expect(wrapper.findAll(".trace-step")).toHaveLength(3);
  });

  it("expands and collapses all visible steps and marks nested failures", async () => {
    const wrapper = mount(GroupTraceTimeline, {
      props: { steps, locale: "zh-CN" },
      global: { stubs: { ToolDetail: true } },
    });

    const failed = wrapper.get("[data-test='trace-step-child']");
    expect(failed.classes()).toContain("is-danger");
    expect(failed.attributes("style")).toContain("--trace-indent: 0.75rem");
    expect(failed.attributes("style")).toContain("--trace-indent-compact: 0.375rem");
    expect(wrapper.get("[data-test='trace-step-nested']").attributes("style")).toContain("--trace-indent: 1.5rem");

    await wrapper.get("[data-test='trace-toggle-all']").trigger("click");
    expect(wrapper.findAll("details").every((entry) => entry.element.open)).toBe(true);
    expect(wrapper.get("[data-test='trace-toggle-all']").text()).toContain("全部收起");

    await wrapper.get("[data-test='trace-toggle-all']").trigger("click");
    expect(wrapper.findAll("details").every((entry) => !entry.element.open)).toBe(true);
    expect(wrapper.get("[data-test='trace-toggle-all']").text()).toContain("全部展开");
  });

  it("shows a filter-specific empty state without removing the no-steps contract", async () => {
    const wrapper = mount(GroupTraceTimeline, {
      props: { steps, locale: "en" },
      global: { stubs: { ToolDetail: true } },
    });
    await wrapper.get("[data-test='trace-filter-failed']").trigger("click");
    await wrapper.setProps({ steps: [step({ toolCallId: "ok" })], locale: "en" });
    expect(wrapper.get("[data-test='trace-no-matches']").text()).toContain("No steps match this filter");

    await wrapper.setProps({ steps: [] });
    expect(wrapper.find("[data-test='trace-no-steps']").exists()).toBe(true);
  });
});

describe("run trace anchors", () => {
  it("keeps the existing action and interaction data-test anchors", () => {
    const wrapper = mountConversation(detail({
      pendingInteractions: [
        { id: "approval", kind: "permission", prompt: "Allow?", createdAt: "2026-12-09T00:00:01.000Z" },
        { id: "question", kind: "question", prompt: "Answer?", createdAt: "2026-12-09T00:00:01.000Z" },
      ],
    }));
    for (const anchor of [
      "[data-test='conversation-run-detail']",
      "[data-test='run-detail-summary']",
      "[data-test='run-fork']",
      "[data-test='run-stop']",
      "[data-test='run-members']",
      "[data-test='run-member']",
      "[data-test='run-usage']",
      "[data-test='run-pending']",
      "[data-test='run-interaction-approval']",
      "[data-test='run-approve-approval']",
      "[data-test='run-reject-approval']",
      "[data-test='run-answer-question']",
      "[data-test='run-respond-question']",
      "[data-test='group-trace-timeline']",
      "[data-test='trace-step-tool-1']",
    ]) {
      expect(wrapper.find(anchor).exists(), anchor).toBe(true);
    }
  });

  it("localizes routing, paused, blocked statuses and observer role in Chinese", () => {
    const wrapper = mount(ConversationRunDetailContent, {
      props: {
        detail: detail({
          turn: {
            id: "turn-2",
            threadId: "thread-1",
            status: "routing",
            createdAt: "2026-12-09T00:00:00.000Z",
            updatedAt: "2026-12-09T00:00:02.000Z",
          },
          members: [
            {
              workItemId: "wi-obs",
              memberId: "m-obs",
              name: "Watcher",
              role: "observer",
              round: 1,
              status: "blocked",
              attempts: [],
            },
            {
              workItemId: "wi-paused",
              memberId: "m-paused",
              name: "Helper",
              role: "member",
              round: 1,
              status: "paused",
              attempts: [],
            },
          ],
        }),
        locale: "zh-CN",
      },
      global: { stubs: { ToolDetail: true } },
    });

    expect(wrapper.get("[data-state='routing']").text()).toContain("路由中");
    expect(wrapper.get("[data-state='blocked']").text()).toContain("已阻塞");
    expect(wrapper.get("[data-state='paused']").text()).toContain("已暂停");
    expect(wrapper.get("[data-test='run-members']").text()).toContain("观察者");
  });

  it("binds TraceOverlayDrawer interaction locks to the real RPC lifecycle, preserves draft on failure, and unlocks for retry", async () => {
    let failFirst = true;
    let pending: TraceRunDetail["pendingInteractions"] = [
      { id: "q-live", kind: "question", prompt: "Which branch?", createdAt: "2026-12-09T00:00:01.000Z" },
    ];
    let resolveRespond: (() => void) | null = null;
    const fake = fakeClient({
      "plugin.trace.runDetail": () => ({ detail: detail({ pendingInteractions: [...pending] }) }),
      "interactions.respond": async () => {
        if (failFirst) {
          failFirst = false;
          throw new Error("network down");
        }
        await new Promise<void>((resolve) => { resolveRespond = resolve; });
        pending = [];
        return {
          interaction: {
            id: "q-live",
            instanceId: "i1",
            threadId: "thread-1",
            kind: "question",
            status: "answered",
            prompt: "Which branch?",
            createdAt: "2026-12-09T00:00:01.000Z",
          },
        };
      },
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "thread-1" };
    const thread = makeThread({ id: "thread-1", kind: "direct", title: "Bot" });

    const wrapper = mount(TraceOverlayDrawer, {
      attachTo: document.body,
      props: { open: true, store, scope, thread, turnId: "turn-1", locale: "zh" },
      global: { stubs: { ToolDetail: true } },
    });
    await flushPromises();

    // First submit fails: draft is preserved, button unlocks, and error is shown
    const input = document.body.querySelector<HTMLInputElement>("[data-test='run-answer-q-live']")!;
    input.value = "release/v2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    const form = input.closest("form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushPromises();

    expect(document.body.querySelector("[data-test='trace-error']")?.textContent).toContain("network down");
    expect(document.body.querySelector<HTMLInputElement>("[data-test='run-answer-q-live']")?.value).toBe("release/v2");
    expect(document.body.querySelector<HTMLButtonElement>("[data-test='run-respond-q-live']")?.disabled).toBe(false);

    // Retry succeeds: stays locked while in-flight, then clears on reload
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.body.querySelector<HTMLButtonElement>("[data-test='run-respond-q-live']")?.disabled).toBe(true);
    expect(document.body.querySelector("[data-test='run-respond-q-live']")?.textContent).toContain("发送中");

    // Duplicate submit while in-flight is ignored
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    const respondCalls = fake.calls.filter((call) => call.name === "interactions.respond");
    expect(respondCalls).toHaveLength(2);

    resolveRespond!();
    await flushPromises();
    expect(document.body.querySelector("[data-test='run-interaction-q-live']")).toBeNull();
    wrapper.unmount();
    document.body.innerHTML = "";
  });
});
