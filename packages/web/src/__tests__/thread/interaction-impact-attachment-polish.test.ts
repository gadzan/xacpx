import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";

import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import ThreadImpactDialog from "../../components/ThreadImpactDialog.vue";
import AttachmentViewer from "../../components/AttachmentViewer.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";

import type { ManagedAttachment } from "../../lib/attachments";
import { deferred, fakeClient, makeInteraction, makeThread } from "./helpers";
import interactionSource from "../../thread/ThreadInteractionForm.vue?raw";
import impactSource from "../../components/ThreadImpactDialog.vue?raw";
import viewerSource from "../../components/AttachmentViewer.vue?raw";

const scope = { instanceId: "i1", threadId: "topic-1" };

function uploaded(overrides: Partial<ManagedAttachment> = {}): ManagedAttachment {
  return {
    id: "att-1",
    filename: "photo.png",
    mimeType: "image/png",
    size: 2048,
    sizeBytes: 2048,
    kind: "image",
    createdAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

function makeStore(handlers: Parameters<typeof fakeClient>[0] = {}) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  return { fake, store };
}

describe("ThreadInteractionForm polish", () => {
  it("labels permission and question cards with distinct semantics and mentions", () => {
    const permission = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1", { kind: "permission", prompt: "Run tests?" }), agentName: "Codex" },

    });
    expect(permission.get('[data-test="thread-interaction"]').attributes("data-kind")).toBe("permission");
    expect(permission.get('[data-test="thread-permission"]').classes()).toContain("is-permission");
    expect(permission.text()).toContain("Permission request");
    expect(permission.find("svg").exists()).toBe(true);

    const question = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1-probe", { kind: "question", prompt: "Which branch?" }), agentName: "Codex" },

    });
    expect(question.get('[data-test="thread-question"]').classes()).toContain("is-question");
    expect(question.text()).toContain("Your answer needed");
    expect(question.text()).toContain("Which branch?");
  });

  it("submits on Enter and sends nothing while an IME composition is active", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1"), agentName: "Codex" },

    });
    const input = wrapper.get('[data-test="thread-question-answer"]');
    await input.setValue("yes");
    await input.trigger("keydown", { key: "Enter", isComposing: true });
    expect(wrapper.emitted("submit")).toBeUndefined();

    await input.trigger("keydown", { key: "Enter", isComposing: false });
    expect(wrapper.emitted("submit")?.[0]).toEqual(["yes"]);
  });

  it("locks the controls while pending and keeps a failed draft in place", async () => {
    const wrapper = mount(ThreadInteractionForm, {
      props: { interaction: makeInteraction("t1"), agentName: "Codex" },

    });
    const input = wrapper.get('[data-test="thread-question-answer"]');
    await input.setValue("keep me");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    expect(wrapper.emitted("submit")).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-question-submit"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="thread-question-decline"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="thread-interaction-submitting"]').exists()).toBe(true);

    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    expect(wrapper.emitted("submit")).toHaveLength(1);
    (wrapper.vm as unknown as { fail: (code: string, interactionId?: string) => void }).fail("ANSWER_REJECTED");
    await flushPromises();
    expect(wrapper.get('[data-test="thread-interaction-error"]').text()).toContain("Could not submit");
    expect(wrapper.get('[data-test="thread-interaction-error"]').text()).toContain("ANSWER_REJECTED");
    expect((input.element as HTMLInputElement).value).toBe("keep me");
    expect(wrapper.get('[data-test="thread-question-submit"]').attributes("disabled")).toBeUndefined();
  });

  it("ignores stale finish/fail calls from an earlier interaction after switching", async () => {
    const first = makeInteraction("t1", { id: "int-a", kind: "question", prompt: "First?" });
    const second = makeInteraction("t1", { id: "int-b", kind: "question", prompt: "Second?" });
    const wrapper = mount(ThreadInteractionForm, {
      props: { interaction: first, agentName: "Codex" },
    });
    const api = wrapper.vm as unknown as {
      finish: (value: "accepted" | "declined" | "cancelled" | "gone", interactionId?: string) => void;
      fail: (code: string, interactionId?: string) => void;
    };

    // Switch to interaction B while A is still in flight; start submitting B.
    await wrapper.setProps({ interaction: second });
    await flushPromises();
    await wrapper.get('[data-test="thread-question-answer"]').setValue("answer-b");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    expect(wrapper.emitted("submit")).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-question-submit"]').attributes("disabled")).toBeDefined();

    // Late rejection from A must NOT unlock B or show A's error on B.
    api.fail("STALE_A_ERROR", "int-a");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-interaction-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-question-submit"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    expect(wrapper.emitted("submit")).toHaveLength(1);

    // Late finish from A must NOT mark B as completed either.
    api.finish("accepted", "int-a");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-interaction-outcome"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-interaction-submitting"]').exists()).toBe(true);

    // Matching finish for B settles cleanly.
    api.finish("accepted", "int-b");
    await flushPromises();
    expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Submitted");
  });

  it("keeps the mobile touch and wrapping styles", () => {
    expect(interactionSource).toContain("@media (max-width: 480px)");
    expect(interactionSource).toContain("min-height: 2.75rem");
    expect(interactionSource).toContain("overflow-wrap: anywhere");
    expect(interactionSource).toContain("prefers-reduced-motion");
  });
});

describe("ThreadImpactDialog polish", () => {
  it("names the target, marks deletion irreversible and locks dismissal while working", async () => {
    const { wrapper } = mountImpact("delete");
    await flushPromises();
    expect(wrapper.get('[data-test="impact-target"]').text()).toContain("topic-1");
    expect(wrapper.get('[data-test="impact-irreversible"]').text()).toContain("cannot be undone");
    expect(wrapper.find("[data-test='impact-close']").exists()).toBe(true);

    const pending = deferred<Record<string, never>>();
    const { store } = makeStore({ "plugin.topics.delete": () => pending.promise, "plugin.topics.impact": () => impact });
    const locked = mount(ThreadImpactDialog, {
      props: { open: true, store, scope, thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent" }), action: "delete", locale: "en" },
    });
    await flushPromises();
    await locked.get('[data-test="impact-confirm"]').trigger("click");
    expect(locked.get('[data-test="impact-close"]').attributes("disabled")).toBeDefined();
    expect(locked.get('[data-test="impact-cancel"]').attributes("disabled")).toBeDefined();
    await locked.get('[data-test="impact-cancel"]').trigger("click");
    expect(locked.emitted("close")).toBeUndefined();
    pending.resolve({});
    await flushPromises();
  });

  it("keeps the dialog open and offers a retry after a failed confirmation", async () => {
    const { wrapper } = mountImpactWith({ "plugin.topics.impact": () => impact, "plugin.topics.delete": () => { throw new ThreadRpcError("DELETE_FAILED", 500); } });
    await flushPromises();
    await wrapper.get('[data-test="impact-confirm"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="impact-error"]').text()).toContain("DELETE_FAILED");
    expect(wrapper.find('[data-test="impact-confirm"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="impact-retry"]').exists()).toBe(true);
    expect(wrapper.emitted("close")).toBeUndefined();

  });

  it("shows errors and retries confirm for non-topic clear when impact preview is unavailable", async () => {
    let clearCalls = 0;
    const { store } = makeStore({
      "threads.update": () => {
        clearCalls += 1;
        if (clearCalls === 1) throw new ThreadRpcError("CLEAR_FAILED", 500);
        return { thread: makeThread({ id: "direct-1", kind: "direct" }) };
      },
    });
    const wrapper = mount(ThreadImpactDialog, {
      props: {
        open: true,
        store,
        scope: { instanceId: "i1", threadId: "direct-1" },
        thread: makeThread({ id: "direct-1", kind: "direct" }),
        action: "clear",
        locale: "en",
      },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="impact-unavailable"]').exists()).toBe(true);
    await wrapper.get('[data-test="impact-confirm"]').trigger("click");
    await flushPromises();
    expect(clearCalls).toBe(1);
    expect(wrapper.get('[data-test="impact-error"]').text()).toContain("CLEAR_FAILED");

    await wrapper.get('[data-test="impact-retry"]').trigger("click");
    await flushPromises();
    expect(clearCalls).toBe(2);
    expect(wrapper.emitted("cleared")).toHaveLength(1);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("resets stale state when the thread changes", async () => {
    const { wrapper } = mountImpact("delete");
    await flushPromises();
    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "topic-2" } });
    await flushPromises();
    expect(wrapper.get('[data-test="impact-target"]').text()).toContain("topic-2");
    expect(wrapper.find('[data-test="impact-error"]').exists()).toBe(false);
  });

  it("uses a bottom sheet with 44px controls at 390px", () => {
    expect(impactSource).toContain("@media (max-width: 640px)");
    expect(impactSource).toContain("min-height: 2.75rem");
    expect(impactSource).toContain("border-radius: 1.25rem 1.25rem 0 0");
  });
});

const impact = {
  activeTurnCount: 2,
  eventCount: 12,
  messageCount: 6,
  childTopicCount: 1,
  attachmentCount: 3,
  worktree: { bound: true, path: "/repo/wt", exists: false, workspaceKind: "git" },
};

function mountImpact(action: "clear" | "delete") {
  return mountImpactWith({ "plugin.topics.impact": () => impact }, action);
}

function mountImpactWith(handlers: Parameters<typeof fakeClient>[0], action: "clear" | "delete" = "delete") {
  const { fake, store } = makeStore(handlers);
  return {
    fake,
    store,
    wrapper: mount(ThreadImpactDialog, {
      props: { open: true, store, scope, thread: makeThread({ id: "topic-1", kind: "topic", parentThreadId: "parent" }), action, locale: "en" },
    }),
  };
}

describe("AttachmentViewer polish", () => {
  it("shows the filename, MIME type and size and keeps a full title", async () => {
    const { store } = makeStore({
      "plugin.attachments.read": () => ({
        ...uploaded(),
        contentBase64: btoa("hello"),
        mimeType: "image/png",
      }),
    });
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:one") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const longName = "a-very-long-attachment-filename-" + "x".repeat(80) + ".png";
    const wrapper = mount(AttachmentViewer, {
      props: { open: true, attachments: [uploaded({ filename: longName })], scope, store, locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();
    const viewer = document.querySelector('[data-test="attachment-viewer"]');
    expect(viewer).not.toBeNull();
    const name = viewer?.querySelector(".attachment-viewer-name");
    expect(name?.textContent).toBe(longName);
    expect(name?.getAttribute("title")).toBe(longName);
    expect(viewer?.querySelector(".attachment-viewer-meta")?.textContent).toContain("image/png");
    await wrapper.setProps({ open: false });
    await flushPromises();
    expect(document.querySelector('[data-test="attachment-viewer"]')).toBeNull();
  });

  it("navigates images with the keyboard and closes the lightbox before the sheet", async () => {
    const { store } = makeStore({
      "plugin.attachments.read": (input) => ({ ...uploaded(), id: (input as { attachmentId: string }).attachmentId, contentBase64: btoa("x") }),
    });
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:viewer") });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    const wrapper = mount(AttachmentViewer, {
      props: { open: true, attachments: [uploaded({ id: "a" }), uploaded({ id: "b", filename: "second.png" })], scope, store, locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();
    const items = document.querySelectorAll('[data-test^="attachment-viewer-item-"]');
    expect(items).toHaveLength(2);
    (items[0]?.querySelector(".attachment-viewer-image") as HTMLElement).click();
    await flushPromises();
    expect(document.querySelector('[data-test="attachment-lightbox"]')).not.toBeNull();
    document.querySelector('[data-test="attachment-viewer"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector(".attachment-lightbox-detail")?.textContent).toContain("Image 2 of 2");
    document.querySelector('[data-test="attachment-viewer"]')?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(document.querySelector('[data-test="attachment-lightbox"]')).toBeNull();
    expect(wrapper.emitted("close")?.length ?? 0).toBe(0);
    await wrapper.setProps({ open: false });
  });

  it("keeps the lightbox above the viewer and uses a 44px touch target", () => {
    expect(viewerSource).toContain(".attachment-lightbox {");
    expect(viewerSource).toContain("@media (pointer: coarse)");
    expect(viewerSource).toContain("width: 2.75rem; height: 2.75rem;");
    expect(viewerSource).toContain("text-overflow: ellipsis");
  });
});
