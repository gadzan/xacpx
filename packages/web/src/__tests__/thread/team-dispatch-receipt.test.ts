import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import TeamDispatchReceipt from "../../thread/right-sidebar/tabs/TeamDispatchReceipt.vue";
import type { TeamDispatch, TeamDispatchStatus, TeamMember } from "../../thread/team-client";
import { makeThread } from "./helpers";
import { i18n } from "../../i18n";

const MEMBER: TeamMember = {
  id: "member-1",
  instanceId: "i1",
  leadThreadId: "lead-1",
  memberThreadId: "m1",
  kind: "worker",
  label: "Ada",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function dispatch(overrides: Partial<TeamDispatch> = {}): TeamDispatch {
  return {
    id: "dispatch-1",
    instanceId: "i1",
    leadThreadId: "lead-1",
    memberThreadId: "m1",
    source: "user_mention",
    deliveryRequestId: "request-1",
    promptPreview: "Please inspect the failing tests",
    status: "running",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function mountReceipt(props: Record<string, unknown> = {}) {
  return mount(TeamDispatchReceipt, {
    props: {
      dispatch: dispatch(),
      member: MEMBER,
      locale: "en",
      ...props,
    },
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(() => {
  document.body.innerHTML = "";
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("TeamDispatchReceipt", () => {
  it("renders a single-line receipt header, avatar, status and compact prompt preview", () => {
    const wrapper = mountReceipt();
    const article = wrapper.get('[data-test="team-dispatch-receipt"]');
    expect(article.attributes("role")).toBe("status");
    expect(article.attributes("aria-live")).toBe("polite");
    expect(article.attributes("data-status")).toBe("running");
    expect(wrapper.get('[data-test="team-dispatch-receipt-header"]').text()).toContain("Sent to");
    expect(wrapper.find('[data-test="team-dispatch-receipt-avatar"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="team-dispatch-receipt-member"]').text()).toBe("Ada");
    expect(wrapper.get('[data-test="team-dispatch-receipt-member"]').attributes("title")).toBe("Ada");
    expect(wrapper.get('[data-test="team-dispatch-receipt-status"]').text()).toBe("Running");
    expect(wrapper.get('[data-test="team-dispatch-receipt-inspect"]').text()).toBe("View");
    expect(wrapper.get('[data-test="team-dispatch-receipt-preview"]').text()).toBe("Please inspect the failing tests");
    expect(wrapper.find('[data-test="team-dispatch-receipt-error"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders all six statuses with readable text and state color class", () => {
    const labels: Record<TeamDispatchStatus, string> = {
      delivered: "Delivered",
      running: "Running",
      needs_approval: "Needs approval",
      completed: "Completed",
      failed: "Failed",
      stopped: "Stopped",
    };
    for (const status of Object.keys(labels) as TeamDispatchStatus[]) {
      const wrapper = mountReceipt({ dispatch: dispatch({ status }) });
      const statusEl = wrapper.get('[data-test="team-dispatch-receipt-status"]');
      expect(statusEl.text()).toBe(labels[status]);
      expect(statusEl.attributes("data-status")).toBe(status);
      expect(statusEl.classes()).toContain(`is-${status}`);
      expect(wrapper.get('[data-test="team-dispatch-receipt"]').attributes("data-status")).toBe(status);
      wrapper.unmount();
    }
  });

  it("updates in place when the dispatch status changes without replacing the card", async () => {
    const wrapper = mountReceipt();
    const card = wrapper.get('[data-test="team-dispatch-receipt"]').element;
    await wrapper.setProps({
      dispatch: dispatch({ status: "completed", resultSummary: "All tests pass" }),
    });
    await nextTick();
    await flushPromises();
    expect(wrapper.get('[data-test="team-dispatch-receipt"]').element).toBe(card);
    expect(wrapper.get('[data-test="team-dispatch-receipt"]').attributes("data-status")).toBe("completed");
    expect(wrapper.get('[data-test="team-dispatch-receipt-status"]').text()).toBe("Completed");
    expect(wrapper.get('[data-test="team-dispatch-receipt-toggle-summary"]').text()).toBe("Show summary");
    await wrapper.get('[data-test="team-dispatch-receipt-toggle-summary"]').trigger("click");
    expect(wrapper.get('[data-test="team-dispatch-receipt-toggle-summary"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="team-dispatch-receipt-toggle-summary"]').text()).toBe("Hide summary");
    expect(wrapper.get('[data-test="team-dispatch-receipt-summary"]').text()).toBe("All tests pass");
    wrapper.unmount();
  });

  it("shows readable failure reasons and falls back when a failed/stopped dispatch has none", () => {
    const failed = mountReceipt({
      dispatch: dispatch({ status: "failed", error: "Runtime crashed while running the turn" }),
    });
    expect(failed.get('[data-test="team-dispatch-receipt-error"]').text()).toBe("Runtime crashed while running the turn");
    failed.unmount();

    const stopped = mountReceipt({ dispatch: dispatch({ status: "stopped" }) });
    expect(stopped.get('[data-test="team-dispatch-receipt-error"]').text()).toBe("No reason was recorded.");
    stopped.unmount();
  });

  it("omits the summary affordance for incomplete or empty summaries and emits inspect", async () => {
    const empty = mountReceipt({ dispatch: dispatch({ status: "completed" }) });
    expect(empty.find('[data-test="team-dispatch-receipt-toggle-summary"]').exists()).toBe(false);
    empty.unmount();

    const running = mountReceipt({ dispatch: dispatch({ status: "running", resultSummary: "partial" }) });
    expect(running.find('[data-test="team-dispatch-receipt-toggle-summary"]').exists()).toBe(false);
    running.unmount();

    const item = dispatch({ status: "delivered" });
    const wrapper = mountReceipt({ dispatch: item });
    await wrapper.get('[data-test="team-dispatch-receipt-inspect"]').trigger("click");
    expect(wrapper.emitted("inspect")?.[0]?.[0]).toEqual(item);
    wrapper.unmount();
  });

  it("resolves the member name from the thread title when no member row is supplied", () => {
    const wrapper = mountReceipt({
      member: null,
      thread: makeThread({ id: "m1", title: "Runtime Partner" }),
      dispatch: dispatch(),
    });
    expect(wrapper.get('[data-test="team-dispatch-receipt-member"]').text()).toBe("Runtime Partner");
    wrapper.unmount();
  });
});
