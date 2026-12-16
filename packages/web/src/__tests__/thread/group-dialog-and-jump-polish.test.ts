import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import GroupAvatarStack, { type AvatarMember } from "../../components/GroupAvatarStack.vue";
import GroupMemberDialog from "../../components/GroupMemberDialog.vue";
import PeerChipGroup from "../../components/PeerChipGroup.vue";
import TranscriptJumpLatest from "../../components/TranscriptJumpLatest.vue";
import { modalLayers } from "../../lib/mobile-back";
import { createThreadEngine } from "../../thread/store";
import { deferred, fakeClient, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

const HERE = dirname(fileURLToPath(import.meta.url));

function sourceOf(file: string): string {
  return readFileSync(join(HERE, "../../components", file), "utf8");
}

function groupThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "group",
    title: "Release crew",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

function botThread(id: string, profileId: string, title: string, driver = "codex", overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id,
    kind: "direct",
    title,
    profileId,
    executionDriver: driver,
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

function engineWith(handlers: Record<string, (input: unknown) => unknown>) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  const group = groupThread();
  store.ensurePane(scope);
  store.pane(scope)!.thread = group;
  return { fake, store, group };
}

function query<T extends Element = HTMLElement>(testId: string): T | null {
  return document.querySelector<T>(`[data-test="${testId}"]`);
}

function need<T extends Element = HTMLElement>(testId: string): T {
  const element = query<T>(testId);
  if (!element) throw new Error(`missing [data-test="${testId}"]`);
  return element;
}

async function typeSearch(value: string): Promise<void> {
  const input = query<HTMLInputElement>("group-member-search")!;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await nextTick();
}

async function mountDialog(
  threads: Thread[],
  options: { existing?: string[]; locale?: string; mutate?: (input: unknown) => unknown } = {},
): Promise<{ wrapper: VueWrapper; store: ReturnType<typeof createThreadEngine>; fake: ReturnType<typeof fakeClient> }> {
  const { fake, store, group } = engineWith({
    "threads.list": () => ({ items: threads }),
    "participants.mutate": options.mutate ?? (() => ({ member: {} })),
  });
  const wrapper = track(mount(GroupMemberDialog, {
    props: {
      scope,
      store,
      thread: group,
      existingProfileIds: options.existing ?? [],
      locale: options.locale ?? "en",
    },
    attachTo: document.body,
  }));
  await flushPromises();
  return { wrapper, store, fake };
}

beforeEach(() => {
  modalLayers.value = [];
});

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  document.body.innerHTML = "";
  modalLayers.value = [];
  vi.clearAllMocks();
});

describe("GroupMemberDialog polish", () => {
  it("distinguishes addable, in-group and disabled Bots and only selects addable ones", async () => {
    await mountDialog([
      botThread("bot-1", "pf-1", "Existing Reviewer"),
      botThread("bot-2", "pf-2", "Available Writer", "claude"),
      botThread("bot-3", "pf-3", "Paused Helper", "codex", { settings: { botDisabled: true } }),
    ], { existing: ["pf-1"] });

    expect(query("group-member-status-pf-1")?.textContent?.trim()).toBe("In group");
    expect(query("group-member-status-pf-2")?.textContent?.trim()).toBe("Available");
    expect(query("group-member-status-pf-3")?.textContent?.trim()).toBe("Disabled");
    expect(need<HTMLButtonElement>('group-member-candidate-pf-1').disabled).toBe(true);
    expect(need<HTMLButtonElement>('group-member-candidate-pf-3').disabled).toBe(true);

    need<HTMLButtonElement>('group-member-candidate-pf-2').click();
    await nextTick();
    expect(query("group-member-status-pf-2")?.textContent?.trim()).toBe("Selected");
    expect(need<HTMLButtonElement>('group-member-add').disabled).toBe(false);
  });

  it("filters by name, role and driver, defers IME composition, and clears a no-match filter", async () => {
    await mountDialog([
      botThread("bot-1", "pf-1", "Review Bot", "codex"),
      botThread("bot-2", "pf-2", "Writer Bot", "claude"),
      botThread("bot-3", "pf-3", "Parser Bot", "codex"),
    ]);

    await typeSearch("claude");
    expect(query("group-member-candidate-pf-2")).not.toBeNull();
    expect(query("group-member-candidate-pf-1")).toBeNull();

    await typeSearch("observer");
    expect(query("group-member-candidates")?.querySelectorAll("button")).toHaveLength(3);

    await typeSearch("review");
    const input = query<HTMLInputElement>("group-member-search")!;
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    input.value = "writer";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await nextTick();
    // The settled query still says "review"; only the uncommitted IME text changes.
    expect(query("group-member-candidate-pf-1")).not.toBeNull();
    expect(query("group-member-candidate-pf-2")).toBeNull();

    input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "writer" }));
    await nextTick();
    expect(query("group-member-candidate-pf-2")).not.toBeNull();
    expect(query("group-member-candidate-pf-1")).toBeNull();

    await typeSearch("no-such-bot");
    expect(query("group-member-no-results")?.textContent).toContain("No matching Bots");
    need<HTMLButtonElement>('group-member-no-results-clear').click();
    await nextTick();
    expect(query("group-member-candidates")?.querySelectorAll("button")).toHaveLength(3);
  });

  it("keeps the selected Bot after a failure, ignores double submits, and retries once", async () => {
    const first = deferred<unknown>();
    let mutations = 0;
    await mountDialog([
      botThread("bot-2", "pf-2", "Available Writer", "claude"),
    ], {
      locale: "zh",
      mutate: () => {
        mutations += 1;
        if (mutations === 1) return first.promise;
        return { member: {} };
      },
    });

    expect(query<HTMLInputElement>("group-member-search")?.placeholder).toContain("搜索");
    expect(query("group-member-status-pf-2")?.textContent?.trim()).toBe("可添加");
    need<HTMLButtonElement>('group-member-candidate-pf-2').click();
    await nextTick();

    const add = query<HTMLButtonElement>("group-member-add")!;
    add.click();
    add.click();
    await nextTick();
    expect(mutations).toBe(1);

    first.reject(new Error("offline"));
    await flushPromises();
    expect(query("group-member-error")?.textContent).toContain("添加失败");
    expect(query("group-member-status-pf-2")?.textContent?.trim()).toBe("已选择");
    expect(query<HTMLButtonElement>("group-member-add")?.textContent).toContain("重试添加");

    query<HTMLButtonElement>("group-member-add")!.click();
    query<HTMLButtonElement>("group-member-add")!.click();
    await flushPromises();
    expect(mutations).toBe(2);
    expect(trackedEmits(wrappers[0]!, "added")).toHaveLength(1);
    expect(trackedEmits(wrappers[0]!, "close")).toHaveLength(1);
  });

  it("keeps the modal top-most for Escape, traps Tab at both ends, and restores focus", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Open members";
    document.body.appendChild(opener);
    opener.focus();

    await mountDialog([botThread("bot-2", "pf-2", "Available Writer", "claude")]);
    expect(document.activeElement).toBe(query("group-member-search"));

    let nestedClosed = false;
    modalLayers.value = [...modalLayers.value, { kind: "modal", id: "nested-confirm", close: () => { nestedClosed = true; } }];
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(trackedEmits(wrappers[0]!, "close")).toHaveLength(0);
    expect(nestedClosed).toBe(false);

    modalLayers.value = modalLayers.value.filter((layer) => layer.id !== "nested-confirm");
    need<HTMLButtonElement>('group-member-candidate-pf-2').click();
    await nextTick();
    const last = query<HTMLButtonElement>("group-member-add")!;
    last.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(query("group-member-dialog-close"));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(last);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(trackedEmits(wrappers[0]!, "close")).toHaveLength(1);

    wrappers.pop()!.unmount();
    expect(document.activeElement).toBe(opener);
  });
});

describe("member collage and peer chips", () => {
  it("keeps every member name on the avatar stack title and labels the overflow chip", () => {
    const bots: AvatarMember[] = [
      { id: "a", name: "Ada" }, { id: "b", name: "Ben" }, { id: "c", name: "Cia" },
      { id: "d", name: "Dan" }, { id: "e", name: "Eve" }, { id: "f", name: "Fay" },
      { id: "g", name: "Gus", enabled: false },
    ];
    const wrapper = track(mount(GroupAvatarStack, {
      props: { bots, size: 36, name: "Release Team", totalCount: 7, disabledCount: 1 },
    }));

    expect(wrapper.attributes("title")).toContain("Ada");
    expect(wrapper.attributes("title")).toContain("Gus");
    expect(wrapper.get('[data-test="group-avatar-more"]').text()).toBe("+3");
    expect(wrapper.attributes("aria-label")).toBe("Release Team · 7 members (1 disabled)");
  });

  it("puts all member names in the peer group title and names the hidden peers", () => {
    const members: AvatarMember[] = [
      { id: "lead", name: "Ada", enabled: true },
      { id: "speaker", name: "A very long teammate name that must truncate cleanly", enabled: true },
      { id: "remote", name: "Cia", enabled: true },
    ];
    const wrapper = track(mount(PeerChipGroup, {
      props: {
        members,
        leadId: "lead",
        runningIds: ["speaker"],
        onlineIds: ["lead", "speaker"],
        disabledCount: 2,
        locale: "en",
      },
    }));

    expect(wrapper.attributes("title")).toContain("Ada");
    expect(wrapper.attributes("title")).toContain("A very long teammate name");
    expect(wrapper.get('[data-test="peer-chip-more"]').text()).toBe("+2");
    expect(wrapper.get('[data-test="peer-chip-more"]').attributes("title")).toContain("2 more");
    expect(wrapper.get('[data-test="peer-chip-speaker"]').attributes("aria-label")).toContain("Speaking");
    expect(wrapper.get('[data-test="peer-chip-speaker"]').attributes("title")).toContain("Speaking");
  });
});

describe("jump to latest polish", () => {
  it("shows a capped corner badge with no copy beside the single arrow", () => {
    const wrapper = track(mount(TranscriptJumpLatest, {
      props: { visible: true, unread: 120 },
      global: { stubs: { Transition: true } },
    }));
    const button = wrapper.get('[data-test="jump-latest"]');
    expect(button.element.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(button.element.firstElementChild?.getAttribute("width")).toBe("16");
    expect(wrapper.get('[data-test="jump-latest-count"]').text()).toBe("99+");
    expect(wrapper.find('[data-test="jump-latest-new"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="jump-latest-label"]').exists()).toBe(false);
    expect(button.text()).toBe("99+");
    expect(button.attributes("aria-label")).toBe("120 new messages · Back to bottom");
    expect(button.attributes("title")).toBe("120 new messages · Back to bottom");
  });

  it("localizes the resting and unread hover copy from the locale prop", () => {
    const unread = track(mount(TranscriptJumpLatest, {
      props: { visible: true, unread: 2, locale: "zh" },
      global: { stubs: { Transition: true } },
    }));
    expect(unread.find('[data-test="jump-latest-new"]').exists()).toBe(false);
    expect(unread.get('[data-test="jump-latest"]').attributes("aria-label")).toBe("2 条新消息 · 回到底部");
    expect(unread.get('[data-test="jump-latest"]').attributes("title")).toBe("2 条新消息 · 回到底部");

    const resting = track(mount(TranscriptJumpLatest, {
      props: { visible: true, locale: "zh" },
      global: { stubs: { Transition: true } },
    }));
    expect(resting.find('[data-test="jump-latest-label"]').exists()).toBe(false);
    expect(resting.get('[data-test="jump-latest"]').text()).toBe("");
    expect(resting.get('[data-test="jump-latest"]').attributes("aria-label")).toBe("回到底部");
    expect(resting.get('[data-test="jump-latest"]').attributes("title")).toBe("回到底部");
  });
});

describe("responsive polish contract", () => {
  it("uses a mobile bottom sheet, 44px targets and reduced-motion fallbacks", () => {
    const source = sourceOf("GroupMemberDialog.vue");
    expect(source).toContain("@media (max-width: 600px)");
    expect(source).toContain("border-radius: 1rem 1rem 0 0");
    expect(source).toContain("min-height: 2.75rem");
    expect(source).toContain("@media (prefers-reduced-motion: reduce)");

    const jump = sourceOf("TranscriptJumpLatest.vue");
    expect(jump).toContain("backdrop-filter");
    expect(jump).toContain("min-height: 2.5rem;");
    expect(jump).toContain("border-radius: 0.75rem;");
    expect(jump).toContain("inset: -0.125rem;");
    expect(jump).toContain("body:has(.global-toast-host .global-toast)");
    expect(jump).toContain("bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px))");
    expect(jump).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

function trackedEmits(wrapper: VueWrapper, name: string): unknown[] {
  return wrapper.emitted(name) ?? [];
}
