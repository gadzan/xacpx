import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import type { StagedAttachment } from "../../lib/attachments";
import type { CompletionItem } from "../../lib/completion-registry";
import type { WorkItem } from "@ganglion/xacpx-relay-protocol";
import { i18n } from "../../i18n";
import CompletionMenu from "../../components/CompletionMenu.vue";
import QueueStrip from "../../components/QueueStrip.vue";
import ComposerAttachments from "../../components/ComposerAttachments.vue";
import { makeEvent } from "./helpers";

function completionItem(overrides: Partial<CompletionItem> & Pick<CompletionItem, "id" | "label" | "insert">): CompletionItem {
  return { kind: "custom", ...overrides };
}

function queued(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: "queue-1",
    threadId: "t1",
    turnId: "turn-1",
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
    ...overrides,
  };
}

function staged(overrides: Partial<StagedAttachment> = {}): StagedAttachment {
  return {
    localId: "local-1",
    filename: "photo.png",
    mimeType: "image/png",
    size: 12_345,
    kind: "image",
    status: "ready",
    previewUrl: "blob:photo",
    ...overrides,
  };
}

beforeEach(() => {
  i18n.global.locale.value = "en";
});

afterEach(() => {
  i18n.global.locale.value = "en";
});

describe("CompletionMenu", () => {
  it("renders grouped mention and command rows with stable listbox semantics", () => {
    const items: CompletionItem[] = [
      completionItem({
        id: "command:deploy",
        label: "/deploy",
        insert: "/deploy",
        kind: "command",
        description: "Deploy the app to production",
      }),
      completionItem({
        id: "member:reviewer",
        label: "@Reviewer",
        insert: "@reviewer",
        kind: "member",
        member: { id: "m1", name: "Reviewer", profileId: "reviewer-a", role: "lead" },
        description: "lead",
        detail: "reviewer-a",
      }),
      completionItem({
        id: "skill:ship",
        label: "/ship",
        insert: "/ship",
        kind: "skill",
        badge: "Skill",
        description: "Cut and publish a release",
        detail: "Needs a clean tree",
      }),
    ];
    const wrapper = mount(CompletionMenu, {
      props: { open: true, items, activeIndex: 1 },
    });

    expect(wrapper.get('[role="listbox"]').attributes("aria-activedescendant")).toBe("completion-option-1");
    expect(wrapper.findAll('[role="option"]')).toHaveLength(3);
    expect(wrapper.get('[id="completion-option-1"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[id="completion-option-0"]').attributes("aria-selected")).toBe("false");
    expect(wrapper.get('[id="completion-option-1"]').attributes("title")).toContain("Reviewer");
    expect(wrapper.get('[id="completion-option-1"]').attributes("title")).toContain("lead");
    expect(wrapper.get('[id="completion-option-1"] .completion-detail').attributes("title")).toBe("reviewer-a");

    expect(wrapper.get('[id="completion-option-0"] .completion-label').text()).toBe("/deploy");
    expect(wrapper.get('[id="completion-option-0"] .completion-detail').text()).toBe("Deploy the app to production");
    expect(wrapper.get('[id="completion-option-0"] .completion-detail').attributes("title")).toBe("Deploy the app to production");
    expect(wrapper.get('[id="completion-option-2"] .completion-badge').text()).toBe("Skill");
    expect(wrapper.get('[id="completion-option-2"] .completion-detail').text()).toBe("Cut and publish a release · Needs a clean tree");
    expect(wrapper.get('[id="completion-option-2"] .completion-detail').attributes("title")).toBe("Cut and publish a release · Needs a clean tree");

    const groups = wrapper.findAll('[role="group"]');
    expect(groups.map((group) => group.attributes("aria-label"))).toEqual(["Commands", "Skills", "Members"]);
    expect(wrapper.find('[data-test="thread-command-menu"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="thread-command-item"]')).toHaveLength(2);
    expect(wrapper.get('[data-test="thread-command-menu"]').text()).toContain("Members");
  });

  it("scrolls the active option into the nearest visible row", async () => {
    const hadScrollIntoView = "scrollIntoView" in HTMLElement.prototype;
    const original = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView as unknown as typeof original;
    try {
      const wrapper = mount(CompletionMenu, {
        props: {
          open: true,
          activeIndex: 0,
          items: ["/a", "/b", "/c"].map((label) => completionItem({
            id: label,
            label,
            insert: label,
            kind: "command",
          })),
        },
      });
      await wrapper.setProps({ activeIndex: 2 });
      await nextTick();
      await nextTick();
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    } finally {
      if (hadScrollIntoView) HTMLElement.prototype.scrollIntoView = original;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });

  it("shows a localized, actionable empty state when a query has no matches", () => {
    i18n.global.locale.value = "zh-CN";
    const wrapper = mount(CompletionMenu, {
      props: { open: true, items: [], activeIndex: 0 },
    });
    expect(wrapper.get('[data-test="completion-menu-empty"]').text()).toContain("没有匹配项");
    expect(wrapper.get('[data-test="completion-menu-empty"]').text()).toContain("换个名称或命令试试");
    expect(wrapper.findAll('[role="option"]')).toHaveLength(0);
  });

  it("shows an honest loading state instead of an empty match while commands arrive", () => {
    i18n.global.locale.value = "zh-CN";
    const wrapper = mount(CompletionMenu, {
      props: { open: true, items: [], activeIndex: 0, loading: true },
    });
    expect(wrapper.get('[role="listbox"]').attributes("aria-busy")).toBe("true");
    expect(wrapper.get('[data-test="completion-menu-loading"]').text()).toContain("正在加载命令");
    expect(wrapper.find('[data-test="completion-menu-empty"]').exists()).toBe(false);
    const localized = mount(CompletionMenu, {
      props: { open: true, items: [], activeIndex: 0, loading: true },
    });
    i18n.global.locale.value = "en";
    const english = mount(CompletionMenu, {
      props: { open: true, items: [], activeIndex: 0, loading: true },
    });
    expect(english.get('[data-test="completion-menu-loading"]').text()).toContain("Loading commands");
    localized.unmount();
    english.unmount();
  });

  it("keeps long command descriptions readable in the active detail card", () => {
    const description = "Deploys the current branch to the selected staging cluster after running the complete verification suite and waiting for every approval.";
    const wrapper = mount(CompletionMenu, {
      props: {
        open: true,
        activeIndex: 0,
        items: [completionItem({
          id: "command:deploy",
          label: "/deploy",
          insert: "/deploy",
          kind: "command",
          description,
        })],
      },
    });
    const detail = wrapper.get('[data-test="completion-active-detail"]');
    expect(detail.attributes("aria-hidden")).toBe("true");
    expect(detail.text()).toContain("/deploy");
    expect(detail.text()).toContain(description);
    expect(wrapper.get('.completion-detail').attributes("title")).toBe(description);
  });

  it("localizes group labels without changing the original test hooks", () => {
    i18n.global.locale.value = "zh-CN";
    const wrapper = mount(CompletionMenu, {
      props: {
        open: true,
        activeIndex: 0,
        items: [
          completionItem({ id: "command:help", label: "/help", insert: "/help", kind: "command" }),
          completionItem({ id: "member:ada", label: "@Ada", insert: "@ada", kind: "member", member: { id: "m1", name: "Ada", role: "观察者" } }),
        ],
        testId: "helper-menu",
        optionIdPrefix: "helper-option",
      },
    });
    expect(wrapper.findAll('[role="group"]').map((group) => group.attributes("aria-label"))).toEqual(["命令", "成员"]);
    expect(wrapper.get('[data-test="helper-menu"]').attributes("id")).toBe("helper-menu");
    expect(wrapper.get('[data-test="thread-command-item"]').attributes("id")).toBe("helper-option-0");
    expect(wrapper.get('[data-test="helper-menu-item"]').attributes("id")).toBe("helper-option-1");
  });
});

describe("QueueStrip order and cancel feedback", () => {
  it("numbers queued messages, keeps the running row separate, and titles the full prompt", () => {
    const longPrompt = "Run the full integration suite before merging this change. ".repeat(8).trim();
    const wrapper = mount(QueueStrip, {
      props: {
        items: [
          queued(),
          queued({ id: "queue-2", turnId: "turn-running", state: "running", memberId: "m1" }),
          queued({ id: "queue-3", turnId: "turn-3", state: "blocked" }),
        ],
        events: [
          makeEvent("t1", 1, { turnId: "turn-1", payload: { text: longPrompt, role: "user" } }),
          makeEvent("t1", 2, { turnId: "turn-running", payload: { text: "Review the diff", role: "user" } }),
        ],
        members: [{ id: "m1", name: "Reviewer" }],
      },
    });

    expect(wrapper.get('[data-test="queue-count"]').text()).toBe("2 queued messages");
    expect(wrapper.get('[data-test="queue-item-queue-1"] [data-test="queue-order"]').text()).toBe("#1");
    expect(wrapper.get('[data-test="queue-item-queue-3"] [data-test="queue-order"]').text()).toBe("#2");
    expect(wrapper.find('[data-test="queue-item-queue-2"] [data-test="queue-order"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="queue-item-queue-1"] .queue-preview').attributes("title")).toBe(longPrompt);
    expect(wrapper.get('[data-test="queue-item-queue-2"] .queue-member').text()).toBe("Reviewer");
  });

  it("locks a cancel action immediately so a repeated tap cannot queue twice", async () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [queued()],
        events: [makeEvent("t1", 1, { turnId: "turn-1", payload: { text: "First prompt", role: "user" } })],
      },
    });
    const button = wrapper.get('[data-test="queue-cancel"]');
    await button.trigger("click");
    await nextTick();
    expect(wrapper.emitted("cancel")).toEqual([["queue-1"]]);
    expect(button.attributes("disabled")).toBeDefined();
    expect(button.attributes("aria-busy")).toBe("true");

    await button.trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
  });

  it("localizes the count, state, order position and cancel label", () => {
    const wrapper = mount(QueueStrip, {
      props: {
        items: [queued(), queued({ id: "queue-2", turnId: "turn-2" })],
        locale: "zh",
      },
    });
    expect(wrapper.get('[data-test="queue-count"]').text()).toBe("2 条消息排队中");
    expect(wrapper.get('[data-test="queue-item-queue-1"] .queue-state').text()).toBe("排队");
    expect(wrapper.get('[data-test="queue-item-queue-1"] [data-test="queue-order"]').attributes("title")).toBe("排队位置 1");
    expect(wrapper.get('[data-test="queue-cancel"]').attributes("aria-label")).toBe("取消排队消息");
  });
});

describe("ComposerAttachments", () => {
  it("shows the image thumbnail, type capsule, readable size and full-name tooltip", async () => {
    const filename = "a-very-long-customer-screenshot-name-that-keeps-going.png";
    const wrapper = mount(ComposerAttachments, {
      props: {
        attachments: [staged({ filename })],
        labels: { remove: "Remove file" },
      },
    });
    const item = wrapper.get('[data-test="attachment-local-1"]');
    expect(item.find("img").attributes("src")).toBe("blob:photo");
    expect(item.find("img").attributes("alt")).toBe(filename);
    expect(item.find("img").attributes("title")).toBe(filename);
    expect(item.get(".composer-attachment-name").attributes("title")).toBe(filename);
    expect(item.get('[data-test="attachment-kind"]').text()).toBe("PNG");
    expect(item.get('[data-test="attachment-size"]').text()).toBe("12 KB");
    expect(item.get('[data-test="attachment-remove"]').attributes("title")).toBe("Remove file");

    await item.get('[data-test="attachment-remove"]').trigger("click");
    expect(wrapper.emitted("remove")).toEqual([["local-1"]]);
  });

  it("uses a clear audio type, busy state and extra file-size context", () => {
    const wrapper = mount(ComposerAttachments, {
      props: {
        attachments: [
          staged({
            localId: "audio-1",
            filename: "voice-memo.m4a",
            mimeType: "audio/mp4",
            size: 2_500_000,
            kind: "audio",
            status: "uploading",
          }),
          staged({
            localId: "audio-2",
            filename: "take-two",
            mimeType: "",
            size: 5,
            kind: "audio",
            status: "ready",
          }),
        ],
      },
    });

    const first = wrapper.get('[data-test="attachment-audio-1"]');
    expect(first.get('[data-test="attachment-kind"]').text()).toBe("M4A");
    expect(first.get('[data-test="attachment-size"]').text()).toBe("2.4 MB");
    expect(first.text()).toContain("Uploading…");
    expect(first.attributes("aria-busy")).toBe("true");
    expect(first.find(".composer-attachment-spinner").exists()).toBe(true);

    const second = wrapper.get('[data-test="attachment-audio-2"]');
    expect(second.get('[data-test="attachment-kind"]').text()).toBe("AUD");
    expect(second.get('[data-test="attachment-size"]').text()).toBe("5 B");
    expect(second.find(".composer-attachment-spinner").exists()).toBe(false);
  });

  it("keeps error copy visible and never blocks removal of a failed upload", () => {
    const wrapper = mount(ComposerAttachments, {
      props: {
        attachments: [staged({ localId: "error-1", status: "error", error: "Network request failed while uploading this screenshot" })],
      },
    });
    const item = wrapper.get('[data-test="attachment-error-1"]');
    expect(item.classes()).toContain("is-error");
    expect(item.text()).toContain("Network request failed");
    expect(item.get(".composer-attachment-status").attributes("title")).toContain("Network request failed");
    expect(item.get('[data-test="attachment-remove"]').attributes("disabled")).toBeUndefined();
  });

  it("falls back to localized labels and disables removal when the composer is disabled", () => {
    i18n.global.locale.value = "zh-CN";
    const wrapper = mount(ComposerAttachments, {
      props: {
        attachments: [staged({ status: "uploading" })],
        disabled: true,
      },
    });
    expect(wrapper.get('[data-test="attachment-remove"]').attributes("aria-label")).toBe("移除附件");
    expect(wrapper.text()).toContain("上传中…");
    expect(wrapper.get('[data-test="attachment-remove"]').attributes("disabled")).toBeDefined();
  });

  it("renders nothing when the attachment shelf is empty", () => {
    const wrapper = mount(ComposerAttachments, { props: { attachments: [] } });
    expect(wrapper.find('[data-test="composer-attachments"]').exists()).toBe(false);
  });
});
