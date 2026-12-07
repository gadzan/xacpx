import { beforeEach, describe, expect, it } from "vitest";
import {
  CENTER_TAB_DROP_END,
  centerActiveFor,
  centerDraftFor,
  centerSessionKey,
  centerTabDirty,
  centerTabsFor,
  clearAllCenterTabs,
  clearCenterDraft,
  closeCenterTab,
  openCenterDiff,
  openCenterFile,
  removeCenterPaths,
  renameCenterPath,
  reorderCenterTab,
  setCenterActive,
  setCenterDraft,
  setCenterTabDirty,
} from "../lib/center-tabs";

const KEY = centerSessionKey("i1", "t1");

beforeEach(() => {
  clearAllCenterTabs();
});

describe("center tabs", () => {
  it("opens one file tab, re-activates it, and moves the scroll target", () => {
    openCenterFile(KEY, "src/a.ts", 3);
    openCenterFile(KEY, "src/b.ts");
    expect(centerTabsFor(KEY).map((tab) => tab.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(centerActiveFor(KEY)).toBe("file:src/b.ts");

    openCenterFile(KEY, "src/a.ts", 9);
    expect(centerTabsFor(KEY)).toHaveLength(2);
    const tab = centerTabsFor(KEY).find((entry) => entry.path === "src/a.ts");
    expect(tab?.kind).toBe("file");
    if (tab?.kind === "file") {
      expect(tab.targetLine).toBe(9);
      expect(tab.targetRev).toBeGreaterThan(0);
    }
    expect(centerActiveFor(KEY)).toBe("file:src/a.ts");
  });

  it("keeps diff tabs separate by staged/worktree scope", () => {
    openCenterDiff(KEY, "src/a.ts");
    openCenterDiff(KEY, "src/a.ts", true);
    expect(centerTabsFor(KEY).map((tab) => tab.id)).toEqual(["diff:src/a.ts", "diff:staged:src/a.ts"]);
  });

  it("selects the previous tab when the active tab closes", () => {
    openCenterFile(KEY, "a.ts");
    openCenterFile(KEY, "b.ts");
    openCenterFile(KEY, "c.ts");
    closeCenterTab(KEY, "file:b.ts");
    expect(centerActiveFor(KEY)).toBe("file:c.ts");
    closeCenterTab(KEY, "file:c.ts");
    expect(centerActiveFor(KEY)).toBe("file:a.ts");
  });

  it("only accepts tabs that are actually open", () => {
    openCenterFile(KEY, "a.ts");
    setCenterActive(KEY, "file:missing.ts");
    expect(centerActiveFor(KEY)).toBe("file:a.ts");
    setCenterActive(KEY, "chat");
    expect(centerActiveFor(KEY)).toBe("chat");
  });

  it("tracks dirty state and drafts independently of the active tab", () => {
    openCenterFile(KEY, "a.ts");
    setCenterTabDirty(KEY, "file:a.ts", true);
    setCenterDraft(KEY, "file:a.ts", "unsaved");
    expect(centerTabDirty(KEY, "file:a.ts")).toBe(true);
    expect(centerDraftFor(KEY, "file:a.ts")).toBe("unsaved");
    setCenterTabDirty(KEY, "file:a.ts", false);
    clearCenterDraft(KEY, "file:a.ts");
    expect(centerTabDirty(KEY, "file:a.ts")).toBe(false);
    expect(centerDraftFor(KEY, "file:a.ts")).toBeUndefined();
  });

  it("moves a renamed path and its draft to the new tab id", () => {
    openCenterFile(KEY, "src/a.ts");
    setCenterDraft(KEY, "file:src/a.ts", "draft");
    setCenterTabDirty(KEY, "file:src/a.ts", true);
    renameCenterPath(KEY, "src/a.ts", "src/b.ts");

    expect(centerTabsFor(KEY).map((tab) => tab.id)).toEqual(["file:src/b.ts"]);
    expect(centerActiveFor(KEY)).toBe("file:src/b.ts");
    expect(centerDraftFor(KEY, "file:src/b.ts")).toBe("draft");
    expect(centerTabDirty(KEY, "file:src/b.ts")).toBe(true);
  });

  it("moves tabs under a renamed directory", () => {
    openCenterFile(KEY, "src/a.ts");
    openCenterDiff(KEY, "src/a.ts");
    renameCenterPath(KEY, "src", "lib");
    expect(centerTabsFor(KEY).map((tab) => tab.path)).toEqual(["lib/a.ts", "lib/a.ts"]);
    expect(centerActiveFor(KEY)).toBe("diff:lib/a.ts");
  });

  it("closes a deleted directory's tabs and falls back safely", () => {
    openCenterFile(KEY, "src/a.ts");
    openCenterFile(KEY, "src/nested/b.ts");
    removeCenterPaths(KEY, "src");
    expect(centerTabsFor(KEY)).toEqual([]);
    expect(centerActiveFor(KEY)).toBe("chat");
  });

  it("reorders before a target or to the end", () => {
    openCenterFile(KEY, "a.ts");
    openCenterFile(KEY, "b.ts");
    openCenterFile(KEY, "c.ts");
    reorderCenterTab(KEY, "file:c.ts", "file:a.ts");
    expect(centerTabsFor(KEY).map((tab) => tab.path)).toEqual(["c.ts", "a.ts", "b.ts"]);
    reorderCenterTab(KEY, "file:c.ts", CENTER_TAB_DROP_END);
    expect(centerTabsFor(KEY).map((tab) => tab.path)).toEqual(["a.ts", "b.ts", "c.ts"]);
  });
});
