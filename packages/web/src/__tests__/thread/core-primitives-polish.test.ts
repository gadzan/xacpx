import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick, reactive } from "vue";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ConfirmDialog from "../../components/ConfirmDialog.vue";
import Tooltip from "../../components/Tooltip.vue";
import BotAvatarQuickView from "../../components/BotAvatarQuickView.vue";
import FileTreeNode from "../../components/FileTreeNode.vue";
import { confirm, settleConfirm, useConfirmState } from "../../lib/use-confirm";
import { modalLayers } from "../../lib/mobile-back";
import type { FilesTreeEntry } from "../../lib/workspace-files";

const HERE = dirname(fileURLToPath(import.meta.url));
const source = (name: string) => readFileSync(join(HERE, "../../components", name), "utf8");
const confirmState = useConfirmState();
const wrappers: VueWrapper[] = [];
const rect = (top: number, left: number, width: number, height: number): DOMRect => ({
  top,
  left,
  width,
  height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
  toJSON: () => ({}),
});

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  if (confirmState.value) settleConfirm(false);
  modalLayers.value = [];
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });
});

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

describe("ConfirmDialog tone, IME and phone bounds", () => {
  it("keeps the normal tone quiet, the danger tone unmistakable, and the confirm layer on top", async () => {
    const wrapper = track(mount(ConfirmDialog, { attachTo: document.body }));
    const normal = confirm({ title: "Keep this change?", message: "The next turn will use it.", tone: "default" });
    await flushPromises();

    const panel = document.body.querySelector<HTMLElement>('[data-test="confirm-dialog"]')!;
    expect(panel.closest(".z-confirm")).not.toBeNull();
    expect(panel.dataset.tone).toBe("default");
    expect(panel.querySelector('[data-test="confirm-icon"]')?.className).toContain("bg-accent-soft");
    expect(document.body.querySelector('[data-test="confirm-ok"]')?.className).toContain("bg-accent");
    expect(modalLayers.value.at(-1)?.id).toBe("confirm");

    settleConfirm(false);
    expect(await normal).toBe(false);
    await flushPromises();

    const danger = confirm({ title: "Delete this?", message: "This cannot be undone.", tone: "danger" });
    await flushPromises();
    const dangerPanel = document.body.querySelector<HTMLElement>('[data-test="confirm-dialog"]')!;
    expect(dangerPanel.dataset.tone).toBe("danger");
    expect(dangerPanel.querySelector('[data-test="confirm-icon"]')?.className).toContain("bg-danger/10");
    expect(document.body.querySelector('[data-test="confirm-ok"]')?.className).toContain("bg-danger");
    settleConfirm(false);
    expect(await danger).toBe(false);
    expect(wrapper.exists()).toBe(true);
  });

  it("ignores Enter while an IME composition is committing and confirms on a normal Enter", async () => {
    track(mount(ConfirmDialog, { attachTo: document.body }));
    const decision = confirm({ title: "Delete this?", tone: "danger" });
    await flushPromises();

    const composing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(composing, "isComposing", { value: true });
    window.dispatchEvent(composing);
    await nextTick();
    expect(confirmState.value).not.toBeNull();

    const legacy = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(legacy, "keyCode", { value: 229 });
    window.dispatchEvent(legacy);
    await nextTick();
    expect(confirmState.value).not.toBeNull();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(await decision).toBe(true);
  });

  it("bounds long copy and gives phone buttons 44px targets", () => {
    const dialog = source("ConfirmDialog.vue");
    expect(dialog).toContain("max-h-[calc(100dvh-2rem)]");
    expect(dialog).toContain("[overflow-wrap:anywhere]");
    expect(dialog).toContain("min-height: 2.75rem");
    expect(dialog).toContain("@media (max-width: 640px)");
    expect(dialog).toContain("@media (max-width: 360px)");
  });
});

describe("Tooltip viewport, keyboard and coarse-pointer behaviour", () => {
  function mountTooltip(text = "A readable hint") {
    return track(mount(Tooltip, {
      props: { text },
      slots: { default: '<button type="button" data-test="tip-trigger">?</button>' },
      attachTo: document.body,
    }));
  }

  it("shows on keyboard focus, hides on Escape without closing the surrounding modal", async () => {
    const wrapper = mountTooltip();
    const anchor = wrapper.get('[data-test="tooltip-anchor"]');
    anchor.trigger("focusin");
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')?.textContent?.trim()).toBe("A readable hint");

    const stop = vi.fn();
    document.addEventListener("keydown", stop);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    document.removeEventListener("keydown", stop);
    anchor.trigger("focusout");
  });

  it("waits for the hover delay and cancels it on pointer leave", async () => {
    vi.useFakeTimers();
    const wrapper = mountTooltip();
    const anchor = wrapper.get('[data-test="tooltip-anchor"]');
    anchor.trigger("pointerenter", { pointerType: "mouse" });
    vi.advanceTimersByTime(299);
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();
    await anchor.trigger("pointerleave", { pointerType: "mouse" });
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();
  });

  it("gives touch a two-second window, survives pointerleave, and dismisses on outside tap", async () => {
    vi.useFakeTimers();
    const wrapper = mountTooltip("Touch hint");
    const anchor = wrapper.get('[data-test="tooltip-anchor"]');
    anchor.trigger("pointerenter", { pointerType: "touch" });
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();
    await anchor.trigger("pointerleave", { pointerType: "touch" });
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();
    vi.advanceTimersByTime(1999);
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();

    anchor.trigger("pointerdown", { pointerType: "touch" });
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();
  });

  it("clears its touch timer and tracking listeners when unmounted", async () => {
    vi.useFakeTimers();
    const wrapper = mountTooltip("Cleanup hint");
    const anchor = wrapper.get('[data-test="tooltip-anchor"]');
    await anchor.trigger("pointerenter", { pointerType: "touch" });
    await nextTick();
    expect(document.body.querySelector('[data-test="tooltip"]')).not.toBeNull();
    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(document.body.querySelector('[data-test="tooltip"]')).toBeNull();
  });

  it("clamps a tall bubble inside the viewport and wraps long text", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 200 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 100 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("data-test") === "tooltip-anchor") return rect(40, 10, 20, 20);
      if (this.getAttribute("data-test") === "tooltip") return rect(0, 0, 200, 200);
      return rect(0, 0, 0, 0);
    });
    const wrapper = mountTooltip("A/long/unbroken/path/that/needs/wrapping");
    const anchor = wrapper.get('[data-test="tooltip-anchor"]');
    anchor.trigger("focusin");
    await nextTick();
    await nextTick();
    const bubble = document.body.querySelector<HTMLElement>('[data-test="tooltip"]')!;
    expect(bubble.style.top).toBe("8px");
    expect(parseFloat(bubble.style.left)).toBeGreaterThanOrEqual(8);
    expect(bubble.className).toContain("[overflow-wrap:anywhere]");
    expect(source("Tooltip.vue")).toContain("maxTop");
    expect(source("Tooltip.vue")).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

const QUICK_AVATAR = {
  version: 1,
  kind: "character",
  shape: "goutte",
  color: "creme",
  expression: "excite",
  motion: "auto",
} as never;

describe("BotAvatarQuickView modal and long-name polish", () => {
  it("takes focus, closes from the top layer on Escape, and restores the trigger", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open avatar";
    document.body.append(trigger);
    trigger.focus();
    const below = vi.fn();
    modalLayers.value = [{ kind: "modal", id: "settings", close: below }];
    const wrapper = track(mount(BotAvatarQuickView, {
      props: { avatar: QUICK_AVATAR, driver: "codex", name: "A long Bot name that must wrap instead of truncate" },
      attachTo: document.body,
    }));
    await flushPromises();

    expect(document.body.querySelector('[data-test="bot-avatar-quick-view-overlay"]')).not.toBeNull();
    expect(document.activeElement).toBe(document.body.querySelector('[data-test="bot-avatar-quick-view-close"]'));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(below).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("closes from the backdrop, wraps the full name and exposes a 44px close button", async () => {
    const longName = "A name with enough words to wrap on a narrow phone without being cut off";
    const wrapper = track(mount(BotAvatarQuickView, {
      props: { avatar: QUICK_AVATAR, name: longName },
      attachTo: document.body,
    }));
    await flushPromises();
    const overlay = document.body.querySelector<HTMLElement>('[data-test="bot-avatar-quick-view-overlay"]')!;
    overlay.click();
    expect(wrapper.emitted("close")).toHaveLength(1);

    const name = document.body.querySelector(".avatar-quick-view-name")!;
    expect(name.textContent).toBe(longName);
    expect(name.getAttribute("title")).toBe(longName);
    expect(name.className).not.toContain("truncate");
    const close = document.body.querySelector<HTMLElement>('[data-test="bot-avatar-quick-view-close"]')!;
    expect(close.className).toContain("min-h-11");
    expect(source("BotAvatarQuickView.vue")).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

function treeFiles(expanded = new Set<string>(), children: FilesTreeEntry[] = []) {
  const state = reactive({
    tree: { src: children } as Record<string, FilesTreeEntry[]>,
    expanded: new Set(expanded),
    loadingDirs: new Set<string>(),
    operationError: "",
  });
  const files = {
    state,
    directoryEntries: (path: string) => path === "src" ? state.tree.src ?? [] : [],
    toggleDirectory: vi.fn(async (path: string) => {
      const next = new Set(state.expanded);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      state.expanded = next;
    }),
    rename: vi.fn(async () => null),
    createFile: vi.fn(async () => null),
    mkdir: vi.fn(async () => null),
    copy: vi.fn(async () => null),
    download: vi.fn(async () => null),
    remove: vi.fn(async () => false),
  };
  return files as never;
}

const childFile: FilesTreeEntry = {
  name: "a.ts",
  relativePath: "src/a.ts",
  isDir: false,
  size: 3,
  mtime: "",
};

describe("FileTreeNode indentation, title and touch targets", () => {
  it("keeps the full relative path in the title and a readable Git marker", () => {
    const wrapper = track(mount(FileTreeNode, {
      props: {
        files: treeFiles(),
        entry: {
          name: "a-very-long-file-name-that-must-be-truncated.ts",
          relativePath: "src/features/a-very-long-file-name-that-must-be-truncated.ts",
          isDir: false,
          size: 42,
          mtime: "",
        },
        depth: 2,
        gitStatus: { index: "M", worktree: " " },
        locale: "en",
      },
    }));
    expect(wrapper.find('[data-test="tree-node-src/features/a-very-long-file-name-that-must-be-truncated.ts"]').exists()).toBe(true);
    const row = wrapper.get('[data-test="tree-row"]');
    expect(row.attributes("data-depth")).toBe("2");
    const label = wrapper.get(".files-tree-label");
    expect(label.attributes("title")).toBe("src/features/a-very-long-file-name-that-must-be-truncated.ts");
    expect(label.classes()).toContain("files-tree-label");
    const git = wrapper.get('[data-test="tree-git-status"]');
    expect(git.text()).toBe("M");
    expect(git.attributes("title")).toBe("Modified");
    expect(git.classes()).toContain("is-modified");
  });

  it("localizes the Git marker and crossfades the folder icon on expansion", async () => {
    const files = treeFiles(new Set(["src"]), [childFile]);
    const wrapper = track(mount(FileTreeNode, {
      props: {
        files,
        entry: { name: "src", relativePath: "src", isDir: true, size: 0, mtime: "" },
        depth: 0,
        gitStatus: { conflicted: true },
        locale: "zh",
      },
    }));
    const git = wrapper.get('[data-test="tree-git-status"]');
    expect(git.text()).toBe("U");
    expect(git.attributes("title")).toBe("冲突");
    expect(wrapper.findAll(".files-tree-folder-icon").filter((icon) => !icon.classes().includes("is-folder-hidden"))).toHaveLength(1);
    expect(wrapper.get('[data-test="tree-row"]').attributes("aria-expanded")).toBe("true");

    await wrapper.get('[data-test="tree-row"]').trigger("click");
    await flushPromises();
    expect((files as unknown as { toggleDirectory: { mock: { calls: unknown[][] } } }).toggleDirectory.mock.calls.length).toBeGreaterThan(0);
    expect(wrapper.find('[data-test="tree-node-src/a.ts"]').exists()).toBe(false);
  });

  it("uses clamped indentation, a full-path title and 44px touch rows", () => {
    const tree = source("FileTreeNode.vue");
    expect(tree).toContain("min(calc(var(--tree-depth, 0) * 12px + 4px), 38%)");
    expect(tree).toContain("--tree-indent");
    expect(tree).toContain("min-height: 2.75rem");
    expect(tree).toContain("@media (max-width: 720px), (pointer: coarse)");
    expect(tree).toContain(".files-tree-label");
    expect(tree).toContain(":title=\"entry.relativePath\"");
    expect(tree).toContain("prefers-reduced-motion: reduce");
    expect(tree).toContain("max-width: calc(100vw - 16px)");
  });
});
